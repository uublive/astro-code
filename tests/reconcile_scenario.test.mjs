// Self-test of scenario S: the helper must build exactly the world CRITERIA.md describes, or every
// end-to-end test built on it proves nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { git } from '../lib/git.mjs';
import { buildScenario, loseFirstPush, FIXTURE } from './fixtures/reconcilescenario.mjs';

const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const folderOf = (dir, n) => readdirSync(dir).filter((e) => e.startsWith(`${n}-`));

test('R is under tmpdir() and is the only remote of P, reached by path', () => {
  const s = buildScenario();
  assert.ok(s.R.startsWith(tmpdir()), s.R);
  assert.equal(git(['remote'], { cwd: s.P }).stdout.trim(), 'origin');
  assert.equal(git(['remote', 'get-url', 'origin'], { cwd: s.P }).stdout.trim(), s.R);
  assert.equal(s.R.includes('://'), false);
  assert.equal(git(['rev-parse', '--is-bare-repository'], { cwd: s.R }).stdout.trim(), 'true');
});

test('the registry at the tip is the fixture, byte for byte: 402 claims, 61 active (38 phase, 21 fix, 2 milestone)', () => {
  const s = buildScenario();
  assert.equal(s.sibling('registry.json'), readFileSync(FIXTURE, 'utf8'));
  const claims = s.registry().claims;
  assert.equal(claims.length, 402);
  const active = claims.filter((c) => c.status === 'active');
  assert.deepEqual(['phase', 'fix', 'milestone'].map((t) => active.filter((c) => c.type === t).length), [38, 21, 2]);
  assert.deepEqual(active.filter((c) => c.type === 'milestone').map((c) => c.number), [5, 15]);
});

test('both sibling files are on the branch beside registry.json', () => {
  const s = buildScenario();
  const names = git(['ls-tree', '--name-only', s.tip()], { cwd: s.R }).stdout.trim().split('\n');
  assert.deepEqual(names.sort(), ['DECISIONS.md', 'adr-claims.json', 'registry.json']);
  assert.ok(s.sibling('adr-claims.json').includes('"claims"'));
});

test('every folder group in P exists as listed, and the unproven phases have none', () => {
  const s = buildScenario();
  const ac = join(s.P, '.astrocode');
  for (const n of ARCHIVED) {
    const [f] = folderOf(join(ac, 'milestones/14/phases'), n);
    assert.ok(f && existsSync(join(ac, 'milestones/14/phases', f, 'VERDICT.json')), `archived ${n}`);
  }
  for (const n of [123, 124, 131]) assert.ok(existsSync(join(ac, 'phases', folderOf(join(ac, 'phases'), n)[0], 'VERDICT.json')), `live ${n}`);
  for (const n of [226, 227, 228, 229]) {
    const [f] = folderOf(join(ac, 'phases'), n);
    assert.ok(f && !existsSync(join(ac, 'phases', f, 'VERDICT.json')), `live without verdict ${n}`);
  }
  for (const n of [121, 122, 139, 223]) {
    assert.deepEqual(folderOf(join(ac, 'phases'), n), []);
    assert.deepEqual(folderOf(join(ac, 'milestones/14/phases'), n), []);
  }
  const roadmap = JSON.parse(readFileSync(join(ac, 'roadmap.json'), 'utf8'));
  assert.equal(roadmap.milestone, 15);
  assert.deepEqual(roadmap.phases.map((p) => [p.number, p.milestone, p.status]).filter(([n]) => n >= 213 && n <= 222).map((x) => x[1]), Array(10).fill(14));
  assert.deepEqual(roadmap.phases.filter((p) => [225, 230].includes(p.number)).map((p) => p.milestone), [15, 15]);
  assert.ok(roadmap.phases.every((p) => p.status === 'pending'));
  assert.equal(s.status(), '', 'P starts clean');
  assert.equal(s.verdictOf(123), 'passed (2/2 criteria)');
});

test('the five fix states are as returned', () => {
  const s = buildScenario();
  const f = s.fixes;
  assert.equal(f.unrecorded.length, 17);
  const recorded = JSON.parse(readFileSync(join(s.P, '.astrocode/fixes.json'), 'utf8')).fixes;
  assert.deepEqual(recorded.map((x) => [x.id, x.status]), [[f.accepted, 'accepted'], [f.rejected, 'rejected'], [f.open, 'open']]);
  assert.ok(existsSync(join(s.P, '.astrocode/fixes/archive', f.archived)));
  for (const id of [f.accepted, f.rejected, f.archived, f.open, ...f.unrecorded]) assert.equal(s.fix(id).status, 'active');
  assert.equal(new Set([f.accepted, f.rejected, f.archived, f.open, ...f.unrecorded]).size, 21);
});

test('with adr: true there are two 0264 files with different adding commits and two 0264 headings; two builds agree', () => {
  const a = buildScenario({ adr: true });
  const b = buildScenario({ adr: true });
  const adders = a.adr.files.map((f) => git(['log', '--diff-filter=A', '--format=%H', '--', f], { cwd: a.P }).stdout.trim());
  assert.equal(a.adr.files.length, 2);
  assert.ok(adders[0] && adders[1] && adders[0] !== adders[1]);
  const log = readFileSync(join(a.P, a.adr.log), 'utf8');
  assert.equal(log.match(/^## ADR-0264 /gm).length, 2);
  const claims = JSON.parse(a.sibling('adr-claims.json'));
  assert.ok(claims.backfill);
  assert.equal(new Set(claims.claims.map((c) => c.number)).size, claims.claims.length);
  const text = (s, rel) => readFileSync(join(s.P, rel), 'utf8');
  const tree = (s, dir) => readdirSync(join(s.P, dir)).sort().map((n) => [n, text(s, `${dir}/${n}`)]);
  assert.deepEqual(tree(a, 'docs/adr'), tree(b, 'docs/adr'));
  assert.equal(text(a, a.adr.log), text(b, b.adr.log));
  for (const rel of a.adr.citing) assert.equal(text(a, rel), text(b, rel));
  assert.equal(a.status(), '');
});

test('loseFirstPush: the first push to the branch fails and leaves the other writer as the tip; the second succeeds', () => {
  const s = buildScenario();
  const before = s.tip();
  const { otherCommit } = loseFirstPush(s, (r) => { r.claims.find((c) => c.type === 'phase' && c.number === 104).status = 'abandoned'; });
  assert.notEqual(otherCommit, before);
  const pushOne = () => {
    git(['fetch', '--quiet', 'origin', s.branch], { cwd: s.P });
    const tip = git(['rev-parse', 'FETCH_HEAD'], { cwd: s.P }).stdout.trim();
    const tree = git(['rev-parse', `${tip}^{tree}`], { cwd: s.P }).stdout.trim();
    const c = git(['commit-tree', tree, '-p', tip, '-m', 'mine'], { cwd: s.P }).stdout.trim();
    return { c, res: git(['push', 'origin', `${c}:refs/heads/${s.branch}`], { cwd: s.P }) };
  };
  // the first attempt is built on the OLD tip, so it loses for two reasons; build it on `before`
  const tree = git(['rev-parse', `${before}^{tree}`], { cwd: s.P }).stdout.trim();
  git(['fetch', '--quiet', 'origin', s.branch], { cwd: s.P });
  const mine = git(['commit-tree', tree, '-p', before, '-m', 'mine'], { cwd: s.P, env: { GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } }).stdout.trim();
  const first = git(['push', 'origin', `${mine}:refs/heads/${s.branch}`], { cwd: s.P });
  assert.notEqual(first.status, 0, 'the first push is rejected');
  assert.equal(s.tip(), otherCommit, 'and the other writer\'s commit is the tip');
  assert.equal(s.phase(104).status, 'abandoned');
  const second = pushOne();
  assert.equal(second.res.status, 0, second.res.stderr);
  assert.equal(s.tip(), second.c);
  assert.equal(statSync(s.R).isDirectory(), true);
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', otherCommit, s.tip()], { cwd: s.R }).status, 0);
});
