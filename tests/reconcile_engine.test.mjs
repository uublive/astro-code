// reconcileRegistry on scenario S: read, plan, one transaction, then the ADR moves a human named.
// Every test builds its own throwaway remote (tests/fixtures/reconcilescenario.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../lib/git.mjs';
import { reconcileRegistry } from '../lib/reconcile.mjs';
import { findNameMatches } from '../lib/registry.mjs';
import { buildScenario, loseFirstPush } from './fixtures/reconcilescenario.mjs';

const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const gR = (s, ...a) => git(a, { cwd: s.R }).stdout.trim();
const adrState = (s) => git(['status', '--porcelain', '-uall'], { cwd: s.P }).stdout + git(['ls-files', 'docs'], { cwd: s.P }).stdout;

test('a dry run returns the plan and moves nothing, named decisions and a renumber target included', async () => {
  const s = buildScenario({ adr: true });
  const [tip, status, adrBefore] = [s.tip(), s.status(), adrState(s)];
  const r = await reconcileRegistry({
    root: s.P, named: { abandon: [121], retire: [123], abandonFix: [s.fixes.unrecorded[0]] }, renumber: [s.adr.files[1]],
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, false);
  assert.equal(r.result, null);
  assert.equal(r.summary.retire_phases, 16, '15 on proof and 123 by name');
  assert.deepEqual(r.changes.filter((c) => c.by === 'human').map((c) => c.number ?? c.id).sort(), [121, 123, s.fixes.unrecorded[0]].sort());
  assert.deepEqual(r.adr.duplicates.map((d) => d.number), [264]);
  assert.equal(r.adr.renumber[0].dry_run, true);
  assert.equal(r.adr.renumber[0].ok, true);
  assert.equal(r.adr.renumber[0].to, 265);
  assert.deepEqual([s.tip(), s.status(), adrState(s)], [tip, status, adrBefore]);
  assert.equal(readFileSync(join(s.P, s.adr.files[1])).length > 0, true);
});

test('apply lands exactly one commit on the old tip changing only registry.json, and keeps 402 claims and the version', async () => {
  const s = buildScenario();
  const before = { tip: s.tip(), reg: s.registry(), claims: s.sibling('adr-claims.json'), log: s.sibling('DECISIONS.md') };
  const r = await reconcileRegistry({ root: s.P, apply: true, now: '2026-12-08T12:00:00.000Z' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result.noop, false);
  assert.equal(gR(s, 'rev-list', '--count', `${before.tip}..${s.tip()}`), '1');
  assert.equal(gR(s, 'rev-parse', `${s.tip()}^`), before.tip);
  assert.deepEqual(gR(s, 'diff', '--name-only', before.tip, s.tip()).split('\n'), ['registry.json']);
  assert.equal(s.sibling('adr-claims.json'), before.claims);
  assert.equal(s.sibling('DECISIONS.md'), before.log);
  const after = s.registry();
  assert.equal(after.claims.length, 402);
  assert.equal(after.version, before.reg.version);
  for (const n of ARCHIVED) {
    const c = s.phase(n);
    assert.deepEqual([c.status, c.archived_milestone, c.milestone, c.reconciled_at], ['complete', 14, 5, '2026-12-08T12:00:00.000Z']);
    assert.ok(c.reconciled_by);
  }
});

test('a second apply is a no-op and the tip does not move', async () => {
  const s = buildScenario();
  await reconcileRegistry({ root: s.P, apply: true });
  const tip = s.tip();
  const again = await reconcileRegistry({ root: s.P, apply: true });
  assert.equal(again.ok, true);
  assert.equal(again.result.noop, true);
  assert.equal(again.changes.length, 0);
  assert.equal(s.tip(), tip);
});

test('a claim the other writer changed while the first push lost is skipped and kept, and the rest still apply', async () => {
  const s = buildScenario();
  const { otherCommit } = loseFirstPush(s, (reg) => {
    Object.assign(reg.claims.find((c) => c.type === 'phase' && c.number === 104), { status: 'abandoned', reason: 'other writer' });
  });
  const r = await reconcileRegistry({ root: s.P, apply: true });
  assert.equal(r.ok, true, r.error);
  const c104 = s.phase(104);
  assert.deepEqual([c104.status, c104.reason, 'reconciled_at' in c104], ['abandoned', 'other writer', false]);
  assert.deepEqual(r.result.skipped.map((x) => x.number), [104]);
  for (const n of ARCHIVED.filter((x) => x !== 104)) assert.equal(s.phase(n).status, 'complete', String(n));
  assert.equal(git(['merge-base', '--is-ancestor', otherCommit, s.tip()], { cwd: s.R }).status, 0);
});

test('with the remote gone, apply refuses as unreachable, never says "init", and changes nothing', async () => {
  const s = buildScenario({ adr: true });
  const [tip, status, adrBefore] = [s.tip(), s.status(), adrState(s)];
  git(['remote', 'set-url', 'origin', join(s.P, 'no-such-remote.git')], { cwd: s.P });
  const r = await reconcileRegistry({ root: s.P, apply: true, named: { abandon: [121] }, renumber: [s.adr.files[0]] });
  assert.equal(r.ok, false);
  assert.equal(r.refused, 'unreachable');
  assert.doesNotMatch(r.error, /registry init/);
  assert.doesNotMatch(r.error, /not initiali[sz]ed/);
  assert.match(r.error, /cannot reach/);
  assert.equal(gR(s, 'rev-parse', `refs/heads/${s.branch}`), tip);
  assert.deepEqual([s.status(), adrState(s)], [status, adrBefore]);
});

test('a project with no remote at all is refused as having no registry', async () => {
  const s = buildScenario();
  git(['remote', 'remove', 'origin'], { cwd: s.P });
  const r = await reconcileRegistry({ root: s.P });
  assert.deepEqual([r.ok, r.refused], [false, 'no-registry']);
});

test('a name that is not eligible stops the whole apply, even beside an eligible one', async () => {
  const s = buildScenario();
  const tip = s.tip();
  const r = await reconcileRegistry({ root: s.P, apply: true, named: { abandon: [121, 213] } });
  assert.equal(r.ok, false);
  assert.equal(r.refused, 'not-eligible');
  assert.deepEqual(r.not_eligible.map((x) => [x.flag, x.value]), [['--abandon', 213]]);
  assert.match(r.error, /--abandon 213/);
  assert.equal(r.summary.retire_phases, 15, 'the plan rides along');
  assert.equal(s.tip(), tip);
});

test('a renumber target the engine refuses is a refused row, and under apply nothing is written', async () => {
  const s = buildScenario({ adr: true });
  const tip = s.tip();
  const dry = await reconcileRegistry({ root: s.P, renumber: ['docs/adr/9999-none.md'] });
  assert.equal(dry.ok, true);
  assert.equal(dry.refused[0].flag, '--renumber-adr');
  assert.equal(dry.adr.renumber[0].ok, false);
  const r = await reconcileRegistry({ root: s.P, apply: true, renumber: ['docs/adr/9999-none.md'] });
  assert.deepEqual([r.ok, r.refused], [false, 'not-eligible']);
  assert.equal(s.tip(), tip);
});

test('apply with one renumber target moves exactly that decision and claims the number on R; without one nothing moves', async () => {
  const none = buildScenario({ adr: true });
  const adrBefore = adrState(none);
  const noneClaims = none.sibling('adr-claims.json');
  await reconcileRegistry({ root: none.P, apply: true });
  assert.equal(adrState(none), adrBefore);
  assert.equal(none.sibling('adr-claims.json'), noneClaims);

  const s = buildScenario({ adr: true });
  const [alice, bob] = s.adr.files;
  const r = await reconcileRegistry({ root: s.P, apply: true, renumber: [bob] });
  assert.equal(r.ok, true, r.error);
  const [mv] = r.adr.renumber;
  assert.deepEqual([mv.ok, mv.dry_run, mv.from, mv.to], [true, false, 264, 265]);
  assert.ok(mv.changed.some((c) => c.includes('0265-bob-thing.md')), mv.changed.join());
  assert.equal(existsSync(join(s.P, bob)), false);
  assert.equal(existsSync(join(s.P, 'docs/adr/0265-bob-thing.md')), true);
  assert.equal(existsSync(join(s.P, alice)), true);
  assert.equal(JSON.parse(s.sibling('adr-claims.json')).claims.filter((c) => c.number === 265).length, 1);
});

test('after --abandon 121 the abandoned claim no longer blocks a new claim of that name', async () => {
  const s = buildScenario();
  const name = s.phase(121).name;
  assert.equal(findNameMatches(s.P, { type: 'phase', name }).matches.some((m) => m.number === 121), true);
  const r = await reconcileRegistry({ root: s.P, apply: true, named: { abandon: [121], reason: 'never started' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(s.phase(121).status, 'abandoned');
  assert.equal(findNameMatches(s.P, { type: 'phase', name }).matches.some((m) => m.number === 121), false);
});
