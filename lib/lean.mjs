// The rules of the lean workflow (phase 61, ADR-098), as pure functions plus the one reader of the
// seriousness label's anchor. `lib/verdict.mjs` applies them; nothing here writes.
//
// Why each rule exists:
//  - The LIMIT. Across 268 phases with verifier runs (1,052 runs, 3.9 per phase, 81% failing the first) the
//    extra rounds came from restarting, not from the per-run budget, so runs are counted for the whole phase
//    from the committed history: one verification, one re-check.
//  - SERIOUSNESS. After two runs 168 phases still had an untagged/core criterion unmet and only 5 had edge
//    ones, so core/edge cannot stand in for it. It is its own label, read fail-closed: anything but an exact
//    `no` is serious.
//  - The ANCHOR trap. In lean the BUILDER writes the plan, so a label committed together with PLAN.md is a
//    label the builder chose. The bar is CRITERIA.md in the FIRST PARENT of the commit that added PLAN.md.
//  - The COUNTER is fragile if it is a stored number (a re-plan, a new session or a reverted file resets
//    it), so it is derived from VERDICTS.jsonl, and `lib/verdict.mjs` refuses a damaged history.
//
// Import limits: impact, git and paths only. It must NOT import `lib/verdict.mjs` (verdict imports this).
import { join, relative } from 'node:path';
import { git } from './git.mjs';
import { paths } from './paths.mjs';
import { criterionBlocks, touches } from './impact.mjs';

export const LEAN_VERIFY_LIMIT = 2;

// ---- Risk level ----
export const RISK_LEVELS = ['small', 'risky'];
export const DEFAULT_RISK = 'risky';

export function validateRisk(level) {
  if (!RISK_LEVELS.includes(level)) {
    throw new Error(`unknown risk level "${level}" — choose one of: ${RISK_LEVELS.join(', ')}`);
  }
  return level;
}

/** `small` only when a HUMAN confirmed it; unset, proposed or anything else is risky. */
export const riskOf = (ph) => (ph?.risk === 'small' && ph.risk_kind === 'human' ? 'small' : DEFAULT_RISK);

// ---- Seriousness ----
const SERIOUS_LINE = /^[ \t]*(?:[-*][ \t]*)?\*\*Serious:?\*\*:?[ \t]*(.*)$/gim;

/** Ids whose block has exactly ONE `Serious:` line and that line says exactly `no`. All others are serious. */
export function notSeriousIds(text) {
  const ids = [];
  for (const b of criterionBlocks(text)) {
    const lines = [...b.body.matchAll(SERIOUS_LINE)];
    if (lines.length === 1 && lines[0][1].trim() === 'no' && !ids.includes(b.id)) ids.push(b.id);
  }
  return ids;
}

/**
 * The CRITERIA.md whose labels count: `{ text }` or `{ error }` (the caller then treats every criterion
 * as serious). `{ text: '' }` means nothing was pre-registered, so again everything is serious.
 */
export function seriousAnchor(root, slug, current = '') {
  const dir = relative(root, join(paths(root).phases, slug));
  const failed = { error: 'git could not read the plan history, so the Serious labels cannot be checked — every criterion counts as serious' };
  const log = git(['log', '--diff-filter=A', '--format=%H', '--', join(dir, 'PLAN.md')], { cwd: root });
  if (log.status !== 0) return failed;
  const sha = log.stdout.split('\n').filter(Boolean).pop();
  if (!sha) {
    const head = git(['show', `HEAD:./${join(dir, 'CRITERIA.md')}`], { cwd: root });
    return { text: head.status === 0 ? head.stdout : current };
  }
  // A plan added by the very first commit has no parent: nothing came before it.
  const parents = git(['rev-list', '--parents', '-n', '1', sha], { cwd: root });
  if (parents.status !== 0) return failed;
  if (parents.stdout.trim().split(/\s+/).length < 2) return { text: '' };
  const listed = git(['ls-tree', '--name-only', `${sha}^`, '--', join(dir, 'CRITERIA.md')], { cwd: root });
  if (listed.status !== 0) return failed;
  if (!listed.stdout.trim()) return { text: '' };
  const r = git(['show', `${sha}^:./${join(dir, 'CRITERIA.md')}`], { cwd: root });
  return r.status === 0 ? { text: r.stdout } : failed;
}

/**
 * `{ serious, changed }`. A label edited after the anchor changes nothing and is named in `changed`;
 * an id added after the anchor is serious; a verifier's `raised` id is serious.
 */
export function seriousOf({ ids, anchorText, currentText, raised = [] }) {
  const then = new Set(notSeriousIds(anchorText));
  const now = new Set(notSeriousIds(currentText));
  return {
    serious: ids.filter((id) => !then.has(id) || raised.includes(id)),
    changed: ids.filter((id) => now.has(id) && !then.has(id)),
  };
}

// ---- Counting and steps ----

/** Verifier runs are the history lines that are not the cheap first pass, whatever mode recorded them. */
export function leanRuns(entries) {
  const verifier = (entries ?? []).filter((e) => e.stage !== 'cheap');
  return {
    runs: verifier.length,
    quickFails: (entries ?? []).filter((e) => e.stage === 'cheap' && e.passed === false).length,
    first: verifier[0] ?? null,
    latest: verifier.at(-1) ?? null,
  };
}

/** Each human reopen grants one more run. */
export const leanLimit = (ph) => LEAN_VERIFY_LIMIT + (ph?.lean?.reopens?.length ?? 0);

export function leanStep({ runs, limit }) {
  if (runs >= limit) return 'none';
  if (runs === 0) return 'verify';
  return runs === 1 ? 'recheck' : 'reverify';
}

// ---- The re-check floor ----

/**
 * What a re-check must observe: `{ floor, why, carry }`. `changed` is the diff since the first run;
 * `null` (unreachable commit, git failure) or a moved CRITERIA.md puts every id in the floor. Suite ids
 * are in neither list: fast mode carries them to the milestone full check.
 */
export function recheckFloor({ ids, failed, changed, paths: idPaths, suite = [], first, criteriaMoved = false }) {
  const why = {};
  const pool = ids.filter((id) => !suite.includes(id));
  for (const id of pool) {
    const named = idPaths?.get(id) ?? [];
    if (criteriaMoved) why[id] = `CRITERIA.md changed since run ${first.run}`;
    else if (!Array.isArray(changed)) why[id] = `the diff since run ${first.run} is unavailable`;
    else if (failed.includes(id)) why[id] = `unmet in run ${first.run}`;
    else {
      const file = changed.find((f) => touches(named, [f]));
      if (file) why[id] = `named file changed: ${file}`;
      else if (!named.length) why[id] = 'names no files';
    }
  }
  return {
    floor: pool.filter((id) => why[id] !== undefined),
    why,
    carry: pool.filter((id) => why[id] === undefined).map((id) => ({ id, from: { run: first.run, commit: first.commit } })),
  };
}

// ---- The outcome of a run ----

/**
 * `{ state, unmet, blocking }`. A first verify is `passed` or `failed`. After the re-check, or a
 * reopened run, serious unmet (or red targeted tests) is `blocked`, other unmet is `open-points`.
 */
export function leanOutcome({ step, entries, serious, testsRed = false }) {
  // A criterion nobody observed is not a failure to file away as a point: it blocks.
  const unseen = entries.filter((e) => e.status === 'carried' && e.last !== 'passed' && e.full_check !== 'milestone').map((e) => e.id);
  const unmet = entries.filter((e) => e.status === 'failed').map((e) => e.id);
  if (step === 'verify') {
    return { state: unmet.length || unseen.length || testsRed ? 'failed' : 'passed', unmet, blocking: [] };
  }
  const blocking = entries.map((e) => e.id).filter((id) => unseen.includes(id) || (unmet.includes(id) && serious.includes(id)));
  const state = blocking.length || testsRed ? 'blocked' : unmet.length ? 'open-points' : 'passed';
  return { state, unmet, blocking };
}
