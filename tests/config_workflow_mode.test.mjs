// Phase 61 t2 (C3, C14): the per-project opt-in `workflow.mode` and what it forces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const AC = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ac.mjs');
const load = () => import('../lib/config.mjs');
const project = (cfg = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-wfmode-'));
  mkdirSync(join(dir, '.astrocode'));
  writeFileSync(join(dir, '.astrocode', 'config.json'), JSON.stringify(cfg));
  return dir;
};
const mode = async (cfg) => {
  const { workflowMode } = await load();
  const warnings = [];
  return { mode: workflowMode(project(cfg), warnings), warnings };
};

test('an absent or default key is the default workflow, silently', async () => {
  assert.deepEqual(await mode({}), { mode: 'default', warnings: [] });
  assert.deepEqual(await mode({ workflow: { mode: 'default' } }), { mode: 'default', warnings: [] });
});

test('lean is lean, and any other value is the default workflow with a warning', async () => {
  const { leanMode } = await load();
  assert.equal(leanMode(project({ workflow: { mode: 'lean' } })), true);
  for (const bad of ['Lean', true, 1]) {
    const r = await mode({ workflow: { mode: bad } });
    assert.equal(r.mode, 'default');
    assert.match(r.warnings[0], /is not lean or default/);
  }
});

test('the key in the per-user config alone leaves the project plain', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ac-home-'));
  mkdirSync(join(home, '.astro'));
  writeFileSync(join(home, '.astro', 'config.json'), JSON.stringify({ workflow: { mode: 'lean' } }));
  const dir = project({});
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {leanMode} from ${JSON.stringify(new URL('../lib/config.mjs', import.meta.url).href)}; console.log(leanMode(${JSON.stringify(dir)}))`,
  ], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.equal(r.stdout.trim(), 'false');
});

test('lean_execution and workflow.mode never read each other', async () => {
  const { leanMode, leanExecutionEnabled } = await load();
  for (const v of [true, false]) {
    assert.equal(leanMode(project({ lean_execution: v })), false);
    assert.equal(leanMode(project({ lean_execution: v, workflow: { mode: 'lean' } })), true);
  }
  assert.equal(leanExecutionEnabled(project({ workflow: { mode: 'lean' } })), true);
});

test('ac config set and unset turn the mode on and off', async () => {
  const { leanMode } = await load();
  const dir = project({});
  const ac = (...a) => spawnSync(process.execPath, [AC, ...a], { cwd: dir, encoding: 'utf8' });
  assert.equal(ac('config', 'set', 'workflow.mode', 'lean').status, 0);
  assert.equal(leanMode(dir), true);
  assert.equal(ac('config', 'get', 'workflow.mode').stdout.trim(), '"lean"');
  assert.equal(ac('config', 'unset', 'workflow.mode').status, 0);
  assert.equal(leanMode(dir), false);
});

test('in lean the full suite is always a milestone check, and a configured "phase" is named as ignored', async () => {
  const { verifyFullSuite } = await load();
  const warnings = [];
  assert.equal(verifyFullSuite(project({ workflow: { mode: 'lean' }, verify: { full_suite: 'phase' } }), warnings), 'milestone');
  assert.match(warnings[0], /ignored in lean mode/);
  const quiet = [];
  assert.equal(verifyFullSuite(project({ workflow: { mode: 'lean' } }), quiet), 'milestone');
  assert.deepEqual(quiet, []);
  assert.equal(verifyFullSuite(project({ verify: { full_suite: 'phase' } })), 'phase');
  assert.equal(verifyFullSuite(project({})), 'milestone');
});
