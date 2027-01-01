// Phase 61 t20 (C15, C16, C17): `ac stats` end to end, for a lean and a plain project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLeanScenario } from './fixtures/leanscenario.mjs';
import { statsFixture } from './fixtures/statsfixture.mjs';

const AC = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ac.mjs');

async function project(plain) {
  const s = await buildLeanScenario({ plain });
  const f = statsFixture({ root: realpathSync(s.root), unpriced: true });
  const ac = (...args) => spawnSync(process.execPath, [AC, 'stats', ...args], { cwd: f.root, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: f.cfg } });
  return { ...f, ac };
}
const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };

for (const plain of [false, true]) {
  test(`every form prints all dimensions (${plain ? 'plain' : 'lean'} project)`, async () => {
    const p = await project(plain);
    for (const extra of [[], ['--by', 'role'], ['--by', 'phase']]) {
      const lines = ok(p.ac(...extra)).split('\n');
      for (const head of ['phase 01-alpha —', 'phase 02-beta —', 'wf_a  ', 'wf_b  ', 'wf_c  ']) {
        const i = lines.findIndex((l) => l.trim().startsWith(head));
        assert.ok(i >= 0, `${extra.join(' ')} ${head}`);
        assert.match(lines[i], /wall \S+ · agent \S+ · cost /);
        assert.match(lines[i + 1], /model claude-.*input [\d,]+.*output [\d,]+ · cost /);
        const rest = lines.slice(i + 1, i + 8).join('\n');
        assert.match(rest, /role \w+: [\d,]+ tokens/);
      }
      const text = lines.join('\n');
      assert.match(text, /Prices \(.*source https:\S+, read \d{4}-\d{2}-\d{2}/);
      assert.match(text, /incomplete — no known price for claude-nova-9/);
      assert.match(lines.find((l) => l.trim().startsWith('phase 01-alpha')), /verify runs 2 · failed quick checks 3 · first verify FAIL/);
      assert.match(lines.find((l) => l.trim().startsWith('wf_c')), /verify runs 1 · failed quick checks 0 · first verify PASS/);

      const j = JSON.parse(ok(p.ac(...extra, '--json')));
      for (const t of [...j.runs, ...j.phases]) {
        for (const k of ['wallMs', 'agentMs', 'byModel', 'byRole', 'cost', 'verify']) assert.ok(k in t, k);
      }
      assert.deepEqual([j.complete, j.unpriced], [false, ['claude-nova-9']]);
      assert.deepEqual(j.phases.map((x) => [x.verify.runs, x.verify.quick_check_fails, x.verify.first]), [[2, 3, 'FAIL'], [1, 0, 'PASS']]);
    }
  });
}

test('--config-dir names every dir and an unknown --by is refused', async () => {
  const p = await project(false);
  assert.match(ok(p.ac('--config-dir', `${p.cfg},/does/not/exist`)).split('\n')[0], /\(does not exist\)/);
  const r = p.ac('--by', 'model');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--by takes role \| phase/);
});
