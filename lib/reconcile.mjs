// `ac registry reconcile` — make the shared registry match what the repo shows.
//
// This half of the module is PURE: `planReconcile` and `applyPlan` take the registry and the
// evidence (lib/claimproof.mjs) as data and touch no filesystem, no git, no clock. That is what
// lets the dry run, the `--json` report and the write inside `transact` share one rule set — the
// plan a human reads and the change that is written cannot diverge, because `plan.milestones` is
// built by running the same claim-changing and milestone-judging code `applyPlan` runs.
//
// Why a claim is matched by its WHOLE recorded content (`JSON.stringify(change.was)`) and not by
// its number: the plan is made on one read of the registry and written on another, possibly
// seconds later in a retry, after another writer touched it. A claim someone edited in between
// (say 104 set to `abandoned` with their reason) no longer equals what the plan saw, so it is
// SKIPPED and named — the other writer's decision wins and a stale plan is never written over it.
//
// Why milestones close only AFTER the claim changes: a milestone is "done" when none of its phase
// claims is still active, and which claims are still active depends on what this very run retires
// or abandons (counting the human decisions given in the same run). A claim that was skipped
// keeps its milestone open, so the closing rule is re-run on the registry as it is after the
// changes, and a milestone the plan listed as `close` that no longer qualifies is `kept_open`.
//
// "Old" milestone means a LOWER number than the roadmap's current one. Closing any non-current
// milestone with no active claims would close one claimed ahead (a stale checkout, or a milestone
// declared with no phases yet), so a number above the current one is always kept.
//
// ADR-003: nothing here deletes a claim. A retired or abandoned number stays in the registry, so
// `nextNumber` (max + 1 over every claim) never hands it out again.
import { claimDrift, readRegistry, registryBranch, registryRemote, parseRegistry, REGISTRY_FILE } from './registry.mjs';
import { transact } from './shared.mjs';
import { collectEvidence } from './claimproof.mjs';
import { listAdrDuplicates } from './adrdupes.mjs';
import { renumberDecision } from './adrrenumber.mjs';

const BOTH = 'named in both --abandon and --retire';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (c) => (c.type === 'fix' ? c.id : c.number);
const idOf = (c) => (c.type === 'fix' ? { id: c.id } : { number: c.number });

// Rule: milestones judged on a registry AS IT IS NOW. One row per active milestone claim.
function judgeMilestones(registry, current, stateMilestone) {
  const rows = [];
  for (const c of registry.claims) {
    if (c.type !== 'milestone' || c.status !== 'active') continue;
    const row = (action, why, blockers = []) => rows.push({ number: c.number, name: c.name || '', action, why, blockers });
    if (c.number === current) row('keep', 'current milestone');
    else if (current == null) row('keep', 'no roadmap milestone to compare with');
    else if (c.number > current) row('keep', 'claimed ahead of the current milestone');
    else if (c.number === stateMilestone) row('keep', "state.json's active milestone");
    else {
      const blockers = registry.claims
        .filter((p) => p.type === 'phase' && p.milestone === c.number && p.status === 'active')
        .map((p) => p.number);
      if (blockers.length) row('keep', `still held by phase claim(s) ${blockers.join(', ')}`, blockers);
      else row('close', 'no phase claim of this milestone is still active');
    }
  }
  return rows;
}

// Apply each Change to the claim that still equals what the plan saw. Mutates `registry`.
function applyChanges(registry, changes, now, who) {
  const applied = [];
  const skipped = [];
  for (const ch of changes) {
    const key = ch.type === 'fix' ? ch.id : ch.number;
    const mine = registry.claims.filter((c) => c.type === ch.type && keyOf(c) === key);
    const target = mine.find((c) => same(c, ch.was));
    if (!target) {
      skipped.push({
        type: ch.type, ...idOf(ch), action: ch.action,
        why: mine.length ? `changed since the plan was made (now ${mine[0].status})` : 'no longer in the registry',
      });
      continue;
    }
    target.status = ch.to;
    Object.assign(target, ch.set, { reconciled_at: now, reconciled_by: who });
    applied.push({ type: ch.type, ...idOf(ch), action: ch.action });
  }
  return { applied, skipped };
}

export function applyPlan(registry, plan, { now, who } = {}) {
  const { applied, skipped } = applyChanges(registry, plan.changes || [], now, who);
  const planned = new Set((plan.milestones || []).filter((m) => m.action === 'close').map((m) => m.number));
  const closed = [];
  const kept_open = [];
  const rows = judgeMilestones(registry, plan.current ?? null, plan.state_milestone ?? null);
  for (const row of rows) {
    if (!planned.has(row.number)) continue;
    if (row.action !== 'close') {
      kept_open.push({ number: row.number, blockers: row.blockers });
      continue;
    }
    const c = registry.claims.find((x) => x.type === 'milestone' && x.number === row.number && x.status === 'active');
    c.status = 'complete';
    c.reconciled_at = now;
    c.reconciled_by = who;
    c.evidence = 'no phase claim of this milestone is still active';
    closed.push(row.number);
  }
  return { changed: applied.length + closed.length, applied, closed, skipped, kept_open };
}

const asList = (v) => (Array.isArray(v) ? v : []);

export function planReconcile(registry, evidence, named = {}) {
  const ev = evidence || {};
  const reason = named.reason ? String(named.reason) : null;
  const abandon = new Set(asList(named.abandon).map(Number));
  const retire = new Set(asList(named.retire).map(Number));
  const abandonFix = new Set(asList(named.abandonFix).map(String));

  const roadmapBy = new Map(asList(ev.roadmap).map((r) => [r.number, r]));
  const group = (list) => {
    const m = new Map();
    for (const e of asList(list)) m.set(e.number, [...(m.get(e.number) || []), e]);
    return m;
  };
  const archivedBy = group(ev.archived);
  const liveBy = group(ev.live);
  const fixStatus = new Map(asList(ev.fixes).map((f) => [f.id, f.status]));
  const fixArchive = new Set(asList(ev.fix_archive));
  const fixLive = new Set(asList(ev.fix_live));

  const out = {
    current: ev.current ?? null,
    state_milestone: ev.state_milestone ?? null,
    changes: [], milestones: [], human: [], drift: [], missing: [], conflicts: [],
    untouched: { roadmap_live: 0, fixes_open: 0 },
    refused: [],
  };

  // A named value is "resolved" once an active claim answered it (changed or refused).
  const resolved = new Set();
  const refuse = (flag, value, why) => {
    resolved.add(`${flag}:${value}`);
    if (!out.refused.some((r) => r.flag === flag && r.value === value && r.why === why)) out.refused.push({ flag, value, why });
  };
  const both = new Set([...abandon].filter((n) => retire.has(n)));
  for (const n of both) { refuse('--abandon', n, BOTH); refuse('--retire', n, BOTH); }

  const base = (c) => ({
    ...idOf(c), ...(c.type === 'phase' ? { milestone: c.milestone } : {}), name: c.name || '',
  });
  const change = (c, action, by, proof, set = {}) => {
    out.changes.push({
      type: c.type, ...base(c), action, by, to: action === 'retire' ? 'complete' : 'abandoned',
      proof, set: { evidence: proof, ...set }, was: structuredClone(c),
    });
  };
  const human = (c, kind, flag, found, extra = {}) => {
    out.human.push({
      kind, type: c.type, ...base(c), owner: c.owner, claimed_at: c.claimed_at,
      ...(Object.hasOwn(c, 'feature_branch') ? { feature_branch: c.feature_branch } : {}),
      found, ...extra, flag,
    });
  };

  for (const c of registry.claims) {
    if (c.status !== 'active') continue;
    if (c.type === 'phase') {
      const n = c.number;
      const nameAbandon = abandon.has(n) && !both.has(n);
      const nameRetire = retire.has(n) && !both.has(n);
      const refuseNamed = (why) => {
        if (nameAbandon) refuse('--abandon', n, why);
        if (nameRetire) refuse('--retire', n, why);
      };
      const road = roadmapBy.get(n);
      const arch = archivedBy.get(n) || [];
      const live = liveBy.get(n) || [];
      const archMilestones = [...new Set(arch.map((a) => a.milestone))];

      if (road) {
        if (road.status === 'complete') {
          change(c, 'retire', 'proof', `roadmap.json marks phase ${n} complete`);
          refuseNamed('provably finished, retired without a flag');
        } else {
          out.untouched.roadmap_live++;
          refuseNamed('in the current roadmap and not complete');
        }
      } else if (archMilestones.length > 1) {
        out.conflicts.push({ type: 'phase', number: n, why: `archived under milestones ${archMilestones.join(' and ')}` });
        refuseNamed('conflicting evidence, see the report');
      } else if (arch.length) {
        const a = arch[0];
        const seen = a.verdict ? `verdict ${a.verdict.summary}` : 'no VERDICT.json';
        change(c, 'retire', 'proof', `archived at ${a.folder} (milestone ${a.milestone}); ${seen}`, { archived_milestone: a.milestone });
        refuseNamed('provably finished, retired without a flag');
      } else if (live.some((l) => l.verdict)) {
        const l = live.find((x) => x.verdict);
        const found = `live folder ${l.folder}, verdict ${l.verdict.summary}`;
        if (nameRetire) {
          resolved.add(`--retire:${n}`);
          change(c, 'retire', 'human', `retired by a human decision (--retire): ${found} (${l.verdict.file})`);
        } else {
          human(c, 'retire', `--retire ${n}`, found, { folder: l.folder, verdict: l.verdict });
          if (nameAbandon) refuse('--abandon', n, 'has a live folder — use --retire');
        }
      } else if (live.length) {
        out.missing.push({ number: n, milestone: c.milestone, name: c.name || '', folder: live[0].folder });
        refuseNamed('live folder without a verdict');
      } else if (nameAbandon) {
        resolved.add(`--abandon:${n}`);
        change(c, 'abandon', 'human', 'abandoned by a human decision (--abandon): no folder anywhere, not in the roadmap', reason ? { reason } : {});
        if (nameRetire) refuse('--retire', n, 'nothing to retire on — use --abandon');
      } else {
        human(c, 'abandon', `--abandon ${n}`, 'no folder anywhere, not in the roadmap');
        if (nameRetire) refuse('--retire', n, 'nothing to retire on — use --abandon');
      }
    } else if (c.type === 'fix') {
      const id = c.id;
      const named = abandonFix.has(id);
      const status = fixStatus.get(id);
      if (status === 'accepted' || status === 'rejected') {
        change(c, 'retire', 'proof', `fixes.json: ${status}`);
        if (named) refuse('--abandon-fix', id, 'provably finished, retired without a flag');
      } else if (status != null) {
        out.untouched.fixes_open++;
        if (fixArchive.has(id)) out.conflicts.push({ type: 'fix', id, why: `fixes.json says ${status} but an archive folder exists` });
        if (named) refuse('--abandon-fix', id, 'has an open record');
      } else if (fixArchive.has(id)) {
        change(c, 'retire', 'proof', `archived at .astrocode/fixes/archive/${id}`);
        if (named) refuse('--abandon-fix', id, 'provably finished, retired without a flag');
      } else {
        const found = `not in fixes.json, no archive folder, ${fixLive.has(id) ? 'a live folder exists' : 'no live folder'}`;
        if (named) {
          resolved.add(`--abandon-fix:${id}`);
          change(c, 'abandon', 'human', `abandoned by a human decision (--abandon-fix): ${found}`, reason ? { reason } : {});
        } else {
          human(c, 'abandon-fix', `--abandon-fix ${id}`, found);
        }
      }
    }
  }

  // A named value no active claim answered: say why, never ignore it.
  const closedWord = (type, key) => {
    const hit = registry.claims.find((c) => c.type === type && keyOf(c) === key && (c.status === 'complete' || c.status === 'abandoned'));
    return hit ? `already ${hit.status}` : null;
  };
  for (const [flag, set, type] of [['--abandon', abandon, 'phase'], ['--retire', retire, 'phase'], ['--abandon-fix', abandonFix, 'fix']]) {
    for (const v of set) {
      if (resolved.has(`${flag}:${v}`)) continue;
      refuse(flag, v, closedWord(type, v) || (type === 'phase' ? `no phase claim ${v}` : `no fix claim ${v}`));
    }
  }

  out.drift = claimDrift({ phases: asList(ev.roadmap) }, registry);

  // The same two steps applyPlan runs, on a copy: what is printed is what would be written.
  const copy = structuredClone(registry);
  applyChanges(copy, out.changes, '', '');
  out.milestones = judgeMilestones(copy, out.current, out.state_milestone);

  const count = (type, action) => out.changes.filter((c) => c.type === type && c.action === action).length;
  out.summary = {
    retire_phases: count('phase', 'retire'),
    retire_fixes: count('fix', 'retire'),
    abandon: out.changes.filter((c) => c.action === 'abandon').length,
    close_milestones: out.milestones.filter((m) => m.action === 'close').length,
    needs_human: out.human.length,
    refused: out.refused.length,
  };
  return out;
}

// --- the orchestrator ---------------------------------------------------------------------------
//
// reconcileRegistry reads, plans, writes ONE transaction, and only then moves the ADRs a human
// named. The order is the safety: an unreachable registry is discovered before anything in the
// working tree can change (the ADR move is a local edit and cannot be undone by a failed push), and
// a mistyped name stops the whole `--apply` before the registry is touched (ADR-029: a typo never
// half-applies). The registry is never read as empty (ADR-042/043) and an unreachable one is never
// answered with `ac registry init`, whose advice would rebuild the team's registry from one disk.
//
// In an `ok:false` report `refused` is the reason CODE ('not-eligible', ...), which shadows the plan's
// `refused` rows; those rows ride along as `not_eligible` so the CLI can still name every value.
//
// A renumber that fails AFTER the registry write does not undo it and does not stop the other
// targets; it is reported, and the CLI exits non-zero for it.
const noResult = () => ({ changed: 0, applied: [], closed: [], skipped: [], kept_open: [], noop: true });

function renumberRow(target, r, dryRun) {
  return {
    target, ok: !!r.ok, dry_run: dryRun,
    from: r.from ?? null, to: r.to ?? null, from_id: r.fromId ?? null, to_id: r.toId ?? null,
    changed: r.changed || [], unattributed: r.unattributed || [], other_side: r.otherSide || 0,
    ...(r.ok ? {} : { error: r.error }),
  };
}

export async function reconcileRegistry({
  root, apply = false, named = {}, renumber = [], remote, branch, retries = 6, now = new Date().toISOString(),
} = {}) {
  remote = remote || registryRemote(root);
  branch = branch || registryBranch(root);
  const where = { remote, branch };

  let read;
  try {
    read = readRegistry(root, { remote, branch });
  } catch {
    read = { available: false, unreachable: true };
  }
  if (!read.available || read.unreachable) {
    if (read.unreachable) {
      return {
        ok: false, refused: 'unreachable', registry: where,
        error: `cannot reach \`${remote}\` to read ${branch} — the registry could not be read, so nothing was changed. `
          + 'Check the network, your credentials or the remote URL, then retry.',
      };
    }
    return { ok: false, refused: 'no-registry', registry: where, error: `this project has no \`${remote}\` remote to read the shared registry from — nothing was changed` };
  }
  if (read.files == null || read.files[REGISTRY_FILE] == null) {
    return { ok: false, refused: 'no-registry', registry: where, error: `${remote}/${branch} holds no ${REGISTRY_FILE} — nothing was changed` };
  }

  const plan = planReconcile(read.registry, collectEvidence(root), named);
  const duplicates = listAdrDuplicates(root);
  const targets = [...new Set(asList(renumber).map(String))];
  const previews = [];
  for (const target of targets) {
    const r = await renumberDecision(root, target, 'next', { dryRun: true });
    previews.push(renumberRow(target, r, true));
    if (!r.ok) plan.refused.push({ flag: '--renumber-adr', value: target, why: r.error });
  }
  plan.summary.refused = plan.refused.length;
  const report = (extra) => ({ registry: where, ...plan, adr: { duplicates, renumber: previews }, ...extra });

  if (!apply) return { ok: true, applied: false, ...report({ result: null }) };
  if (plan.refused.length) {
    return {
      ...report({ result: null }),
      ok: false, refused: 'not-eligible', applied: false, not_eligible: plan.refused,
      error: `${plan.refused.length} named value(s) are not eligible — nothing was changed: `
        + plan.refused.map((r) => `${r.flag} ${r.value} (${r.why})`).join('; '),
    };
  }

  let result;
  if (plan.changes.length || plan.summary.close_milestones) {
    const count = plan.changes.length + plan.summary.close_milestones;
    const res = transact(root, { remote, branch, retries, message: `registry: reconcile (${count} claim(s))` }, (files, identity) => {
      // runs once per retry: everything reported is rebuilt from scratch on each call
      if (files == null || files[REGISTRY_FILE] == null) return { updates: {}, result: { unreadable: true } };
      const fresh = parseRegistry(files[REGISTRY_FILE]);
      const applied = applyPlan(fresh, plan, { now, who: identity.owner });
      return {
        updates: applied.changed > 0 ? { [REGISTRY_FILE]: JSON.stringify(fresh, null, 2) + '\n' } : {},
        result: applied,
      };
    });
    if (!res.ok || !res.result || res.result.unreadable) {
      return {
        ...report({ result: null }),
        ok: false, refused: 'write-failed', applied: false,
        error: !res.ok
          ? `the registry write did not land — ${res.error || 'no registry to write to'} — nothing was changed`
          : 'the registry could not be read at write time — nothing was changed',
      };
    }
    result = { ...res.result, noop: res.result.changed === 0 };
  } else {
    result = noResult();
  }

  const done = [];
  for (const target of targets) {
    done.push(renumberRow(target, await renumberDecision(root, target, 'next'), false));
  }
  return { ok: true, applied: true, ...report({ result, adr: { duplicates, renumber: done } }) };
}
