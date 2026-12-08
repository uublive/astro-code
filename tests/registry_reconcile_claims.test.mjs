// End to end through the CLI on a fresh scenario S per test, asserting on R's registry claim by claim:
// phases, milestones, fixes, drift and idempotence (CRITERIA C3-C7, C10, C15, C16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildScenario, ac } from './fixtures/reconcilescenario.mjs';

const reconcile = (s, ...args) => ac(['registry', 'reconcile', ...args], s.P);
const planOf = (s, ...args) => JSON.parse(reconcile(s, '--json', ...args).stdout);
// every file under a folder with its content, so "byte-identical" is one deepEqual
function tree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d).sort()) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p); else out[p.slice(dir.length)] = readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}
const repoFiles = (s) => ({
  roadmap: readFileSync(join(s.P, '.astrocode/roadmap.json'), 'utf8'),
  phases: tree(join(s.P, '.astrocode/phases')),
  milestones: tree(join(s.P, '.astrocode/milestones')),
});
// the claims the plan did not name are deep-equal to before
const same = (s, before, nums) => { for (const n of nums) assert.deepEqual(s.phase(n), before.find((c) => c.type === 'phase' && c.number === n), `phase ${n}`); };
const claimsBefore = (s) => s.registry().claims;

test('C3: a roadmap-complete phase is retired with the roadmap as proof; a live one is never touched, even when named', () => {
  const s = buildScenario();
  const before = claimsBefore(s);
  const file = join(s.P, '.astrocode/roadmap.json');
  const roadmap = JSON.parse(readFileSync(file, 'utf8'));
  roadmap.phases.find((p) => p.number === 225).status = 'complete';
  writeFileSync(file, JSON.stringify(roadmap, null, 2) + '\n');
  const plan = planOf(s);
  assert.match(plan.changes.find((c) => c.number === 225).proof, /roadmap\.json marks phase 225 complete/);
  const r = reconcile(s, '--apply');
  assert.equal(r.status, 0, r.stderr);
  const c225 = s.phase(225);
  assert.deepEqual([c225.status, !!c225.reconciled_at, !!c225.reconciled_by], ['complete', true, true]);
  same(s, before, [...Array(10)].map((_, i) => 213 + i).concat(230));

  const fresh = buildScenario();
  const tip = fresh.tip();
  const refused = reconcile(fresh, '--apply', '--abandon', '213', '--retire', '214');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stdout + refused.stderr, /--abandon 213/);
  assert.match(refused.stdout + refused.stderr, /--retire 214/);
  assert.equal(fresh.tip(), tip);
  assert.deepEqual([fresh.phase(213).status, fresh.phase(214).status], ['active', 'active']);
});

test('C4: no-folder claims are listed, untouched by a plain apply, abandoned only when named, and their numbers are never reissued', () => {
  const s = buildScenario();
  const before = claimsBefore(s);
  const plan = planOf(s);
  for (const n of [121, 122, 139, 223]) {
    const h = plan.human.find((x) => x.number === n);
    assert.equal(h.kind, 'abandon', String(n));
    assert.match(h.found, /no folder anywhere, not in the roadmap/);
  }
  assert.equal(reconcile(s, '--apply').status, 0);
  same(s, before, [121, 122, 139, 223]);

  const named = buildScenario();
  const b2 = claimsBefore(named);
  const r = reconcile(named, '--apply', '--abandon', '121,139', '--reason', 'never started');
  assert.equal(r.status, 0, r.stderr);
  for (const n of [121, 139]) {
    const c = named.phase(n);
    assert.deepEqual([c.status, c.reason, c.number, c.type], ['abandoned', 'never started', n, 'phase']);
    assert.ok(c.reconciled_at && c.reconciled_by);
    assert.equal(c.milestone, 5);
  }
  same(named, b2, [122, 223]);
  assert.equal(named.registry().claims.length, 402);
  const add = ac(['phase', 'add', 'brand new work'], named.P);
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /phase 231 /);
  assert.ok(named.phase(231));
});

test('C5: live-folder claims are offered with folder and verdict, retired only when named, folders untouched', () => {
  const s = buildScenario();
  const before = claimsBefore(s);
  const plan = planOf(s);
  const text = reconcile(s).stdout;
  for (const n of [123, 124, 131]) {
    const h = plan.human.find((x) => x.number === n);
    assert.equal(h.kind, 'retire');
    assert.ok(h.folder.includes(`${n}-`));
    assert.equal(h.verdict.summary, s.verdictOf(n));
    assert.ok(text.includes(h.folder) && text.includes(s.verdictOf(n)));
  }
  assert.equal(reconcile(s, '--apply').status, 0);
  same(s, before, [123, 124, 131]);

  const named = buildScenario();
  const b2 = claimsBefore(named);
  const files = repoFiles(named);
  assert.equal(reconcile(named, '--apply', '--retire', '123,131').status, 0);
  for (const n of [123, 131]) {
    const c = named.phase(n);
    assert.equal(c.status, 'complete');
    assert.ok(c.reconciled_at && c.reconciled_by);
    assert.match(c.evidence, /^retired by a human decision \(--retire\)/);
    assert.ok(c.evidence.includes(named.verdictOf(n)), c.evidence);
    assert.ok(c.evidence.includes(`${n}-phase-${n}`));
  }
  same(named, b2, [124]);
  assert.deepEqual(repoFiles(named), files);
});

test('C6: milestone 5 stays open while its claims are active, closes when the same run decides them; milestone 15 never closes', () => {
  const a = buildScenario();
  const files = repoFiles(a);
  const plan = reconcile(a);
  assert.match(plan.stdout, /milestone 5 stays open: still held by phase claim\(s\) 121, 122, 123, 124, 131, 139/);
  assert.equal(reconcile(a, '--apply').status, 0);
  assert.equal(a.milestone(5).status, 'active');
  assert.equal(a.milestone(15).status, 'active');
  assert.deepEqual(repoFiles(a), files);

  const b = buildScenario();
  const filesB = repoFiles(b);
  const beforeMs = b.registry().claims.filter((c) => c.type === 'milestone' && c.status === 'active').map((c) => c.number);
  const r = reconcile(b, '--apply', '--abandon', '121,122,139', '--retire', '123,124,131');
  assert.equal(r.status, 0, r.stderr);
  const after = b.registry().claims;
  for (const n of beforeMs) {
    const m = b.milestone(n);
    const held = after.some((c) => c.type === 'phase' && c.milestone === n && c.status === 'active');
    const shouldClose = n !== 15 && !held;
    assert.equal(m.status === 'complete', shouldClose, `milestone ${n}`);
    if (shouldClose) assert.ok(m.reconciled_at && m.reconciled_by);
  }
  assert.equal(b.milestone(5).status, 'complete');
  assert.equal(b.milestone(15).status, 'active');
  assert.deepEqual(repoFiles(b), filesB);
});

test('C7: proven fix claims retire, an open one and every unrecorded one stay, and only a named one is abandoned', () => {
  const s = buildScenario();
  const before = s.registry().claims;
  const f = s.fixes;
  const plan = planOf(s);
  const text = reconcile(s).stdout;
  for (const id of f.unrecorded) {
    assert.equal(plan.human.find((h) => h.id === id).kind, 'abandon-fix', id);
    assert.ok(text.includes(`--abandon-fix ${id}`));
  }
  const fixFiles = { json: readFileSync(join(s.P, '.astrocode/fixes.json'), 'utf8'), dir: tree(join(s.P, '.astrocode/fixes')) };
  assert.equal(reconcile(s, '--apply').status, 0);
  for (const id of [f.accepted, f.rejected, f.archived]) {
    const c = s.fix(id);
    assert.equal(c.status, 'complete', id);
    assert.ok(c.reconciled_at && c.reconciled_by);
  }
  for (const id of [f.open, ...f.unrecorded]) assert.deepEqual(s.fix(id), before.find((c) => c.type === 'fix' && c.id === id), id);

  const named = buildScenario();
  const b2 = named.registry().claims;
  assert.equal(reconcile(named, '--apply', '--abandon-fix', f.unrecorded[0]).status, 0);
  const c = named.fix(f.unrecorded[0]);
  assert.deepEqual([c.status, !!c.reconciled_at, !!c.reconciled_by], ['abandoned', true, true]);
  for (const id of f.unrecorded.slice(1)) assert.deepEqual(named.fix(id), b2.find((x) => x.type === 'fix' && x.id === id));
  assert.equal(readFileSync(join(s.P, '.astrocode/fixes.json'), 'utf8'), fixFiles.json);
  assert.deepEqual(tree(join(s.P, '.astrocode/fixes')), fixFiles.dir);
  assert.equal(readFileSync(join(named.P, '.astrocode/fixes.json'), 'utf8'), fixFiles.json);
});

test('C10: drift and claims missing from the roadmap are reported and never fixed', () => {
  const s = buildScenario();
  const before = claimsBefore(s);
  const roadmap = readFileSync(join(s.P, '.astrocode/roadmap.json'), 'utf8');
  const plan = planOf(s);
  assert.deepEqual(plan.drift.find((d) => d.number === 222), { number: 222, name: 'phase 222', roadmap: 14, registry: 15 });
  assert.deepEqual(plan.missing.map((m) => m.number), [226, 227, 228, 229]);
  assert.equal(plan.changes.some((c) => [222, 226, 227, 228, 229].includes(c.number)), false);
  const text = reconcile(s).stdout;
  assert.match(text, /reported, never changed:\n  phase 222 .*milestone 14.*milestone 15/);
  assert.equal(reconcile(s, '--apply').status, 0);
  same(s, before, [222, 226, 227, 228, 229]);
  assert.equal(readFileSync(join(s.P, '.astrocode/roadmap.json'), 'utf8'), roadmap);
});

test('C15: naming something that is not an active claim creates and changes nothing, and names all three', () => {
  const s = buildScenario();
  const tip = s.tip();
  const r = reconcile(s, '--apply', '--abandon', '9999', '--retire', '1', '--abandon-fix', 'no-such-fix');
  assert.notEqual(r.status, 0);
  const said = r.stdout + r.stderr;
  assert.match(said, /--abandon 9999/);
  assert.match(said, /--retire 1 /);
  assert.match(said, /--abandon-fix no-such-fix/);
  assert.equal(s.tip(), tip);
  const reg = s.registry();
  assert.equal(reg.claims.length, 402);
  assert.equal(reg.claims.some((c) => c.number === 9999 || c.id === 'no-such-fix'), false);
  assert.deepEqual(s.phase(1), { type: 'phase', number: 1, milestone: 1, name: 'phase 1', owner: 'teammate@example.com', branch: 'HEAD', claimed_at: '2026-08-29T20:50:29.815Z', status: 'complete' });
});

test('C16: after --apply a second plan has no automatic change but every human item, and a second --apply rewrites nothing', () => {
  const s = buildScenario();
  assert.equal(reconcile(s, '--apply').status, 0);
  const registry = s.registry();
  const tip = s.tip();
  const plan = planOf(s);
  assert.deepEqual([plan.changes.length, plan.summary.close_milestones], [0, 0]);
  const humanNums = plan.human.filter((h) => h.type === 'phase').map((h) => h.number).sort((a, b) => a - b);
  assert.deepEqual(humanNums, [121, 122, 123, 124, 131, 139, 223]);
  assert.deepEqual(plan.human.filter((h) => h.type === 'fix').map((h) => h.id).sort(), [...s.fixes.unrecorded].sort());
  const again = reconcile(s, '--apply');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout.split('\n')[0], /^• nothing to apply/);
  assert.deepEqual(s.registry(), registry);
  assert.equal(s.tip(), tip);
});
