// Phase 61 t23 (C18): the scenario builder the lean end-to-end tests and the UAT share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildLeanScenario } from './fixtures/leanscenario.mjs';

for (const plain of [false, true]) {
  test(`the ${plain ? 'plain' : 'lean'} scenario: opt-in as asked, criteria committed before the plan, all under tmpdir`, async () => {
    const s = await buildLeanScenario({ plain });
    assert.ok(s.root.startsWith(realpathSync(tmpdir()) + sep));
    const cfg = JSON.parse(readFileSync(join(s.root, '.astrocode', 'config.json'), 'utf8'));
    assert.equal(cfg.workflow?.mode, plain ? undefined : 'lean');
    const added = (name) => spawnSync('git', ['log', '--diff-filter=A', '--format=%s', '--', `.astrocode/phases/${s.slug}/${name}`], { cwd: s.root, encoding: 'utf8' }).stdout.trim();
    assert.equal(added('CRITERIA.md'), 'criteria');
    assert.equal(added('PLAN.md'), 'plan');
    assert.equal(s.ac('phase', 'show', '1').status, 0);
  });
}
