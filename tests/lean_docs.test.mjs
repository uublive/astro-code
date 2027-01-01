// Phase 61 t22 (C3, C18): the manual names the key, the limit and every new verb, and `ac help` lists them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const section = readFileSync(join(ROOT, 'MANUAL.md'), 'utf8').split('\n## Lean workflow mode\n')[1]?.split('\n## ')[0] ?? '';

test('the manual section names the key, the limit, the verbs and the price date', () => {
  for (const word of ['workflow.mode', 'limit of 2 verifier runs', 'ac phase risk', 'ac verdict reopen', 'ac verdict remediate',
    'ac fix drop', 'ac stats --by role|phase', '--config-dir', 'ac verdict defer', 'Serious', '2026-12-28']) {
    assert.ok(section.includes(word), word);
  }
});

test('ac help lists each new verb', () => {
  const help = spawnSync(process.execPath, [join(ROOT, 'bin', 'ac.mjs'), 'help'], { encoding: 'utf8' }).stdout;
  for (const verb of ['ac phase risk', 'ac verdict reopen', 'ac verdict remediate', 'ac fix drop', 'ac stats [--by role|phase] [--config-dir']) {
    assert.ok(help.includes(verb), verb);
  }
});
