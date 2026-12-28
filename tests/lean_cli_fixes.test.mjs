// Phase 61 t19 (C7): open points block the milestone until accepted or dropped by a human.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLeanScenario, fullResult } from './fixtures/leanscenario.mjs';

const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
const refused = (r, re) => { assert.notEqual(r.status, 0, r.stdout); assert.match(r.stderr, re); return r.stderr; };

test('the C6 flow through milestone close', async () => {
  const s = await buildLeanScenario();
  for (let i = 0; i < 2; i++) ok(s.ac('verdict', 'record', '1', '--result', JSON.stringify(fullResult(['C3', 'C4']))));
  ok(s.ac('phase', 'verify', '1'));
  ok(s.ac('phase', 'accept', '1', '--by', 'me'));
  const list = ok(s.ac('fix', 'list'));
  assert.match(list, /· open point of 01 C3/);
  const [a, b] = JSON.parse(ok(s.ac('fix', 'list', '--json'))).map((f) => f.id);
  for (const extra of [[], ['--force']]) {
    const err = refused(s.ac('milestone', 'complete', ...extra), /2 open point\(s\)/);
    assert.ok(err.includes(a) && err.includes(b));
  }
  refused(s.ac('fix', 'status', a, 'accepted'), /ac fix accept/);
  refused(s.ac('fix', 'drop', a, '--agent', 'x', '--reason', 'y'), /human act/);
  refused(s.ac('fix', 'drop', a), /needs a reason/);
  refused(s.ac('milestone', 'complete'), /open point/);
  ok(s.ac('fix', 'accept', a, '--by', 'me'));
  assert.match(ok(s.ac('fix', 'drop', b, '--reason', 'not worth it', '--by', 'me')), /dropped/);
  const after = s.ac('milestone', 'complete');
  assert.doesNotMatch(after.stdout + after.stderr, /open point/);
  assert.equal(ok(s.ac('fix', 'list', '--json')).trim(), '[]');
});

test('a plain fix cannot be dropped', async () => {
  const s = await buildLeanScenario({ plain: true });
  ok(s.ac('fix', 'add', 'a bug'));
  const [f] = JSON.parse(ok(s.ac('fix', 'list', '--json')));
  refused(s.ac('fix', 'drop', f.id, '--reason', 'x'), /not an open point/);
});
