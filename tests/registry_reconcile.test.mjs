// `ac registry reconcile` driven through the real CLI on scenario S (the copied astrobot registry in a
// throwaway remote). C1 (a plan changes nothing), C2 (the 15 archived claims), C14 (unknown flags) and
// the list-flag parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScenario, ac } from './fixtures/reconcilescenario.mjs';

const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const phaseNums = (changes) => changes.filter((c) => c.type === 'phase').map((c) => c.number).sort((a, b) => a - b);

test('a plain run, --json and a run carrying every naming flag each print the plan and change nothing', () => {
  const s = buildScenario({ adr: true });
  const [tip, status] = [s.tip(), s.status()];
  const runs = [
    ['registry', 'reconcile'],
    ['registry', 'reconcile', '--json'],
    ['registry', 'reconcile', '--abandon', '121', '--retire', '123', '--abandon-fix', s.fixes.unrecorded[0], '--renumber-adr', s.adr.files[0]],
  ];
  for (const args of runs) {
    const r = ac(args, s.P);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(s.tip(), tip, args.join(' '));
    assert.equal(s.status(), status, args.join(' '));
    assert.match(r.stdout, /phase 104/);
    assert.match(r.stdout, /milestones\/14\/phases\/104-phase-104/);
  }
});

test('--json is exactly one document, and every item it lists is in the text plan', () => {
  const s = buildScenario({ adr: true });
  const json = ac(['registry', 'reconcile', '--json'], s.P);
  const doc = JSON.parse(json.stdout);
  assert.equal(doc.ok, true);
  assert.equal(json.stderr, '');
  const text = ac(['registry', 'reconcile'], s.P).stdout;
  for (const c of doc.changes) assert.ok(text.includes(c.type === 'fix' ? c.id : `phase ${c.number} `), `change ${c.number ?? c.id}`);
  for (const h of doc.human) assert.ok(text.includes(h.flag), h.flag);
  for (const d of doc.drift) assert.match(text, new RegExp(`phase ${d.number} .*milestone ${d.roadmap}.*milestone ${d.registry}`));
  for (const m of doc.missing) assert.ok(text.includes(m.folder));
  for (const d of doc.adr.duplicates) assert.ok(text.includes(d.id));
  assert.deepEqual(phaseNums(doc.changes), ARCHIVED);
});

test('--apply retires the 15 archived claims, records the folder milestone and keeps every earlier field', () => {
  const s = buildScenario();
  const before = Object.fromEntries(ARCHIVED.map((n) => [n, s.phase(n)]));
  const t0 = Date.now();
  const r = ac(['registry', 'reconcile', '--apply'], s.P);
  const t1 = Date.now();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.split('\n')[0], /^✓ retired 15 phase claim\(s\) and 3 fix claim\(s\)/);
  for (const n of ARCHIVED) {
    const c = s.phase(n);
    assert.equal(c.status, 'complete');
    assert.equal(c.archived_milestone, 14);
    assert.equal(c.milestone, 5);
    assert.ok(c.reconciled_by);
    const at = Date.parse(c.reconciled_at);
    assert.ok(at >= t0 - 1000 && at <= t1 + 1000, `${n} stamped inside the run`);
    for (const [k, v] of Object.entries(before[n])) if (k !== 'status') assert.deepEqual(c[k], v, `${n}.${k}`);
  }
});

test('unknown flags stop the command and move nothing, naming the flag', () => {
  const s = buildScenario();
  const [tip, status] = [s.tip(), s.status()];
  for (const [args, flag] of [
    [['--apply', '--dry-run'], '--dry-run'],
    [['--apply', '--retier', '123'], '--retier'],
    [['--apply', '--abandon-fixes', s.fixes.unrecorded[0]], '--abandon-fixes'],
  ]) {
    const r = ac(['registry', 'reconcile', ...args], s.P);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.ok(r.stderr.includes(flag), r.stderr);
    assert.equal(s.tip(), tip);
    assert.equal(s.status(), status);
  }
});

test('--abandon repeated keeps both values, and --abandon=121,139 works', () => {
  const s = buildScenario();
  const abandoned = (args) => JSON.parse(ac(['registry', 'reconcile', '--json', ...args], s.P).stdout)
    .changes.filter((c) => c.action === 'abandon').map((c) => c.number).sort((a, b) => a - b);
  assert.deepEqual(abandoned(['--abandon', '121', '--abandon', '139']), [121, 139]);
  assert.deepEqual(abandoned(['--abandon=121,139']), [121, 139]);
  assert.deepEqual(abandoned(['--abandon', '121,139', '--abandon=122']), [121, 122, 139]);
});

test('a bare list flag, a non-numeric number, a value on --apply, a lone --reason and a stray positional die before the registry moves', () => {
  const s = buildScenario();
  const [tip, status] = [s.tip(), s.status()];
  const bad = [
    ['--apply', '--abandon'],
    ['--apply', '--retire', '--apply'],
    ['--apply', '--abandon-fix'],
    ['--apply', '--abandon='],
    ['--apply', '--abandon', 'abc'],
    ['--apply', '--retire', '12x'],
    ['--apply', '--abandon', '121,,139'],
    ['--apply', 'foo'],
    ['--apply=yes'],
    ['--json', 'foo'],
    ['--apply', '--reason', 'x'],
    ['--apply', '--abandon', '121', '--reason'],
    ['--apply', '--abandon', '121', '--reason='],
    ['--apply', '--renumber-adr'],
    ['extra', '--apply'],
  ];
  for (const args of bad) {
    const r = ac(['registry', 'reconcile', ...args], s.P);
    assert.notEqual(r.status, 0, `${args.join(' ')} should die`);
    assert.match(r.stderr, /✖/, args.join(' '));
    assert.equal(s.tip(), tip, args.join(' '));
    assert.equal(s.status(), status);
  }
});

test('a named value that is not eligible shows in a dry run as would-be refused and exits 0; under --apply it exits non-zero after the plan', () => {
  const s = buildScenario();
  const dry = ac(['registry', 'reconcile', '--abandon', '213'], s.P);
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /✖ not eligible \(would be refused with --apply\):\n  --abandon 213 — in the current roadmap and not complete/);
  const tip = s.tip();
  const apply = ac(['registry', 'reconcile', '--apply', '--abandon', '213'], s.P);
  assert.notEqual(apply.status, 0);
  assert.match(apply.stdout, /• would retire 15 phase claim/);
  assert.match(apply.stdout, /--abandon 213/);
  assert.match(apply.stderr, /--abandon 213 \(in the current roadmap and not complete\)/);
  assert.equal(s.tip(), tip);
});

test('--json on a refused apply still prints the report, then exits non-zero', () => {
  const s = buildScenario();
  const r = ac(['registry', 'reconcile', '--json', '--apply', '--retire', '214'], s.P);
  assert.notEqual(r.status, 0);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual([doc.ok, doc.refused], [false, 'not-eligible']);
  assert.equal(doc.not_eligible[0].value, 214);
});
