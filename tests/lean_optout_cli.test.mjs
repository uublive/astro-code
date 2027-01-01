// Phase 61 t21 (C1, C3, C18): a plain project sees no change, end to end. Test-after by choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildLeanScenario, fullResult, DEFAULT_CRITERIA } from './fixtures/leanscenario.mjs';

const AC = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ac.mjs');
const CRITERIA = DEFAULT_CRITERIA
  .replace('### C3 —', '### C3 [edge] —')
  .replace('### C4 —', '### C4 [suite] —')
  .replace('`c4.txt`', '`node suite.mjs`');
const PASSING = { passed: true, command: 'x', output: 'y' };
const result = (unmet) => ({
  mode: 'full',
  criteria: fullResult(unmet).criteria.map((c) => (c.id === 'C4' ? { id: 'C4', suite: true, ...PASSING, passed: !unmet.includes('C4') } : c)),
});

const read = (s, ...p) => JSON.parse(readFileSync(join(s.root, '.astrocode', ...p), 'utf8'));
const seen = [];
const run = (r) => { seen.push(r.stdout + r.stderr); return r; };
const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
const no = (r) => { assert.notEqual(r.status, 0, r.stdout); return r.stderr; };
const keys = (v, out = []) => {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (!Array.isArray(v)) out.push(k); keys(x, out); }
  return out;
};

test('the whole loop on a plain project: today\'s behaviour, and not one lean word or key', async () => {
  const s = await buildLeanScenario({ plain: true, criteria: CRITERIA });
  const ac = (...a) => run(s.ac(...a));
  const record = (unmet) => ac('verdict', 'record', '1', '--result', JSON.stringify(result(unmet)));
  assert.equal('workflow' in read(s, 'config.json'), false);
  const json = [];
  ok(ac('status'));
  json.push(ok(ac('status', '--json')), ok(ac('phase', 'show', '1')));
  for (let i = 0; i < 4; i++) json.push(ok(record(['C1', 'C3', 'C4'])));
  json.push(ok(ac('verdict', 'plan', '1', '--json')));
  no(ac('verdict', 'defer', '1', 'C3', '--agent', 'bot'));
  no(ac('verdict', 'defer', '1', 'C1'));
  no(ac('verdict', 'defer', '1', 'C4'));
  ok(ac('verdict', 'defer', '1', 'C3', '--by', 'me'));
  no(ac('phase', 'verify', '1'));
  ok(ac('verdict', 'show', '1'));
  json.push(ok(record(['C3'])), ok(ac('status', '--json')), ok(ac('phase', 'show', '1')), ok(ac('fix', 'list', '--json')));
  ac('phase', 'verify', '1');
  ac('phase', 'accept', '1', '--by', 'me', '--force');
  ac('milestone', 'complete');
  ok(ac('status'));
  // The scenario's own folder and project name say "lean"; nothing else may.
  for (const text of seen) assert.doesNotMatch(text.replaceAll(s.root, '').replaceAll('leanproj', ''), /\blean\b|open point|\brisk\b|Waiting:/i);
  for (const text of json) {
    for (const k of keys(JSON.parse(text))) assert.ok(!['lean', 'risk', 'open_points', 'lean_blocked'].includes(k), k);
  }
  const fixes = read(s, 'fixes.json').fixes;
  assert.equal(fixes.length, 1);
  assert.ok(fixes[0].deferred_from);
});

test('a plain FAIL with only the [edge] criterion unmet stays unverified and opens no fix', async () => {
  const s = await buildLeanScenario({ plain: true, criteria: CRITERIA });
  for (let i = 0; i < 2; i++) ok(s.ac('verdict', 'record', '1', '--result', JSON.stringify(result(['C3']))));
  no(s.ac('phase', 'verify', '1'));
  assert.deepEqual(JSON.parse(ok(s.ac('fix', 'list', '--json'))), []);
});

test('only workflow.mode in the project config makes a project lean', async () => {
  const fail = JSON.stringify(fullResult(['C1']));
  const lean = await buildLeanScenario();
  const plain = await buildLeanScenario({ plain: true });
  const home = mkdtempSync(join(tmpdir(), 'ac-optout-home-'));
  process.on('exit', () => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.astro'), { recursive: true });
  writeFileSync(join(home, '.astro', 'config.json'), JSON.stringify({ workflow: { mode: 'lean' } }));
  const inHome = (...a) => spawnSync(process.execPath, [AC, ...a], { cwd: plain.root, encoding: 'utf8', env: { ...process.env, HOME: home } });
  for (const value of ['true', 'false']) {
    ok(plain.ac('config', 'set', 'lean_execution', value));
    ok(inHome('verdict', 'record', '1', '--result', fail));
  }
  assert.equal('lean' in JSON.parse(ok(inHome('verdict', 'record', '1', '--result', fail))), false);

  for (let i = 0; i < 2; i++) ok(lean.ac('verdict', 'record', '1', '--result', fail));
  assert.match(no(lean.ac('verdict', 'record', '1', '--result', fail)), /limit reached/);
  ok(plain.ac('verdict', 'record', '1', '--result', fail));

  ok(lean.ac('config', 'unset', 'workflow.mode'));
  const { addPhase } = await import('../lib/roadmap.mjs'); // `ac phase add` needs a remote
  await addPhase(lean.root, { number: 2, name: 'second', milestone: 1 });
  const slug = read(lean, 'roadmap.json').phases[1].slug;
  lean.commitFile(`.astrocode/phases/${slug}/CRITERIA.md`, DEFAULT_CRITERIA);
  for (let i = 0; i < 3; i++) ok(lean.ac('verdict', 'record', '2', '--result', fail));
});
