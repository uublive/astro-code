// Bugfix model: fixes are peers of phases, not members of a milestone.
//
// ## Why a separate object at all
//
// A phase is three things bound together: a milestone-scoped number from the
// shared registry, an artifact directory, and a lifecycle. A bugfix wants the
// last two and explicitly NOT the first — filing a bug as a phase burns a
// milestone number on work that was never part of the milestone's scope, and
// the roadmap stops describing what was planned. (`/astro-fast` has the same
// problem today for a different reason; it is deliberately left alone.)
//
// ## Why a separate FILE and not roadmap.json
//
// `completeMilestone` archives roadmap.json wholesale into
// `.astrocode/milestones/<N>/`. A `fixes` array living there would be copied
// into every milestone archive forever — re-creating exactly the entanglement
// this object exists to remove. Fixes get `.astrocode/fixes.json`.
//
// ## A link field instead of milestone membership (phase 54)
//
// A fix may carry `deferred_from: { phase, criterion, run, commit }`, the criterion a human deferred
// at a verify FAIL (`lib/defer.mjs`), and `repro`, the failing command and output pre-filled so the
// fix starts from the verifier's own evidence. That is a LINK to a phase, not membership in its
// milestone: the fix still has no number and no milestone. `deferredFixes` reads the link back so
// status, `phase show`, the band and `ac milestone complete` all list the same open set (9173).
//
// ADR-094: a fix the milestone full check opens carries a SECOND, separate link,
// `fullcheck_from: { milestone, phase|null, criterion|null, test|null, command, tip }`: where the check
// saw the failure and the exact `command` that re-checks it (repair re-runs it). It is kept apart from
// `deferred_from` on purpose: `deferredFixes`, the "Deferred:" line and ADR-090's close gate read only
// the human-deferral link, and must not start listing machine-opened fixes. `fullCheckFixes` is the one
// reader for this link, and `findFullCheckFix` its dedup key `(milestone, phase, criterion, test)`.
//
// Phase 61 (ADR-098): a fix the lean limit opens for an unmet non-serious criterion carries a third
// link, `lean_from: { phase, criterion, run, commit }`, again kept apart so no human-deferral surface
// lists it. It closes only by `ac fix accept` (fixed) or a human `dropFix` (status `dropped`, which is
// not in FIX_STATUSES: it is not a status anyone can set by name).
//
// ## Identity: a dated slug, never a number
//
// `2026-09-17-auth-token-refresh-401`. Sorts chronologically in `ls`, in the
// registry, and in the archive — one scheme in three places. This follows
// ADR-013, which already established that urgent out-of-band work (hotfix
// branches) is name-identified rather than numbered, so it stays instant and
// air-gap-safe. Numbers coordinate PLANNED scope; a bug is not scope.
import { mkdirSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.mjs';
import { readJSON, atomicWriteJSON, withLock, checkCitation } from './util.mjs';
import { redactSecrets } from './redact.mjs';

export const REPRO_MAX_CHARS = 4000;

export const slugify = (s) =>
  String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * Fix lifecycle. Deliberately NOT the phase lifecycle:
 *
 *   diagnosing  the cause is unknown — the step a phase never has
 *   executing   cause found, fixing it
 *   verified    the reproduction test passes (AI-checked)
 *   accepted    human signed off; the fix is archived at this point
 *
 * `rejected` mirrors phases: UAT said no.
 *
 * Note `accepted`, not `complete`. Accepting a fix ARCHIVES it, so the terminal
 * state means "closed and filed away" rather than phases' "done but still on
 * the board".
 */
export const FIX_STATUSES = ['open', 'diagnosing', 'executing', 'verified', 'accepted', 'rejected'];

/** ISO date portion only — the sortable prefix every fix id carries. */
export function today(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/**
 * Cut a slug to at most `maxSlug` characters on a WORD boundary, so a long title
 * does not produce a 200-character directory name, and never leave a trailing
 * hyphen. Also bounds phase slugs (`addPhase` in lib/roadmap.mjs, issue #107).
 */
export function boundSlug(slug, maxSlug = 40) {
  if (slug.length <= maxSlug) return slug;
  const cut = slug.slice(0, maxSlug);
  const lastDash = cut.lastIndexOf('-');
  return (lastDash > maxSlug / 2 ? cut.slice(0, lastDash) : cut).replace(/-+$/, '');
}

/**
 * Build a dated slug id from a title, bounded by `boundSlug`.
 *
 * Shared with the debt register (`lib/debt.mjs`): both are unplanned, name-identified
 * objects under ADR-013, and one id scheme in both places is what keeps `ls`, the
 * registry and the archive sorting the same way without extra machinery.
 */
export function datedId(title, now = new Date(), maxSlug = 40, fallback = 'fix') {
  return `${today(now)}-${boundSlug(slugify(title), maxSlug) || fallback}`;
}

/** Build a fix id from a title. */
export function fixId(title, now = new Date(), maxSlug = 40) {
  return datedId(title, now, maxSlug, 'fix');
}

export function loadFixes(root) {
  return readJSON(paths(root).fixes) || { version: 1, fixes: [] };
}

/** Active (not yet accepted) fixes, newest first — ids sort chronologically. */
export function openFixes(root) {
  return loadFixes(root).fixes
    .filter((f) => f.status !== 'accepted' && f.status !== 'dropped')
    .sort((a, b) => String(b.id).localeCompare(String(a.id)));
}

/**
 * Open fixes that a human deferred a criterion into (not yet `accepted`), newest first, optionally
 * only those whose `deferred_from.phase` is in `phases` (slugs). One reader for every surface (9173).
 */
export function deferredFixes(root, { phases } = {}) {
  const want = Array.isArray(phases) ? new Set(phases) : null;
  return openFixes(root).filter((f) => f.deferred_from && (!want || want.has(f.deferred_from.phase)));
}

/**
 * Non-accepted fixes the milestone full check opened (ADR-094), optionally of one `milestone`,
 * sorted by id. One reader for the repair report and the close gate (9173).
 */
export function fullCheckFixes(root, { milestone } = {}) {
  return loadFixes(root).fixes
    .filter((f) => f.fullcheck_from && f.status !== 'accepted' && (milestone === undefined || String(f.fullcheck_from.milestone) === String(milestone)))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/** The non-accepted check fix matching the dedup key `(milestone, phase, criterion, test)`, or null. */
export function findFullCheckFix(root, { milestone, phase = null, criterion = null, test = null }) {
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  return fullCheckFixes(root, { milestone }).find((f) => {
    const k = f.fullcheck_from;
    return same(k.phase, phase) && same(k.criterion, criterion) && same(k.test, test);
  }) ?? null;
}

/** Open fixes the lean limit opened (not accepted, not dropped), optionally of `phases` (slugs), by id. */
export function leanFixes(root, { phases } = {}) {
  const want = Array.isArray(phases) ? new Set(phases) : null;
  return openFixes(root)
    .filter((f) => f.lean_from && (!want || want.has(f.lean_from.phase)))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/** The open lean fix for `(phase, criterion)`, or null: what makes opening one idempotent. */
export function findLeanFix(root, { phase, criterion }) {
  return leanFixes(root, { phases: [phase] }).find((f) => f.lean_from.criterion === criterion) ?? null;
}

/**
 * Resolve a fix reference to ONE fix: `{ fix }`, `{ ambiguous: [ids] }` or `{}`.
 *
 * A slug or fragment must name ONE fix: `sample-bug` also ends `…-other-sample-bug`, and taking
 * the first hit archived the wrong fix under a human sign-off (phase 41). The ambiguous case is
 * reported apart from "no such fix" so the CLI can say which (phase 46).
 */
export function resolveFix(root, ref) {
  if (!ref) return {};
  const all = loadFixes(root).fixes;
  const exact = all.find((f) => f.id === ref);
  if (exact) return { fix: exact };
  for (const match of [(f) => f.id.endsWith(`-${ref}`), (f) => f.id.includes(ref)]) {
    const hits = all.filter(match);
    if (hits.length === 1) return { fix: hits[0] };
    if (hits.length > 1) return { ambiguous: hits.map((f) => f.id) };
  }
  return {};
}

export function findFix(root, ref) {
  return resolveFix(root, ref).fix ?? null;
}

export function validateFixStatus(status) {
  if (!FIX_STATUSES.includes(status)) {
    throw new Error(`unknown fix status "${status}" — choose one of: ${FIX_STATUSES.join(', ')}`);
  }
  return status;
}

/**
 * Open a fix. Creates `.astrocode/fixes/<id>/` and records it.
 *
 * Same-day duplicates are refused rather than silently merged: two people
 * reporting the same bug on the same day should collide loudly, which is how
 * they discover each other's work.
 */
export async function addFix(root, { title, report = '', deferredFrom, fullcheckFrom, leanFrom, now = new Date() }) {
  const p = paths(root);
  if (!String(title || '').trim()) throw new Error('a fix needs a title');
  const id = fixId(title, now);

  return withLock(p.lock, () => {
    const db = readJSON(p.fixes) || { version: 1, fixes: [] };
    if (db.fixes.some((f) => f.id === id)) {
      throw new Error(`fix "${id}" already exists — use \`ac fix show ${id}\``);
    }
    const fix = {
      id,
      title: String(title).trim(),
      status: 'open',
      opened_at: now.toISOString(),
    };
    // Redact BEFORE truncating (lib/redact.mjs: cutting first could split a secret and leave a fragment).
    const repro = redactSecrets(report).slice(0, REPRO_MAX_CHARS);
    if (repro.trim()) fix.repro = repro;
    if (deferredFrom) fix.deferred_from = { ...deferredFrom };
    if (fullcheckFrom) fix.fullcheck_from = { ...fullcheckFrom };
    if (leanFrom) fix.lean_from = { ...leanFrom };
    db.fixes.push(fix);
    db.fixes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    atomicWriteJSON(p.fixes, db);
    mkdirSync(join(p.fixes_dir, id), { recursive: true });
    return { ...fix, report };
  });
}

/** Move a fix along its lifecycle. Additive `extra` fields are merged in. */
export async function setFixStatus(root, ref, status, extra = {}) {
  validateFixStatus(status);
  const p = paths(root);
  return withLock(p.lock, () => {
    const db = readJSON(p.fixes) || { version: 1, fixes: [] };
    const fix = db.fixes.find((f) => f.id === ref);
    if (!fix) throw new Error(`no such fix: ${ref}`);
    if (fix.status === 'dropped') throw new Error(`fix "${fix.id}" was dropped — its status does not change`);
    // An open point closes only with a recorded signer, or the milestone gate could be lifted unsigned.
    if (fix.lean_from && status === 'accepted') throw new Error(`fix "${fix.id}" is an open point — use \`ac fix accept\`, which records who signed`);
    Object.assign(fix, extra, { status });
    // Rejections are counted, never cleared: a later accept is only a first try if
    // there were none (the fleet's `first_try`).
    if (status === 'rejected') fix.rejections = (fix.rejections || 0) + 1;
    atomicWriteJSON(p.fixes, db);
    return { ...fix };
  });
}

/**
 * Accept a fix: mark it accepted AND archive its directory.
 *
 * Accepting is the archive action — a fix has no milestone to be swept up by,
 * so if acceptance did not file it away, `.astrocode/fixes/` would grow without
 * bound. The dated id means the archive stays chronologically sorted with no
 * extra machinery.
 *
 * The record is KEPT (status `accepted`) rather than deleted: the history of
 * what broke and when is the most useful thing a bug tracker has.
 */
export async function acceptFix(root, ref, { now = new Date(), by = '', agent = '', evidence, cite } = {}) {
  const p = paths(root);
  return withLock(p.lock, () => {
    const db = readJSON(p.fixes) || { version: 1, fixes: [] };
    const fix = db.fixes.find((f) => f.id === ref);
    if (!fix) throw new Error(`no such fix: ${ref}`);
    // ADR-074 — evidence a human typed the gate command (passed on by the witness mod)
    // contradicts a declared agent. The CLI refuses the pair first; this is the second wall,
    // and it runs before anything is written.
    if (evidence !== undefined && agent) throw new Error('evidence and a declared agent contradict each other (ADR-074)');

    // ADR-081 — a citation is its own field and never feeds the evidence/agent wall above.
    const cited = cite !== undefined ? checkCitation(cite) : undefined;

    fix.status = 'accepted';
    fix.accepted_at = now.toISOString();
    // ADR-033 applies to fixes exactly as it does to phases: `verified` is the
    // machine's verdict, `accepted` is supposed to mean a human agreed. astro-code
    // cannot tell which happened — when the operator accepts, their assistant runs
    // this same command — so the record is only honest if the signer declares it.
    fix.accepted_kind = agent ? 'agent' : 'human';
    if (agent) fix.accepted_by = agent;
    else if (by) fix.accepted_by = by;
    if (evidence !== undefined) fix.accepted_evidence = evidence;
    if (cited !== undefined) fix.cited_evidence = cited;
    atomicWriteJSON(p.fixes, db);
    return { ...fix, archived: archiveDir(p, fix.id) };
  });
}

function archiveDir(p, id) {
  const src = join(p.fixes_dir, id);
  const destDir = join(p.fixes_dir, 'archive');
  if (!existsSync(src)) return false;
  mkdirSync(destDir, { recursive: true });
  const dest = join(destDir, id);
  if (existsSync(dest)) return false;
  renameSync(src, dest);
  return true;
}

/**
 * A human drops an open point the lean limit opened. Only a `lean_from` fix, only with a reason; the
 * record is kept (who, when, why) and the folder archived as `acceptFix` does.
 */
export async function dropFix(root, ref, { by = '', reason = '', now = new Date() } = {}) {
  const p = paths(root);
  return withLock(p.lock, () => {
    const db = readJSON(p.fixes) || { version: 1, fixes: [] };
    const fix = db.fixes.find((f) => f.id === ref);
    if (!fix) throw new Error(`no such fix: ${ref}`);
    if (!fix.lean_from) throw new Error(`fix "${fix.id}" is not an open point of the lean limit — only those can be dropped`);
    if (fix.status === 'accepted' || fix.status === 'dropped') throw new Error(`fix "${fix.id}" is already ${fix.status}`);
    const why = redactSecrets(String(reason ?? '')).trim();
    if (!why) throw new Error('dropping a fix needs a reason');
    Object.assign(fix, { status: 'dropped', dropped_at: now.toISOString(), dropped_by: by, dropped_kind: 'human', drop_reason: why });
    atomicWriteJSON(p.fixes, db);
    return { ...fix, archived: archiveDir(p, fix.id) };
  });
}
