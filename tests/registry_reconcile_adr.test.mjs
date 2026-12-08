// End to end: duplicate ADR numbers. The plan lists them and moves nothing; `--renumber-adr` moves
// exactly the named decision through the same engine as `ac decision renumber` (C8, C9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../lib/git.mjs';
import { buildScenario, ac } from './fixtures/reconcilescenario.mjs';

const reconcile = (s, ...args) => ac(['registry', 'reconcile', ...args], s.P);
const porcelain = (s) => git(['status', '--porcelain', '-uall'], { cwd: s.P }).stdout;
// null for a file that is not there yet (the in-force view only exists once a decision was written)
const read = (s, rel) => { try { return readFileSync(join(s.P, rel), 'utf8'); } catch { return null; } };
// what C9 compares between the two worlds: the ADR folder, the decisions log and every citing file
const world = (s) => ({
  adr: Object.fromEntries(readdirSync(join(s.P, 'docs/adr')).sort().map((n) => [n, read(s, `docs/adr/${n}`)])),
  log: read(s, s.adr.log),
  inForce: read(s, '.astrocode/DECISIONS.in-force.md'),
  citing: Object.fromEntries(s.adr.citing.map((rel) => [rel, read(s, rel)])),
});

test('C8: the plan lists 0264 with both decisions, file, title and origin, in text and in --json', () => {
  const s = buildScenario({ adr: true });
  const doc = JSON.parse(reconcile(s, '--json').stdout);
  assert.deepEqual(doc.adr.duplicates.map((d) => d.number), [264]);
  const decisions = doc.adr.duplicates[0].decisions;
  assert.deepEqual(decisions.map((d) => d.file), s.adr.files);
  assert.deepEqual(decisions.map((d) => d.title), ['alice thing', 'bob thing']);
  for (const d of decisions) {
    assert.match(d.origin.commit, /^[0-9a-f]{7,}$/);
    assert.match(d.origin.subject, /adds 0264$/);
    assert.equal(d.target, d.file);
  }
  assert.notEqual(decisions[0].origin.commit, decisions[1].origin.commit);
  const text = reconcile(s).stdout;
  assert.match(text, /duplicate ADR numbers \(nothing moves unless named\):\n  ADR-0264/);
  for (const d of decisions) {
    assert.ok(text.includes(d.file) && text.includes(`"${d.title}"`) && text.includes(d.origin.commit), d.file);
    assert.ok(text.includes(`--renumber-adr ${d.file}`));
  }
});

test('C8: --apply with no --renumber-adr moves no decision and leaves adr-claims.json alone; a dry run WITH a target moves nothing', () => {
  const s = buildScenario({ adr: true });
  const [status, claims, files] = [porcelain(s), s.sibling('adr-claims.json'), world(s)];
  const dry = reconcile(s, '--renumber-adr', s.adr.files[1]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would move \(--renumber-adr, only with --apply\):/);
  assert.deepEqual([porcelain(s), world(s)], [status, files]);
  assert.equal(s.sibling('adr-claims.json'), claims);
  const apply = reconcile(s, '--apply');
  assert.equal(apply.status, 0, apply.stderr);
  assert.deepEqual([porcelain(s), world(s)], [status, files]);
  assert.equal(s.sibling('adr-claims.json'), claims);
});

test('C9: --renumber-adr gives the same working tree as `ac decision renumber`, claims the number once, and says to commit', () => {
  const s1 = buildScenario({ adr: true });
  const s2 = buildScenario({ adr: true });
  const [moving, staying] = [s1.adr.files[1], s1.adr.files[0]];
  const stayingBefore = read(s1, staying);
  const earlier = JSON.parse(s1.sibling('adr-claims.json')).claims;

  const one = reconcile(s1, '--apply', '--renumber-adr', moving);
  assert.equal(one.status, 0, one.stderr);
  const two = ac(['decision', 'renumber', moving, 'next'], s2.P);
  assert.equal(two.status, 0, two.stderr);
  assert.deepEqual(world(s1), world(s2));

  const claims = JSON.parse(s1.sibling('adr-claims.json')).claims;
  assert.equal(claims.filter((c) => c.number === 265).length, 1);
  assert.equal(new Set(claims.map((c) => c.number)).size, claims.length, 'no duplicate number');
  for (const c of earlier) assert.deepEqual(claims.find((x) => x.number === c.number), c);
  assert.equal(read(s1, staying), stayingBefore);

  assert.match(one.stdout, /✓ ADR-0264 → ADR-0265/);
  assert.match(one.stdout, /changed docs\/adr\/0264-bob-thing\.md → docs\/adr\/0265-bob-thing\.md/);
  assert.match(one.stdout, /changed docs\/bob\.md/);
  assert.match(one.stdout, /left for a human: docs\/later\.md:1/);
  assert.match(one.stdout, /these working-tree changes need a normal commit — nothing was committed or pushed for them/);
  // the working tree carries the change; nothing was committed for it
  assert.match(porcelain(s1), /0265-bob-thing\.md/);

  const after = JSON.parse(reconcile(s1, '--json').stdout);
  assert.deepEqual(after.adr.duplicates, []);
  assert.doesNotMatch(reconcile(s1).stdout, /duplicate ADR numbers/);
});

test('--renumber-adr naming something the engine refuses stops the apply before the registry moves', () => {
  const s = buildScenario({ adr: true });
  const tip = s.tip();
  const r = reconcile(s, '--apply', '--renumber-adr', 'docs/adr/0999-nothing.md');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /--renumber-adr docs\/adr\/0999-nothing\.md/);
  assert.equal(s.tip(), tip);
});
