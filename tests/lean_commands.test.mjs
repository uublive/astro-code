// Phase 61 t12 (C2, C6, C10): the one lean block in each loop command, and nothing else changed.
//
// The constants are the SHA-256 of each command file as it is at `git merge-base HEAD main`; the test runs
// no git. To regenerate one after a DELIBERATE change to a plain step:
//   git show $(git merge-base HEAD main):commands/astro-<name>.md | shasum -a 256
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'commands');
const BASE = {
  'astro-discuss.md': '3da2b5acba93899d84aeb5b5a88afcf827345c8982a0a6263a25989e209c00f3',
  'astro-plan.md': 'e43ab43a48257828ec015d422f94b0022f7d21f84b7a98cb2a0b317f36c392f2',
  'astro-execute.md': 'cf661c9017bc9523f48263f67a414b4aad2ffcff12f8776c8fe8ad71775e7559',
  'astro-verify.md': '7dbd8f84bc65f0dcdee2460074effbbe5907831fcc41dab32337dbbed55909d3',
  'astro-accept.md': '750d7ab416543b1bc9464a79528e71706530864e4c8f2dce9c78bafce8eb7320',
  'astro-status.md': 'c24e53d2440447fc1ef0eef538fd922f11a6fb44fbc6b827928959a50d43cefa',
};
const BLOCK = /<!-- lean:start -->[\s\S]*?<!-- lean:end -->\n/g;
const read = (name) => readFileSync(join(DIR, name), 'utf8');

for (const [name, sha] of Object.entries(BASE)) {
  test(`${name}: one lean block, conditioned on the opt-in, and the rest byte-identical`, () => {
    const src = read(name);
    const blocks = src.match(BLOCK) ?? [];
    assert.equal(blocks.length, 1);
    const flat = blocks[0].replace(/\s+/g, ' ');
    assert.ok(flat.startsWith('<!-- lean:start --> **Lean project only** (`ac config get workflow.mode` prints `"lean"`; a plain project skips this block).'));
    assert.match(flat, /\$\(ac path templates\)\/lean\.md/);
    for (const sentence of flat.split('. ')) {
      if (/\b[Rr]eport|\b[Rr]elay|\brepeat\b|\bsay (so|in|they)|\blist each\b/.test(sentence)) {
        assert.match(sentence, /one line|three lines|say they block/i, sentence);
      }
    }
    assert.equal(createHash('sha256').update(src.replace(BLOCK, '')).digest('hex'), sha);
  });
}

test('a lean execute never plans the next phase ahead', () => {
  const block = read('astro-execute.md').match(BLOCK)[0].replace(/\s+/g, ' ');
  assert.match(block, /step 4b never runs/);
  assert.match(block, /replaces [^;]*step 5's PASS\/FAIL rules/);
  const spec = readFileSync(join(DIR, '..', 'templates', 'lean.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(spec, /Never run `plan-phase\.mjs`, `execute-phase\.mjs`, a researcher or a separate planner, for this phase or the next/);
  assert.match(spec, /`open-points` is verifiable: it is a verified phase, not a FAIL/);
});

test('no other command carries a lean marker', () => {
  for (const name of readdirSync(DIR)) {
    if (!(name in BASE)) assert.doesNotMatch(read(name), /lean:(start|end)/, name);
  }
});
