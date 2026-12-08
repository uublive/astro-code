# Phase 60 — Acceptance (human UAT)

Never run these against a real registry (CONTEXT decision 9). Everything below uses a throwaway copy.

Shared precondition, unless an item says otherwise:
- This branch checked out at `/Users/buu/Development/astro-code`.
- A fresh scenario built with `node tests/fixtures/reconcilescenario.mjs --adr`. It prints two temp paths:
  - `R`: a bare git remote whose `astro-registry` branch holds the copied astrobot registry (402 claims; 38 phase, 21 fix and 2 milestone claims active) plus `adr-claims.json` and `DECISIONS.md`.
  - `P`: a project whose `.astrocode/` matches astrobot's repo on 2026-12-08: roadmap at milestone 15; phases 104–110, 116–118, 120, 142, 143, 167, 168 archived under milestone 14; 123, 124, 131 as live folders with a verdict; 121, 122, 139, 223 with no folder; 226–229 as live folders with no verdict; one fix accepted, one rejected, one only archived, one open, the rest unrecorded; two `docs/adr/0264-*.md` files and two `## ADR-0264` entries in the decisions log.
- `ac` below means `node /Users/buu/Development/astro-code/bin/ac.mjs`, run inside `P`.
- "The registry tip" is `git -C <R> rev-parse astro-registry`.

Items 1–5 run in order on the same scenario; each names the state it starts from.

1. **The user can see what reconcile would do, with the proof for each claim, and nothing changes.**
   - Precondition: the fresh scenario, nothing applied yet.
   - Steps: note the registry tip. Run `ac registry reconcile`, then `ac registry reconcile --json`.
   - Check: the first line gives the counts and says to run again with `--apply`.
   - Check: each of the 15 archived phases is listed for retirement with its folder under `.astrocode/milestones/14/phases/`.
   - Check: 121, 122, 139, 223 are listed as needing a decision (no folder); 123, 124, 131 are offered for retirement with their folder and verdict; the unrecorded fix claims are listed; milestone 5 is shown as staying open, with the claims that hold it.
   - Check: phase 222's milestone mismatch and 226–229 (claimed, missing from the roadmap) appear as information.
   - Check: ADR 0264 is shown as duplicated, with file, title and adding commit for both decisions.
   - Check: the registry tip is the same and `git -C <P> status --porcelain` did not change.

2. **The user can apply the proven part in one commit, and a second run finds nothing left to do.**
   - Precondition: the scenario after item 1 (nothing applied).
   - Steps: run `ac registry reconcile --apply`. Read claim 104 with `git -C <R> show astro-registry:registry.json`.
   - Check: the output leads with what was retired.
   - Check: claim 104 is `complete`, has `archived_milestone: 14`, `reconciled_at`, `reconciled_by`, and still says `milestone: 5`.
   - Check: `git -C <R> log --oneline astro-registry` shows exactly one new commit; `adr-claims.json` and `DECISIONS.md` are unchanged.
   - Check: claims 121–124, 131, 139, 223, the open fix, the unrecorded fixes and milestone 5 are unchanged.
   - Steps: run `ac registry reconcile --apply` again.
   - Check: it says there is nothing to retire or close, and the registry tip does not move.

3. **The user can settle the unproven phase claims by naming them, and the old milestone then closes.**
   - Precondition: the scenario after item 2 (the 15 archived claims retired; 121, 122, 139, 123, 124, 131 still active; milestone 5 active).
   - Steps: run `ac registry reconcile --abandon 121,122,139 --retire 123,124,131 --reason "never started"` and read the plan. Run it again with `--apply`.
   - Check: the dry run shows the six claims as changes "by your decision" and milestone 5 as closing; the registry tip is unchanged after it.
   - Check: after `--apply`, 121, 122, 139 are `abandoned` with the reason; 123, 124, 131 are `complete` with an `evidence` that says a human retired them and the verdict seen; milestone 5 is `complete`; milestone 15 is still `active`; 223 is unchanged.
   - Check: the folders `.astrocode/phases/123-*`, `124-*`, `131-*` and `roadmap.json` are untouched.
   - Steps: run `ac phase add "after reconcile"`.
   - Check: the new phase is numbered 231, not 121.

4. **The user can see fix claims handled the same way.**
   - Precondition: the scenario after item 2 or 3 (the accepted, rejected and archived fix claims already retired by `--apply`).
   - Steps: read the three proven fix claims and the open one in the registry. Pick one fix id from the "needs your decision" list and run `ac registry reconcile --apply --abandon-fix <id>`.
   - Check: the accepted, rejected and archived-only fix claims are `complete`; the open one is unchanged.
   - Check: only the named fix claim is `abandoned`; the other unrecorded ones are unchanged and still listed.

5. **The user can move one of two decisions that share an ADR number, and is told to commit the result.**
   - Precondition: the scenario after item 2 (two `0264-*.md` files still present, working tree as built).
   - Steps: run `ac registry reconcile --renumber-adr docs/adr/<one 0264 file>` (no `--apply`), then the same with `--apply`.
   - Check: without `--apply` nothing under `docs/adr/` or in the decisions log changes.
   - Check: with `--apply` only the named decision gets a new number (file, heading, log entry, its own citations); the other 0264 file is unchanged.
   - Check: the output lists the changed working-tree files and says they need a normal commit.
   - Check: `ac registry reconcile` no longer lists 0264 as duplicated.

6. **The user can make a mistake and nothing is written.**
   - Precondition: a NEW fresh scenario (nothing applied), because the last step breaks the remote.
   - Steps: run `ac registry reconcile --apply --dry-run`, then `ac registry reconcile --apply --abandon 213`, then `ac registry reconcile --apply --abandon 9999`.
   - Check: each exits non-zero; the first names the unknown flag, the second says 213 is in the current roadmap and not complete, the third says there is no such claim; the registry tip is the same after each.
   - Steps: run `git -C <P> remote set-url origin /nonexistent/registry.git`, then `ac registry reconcile --apply --abandon 121`.
   - Check: it exits non-zero, says the registry cannot be reached, does not suggest `ac registry init`, and `git -C <P> status --porcelain` is unchanged.
