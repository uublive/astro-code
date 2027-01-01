// Read token usage + wall-clock from Claude Code's session transcripts for this
// project. Ground truth: each transcript line carries a `usage` object
// (input/output/cache-creation/cache-read tokens) and a `timestamp`.
//
// Honest framing: cache_read tokens are cheap (a cache hit), so we separate them
// from "fresh" input + output + cache-creation. The lean/fast claim is really
// "small fresh context + high cache-hit ratio" — this surfaces exactly that.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, sep, basename } from 'node:path';
import { homedir } from 'node:os';
import { transcriptSlug } from '../hooks/_astro-ctx.mjs';
import { PRICES, CLASSES, normalizeModel, priceRow, costOf, classesOf } from './prices.mjs';
import { readHistory, VERDICTS_FILE } from './verdicthistory.mjs';
import { paths } from './paths.mjs';

const configDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

// Claude Code keys a project's transcripts by its path with every character that is
// not an ASCII letter or digit → '-' — not only '/': a '.' (a `luigi.lauro` home dir)
// or '_' (`CIL_Quote` → `-CIL-Quote`) is replaced too, and matching only '/' found
// no transcripts at all for such paths (#38). `transcriptSlug` is the one copy
// (ADR-046 direction, hooks/_astro-ctx.mjs — phase 26 P7) — this file imports it
// rather than keeping a second regex that could silently drift from it.
export function transcriptDir(root) {
  return join(configDir(), 'projects', transcriptSlug(root));
}

function* jsonLines(file) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      yield JSON.parse(s);
    } catch { /* skip non-JSON lines */ }
  }
}

// Every transcript file of a session: its top-level `<session>.jsonl` and everything under its
// `<session>/` folder (subagents, nested workflow folders), which holds most of a workflow's spend
// (#153). The session filter matches the parent session name.
function transcriptFiles(dir, session) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (e.endsWith('.jsonl')) out.push(p);
    }
  };
  for (const e of readdirSync(dir)) {
    if (session && !e.startsWith(session)) continue;
    const p = join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p);
    else if (e.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// ---- Runs, phases, roles, models, times, verify figures and cost (phase 61, C15-C17) ----
//
// The sources are Claude Code's own files, so everything is parsed defensively and what is missing is
// SAID in `notes`, never silently counted as zero:
//  - a run is one `<session>/workflows/wf_*.json`;
//  - an agent's usage is `<session>/subagents/workflows/<runId>/agent-<agentId>.jsonl`;
//  - verify figures are the phase's VERDICTS.jsonl.
// Usage outside any recorded run (main session, Agent-tool subagents, interrupted runs) is one
// `unattributed` bucket: it is in the grand total and in no run or phase.

// Role by label first, then agent type: a `verdict:record` clerk runs as astro-executor and is a clerk.
// One table, checked against the labels of workflows/execute-phase.mjs and lean-phase.mjs.
const LABEL_ROLES = [
  [/^(verdict:|verify:cheap$|stamp-audit$|testgate|lean:discover$|criteria:commit$|lean:remediate-claim$)/, 'clerk'],
  [/^lean:build$/, 'builder'],
  [/^(exec:|heal)/, 'executor'],
  [/^(remediate|lean:remediate$)/, 'remediation'],
  [/^(integrate|teardown)/, 'integrator'],
  [/^research:/, 'researcher'],
];
const TYPE_ROLES = {
  Explore: 'researcher', 'astro-researcher': 'researcher', 'astro-verifier': 'verifier',
  'astro-criteria-author': 'criteria', 'astro-planner': 'planner',
};
function roleOf({ label, agentType, phaseTitle }) {
  const hit = LABEL_ROLES.find(([re]) => re.test(String(label ?? '')));
  if (hit) return hit[1];
  return TYPE_ROLES[agentType] ?? (phaseTitle === 'Discover' ? 'discover' : 'other');
}

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
};
const list = (dir) => {
  try { return readdirSync(dir); } catch { return []; }
};
const msOf = (t) => {
  const n = typeof t === 'number' ? t : Date.parse(t ?? '');
  return Number.isFinite(n) ? n : null;
};

/** Total length covered by `[start, end]` intervals: overlaps count once. */
function unionMs(intervals) {
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of intervals.filter(([a, b]) => a != null && b != null).sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

const zero = () => Object.fromEntries(CLASSES.map((k) => [k, 0]));
const addInto = (to, from) => { for (const k of CLASSES) to[k] += from[k]; };
// A total that holds only unpriced usage has no cost at all: null, never 0.
const money = (records) => {
  const priced = records.filter((r) => r.price);
  if (!priced.length && records.length) return null;
  return priced.reduce((n, r) => n + costOf(r.classes, r.price), 0);
};

function summarize(records) {
  const models = new Map();
  const roles = new Map();
  for (const r of records) {
    const m = models.get(r.key) ?? { classes: zero(), price: r.price };
    addInto(m.classes, r.classes);
    models.set(r.key, m);
    roles.set(r.role, [...(roles.get(r.role) ?? []), r]);
  }
  const unpriced = [...new Set(records.filter((r) => !r.price).map((r) => r.key))].sort();
  return {
    byModel: Object.fromEntries([...models].sort(([a], [b]) => a.localeCompare(b))
      .map(([k, m]) => [k, { ...m.classes, cost: m.price ? costOf(m.classes, m.price) : null }])),
    byRole: Object.fromEntries([...roles].sort(([a], [b]) => a.localeCompare(b)).map(([role, rs]) => {
      const c = zero();
      for (const r of rs) addInto(c, r.classes);
      return [role, { ...c, total: CLASSES.reduce((n, k) => n + c[k], 0), cost: money(rs), complete: rs.every((r) => r.price) }];
    })),
    cost: money(records),
    complete: unpriced.length === 0,
    unpriced,
  };
}

// ---- Verify figures ----

/** The phase's folder, active or archived under a milestone; `name` is its slug or its number. */
function phaseDir(root, name) {
  const p = paths(root);
  const bases = [p.phases, ...list(join(p.dir, 'milestones')).map((m) => join(p.dir, 'milestones', m, 'phases'))];
  const num = /^\d+$/.test(name) ? `${name.padStart(2, '0')}-` : null;
  for (const base of bases) {
    const hit = list(base).find((d) => d === name || (num && d.startsWith(num)));
    if (hit) return join(base, hit);
  }
  return null;
}

function verifyFigures(entries) {
  const runs = entries.filter((e) => e.stage !== 'cheap');
  return {
    runs: runs.length,
    quick_check_fails: entries.filter((e) => e.stage === 'cheap' && e.passed === false).length,
    first: runs.length ? (runs[0].passed === true ? 'PASS' : 'FAIL') : null,
  };
}

// A `small` lean phase writes no VERDICTS.jsonl: its short check is in the run file's own result. It is
// counted as a verify run and marked, so it is never mistaken for a full verification.
function shortChecks(runs) {
  const checked = runs.filter((r) => typeof r.check === 'boolean');
  if (!checked.length) return null;
  return { runs: checked.length, quick_check_fails: 0, first: checked[0].check ? 'PASS' : 'FAIL', short_check: true };
}

// ---- Collection ----

function readRuns(dir, session, notes) {
  const runs = [];
  let folders = 0;
  for (const s of list(dir)) {
    if (session && !s.startsWith(session)) continue;
    const wf = join(dir, s, 'workflows');
    const files = list(wf).filter((f) => /^wf_.*\.json$/.test(f));
    if (files.length) folders++;
    for (const f of files) {
      const run = readJson(join(wf, f));
      if (!run || typeof run !== 'object') { notes.push(`${join(wf, f)} could not be read — that run is not listed`); continue; }
      runs.push({ sessionDir: join(dir, s), runId: run.runId ?? basename(f, '.json'), run });
    }
  }
  if (!folders) notes.push(`no recorded workflow run under ${dir}`);
  return runs;
}

function buildRun({ sessionDir, runId, run }, byFile, notes) {
  let args = run.args;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = null; } }
  const start = msOf(run.startTime);
  const agentDir = join(sessionDir, 'subagents', 'workflows', runId);
  const agents = [];
  for (const a of Array.isArray(run.workflowProgress) ? run.workflowProgress : []) {
    if (a?.type !== 'workflow_agent' || !a.agentId) continue;
    const file = join(agentDir, `agent-${a.agentId}.jsonl`);
    const meta = readJson(join(agentDir, `agent-${a.agentId}.meta.json`)) ?? {};
    const usage = byFile.get(file);
    if (!usage) notes.push(`run ${runId}: agent ${a.agentId} has no transcript — its tokens are not counted`);
    const from = msOf(a.startedAt) ?? usage?.min ?? null;
    const ms = Number.isFinite(a.durationMs) ? a.durationMs : usage?.max != null ? usage.max - usage.min : 0;
    agents.push({
      file, ms, from, to: from == null ? null : from + ms,
      role: roleOf({ label: a.label ?? meta.description, agentType: a.agentType ?? meta.agentType, phaseTitle: a.phaseTitle ?? meta.workflowPhase }),
    });
  }
  const wallMs = Number.isFinite(run.durationMs) ? run.durationMs : unionMs(agents.map((a) => [a.from, a.to]));
  const startMs = start ?? agents.map((a) => a.from).filter((x) => x != null).sort((a, b) => a - b)[0] ?? null;
  return {
    id: runId,
    workflow: run.workflowName ?? null,
    phase: args?.phase != null ? String(args.phase) : null,
    startMs,
    wallMs,
    agentMs: agents.reduce((n, a) => n + a.ms, 0),
    agents,
    agentDir: agentDir + sep,
    check: typeof run.result?.check?.passed === 'boolean' ? run.result.check.passed : null,
  };
}

export function collectStats(root, { since, session, configDirs } = {}) {
  const dirs = (configDirs?.length ? configDirs : [configDir()])
    .map((c) => join(c, 'projects', transcriptSlug(root)))
    .map((dir) => ({ dir, exists: existsSync(dir) }));
  const found = dirs.filter((d) => d.exists);
  if (!found.length) return { available: false, dir: dirs[0].dir, dirs };

  const files = found.flatMap((d) => transcriptFiles(d.dir, session));
  const sinceMs = since ? Date.parse(since) : null;

  let input = 0;
  let output = 0;
  let cacheCreate = 0;
  let cacheRead = 0;
  let turns = 0;
  let minTs = Infinity;
  let maxTs = -Infinity;

  // One API response is written as several lines (one per content block) sharing a message.id
  // and the same usage (#152): count each id once, keeping the last line's usage. A line
  // without an id is counted as it is.
  const byId = new Map();
  const loose = [];
  const byFile = new Map(); // file -> { min, max }, for agents with no recorded duration
  for (const f of files) {
    const span = { min: null, max: null };
    byFile.set(f, span);
    for (const obj of jsonLines(f)) {
      const ts = obj.timestamp ? Date.parse(obj.timestamp) : null;
      if (sinceMs != null && ts != null && ts < sinceMs) continue;
      const u = (obj.message && obj.message.usage) || obj.usage;
      if (u) {
        const id = obj.message && obj.message.id;
        const rec = { u, model: obj.message?.model ?? obj.model, file: f };
        if (id) byId.set(id, rec);
        else loose.push(rec);
      }
      if (ts != null) {
        if (ts < minTs) minTs = ts;
        if (ts > maxTs) maxTs = ts;
        if (span.min == null || ts < span.min) span.min = ts;
        if (span.max == null || ts > span.max) span.max = ts;
      }
    }
  }
  const messages = [...loose, ...byId.values()];
  for (const { u } of messages) {
    input += u.input_tokens || 0;
    output += u.output_tokens || 0;
    cacheCreate += u.cache_creation_input_tokens || 0;
    cacheRead += u.cache_read_input_tokens || 0;
    turns++;
  }

  const notes = [];
  const runs = new Map();
  for (const d of found) {
    for (const r of readRuns(d.dir, session, notes)) runs.set(r.runId, buildRun(r, byFile, notes));
  }
  const listed = [...runs.values()]
    .filter((r) => sinceMs == null || r.startMs == null || r.startMs >= sinceMs)
    .sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));

  const owner = new Map(); // agent transcript -> [run, role]
  for (const r of listed) for (const a of r.agents) owner.set(a.file, [r, a.role]);
  const inRun = new Map(listed.map((r) => [r, []]));
  const outside = [];
  const all = [];
  let assumed = 0;
  let uncounted = 0;
  for (const { u, model, file } of messages) {
    const c = classesOf(u);
    uncounted += c.uncounted;
    if (CLASSES.every((k) => !c.classes[k])) continue; // a synthetic, tokenless line is not unpriced usage
    if (c.assumed) assumed++;
    const price = priceRow(model, u);
    const name = normalizeModel(model) || 'unknown model';
    const key = price.id ?? (price.reason === 'no known price' ? name : `${name} (${price.reason})`);
    const hit = owner.get(file) ?? listed.filter((r) => file.startsWith(r.agentDir)).map((r) => [r, 'other'])[0];
    const role = hit ? hit[1] : file.includes(`${sep}subagents${sep}`) ? 'subagent' : 'orchestrator';
    const rec = { key, price: price.price, classes: c.classes, role };
    all.push(rec);
    if (hit) inRun.get(hit[0]).push(rec);
    else outside.push(rec);
  }
  if (assumed) notes.push(`${assumed} message(s) recorded no 5m/1h cache write split — priced at the 5m rate`);
  if (uncounted) notes.push(`${uncounted} usage iteration(s) of a type other than "message" are not counted`);

  const history = new Map(); // phase name -> entries, or null when it has no VERDICTS.jsonl
  const historyOf = (name) => {
    if (!history.has(name)) {
      const dir = phaseDir(root, name);
      const file = dir && join(dir, VERDICTS_FILE);
      history.set(name, file && existsSync(file) ? readHistory(file).entries : null);
    }
    return history.get(name);
  };
  const runViews = listed.map((r) => {
    const entries = r.phase != null ? historyOf(r.phase) : null;
    let verify;
    if (entries) {
      const end = r.startMs == null ? null : r.startMs + r.wallMs;
      verify = verifyFigures(entries.filter((e) => end != null && msOf(e.at) >= r.startMs && msOf(e.at) <= end));
    } else verify = shortChecks([r]) ?? verifyFigures([]);
    return {
      id: r.id, workflow: r.workflow, phase: r.phase, startedAt: r.startMs == null ? null : new Date(r.startMs).toISOString(),
      wallMs: r.wallMs, agentMs: r.agentMs, ...summarize(inRun.get(r)), verify,
    };
  });

  const groups = new Map();
  for (const r of listed) {
    const name = r.phase ?? '(none)';
    groups.set(name, [...(groups.get(name) ?? []), r]);
  }
  // A phase verified by hand has a history and no recorded run: it is still listed.
  if (!session && sinceMs == null) {
    for (const d of list(paths(root).phases)) {
      const known = [...groups.keys()].some((n) => phaseDir(root, n)?.endsWith(`${sep}${d}`));
      if (!known && historyOf(d)) groups.set(d, []);
    }
  }
  const phases = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, rs]) => {
    const entries = name === '(none)' ? null : historyOf(name);
    return {
      phase: name,
      runs: rs.map((r) => r.id),
      wallMs: unionMs(rs.map((r) => [r.startMs, r.startMs == null ? null : r.startMs + r.wallMs])),
      agentMs: rs.reduce((n, r) => n + r.agentMs, 0),
      ...summarize(rs.flatMap((r) => inRun.get(r))),
      verify: entries ? verifyFigures(entries) : shortChecks(rs) ?? verifyFigures([]),
    };
  });

  const recorded = summarize(listed.flatMap((r) => inRun.get(r)));
  const total = summarize(all);
  const wallMs = minTs !== Infinity && maxTs !== -Infinity ? maxTs - minTs : 0;
  const inputSide = input + cacheCreate + cacheRead;
  return {
    available: true,
    dir: found[0].dir,
    files: files.length,
    turns,
    input,
    output,
    cacheCreate,
    cacheRead,
    fresh: input + cacheCreate, // uncached input side
    cacheHitRatio: inputSide ? cacheRead / inputSide : 0,
    wallMs,
    dirs,
    runs: runViews,
    phases,
    roles: recorded.byRole,
    models: recorded.byModel,
    unattributed: summarize(outside),
    cost: total.cost,
    complete: total.complete,
    unpriced: total.unpriced,
    prices: PRICES,
    notes,
  };
}
