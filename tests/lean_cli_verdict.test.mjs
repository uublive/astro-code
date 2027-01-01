// Phase 61 t17 (C4, C9, C1): the lean verdict verbs, each `ac` call its own process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildLeanScenario, fullResult } from './fixtures/leanscenario.mjs';

const dir = (s) => join(s.root, '.astrocode', 'phases', s.slug);
const read = (s, f) => readFileSync(join(dir(s), f), 'utf8');
const snapshot = (s) => [read(s, 'VERDICT.json'), read(s, 'VERDICTS.jsonl'),
  spawnSync('git', ['status', '--porcelain', '.astrocode/phases'], { cwd: s.root, encoding: 'utf8' }).stdout];
const record = (s, result) => s.ac('verdict', 'record', '1', '--result', JSON.stringify(result));
const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r; };
const refused = (r, re) => { assert.notEqual(r.status, 0, r.stdout); assert.match(r.stdout + r.stderr, re); };

test('third record and third plan are refused, state unchanged, even after a commit', async () => {
  const s = await buildLeanScenario();
  const fail = fullResult(['C1']);
  assert.match(ok(s.ac('verdict', 'plan', '1')).stdout, /lean: 0 of 2 verifier runs made · step verify · remediation available/);
  ok(record(s, fail));
  assert.match(ok(record(s, fail)).stderr, /serious unmet after the re-check: C1 — the phase waits for the human/);
  for (const again of [false, true]) {
    if (again) s.commitFile('c1.txt', 'fixed\n');
    const before = snapshot(s);
    refused(record(s, fullResult()), /lean verify limit reached: phase 1 has 2 of 2/);
    refused(s.ac('verdict', 'plan', '1'), /lean verify limit reached/);
    const j = s.ac('verdict', 'plan', '1', '--json');
    assert.equal(j.status, 1);
    assert.equal(JSON.parse(j.stdout).mode, 'refused');
    assert.deepEqual(snapshot(s), before);
  }
  assert.match(ok(s.ac('verdict', 'show', '1')).stdout, /blocked — serious unmet: C1 \(waits for the human\)/);
});

test('remediate succeeds once; reopen is human, past the limit, and buys exactly one run', async () => {
  const s = await buildLeanScenario();
  const fail = fullResult(['C1']);
  refused(s.ac('verdict', 'remediate', '1'), /./);
  ok(record(s, fail));
  ok(s.ac('verdict', 'remediate', '1'));
  assert.equal(s.ac('verdict', 'remediate', '1').status, 1);
  refused(s.ac('verdict', 'reopen', '1', '--reason', 'x'), /nothing to reopen/);
  ok(record(s, fail));
  refused(s.ac('verdict', 'reopen', '1', '--reason', 'x', '--agent', 'bot'), /human act/);
  refused(s.ac('verdict', 'reopen', '1'), /needs a reason/);
  ok(s.ac('verdict', 'reopen', '1', '--reason', 'fixed it'));
  ok(record(s, fullResult()));
  refused(record(s, fail), /3 of 3/);
});

test('a re-check all met but non-serious unmet prints the open points; show names them', async () => {
  const s = await buildLeanScenario();
  ok(record(s, fullResult(['C3'])));
  assert.match(ok(record(s, fullResult(['C3']))).stderr, /verified with 1 open points: C3 → \S+/);
  assert.match(ok(s.ac('verdict', 'show', '1')).stdout, /open points: C3 → /);
  const view = JSON.parse(ok(s.ac('verdict', 'show', '1', '--json')).stdout);
  assert.equal(view.lean.state, 'open-points');
  assert.equal(view.open_points[0].id, 'C3');
});

const CRITERIA = ['`a.txt` ok', '`b.txt` ok', '`c.txt` ok', 'it behaves'].map((o, i) => `### C${i + 1} — c\n- **Observe:** ${o}\n`).join('\n');

test('the narrow re-check through the CLI', async () => {
  const s = await buildLeanScenario({ criteria: CRITERIA });
  const ids = ['C1', 'C2', 'C3', 'C4'];
  s.commitFile('c.txt', 'c\n');
  const one = JSON.parse(ok(record(s, fullResult(['C1'], ids))).stdout);
  s.commitFile('a.txt', 'x\n');
  s.commitFile('b.txt', 'x\n');
  const plan = JSON.parse(ok(s.ac('verdict', 'plan', '1', '--json')).stdout);
  assert.deepEqual(plan.floor, ['C1', 'C2', 'C4']);
  assert.deepEqual(plan.carry, [{ id: 'C3', from: { run: 1, commit: one.commit } }]);
  const before = snapshot(s);
  refused(record(s, { mode: 'targeted', criteria: ids.map((id) => (id === 'C2' || id === 'C3' ? { id, carried: true } : { id, passed: true })) }), /C2 must be observed/);
  assert.deepEqual(snapshot(s), before);
  ok(record(s, { mode: 'targeted', criteria: ids.map((id) => (id === 'C3' ? { id, carried: true } : { id, passed: true })) }));
  const c3 = JSON.parse(read(s, 'VERDICT.json')).criteria.find((c) => c.id === 'C3');
  assert.deepEqual([c3.status, c3.from], ['carried', { run: 1, commit: one.commit }]);
});

test('a plain project refuses the new verbs and keeps today\'s keys', async () => {
  const s = await buildLeanScenario({ plain: true });
  refused(s.ac('verdict', 'reopen', '1', '--reason', 'x'), /workflow\.mode/);
  refused(s.ac('verdict', 'remediate', '1'), /workflow\.mode/);
  const out = JSON.parse(ok(record(s, fullResult(['C1']))).stdout);
  assert.equal('lean' in out, false);
  assert.equal('lean' in JSON.parse(ok(s.ac('verdict', 'plan', '1', '--json')).stdout), false);
  assert.doesNotMatch(ok(s.ac('verdict', 'show', '1')).stdout, /open points|blocked/);
});
