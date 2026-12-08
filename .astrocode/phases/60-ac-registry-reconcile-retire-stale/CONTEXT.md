<!-- astro-discuss: captured by agent: claude -->
# Phase 60 — `ac registry reconcile`

Origin: the owner, 2026-12-08, relayed by the astrobot session: stale "active" claims stay in the registry for good,
because no command can clear them, and hand-editing the registry is forbidden. Their decisions are below.

## Evidence (astrobot, origin/astro-registry and origin/develop, read 2026-12-08)

- The registry has 402 claims (227 phase, 160 fix, 15 milestone). Two milestone claims are active: 5 ("Isolation") and
  15 (the current one).
- 38 phase claims are active:
  - **15 are archived under another milestone**: 104–110, 116–118, 120, 142, 143, 167, 168. Each claim says
    milestone 5; the folders are in `.astrocode/milestones/14/phases/<n>-*`, with a VERDICT.json. `ac milestone
    complete` for 14 (`markComplete`) retired only claims whose `milestone` was 14, so these stayed active.
  - **3 have live folders outside the roadmap, with a verdict**: 123, 124, 131 (`.astrocode/phases/<n>-*` with a
    VERDICT.json, but not in `roadmap.json` and not archived).
  - **4 have no folder anywhere**: 121, 122, 139 (milestone 5) and 223 (milestone 14).
  - The rest are in the current roadmap. 213–221 are tagged milestone 14 in both the roadmap and the registry, while
    milestone 14 is closed and the roadmap is milestone 15. Phase 222 is 15 on the registry but 14 in the roadmap.
    226–229 were claimed but are missing from the roadmap.
- 21 fix claims are active. Per `.astrocode/fixes.json`, 1 is accepted, 6 rejected and 2 open; 12 are not in
  fixes.json, some of them archived in `.astrocode/fixes/archive/<id>/`.
- ADR collision: these are not registry claims. `adr-claims.json` on the registry has no duplicate numbers. The
  collision is in the repo:
  - `docs/adr/` has two `0264-*.md` files.
  - DECISIONS.md has two `## ADR-0263` and two `## ADR-0264` headings, from two branches (phase 215 claimed 0264
    from a job that could not reach the registry).
  - `adrConsistency` (lib/adr.mjs) already finds this, and `ac decision renumber` (lib/adrrenumber.mjs) already
    moves one decision to a fresh claimed number.
- The next number is `max(every claim of that type) + 1` (`nextNumber`, lib/registry.mjs), so a retired or
  abandoned number is never handed out again. There is no "release" that frees a number.

## Goal

One command makes the registry match what the repo shows. It retires what is provably finished, closes milestones
left open with nothing live, and puts everything it cannot prove in front of a human, with the evidence. The default
run changes nothing; it prints the plan.

## Decisions (owner, 2026-12-08)

1. **Name**: `ac registry reconcile`. A plain run is a dry run that prints the plan. `--apply` writes it. `--json`
   gives the plan as data. (The owner did not pick a name; this was the recommendation.)
2. **Phase claims retired on proof only**: an active phase claim is retired (`status: complete`) when its folder is
   archived under `.astrocode/milestones/<m>/phases/<n>-*` or the roadmap marks it complete/accepted. The claim
   records the milestone it was actually archived under. A phase in the current roadmap that is not complete is
   never touched. The plan states the proof for each claim.
3. **Old milestone claims close** (`status: complete`) when the milestone is not the current one and none of its
   phase claims are still active after this run (counting the human decisions given in the same run). The roadmap
   and phase folders are never modified.
4. **Unproven phase claims are a human decision, never silent.**
   - With no folder anywhere (121, 122, 139, 223), the plan lists them with what was found. They change only when
     named: `--abandon <n,…> [--reason "…"]` sets `status: abandoned`, records the reason and the date, and never
     frees the number.
   - With a live folder outside the roadmap (123, 124, 131), the plan shows the folder and its verdict. They are
     offered for retirement, applied only when named: `--retire <n,…>` sets `status: complete`, recording that a
     human retired them and the verdict seen. (Owner decision 2: offered, on their say-so.)
5. **Fix claims included** (owner decision 1).
   - Retired (`status: complete`) on proof: the fix is accepted or rejected in fixes.json, or archived under
     `.astrocode/fixes/archive/<id>/`.
   - An open fix is left alone.
   - A fix claim with no record anywhere is listed for a human (`--abandon-fix <id,…>`), never dropped silently.
6. **ADR collisions fixed here too** (owner decision 3).
   - The plan lists each duplicated ADR number with both decisions (file, title, branch or commit that added them).
   - The human names which one moves: `--renumber-adr <file|id>`, repeatable. It moves through the existing
     `ac decision renumber` engine, never a second implementation. That edits the working tree (files,
     DECISIONS.md, references), so it is reported for a normal commit.
   - Nothing moves unless named.
7. **Drift is reported, not fixed**: roadmap-vs-registry milestone mismatches (the existing `claimDrift`) and claims
   missing from the roadmap appear in the plan as information only.
8. **Writing**:
   - The registry changes go through the existing `transact` (one commit on the registry branch, normal push, no
     force-push, the usual retries).
   - The whole plan is re-checked inside the transaction against the registry as it is then. A claim that changed
     in the meantime is skipped and named.
   - An unreachable registry refuses `--apply` and changes nothing.
   - Every changed claim gets `reconciled_at` and `reconciled_by` (plus `archived_milestone` / `reason` /
     `evidence` as above); every other field and sibling file is preserved.
9. **Safety**:
   - It is never run against astrobot's real registry during this phase. Tests use a copy of its registry (the
     input that showed the bug), loaded into a throwaway git remote.
   - The owner accepts the phase themselves.
