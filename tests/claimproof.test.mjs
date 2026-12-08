// What the repo shows about every phase and fix — plain data, from a real .astrocode/ on disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initPlanning } from '../lib/planning.mjs';
import { paths } from '../lib/paths.mjs';
import { collectEvidence } from '../lib/claimproof.mjs';

function project() {
  const root = mkdtempSync(join(tmpdir(), 'ac-proof-'));
  initPlanning(root, { name: 'proof' });
  return root;
}
const folder = (root, rel, verdict) => {
  const dir = join(root, '.astrocode', rel);
  mkdirSync(dir, { recursive: true });
  if (verdict !== undefined) writeFileSync(join(dir, 'VERDICT.json'), typeof verdict === 'string' ? verdict : JSON.stringify(verdict));
};

test('an archived folder is reported with the milestone of the folder, across two milestones', () => {
  const root = project();
  folder(root, 'milestones/12/phases/104-a', { passed: true });
  folder(root, 'milestones/14/phases/104-a');
  const e = collectEvidence(root);
  assert.deepEqual(e.archived.map((a) => [a.number, a.milestone]), [[104, 12], [104, 14]]);
  assert.equal(e.archived[0].folder, '.astrocode/milestones/12/phases/104-a');
  assert.equal(e.archived[1].verdict, null);
});

test('01-x is phase 1, 12-x is never phase 120 and a stray name is ignored', () => {
  const root = project();
  folder(root, 'phases/01-x');
  folder(root, 'phases/12-x');
  folder(root, 'phases/notes');
  assert.deepEqual(collectEvidence(root).live.map((l) => l.number), [1, 12]);
});

test('a milestone folder whose name is not an integer is ignored', () => {
  const root = project();
  folder(root, 'milestones/old/phases/5-x');
  folder(root, 'milestones/14/phases/6-x');
  assert.deepEqual(collectEvidence(root).archived.map((a) => a.number), [6]);
});

test('a live folder is reported with and without a VERDICT.json', () => {
  const root = project();
  folder(root, 'phases/123-a', { passed: false });
  folder(root, 'phases/226-b');
  const [a, b] = collectEvidence(root).live;
  assert.deepEqual(a.verdict, { file: '.astrocode/phases/123-a/VERDICT.json', passed: false, summary: 'failed' });
  assert.equal(b.verdict, null);
});

test('each verdict shape gives its pinned passed and summary', () => {
  const root = project();
  folder(root, 'phases/1-a', { passed: true });
  folder(root, 'phases/2-b', { criteria: [{ id: 'C1', status: 'passed' }, { id: 'C2', status: 'carried', last: 'passed' }] });
  folder(root, 'phases/3-c', { criteria: [{ id: 'C1', status: 'passed' }, { id: 'C2', status: 'failed' }, { id: 'C3', status: 'carried', last: 'failed' }] });
  folder(root, 'phases/4-d', '{ not json');
  folder(root, 'phases/5-e', { something: 'else', n: 1 });
  const v = collectEvidence(root).live.map((l) => l.verdict);
  assert.deepEqual([v[0].passed, v[0].summary], [true, 'passed']);
  assert.deepEqual([v[1].passed, v[1].summary], [true, 'passed (2/2 criteria)']);
  assert.deepEqual([v[2].passed, v[2].summary], [false, 'failed (1/3 criteria passed)']);
  assert.deepEqual([v[3].passed, v[3].summary], [null, 'unreadable']);
  assert.equal(v[4].passed, null);
  assert.match(v[4].summary, /^present: \{"something":"else"/);
  assert.ok(v[4].summary.length <= 'present: '.length + 200);
});

test('fixes come from fixes.json with their status; archive and live fix folders are listed apart', () => {
  const root = project();
  writeFileSync(paths(root).fixes, JSON.stringify({ version: 1, fixes: [{ id: 'f1', status: 'accepted' }, { id: 'f2', status: 'open' }] }));
  folder(root, 'fixes/archive/f3');
  folder(root, 'fixes/f4');
  const e = collectEvidence(root);
  assert.deepEqual(e.fixes, [{ id: 'f1', status: 'accepted' }, { id: 'f2', status: 'open' }]);
  assert.deepEqual(e.fix_archive, ['f3']);
  assert.deepEqual(e.fix_live, ['f4']);
});

test('the roadmap milestone, the state milestone and the roadmap phases are read as recorded', () => {
  const root = project();
  writeFileSync(paths(root).roadmap, JSON.stringify({ version: 1, milestone: 15, phases: [{ number: 213, name: 'x', milestone: 14, status: 'pending' }] }));
  const e = collectEvidence(root);
  assert.equal(e.current, 15);
  assert.equal(e.state_milestone, 1);
  assert.deepEqual(e.roadmap, [{ number: 213, name: 'x', milestone: 14, status: 'pending' }]);
});

test('a project with no roadmap, no state file and no fixes gives nulls and empty arrays', () => {
  const root = mkdtempSync(join(tmpdir(), 'ac-proof-bare-'));
  const e = collectEvidence(root);
  assert.deepEqual(e, { current: null, state_milestone: null, roadmap: [], archived: [], live: [], fixes: [], fix_archive: [], fix_live: [] });
});
