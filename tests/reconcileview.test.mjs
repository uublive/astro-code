// The text plan: built from a real plan on the copied astrobot registry, with `adr` and `result`
// added by hand in the shapes reconcileRegistry returns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planReconcile } from '../lib/reconcile.mjs';
import { renderReconcile } from '../lib/reconcileview.mjs';

const registry = () => JSON.parse(readFileSync(new URL('./fixtures/registry-astrobot-2026-12-08.json', import.meta.url), 'utf8'));
const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const ids = registry().claims.filter((c) => c.type === 'fix' && c.status === 'active').map((c) => c.id);
const verdict = (f) => ({ file: `${f}/VERDICT.json`, passed: true, summary: 'passed (2/2 criteria)' });

function evidence() {
  const roadmap = [];
  for (let n = 213; n <= 222; n++) roadmap.push({ number: n, name: `phase ${n}`, milestone: 14, status: 'pending' });
  roadmap.push({ number: 225, name: 'phase 225', milestone: 15, status: 'pending' }, { number: 230, name: 'phase 230', milestone: 15, status: 'pending' });
  return {
    current: 15, state_milestone: 15, roadmap,
    archived: ARCHIVED.map((n) => { const f = `.astrocode/milestones/14/phases/${n}-x`; return { number: n, milestone: 14, folder: f, verdict: verdict(f) }; }),
    live: [123, 124, 131, 226, 227, 228, 229].map((n) => { const f = `.astrocode/phases/${n}-x`; return { number: n, folder: f, verdict: n < 200 ? verdict(f) : null }; }),
    fixes: [{ id: ids[0], status: 'accepted' }, { id: ids[1], status: 'rejected' }, { id: ids[3], status: 'open' }],
    fix_archive: [ids[2], ids[3]], fix_live: [],
  };
}
const DUP = { id: 'ADR-0264', number: 264, decisions: [
  { file: 'docs/adr/0264-a.md', title: 'a thing', in_log: true, origin: { commit: 'abc1234', date: '2026-12-01', subject: 'adds a' }, target: 'docs/adr/0264-a.md' },
  { file: null, title: 'b thing', in_log: true, origin: { commit: null, note: 'not committed yet' }, target: null, note: 'move the other decision' },
] };
const base = (named = {}) => {
  const plan = planReconcile(registry(), evidence(), named);
  return { ok: true, applied: false, registry: { remote: 'origin', branch: 'astro-registry' }, ...plan, adr: { duplicates: [DUP], renumber: [] }, result: null };
};
const text = (r) => renderReconcile(r).join('\n');

test('the first line is the change with its counts and says to run again with --apply', () => {
  const [first] = renderReconcile(base());
  assert.match(first, /^• would retire 15 phase claim\(s\) and 3 fix claim\(s\), abandon 0, close 0 milestone\(s\); 24 need your decision — run again with --apply$/);
});

test('every change, human, drift, missing, conflicts and refused item of the report is in the text', () => {
  const r = base({ abandon: [213, 9999], retire: [124] });
  r.conflicts.push({ type: 'phase', number: 777, why: 'archived under milestones 12 and 14' });
  const t = text(r);
  const has = (x) => (x.type === 'fix' ? t.includes(x.id) : new RegExp(`phase ${x.number}\\b`).test(t));
  for (const c of r.changes) assert.ok(has(c), `change ${c.number ?? c.id}`);
  for (const h of r.human) assert.ok(has(h), `human ${h.number ?? h.id}`);
  for (const d of r.drift) assert.match(t, new RegExp(`phase ${d.number} .*roadmap says milestone ${d.roadmap}.*milestone ${d.registry}`));
  for (const m of r.missing) assert.ok(t.includes(m.folder));
  for (const c of r.conflicts) assert.ok(has(c) && t.includes(c.why));
  assert.ok(r.refused.length >= 2);
  for (const x of r.refused) assert.ok(t.includes(`${x.flag} ${x.value}`) && t.includes(x.why));
  assert.match(t, /✖ not eligible \(would be refused with --apply\):/);
});

test('each archived claim line carries its archive folder and each human line its paste-ready flag', () => {
  const r = base();
  const lines = renderReconcile(r);
  for (const n of ARCHIVED) {
    const line = lines.find((l) => l.startsWith(`  phase ${n} (milestone 5) → complete`));
    assert.ok(line, `line for ${n}`);
    assert.ok(line.includes(`.astrocode/milestones/14/phases/${n}-x`));
    assert.ok(line.includes('archived_milestone 14'));
  }
  for (const h of r.human) assert.ok(lines.some((l) => l.includes(h.flag) && l.includes(h.type === 'fix' ? h.id : `phase ${h.number} `)), h.flag);
  const h123 = lines.find((l) => l.includes('--retire 123'));
  assert.ok(h123.includes('.astrocode/phases/123-x') && h123.includes('passed (2/2 criteria)'));
});

test('the duplicate ADR section names each decision with file, title, origin and the flag or the note', () => {
  const t = text(base());
  assert.match(t, /duplicate ADR numbers \(nothing moves unless named\):\n  ADR-0264\n/);
  assert.match(t, /docs\/adr\/0264-a\.md — "a thing" — added by abc1234 2026-12-01 "adds a" — --renumber-adr docs\/adr\/0264-a\.md/);
  assert.match(t, /DECISIONS\.md only — "b thing" — not committed yet — move the other decision/);
});

test('a section with nothing in it prints no heading, and an empty plan says the registry matches the repo', () => {
  const empty = planReconcile({ version: 1, claims: [] }, { current: 15, roadmap: [] }, {});
  const lines = renderReconcile({ ok: true, applied: false, registry: { remote: 'origin', branch: 'b' }, ...empty, adr: { duplicates: [], renumber: [] }, result: null });
  assert.deepEqual(lines, ['• nothing to retire or close — the registry matches the repo']);
  const t = text(base());
  assert.ok(!t.includes('by your decision:') && !t.includes('✖ not eligible'));
});

test('milestones are listed when one would close or is held open by named claims', () => {
  assert.match(text(base()), /milestone 5 stays open: still held by phase claim\(s\) 121, 122, 123, 124, 131, 139/);
  const closing = base({ abandon: [121, 122, 139], retire: [123, 124, 131], reason: 'old' });
  const t = text(closing);
  assert.match(t, /milestone 5 → close/);
  assert.match(t, /by your decision:/);
  assert.match(t, /phase 121 \(milestone 5\) → abandoned: abandoned by a human decision \(--abandon\).* — reason: old/);
});

test('the applied form names skipped claims, each renumber\'s changed files, left lines and the commit line', () => {
  const r = base();
  r.applied = true;
  r.result = { changed: 14, noop: false, applied: r.changes.filter((c) => c.number !== 104).map((c) => ({ type: c.type, number: c.number, id: c.id, action: c.action })), closed: [],
    skipped: [{ type: 'phase', number: 104, action: 'retire', why: 'changed since the plan was made (now abandoned)' }], kept_open: [] };
  r.adr.renumber = [
    { target: 'docs/adr/0264-b.md', ok: true, dry_run: false, from: 264, to: 265, from_id: 'ADR-0264', to_id: 'ADR-0265', changed: ['docs/adr/0264-b.md → docs/adr/0265-b.md', '.astrocode/DECISIONS.md'], unattributed: [{ file: 'docs/later.md', line: 1 }], other_side: 1 },
    { target: 'ADR-0300', ok: false, dry_run: false, from: null, to: null, changed: [], unattributed: [], other_side: 0, error: 'no such decision: ADR-0300' },
  ];
  const lines = renderReconcile(r);
  assert.match(lines[0], /^✓ retired 14 phase claim\(s\) and 3 fix claim\(s\), abandoned 0, closed 0 milestone\(s\) on astro-registry; 1 skipped; 24 still need your decision$/);
  const t = lines.join('\n');
  assert.match(t, /skipped \(changed since the plan was made\):\n  phase 104 — changed since the plan was made \(now abandoned\)/);
  assert.match(t, /✓ ADR-0264 → ADR-0265/);
  assert.match(t, /changed docs\/adr\/0264-b\.md → docs\/adr\/0265-b\.md/);
  assert.match(t, /left for a human: docs\/later\.md:1/);
  assert.match(t, /• these working-tree changes need a normal commit — nothing was committed or pushed for them/);
  assert.match(t, /✖ ADR-0300: no such decision: ADR-0300 — the registry changes above were applied/);
});

test('a dry-run renumber preview is shown as what would move', () => {
  const r = base();
  r.adr.renumber = [{ target: 'docs/adr/0264-a.md', ok: true, dry_run: true, from: 264, to: 265, from_id: 'ADR-0264', to_id: 'ADR-0265', changed: ['docs/adr/0264-a.md → docs/adr/0265-a.md'], unattributed: [], other_side: 0 }];
  assert.match(text(r), /would move \(--renumber-adr, only with --apply\):\n  docs\/adr\/0264-a\.md: ADR-0264 → ADR-0265, would change/);
});

test('a no-op apply says so, and an ok:false report with no plan is one error line', () => {
  const r = base();
  r.applied = true;
  r.result = { changed: 0, noop: true, applied: [], closed: [], skipped: [], kept_open: [] };
  assert.match(renderReconcile(r)[0], /^• nothing to apply — the registry already matches the repo on astro-registry; 24 still need your decision$/);
  assert.deepEqual(renderReconcile({ ok: false, refused: 'unreachable', error: 'cannot reach `origin`' }), ['✖ cannot reach `origin`']);
});

test('an ok:false not-eligible report reads its rows from not_eligible', () => {
  const r = { ...base({ abandon: [213] }), ok: false, refused: 'not-eligible' };
  r.not_eligible = planReconcile(registry(), evidence(), { abandon: [213] }).refused;
  assert.match(text(r), /--abandon 213 — in the current roadmap and not complete/);
});
