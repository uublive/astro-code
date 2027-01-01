// Phase 61 t15 (C5, C6, C8, C1): seriousness, open points and the lean gate, on real git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildLeanScenario, fullResult, DEFAULT_CRITERIA } from './fixtures/leanscenario.mjs';
import { loadFixes } from '../lib/fixes.mjs';

const load = () => import('../lib/verdict.mjs');
const dir = (s) => join(s.root, '.astrocode', 'phases', s.slug);
const verdictOf = (s) => JSON.parse(readFileSync(join(dir(s), 'VERDICT.json'), 'utf8'));
const rec = async (s, result) => (await load()).recordVerdict(s.root, s.slug, result);
const gate = async (s) => (await load()).verifiedGate(s.root, s.slug);
const entry = (s, id) => verdictOf(s).criteria.find((c) => c.id === id);
const fixes = (s) => loadFixes(s.root).fixes;
/** Record a first FAIL and a re-check, both in full mode. */
async function two(s, first, second = first, patch = (r) => r) {
  await rec(s, fullResult(first));
  return rec(s, patch(fullResult(second)));
}
const mark = (id, extra) => (r) => ({ ...r, criteria: r.criteria.map((c) => (c.id === id ? { ...c, ...extra } : c)) });
const blocked = async (s, out, ids) => {
  assert.equal(out.lean.state, 'blocked');
  assert.deepEqual(out.lean.blocking, ids);
  assert.equal(out.passed, false);
  const g = await gate(s);
  assert.equal(g.ok, false);
  assert.match(g.reason, new RegExp(`serious criteria unmet after the lean re-check: ${ids.join(', ')}`));
  assert.deepEqual(fixes(s), []);
};

test('an unlabelled criterion unmet at both runs blocks and opens no fix', async () => {
  const s = await buildLeanScenario();
  await blocked(s, await two(s, ['C2']), ['C2']);
});

test('a serious criterion first unmet at the re-check blocks', async () => {
  const s = await buildLeanScenario();
  await blocked(s, await two(s, ['C3'], ['C1', 'C3']), ['C1']);
});

test('[edge] alone is not "not serious"', async () => {
  const s = await buildLeanScenario({ criteria: DEFAULT_CRITERIA.replace('### C2 —', '### C2 [edge] —') });
  await blocked(s, await two(s, ['C2']), ['C2']);
});

test('non-serious unmet become exactly one fix each, and the phase verifies with no human step', async () => {
  const s = await buildLeanScenario();
  const out = await two(s, ['C3', 'C4']);
  assert.equal(out.lean.state, 'open-points');
  assert.equal(out.lean.verifiable, true);
  assert.deepEqual(out.lean.open_points.map((p) => p.id), ['C3', 'C4']);
  assert.equal(fixes(s).length, 2);
  for (const { id, fix_id } of out.lean.open_points) {
    const f = fixes(s).find((x) => x.id === fix_id);
    assert.equal(f.lean_from.criterion, id);
    assert.match(f.repro, new RegExp(`check ${id}[\\s\\S]*${id} said no`));
    const e = entry(s, id);
    assert.deepEqual([e.status, e.fix_id, e.open_point], ['failed', fix_id, true]);
  }
  assert.deepEqual(await gate(s), { ok: true, reason: null });
  const { openLeanPoints } = await import('../lib/defer.mjs');
  await openLeanPoints(s.root, s.slug);
  assert.equal(fixes(s).length, 2);
  assert.match(spawnSync('git', ['log', '-1', '--format=%s'], { cwd: s.root, encoding: 'utf8' }).stdout, /run 2 — 2 open points/);
  const { leanOf } = await load();
  assert.deepEqual([leanOf(s.root, s.slug).state, leanOf(s.root, s.slug).open_points.length], ['open-points', 2]);
});

test('a label edited to "no" after the plan is ignored and reported', async () => {
  const s = await buildLeanScenario();
  await rec(s, fullResult(['C2']));
  s.commitFile(`.astrocode/phases/${s.slug}/CRITERIA.md`, DEFAULT_CRITERIA.replace('- **Fails if:** it does not\n\n### C3', '- **Fails if:** it does not\n- **Serious:** no\n\n### C3'));
  const out = await rec(s, fullResult(['C2']));
  assert.deepEqual(out.lean.label_changes, ['C2']);
  await blocked(s, out, ['C2']);
});

test('a verifier raise blocks, and survives a later cheap record', async () => {
  const s = await buildLeanScenario();
  await rec(s, mark('C3', { serious: true })(fullResult(['C3'])));
  await rec(s, { mode: 'narrowed', stage: 'cheap', criteria: [{ id: 'C3', passed: false }] });
  assert.equal(entry(s, 'C3').serious, true);
  await blocked(s, await rec(s, fullResult(['C3'])), ['C3']);
});

test('a verifier cannot lower seriousness', async () => {
  const s = await buildLeanScenario();
  const out = await two(s, ['C1'], ['C1'], mark('C1', { serious: false }));
  assert.deepEqual(out.lean.lowered, ['C1']);
  await blocked(s, out, ['C1']);
});

test('a hand-edited verdict cannot turn a serious criterion into an open point or cite a missing fix', async () => {
  const s = await buildLeanScenario();
  await two(s, ['C3']);
  const file = join(dir(s), 'VERDICT.json');
  const good = readFileSync(file, 'utf8');
  const fixId = entry(s, 'C3').fix_id;
  const edit = (fn) => { const v = JSON.parse(good); fn((id) => v.criteria.find((c) => c.id === id)); writeFileSync(file, JSON.stringify(v)); };
  edit((e) => Object.assign(e('C1'), { status: 'failed', fix_id: fixId, open_point: true }));
  assert.match((await gate(s)).reason, /serious criteria unmet/);
  edit((e) => { e('C3').fix_id = 'nope'; });
  assert.match((await gate(s)).reason, /no open point records it/);
});

test('with the opt-in off a lean verdict with open points is refused', async () => {
  const s = await buildLeanScenario();
  await two(s, ['C3']);
  s.ac('config', 'unset', 'workflow.mode');
  assert.equal((await gate(s)).ok, false);
});

test('a plain project: an [edge]-only FAIL stays unverified, with no fix and the same canDefer', async () => {
  const s = await buildLeanScenario({ plain: true, criteria: DEFAULT_CRITERIA.replace('### C3 —', '### C3 [edge] —') });
  await two(s, ['C3']);
  assert.equal((await gate(s)).ok, false);
  assert.deepEqual(fixes(s), []);
  const { canDefer } = await load();
  assert.equal(canDefer(s.root, s.slug, 'C3', readFileSync(join(dir(s), 'CRITERIA.md'), 'utf8')).ok, true);
});
