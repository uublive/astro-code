// Phase 61 t10 (C15, C16, C17): runs, phases, roles, models, times, verify figures and cost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { statsFixture, writeRun, history, USAGE, OPUS, SONNET, COST, T0 } from './fixtures/statsfixture.mjs';
import { transcriptSlug } from '../hooks/_astro-ctx.mjs';

const load = () => import('../lib/stats.mjs');
const collect = async (f, opts = {}) => (await load()).collectStats(f.root, { configDirs: [f.cfg], ...opts });
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, `${m}: ${a} != ${b}`);
const K = ['input', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'output'];
const ONE = [100, 10, 20, 1000, 50];
const times = (n, row) => assert.deepEqual(K.map((k) => row[k]), ONE.map((v) => v * n));

for (const mode of ['lean', 'plain']) {
  test(`every per-run and per-phase figure equals the recorded value (${mode} project)`, async () => {
    const f = statsFixture();
    if (mode === 'lean') writeFileSync(join(f.root, '.astrocode', 'config.json'), '{"workflow":{"mode":"lean"}}');
    const s = await collect(f);
    assert.deepEqual(s.runs.map((r) => [r.id, r.phase, r.wallMs, r.agentMs]), [['wf_a', '01-alpha', 100_000, 150_000], ['wf_b', '01-alpha', 50_000, 40_000], ['wf_c', '02-beta', 30_000, 25_000]]);
    const [a, b, c] = s.runs;
    times(1, a.byModel[OPUS]); times(1, a.byModel[SONNET]); times(1, b.byModel[OPUS]); times(1, c.byModel[SONNET]);
    times(1, a.byRole.builder); times(1, a.byRole.clerk); times(1, b.byRole.verifier);
    assert.equal(a.byRole.executor, undefined);
    near(a.cost, COST[OPUS] + COST[SONNET], 'run a');
    near(b.byModel[OPUS].cost, COST[OPUS], 'run b');
    assert.equal(a.complete, true);
    const [p1, p2] = s.phases;
    assert.deepEqual([p1.phase, p1.runs, p1.wallMs, p1.agentMs], ['01-alpha', ['wf_a', 'wf_b'], 150_000, 190_000]);
    times(2, p1.byModel[OPUS]); times(1, p1.byModel[SONNET]); times(1, p2.byModel[SONNET]);
    near(p1.cost, 2 * COST[OPUS] + COST[SONNET], 'phase 1');
  });
}

test('model, role and phase totals agree with each other and with the grand total minus unattributed', async () => {
  const s = await collect(statsFixture());
  const sum = (rows) => Object.values(rows).reduce((n, r) => n + K.reduce((m, k) => m + r[k], 0), 0);
  const phases = s.phases.reduce((n, p) => n + sum(p.byModel), 0);
  assert.equal(sum(s.models), phases);
  assert.equal(sum(s.roles), phases);
  assert.equal(phases + sum(s.unattributed.byModel), s.input + s.cacheCreate + s.cacheRead + s.output);
  times(1, s.unattributed.byRole.orchestrator);
  assert.equal(s.turns, 5);
});

test('a model with no price keeps its tokens, has no cost and makes each total that holds it incomplete', async () => {
  const s = await collect(statsFixture({ unpriced: true }));
  const c = s.runs[2];
  assert.equal(c.byModel['claude-nova-9'].cost, null);
  assert.equal(c.byModel['claude-nova-9'].output, USAGE.output_tokens);
  for (const t of [c, s.phases[1], s]) {
    assert.equal(t.complete, false);
    assert.deepEqual(t.unpriced, ['claude-nova-9']);
  }
  near(c.cost, COST[SONNET], 'priced part only');
  assert.equal(s.runs[0].complete, true);
});

test('verify figures: quick checks counted apart, first result from the first verifier line', async () => {
  const s = await collect(statsFixture());
  assert.deepEqual(s.phases.map((p) => p.verify), [{ runs: 2, quick_check_fails: 3, first: 'FAIL' }, { runs: 1, quick_check_fails: 0, first: 'PASS' }]);
  assert.deepEqual(s.runs.map((r) => r.verify), [{ runs: 1, quick_check_fails: 3, first: 'FAIL' }, { runs: 1, quick_check_fails: 0, first: 'PASS' }, { runs: 1, quick_check_fails: 0, first: 'PASS' }]);
});

test('a small lean phase reads its short check from the run result, marked as such', async () => {
  const f = statsFixture({ verdicts: false });
  const agents = [{ id: 'k', label: 'lean:check', type: 'astro-verifier', model: OPUS, from: 2000, ms: 1000 }];
  writeRun(f.cfg, f.root, { runId: 'wf_s1', phase: '03-small', start: 2000, seconds: 10, agents, result: { check: { passed: false } } });
  writeRun(f.cfg, f.root, { runId: 'wf_s2', phase: '03-small', start: 3000, seconds: 10, agents, result: { check: { passed: true } } });
  writeRun(f.cfg, f.root, { runId: 'wf_s3', phase: '03-small', start: 4000, seconds: 10, agents, result: {} });
  const s = await collect(f);
  const p = s.phases.find((x) => x.phase === '03-small');
  assert.deepEqual(p.verify, { runs: 2, quick_check_fails: 0, first: 'FAIL', short_check: true });
  assert.equal(s.runs.find((r) => r.id === 'wf_s3').verify.runs, 0);
});

test('missing folders, broken run files and silent agents become notes, never a throw', async () => {
  const f = statsFixture();
  writeFileSync(join(f.cfg, 'projects', transcriptSlug(f.root), 'sess1', 'workflows', 'wf_bad.json'), '{nope');
  writeRun(f.cfg, f.root, { runId: 'wf_q', phase: '02-beta', start: 5000, seconds: 1, agents: [{ id: 'q', label: 'x', from: 5000, ms: 1, silent: true }] });
  const notes = (await collect(f)).notes.join('\n');
  assert.match(notes, /wf_bad\.json could not be read/);
  assert.match(notes, /agent q has no transcript/);
  const bare = { cfg: f.cfg, root: '/nowhere/else' };
  mkdirSync(join(f.cfg, 'projects', transcriptSlug(bare.root)), { recursive: true });
  assert.match((await collect(bare)).notes.join('\n'), /no recorded workflow run/);
});

test('two config dirs are both read and both named', async () => {
  const f = statsFixture();
  const g = statsFixture({ root: f.root });
  const s = await (await load()).collectStats(f.root, { configDirs: [f.cfg, g.cfg, '/does/not/exist'] });
  assert.deepEqual(s.dirs.map((d) => d.exists), [true, true, false]);
  assert.equal(s.files, 10);
});

test('a phase verified by hand, with a history and no run, is still listed', async () => {
  const f = statsFixture();
  history(f.root, '09-hand', [{ run: 1, at: new Date(T0).toISOString(), passed: true }]);
  const p = (await collect(f)).phases.find((x) => x.phase === '09-hand');
  assert.deepEqual([p.runs, p.verify.runs, p.verify.first], [[], 1, 'PASS']);
});
