// Phase 61 t4 (C6, C7, C1): the lean link in the fix register, its readers and the human drop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addFix, acceptFix, setFixStatus, openFixes, deferredFixes, fullCheckFixes, loadFixes, FIX_STATUSES, validateFixStatus } from '../lib/fixes.mjs';

const load = () => import('../lib/fixes.mjs');
const project = () => {
  const root = mkdtempSync(join(tmpdir(), 'ac-fixlean-'));
  mkdirSync(join(root, '.astrocode'));
  return root;
};
const lean = (root, id) => addFix(root, { title: `open point ${id}`, leanFrom: { phase: '01-x', criterion: id, run: 2, commit: 'abc' } });

test('a lean fix is listed as an open point and never as a deferral or a full-check fix', async () => {
  const { leanFixes, findLeanFix } = await load();
  const root = project();
  const f = await lean(root, 'C3');
  assert.deepEqual(leanFixes(root).map((x) => x.id), [f.id]);
  assert.deepEqual(leanFixes(root, { phases: ['02-y'] }), []);
  assert.deepEqual(deferredFixes(root), []);
  assert.deepEqual(fullCheckFixes(root), []);
  assert.equal(findLeanFix(root, { phase: '01-x', criterion: 'C3' }).id, f.id);
  assert.equal(findLeanFix(root, { phase: '01-x', criterion: 'C4' }), null);
});

test('accept and drop both take a fix off the open points', async () => {
  const { leanFixes, findLeanFix, dropFix } = await load();
  const root = project();
  const a = await lean(root, 'C3');
  const b = await lean(root, 'C4');
  await acceptFix(root, a.id, { by: 'me' });
  await assert.rejects(dropFix(root, b.id, { by: 'me' }), /needs a reason/);
  const d = await dropFix(root, b.id, { by: 'me', reason: 'not worth it' });
  assert.equal(d.status, 'dropped');
  assert.equal(d.dropped_by, 'me');
  assert.equal(d.dropped_kind, 'human');
  assert.equal(d.drop_reason, 'not worth it');
  assert.equal(d.archived, true);
  assert.ok(existsSync(join(root, '.astrocode', 'fixes', 'archive', b.id)));
  assert.deepEqual(leanFixes(root), []);
  assert.deepEqual(openFixes(root), []);
  assert.equal(findLeanFix(root, { phase: '01-x', criterion: 'C4' }), null);
  assert.equal(loadFixes(root).fixes.length, 2);
  await assert.rejects(setFixStatus(root, b.id, 'open'), /was dropped/);
});

test('only a lean fix can be dropped, and only fix accept can --agent claude accept one', async () => {
  const { dropFix } = await load();
  const root = project();
  const plain = await addFix(root, { title: 'plain bug' });
  await assert.rejects(dropFix(root, plain.id, { reason: 'x' }), /not an open point/);
  assert.equal((await setFixStatus(root, plain.id, 'accepted')).status, 'accepted');
  const l = await lean(root, 'C3');
  await assert.rejects(setFixStatus(root, l.id, 'accepted'), /ac fix accept/);
  assert.equal((await setFixStatus(root, l.id, 'executing')).status, 'executing');
});

test('dropped is not a status anyone can set, and the error text is unchanged', () => {
  assert.deepEqual(FIX_STATUSES, ['open', 'diagnosing', 'executing', 'verified', 'accepted', 'rejected']);
  assert.throws(() => validateFixStatus('dropped'), /unknown fix status "dropped" — choose one of: open, diagnosing, executing, verified, accepted, rejected/);
});
