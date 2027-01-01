// Phase 61 t8 (C4, C10): the roadmap writes for the risk level, the remediation claim and the reopen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initPlanning } from '../lib/planning.mjs';
import { addPhase, findPhase, renderRoadmapMd, loadRoadmap } from '../lib/roadmap.mjs';
import { riskOf } from '../lib/lean.mjs';

const load = () => import('../lib/roadmap.mjs');
async function project() {
  const root = mkdtempSync(join(tmpdir(), 'ac-rmlean-'));
  initPlanning(root, { name: 'x' });
  await addPhase(root, { number: 1, name: 'one' });
  const slug = findPhase(root, '1').slug;
  return { root, slug, entry: () => findPhase(root, '1'), raw: () => readFileSync(join(root, '.astrocode', 'roadmap.json'), 'utf8') };
}

test('an invalid level throws and writes nothing', async () => {
  const { setPhaseRisk, proposePhaseRisk } = await load();
  const p = await project();
  const before = p.raw();
  await assert.rejects(setPhaseRisk(p.root, p.slug, 'medium'), /unknown risk level/);
  await assert.rejects(proposePhaseRisk(p.root, p.slug, 'tiny'), /unknown risk level/);
  assert.equal(p.raw(), before);
});

test('a proposal leaves the phase risky; the human path records who and when', async () => {
  const { setPhaseRisk, proposePhaseRisk } = await load();
  const p = await project();
  await proposePhaseRisk(p.root, p.slug, 'small', { by: 'claude' });
  assert.equal(riskOf(p.entry()), 'risky');
  assert.equal(p.entry().risk_proposed.by, 'claude');
  await setPhaseRisk(p.root, p.slug, 'small', { by: 'me', now: new Date('2026-01-02') });
  const e = p.entry();
  assert.equal(riskOf(e), 'small');
  assert.deepEqual([e.risk_by, e.risk_kind, e.risk_at], ['me', 'human', '2026-01-02T00:00:00.000Z']);
});

test('the one remediation is claimed once, and only after exactly one failed run', async () => {
  const { claimLeanRemediation } = await load();
  const p = await project();
  await assert.rejects(claimLeanRemediation(p.root, p.slug, { runs: 0, firstFailed: false }), /exactly one/);
  await assert.rejects(claimLeanRemediation(p.root, p.slug, { runs: 2, firstFailed: true }), /exactly one/);
  await assert.rejects(claimLeanRemediation(p.root, p.slug, { runs: 1, firstFailed: false }), /did not fail/);
  await claimLeanRemediation(p.root, p.slug, { runs: 1, firstFailed: true });
  assert.equal(p.entry().lean.remediation.after_run, 1);
  await assert.rejects(claimLeanRemediation(p.root, p.slug, { runs: 1, firstFailed: true }), /already used/);
});

test('a reopen needs a reason and the limit to be reached', async () => {
  const { addLeanReopen } = await load();
  const p = await project();
  await assert.rejects(addLeanReopen(p.root, p.slug, { reason: ' ', runs: 2, limit: 2 }), /needs a reason/);
  await assert.rejects(addLeanReopen(p.root, p.slug, { reason: 'r', runs: 1, limit: 2 }), /nothing to reopen/);
  await addLeanReopen(p.root, p.slug, { reason: 'fixed it', by: 'me', runs: 2, limit: 2 });
  assert.deepEqual(p.entry().lean.reopens.map((r) => [r.reason, r.by, r.after_run]), [['fixed it', 'me', 2]]);
});

test('the lean fields change nothing in ROADMAP.md', async () => {
  const { setPhaseRisk } = await load();
  const p = await project();
  const before = renderRoadmapMd(loadRoadmap(p.root));
  await setPhaseRisk(p.root, p.slug, 'small', { by: 'me' });
  assert.equal(renderRoadmapMd(loadRoadmap(p.root)), before);
});
