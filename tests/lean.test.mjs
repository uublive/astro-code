// Phase 61 t3 (C4, C5, C8, C9, C10): the lean rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  LEAN_VERIFY_LIMIT, RISK_LEVELS, DEFAULT_RISK, validateRisk, riskOf, notSeriousIds, seriousAnchor, seriousOf,
  leanRuns, leanLimit, leanStep, recheckFloor, leanOutcome,
} from '../lib/lean.mjs';

const crit = (lines) => Object.entries(lines).map(([h, body]) => `### ${h} — claim\n${body}\n`).join('\n');

test('only one exact `Serious: no` line makes a criterion not serious', () => {
  const text = crit({
    C1: '- **Serious:** no', C2: '', C3: '- **Serious:** yes — money', C4: '- **Serious:** No',
    C5: '- **Serious:** no.', C6: '- **Serious:** no\n- **Serious:** no', 'C7 [edge]': '', C8: '- **Serious:** no (minor)',
  });
  assert.deepEqual(notSeriousIds(text), ['C1']);
});

const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'ac-lean-'));
  sh(root, 'init', '-q'); sh(root, 'config', 'user.email', 't@t'); sh(root, 'config', 'user.name', 't');
  const dir = join(root, '.astrocode', 'phases', '01-x');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'seed'), 'x');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'seed');
  const put = (name, text) => writeFileSync(join(dir, name), text);
  const commit = () => { sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'c'); };
  return { root, put, commit };
}
const anchor = (r, cur = 'working') => seriousAnchor(r.root, '01-x', cur);

test('the anchor is CRITERIA.md in the parent of the commit that added PLAN.md', () => {
  const r = repo();
  r.put('CRITERIA.md', 'before'); r.commit();
  r.put('PLAN.md', 'plan'); r.put('CRITERIA.md', 'relabelled with the plan'); r.commit();
  r.put('CRITERIA.md', 'later'); r.commit();
  assert.deepEqual(anchor(r), { text: 'before' });
});

test('criteria first added with the plan pre-registered nothing', () => {
  const r = repo();
  r.put('CRITERIA.md', 'x'); r.put('PLAN.md', 'plan'); r.commit();
  assert.deepEqual(anchor(r), { text: '' });
});

test('with no committed plan the anchor is the HEAD blob, then the working text', () => {
  const r = repo();
  assert.deepEqual(anchor(r), { text: 'working' });
  r.put('CRITERIA.md', 'head'); r.commit();
  assert.deepEqual(anchor(r), { text: 'head' });
});

test('a later relabel stays serious and is named; a raise and a new id are serious', () => {
  const anchorText = crit({ C1: '', C2: '- **Serious:** no', C3: '- **Serious:** no' });
  const currentText = crit({ C1: '- **Serious:** no', C2: '- **Serious:** no', C3: '- **Serious:** no', C4: '- **Serious:** no' });
  const r = seriousOf({ ids: ['C1', 'C2', 'C3', 'C4'], anchorText, currentText, raised: ['C3'] });
  assert.deepEqual(r, { serious: ['C1', 'C3', 'C4'], changed: ['C1', 'C4'] });
});

test('cheap lines never count, and a reopen grants one more run', () => {
  const cheap = { stage: 'cheap', passed: false };
  const a = { run: 1 };
  const b = { run: 3 };
  assert.deepEqual(leanRuns([cheap]), { runs: 0, quickFails: 1, first: null, latest: null });
  assert.deepEqual(leanRuns([a, cheap, b]), { runs: 2, quickFails: 1, first: a, latest: b });
  assert.equal(LEAN_VERIFY_LIMIT, 2);
  assert.equal(leanStep({ runs: 0, limit: 2 }), 'verify');
  assert.equal(leanStep({ runs: 1, limit: 2 }), 'recheck');
  assert.equal(leanStep({ runs: 2, limit: 2 }), 'none');
  assert.equal(leanLimit({ lean: { reopens: [{}] } }), 3);
  assert.equal(leanStep({ runs: 2, limit: 3 }), 'reverify');
});

const floorArgs = {
  ids: ['CA', 'CB', 'CC', 'CD', 'CS'], failed: ['CA'], suite: ['CS'], first: { run: 1, commit: 'abc' },
  paths: new Map([['CA', ['a.txt']], ['CB', ['b.txt']], ['CC', ['c.txt']], ['CD', []]]),
};

test('the floor is the failed, the touched and the unmapped; the rest is carried from run 1', () => {
  const r = recheckFloor({ ...floorArgs, changed: ['a.txt', 'b.txt'] });
  assert.deepEqual(r.floor, ['CA', 'CB', 'CD']);
  assert.equal(r.why.CA, 'unmet in run 1');
  assert.equal(r.why.CB, 'named file changed: b.txt');
  assert.equal(r.why.CD, 'names no files');
  assert.deepEqual(r.carry, [{ id: 'CC', from: { run: 1, commit: 'abc' } }]);
});

test('an unavailable diff or changed criteria put every non-suite id in the floor', () => {
  for (const extra of [{ changed: null }, { changed: [], criteriaMoved: true }]) {
    const r = recheckFloor({ ...floorArgs, ...extra });
    assert.deepEqual(r.floor, ['CA', 'CB', 'CC', 'CD']);
    assert.deepEqual(r.carry, []);
  }
});

const e = (id, status, extra = {}) => ({ id, status, ...extra });
test('the outcome: blocked on serious unmet or red tests, open points on the rest', () => {
  const out = (step, entries, testsRed) => leanOutcome({ step, entries, serious: ['C1'], testsRed });
  assert.equal(out('verify', [e('C1', 'passed')]).state, 'passed');
  assert.equal(out('verify', [e('C2', 'failed')]).state, 'failed');
  assert.deepEqual(out('recheck', [e('C1', 'failed'), e('C2', 'failed')]), { state: 'blocked', unmet: ['C1', 'C2'], blocking: ['C1'] });
  assert.equal(out('recheck', [e('C1', 'carried', { last: 'passed' }), e('C2', 'failed')]).state, 'open-points');
  assert.equal(out('recheck', [e('C1', 'passed'), e('C2', 'passed')]).state, 'passed');
  assert.equal(out('recheck', [e('C1', 'passed')], true).state, 'blocked');
  assert.equal(out('recheck', [e('C2', 'carried', { last: 'unobserved' })]).state, 'blocked');
});

test('the risk level is small only when a human confirmed it', () => {
  assert.deepEqual(RISK_LEVELS, ['small', 'risky']);
  assert.equal(DEFAULT_RISK, 'risky');
  assert.equal(riskOf({}), 'risky');
  assert.equal(riskOf({ risk: 'small' }), 'risky');
  assert.equal(riskOf({ risk_proposed: { level: 'small' } }), 'risky');
  assert.equal(riskOf({ risk: 'small', risk_kind: 'human' }), 'small');
  assert.throws(() => validateRisk('medium'), /unknown risk level/);
});
