// Phase 61 t14 (C15, C16, C17): the text report, from a hand-built stats object.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderStats } from '../lib/statsview.mjs';
import { PRICES, CLASSES, costOf } from '../lib/prices.mjs';

const row = (input, output) => ({ input, cache_write_5m: 10, cache_write_1h: 20, cache_read: 1000, output });
const OPUS = 'claude-opus-5-6';
const item = (extra = {}) => {
  const m = row(100, 50);
  const cost = costOf(m, PRICES.rows[OPUS]);
  return {
    wallMs: 100_000, agentMs: 150_000, byModel: { [OPUS]: { ...m, cost } },
    byRole: { builder: { ...m, total: 1180, cost, complete: true } }, cost, complete: true, unpriced: [],
    verify: { runs: 2, quick_check_fails: 3, first: 'FAIL' }, ...extra,
  };
};
const bad = () => item({ complete: false, unpriced: ['claude-nova-9'], byModel: { 'claude-nova-9': { ...row(1, 2), cost: null } }, cost: null });
const stats = (over = {}) => ({
  dirs: [{ dir: '/a', exists: true }, { dir: '/b', exists: false }], files: 1, turns: 1, input: 100, output: 50, cacheCreate: 30,
  cacheRead: 1000, fresh: 130, cacheHitRatio: 0.9, wallMs: 100_000, cost: 0.001, complete: true, unpriced: [],
  runs: [{ id: 'wf_a', workflow: 'w', phase: '01', ...item() }, { id: 'wf_b', workflow: 'w', phase: '02', ...bad() }],
  phases: [{ phase: '01', runs: ['wf_a'], ...item() }, { phase: '02', runs: ['wf_b'], ...bad() }],
  roles: item().byRole, unattributed: item(), prices: PRICES, notes: ['a note'], ...over,
});
const text = (s, o) => renderStats(s, o).join('\n');

for (const by of [undefined, 'role', 'phase']) {
  test(`--by ${by ?? '(default)'} prints times, models and roles for every run and phase`, () => {
    const lines = renderStats(stats(), { by });
    for (const head of ['phase 01 —', 'phase 02 —', 'wf_a  w', 'wf_b  w']) {
      const i = lines.findIndex((l) => l.trim().startsWith(head));
      assert.ok(i >= 0, head);
      assert.match(lines[i], /wall 1m40s · agent 2m30s/);
      assert.match(lines[i], /verify runs 2 · failed quick checks 3 · first verify FAIL/);
      assert.match(lines[i + 1], /^\s+model /);
      assert.match(lines[i + 2], /^\s+role builder: 1,180 tokens/);
    }
    assert.equal(lines[0], 'Transcript dirs: /a, /b (does not exist)');
    assert.equal(lines.includes('By role (all recorded runs):'), by === 'role');
    assert.equal(lines.includes('Runs:'), by !== 'phase');
  });
}

test('each printed cost recomputes from the printed prices and classes', () => {
  const out = text(stats());
  assert.ok(out.includes(`source ${PRICES.source}, read ${PRICES.fetched}`));
  const price = out.split('\n').find((l) => l.startsWith(`    ${OPUS}:`));
  const prices = [...price.split(': ')[1].matchAll(/[\d.]+(?= ·|$)/g)].map((m) => Number(m[0]));
  const line = out.split('\n').find((l) => l.includes(`model ${OPUS}:`));
  const tokens = [...line.split(': ')[1].matchAll(/(?:input|5m|1h|read|output) ([\d,]+)/g)].map((m) => Number(m[1].replace(/,/g, '')));
  assert.equal(tokens.length, CLASSES.length);
  const cost = Number(/cost \$([\d.]+)/.exec(line)[1]);
  assert.ok(Math.abs(tokens.reduce((n, t, i) => n + t * prices[i], 0) / 1e6 - cost) < 1e-6);
});

test('an unpriced model is named and each total holding it says incomplete', () => {
  const lines = renderStats(stats());
  assert.ok(lines.some((l) => l.includes('model claude-nova-9') && l.includes('unknown (no known price)')));
  for (const head of ['phase 02 —', 'wf_b  w']) assert.match(lines.find((l) => l.trim().startsWith(head)), /incomplete — no known price for claude-nova-9/);
});

test('a short check is named as such', () => {
  assert.match(text(stats({ phases: [{ phase: '01', runs: [], ...item({ verify: { runs: 1, quick_check_fails: 0, first: 'PASS', short_check: true } }) }] })), /verify runs 1 \(short check\)/);
});

test('with no recorded run it says so in one line and still prints the summary', () => {
  const lines = renderStats(stats({ runs: [], phases: [] }));
  assert.equal(lines.filter((l) => /No workflow run was recorded/.test(l)).length, 1);
  assert.ok(lines.some((l) => l.startsWith('Turns:')));
});
