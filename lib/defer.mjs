// `ac verdict defer`: a human defers FAILED `[edge]` criteria into tracked fixes (phase 54, ADR-090).
//
// The bug this prevents: a phase whose goal was met still could not verify because one corner
// criterion kept failing (astrobot 104/105: ten verify runs). The fix is a human choice, never an
// automatic one: the FAIL report lists which failures are deferrable, the human names the ones to
// defer, and each becomes a fix in the fix register pre-filled with the verifier's failing command and
// output. The verdict then records the criterion as `deferred` with the fix id.
//
// What may be deferred is decided by `canDefer` in lib/verdict.mjs, once (9173): edge at
// pre-registration, never core, never a suite criterion. This module validates EVERY id first, so a
// refusal changes nothing (neither VERDICT.json nor fixes.json), then opens the fixes, then rewrites
// VERDICT.json under the lock after re-checking that its run did not move. `addFix` is never called
// while holding the lock (it takes the same lock). No workflow or agent calls this: the CLI refuses
// `--agent` (ADR-074/033).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.mjs';
import { git } from './git.mjs';
import { withLock, atomicWriteJSON, assertSafeSlug } from './util.mjs';
import { addFix, findFix, findLeanFix } from './fixes.mjs';
import { leanMode } from './config.mjs';
import { criterionBlocks } from './impact.mjs';
import { canDefer, deferReference, criteriaFile, verdictFile, readVerdict, leanSerious } from './verdict.mjs';

// What a fix needs to start from the verifier's own evidence.
const evidenceReport = (head, verdict, e) => [
  head,
  `Failed in verdict run ${verdict.run} @ ${String(verdict.commit ?? '').slice(0, 7)}.`,
  e.command ? `\nFailing command:\n${e.command}` : '\n(no failing command was recorded for this run)',
  e.output ? `\nObserved output:\n${e.output}` : '',
].join('\n');

// The claim of a criterion heading: `### C7 [edge] — the claim` -> `the claim`.
function claimOf(text, id) {
  const b = criterionBlocks(text).find((x) => x.id === id);
  if (!b) return id;
  return b.heading.replace(/^#{1,6}[ \t]*C\d+(?:[ \t]*\[[^\]\r\n]*\])*[ \t]*[—–:-]*[ \t]*/, '').trim() || id;
}

/**
 * Defer `ids` (already-failed criteria of the phase's latest verdict) into fixes. Throws ONE Error
 * naming every refusal and changing nothing; otherwise returns
 * `{ deferred: [{ id, fix_id }], run, committed }`.
 */
export async function deferCriteria(root, slug, ids, { by = '', now = new Date() } = {}) {
  assertSafeSlug(slug);
  const want = [...new Set(Array.isArray(ids) ? ids : [])];
  if (!want.length) throw new Error('name the criteria to defer, e.g. `ac verdict defer <phase> C2` — nothing is deferred automatically');
  const cfile = criteriaFile(root, slug);
  const text = existsSync(cfile) ? readFileSync(cfile, 'utf8') : '';
  const file = verdictFile(root, slug);
  const { verdict, reason: why } = readVerdict(file);
  if (!verdict) throw new Error(`nothing to defer: ${why}`);

  const ref = deferReference(root, slug, text);
  const refusals = [];
  for (const id of want) {
    const e = verdict.criteria.find((c) => c.id === id);
    if (!e) { refusals.push(`${id}: not in the latest verdict`); continue; }
    if (e.status === 'deferred') { refusals.push(`${id}: already deferred to ${e.fix_id}`); continue; }
    if (!(e.status === 'failed' || (e.status === 'carried' && e.last === 'failed'))) {
      refusals.push(`${id}: it did not fail in the latest verdict (${e.status}) — only a failed criterion is deferred`);
      continue;
    }
    const can = canDefer(root, slug, id, text, { verdict, ref });
    if (!can.ok) refusals.push(`${id}: ${can.reason}`);
  }
  if (refusals.length) throw new Error(`refusing to defer — nothing was changed:\n  ${refusals.join('\n  ')}`);

  const num = /^(\d+)/.exec(slug)?.[1] ?? slug;
  const opened = [];
  for (const id of want) {
    const e = verdict.criteria.find((c) => c.id === id);
    const claim = claimOf(text, id);
    const report = evidenceReport(`Deferred from phase ${slug} criterion ${id} — ${claim}`, verdict, e);
    const fix = await addFix(root, {
      title: `deferred: phase ${num} ${id} — ${claim}`,
      report,
      deferredFrom: { phase: slug, criterion: id, run: verdict.run, commit: verdict.commit ?? null, ...(by ? { by } : {}) },
      now,
    });
    opened.push({ id, fix_id: fix.id });
  }

  const files = await withLock(paths(root).lock, () => {
    const now2 = readVerdict(file).verdict;
    if (!now2 || now2.run !== verdict.run) {
      throw new Error(`the verdict moved while deferring (run ${verdict.run} → ${now2?.run ?? '?'}); the fixes ${opened.map((o) => o.fix_id).join(', ')} were opened, but the verdict was not changed — re-run \`ac verdict defer\``);
    }
    for (const o of opened) {
      const e = now2.criteria.find((c) => c.id === o.id);
      e.status = 'deferred';
      e.fix_id = o.fix_id;
      e.deferred_at_run = now2.run;
      delete e.last;
    }
    atomicWriteJSON(file, now2);
    return [file, paths(root).fixes];
  });

  const msg = `chore(verdict): phase ${num} defer ${opened.map((o) => `${o.id} → ${o.fix_id}`).join(', ')}`;
  const committed = commitFiles(root, files, msg);
  // Lean: once no serious criterion is left unmet, the rest become open points (no-op otherwise).
  const points = leanMode(root) ? (await openLeanPoints(root, slug, { now })).points : [];
  return { deferred: opened, run: verdict.run, committed, ...(points.length ? { open_points: points } : {}) };
}

function commitFiles(root, files, msg) {
  const add = git(['add', '--', ...files], { cwd: root });
  return (add.status === 0 ? git(['commit', '-m', msg, '--', ...files], { cwd: root }) : add).status === 0;
}

/**
 * Lean mode (phase 61, ADR-098): after the re-check, every unmet NON-SERIOUS criterion becomes a tracked
 * fix and stays `failed` in the verdict, never passed. No fix at all while any serious criterion is
 * unmet or the targeted tests are red. Idempotent: a criterion that has its fix keeps it.
 * Returns `{ points: [{ id, fix_id }], committed }`.
 */
export async function openLeanPoints(root, slug, { now = new Date() } = {}) {
  assertSafeSlug(slug);
  const none = { points: [], committed: false };
  const cfile = criteriaFile(root, slug);
  const text = existsSync(cfile) ? readFileSync(cfile, 'utf8') : '';
  const file = verdictFile(root, slug);
  const { verdict } = readVerdict(file);
  if (!['recheck', 'reverify'].includes(verdict?.lean?.step) || verdict.stage === 'cheap') return none;
  const red = verdict.fast?.receipt && verdict.fast.receipt.exit !== 0;
  const { serious } = leanSerious(root, slug, text, verdict.criteria.filter((c) => c.serious === true).map((c) => c.id));
  const unmet = verdict.criteria.filter((c) => c.status === 'failed');
  if (red || !unmet.length || unmet.some((c) => serious.includes(c.id))) return none;
  const had = (e) => e.fix_id && findFix(root, e.fix_id);
  if (unmet.every(had)) return { points: unmet.map((e) => ({ id: e.id, fix_id: e.fix_id })), committed: false };

  const num = /^(\d+)/.exec(slug)?.[1] ?? slug;
  const points = [];
  for (const e of unmet) {
    let fixId = had(e) ? e.fix_id : findLeanFix(root, { phase: slug, criterion: e.id })?.id;
    if (!fixId) {
      const claim = claimOf(text, e.id);
      const open = (title) => addFix(root, {
        title,
        report: evidenceReport(`Open point of phase ${slug} criterion ${e.id} — ${claim}`, verdict, e),
        leanFrom: { phase: slug, criterion: e.id, run: verdict.run, commit: verdict.commit ?? null },
        now,
      });
      let fix;
      // The same criterion closed and reopened on one day would reuse its id: the run number goes in
      // FRONT, because the id is cut at the end.
      try { fix = await open(`open point: phase ${num} ${e.id} — ${claim}`); } catch { fix = await open(`run ${verdict.run} open point: phase ${num} ${e.id} — ${claim}`); }
      fixId = fix.id;
    }
    points.push({ id: e.id, fix_id: fixId });
  }

  await withLock(paths(root).lock, () => {
    const now2 = readVerdict(file).verdict;
    if (!now2 || now2.run !== verdict.run) {
      throw new Error(`the verdict moved while filing open points (run ${verdict.run} → ${now2?.run ?? '?'}); the fixes ${points.map((o) => o.fix_id).join(', ')} exist, but the verdict was not changed`);
    }
    for (const o of points) Object.assign(now2.criteria.find((c) => c.id === o.id), { fix_id: o.fix_id, open_point: true });
    now2.lean = { ...now2.lean, state: 'open-points', blocking: [], open_points: points };
    atomicWriteJSON(file, now2);
  });
  const committed = commitFiles(root, [file, paths(root).fixes], `chore(verdict): phase ${num} run ${verdict.run} — ${points.length} open points`);
  return { points, committed };
}
