// Phase 61 t13 (C4, C9, C1): the lean limit, the lean plan and the narrow re-check, on real git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildLeanScenario, fullResult, IDS } from './fixtures/leanscenario.mjs';

const load = () => import('../lib/verdict.mjs');
const dir = (s) => join(s.root, '.astrocode', 'phases', s.slug);
const read = (s, f) => readFileSync(join(dir(s), f), 'utf8');
const snapshot = (s) => [read(s, 'VERDICT.json'), read(s, 'VERDICTS.jsonl'), spawnSync('git', ['status', '--porcelain'], { cwd: s.root, encoding: 'utf8' }).stdout];
const rec = async (s, result) => (await load()).recordVerdict(s.root, s.slug, result);
const plan = async (s, o) => (await load()).planReverify(s.root, s.slug, o);
const fail = fullResult(['C3', 'C4']);
const cheap = { mode: 'narrowed', stage: 'cheap', criteria: [{ id: 'C3', passed: false }] };

test('a FAIL, a re-check, then nothing more: refused by name, state unchanged, even after a commit', async () => {
  const s = await buildLeanScenario();
  const fail = fullResult(['C1', 'C2']); // serious: the re-check leaves the phase blocked, not open points
  const first = await rec(s, fail);
  assert.deepEqual([first.lean.step, first.lean.state, first.lean.run], ['verify', 'failed', 1]);
  const second = await rec(s, fail);
  assert.equal(second.passed, false);
  assert.equal(second.lean.state, 'blocked');
  const before = snapshot(s);
  await assert.rejects(rec(s, fail), /lean verify limit reached: phase 1 has 2 of 2 verifier runs/);
  assert.deepEqual(snapshot(s), before);
  assert.equal((await plan(s)).mode, 'refused');
  s.commitFile('c3.txt', 'fixed\n');
  await assert.rejects(rec(s, fullResult()), /limit reached/);
  await assert.rejects(rec(s, cheap), /limit reached/);
  const p = await plan(s);
  assert.equal(p.mode, 'refused');
  assert.equal(p.lean.state, 'blocked');
  assert.deepEqual(p.lean.blocking, ['C1', 'C2']);
});

test('cheap-stage records between the runs do not count', async () => {
  const s = await buildLeanScenario();
  await rec(s, cheap);
  await rec(s, cheap);
  assert.equal((await plan(s)).lean.step, 'verify');
  await rec(s, fail);
  await rec(s, cheap);
  assert.equal((await plan(s)).lean.step, 'recheck');
  assert.equal((await rec(s, fullResult())).lean.run, 2);
});

const NARROW = ['CA', 'CB', 'CC', 'CD'].map((id, i) => `### ${id.replace('CA', 'C1').replace('CB', 'C2').replace('CC', 'C3').replace('CD', 'C4')} — c\n- **Observe:** ${['`c1.txt` ok', '`c2.txt` ok', '`c3.txt` ok', 'it behaves'][i]}\n`).join('\n');

test('the re-check observes failed, touched and unmapped criteria and carries the rest, labelled', async () => {
  const s = await buildLeanScenario({ criteria: NARROW });
  const ids = ['C1', 'C2', 'C3', 'C4'];
  const one = await rec(s, fullResult(['C1'], ids));
  s.commitFile('c1.txt', 'x\n');
  s.commitFile('c2.txt', 'x\n');
  const p = await plan(s);
  assert.equal(p.mode, 'targeted');
  assert.deepEqual(p.floor, ['C1', 'C2', 'C4']);
  assert.deepEqual(p.first, ['C1']);
  assert.deepEqual(p.carry, [{ id: 'C3', from: { run: 1, commit: one.commit } }]);
  assert.deepEqual(p.base, { run: 1, commit: one.commit });
  const result = (observed) => ({ mode: 'targeted', criteria: ids.map((id) => (observed.includes(id) ? { id, passed: true } : { id, carried: true })) });
  const before = snapshot(s);
  for (const left of ['C1', 'C2', 'C4']) {
    await assert.rejects(rec(s, result(['C1', 'C2', 'C4'].filter((x) => x !== left))), new RegExp(`${left} must be observed in the re-check`));
  }
  await assert.rejects(rec(s, { mode: 'targeted', criteria: [{ id: 'C3', carried: true, from: { run: 9, commit: 'a' } }, ...['C1', 'C2', 'C4'].map((id) => ({ id, passed: true }))] }), /must cite run 1/);
  await assert.rejects(rec(s, { mode: 'narrowed', criteria: [{ id: 'C1', passed: true }] }), /not narrowed/);
  assert.deepEqual(snapshot(s), before);
  const two = await rec(s, result(['C1', 'C2', 'C4']));
  assert.equal(two.passed, true);
  const { carriedOf } = await load();
  assert.deepEqual(carriedOf(s.root, s.slug), [{ id: 'C3', from: { run: 1, commit: one.commit } }]);
});

test('a first verify is always full', async () => {
  const s = await buildLeanScenario();
  const carried = { mode: 'targeted', criteria: IDS.map((id) => (id === 'C5' ? { id, carried: true } : { id, passed: true })) };
  await assert.rejects(rec(s, carried), /a first verify is always full/);
  await assert.rejects(rec(s, { mode: 'narrowed', criteria: [{ id: 'C1', passed: true }] }), /a first verify is always full/);
  await assert.rejects(rec(s, { mode: 'targeted', criteria: [{ id: 'C1', passed: true }] }), /a first verify is always full/);
});

test('a deleted or damaged history beside a verdict refuses plan and record', async () => {
  for (const spoil of [(f) => rmSync(f), (f) => writeFileSync(f, '{nope\n')]) {
    const s = await buildLeanScenario();
    await rec(s, fail);
    spoil(join(dir(s), 'VERDICTS.jsonl'));
    await assert.rejects(plan(s), /history is missing or damaged/);
    await assert.rejects(rec(s, fail), /history is missing or damaged/);
  }
});

test('a reopen allows exactly one more run, which must be full', async () => {
  const { addLeanReopen } = await import('../lib/roadmap.mjs');
  const s = await buildLeanScenario();
  await rec(s, fail);
  await rec(s, fail);
  await addLeanReopen(s.root, s.slug, { reason: 'fixed', by: 'me', runs: 2, limit: 2 });
  assert.equal((await plan(s)).lean.step, 'reverify');
  await assert.rejects(rec(s, { mode: 'targeted', criteria: [{ id: 'C3', passed: true }] }), /always full/);
  assert.equal((await rec(s, fullResult())).lean.state, 'passed');
  await assert.rejects(rec(s, fullResult()), /3 of 3/);
});

test('switching the opt-in off and on again does not reset the count', async () => {
  const s = await buildLeanScenario();
  await rec(s, fail);
  await rec(s, fail);
  assert.equal(s.ac('config', 'unset', 'workflow.mode').status, 0);
  assert.equal(s.ac('config', 'set', 'workflow.mode', 'lean').status, 0);
  await assert.rejects(rec(s, fail), /limit reached/);
});

test('a plain project accepts four FAIL records and writes no lean key', async () => {
  const s = await buildLeanScenario({ plain: true });
  for (let i = 0; i < 4; i++) {
    const out = await rec(s, fail);
    assert.equal(out.lean, undefined);
  }
  assert.doesNotMatch(read(s, 'VERDICT.json') + read(s, 'VERDICTS.jsonl'), /"lean"/);
});
