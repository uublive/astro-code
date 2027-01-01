// Phase 61 t7 (C4, C12, C13, C14): the risky lean flow, driven with recording stand-ins and scripted replies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileModels } from '../lib/models.mjs';

const WF = join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows', 'lean-phase.mjs');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const TASKS = ['t1', 't2', 't3', 't4'];

async function run({ args = {}, discover, build, planIds = TASKS, missing = [], plans = [], verifiers = [], records = [], cheap, claim = true, moved = true } = {}) {
  const calls = [];
  let parallels = 0;
  const pq = [...plans];
  const vq = [...verifiers];
  const rq = [...records];
  let n = 0;
  const agent = async (prompt, opts = {}) => {
    calls.push({ prompt, opts });
    const l = opts.label;
    if (l === 'lean:discover') return discover ?? { criteriaCommitted: false, planned: false, tasks: [] };
    if (l === 'criteria:commit') return { committed: true };
    if (l === 'lean:build') return build ?? { tasks: TASKS, committed: TASKS, summary: 'ok' };
    if (l === 'stamp-audit') return { tasks: planIds, missing };
    if (l === 'verify:cheap') return cheap ?? { clean: true, unmet: [], fast: { mode: 'milestone', tests: ['tests/a.test.mjs'], command: 'node --test tests/a.test.mjs', passed: true } };
    if (l === 'verdict:plan') {
      if (pq.length) return pq.shift();
      return n++ === 0
        ? { mode: 'full', reason: 'x', lean: { step: 'verify', remediation: 'available' } }
        : { mode: 'targeted', floor: ['C1', 'C2'], why: { C1: 'unmet in run 1' }, carry: [{ id: 'C3' }], base: { run: 1, commit: 'abc1234' }, range: 'abc1234..HEAD', lean: { step: 'recheck', remediation: 'spent' } };
    }
    if (l === 'verdict:record') return rq.shift() ?? { recorded: true, run: 1, passed: false, lean: { state: 'failed' } };
    if (l === 'lean:remediate-claim') return { claimed: claim };
    if (l === 'lean:remediate') return { headBefore: 'a', headAfter: moved ? 'b' : 'a' };
    if (opts.agentType === 'astro-verifier') return vq.shift() ?? { passed: false, criteriaFound: true, summary: 'C1', criteria: [{ id: 'C1', passed: false, command: 'c', output: 'o' }] };
    return { count: 1 };
  };
  const src = readFileSync(WF, 'utf8').replace(/^export const meta/m, 'const meta');
  const result = await new AsyncFunction('phase', 'agent', 'parallel', 'log', 'args', src)(
    () => {}, agent, async (t) => { parallels++; return Promise.all(t.map((f) => f())); }, () => {},
    { root: '/tmp/proj', phase: '61-lean', risk: 'risky', ...args },
  );
  const by = (label) => calls.filter((c) => c.opts.label === label);
  const verifiers_ = calls.filter((c) => c.opts.agentType === 'astro-verifier');
  return { result, calls, by, verifiers: verifiers_, parallels };
}

for (const profile of ['max', 'balanced', 'fast']) {
  test(`a fresh risky run under ${profile}: criteria, then one opus builder, then a plan-blind verifier`, async () => {
    const { calls, by, verifiers, parallels } = await run({ args: { models: profileModels(profile) }, records: [{ recorded: true, passed: true, lean: { state: 'passed', verifiable: true } }] });
    const order = calls.map((c) => c.opts.label);
    assert.ok(order.indexOf('lean:criteria') < order.indexOf('lean:build'));
    assert.ok(order.indexOf('lean:build') < order.indexOf('lean:verify'));
    const author = by('lean:criteria')[0];
    assert.equal(author.opts.agentType, 'astro-criteria-author');
    assert.match(author.prompt, /do NOT read PLAN\.md/);
    assert.match(author.prompt, /\*\*Serious:\*\*/);
    assert.equal(by('lean:build').length, 1);
    assert.equal(by('lean:build')[0].opts.model, 'opus');
    assert.match(by('lean:build')[0].prompt, /CRITERIA\.md — the pre-registered/);
    assert.match(by('lean:build')[0].prompt, /Never edit CRITERIA\.md/);
    assert.equal(verifiers.length, 1);
    assert.match(verifiers[0].prompt, /Do NOT read PLAN\.md/);
    assert.equal(parallels, 0);
    for (const c of calls) {
      assert.equal(c.opts.isolation, undefined);
      assert.ok(!['astro-researcher', 'astro-planner', 'Explore'].includes(c.opts.agentType));
    }
  });
}

test('on a local model no call carries a model or an effort', async () => {
  const { calls } = await run({ args: { models: { executor: 'inherit', verifier: 'inherit' }, reasoning: { executor: 'high' } } });
  for (const c of calls) {
    assert.equal(c.opts.model, undefined, c.opts.label);
    assert.equal(c.opts.effort, undefined, c.opts.label);
  }
});

test('the builder stays on opus when the executor role is cheaper', async () => {
  const { by } = await run({ args: { models: { executor: 'sonnet' } } });
  assert.equal(by('lean:build')[0].opts.model, 'opus');
});

for (const effort of ['light', 'standard', 'deep']) {
  test(`a verifier that always fails at ${effort}: two verifier calls and one claimed remediation, no more`, async () => {
    const { calls, by, verifiers, result } = await run({
      args: { effort },
      records: [{ recorded: true, passed: false, lean: { state: 'failed' } }, { recorded: true, passed: false, lean: { state: 'blocked', blocking: ['C1'] } }],
    });
    assert.equal(verifiers.length, 2);
    assert.equal(by('lean:remediate').length, 1);
    const order = calls.map((c) => c.opts.label);
    assert.ok(order.indexOf('lean:remediate-claim') < order.indexOf('lean:remediate'));
    assert.match(verifiers[1].prompt, /Observe exactly the FLOOR, from scratch: C1 \(unmet in run 1\); C2/);
    assert.match(verifiers[1].prompt, /Carry these, citing run 1 @ abc1234[^.]*: C3\./);
    assert.match(verifiers[1].prompt, /Never continue to a run of every criterion/);
    assert.equal(result.stoppedReason, 'blocked');
  });
}

test('a refused or unusable plan stops with no verifier and no remediation', async () => {
  for (const plan of [{ mode: 'refused', reason: 'limit', lean: { state: 'blocked' } }, { mode: 'narrowed' }, null]) {
    const { verifiers, by, result } = await run({ plans: [plan] });
    assert.equal(verifiers.length, 0);
    assert.equal(by('lean:remediate').length, 0);
    assert.equal(result.stoppedReason, plan?.mode === 'refused' ? 'blocked' : 'no-plan');
  }
});

test('a verdict that was not saved stops the run', async () => {
  const { by, verifiers, result } = await run({ records: [{ recorded: false, note: 'nope' }] });
  assert.equal(result.stoppedReason, 'verdict-not-saved');
  assert.equal(verifiers.length, 1);
  assert.equal(by('lean:remediate-claim').length, 0);
});

test('a refused claim means no remediation, and a remediation with no commit spends no re-check', async () => {
  const refused = await run({ claim: false });
  assert.equal(refused.by('lean:remediate').length, 0);
  assert.equal(refused.verifiers.length, 1);
  const idle = await run({ moved: false });
  assert.equal(idle.result.stoppedReason, 'no-progress');
  assert.equal(idle.verifiers.length, 1);
});

test('a resumed run remediates before it spends the re-check', async () => {
  const recheck = { mode: 'targeted', floor: ['C1'], carry: [], base: { run: 1, commit: 'abc' }, range: 'abc..HEAD', first: ['C1'], lean: { step: 'recheck', remediation: 'available' } };
  const { calls, verifiers } = await run({ plans: [recheck, { ...recheck, lean: { step: 'recheck', remediation: 'spent' } }] });
  const order = calls.map((c) => c.opts.label);
  assert.ok(order.indexOf('lean:remediate') < order.indexOf('lean:recheck'));
  assert.equal(verifiers.length, 1);
});

test('the builder is told one stamped commit per task and never to squash', async () => {
  const { by } = await run();
  const p = by('lean:build')[0].prompt;
  assert.match(p, /ONE atomic commit whose subject ends with `\(phase 61 <taskId>\)`/);
  assert.match(p, /never squash/);
});

test('with t1 and t2 already stamped the builder gets t3 and t4 only and does not re-plan', async () => {
  const discover = { criteriaCommitted: true, planned: true, tasks: TASKS.map((id) => ({ id, title: id, done: id === 't1' || id === 't2' })) };
  const { by } = await run({ discover });
  const p = by('lean:build')[0].prompt;
  assert.match(p, /do NOT re-plan/);
  assert.match(p, /t3 \(t3\), t4 \(t4\)\./);
  assert.doesNotMatch(p, /t1 \(t1\)/);
  assert.equal(by('lean:criteria').length, 0);
});

test('a task with no stamped commit fails the run before any verify', async () => {
  const { verifiers, result } = await run({ missing: ['t4'] });
  assert.equal(result.stoppedReason, 'unstamped');
  assert.equal(result.verdict.passed, false);
  assert.equal(verifiers.length, 0);
});

test('a builder that lists too few tasks cannot hide one: the plan decides, and a reported gap is never dropped', async () => {
  for (const listed of [['t1', 't2', 't3'], ['t1', 't2']]) {
    const short = { tasks: listed, committed: listed, summary: 'all done' };
    const missing = TASKS.filter((id) => !listed.includes(id));
    for (const planIds of [TASKS, listed]) {
      const { by, verifiers, result } = await run({ build: short, planIds, missing });
      assert.equal(result.stoppedReason, 'unstamped');
      assert.equal(result.verdict.passed, false);
      for (const id of missing) assert.match(result.verdict.summary, new RegExp(id));
      assert.deepEqual(result.committed, listed);
      assert.equal(verifiers.length, 0);
      assert.match(by('stamp-audit')[0].prompt, /show HEAD:\.\/\.astrocode\/phases\/61-lean\/PLAN\.md/);
    }
  }
});

test('an unreadable plan proves nothing, and a resumed run whose discovery missed a task is still caught', async () => {
  const unread = await run({ planIds: [] });
  assert.equal(unread.result.stoppedReason, 'unstamped');
  assert.equal(unread.verifiers.length, 0);
  const discover = { criteriaCommitted: true, planned: true, tasks: ['t1', 't2', 't3'].map((id) => ({ id, title: id, done: true })) };
  const resumed = await run({ discover, missing: ['t4'] });
  assert.equal(resumed.by('lean:build').length, 0);
  assert.equal(resumed.result.stoppedReason, 'unstamped');
  assert.equal(resumed.verifiers.length, 0);
});

test('no prompt directs a run of the full suite; builder and verifier name the targeted tests', async () => {
  const { calls, by, verifiers } = await run({ records: [{ recorded: true, passed: false, lean: { state: 'failed' } }] });
  for (const c of calls) {
    assert.doesNotMatch(c.prompt, /ac suite run/);
    for (const m of c.prompt.matchAll(/full suite/g)) assert.match(c.prompt.slice(Math.max(0, m.index - 20), m.index), /never run the\s*$/);
  }
  assert.match(by('lean:build')[0].prompt, /ac suite targeted 61-lean/);
  assert.match(verifiers[0].prompt, /targeted set/);
});

// Comparison run b4 (2026-12-29): the helper dropped the long test list and lean blocked a phase whose tests were green.
test('a lost test list sends the verifier to `ac suite targeted`; only ac\'s own reason means no tests', async () => {
  for (const fast of [undefined, { mode: 'milestone', passed: true, reason: null }, { mode: 'milestone', passed: true, tests: [] }, { mode: 'milestone', passed: true, tests: ['tests/a.test.mjs'] }]) {
    const { verifiers } = await run({ cheap: { clean: true, unmet: [], fast } });
    assert.match(verifiers[0].prompt, /ac suite targeted 61-lean --json/, JSON.stringify(fast));
    assert.doesNotMatch(verifiers[0].prompt, /ac found no linked tests|`undefined`/, JSON.stringify(fast));
  }
  const { verifiers } = await run({ cheap: { clean: true, unmet: [], fast: { mode: 'milestone', tests: [], reason: 'no linked tests' } } });
  assert.match(verifiers[0].prompt, /ac found no linked tests, so run no tests/);
});
