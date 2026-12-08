// The pure plan and the pure apply of `ac registry reconcile`, on the copied astrobot registry
// and a hand-written evidence object that mirrors scenario S (tests/fixtures/reconcilescenario.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planReconcile, applyPlan } from '../lib/reconcile.mjs';

const FIXTURE = new URL('./fixtures/registry-astrobot-2026-12-08.json', import.meta.url);
const registry = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));
const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const verdict = (n, dir) => ({ file: `${dir}/VERDICT.json`, passed: true, summary: 'passed (3/3 criteria)' });

function evidence(over = {}) {
  const ids = (registry().claims.filter((c) => c.type === 'fix' && c.status === 'active')).map((c) => c.id);
  const roadmap = [];
  for (let n = 213; n <= 222; n++) roadmap.push({ number: n, name: `phase ${n}`, milestone: 14, status: 'pending' });
  roadmap.push({ number: 225, name: 'phase 225', milestone: 15, status: 'pending' }, { number: 230, name: 'phase 230', milestone: 15, status: 'pending' });
  const folder = (m, n) => `.astrocode/milestones/${m}/phases/${n}-x`;
  return {
    current: 15,
    state_milestone: 15,
    roadmap,
    archived: ARCHIVED.map((n) => ({ number: n, milestone: 14, folder: folder(14, n), verdict: verdict(n, folder(14, n)) })),
    live: [123, 124, 131, 226, 227, 228, 229].map((n) => {
      const f = `.astrocode/phases/${n}-x`;
      return { number: n, folder: f, verdict: n < 200 ? verdict(n, f) : null };
    }),
    fixes: [{ id: ids[0], status: 'accepted' }, { id: ids[1], status: 'rejected' }, { id: ids[3], status: 'open' }],
    fix_archive: [ids[2]],
    fix_live: [],
    ...over,
    _ids: ids,
  };
}
const plan = (named, ev = evidence()) => planReconcile(registry(), ev, named);
const find = (p, n) => p.changes.find((c) => c.type === 'phase' && c.number === n);

test('the 15 archived claims become retire changes with the folder milestone and a proof naming the folder', () => {
  const p = plan();
  for (const n of ARCHIVED) {
    const c = find(p, n);
    assert.equal(c.action, 'retire'); assert.equal(c.by, 'proof'); assert.equal(c.to, 'complete');
    assert.equal(c.set.archived_milestone, 14);
    assert.equal(c.milestone, 5);
    assert.match(c.proof, new RegExp(`milestones/14/phases/${n}-x`));
    assert.equal(c.set.evidence, c.proof);
  }
  assert.equal(p.summary.retire_phases, 15);
});

test('current-roadmap phases yield no change; one the roadmap marks complete is retired with the roadmap as proof', () => {
  const ev = evidence();
  ev.roadmap.find((r) => r.number === 225).status = 'complete';
  const p = plan({}, ev);
  for (const n of [213, 214, 222, 230]) assert.equal(find(p, n), undefined);
  assert.match(find(p, 225).proof, /roadmap\.json marks phase 225 complete/);
  assert.equal(p.untouched.roadmap_live, 11);
});

test('unproven claims are listed for a human, with the flag to paste, and the rest are reported', () => {
  const p = plan();
  const h = (n) => p.human.find((x) => x.number === n);
  for (const n of [121, 122, 139, 223]) {
    assert.equal(h(n).kind, 'abandon'); assert.equal(h(n).flag, `--abandon ${n}`);
    assert.match(h(n).found, /no folder anywhere/);
  }
  for (const n of [123, 124, 131]) {
    assert.equal(h(n).kind, 'retire'); assert.equal(h(n).flag, `--retire ${n}`);
    assert.equal(h(n).folder, `.astrocode/phases/${n}-x`);
    assert.match(h(n).found, /passed \(3\/3 criteria\)/);
    assert.equal(h(n).verdict.passed, true);
  }
  assert.deepEqual(p.missing.map((m) => m.number), [226, 227, 228, 229]);
  assert.deepEqual(p.drift.find((d) => d.number === 222), { number: 222, name: 'phase 222', roadmap: 14, registry: 15 });
  assert.equal(p.human.filter((x) => x.type === 'fix').length, 17);
});

test('fixes: accepted, rejected and archived-only retire, an open one is untouched, an unrecorded one is for a human', () => {
  const ev = evidence();
  const p = plan({}, ev);
  const [a, r, arch, open, unrec] = ev._ids;
  const fx = (id) => p.changes.find((c) => c.type === 'fix' && c.id === id);
  assert.equal(fx(a).proof, 'fixes.json: accepted');
  assert.equal(fx(r).proof, 'fixes.json: rejected');
  assert.match(fx(arch).proof, /fixes\/archive\//);
  assert.equal(fx(open), undefined);
  assert.equal(p.untouched.fixes_open, 1);
  assert.equal(p.human.find((h) => h.id === unrec).kind, 'abandon-fix');
  assert.equal(p.human.find((h) => h.id === unrec).flag, `--abandon-fix ${unrec}`);
  assert.equal(p.summary.retire_fixes, 3);
});

test('an open fix that also has an archive folder is a conflicts row', () => {
  const ev = evidence();
  ev.fix_archive.push(ev._ids[3]);
  const p = plan({}, ev);
  assert.deepEqual(p.conflicts.map((c) => c.id), [ev._ids[3]]);
});

test('named decisions become changes with the pinned evidence and reason; no reason key without a reason', () => {
  const ev = evidence();
  const p = plan({ abandon: [121], retire: [123], abandonFix: [ev._ids[4]], reason: 'never started' }, ev);
  const a = find(p, 121);
  assert.equal(a.by, 'human'); assert.equal(a.to, 'abandoned'); assert.equal(a.set.reason, 'never started');
  assert.match(a.set.evidence, /^abandoned by a human decision \(--abandon\)/);
  const r = find(p, 123);
  assert.equal(r.to, 'complete'); assert.equal('reason' in r.set, false);
  assert.match(r.set.evidence, /^retired by a human decision \(--retire\)/);
  assert.match(r.set.evidence, /phases\/123-x/); assert.match(r.set.evidence, /passed \(3\/3 criteria\)/);
  const f = p.changes.find((c) => c.id === ev._ids[4]);
  assert.match(f.set.evidence, /^abandoned by a human decision \(--abandon-fix\)/);
  assert.equal(f.set.reason, 'never started');
  assert.equal(p.human.some((h) => h.number === 121 || h.number === 123), false);
  const bare = plan({ abandon: [121] });
  assert.equal('reason' in find(bare, 121).set, false);
});

test('every refusal in the contract is a refused row and changes nothing', () => {
  const ev = evidence();
  const p = plan({ abandon: [213, 123, 226, 9999, 1, 104], retire: [214, 121, 227, 105], abandonFix: [ev._ids[3], ev._ids[0], 'no-such-fix'] }, ev);
  const why = (flag, v) => p.refused.find((r) => r.flag === flag && r.value === v)?.why;
  assert.equal(why('--abandon', 213), 'in the current roadmap and not complete');
  assert.equal(why('--retire', 214), 'in the current roadmap and not complete');
  assert.equal(why('--abandon', 123), 'has a live folder — use --retire');
  assert.equal(why('--retire', 121), 'nothing to retire on — use --abandon');
  assert.equal(why('--abandon', 226), 'live folder without a verdict');
  assert.equal(why('--retire', 227), 'live folder without a verdict');
  assert.equal(why('--abandon', 9999), 'no phase claim 9999');
  assert.equal(why('--abandon', 1), 'already complete');
  assert.equal(why('--abandon', 104), 'provably finished, retired without a flag');
  assert.equal(why('--retire', 105), 'provably finished, retired without a flag');
  assert.equal(why('--abandon-fix', ev._ids[3]), 'has an open record');
  assert.equal(why('--abandon-fix', 'no-such-fix'), 'no fix claim no-such-fix');
  assert.equal(why('--abandon-fix', ev._ids[0]), 'provably finished, retired without a flag');
  assert.equal(find(p, 213), undefined); assert.equal(find(p, 123), undefined);
  assert.equal(p.summary.refused, p.refused.length);
});

test('a number named in both lists is refused for both and not changed', () => {
  const p = plan({ abandon: [121], retire: [121] });
  assert.equal(find(p, 121), undefined);
  assert.equal(p.refused.filter((r) => r.value === 121).length, 2);
});

test('an abandoned claim is reported as already abandoned', () => {
  const reg = registry();
  reg.claims.find((c) => c.type === 'phase' && c.number === 121).status = 'abandoned';
  const p = planReconcile(reg, evidence(), { abandon: [121] });
  assert.equal(p.refused[0].why, 'already abandoned');
});

test('an archive under two milestones is a conflicts row and no change', () => {
  const ev = evidence();
  ev.archived.push({ number: 104, milestone: 12, folder: '.astrocode/milestones/12/phases/104-x', verdict: null });
  const p = plan({}, ev);
  assert.equal(find(p, 104), undefined);
  assert.match(p.conflicts.find((c) => c.number === 104).why, /archived under milestones 14 and 12/);
});

test('milestone 5 is kept with its six blockers until they are named; milestone 15 never closes', () => {
  const kept = plan();
  const m5 = kept.milestones.find((m) => m.number === 5);
  assert.equal(m5.action, 'keep');
  assert.deepEqual(m5.blockers, [121, 122, 123, 124, 131, 139]);
  const closed = plan({ abandon: [121, 122, 139], retire: [123, 124, 131] });
  assert.equal(closed.milestones.find((m) => m.number === 5).action, 'close');
  assert.equal(closed.milestones.find((m) => m.number === 15).action, 'keep');
  assert.equal(closed.summary.close_milestones, 1);
});

test('a milestone above the current one, one equal to the state milestone, a planned one and a null current are kept', () => {
  const reg = registry();
  const named = { abandon: [121, 122, 139], retire: [123, 124, 131] };
  reg.claims.push({ type: 'milestone', number: 16, name: 'ahead', status: 'active' }, { type: 'milestone', number: 7, name: 'planned', status: 'planned' });
  const ahead = planReconcile(reg, evidence(), named);
  assert.equal(ahead.milestones.find((m) => m.number === 16).action, 'keep');
  assert.equal(ahead.milestones.some((m) => m.number === 7), false);
  const state = planReconcile(registry(), evidence({ state_milestone: 5 }), named);
  assert.equal(state.milestones.find((m) => m.number === 5).action, 'keep');
  const none = planReconcile(registry(), evidence({ current: null }), named);
  assert.equal(none.milestones.every((m) => m.action === 'keep'), true);
});

test('applyPlan keeps every earlier field, stamps the change, leaves the rest deep-equal and the count unchanged', () => {
  const before = registry();
  const reg = registry();
  const p = planReconcile(reg, evidence(), {});
  const res = applyPlan(reg, p, { now: '2026-12-08T10:00:00.000Z', who: 'me@example.com' });
  assert.equal(reg.claims.length, before.claims.length);
  assert.equal(res.changed, p.changes.length);
  const changed = new Set(res.applied.map((a) => `${a.type}:${a.number ?? a.id}`));
  reg.claims.forEach((c, i) => {
    const key = `${c.type}:${c.number ?? c.id}`;
    if (c.status === 'active' || before.claims[i].status === 'active') {
      if (changed.has(key)) {
        const { status, reconciled_at, reconciled_by, evidence: ev, archived_milestone, ...rest } = c;
        assert.equal(status, 'complete'); assert.equal(reconciled_at, '2026-12-08T10:00:00.000Z'); assert.equal(reconciled_by, 'me@example.com');
        assert.deepEqual(rest, (({ status: s, ...r }) => r)(before.claims[i]));
        assert.ok(ev);
        return;
      }
    }
    assert.deepEqual(c, before.claims[i]);
  });
});

test('a claim edited between plan and apply is skipped and named while the others apply, and its milestone stays open', () => {
  const reg = registry();
  const p = planReconcile(reg, evidence(), { abandon: [121, 122, 139], retire: [123, 124, 131] });
  reg.claims.find((c) => c.type === 'phase' && c.number === 121).reason = 'other writer';
  reg.claims.find((c) => c.type === 'phase' && c.number === 104).status = 'abandoned';
  const res = applyPlan(reg, p, { now: 'now', who: 'me' });
  assert.deepEqual(res.skipped.map((s) => s.number).sort(), [104, 121]);
  assert.match(res.skipped.find((s) => s.number === 104).why, /changed since the plan was made \(now abandoned\)/);
  assert.equal(reg.claims.find((c) => c.type === 'phase' && c.number === 104).reconciled_at, undefined);
  assert.equal(reg.claims.find((c) => c.type === 'phase' && c.number === 105).status, 'complete');
  assert.deepEqual(res.kept_open, [{ number: 5, blockers: [121] }]);
  assert.deepEqual(res.closed, []);
  assert.equal(reg.claims.find((c) => c.type === 'milestone' && c.number === 5).status, 'active');
});

test('a claim gone from the registry is skipped as no longer there', () => {
  const reg = registry();
  const p = planReconcile(reg, evidence(), {});
  reg.claims = reg.claims.filter((c) => !(c.type === 'phase' && c.number === 104));
  const res = applyPlan(reg, p, { now: 'now', who: 'me' });
  assert.equal(res.skipped[0].why, 'no longer in the registry');
});

test('the closing milestone is stamped and applying a second time changes nothing', () => {
  const reg = registry();
  const named = { abandon: [121, 122, 139], retire: [123, 124, 131] };
  const res = applyPlan(reg, planReconcile(reg, evidence(), named), { now: 'now', who: 'me' });
  assert.deepEqual(res.closed, [5]);
  const m5 = reg.claims.find((c) => c.type === 'milestone' && c.number === 5);
  assert.deepEqual([m5.status, m5.reconciled_at, m5.reconciled_by], ['complete', 'now', 'me']);
  assert.equal(reg.claims.find((c) => c.type === 'milestone' && c.number === 15).status, 'active');
  const again = planReconcile(reg, evidence(), named);
  assert.equal(again.changes.length, 0);
  const snap = structuredClone(reg);
  const res2 = applyPlan(reg, again, { now: 'later', who: 'me' });
  assert.equal(res2.changed, 0);
  assert.deepEqual(reg, snap);
});
