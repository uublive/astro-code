// Saved verify verdicts and the narrowing decision (ADR-079, amends ADR-031).
//
// Why this exists: a re-verify after a FAIL used to re-run the whole verifier even when one
// or two criteria were still unmet (#129: 33% of measured verifier cost). Nothing persisted
// between runs, so there was nothing to narrow FROM. `VERDICT.json` is that memory: one file
// per phase, beside CRITERIA.md, the latest verdict only, written solely by `ac verdict record`.
//
// The guarantee ADR-031 gave is kept, not traded: narrowing only makes a still-failing
// re-verify cheap. A PASS needs a FULL run — every criterion independently checked — and
// `verifiedGate` enforces that in code, so no carried or narrowed verdict can mark a phase
// verified however the prose around it reads (ce7b).
//
// Rules live here and only here (9173): the thresholds, the fingerprint, the mode decision
// and the gate. The workflow and `/astro-verify` both ask `ac verdict plan`; neither restates
// a number.
//
// The commit-ordering trap (D6): the verdict file records the commit it GRADED, so HEAD is
// read BEFORE the write; the verdict is then committed on its own (path-limited), which
// moves HEAD one commit past the graded one. The gate therefore cannot demand
// `commit === HEAD`; it demands that the graded commit is an ancestor of HEAD and that
// nothing outside `.astrocode/` changed since. A failed commit (no repo, a hook) leaves the
// file written and reports `committed: false` — fail soft (b940).
//
// Phase 52 (amends ADR-079 for the after-PASS case): a verify after a recorded FULL PASS is
// TARGETED. `chooseMode` computes from the diff since that PASS the floor of criteria the change
// can affect (named files via `lib/impact.mjs`, unmapped criteria, suite criteria, test-strength
// criteria whose mutate scope changed); the verifier may only widen it. Everything else is carried
// from the phase's most recent full PASS (`base`, kept in VERDICT.json), one hop only. ADR-079 stays
// exactly as it was for the re-verify after a FAIL: a FAIL always takes precedence over targeting.
// One decider (`chooseMode`), one scope gatherer (`gatherScope`) shared by plan, record and gate.
//
// Phase 47 (ADR-083) adds optional mutation evidence per criterion. The rules for it live
// here too and nowhere else (9173): the `[mutation]` heading marker (`testStrengthIds`), the
// evidence contract (`MUTANT_STATUSES`, `TRIAGES`, `validateMutation`) and the pass bar
// (`mutationGate`). The bar is a code gate, not prose (ce7b): a test-gap survivor, an
// unjustified equivalent, a capped or incomplete run can never be recorded as a passing
// criterion however the verifier words it. Structural junk is refused outright; a breach of
// the bar is SAVED as `failed` with a `refused` reason, so the remediation loop sees why.
// `version` stays 1: the field is additive.
//
// Phase 49 (ADR-085, amends ADR-084's tag-only gate): the tool's result is the bar for EVERY
// test-strength criterion, tagged or not. One gate (`mutationGate`), four ways in, and the mark
// is sticky per phase. A criterion is test-strength ("marked") when (1) its heading carries
// `[mutation]`, (2) the verifier declares `test_strength: true` on it, (3) the verdict carries
// mutation evidence for it (using the tool's result IS using it for test strength, so the
// verifier forgetting the flag cannot lower the bar), or (4) the prior verdict marked it. The
// mark lives in the committed per-phase VERDICT.json entry, so a later verdict, a fresh clone or
// a re-run of /astro-verify cannot drop it, and another phase's same-numbered criterion is not
// touched (ce7b: code holds the mark; prose only tells the verifier to declare it). A
// `--survivors` re-run is a partial run: its evidence is refused outright, and a pass is refused
// when code changed since the last full run — the recorded verdict is always a full run (ADR-083).
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { paths } from './paths.mjs';
import { git, gitOk } from './git.mjs';
import { withLock, atomicWriteJSON, atomicWriteText, assertSafeSlug } from './util.mjs';
import { VERDICTS_FILE, appendHistory, readHistory, flappingOf } from './verdicthistory.mjs';
import { findFix, leanFixes } from './fixes.mjs';
import { redactSecrets } from './redact.mjs';
import { criterionPaths, touches, trackedFiles, diffSince, edgeIds, suiteIds, suiteCommandsFor, mutateScopeFiles } from './impact.mjs';
import { verifyFullSuite, targetedCommandTemplate, leanMode } from './config.mjs';
import { leanRuns, leanLimit, leanStep, recheckFloor, leanOutcome, seriousAnchor, seriousOf } from './lean.mjs';
import { loadRoadmap } from './roadmap.mjs';
import { targetedTests } from './targeted.mjs';

// ---- Fast mode (phase 57, ADR-094; amends ADR-079/089/091/093) ----
// With `verify.full_suite: milestone` (the default) a phase PASS never needs the full suite. It needs the
// phase's TARGETED test set (lib/targeted.mjs) green on the graded commit, as a receipt `ac verdict cheap`
// wrote (lib/receipts.mjs `targetedEvidence`); `recordVerdict` never runs tests itself, so a commit
// with no fresh `ac verdict cheap` is refused (`fast.refused`), never guessed green. A suite criterion is
// not deferred (ADR-090 stands) but CARRIED to the milestone full check: its entry is `carried` /
// `full_check: 'milestone'`, met only while the verdict is fast AND the project is still in fast mode. The
// verdict records `fast: { mode, tests, command, receipt, reason?, refused? }`; a verdict WITHOUT `fast`
// (a phase verified before this change) passes the gate exactly as before, in either mode. A fast PASS
// records `base: { run, commit, fast: true }`: usable as a one-hop base in fast mode, and treated as no base
// in `phase` mode (it never saw the full suite, so a per-phase verify must not carry from it). In `phase`
// mode every branch below is skipped and ADR-079/089/091/093 behave exactly as they did.
export const VERDICT_FILE = 'VERDICT.json';
const isFast = (root) => verifyFullSuite(root) === 'milestone';

/** The latest verdict's `fast` object, or null (no verdict, or one recorded before fast mode). */
export function fastVerdictOf(root, slug) {
  assertSafeSlug(slug);
  return readVerdict(verdictFile(root, slug)).verdict?.fast ?? null;
}

// Narrowing is allowed only while few criteria are unmet: at most MAX_NARROW_UNMET, and at
// most a third of all criteria. Past either, the failing set is no longer "a small local
// miss" and a narrowed pass saves little while a broad regression hides. Integer maths only:
// `unmet * NARROW_DENOMINATOR <= total`.
export const MAX_NARROW_UNMET = 3;
export const NARROW_DENOMINATOR = 3;

// Targeted verify (phase 52): past this many changed files, or when over half of the criteria are
// affected, the diff is broad and a targeted run saves little while a regression hides. Integer
// maths only: `affected * TARGETED_DENOMINATOR > total` goes full.
export const MAX_TARGETED_FILES = 20;
export const TARGETED_DENOMINATOR = 2;

const STATUSES = new Set(['passed', 'failed', 'carried', 'deferred']);
const MODES = new Set(['full', 'narrowed', 'targeted']);
// The modes `ac verdict record --result` accepts.
const RESULT_MODES = new Set(['full', 'narrowed', 'targeted']);
const RECEIPT_KEY = /^[0-9a-f]{64}$/;
const sameRef = (a, b) => !!a && !!b && a.run === b.run && a.commit === b.commit;
const sha7 = (c) => String(c ?? '').slice(0, 7);
const EVIDENCES = new Set(['observed', 'carried']);

// ---- Deferral (phase 54, ADR-090) ----
// A human may defer a FAILED `[edge]` criterion into a tracked fix (`ac verdict defer`, lib/defer.mjs).
// Everything that decides whether a deferral is legal lives here, in ONE function (`canDefer`), and
// record, the verified gate and the defer verb all call it (9173, 333f/ce7b): prose never decides.
// A verifier can never defer: its result is refused if it carries `deferred`, `status: 'deferred'` or
// `fix_id`. The entry status `deferred` is written only by lib/defer.mjs.
// ---- The cheap first pass (phase 54, ADR-091) ----
// `stage: 'cheap'` marks a verdict whose evidence is the cheap first pass (lib/cheappass.mjs). Cheap
// evidence can FAIL a run, never pass one: a cheap result is forced to `narrowed`, a criterion
// reported passed from the cheap stage is treated as unreported, an unreported criterion with no
// prior entry is `carried` with `last: 'unobserved'` (so a first-run cheap FAIL lists only what it
// saw, and the targeted gate still counts it unmet), and `verifiedGate` refuses any such verdict.
const EVIDENCE_MAX_CHARS = 2000;
const clipEvidence = (x) => redactSecrets(String(x)).slice(0, EVIDENCE_MAX_CHARS);

/**
 * The CRITERIA.md the tag was registered in, for the pre-registration check: the blob in the first
 * commit that ADDED the phase's PLAN.md (the bar must predate the plan, D2). With no committed PLAN.md
 * the committed HEAD blob, and with none of that the current text. A git failure REFUSES (fail
 * closed): a bar nobody can prove was fixed early is not fixed. `{ text }` or `{ error }`.
 */
export function deferReference(root, slug, current = '') {
  assertSafeSlug(slug);
  const dir = relative(root, join(paths(root).phases, slug));
  const log = git(['log', '--diff-filter=A', '--format=%H', '--', join(dir, 'PLAN.md')], { cwd: root });
  if (log.status !== 0) return { error: 'git could not read the plan history, so the pre-registered tag cannot be checked — refusing (fail closed)' };
  const sha = log.stdout.split('\n').filter(Boolean).pop();
  if (sha) {
    const r = git(['show', `${sha}:./${join(dir, 'CRITERIA.md')}`], { cwd: root });
    return r.status === 0 ? { text: r.stdout }
      : { error: 'CRITERIA.md did not exist when the plan was committed, so no tag was pre-registered — refusing (fail closed)' };
  }
  const r = git(['show', `HEAD:./${join(dir, 'CRITERIA.md')}`], { cwd: root });
  return { text: r.status === 0 ? r.stdout : current };
}

/**
 * `{ ok, reason }` — may criterion `id` be deferred? The checks run in this order and the first
 * failure is the reason (b940): (1) tagged `[edge]` now — untagged and `[core]` are core; (2) not a
 * suite criterion, by tag, command, phrase, or a sticky `suite` mark on the verdict; (3) edge when
 * the phase was PLANNED (`deferReference`), so a tag added after a FAIL cannot bend the bar (D2).
 * `verdict` (the sticky marks) and `ref` (a `deferReference` result) may be passed to avoid re-reading.
 */
export function canDefer(root, slug, id, text, { verdict, ref } = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!parseCriteriaIds(text).includes(id)) return no(`${id} is not a criterion of this phase`);
  if (!edgeIds(text).includes(id)) return no(`${id} is a core criterion — never deferrable (only a criterion tagged [edge] in its heading when the phase was planned is)`);
  const v = verdict !== undefined ? verdict : readVerdict(verdictFile(root, slug)).verdict;
  if (suiteIds(text).includes(id) || (v?.criteria ?? []).some((c) => c.id === id && c.suite === true)) {
    return no(`${id} is a suite criterion — never deferrable`);
  }
  const r = ref ?? deferReference(root, slug, text);
  if (r.error) return no(r.error);
  if (!edgeIds(r.text).includes(id)) return no(`${id} was tagged edge after the plan existed — the bar is fixed at pre-registration (D2)`);
  return { ok: true, reason: null };
}

// ---- Mutation evidence contract (phase 47, ADR-083) ----
// Statuses every mutant lands in. Timeouts count as killed (the tool saw the change);
// `survived` and `no-coverage` are the survivors a verifier must triage.
export const MUTANT_STATUSES = ['killed', 'survived', 'timeout', 'no-coverage', 'error'];
export const SURVIVOR_STATUSES = ['survived', 'no-coverage'];
// `not-configured` (phase 48): the tool is installed but cannot run without configuration. It is
// deliberately NOT a fallback outcome below — an installed tool forbids hand-made mutants (D3), so
// the gate refuses a pass on it like any other non-clean outcome.
export const MUTATION_OUTCOMES = ['clean', 'survivors', 'incomplete', 'no-scope', 'tool-missing', 'no-tool', 'not-configured', 'error'];
// Outcomes where "no tool evidence" is legitimate and the AI-mutant fallback may stand.
export const FALLBACK_OUTCOMES = ['tool-missing', 'no-tool', 'no-scope'];
export const TRIAGES = ['test-gap', 'equivalent'];

/**
 * Criterion ids whose heading carries the `[mutation]` test-strength tag
 * (`### C4 [mutation] — claim`), unique, in file order. Heading line only, case-insensitive:
 * a mention in a body line never opts a criterion in. The one matcher for the marker.
 */
export function testStrengthIds(text) {
  const ids = [];
  // The tag is the token right after the id (`### C4 [mutation] — …`, as the criteria author
  // writes it). A heading that only talks about the tag (`only \`[mutation]\`-tagged criteria…`)
  // is not tagged: matching it anywhere made such a criterion demand mutation evidence. Spaces
  // and tabs only — `\s` would reach a `[mutation]` at the start of the next (body) line.
  for (const m of String(text ?? '').matchAll(/^#{1,6}[ \t]*(C\d+)[ \t]*\[mutation\]/gim)) {
    const id = m[1].toUpperCase();
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export const oneLine = (x) => typeof x === 'string' && x.trim() !== '' && !/[\r\n]/.test(x);

/** Structural check only (throws). The semantic bar is `mutationGate`. */
export function validateMutation(m, id = '?') {
  const bad = (why) => { throw new Error(`criterion ${id}: mutation evidence ${why}`); };
  if (!isObj(m)) bad('must be an object');
  if (!isObj(m.counts)) bad('needs counts{}');
  for (const k of MUTANT_STATUSES) {
    if (!Number.isInteger(m.counts[k]) || m.counts[k] < 0) bad(`counts.${k} must be a non-negative integer`);
  }
  if (!Array.isArray(m.survivors)) bad('needs survivors[]');
  for (const s of m.survivors) {
    if (!isObj(s)) bad('survivors must be objects');
    if (s.triage !== undefined && !TRIAGES.includes(s.triage)) bad(`has an unknown triage "${s.triage}"`);
  }
  if (m.outcome !== undefined && !MUTATION_OUTCOMES.includes(m.outcome)) bad(`has an unknown outcome "${m.outcome}"`);
  if (m.fallback != null && !isObj(m.fallback)) bad('fallback must be an object or null');
}

// The run a verdict's evidence must match (C9). The gate used to check only that the evidence
// agreed with itself, so an edited survivor list (padded, a field dropped, a path respelled, a
// survivor invented, counts lowered) could hide one nobody triaged. `ac mutate` now keeps what
// the tool actually produced, per phase, and `ac verdict record` binds the evidence to it.
// Local, never committed (`.astrocode/.local/`, its own `.gitignore`): it is this machine's run.
// Every file one `ac mutate` run leaves lives beside the kept run (phase 48 D7, P7), named from
// ONE function so the log, the full list and the generated configs can never drift apart.
export function mutateRunPaths(root, slug) {
  const dir = join(paths(root).local, 'mutate-runs');
  const at = (ext) => join(dir, `${slug}.${ext}`);
  return {
    dir, run: at('json'), log: at('log'), list: at('mutants.jsonl'),
    strykerConfig: at('stryker.config.mjs'), gremlinsReport: at('gremlins.json'),
    // Stryker's own report of the last full run, and the incremental file `--survivors` crafts from it.
    strykerReport: at('stryker-report.json'), strykerIncremental: at('stryker-incremental.json'),
    // phase 49: the last `--survivors` re-run. Never the file the gate binds to.
    partial: at('survivors.json'),
  };
}

/** Create `.astrocode/.local/mutate-runs/` and the `.gitignore` (`*`) that keeps it uncommitted. */
export function ensureLocalDir(root) {
  const gi = join(paths(root).local, '.gitignore');
  mkdirSync(mutateRunPaths(root, 'x').dir, { recursive: true });
  if (!existsSync(gi)) atomicWriteText(gi, '*\n');
}

const mutateRunFile = (root, slug) => mutateRunPaths(root, slug).run;
const normPath = (f) => String(f ?? '').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
const survivorKey = (s) => [normPath(s.file), Number(s.line) || 0, s.mutator, s.status, String(s.id ?? '')].join('\0');

// Phase 49: per-survivor fields beyond the binding five. `survivorKey`/`matchesRun` read only the
// binding five, so adding these cannot loosen ADR-083; they let `ac mutate judge` resolve an
// identity key and `--survivors` re-select a mutant without re-parsing the tool's report.
const RUN_SURVIVOR_EXTRA = ['key', 'fn', 'kind', 'text_only', 'group', 'name', 'loc', 'col', 'line_text', 'replacement', 'replacement_line'];
function runPayload(res) {
  return {
    head: res.head ?? null, tool: res.tool?.id ?? null, outcome: res.outcome, capped: !!res.capped,
    complete: !!res.complete, counts: res.counts, tool_installed: !!res.tool_installed,
    started_at: res.started_at ?? null,
    survivors: (res.survivors ?? []).map((s) => {
      const o = { file: s.file, line: s.line, mutator: s.mutator, status: s.status, id: String(s.id ?? '') };
      for (const k of RUN_SURVIVOR_EXTRA) if (s[k] !== undefined) o[k] = s[k];
      return o;
    }),
  };
}

/** Keep the facts of one `ac mutate` run for the verdict gate. Never throws. */
export function saveMutateRun(root, slug, res) {
  try {
    ensureLocalDir(root);
    atomicWriteJSON(mutateRunFile(root, slug), runPayload(res));
  } catch { /* the gate then refuses for lack of a run — visible, never a crash */ }
}

/** Keep a `--survivors` re-run beside — never over — the kept full run. Never throws. */
export function savePartialRun(root, slug, res) {
  try {
    ensureLocalDir(root);
    atomicWriteJSON(mutateRunPaths(root, slug).partial, { ...runPayload(res), partial: true, base_run: res.base_run ?? null });
  } catch { /* a partial run is display only; losing it loses nothing the gate reads */ }
}

/** The last `--survivors` re-run for this phase, or null. */
export function readPartialRun(root, slug) {
  try { return JSON.parse(readFileSync(mutateRunPaths(root, slug).partial, 'utf8')); } catch { return null; }
}

/** The last kept run for this phase, or null. */
export function readMutateRun(root, slug) {
  try { return JSON.parse(readFileSync(mutateRunFile(root, slug), 'utf8')); } catch { return null; }
}

/** Does the evidence describe the kept run exactly? `{ ok }` or `{ ok: false, reason }`. */
function matchesRun(m, run) {
  const no = (reason) => ({ ok: false, reason });
  if (!run) return no('no `ac mutate` run on record for this phase on this machine — run `ac mutate <n> --json`, then record its evidence');
  if (m.head !== run.head) return no(`evidence is for commit ${String(m.head).slice(0, 7)} but the last \`ac mutate\` run graded ${String(run.head).slice(0, 7)}`);
  if (m.outcome !== run.outcome) return no(`evidence says outcome "${m.outcome}" but the \`ac mutate\` run says "${run.outcome}"`);
  if (m.fallback) {
    // no-scope with the tool installed is "nothing for the tool to judge", never a pass (ADR-084).
    if (run.tool_installed) return no('a mutation tool is installed, so a no-scope run is not a pass — bring the code under test into scope with mutation.files and run `ac mutate` again');
    return { ok: true };
  }
  if (!!m.capped !== run.capped || (m.complete === true) !== run.complete) return no('evidence and the `ac mutate` run disagree on capped/complete');
  for (const k of MUTANT_STATUSES) {
    if ((m.counts?.[k] ?? 0) !== (run.counts?.[k] ?? 0)) return no(`evidence counts ${m.counts?.[k] ?? 0} "${k}" but the \`ac mutate\` run counted ${run.counts?.[k] ?? 0}`);
  }
  const want = run.survivors.map(survivorKey).sort();
  const got = m.survivors.map(survivorKey).sort();
  const show = (k) => { const [f, l, mu, , id] = k.split('\0'); return `${f}:${l} ${mu}${id ? ` #${id}` : ''}`; };
  const missing = want.filter((k, i, a) => a.indexOf(k) === i && got.filter((g) => g === k).length < want.filter((w) => w === k).length);
  if (missing.length) return no(`survivor ${show(missing[0])} from the \`ac mutate\` run is not triaged`);
  const extra = got.filter((k, i, a) => a.indexOf(k) === i && got.filter((g) => g === k).length > want.filter((w) => w === k).length);
  if (extra.length) return no(`survivor ${show(extra[0])} is not one the \`ac mutate\` run produced (or is listed twice)`);
  return { ok: true };
}

/**
 * Pure pass bar. `{ ok: true }` or `{ ok: false, reason }`. Applies to a criterion that is
 * marked test-strength (tag, declaration, evidence or sticky mark) AND is reported passed;
 * callers skip the rest. `label` words the "no evidence" refusal for the way it was marked.
 */
export function mutationGate({ marked, mutation, run, label = '[mutation]' }) {
  const no = (reason) => ({ ok: false, reason });
  const m = mutation;
  if (!m) return marked ? no(`marked ${label} but no mutation evidence was recorded`) : { ok: true };
  // A `--survivors` re-run is a partial picture on top of a full run, never a verdict (ADR-085).
  if (m.partial === true) return no('a `--survivors` run is a partial re-test, never the recorded verdict — run `ac mutate <n>` and record that');
  // `run` undefined = a pure check of the evidence alone; `ac verdict record` always passes the
  // kept run (null when there is none), so a recorded pass is always bound to a real run.
  if (run !== undefined) { const b = matchesRun(m, run); if (!b.ok) return b; }
  if (m.fallback) {
    if (!FALLBACK_OUTCOMES.includes(m.outcome)) {
      return no(`fallback is only allowed for ${FALLBACK_OUTCOMES.join('/')}, not outcome "${m.outcome}"`);
    }
    if (!oneLine(m.fallback.reason)) return no('fallback needs a one-line reason');
    // A fallback means the tool produced NO evidence; real run counts or survivors beside it are a contradiction.
    if (m.survivors.length || MUTANT_STATUSES.some((k) => m.counts[k] > 0)) {
      return no('fallback evidence must carry no tool mutants — counts and survivors come from a real run');
    }
    return { ok: true };
  }
  if (m.capped) return no(`run was capped at ${m.cap_seconds ?? '?'}s — a capped run is never all killed`);
  if (m.complete !== true) return no('run is not complete — not every mutant ran');
  if (m.outcome !== 'clean' && m.outcome !== 'survivors') return no(`outcome is "${m.outcome}", not clean or survivors`);
  const total = MUTANT_STATUSES.reduce((n, k) => n + m.counts[k], 0);
  if (total === 0) return no('zero mutants ran — nothing was tested');
  const expected = SURVIVOR_STATUSES.reduce((n, k) => n + m.counts[k], 0);
  if (m.survivors.length !== expected) {
    return no(`${m.survivors.length} survivors listed but counts say ${expected} — every survivor must be triaged`);
  }
  // Same length is not enough: a survivor listed twice would hide one never triaged. Each
  // status must add up, and no survivor may appear twice (the tool's mutant id tells apart
  // mutants that share file, line and mutator).
  for (const k of SURVIVOR_STATUSES) {
    const n = m.survivors.filter((s) => s.status === k).length;
    if (n !== m.counts[k]) return no(`${n} "${k}" survivors listed but counts say ${m.counts[k]} — every survivor must be triaged`);
  }
  const seen = new Set();
  for (const s of m.survivors) {
    const key = [s.file, s.line, s.mutator, s.status, s.id ?? ''].join('\0');
    if (seen.has(key)) return no(`survivor ${s.file}:${s.line} ${s.mutator}${s.id ? ` #${s.id}` : ''} is listed twice — every survivor must be triaged once`);
    seen.add(key);
  }
  for (const s of m.survivors) {
    const at = `${s.file}:${s.line} ${s.mutator}${s.id ? ` #${s.id}` : ''}`;
    if (s.triage === 'test-gap') return no(`survivor ${at} is a test-gap`);
    if (s.triage !== 'equivalent') return no(`survivor ${at} is untriaged`);
    if (!oneLine(s.justification)) return no(`survivor ${at} is equivalent without a one-line justification`);
  }
  return { ok: true };
}

/** Criterion ids from CRITERIA.md headings (`### C3 — …`), unique, in file order. */
export function parseCriteriaIds(text) {
  const ids = [];
  for (const m of String(text ?? '').matchAll(/^#{1,6}\s*(C\d+)\b/gm)) {
    if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

/** Fingerprint of the exact CRITERIA.md bytes: any edit, even one character, changes it. */
export function criteriaHash(text) {
  return 'sha256:' + createHash('sha256').update(text).digest('hex');
}

export const criteriaFile = (root, slug) => join(paths(root).phases, slug, 'CRITERIA.md');
export const verdictFile = (root, slug) => join(paths(root).phases, slug, VERDICT_FILE);
const historyFile = (root, slug) => join(paths(root).phases, slug, VERDICTS_FILE);

const validRef = (b) => isObj(b) && Number.isInteger(b.run) && typeof b.commit === 'string' && b.commit !== '';

/**
 * The phase's most recent full PASS as `{ run, commit }`, or null. A verdict written before phase 52
 * has no `base` key: a full verdict whose every entry passed is its own base, anything else is none.
 * The one place for that rule (9173).
 */
export function baseOf(verdict) {
  if (!verdict) return null;
  if ('base' in verdict) return verdict.base ?? null;
  const full = verdict.mode === 'full' && verdict.criteria.every((c) => c.status === 'passed');
  return full ? { run: verdict.run, commit: verdict.commit } : null;
}

/** Total: never throws. `{ verdict, reason }` — verdict is null with a reason when unusable. */
export function readVerdict(file) {
  if (!existsSync(file)) return { verdict: null, reason: 'no saved verdict' };
  let v;
  try {
    v = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { verdict: null, reason: 'saved verdict is unreadable' };
  }
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.version !== 1) {
    return { verdict: null, reason: 'saved verdict has an unknown version' };
  }
  if (v.stage !== undefined && v.stage !== 'cheap') return { verdict: null, reason: 'saved verdict is malformed' };
  if (!MODES.has(v.mode) || !Number.isInteger(v.run) || !Array.isArray(v.criteria)
      || !v.criteria.every((c) => c && typeof c.id === 'string' && STATUSES.has(c.status)
        && (c.test_strength === undefined || typeof c.test_strength === 'boolean')
        && (c.suite === undefined || typeof c.suite === 'boolean')
        && (c.evidence === undefined || EVIDENCES.has(c.evidence))
        && (c.full_check === undefined || c.full_check === 'milestone')
        && (c.status !== 'deferred' || (typeof c.fix_id === 'string' && c.fix_id !== '')))
      || (v.fast !== undefined && !isObj(v.fast))
      || (v.base !== undefined && v.base !== null && !validRef(v.base))) {
    return { verdict: null, reason: 'saved verdict is malformed' };
  }
  return { verdict: v, reason: null };
}

const failingOf = (v) => v.criteria
  .filter((c) => c.status === 'failed' || (c.status === 'carried' && c.last === 'failed'))
  .map((c) => c.id);

const isAncestor = (root, sha) =>
  typeof sha === 'string' && /^[0-9a-f]{4,64}$/i.test(sha)
  && gitOk(['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: root });

/**
 * Pure mode decision. Rules run cheapest first; the first that fires decides.
 * `ancestor` is a boolean the caller computed from git. The ADR-079 narrowing branch is untouched
 * (a latest verdict with an unmet criterion); the targeted rules only run when nothing is unmet.
 */
export function chooseMode({
  full, ids, verdict, verdictReason, hash, ancestor,
  base, baseAncestor, changed, paths: idPaths, suite = [], strength = [], scope = [], fastSuite = [],
}) {
  const fullBecause = (reason) => ({ mode: 'full', reason, first: [] });
  if (full) return fullBecause('--full passed');
  if (!ids || ids.length === 0) return fullBecause('no criterion ids in CRITERIA.md');
  if (!verdict) return fullBecause(verdictReason || 'no saved verdict');
  if (verdict.criteria_sha !== hash) return fullBecause('CRITERIA.md changed since the saved verdict');
  const failing = failingOf(verdict);
  if (failing.length > 0) {
    if (failing.some((id) => !ids.includes(id))) {
      return fullBecause('an unmet criterion is no longer in CRITERIA.md');
    }
    if (!ancestor) return fullBecause('the saved verdict commit is not an ancestor of HEAD');
    const unmet = failing.length;
    if (unmet > MAX_NARROW_UNMET || unmet * NARROW_DENOMINATOR > ids.length) {
      return fullBecause(`too many unmet criteria (${unmet} of ${ids.length})`);
    }
    return { mode: 'narrowed', reason: `${unmet} of ${ids.length} unmet`, first: ids.filter((id) => failing.includes(id)) };
  }
  // ---- targeted (phase 52): nothing unmet, so compare against the most recent full PASS ----
  if (!base) return fullBecause('no full PASS on record to carry from');
  if (baseAncestor !== true) return fullBecause('the full PASS commit is not an ancestor of HEAD');
  if (!Array.isArray(changed)) return fullBecause('the diff since the full PASS is unavailable');
  if (changed.length > MAX_TARGETED_FILES) {
    return fullBecause(`broad diff: ${changed.length} files changed since the full PASS (over ${MAX_TARGETED_FILES})`);
  }
  const of = (id) => idPaths?.get(id) ?? [];
  const affected = ids.filter((id) => touches(of(id), changed));
  if (affected.length * TARGETED_DENOMINATOR > ids.length) {
    return fullBecause(`broad diff: ${affected.length} of ${ids.length} criteria affected (over half)`);
  }
  const hit = scope.filter((f) => changed.includes(f));
  const why = {};
  for (const id of ids) {
    if (fastSuite.includes(id)) continue; // ADR-094: in fast mode a suite criterion is never in the floor
    const named = changed.filter((f) => touches(of(id), [f]));
    if (named.length) why[id] = `named file changed: ${named[0]}`;
    else if (suite.includes(id)) why[id] = 'suite criterion: observe it, or cite a receipt (ac suite receipt)';
    else if (of(id).length === 0) why[id] = 'names no files';
    else if (strength.includes(id) && hit.length) why[id] = `test-strength: mutate scope changed (${hit[0]})`;
  }
  const floor = ids.filter((id) => why[id] !== undefined);
  if (floor.length === ids.length) return fullBecause('every criterion is in the floor');
  if (floor.length === 0 && changed.length > 0) return fullBecause('the diff touches no criterion\'s files');
  const floorWhy = Object.fromEntries(floor.map((id) => [id, why[id]]));
  return {
    mode: 'targeted',
    reason: `${floor.length} of ${ids.length} criteria affected since full PASS at ${String(base.commit).slice(0, 7)} (run ${base.run})`,
    first: [], floor, why: floorWhy,
    carry: ids.filter((id) => !floor.includes(id)).map((id) => ({ id, from: { run: base.run, commit: base.commit } })),
  };
}

/**
 * Collect every input once and decide: the single scope gatherer shared by plan, record and gate
 * (9173). Git is only asked for what the rules reach. Never throws on a bad/absent verdict.
 */
export function gatherScope(root, slug, { full = false } = {}) {
  assertSafeSlug(slug);
  const cfile = criteriaFile(root, slug);
  const text = existsSync(cfile) ? readFileSync(cfile, 'utf8') : '';
  const ids = parseCriteriaIds(text);
  const { verdict, reason } = readVerdict(verdictFile(root, slug));
  const hash = text ? criteriaHash(text) : null;
  const ancestor = verdict ? isAncestor(root, verdict.commit) : false;
  const fastMode = isFast(root);
  const base0 = baseOf(verdict);
  // ADR-094: a fast PASS never saw the full suite, so in `phase` mode it is no base at all.
  const base = base0?.fast === true && !fastMode ? null : base0;
  const input = { full, ids, verdict, verdictReason: reason, hash, ancestor, base };
  const reaches = !full && ids.length > 0 && verdict && verdict.criteria_sha === hash && failingOf(verdict).length === 0 && base;
  let paths = new Map();
  let suite = [];
  let strength = [];
  let scope = [];
  let changed;
  if (reaches) {
    input.baseAncestor = isAncestor(root, base.commit);
    changed = input.baseAncestor ? diffSince(root, base.commit) : null;
    paths = criterionPaths(text, trackedFiles(root));
    const marked = (k) => verdict.criteria.filter((c) => c[k] === true).map((c) => c.id);
    suite = ids.filter((id) => suiteIds(text).includes(id) || marked('suite').includes(id));
    strength = ids.filter((id) => testStrengthIds(text).includes(id) || marked('test_strength').includes(id));
    if (strength.length) scope = mutateScopeFiles(root, slug);
    Object.assign(input, { changed, paths, suite, strength, scope, fastSuite: fastMode ? suite : [] });
  }
  const decision = chooseMode(input);
  const unmapped_files = decision.mode === 'targeted'
    ? changed.filter((f) => !ids.some((id) => touches(paths.get(id) ?? [], [f]))) : [];
  return {
    text, ids, verdict, base, decision, changed: decision.mode === 'targeted' ? changed : [], unmapped_files,
    paths, suite, strength, scope, fastMode,
  };
}

/**
 * Phase 54 (D6, ce7b): a "broad fix" claim is checked in CODE, not taken on the verifier's word. The
 * bug it prevents: astrobot 104 run 5 onward, every re-verify was full because the verifier declared
 * every fix broad, which silently turned narrowing off. A claim is supported only when `files` is a
 * non-empty list, at least one named file is in the diff since the verdict it would narrow from
 * (the saved verdict's commit for a narrowed plan, the base for a targeted one), and that changed
 * file is named by some criterion's file map (`lib/impact.mjs`). Anything else is refused with the
 * reason naming which condition failed (b940). One function, shared by plan and record (9173).
 */
export function broadClaim(root, slug, files, g = gatherScope(root, slug)) {
  const no = (reason) => ({ ok: false, reason });
  const named = [...new Set((Array.isArray(files) ? files : []).filter((f) => typeof f === 'string' && f.trim()).map(normPath))];
  if (!named.length) return no('no files named — a broad claim must list the changed files that make the fix broad');
  const from = g.decision.mode === 'targeted' ? g.base?.commit : g.verdict?.commit;
  if (!from) return no('there is no earlier verdict to compare the named files against');
  const changed = diffSince(root, from);
  if (!changed) return no(`git could not diff ${sha7(from)}..HEAD, so the named files cannot be checked`);
  const inDiff = named.filter((f) => changed.includes(f));
  if (!inDiff.length) return no(`none of the named files (${named.join(', ')}) changed since ${sha7(from)}`);
  const map = criterionPaths(g.text, trackedFiles(root));
  const mapped = inDiff.filter((f) => g.ids.some((id) => touches(map.get(id) ?? [], [f])));
  if (!mapped.length) return no(`${inDiff.join(', ')} changed since ${sha7(from)}, but no criterion's file map names ${inDiff.length > 1 ? 'any of them' : 'it'}`);
  const hit = g.ids.filter((id) => mapped.some((f) => touches(map.get(id) ?? [], [f])));
  return { ok: true, reason: `broad fix: ${mapped.join(', ')} changed since ${sha7(from)} and ${hit.join(', ')} rest${hit.length === 1 ? 's' : ''} on ${mapped.length > 1 ? 'them' : 'it'}`, files: mapped };
}

// ---- Lean mode (phase 61, ADR-098; amends ADR-079 and ADR-090 for lean projects only) ----
// One verification, one re-check, counted for the whole phase from the committed history, so a new
// session, a re-plan or the opt-in switched off and on cannot reset it. The rules are pure functions in
// lib/lean.mjs; here they meet the files. Every branch is behind `leanMode(root)`.
const HISTORY_DAMAGED = 'the verdict history is missing or damaged — a lean phase cannot count its runs; restore VERDICTS.jsonl from git';

/** `{ runs, quickFails, first, latest, ph, limit, step }`. Throws when the history cannot be trusted. */
function leanContext(root, slug) {
  const hfile = historyFile(root, slug);
  const history = readHistory(hfile);
  const vfile = verdictFile(root, slug);
  if (existsSync(vfile)) {
    const run = readVerdict(vfile).verdict?.run ?? 0;
    const last = Math.max(0, ...history.entries.map((e) => Number(e.run) || 0));
    if (!existsSync(hfile) || history.damaged || last < run) throw new Error(HISTORY_DAMAGED);
  }
  const ph = loadRoadmap(root).phases.find((p) => p.slug === slug) ?? {};
  const counted = leanRuns(history.entries);
  const limit = leanLimit(ph);
  return { ...counted, ph, limit, step: leanStep({ runs: counted.runs, limit }) };
}

/** The counter facts the CLI's `reopen` and `remediate` need. */
export function leanCounts(root, slug) {
  assertSafeSlug(slug);
  const { runs, limit, step, first } = leanContext(root, slug);
  return { runs, limit, step, firstFailed: !!first && first.passed !== true };
}

// The state the phase was left in by its latest verifier run, with a criterion deferred since taken out.
function leanSaved(root, slug, latest) {
  const deferred = new Set((readVerdict(verdictFile(root, slug)).verdict?.criteria ?? []).filter((c) => c.status === 'deferred').map((c) => c.id));
  const all = latest?.lean?.blocking?.length ? latest.lean.blocking : latest?.unmet ?? [];
  const state = latest?.lean?.state ?? (latest?.passed ? 'passed' : 'blocked');
  if (state === 'passed' || state === 'open-points') return { state, blocking: [] };
  const blocking = all.filter((id) => !deferred.has(id));
  return { state: all.length && !blocking.length ? 'passed' : 'blocked', blocking };
}

function limitMessage(root, slug, { ph, runs, limit, latest }) {
  const n = ph.number ?? /^(\d+)/.exec(slug)?.[1] ?? slug;
  const { state, blocking } = leanSaved(root, slug, latest);
  const next = state === 'blocked'
    ? `Serious unmet: ${blocking.join(', ') || 'the targeted tests'}. A human decides: fix it and run \`ac verdict reopen ${n} --reason "…"\` for one full re-check, or defer an [edge] criterion with \`ac verdict defer\`.`
    : `Run \`ac phase verify ${n}\`.`;
  return `lean verify limit reached: phase ${n} has ${runs} of ${limit} verifier runs (one verification, one re-check) — nothing was started or recorded. ${next}`;
}

// The floor of the re-check against the FIRST run, computed from disk at plan, record and gate time.
function leanRecheck(root, slug, text, ids, first) {
  const ancestor = isAncestor(root, first.commit);
  const marked = (readVerdict(verdictFile(root, slug)).verdict?.criteria ?? []).filter((c) => c.suite === true).map((c) => c.id);
  const changed = ancestor ? diffSince(root, first.commit) : null;
  const failed = ids.filter((id) => (first.criteria ?? []).find((c) => c.id === id)?.status !== 'passed');
  const map = criterionPaths(text, trackedFiles(root));
  return {
    changed: changed ?? [],
    paths: map,
    ...recheckFloor({
      ids, failed, changed, paths: map, first,
      suite: ids.filter((id) => suiteIds(text).includes(id) || marked.includes(id)),
      criteriaMoved: first.criteria_sha !== criteriaHash(text),
    }),
  };
}

/**
 * Which criteria are serious NOW: `{ serious, changed, error }`, from the labels at the anchor plus the
 * verifier's sticky raises. An unreadable anchor makes every criterion serious.
 */
export function leanSerious(root, slug, text, raised = []) {
  const ids = parseCriteriaIds(text);
  const anchor = seriousAnchor(root, slug, text);
  if (anchor.error) return { serious: ids, changed: [], error: anchor.error };
  return { ...seriousOf({ ids, anchorText: anchor.text, currentText: text, raised }), error: null };
}

const raisedOf = (verdict) => (verdict?.criteria ?? []).filter((c) => c.serious === true).map((c) => c.id);
const AFTER_RECHECK = new Set(['recheck', 'reverify']);

/**
 * The phase's lean state for the read surfaces, or null when the project is not lean or no verifier run
 * exists: `{ runs, limit, step, state, blocking, open_points: [{ id, fix_id }] }`.
 */
export function leanOf(root, slug) {
  assertSafeSlug(slug);
  if (!leanMode(root)) return null;
  const open_points = leanFixes(root, { phases: [slug] }).map((f) => ({ id: f.lean_from.criterion, fix_id: f.id }));
  let L;
  try { L = leanContext(root, slug); } catch (e) { return { runs: null, limit: null, step: 'none', state: 'blocked', blocking: [], open_points, error: e.message }; }
  if (!L.runs) return null;
  const { verdict } = readVerdict(verdictFile(root, slug));
  let state = L.latest.lean?.state ?? (L.latest.passed ? 'passed' : 'failed');
  let blocking = L.latest.lean?.blocking ?? [];
  if (L.step === 'none') ({ state, blocking } = leanSaved(root, slug, L.latest));
  // Open points filed after a later human deferral: the verdict is newer than the history line.
  if (verdict?.lean?.state === 'open-points') { state = 'open-points'; blocking = []; }
  return { runs: L.runs, limit: L.limit, step: L.step, state, blocking, open_points };
}

// The lean gate after a re-check (or a reopened run): everything is re-derived from disk, never trusted
// from the file. A failed criterion passes only as a non-serious open point with a real fix behind it.
function leanGate(root, slug, { verdict, text, ids, entry, deferredBad, fcMet }) {
  const no = (reason) => ({ ok: false, reason });
  const { runs, first } = leanRuns(readHistory(historyFile(root, slug)).entries);
  if (runs < 2) return no('the verdict history holds no re-check run');
  const dup = ids.filter((id) => verdict.criteria.filter((c) => c.id === id).length !== 1);
  if (dup.length) return no(`the latest verdict does not have exactly one entry for ${dup.join(', ')}`);
  const stale = staleReason(root, verdict, text);
  if (stale) return no(stale);
  const { serious } = leanSerious(root, slug, text, raisedOf(verdict));
  const failed = ids.filter((id) => entry(id).status === 'failed');
  const blocking = failed.filter((id) => serious.includes(id));
  if (blocking.length) {
    const n = /^(\d+)/.exec(slug)?.[1].replace(/^0+/, '') ?? slug;
    return no(`serious criteria unmet after the lean re-check: ${blocking.join(', ')} — the phase waits for the human (fix it and run \`ac verdict reopen ${n} --reason "…"\`, or defer an [edge] criterion with \`ac verdict defer\`)`);
  }
  let floor = null;
  for (const id of ids) {
    const e = entry(id);
    if (e.status === 'failed') {
      const from = findFix(root, e.fix_id)?.lean_from;
      if (from?.phase !== slug || from?.criterion !== id) return no(`${id} is unmet and no open point records it`);
    } else if (e.status === 'deferred') {
      const why = deferredBad(id);
      if (why) return no(why);
    } else if (e.status === 'carried' && !fcMet(e)) {
      floor ??= leanRecheck(root, slug, text, ids, first).floor;
      if (e.last !== 'passed') return no(`the latest verdict has no pass for ${id}`);
      if (!sameRef(e.from, first)) return no(`${id} is carried from run ${e.from?.run ?? '?'}, not the first run (run ${first.run})`);
      if (floor.includes(id)) return no(`${id} is in the floor and was not observed`);
    }
  }
  return { ok: true, reason: null };
}

function staleReason(root, verdict, text) {
  if (verdict.criteria_sha !== criteriaHash(text)) return 'CRITERIA.md changed since the latest verdict';
  if (!isAncestor(root, verdict.commit)) return 'the verdict commit is not an ancestor of HEAD';
  const d = git(['diff', '--name-only', verdict.commit, 'HEAD', '--', '.', ':(exclude).astrocode'], { cwd: root });
  return d.status !== 0 || d.stdout.trim() ? 'code changed since the verdict was recorded' : null;
}

function planLean(root, slug, { full = false } = {}) {
  assertSafeSlug(slug);
  const L = leanContext(root, slug);
  const cfile = criteriaFile(root, slug);
  const text = existsSync(cfile) ? readFileSync(cfile, 'utf8') : '';
  const ids = parseCriteriaIds(text);
  const { verdict } = readVerdict(verdictFile(root, slug));
  const t = targetedTests(root, slug);
  const lean = { runs: L.runs, limit: L.limit, step: L.step, remediation: L.ph.lean?.remediation ? 'spent' : 'available' };
  const plan = {
    order: { first: verdict ? failingOf(verdict) : [], last: [] },
    mode: 'full', reason: `lean: verify ${L.runs + 1} of ${L.limit} — every criterion observed`, first: [],
    ids, total: ids.length,
    saved: verdict ? { run: verdict.run, commit: verdict.commit, mode: verdict.mode } : null,
    range: verdict ? `${verdict.commit}..HEAD` : null,
    floor: [], carry: [], why: {}, base: null, changed: [], unmapped_files: [],
    fast: { mode: 'milestone', tests: t.tests, reason: t.reason, limits: t.limits, unmapped: t.unmapped },
    lean,
  };
  if (L.step === 'none') {
    return { ...plan, mode: 'refused', reason: limitMessage(root, slug, L), lean: { ...lean, ...leanSaved(root, slug, L.latest) } };
  }
  if (L.step !== 'recheck') return plan;
  const r = leanRecheck(root, slug, text, ids, L.first);
  const base = { run: L.first.run, commit: L.first.commit };
  const first = ids.filter((id) => (L.first.unmet ?? []).includes(id));
  const recheck = { ...plan, first, base, range: `${L.first.commit}..HEAD`, changed: r.changed };
  if (full) return { ...recheck, reason: `lean: re-check of run ${base.run} — --full passed, every criterion observed` };
  return {
    ...recheck, mode: 'targeted',
    reason: `lean: re-check of run ${base.run} — ${r.floor.length} of ${ids.length} criteria observed`,
    floor: r.floor, why: r.why, carry: r.carry,
    unmapped_files: r.changed.filter((f) => !ids.some((id) => touches(r.paths.get(id) ?? [], [f]))),
  };
}

/**
 * The refusals of a lean record, checked before anything is written. Returns the context the record
 * uses: `{ ...leanContext, floor }`.
 */
function leanAdmit(root, slug, result, { text, ids, reported, carries, prior }) {
  const L = leanContext(root, slug);
  if (L.step === 'none') throw new Error(limitMessage(root, slug, L));
  if (L.step !== 'recheck') {
    if (result.mode !== 'full' || result.criteria.some((c) => c.carried === true)) {
      throw new Error('a first verify is always full — observe every criterion');
    }
    return { ...L, floor: [] };
  }
  if (result.mode === 'narrowed') throw new Error('a lean re-check is not narrowed — run `ac verdict plan` and record the mode it names');
  if (result.mode === 'full') return { ...L, floor: [] };
  const r = leanRecheck(root, slug, text, ids, L.first);
  const deferred = (id) => prior?.criteria.some((c) => c.id === id && c.status === 'deferred');
  const missing = r.floor.filter((id) => !reported.has(id) && !deferred(id));
  if (missing.length) {
    throw new Error(`${missing.join(', ')} must be observed in the re-check (${missing.map((id) => `${id}: ${r.why[id]}`).join('; ')})`);
  }
  for (const [id, c] of carries) {
    if (c.from !== undefined && !sameRef(c.from, L.first)) {
      throw new Error(`${id}: a carry in the re-check must cite run ${L.first.run} @ ${sha7(L.first.commit)}`);
    }
  }
  return { ...L, floor: r.floor };
}

/**
 * Gather the inputs, decide. Never throws on a bad/absent verdict. `broadFiles` asks the broad
 * question before the verifier runs: a supported claim plans `full` (`broad fix: …`), an unsupported
 * one leaves the plan as it was and adds `broad_refused`. A full plan is already as wide as it gets.
 */
export function planReverify(root, slug, { full = false, broadFiles } = {}) {
  if (leanMode(root)) return planLean(root, slug, { full }); // throws on an untrustworthy history
  const g = gatherScope(root, slug, { full });
  const d = g.decision;
  const targeted = d.mode === 'targeted';
  // ADR-094: in fast mode the plan names the targeted set, and leaves every suite id out of `floor` and `order.last`.
  const fast = isFast(root) ? (() => { const t = targetedTests(root, slug); return { fast: { mode: 'milestone', tests: t.tests, reason: t.reason, limits: t.limits, unmapped: t.unmapped } }; })() : {};
  if (broadFiles !== undefined && d.mode !== 'full') {
    const bc = broadClaim(root, slug, broadFiles, g);
    const kept = { ...planFields(g, d, targeted), ...fast };
    if (!bc.ok) return { ...kept, broad_refused: bc.reason };
    return { ...kept, mode: 'full', reason: bc.reason, first: [], floor: [], carry: [], why: {}, changed: [], unmapped_files: [] };
  }
  return { ...planFields(g, d, targeted), ...fast };
}

// ADR-093: the order a round follows. `first` = the saved verdict's failing non-suite ids; `last` = every
// suite criterion, observed only after the rest pass (a PASS still needs it). Never narrows `first`/`floor`.
function orderOf(g) {
  if (g.fastMode) return { first: g.verdict ? failingOf(g.verdict) : [], last: [] }; // ADR-094: no suite is run in fast mode
  const sticky = (g.verdict?.criteria ?? []).filter((c) => c.suite === true).map((c) => c.id);
  const last = g.ids.filter((id) => suiteIds(g.text).includes(id) || sticky.includes(id));
  return { first: g.verdict ? failingOf(g.verdict).filter((id) => !last.includes(id)) : [], last };
}

function planFields(g, d, targeted) {
  return {
    order: orderOf(g),
    mode: d.mode,
    reason: d.reason,
    first: d.first,
    ids: g.ids,
    total: g.ids.length,
    saved: g.verdict ? { run: g.verdict.run, commit: g.verdict.commit, mode: g.verdict.mode } : null,
    range: targeted ? `${g.base.commit}..HEAD` : (g.verdict ? `${g.verdict.commit}..HEAD` : null),
    floor: d.floor ?? [],
    carry: d.carry ?? [],
    why: d.why ?? {},
    base: g.base,
    changed: g.changed,
    unmapped_files: g.unmapped_files,
  };
}

function validateResult(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('verdict result must be a JSON object');
  if (!RESULT_MODES.has(r.mode)) throw new Error('verdict result needs mode "full", "narrowed" or "targeted"');
  // ADR-090: deferral is a human act. A verifier result that claims one is refused outright, so no
  // path from the record verb can produce a `deferred` entry.
  if (r.deferred !== undefined || r.fix_id !== undefined
      || (Array.isArray(r.criteria) && r.criteria.some((c) => c && (c.deferred !== undefined || c.status === 'deferred' || c.fix_id !== undefined)))) {
    throw new Error('a verifier cannot defer — deferral is a human act (ac verdict defer)');
  }
  if (r.stage !== undefined && r.stage !== 'cheap') throw new Error('verdict result stage must be "cheap" when given');
  if (!Array.isArray(r.criteria)
      || !r.criteria.every((c) => c && typeof c.id === 'string' && (typeof c.passed === 'boolean' || c.carried === true || c.held === true || c.full_check === true))) {
    throw new Error('verdict result needs criteria: [{ id, passed } | { id, carried: true } | { id, held: true, suite: true } | { id, full_check: true, suite: true }]');
  }
  for (const c of r.criteria) {
    if (c.test_strength !== undefined && typeof c.test_strength !== 'boolean') {
      throw new Error(`criterion ${c.id}: test_strength must be true or false`);
    }
    if (c.suite !== undefined && typeof c.suite !== 'boolean') throw new Error(`criterion ${c.id}: suite must be true or false`);
    if (c.held !== undefined && c.held !== true) throw new Error(`criterion ${c.id}: held must be true when given`);
    if (c.full_check !== undefined && (c.full_check !== true || c.suite !== true)) throw new Error(`criterion ${c.id}: full_check must be true and only on a suite criterion (suite: true)`);
    if (c.stage !== undefined && c.stage !== 'cheap') throw new Error(`criterion ${c.id}: stage must be "cheap" when given`);
    for (const k of ['command', 'output']) {
      if (c[k] !== undefined && typeof c[k] !== 'string') throw new Error(`criterion ${c.id}: ${k} must be a string`);
    }
    if (c.carried === true) {
      // `full` means every criterion observed: a carry in a full or narrowed result is refused outright.
      if (r.mode !== 'targeted') throw new Error(`criterion ${c.id}: carried: true is only allowed in a targeted result`);
      if (c.from !== undefined && !validRef(c.from)) throw new Error(`criterion ${c.id}: from must be { run, commit }`);
      if (c.receipt !== undefined && typeof c.receipt !== 'string') throw new Error(`criterion ${c.id}: receipt must be a key string`);
    }
  }
}

/**
 * Derive and save the verdict. `passed` is computed here and never trusted from the caller:
 * a narrowed run can never be a pass (the C4 code guard).
 */
export async function recordVerdict(root, slug, result) {
  assertSafeSlug(slug);
  validateResult(result);
  const cfile = criteriaFile(root, slug);
  const text = existsSync(cfile) ? readFileSync(cfile, 'utf8') : '';
  const ids = parseCriteriaIds(text);
  if (ids.length === 0) {
    throw new Error(`phase ${slug} has no CRITERIA.md with C<n> ids — nothing to record a verdict against`);
  }
  const reported = new Map(); // observed: { id, passed }
  const carries = new Map(); // targeted only: { id, carried: true, from?, receipt? }
  let ignored = 0;
  const fcItems = new Set(); // ADR-094: a suite criterion the verifier left to the milestone full check
  const heldItems = new Map(); // ADR-093: a slow suite the round did not run — `{ id, held: true }`
  for (const c of result.criteria) {
    if (!ids.includes(c.id)) { ignored++; continue; }
    if (c.held === true) { heldItems.set(c.id, c); continue; }
    if (c.full_check === true && typeof c.passed !== 'boolean') { fcItems.add(c.id); continue; }
    // Cheap evidence never passes a criterion: a pass from the cheap stage is as good as unreported.
    if (c.stage === 'cheap' && c.passed === true) continue;
    if (c.carried === true && typeof c.passed !== 'boolean') { carries.set(c.id, c); continue; }
    if (c.mutation !== undefined && c.mutation !== null) validateMutation(c.mutation, c.id);
    reported.set(c.id, c);
  }
  const tagged = testStrengthIds(text);
  const file = verdictFile(root, slug);
  const p = paths(root);
  const lowered = []; // lean: serious ids a verifier tried to mark not serious

  const out = await withLock(p.lock, async () => {
    // Read HEAD BEFORE writing: the recorded commit is the graded commit (D6).
    const head = git(['rev-parse', 'HEAD'], { cwd: root });
    const commit = head.status === 0 ? head.stdout.trim() : null;
    const { verdict: prior } = readVerdict(file);
    const run = prior ? prior.run + 1 : 1;

    const refused = [];
    // The plan at record time (phase 52): the same gatherer as `ac verdict plan` and the gate.
    const g = gatherScope(root, slug);
    const plan = g.decision;
    const planTargeted = plan.mode === 'targeted';
    // The broad claim (D6): `full` only when the code supports it. A refused claim records under the
    // plan's own mode, so a narrowed plan still cannot pass, and the reason is reported, never dropped.
    const cheap = result.stage === 'cheap' || result.criteria.some((c) => c.stage === 'cheap');
    // Lean: refused here, before anything is written. The cheap pass is never counted, but once the limit
    // is reached it may not overwrite the verdict the phase was left with either.
    let lean = null;
    if (leanMode(root)) {
      if (!cheap) lean = leanAdmit(root, slug, result, { text, ids, reported, carries, prior });
      else {
        const L = leanContext(root, slug);
        if (L.step === 'none') throw new Error(limitMessage(root, slug, L));
      }
    }
    let mode = result.mode;
    let broad = null;
    if (result.broad === true && !lean) {
      // A plan that is already full is as wide as it gets: the claim changes nothing (the legacy
      // reading, mode full, stands).
      if (plan.mode === 'full') mode = 'full';
      else {
        broad = broadClaim(root, slug, result.broad_files, g);
        mode = broad.ok ? 'full' : plan.mode;
      }
    }
    if (cheap) mode = 'narrowed'; // cheap evidence can fail a run, never pass one
    const floorIds = new Set(plan.floor ?? []);
    const mutateRun = readMutateRun(root, slug);
    // ADR-085: the one marked-set. Sticky ids come from the prior verdict's committed entries.
    const sticky = new Set((prior?.criteria ?? []).filter((c) => c.test_strength === true).map((c) => c.id));
    const marked = new Set(ids.filter((id) => tagged.includes(id) || sticky.has(id)
      || (reported.has(id) && (reported.get(id).test_strength === true
        || (reported.get(id).mutation !== undefined && reported.get(id).mutation !== null)))));
    // The suite mark is sticky the same way: declared by the verifier, or carried forward.
    const suiteSticky = new Set((prior?.criteria ?? []).filter((c) => c.suite === true).map((c) => c.id));
    const suiteMarked = new Set(ids.filter((id) => suiteSticky.has(id) || reported.get(id)?.suite === true || carries.get(id)?.suite === true || fcItems.has(id)));
    const fastMode = isFast(root);
    // ADR-094: in fast mode a suite criterion not reported with a pass or a failure is carried to the milestone full check.
    const toFullCheck = (id) => fastMode && !cheap && !reported.has(id) && (suiteMarked.has(id) || suiteIds(text).includes(id));
    // Lean: a verifier may RAISE a criterion to serious, never lower it; the mark is sticky for the phase
    // like the suite mark (cheap records carry it too).
    const raisedBefore = new Set(raisedOf(prior));
    const raisedNow = lean ? ids.filter((id) => result.criteria.some((c) => c.id === id && c.serious === true)) : [];
    const raised = new Set([...raisedBefore, ...raisedNow]);
    // Every entry takes `smk`, so both sticky marks travel together.
    const smk = (id) => ({ ...(suiteMarked.has(id) ? { suite: true } : {}), ...(raised.has(id) ? { serious: true } : {}) });
    const markKept = ids.filter((id) => sticky.has(id) && reported.get(id)?.test_strength !== true);
    // Unchanged since the full run, outside `.astrocode/`? (same test as `verifiedGate`)
    const codeMoved = () => {
      const h = mutateRun?.head;
      if (typeof h !== 'string' || !commit || h === commit) return false;
      const d = git(['diff', '--name-only', h, 'HEAD', '--', '.', ':(exclude).astrocode'], { cwd: root });
      // A head git cannot resolve is a short fake only in tests; a real one is 40 hex and means the
      // run's commit is gone (rebased away), so the code cannot be shown unchanged.
      if (d.status !== 0) return /^[0-9a-f]{40}$/i.test(h);
      return d.stdout.trim() !== '';
    };
    // SURVIVORS.json is the one store of judgements (9173): a survivor in the evidence with no triage
    // of its own takes the judgement recorded for the same kept-run survivor. An explicit triage in
    // the evidence wins. Loaded here, not at the top: survivors.mjs imports this module.
    const { readJudgements, survivorsFile } = await import('./survivors.mjs');
    const { checkReceipt, targetedEvidence } = await import('./receipts.mjs'); // receipts imports this module
    const sfile = survivorsFile(root, slug);
    const byKey = new Map(readJudgements(sfile).judgements.map((j) => [j.key, j]));
    const keyOf = new Map((mutateRun?.survivors ?? []).filter((x) => x.key).map((x) => [survivorKey(x), x.key]));
    const overlay = (m) => {
      if (!m || m.fallback || !byKey.size) return m;
      return { ...m, survivors: m.survivors.map((sv) => {
        const j = sv.triage === undefined ? byKey.get(keyOf.get(survivorKey(sv))) : null;
        return j ? { ...sv, triage: j.triage, ...(j.justification ? { justification: j.justification } : {}) } : sv;
      }) };
    };
    // A criterion the targeted run did not observe: carried from the base, or refused. Every
    // condition is checked here in code (ce7b); a refusal is SAVED as `failed` with its reason.
    const refuse = (id, mk, reason) => {
      refused.push({ id, reason });
      return { id, status: 'failed', evidence: 'observed', refused: reason, ...mk, ...smk(id) };
    };
    const targetedEntry = (id, mk) => {
      if (!planTargeted) return refuse(id, mk, `no carry allowed: ${plan.reason}`);
      const want = carries.get(id) ?? { id, carried: true };
      const was = prior?.criteria.find((c) => c.id === id);
      const keep = was?.mutation ? { mutation: was.mutation } : {};
      if (want.receipt !== undefined) {
        if (!g.suite.includes(id)) return refuse(id, mk, 'a receipt can only stand in for a suite criterion');
        if (!RECEIPT_KEY.test(want.receipt)) return refuse(id, mk, 'receipt must be a 64-hex key (ac suite receipt --json)');
        const chk = checkReceipt(root, want.receipt);
        if (!chk.ok) return refuse(id, mk, `receipt not accepted: ${chk.reason}`);
        if (chk.receipt.commit !== commit) return refuse(id, mk, `receipt is for commit ${sha7(chk.receipt.commit)}, not the graded commit ${sha7(commit)}`);
        const allowed = suiteCommandsFor(text, id);
        if (!allowed.includes(chk.receipt.command)) return refuse(id, mk, `receipt is for \`${chk.receipt.command}\`, not this criterion's suite command (${allowed.map((c) => `\`${c}\``).join(', ')})`);
        const { key, command, exit, at } = chk.receipt;
        return {
          id, status: 'carried', evidence: 'carried', last: 'passed',
          receipt: { key, command, commit: chk.receipt.commit, exit, at }, ...mk, ...smk(id), suite: true, ...keep,
        };
      }
      if (floorIds.has(id)) {
        const suiteHint = g.suite.includes(id) ? ' or cite a reusable receipt' : '';
        return refuse(id, mk, `in the floor (${plan.why[id]}) — must be observed${suiteHint}`);
      }
      const b = g.base;
      if (want.from !== undefined && !sameRef(want.from, b)) {
        return refuse(id, mk, `carry must cite the most recent full PASS run ${b.run} @ ${sha7(b.commit)}, not run ${want.from.run} @ ${sha7(want.from.commit)}`);
      }
      return { id, status: 'carried', evidence: 'carried', last: 'passed', from: { run: b.run, commit: b.commit }, ...mk, ...smk(id), ...keep };
    };
    // ADR-090: a criterion the prior verdict DEFERRED stays deferred (same fix) while the new run does
    // not report it passed, as long as the deferral is still legal and its fix still exists; otherwise
    // normal handling applies. Reported passed, it becomes passed (the fix stays open for a human).
    let defRef;
    const keepDeferred = (id, mk) => {
      const was = prior?.criteria.find((c) => c.id === id && c.status === 'deferred');
      if (!was || reported.get(id)?.passed === true) return null;
      defRef ??= deferReference(root, slug, text);
      if (!canDefer(root, slug, id, text, { verdict: prior, ref: defRef }).ok || !findFix(root, was.fix_id)) return null;
      return { ...was, ...mk, ...smk(id) };
    };
    const criteria = ids.map((id) => {
      const mk = marked.has(id) ? { test_strength: true } : {};
      const kept = keepDeferred(id, mk);
      if (kept) return kept;
      if (toFullCheck(id)) return { id, status: 'carried', evidence: 'carried', last: 'unobserved', full_check: 'milestone', ...mk, ...smk(id), suite: true };
      if (heldItems.has(id)) {
        // Only a suite criterion can be held back; held is never passed and never failed (it would flap
        // and get remediated), it is `unobserved`, which every gate already refuses.
        if (!suiteMarked.has(id) && !suiteIds(text).includes(id) && heldItems.get(id).suite !== true) return refuse(id, mk, 'only a suite criterion can be held back');
        return { id, status: 'carried', evidence: 'carried', last: 'unobserved', held: 'slow suite', ...mk, ...smk(id), suite: true };
      }
      if (reported.has(id)) {
        const c = reported.get(id);
        const mutation = overlay(c.mutation ?? undefined);
        const e = { id, status: c.passed ? 'passed' : 'failed', evidence: 'observed', ...mk, ...smk(id) };
        if (c.passed && marked.has(id)) {
          const label = tagged.includes(id) ? '[mutation]' : 'test-strength';
          let g = mutationGate({ marked: true, mutation, run: mutateRun, label });
          if (g.ok && mutation && !mutation.fallback && codeMoved()) {
            g = { ok: false, reason: 'code changed since the last full `ac mutate` run — run `ac mutate <n>` again and record that' };
          }
          if (!g.ok) { e.status = 'failed'; e.refused = g.reason; refused.push({ id, reason: g.reason }); }
        }
        if (mutation) e.mutation = mutation;
        // The failing command and its output travel with a failed entry (redacted, capped), so a
        // deferral can pre-fill its fix with the verifier's own evidence (ADR-090).
        if (e.status === 'failed') {
          if (c.command) e.command = clipEvidence(c.command);
          if (c.output) e.output = clipEvidence(c.output);
        }
        return e;
      }
      if (mode === 'targeted' && lean) {
        // Outside the floor and not reported: carried from the first run, one hop.
        const was = prior?.criteria.find((c) => c.id === id);
        const keep = was?.mutation ? { mutation: was.mutation } : {};
        return { id, status: 'carried', evidence: 'carried', last: 'passed', from: { run: lean.first.run, commit: lean.first.commit }, ...mk, ...smk(id), ...keep };
      }
      if (mode === 'targeted') return targetedEntry(id, mk);
      // A narrowed run with nothing to carry from has observed only what it reported: the rest is
      // `unobserved`, not failed (it never passes, and the targeted gate counts it unmet).
      const unobserved = { id, status: 'carried', evidence: 'carried', last: 'unobserved', ...mk, ...smk(id) };
      if (mode === 'full') return { id, status: 'failed', evidence: 'observed', ...mk, ...smk(id) }; // absence of evidence is failure
      if (!prior) return mode === 'narrowed' ? unobserved : { id, status: 'failed', evidence: 'observed', ...mk, ...smk(id) };
      const was = prior.criteria.find((c) => c.id === id);
      if (!was) return mode === 'narrowed' ? unobserved : { id, status: 'failed', evidence: 'observed', ...mk, ...smk(id) };
      const keep = was.mutation ? { mutation: was.mutation } : {};
      const ev = was.command !== undefined ? { command: was.command, ...(was.output !== undefined ? { output: was.output } : {}) } : {};
      if (was.status === 'carried') return { id, status: 'carried', evidence: 'carried', last: was.last, from: was.from, ...mk, ...smk(id), ...keep, ...ev };
      return { id, status: 'carried', evidence: 'carried', last: was.status, from: { run: prior.run, commit: prior.commit }, ...mk, ...smk(id), ...keep, ...ev };
    });

    // A targeted pass: every entry passed or carried-passed, no refusal, and the plan itself was targeted
    // (the gate re-derives the same plan, so a pass here is a pass there).
    // `deferred` counts as met only here, where the engine itself wrote it (kept above after `canDefer`).
    // ADR-094: a carried-to-the-milestone suite criterion is met only in fast mode (`fcMet`).
    const fcMet = (c) => fastMode && !cheap && c.full_check === 'milestone';
    const passedBase = (mode === 'full' && criteria.every((c) => c.status === 'passed' || c.status === 'deferred' || fcMet(c)))
      || (mode === 'targeted' && planTargeted && refused.length === 0
        && criteria.every((c) => c.status === 'passed' || c.status === 'deferred' || fcMet(c) || (c.status === 'carried' && c.last === 'passed')));
    // ADR-094 fast evidence: the targeted set must be green on THIS commit, as a receipt (never run here).
    let fast = null;
    if (fastMode && !cheap) {
      const t = targetedTests(root, slug);
      fast = { mode: 'milestone', tests: t.tests, command: null };
      if (t.reason) fast.reason = t.reason;
      else if (lean) {
        const ev = targetedEvidence(root, t.tests, targetedCommandTemplate(root, []));
        fast.command = ev.command;
        if (ev.receipt) fast.receipt = { key: ev.receipt.key, commit: ev.receipt.commit, exit: ev.receipt.exit };
      } else {
        const ev = targetedEvidence(root, t.tests, targetedCommandTemplate(root, []));
        fast.command = ev.command;
        if (ev.receipt) fast.receipt = { key: ev.receipt.key, commit: ev.receipt.commit, exit: ev.receipt.exit };
        if (passedBase) {
          if (!ev.ok) fast.refused = ev.reason;
          else if (ev.receipt.commit !== commit || ev.receipt.exit !== 0) fast.refused = `targeted tests were not run on ${sha7(commit)} — run \`ac verdict cheap <n>\``;
        }
      }
    }
    let outcome = null;
    let labels = null;
    if (lean) {
      // A red receipt is a real failure and is recorded; a MISSING one would burn a run on nothing.
      const testsRed = !!fast?.receipt && fast.receipt.commit === commit && fast.receipt.exit !== 0;
      labels = leanSerious(root, slug, text, [...raised]);
      const { serious } = labels;
      lowered.push(...serious.filter((id) => result.criteria.some((c) => c.id === id && c.serious === false)));
      outcome = leanOutcome({ step: lean.step, entries: criteria, serious, testsRed });
      if (['passed', 'open-points'].includes(outcome.state) && fast?.tests.length) {
        const ev = targetedEvidence(root, fast.tests, targetedCommandTemplate(root, []));
        if (!ev.ok || ev.receipt.commit !== commit) throw new Error(`targeted tests were not run on ${sha7(commit)} — run \`ac verdict cheap <n>\` first`);
      }
    }
    const passed = lean ? outcome.state === 'passed' : passedBase && !fast?.refused;
    // The base (phase 52): a full PASS is its own base; a targeted PASS copies the prior verdict's
    // base forward, so it never moves it (one hop, D5). ANY record that did not pass — full,
    // targeted or narrowed — ends the base: a later carry would otherwise reach across a FAIL that
    // no later full PASS has cleared (C10).
    const base = !passed ? null : (mode === 'full' ? { run, commit, ...(fast ? { fast: true } : {}) } : lean ? null : baseOf(prior));
    const leanRun = lean ? {
      run: lean.runs + 1, limit: lean.limit, step: lean.step, state: outcome.state, blocking: outcome.blocking,
      first: lean.first ? { run: lean.first.run, commit: lean.first.commit } : { run, commit },
    } : null;
    const reason = lean ? `lean: verify ${leanRun.run} of ${lean.limit} (${lean.step})`
      : broad?.ok ? broad.reason
      : broad ? `broad claim refused: ${broad.reason} — recorded ${mode}`
      : (mode === plan.mode ? plan.reason : `verifier ran ${mode} (plan: ${plan.mode}: ${plan.reason})`);
    const verdict = {
      version: 1, run, mode, ...(cheap ? { stage: 'cheap' } : {}), reason, broad: broad?.ok === true, commit,
      criteria_sha: criteriaHash(text), at: new Date().toISOString(), base, ...(fast ? { fast } : {}), criteria,
      ...(leanRun ? { lean: leanRun } : {}),
    };
    // Phase 54 (D9): ONE history line per record, appended BEFORE VERDICT.json is written and inside
    // this lock, so a crash between the two leaves a history line without a verdict (a visible gap),
    // never a verdict with no history. Flapping is computed from the history as it stood before this
    // line, goes into the line and `out.flapping` only, and never into VERDICT.json or any decision.
    const hfile = historyFile(root, slug);
    const flapping = flappingOf({
      history: readHistory(hfile).entries,
      failedIds: criteria.filter((c) => c.status === 'failed').map((c) => c.id),
      text, root, criteriaSha: verdict.criteria_sha,
    });
    appendHistory(hfile, {
      run, at: verdict.at, mode, ...(verdict.stage ? { stage: verdict.stage } : {}), passed, commit,
      criteria_sha: verdict.criteria_sha, reason, unmet: failingOf(verdict),
      ...(fast?.refused ? { fast_refused: fast.refused } : {}),
      ...(criteria.some((c) => c.held) ? { held: criteria.filter((c) => c.held).map((c) => c.id) } : {}),
      deferred: criteria.filter((c) => c.status === 'deferred').map((c) => c.id),
      criteria: criteria.map((c) => ({ id: c.id, status: c.status })),
      ...(leanRun ? { lean: { run: leanRun.run, state: leanRun.state, blocking: leanRun.blocking } } : {}),
      ...(flapping.length ? { flapping } : {}),
    });
    atomicWriteJSON(file, verdict);

    const carried = criteria.filter((c) => c.status === 'carried');
    const out = {
      recorded: true, run, mode, reason, passed, failing: failingOf(verdict), commit,
      criteria_sha: verdict.criteria_sha, base, floor: plan.floor ?? [], observed: reported.size, carried: carried.length,
      carriedFrom: carried[0]?.from ?? null, ignored, committed: false,
    };
    if (refused.length) out.refused = refused;
    if (fast) out.fast = fast;
    if (fast?.refused) out.fast_refused = fast.refused;
    if (flapping.length) out.flapping = flapping;
    const heldIds = criteria.filter((c) => c.held).map((c) => c.id);
    if (heldIds.length) out.held = heldIds;
    if (broad && !broad.ok) out.broad_refused = broad.reason;
    // The failed criteria a human MAY defer (ADR-090): code decides, the report only lists them.
    if (out.failing.length) defRef ??= deferReference(root, slug, text);
    const deferrable = out.failing.filter((id) => canDefer(root, slug, id, text, { verdict, ref: defRef }).ok);
    if (deferrable.length) out.deferrable = deferrable;
    out.test_strength = ids.filter((id) => marked.has(id));
    if (leanRun) {
      const { run: k, limit, step, state, blocking } = leanRun;
      out.lean = {
        run: k, limit, step, state, blocking, open_points: [],
        label_changes: labels.changed, raised: raisedNow.filter((id) => !raisedBefore.has(id)), lowered,
        ...(labels.error ? { label_error: labels.error } : {}),
        verifiable: state === 'passed' || state === 'open-points',
      };
    }
    if (markKept.length) out.mark_kept = markKept;

    // Commit ONLY these files (VERDICT.json and VERDICTS.jsonl, plus SURVIVORS.json when it exists). No (phase NN tK) stamp: the ADR-041 audit must not see it.
    const num = /^(\d+)/.exec(slug)?.[1] ?? slug;
    // SURVIVORS.json rides along when it exists: the judgements the verdict leaned on are committed
    // with it, so a teammate and a reviewer see the same bar (ADR-085).
    const files = [file, hfile, ...(existsSync(sfile) ? [sfile] : [])];
    const add = git(['add', '--', ...files], { cwd: root });
    const msg = `chore(verdict): phase ${num} run ${run} — ${mode} ${passed ? 'PASS' : 'FAIL'}`;
    const c = add.status === 0 ? git(['commit', '-m', msg, '--', ...files], { cwd: root }) : add;
    if (c.status === 0) out.committed = true;
    else out.commitError = (c.stderr || c.stdout || 'git commit failed').trim().split('\n')[0];
    return out;
  });
  // Outside the lock: opening a fix takes the same one. lib/defer.mjs imports this module.
  if (out.lean?.state === 'open-points') {
    const { openLeanPoints } = await import('./defer.mjs');
    out.lean.open_points = (await openLeanPoints(root, slug)).points;
  }
  return out;
}

/**
 * `{ ok, reason }` — may this phase move to `verified`? A full, all-passed verdict on code that has
 * not moved; or (phase 52, amends ADR-079) a targeted verdict whose every carry still meets the
 * conditions, re-derived here in code rather than trusted from the file.
 */
export function verifiedGate(root, slug) {
  assertSafeSlug(slug);
  const cfile = criteriaFile(root, slug);
  const text = existsSync(cfile) ? readFileSync(cfile, 'utf8') : '';
  const ids = parseCriteriaIds(text);
  // A self-derived bar (astro-fast lane, legacy phases) has no stable ids to record against.
  if (ids.length === 0) return { ok: true, reason: null };
  const no = (reason) => ({ ok: false, reason });
  const { verdict, reason } = readVerdict(verdictFile(root, slug));
  if (!verdict) return no(reason);
  if (verdict.stage === 'cheap') return no('the latest verdict is from the cheap first pass, which can never verify a phase');
  if (verdict.mode === 'narrowed') return no('the latest verdict is a narrowed run');
  const entry = (id) => verdict.criteria.find((c) => c.id === id);
  // ADR-094: a verdict recorded in fast mode stands only while the project is in fast mode, with its targeted
  // set green on the graded commit and unchanged since. A verdict WITHOUT `fast` is judged exactly as before.
  const fastNow = isFast(root);
  if (verdict.fast) {
    if (!fastNow) return no('recorded in fast mode; verify.full_suite is phase — re-verify');
    if (verdict.fast.refused) return no(`fast PASS refused: ${verdict.fast.refused}`);
    const tests = Array.isArray(verdict.fast.tests) ? verdict.fast.tests : [];
    if (tests.length) {
      const rc = verdict.fast.receipt;
      if (!rc || rc.commit !== verdict.commit) return no(`targeted tests were not run on ${sha7(verdict.commit)} — run \`ac verdict cheap <n>\``);
      if (rc.exit !== 0) return no(`targeted tests failed on ${sha7(verdict.commit)}: ${tests.join(', ')}`);
      if (targetedTests(root, slug).tests.join('\n') !== tests.join('\n')) return no('the targeted test set changed since the verdict was recorded');
    }
  }
  const fcMet = (e) => !!verdict.fast && fastNow && e?.full_check === 'milestone' && e.suite === true;
  // ADR-090: a deferred entry is re-checked FRESH, never trusted from the file: it must still be
  // legally deferrable (edge at pre-registration, not core, not suite) and name a fix that exists.
  // So a hand-written verdict deferring a core, untagged or suite criterion is refused here.
  let defRef;
  const deferredBad = (id) => {
    const e = entry(id);
    if (e?.status !== 'deferred') return null;
    defRef ??= deferReference(root, slug, text);
    const can = canDefer(root, slug, id, text, { verdict, ref: defRef });
    if (!can.ok) return `${id} is marked deferred but ${can.reason}`;
    if (!findFix(root, e.fix_id)) return `${id} is deferred to fix ${e.fix_id}, which does not exist`;
    return null;
  };
  const met = (id) => { const e = entry(id); return e?.status === 'passed' || fcMet(e) || (e?.status === 'deferred' && deferredBad(id) === null); };
  for (const id of ids) { const why = deferredBad(id); if (why) return no(why); }
  if (leanMode(root) && AFTER_RECHECK.has(verdict.lean?.step)) {
    return leanGate(root, slug, { verdict, text, ids, entry, deferredBad, fcMet });
  }
  if (verdict.mode === 'full') {
    const bad = ids.filter((id) => !met(id));
    if (bad.length) return no(`the latest verdict has no pass for ${bad.join(', ')}`);
  } else {
    const dup = ids.filter((id) => verdict.criteria.filter((c) => c.id === id).length !== 1);
    if (dup.length) return no(`the latest verdict does not have exactly one entry for ${dup.join(', ')}`);
    const unmet = ids.filter((id) => { const e = entry(id); return e.status === 'failed' || (e.status === 'carried' && e.last !== 'passed' && !fcMet(e)); });
    if (unmet.length) return no(`the latest verdict has no pass for ${unmet.join(', ')}`);
    if (!verdict.base) return no('the targeted verdict has no full PASS to carry from');
    if (!isAncestor(root, verdict.base.commit)) return no('the full PASS the verdict carries from is not an ancestor of HEAD');
  }
  const stale = staleReason(root, verdict, text);
  if (stale) return no(stale);
  if (verdict.mode === 'targeted') {
    // Re-derive the floor now: the conditions were checked at record time, but a verdict file is only a claim.
    const g = gatherScope(root, slug);
    if (g.decision.mode !== 'targeted') return no(`a fresh plan is no longer targeted (${g.decision.reason})`);
    for (const id of ids) {
      const e = entry(id);
      if (e.status !== 'carried' || fcMet(e)) continue;
      if (e.receipt !== undefined) {
        if (!g.suite.includes(id)) return no(`${id} cites a receipt but is not a suite criterion`);
        if (e.receipt.commit !== verdict.commit) return no(`${id}: the receipt is for another commit than the graded one`);
        if (!suiteCommandsFor(text, id).includes(e.receipt.command)) return no(`${id}: the receipt is for \`${e.receipt.command}\`, not this criterion's suite command`);
      } else if (!sameRef(e.from, verdict.base)) {
        return no(`${id} is carried from run ${e.from?.run ?? '?'}, not the most recent full PASS (run ${verdict.base.run})`);
      }
    }
    const skipped = g.decision.floor.filter((id) => {
      const e = entry(id);
      return !(e.status === 'passed' || e.status === 'deferred' || fcMet(e) || (e.status === 'carried' && e.receipt !== undefined));
    });
    if (skipped.length) return no(`${skipped.join(', ')} ${skipped.length > 1 ? 'are' : 'is'} in the floor and was not observed`);
  }
  return { ok: true, reason: null };
}

/**
 * The criteria the latest verdict carried instead of observing: `{ id, from: {run, commit} }` or
 * `{ id, receipt: {key, command, commit} }`. Empty on a full PASS and when no verdict exists.
 */
export function carriedOf(root, slug) {
  assertSafeSlug(slug);
  const { verdict } = readVerdict(verdictFile(root, slug));
  return (verdict?.criteria ?? [])
    .filter((c) => c.status === 'carried')
    .map((c) => (c.receipt
      ? { id: c.id, receipt: { key: c.receipt.key, command: c.receipt.command, commit: c.receipt.commit } }
      : { id: c.id, from: c.from }));
}
