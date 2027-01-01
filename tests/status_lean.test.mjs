// Phase 61 t16 (C6, C5, C1): `statusJson` names lean open points and phases waiting for the human.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLeanScenario, fullResult } from './fixtures/leanscenario.mjs';
import { recordVerdict } from '../lib/verdict.mjs';
import { statusJson } from '../lib/nextstep.mjs';
import { acceptFix, loadFixes } from '../lib/fixes.mjs';

const NOW = 1_800_000_000;
const two = async (s, unmet) => { for (let i = 0; i < 2; i++) await recordVerdict(s.root, s.slug, fullResult(unmet)); };

test('open points are listed until accepted', async () => {
  const s = await buildLeanScenario();
  assert.equal('open_points' in statusJson(s.root, NOW), false);
  await two(s, ['C3', 'C4']);
  const out = statusJson(s.root, NOW);
  assert.deepEqual(out.open_points.map((o) => [o.phase, o.criterion, o.status]), [[s.slug, 'C3', 'open'], [s.slug, 'C4', 'open']]);
  assert.equal('lean_blocked' in out, false);
  for (const f of loadFixes(s.root).fixes) await acceptFix(s.root, f.id, { by: 'me' });
  assert.equal('open_points' in statusJson(s.root, NOW), false);
});

test('a phase with a serious criterion unmet after the re-check is waiting; after one run it is not', async () => {
  const s = await buildLeanScenario();
  await recordVerdict(s.root, s.slug, fullResult(['C1']));
  assert.equal('lean_blocked' in statusJson(s.root, NOW), false);
  await recordVerdict(s.root, s.slug, fullResult(['C1']));
  assert.deepEqual(statusJson(s.root, NOW).lean_blocked, [{ number: 1, slug: s.slug, blocking: ['C1'] }]);
});

test('mode names the workflow the project runs', async () => {
  assert.equal(statusJson((await buildLeanScenario()).root, NOW).mode, 'lean');
  assert.equal(statusJson((await buildLeanScenario({ plain: true })).root, NOW).mode, 'standard');
});

test('a plain project has neither key', async () => {
  const s = await buildLeanScenario({ plain: true });
  await two(s, ['C1', 'C3']);
  const out = statusJson(s.root, NOW);
  assert.equal('open_points' in out || 'lean_blocked' in out, false);
});
