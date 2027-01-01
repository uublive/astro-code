// Phase 61 t6 (C10, C6, C14, C1): templates/lean.md states each lean rule once, and init seeds nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC = readFileSync(join(HERE, '..', 'templates', 'lean.md'), 'utf8');
const flat = SPEC.replace(/\s+/g, ' ');
const section = (name) => SPEC.split(`\n## ${name}\n`)[1]?.split('\n## ')[0].replace(/\s+/g, ' ') ?? '';

test('it says when it applies and that it is not lean_execution', () => {
  const s = section('When this applies');
  for (const w of ['ac config get workflow.mode', '"lean"', 'ac config set workflow.mode lean', 'ac config unset workflow.mode', 'not `lean_execution`']) assert.ok(s.includes(w), w);
});

test('risk is proposed, confirmed by the human, and the named areas are always risky', () => {
  const s = section('Risk level');
  for (const w of ['Propose', 'human confirm', 'ac phase risk <n> <level>', '--agent <name>', 'Login or security', 'money', 'personal data', 'deletion', 'unclear', 'ALWAYS `risky`']) assert.ok(s.includes(w), w);
});

test('it states the label line, the five serious kinds and that unlabelled is serious', () => {
  const s = section('Criteria');
  for (const w of ['- **Serious:** no', '- **Serious:** yes —', 'privacy', 'money', 'data loss', 'security', 'main feature', 'unlabelled criterion is serious', 'after the plan is ignored']) assert.ok(s.includes(w), w);
});

test('it states the limit, the exits, the milestone block and that no lean step runs the full suite', () => {
  assert.match(flat, /2 verifier runs: one verification and one re-check, with at most one remediation/);
  for (const w of ['ac verdict reopen', 'ac verdict defer', 'ac fix accept', 'ac fix drop', 'block `ac milestone complete`']) assert.ok(section('After the limit').includes(w), w);
  assert.ok(section('Suite').includes('No lean step runs the full suite'));
});

test('every reporting slot states a bound', () => {
  for (const line of flat.split('. ')) {
    if (/\b[Rr]eport|\b[Rr]elay|\bsay so\b/.test(line)) assert.match(line, /one line|three lines|per unmet|\*\*/i, line);
  }
});

test('ac init copies nothing named lean and writes no workflow key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-leaninit-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const r = spawnSync(process.execPath, [join(HERE, '..', 'bin', 'ac.mjs'), 'init'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(join(dir, '.astrocode'), { recursive: true }).filter((f) => /lean/i.test(f)), []);
  assert.equal(JSON.parse(readFileSync(join(dir, '.astrocode', 'config.json'), 'utf8')).workflow, undefined);
});
