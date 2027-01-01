// #131 — `npm test` (scripts/test.mjs) leaves nothing in TMPDIR, whatever the tests leak.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('scripts/test.mjs runs node --test in a fresh TMPDIR and removes it, passing the exit code through', (t) => {
  const outer = mkdtempSync(join(tmpdir(), 'ac-runner-'));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const env = { ...process.env, TMPDIR: outer };
  delete env.NODE_TEST_CONTEXT; // let the child run its own tests, not report into ours
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'test.mjs'), join(ROOT, 'tests', 'fixtures', 'leaky-tmp.mjs')], { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /pass 1/);
  assert.deepEqual(readdirSync(outer), [], 'nothing is left in TMPDIR');
  const bad = spawnSync(process.execPath, [join(ROOT, 'scripts', 'test.mjs'), join(ROOT, 'tests', 'fixtures', 'no-such-file.mjs')], { cwd: ROOT, env, encoding: 'utf8' });
  assert.notEqual(bad.status, 0, 'a failing run fails');
  assert.deepEqual(readdirSync(outer), [], 'and still leaves nothing');
});

test('scripts/test.mjs sends a plugin .tsx test to `claude plugin test`, never to node, and passes its failure through', (t) => {
  const outer = mkdtempSync(join(tmpdir(), 'ac-runner-'));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const bin = join(outer, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "fake claude $*"\nexit "$FAKE_STATUS"\n', { mode: 0o755 });
  const run = (status, ...files) => {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STATUS: status };
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, [join(ROOT, 'scripts', 'test.mjs'), ...files], { cwd: ROOT, env, encoding: 'utf8' });
  };
  const tsx = 'mods/astro-mods/hooks/register.test.tsx';
  const alone = run('0', tsx);
  assert.equal(alone.status, 0, alone.stdout + alone.stderr);
  assert.equal(alone.stdout.trim(), 'fake claude plugin test mods/astro-mods', 'the plugin only, no node run');
  const mixed = run('3', tsx, 'tests/fixtures/leaky-tmp.mjs');
  assert.match(mixed.stdout, /pass 1/);
  assert.equal(mixed.status, 3, 'a red plugin fails a run whose node files pass');
});
