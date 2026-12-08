// End to end: the write itself. One fast-forward commit that keeps everything it did not decide to
// change (C11), a lost race that spares the other writer's change (C12), an unreachable registry that
// refuses and changes nothing (C13), and a remote that is only ever a local path (C17).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { git } from '../lib/git.mjs';
import { buildScenario, loseFirstPush, ac } from './fixtures/reconcilescenario.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const gR = (s, ...a) => git(a, { cwd: s.R }).stdout.trim();
const reconcile = (s, ...args) => ac(['registry', 'reconcile', ...args], s.P);
const keyOf = (c) => `${c.type}:${c.number ?? c.id}`;

test('C11: --apply is one fast-forward commit that changes only registry.json and keeps everything else', () => {
  const s = buildScenario();
  gR(s, 'config', 'receive.denyNonFastForwards', 'true');
  gR(s, 'config', 'receive.denyDeletes', 'true');
  const t0 = s.tip();
  const before = s.registry();
  const r = reconcile(s, '--apply');
  assert.equal(r.status, 0, r.stderr);
  const t1 = s.tip();
  assert.notEqual(t1, t0);
  assert.equal(gR(s, 'rev-parse', `${t1}^`), t0);
  assert.equal(gR(s, 'rev-list', '--count', `${t0}..${t1}`), '1');
  assert.deepEqual(gR(s, 'diff', '--name-only', t0, t1).split('\n'), ['registry.json']);
  const after = s.registry();
  assert.equal(after.claims.length, 402);
  assert.equal(after.version, before.version);
  const changed = new Set([...ARCHIVED.map((n) => `phase:${n}`), ...[s.fixes.accepted, s.fixes.rejected, s.fixes.archived].map((id) => `fix:${id}`)]);
  assert.equal(before.claims.filter((c) => c.status !== 'active').length, 341);
  after.claims.forEach((c, i) => {
    const was = before.claims[i];
    assert.equal(keyOf(c), keyOf(was), 'claim order is kept');
    if (!changed.has(keyOf(c))) { assert.deepEqual(c, was, keyOf(c)); return; }
    assert.ok(c.reconciled_at && c.reconciled_by, keyOf(c));
    for (const [k, v] of Object.entries(was)) if (k !== 'status') assert.deepEqual(c[k], v, `${keyOf(c)}.${k}`);
  });
  assert.equal(after.claims.filter((c, i) => c.status !== before.claims[i].status).length, changed.size);
});

test('C12: a claim the other writer changed is skipped and named, theirs survives, the other 14 retire', () => {
  const s = buildScenario();
  const { otherCommit } = loseFirstPush(s, (reg) => {
    Object.assign(reg.claims.find((c) => c.type === 'phase' && c.number === 104), { status: 'abandoned', reason: 'other writer' });
  });
  const r = reconcile(s, '--apply');
  assert.equal(r.status, 0, r.stderr);
  const c104 = s.phase(104);
  assert.deepEqual({ status: c104.status, reason: c104.reason }, { status: 'abandoned', reason: 'other writer' });
  assert.equal('reconciled_at' in c104 || 'reconciled_by' in c104, false);
  assert.match(r.stdout, /skipped \(changed since the plan was made\):\n  phase 104 — changed since the plan was made \(now abandoned\)/);
  assert.match(r.stdout.split('\n')[0], /✓ retired 14 phase claim\(s\)/);
  for (const n of ARCHIVED.filter((x) => x !== 104)) {
    const c = s.phase(n);
    assert.deepEqual([c.status, c.archived_milestone], ['complete', 14], String(n));
  }
  assert.equal(git(['merge-base', '--is-ancestor', otherCommit, s.tip()], { cwd: s.R }).status, 0);
});

test('C13: with the registry unreachable, --apply refuses, says so, and leaves P and R as they were', () => {
  const s = buildScenario({ adr: true });
  const [tip, status] = [s.tip(), s.status()];
  const tracked = git(['ls-files'], { cwd: s.P }).stdout;
  git(['remote', 'set-url', 'origin', join(s.P, 'a-path-that-does-not-exist.git')], { cwd: s.P });
  const r = reconcile(s, '--apply', '--abandon', '121', '--renumber-adr', s.adr.files[0]);
  assert.notEqual(r.status, 0);
  const said = r.stdout + r.stderr;
  assert.match(said, /cannot reach/);
  assert.match(said, /nothing was changed/);
  assert.doesNotMatch(said, /registry init/);
  assert.doesNotMatch(said, /not initiali[sz]ed/);
  assert.equal(s.status(), status);
  assert.equal(git(['ls-files'], { cwd: s.P }).stdout, tracked);
  assert.equal(gR(s, 'rev-parse', `refs/heads/${s.branch}`), tip);
});

test('C17: every remote these tests touch is under tmpdir() and reached by path, never by a network transport', () => {
  const s = buildScenario();
  assert.ok(s.R.startsWith(tmpdir()), s.R);
  const url = git(['remote', 'get-url', 'origin'], { cwd: s.P }).stdout.trim();
  assert.equal(url, s.R);
  assert.doesNotMatch(url, /^[a-z+]+:\/\//i);
  assert.doesNotMatch(url, /^[^/]+@[^/]+:/);
  // and the whole run works with every other transport switched off
  const r = ac(['registry', 'reconcile', '--json'], s.P);
  assert.equal(r.status, 0, r.stderr);
});
