// Phase 61 t1 (C2, C18): the golden recording of the two PLAIN workflows. A project that did not opt into
// lean mode must get the same agents, prompts, order and log lines as before the phase, so each scenario's
// whole recording is pinned by its SHA-256. No git, no real agent: the script body runs in an AsyncFunction
// with recording stand-ins (the harness of tests/verify_fast_workflow.test.mjs).
//
// Regenerating a constant: the constants were generated from the scripts as they are at
// `git merge-base HEAD main` (extracted with `git archive <sha> | tar -x -C <tmpdir>`, never a checkout):
//   GOLDEN_WORKFLOWS_DIR=<tmpdir>/workflows GOLDEN_PRINT=1 node --test tests/plain_workflows_golden.test.mjs
// A change to a constant means the plain workflow changed: it must be deliberate, never a way to get green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.GOLDEN_WORKFLOWS_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// What `ac config get models` / `reasoning` hand a plain project on the balanced profile.
const MODELS = { planner: 'opus', researcher: 'sonnet', executor: 'sonnet', verifier: 'opus', discover: 'haiku', integrator: 'haiku' };
const REASONING = { planner: 'high', executor: 'medium', verifier: 'high' };
const TASKS = [
  { id: 't1', title: 'First', file: 'a.mjs', depends_on: [], done: false },
  { id: 't2', title: 'Second', file: 'b.mjs', depends_on: ['t1'], done: false },
];

async function record(script, { args, passing }) {
  const calls = [];
  const logs = [];
  const agent = async (prompt, opts = {}) => {
    calls.push({ agentType: opts.agentType ?? null, model: opts.model ?? null, label: opts.label ?? null, prompt });
    const props = opts.schema?.properties ?? {};
    if (opts.label === 'verify:cheap') return { clean: true, unmet: [], unchecked: [] };
    if (opts.label === 'verdict:plan') return { mode: 'full', first: [], reason: 'stub', ids: ['C1'] };
    if (opts.label === 'verdict:record') return { recorded: true, run: 1, passed: passing, failing: passing ? [] : ['C1'] };
    if (opts.agentType === 'astro-verifier') {
      return { passed: passing, criteriaFound: true, summary: passing ? 'ok' : 'C1 unmet', criteria: [{ id: 'C1', passed: passing }] };
    }
    if (opts.agentType === 'astro-criteria-author') return { count: 1, previousCount: 0, added: ['C1'], removed: [] };
    if ('tasks' in props) return { tasks: TASKS };
    if ('missing' in props) return { missing: [] };
    if ('integrated' in props) return { integrated: true, branches: [] };
    if ('headBefore' in props) return { headBefore: 'a', headAfter: 'b', summary: 'fixed' };
    if ('ranSuite' in props) return { ranSuite: true, passed: true, testsRun: 3 };
    if ('committed' in props) return { committed: ['t1', 't2'], summary: 'done' };
    return { summary: 'done', branch: 'main', commit: 'sha' };
  };
  const parallel = async (thunks) => Promise.all(thunks.map((f) => f()));
  const src = readFileSync(join(DIR, script), 'utf8').replace(/^export const meta/m, 'const meta');
  await new AsyncFunction('phase', 'agent', 'parallel', 'log', 'args', src)(
    () => {}, agent, parallel, (l) => logs.push(l), args,
  );
  return { calls, logs };
}

const base = { root: '/tmp/proj', phase: '01-chain', models: MODELS, reasoning: REASONING };
const SCENARIOS = [
  ['plan-phase.mjs', 'plan', { args: { ...base, goal: 'a goal' }, passing: true }],
  ...['light', 'standard', 'deep'].flatMap((effort) => [true, false].map((passing) => [
    'execute-phase.mjs', `execute ${effort} ${passing ? 'passing' : 'failing'}`, { args: { ...base, effort }, passing },
  ])),
];

const GOLDEN = {
  'plan': '10485125a9b6c80014b2c4777738dce8a828d2cee4bbf4b5d19bf0e2ca7ac66a',
  'execute light passing': '880a1c6b863ca99a552f86a692e8a1bd5549847bedc6ef47168f20f3d4bf3b09',
  'execute light failing': '49056f6d41d0053f88da249c4d1721dbee0c520e272fbd41c065cc741b689bab',
  'execute standard passing': '880a1c6b863ca99a552f86a692e8a1bd5549847bedc6ef47168f20f3d4bf3b09',
  'execute standard failing': 'a6a9d1ce5c259774ecaf0be854788da8811aa34041f5dfe051b559486a8ba214',
  'execute deep passing': 'c1312bab137eb7bf5e39bd2926233b90536e6deb4ef5b80bcc7b00a9a423a872',
  'execute deep failing': 'b8f4771338bb9de228403a460c4b58ea0e804093c4aea739bd6f600f3175b03e',
};

for (const [script, name, opts] of SCENARIOS) {
  test(`the plain ${name} run records exactly what it did before lean mode`, async () => {
    const rec = await record(script, opts);
    assert.ok(rec.calls.length > 1, 'the scenario must reach the agents');
    const sha = createHash('sha256').update(JSON.stringify(rec)).digest('hex');
    if (process.env.GOLDEN_PRINT) console.log(`GOLDEN '${name}': '${sha}',`);
    else assert.equal(sha, GOLDEN[name]);
  });
}
