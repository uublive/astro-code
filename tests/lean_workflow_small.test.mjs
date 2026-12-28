// Phase 61 t11 (C11, C14): the small flow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WF = join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows', 'lean-phase.mjs');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const GOOD = { passed: true, summary: 'ok', criteria: [{ passed: true }, { passed: true }] };

async function run({ risk = 'small', gate = { ranSuite: true, passed: true, testsRun: 2 }, check = GOOD, missing = [] } = {}) {
  const calls = [];
  const agent = async (prompt, opts = {}) => {
    calls.push({ prompt, opts });
    const l = opts.label;
    if (l === 'lean:discover') return { criteriaCommitted: false, planned: false, tasks: [] };
    if (l === 'lean:build') return { tasks: ['t1'], committed: ['t1'] };
    if (l === 'stamp-audit') return { tasks: ['t1'], missing };
    if (l === 'testgate') return gate;
    if (l === 'lean:check') return check;
    if (l === 'criteria:commit') return { committed: true };
    if (l === 'verdict:plan') return { mode: 'refused', lean: { state: 'blocked' } };
    return {};
  };
  const src = readFileSync(WF, 'utf8').replace(/^export const meta/m, 'const meta');
  const result = await new AsyncFunction('phase', 'agent', 'parallel', 'log', 'args', src)(
    () => {}, agent, async (t) => Promise.all(t.map((f) => f())), () => {},
    { root: '/tmp/proj', phase: '61-small', risk },
  );
  return { result, calls, labels: calls.map((c) => c.opts.label) };
}

test('a small run is build, stamp check, targeted tests and one short check by another agent', async () => {
  const { calls, labels, result } = await run();
  assert.deepEqual(labels, ['lean:discover', 'lean:build', 'stamp-audit', 'testgate', 'lean:check']);
  const check = calls.at(-1);
  assert.equal(check.opts.agentType, 'astro-verifier');
  assert.match(check.prompt, /TWO or THREE/);
  assert.match(check.prompt, /Do NOT read PLAN\.md/);
  assert.equal(check.opts.schema.properties.criteria.maxItems, 3);
  assert.equal(result.stoppedReason, 'passed');
  assert.equal(result.check.passed, true);
  for (const c of calls) {
    assert.doesNotMatch(c.prompt, /ac suite run/);
    for (const m of c.prompt.matchAll(/full suite/g)) assert.match(c.prompt.slice(Math.max(0, m.index - 20), m.index), /never run the\s*$/);
  }
});

test('red targeted tests or a failed check stop with check.passed false', async () => {
  for (const gate of [{ ranSuite: true, passed: false }, { ranSuite: true, passed: true, testsRun: 0 }, null]) {
    const r = await run({ gate });
    assert.equal(r.result.stoppedReason, 'tests-red');
    assert.equal(r.result.check.passed, false);
    assert.ok(!r.labels.includes('lean:check'));
  }
  for (const check of [{ passed: false, criteria: [{ passed: false }, { passed: true }] }, { passed: true, criteria: [{ passed: true }] }, null]) {
    const r = await run({ check });
    assert.equal(r.result.stoppedReason, 'check-failed');
    assert.equal(r.result.check.passed, false);
  }
});

test('no test linked is not red, and nothing reached means check is null', async () => {
  assert.equal((await run({ gate: { ranSuite: false, passed: true, testsRun: 0 } })).result.stoppedReason, 'passed');
  const r = await run({ missing: ['t1'] });
  assert.equal(r.result.stoppedReason, 'unstamped');
  assert.equal(r.result.check, null);
});

test('an unknown risk value runs the risky flow', async () => {
  const { labels } = await run({ risk: 'tiny' });
  assert.ok(labels.includes('lean:criteria'));
  assert.ok(labels.includes('verdict:plan'));
});
