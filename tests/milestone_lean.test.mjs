// Phase 61 t9 (C7): the milestone cannot close while an open point is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initPlanning } from '../lib/planning.mjs';
import { addPhase, findPhase } from '../lib/roadmap.mjs';
import { addFix, acceptFix, dropFix } from '../lib/fixes.mjs';
import { completeMilestone } from '../lib/milestone.mjs';

async function project() {
  const root = mkdtempSync(join(tmpdir(), 'ac-mslean-'));
  initPlanning(root, { name: 'x' });
  await addPhase(root, { number: 1, name: 'one', milestone: 1 });
  await addPhase(root, { number: 2, name: 'later', milestone: 2 });
  return { root, one: findPhase(root, '1').slug, later: findPhase(root, '2').slug };
}
const point = (root, phase, id) => addFix(root, { title: `point ${phase} ${id}`, leanFrom: { phase, criterion: id, run: 2 } });

test('open points of the closing milestone refuse with both ids and move nothing', async () => {
  const p = await project();
  const a = await point(p.root, p.one, 'C3');
  const b = await point(p.root, p.one, 'C4');
  await assert.rejects(completeMilestone(p.root), (e) => e.message.includes(a.id) && e.message.includes(b.id) && /2 open point\(s\)/.test(e.message) && /--force does not bypass/.test(e.message));
  assert.ok(existsSync(join(p.root, '.astrocode', 'phases', p.one)));
  assert.ok(!existsSync(join(p.root, '.astrocode', 'milestones', '1')));
  await acceptFix(p.root, a.id, { by: 'me' });
  await dropFix(p.root, b.id, { by: 'me', reason: 'r' });
  assert.equal((await completeMilestone(p.root)).archived, 1);
});

test('an open point of a later milestone does not block, and a project with none closes as before', async () => {
  const p = await project();
  await point(p.root, p.later, 'C3');
  assert.equal((await completeMilestone(p.root)).archived, 1);
  const q = await project();
  assert.equal((await completeMilestone(q.root)).archived, 1);
});
