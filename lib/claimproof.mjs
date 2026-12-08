// What the repo shows about every phase and fix — the evidence `ac registry reconcile` rests on.
//
// A registry claim says "someone is working on phase 104"; only the repo can say whether the
// work is over. This module reads that answer off the filesystem and returns it as plain data,
// so `lib/reconcile.mjs` can stay pure (evidence arrives as an argument, never read there) and a
// test can hand it a hand-written object. It reads the filesystem and nothing else: no git, no
// registry, no network, and it never writes.
//
// Why the archive is read from the FOLDERS (`milestones/<m>/phases/<n>-*`) and not from
// `milestones/<m>/roadmap.json`: the archived roadmap may be missing, and `eachLocalPhase` in
// `lib/registry.mjs` walks roadmaps only. The folder is also what records the milestone a phase
// was REALLY archived under — a claim's own `milestone` can be stale (astrobot: 15 claims say
// milestone 5, their folders sit under milestone 14).
//
// Why `VERDICT.json` is parsed here and `readVerdict` (lib/verdict.mjs) is not used: that reader
// rejects any shape it does not know, and the plan must record whatever was seen, so a human
// reading it sees what the file said rather than "invalid".
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.mjs';
import { readJSON } from './util.mjs';
import { loadFixes } from './fixes.mjs';
import { VERDICT_FILE } from './verdict.mjs';

const dirs = (dir) => {
  try {
    return readdirSync(dir).filter((e) => {
      try { return statSync(join(dir, e)).isDirectory(); } catch { return false; }
    }).sort();
  } catch {
    return [];
  }
};

// `01-x` is phase 1; `12-x` is never phase 120 because the number is the whole digit run.
const phaseNumber = (name) => {
  const m = /^(\d+)-/.exec(name);
  return m ? Number(m[1]) : null;
};

const isFailed = (c) => c && (c.status === 'failed' || (c.status === 'carried' && c.last === 'failed'));

// What one folder's VERDICT.json says, as { file, passed, summary } — null when there is none.
function verdictOf(folderAbs, folderRel) {
  const abs = join(folderAbs, VERDICT_FILE);
  if (!existsSync(abs)) return null;
  const file = `${folderRel}/${VERDICT_FILE}`;
  let raw;
  let data;
  try {
    raw = readFileSync(abs, 'utf8');
    data = JSON.parse(raw);
  } catch {
    return { file, passed: null, summary: 'unreadable' };
  }
  if (data && typeof data === 'object' && typeof data.passed === 'boolean') {
    return { file, passed: data.passed, summary: data.passed ? 'passed' : 'failed' };
  }
  if (data && Array.isArray(data.criteria)) {
    const total = data.criteria.length;
    const failed = data.criteria.filter(isFailed).length;
    const ok = total - failed;
    return failed === 0
      ? { file, passed: true, summary: `passed (${ok}/${total} criteria)` }
      : { file, passed: false, summary: `failed (${ok}/${total} criteria passed)` };
  }
  return { file, passed: null, summary: `present: ${raw.replace(/\s+/g, ' ').trim().slice(0, 200)}` };
}

// Every `<n>-*` folder under `base`, as { number, folder, verdict }.
function phaseFolders(root, base) {
  const out = [];
  for (const name of dirs(base)) {
    const number = phaseNumber(name);
    if (number == null) continue;
    const abs = join(base, name);
    const rel = abs.slice(root.length + 1).split('\\').join('/');
    out.push({ number, folder: rel, verdict: verdictOf(abs, rel) });
  }
  return out;
}

export function collectEvidence(root) {
  const p = paths(root);
  const roadmap = readJSON(p.roadmap);
  const state = readJSON(p.state);

  const archived = [];
  const msDir = join(p.dir, 'milestones');
  for (const entry of dirs(msDir)) {
    if (!/^\d+$/.test(entry)) continue; // only an integer folder is a milestone
    for (const f of phaseFolders(root, join(msDir, entry, 'phases'))) {
      archived.push({ number: f.number, milestone: Number(entry), folder: f.folder, verdict: f.verdict });
    }
  }

  const fixesFile = loadFixes(root);
  const fixDirs = dirs(p.fixes_dir);
  return {
    current: Number.isInteger(roadmap && roadmap.milestone) ? roadmap.milestone : null,
    state_milestone: Number.isInteger(state && state.active_milestone) ? state.active_milestone : null,
    roadmap: ((roadmap && roadmap.phases) || []).map((ph) => ({
      number: ph.number, name: ph.name || '', milestone: ph.milestone ?? null, status: ph.status || null,
    })),
    archived,
    live: phaseFolders(root, p.phases),
    fixes: ((fixesFile && fixesFile.fixes) || []).map((f) => ({ id: f.id, status: f.status })),
    fix_archive: dirs(join(p.fixes_dir, 'archive')),
    fix_live: fixDirs.filter((d) => d !== 'archive'),
  };
}
