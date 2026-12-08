// The text plan of `ac registry reconcile`, as lines. Pure: the report in, an array of strings out.
//
// The report is the same object `--json` prints, and this view walks it without dropping anything:
// the first line is the change, with its counts; the evidence sits beneath it, one line per item
// and no heading for an empty section. Nothing is truncated — a human deciding whether to name
// claim 121 needs every claim in front of them, and `--json` carries the same items, so text and
// data cannot drift apart (tests walk the report and look for each number or id in the text).
//
// An `ok:false` report keeps the reason CODE in `refused` (see lib/reconcile.mjs), so the
// not-eligible rows are read from `not_eligible` there and from `refused` otherwise.
const claimLabel = (x) => (x.type === 'fix' ? `fix ${x.id}` : `phase ${x.number}`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function leadLine(r) {
  const s = r.summary;
  const human = s.needs_human;
  if (r.applied) {
    const res = r.result || {};
    const applied = res.applied || [];
    const n = (type, action) => applied.filter((a) => a.type === type && a.action === action).length;
    const closed = (res.closed || []).length;
    const tail = `${(res.skipped || []).length ? `; ${(res.skipped || []).length} skipped` : ''}${human ? `; ${human} still need your decision` : ''}`;
    if (!applied.length && !closed) return `• nothing to apply — the registry already matches the repo on ${r.registry.branch}${tail}`;
    return `✓ retired ${n('phase', 'retire')} phase claim(s) and ${n('fix', 'retire')} fix claim(s), abandoned ${applied.filter((a) => a.action === 'abandon').length}, closed ${closed} milestone(s) on ${r.registry.branch}${tail}`;
  }
  if (!s.retire_phases && !s.retire_fixes && !s.abandon && !s.close_milestones) {
    return `• nothing to retire or close — the registry matches the repo${human ? `; ${human} need your decision` : ''}`;
  }
  return `• would retire ${s.retire_phases} phase claim(s) and ${s.retire_fixes} fix claim(s), abandon ${s.abandon}, close ${s.close_milestones} milestone(s); ${human} need your decision — run again with --apply`;
}

const originText = (o) => (o.commit ? `added by ${o.commit} ${o.date} "${o.subject}"` : o.note);

export function renderReconcile(report) {
  if (!report.changes) return [`✖ ${report.error || 'nothing to show'}`];
  const out = [leadLine(report)];
  const section = (heading, lines) => { if (lines.length) out.push(heading, ...lines.map((l) => `  ${l}`)); };

  const stamp = (c) => `${claimLabel(c)}${c.type === 'phase' ? ` (milestone ${c.milestone})` : ''}`;
  section('retire (proof found):', report.changes.filter((c) => c.by === 'proof').map((c) =>
    `${stamp(c)} → ${c.to}: ${c.proof}${c.set.archived_milestone != null ? ` [archived_milestone ${c.set.archived_milestone}]` : ''}`));
  section('by your decision:', report.changes.filter((c) => c.by === 'human').map((c) =>
    `${stamp(c)} → ${c.to}: ${c.proof}${c.set.reason ? ` — reason: ${c.set.reason}` : ''}`));
  section('milestones:', report.milestones.filter((m) => m.action === 'close' || m.blockers.length).map((m) =>
    (m.action === 'close' ? `milestone ${m.number} → close: ${m.why}` : `milestone ${m.number} stays open: ${m.why}`)));
  section('needs your decision (nothing changes unless named):', report.human.map((h) =>
    `${claimLabel(h)} "${h.name}" — owner ${h.owner || 'unknown'}, claimed ${h.claimed_at || 'unknown'}${h.feature_branch ? `, tied to ${h.feature_branch}` : ''} — found: ${h.found}${h.verdict ? ` (${h.verdict.file})` : ''} — paste: ${h.flag}`));

  const dups = (report.adr && report.adr.duplicates) || [];
  if (dups.length) {
    out.push('duplicate ADR numbers (nothing moves unless named):');
    for (const d of dups) {
      out.push(`  ${d.id}`);
      for (const x of d.decisions) {
        out.push(`    ${x.file || 'DECISIONS.md only'} — "${x.title}" — ${originText(x.origin)} — ${x.target ? `--renumber-adr ${x.target}` : x.note}`);
      }
    }
  }

  section('reported, never changed:', [
    ...report.drift.map((d) => `phase ${d.number} "${d.name}": the roadmap says milestone ${d.roadmap}, the registry says milestone ${d.registry}`),
    ...report.missing.map((m) => `phase ${m.number} "${m.name}" (milestone ${m.milestone}) is claimed but not in the roadmap; folder ${m.folder}, no verdict`),
    ...report.conflicts.map((c) => `${claimLabel(c)}: ${c.why}`),
  ]);

  const refused = Array.isArray(report.refused) ? report.refused : report.not_eligible || [];
  section(report.applied ? '✖ not eligible:' : '✖ not eligible (would be refused with --apply):', refused.map((r) => `${r.flag} ${r.value} — ${r.why}`));

  const previews = ((report.adr && report.adr.renumber) || []).filter((r) => r.dry_run && r.ok);
  section('would move (--renumber-adr, only with --apply):', previews.map((r) =>
    `${r.target}: ${r.from_id} → ${r.to_id}${r.changed.length ? `, would change ${r.changed.join(', ')}` : ''}`));

  if (report.applied && report.result) {
    section('skipped (changed since the plan was made):', report.result.skipped.map((s) => `${claimLabel(s)} — ${s.why}`));
    section('kept open (a claim it depended on was skipped):', report.result.kept_open.map((k) => `milestone ${k.number} — still held by ${k.blockers.join(', ') || 'a skipped claim'}`));
    let touched = false;
    for (const r of report.adr.renumber) {
      if (!r.ok) {
        out.push(`✖ ${r.target}: ${r.error} — the registry changes above were applied`);
        continue;
      }
      out.push(`✓ ${r.from_id} → ${r.to_id} (${r.target})`);
      for (const f of r.changed) out.push(`  changed ${f}`);
      for (const u of r.unattributed) out.push(`  left for a human: ${u.file}:${u.line} cites ${r.from_id} and git cannot say which decision it means`);
      if (r.changed.length) touched = true;
    }
    if (touched) out.push('• these working-tree changes need a normal commit — nothing was committed or pushed for them');
  }
  return out;
}
