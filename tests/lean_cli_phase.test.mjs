// Phase 61 t18 (C5, C6, C9, C10, C14): risk level, phase show, verify, accept and status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLeanScenario, fullResult } from './fixtures/leanscenario.mjs';

const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
const record = (s, result) => ok(s.ac('verdict', 'record', '1', '--result', JSON.stringify(result)));
const show = (s) => JSON.parse(ok(s.ac('phase', 'show', '1')));

test('risk level: risky when unset, a proposal changes nothing, a human confirms', async () => {
  const s = await buildLeanScenario();
  assert.equal(show(s).risk, 'risky');
  assert.notEqual(s.ac('phase', 'risk', '1', 'medium').status, 0);
  assert.match(ok(s.ac('phase', 'risk', '1', 'small', '--agent', 'bot')), /proposed small by agent bot — not confirmed, the phase stays risky/);
  assert.equal(show(s).risk, 'risky');
  assert.equal('risk_confirmed' in show(s), false);
  ok(s.ac('phase', 'risk', '1', 'small', '--by', 'me'));
  assert.deepEqual([show(s).risk, show(s).risk_confirmed.by], ['small', 'me']);
  assert.equal(ok(s.ac('phase', 'risk', '1')).trim(), 'small');
});

test('a plain project has no risk key and refuses the verb', async () => {
  const s = await buildLeanScenario({ plain: true });
  assert.equal('risk' in show(s), false);
  const r = s.ac('phase', 'risk', '1', 'small');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /workflow\.mode/);
});

test('open points are named at verify, accept, status and show', async () => {
  const s = await buildLeanScenario();
  record(s, fullResult(['C3', 'C4']));
  record(s, fullResult(['C3', 'C4']));
  const verify = ok(s.ac('phase', 'verify', '1'));
  assert.match(verify, /verified with 2 open points: C3 → \S+, C4 → \S+ — they block milestone close/);
  const ids = show(s).open_points.map((o) => o.id);
  assert.equal(ids.length, 2);
  const status = ok(s.ac('status'));
  assert.match(status, /Open points: 2 — \S+ \(01 C3\), \S+ \(01 C4\)/);
  assert.doesNotMatch(status, /Waiting:/);
  assert.equal(JSON.parse(ok(s.ac('status', '--json'))).open_points.length, 2);
  const shown = ok(s.ac('verdict', 'show', '1'));
  const accept = ok(s.ac('phase', 'accept', '1', '--by', 'me'));
  assert.match(accept, /2 open points stay open: C3 → /);
  for (const id of ids) for (const text of [shown, status, accept]) assert.ok(text.includes(id), id);
});

test('a serious unmet refuses verify and says the phase waits for the human', async () => {
  const s = await buildLeanScenario();
  record(s, fullResult(['C1']));
  record(s, fullResult(['C1']));
  const r = s.ac('phase', 'verify', '1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /serious criteria unmet after the lean re-check: C1/);
  assert.match(ok(s.ac('status')), /Waiting:   phase 01 waits for the human — serious unmet after the lean re-check: C1/);
  assert.deepEqual([show(s).lean.blocking, show(s).lean.waits_for], [['C1'], 'human']);
});

test('the narrow re-check shows what was carried', async () => {
  const criteria = ['`a.txt` ok', '`c.txt` ok'].map((o, i) => `### C${i + 1} — c\n- **Observe:** ${o}\n`).join('\n');
  const s = await buildLeanScenario({ criteria });
  s.commitFile('c.txt', 'c\n');
  record(s, fullResult(['C1'], ['C1', 'C2']));
  s.commitFile('a.txt', 'x\n');
  record(s, { mode: 'targeted', criteria: [{ id: 'C1', passed: true }, { id: 'C2', carried: true }] });
  assert.deepEqual(show(s).carried.map((c) => [c.id, c.from.run]), [['C2', 1]]);
});

test('a [suite] criterion reaches verified with no suite receipt and stays pending the full check', async () => {
  const criteria = '### C1 — works\n- **Observe:** `c1.txt` ok\n\n### C2 [suite] — the suite passes\n- **Observe:** `node suite.mjs`\n';
  const s = await buildLeanScenario({ criteria });
  ok(s.ac('config', 'set', 'verify.suite_command', 'node suite.mjs'));
  const result = { mode: 'full', criteria: [{ id: 'C1', passed: true, command: 'x', output: 'y' }, { id: 'C2', full_check: true, suite: true }] };
  record(s, result);
  record(s, result);
  ok(s.ac('phase', 'verify', '1'));
  assert.equal(show(s).full_check_pending, true);
});
