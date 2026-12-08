# Phase 60 — `ac registry reconcile` — pre-registered criteria

Registered before any plan exists, from the phase goal, CONTEXT.md (owner decisions 1-9, 2026-12-08) and the canon.
Every criterion is observed by running the command; none is satisfied by a file or a string existing.

## Setup shared by every criterion (scenario S)

Never observe against a real registry (CONTEXT decision 9). Build S fresh under a temp dir (`mktemp -d`) for every
criterion that writes:

- **R** — a bare git repo reached by local path, the only remote. Its registry branch (`astro-registry` unless
  `registry_branch` says otherwise) holds the claims of `tests/fixtures/registry-astrobot-2026-12-08.json` as the
  registry file (`registry.json`), plus sibling files (`adr-claims.json`, `DECISIONS.md`). The fixture has 402
  claims, 61 of them active: 38 phase, 21 fix, 2 milestone (5 and 15).
- **P** — a git project whose `origin` is R, with an `.astrocode/` that reproduces the repo state in CONTEXT.md's
  evidence:
  - the current roadmap (`P/.astrocode/roadmap.json`) is milestone 15;
  - phases 104-110, 116-118, 120, 142, 143, 167, 168 are archived at `P/.astrocode/milestones/14/phases/<n>-*`, each
    with a `VERDICT.json` (their claims say milestone 5);
  - phases 123, 124, 131 have a live folder `P/.astrocode/phases/<n>-*` with a `VERDICT.json`, are not in the
    roadmap and not archived;
  - phases 121, 122, 139, 223 have no folder anywhere and are not in the roadmap;
  - phases 226-229 have a live folder without a verdict and are not in the roadmap;
  - every other active phase claim (213-222, 225, 230) is in the current roadmap and not complete, with 213-222
    tagged milestone 14 in the roadmap.
- **ac** means `node bin/ac.mjs` of this repo (absolute path), run with cwd P.
- **Registry before/after** means the registry file read from R's branch tip
  (`git -C R show <branch>:registry.json`), compared claim by claim as parsed JSON.

### C1 [core] — A run without `--apply` prints the plan and changes nothing, whatever other flags it carries
- **Observe:** In S, record R's registry tip (`git -C R rev-parse <branch>`) and `git -C P status --porcelain`. Run
  `node bin/ac.mjs registry reconcile`, then `node bin/ac.mjs registry reconcile --json`, then
  `node bin/ac.mjs registry reconcile --abandon 121 --retire 123 --abandon-fix <an unrecorded fix id> --renumber-adr <file>`.
  After each: R's tip is the same sha, `git -C P status --porcelain` is unchanged, and the output is a plan that
  names the pending changes (phase 104 to retire, with its proof). The `--json` stdout parses as one JSON document
  (`node -e 'JSON.parse(require("fs").readFileSync(0))'`) and carries the same planned items as the text plan, built
  on the fixture `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** any run without `--apply` moves R's registry tip, edits or creates a tracked or untracked file in P
  (an ADR moved by a dry run counts), prints no plan, or `--json` emits status lines that break parsing or omits
  items the text plan shows.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C2 [core] — `--apply` retires every phase claim whose folder is archived under a milestone, and records the milestone it was really archived under
- **Observe:** In S, run `node bin/ac.mjs registry reconcile --apply`. In the registry after, each of the 15 claims
  104-110, 116-118, 120, 142, 143, 167, 168 has `status: "complete"`, `archived_milestone: 14`, a non-empty
  `reconciled_by` and a `reconciled_at` that parses as a timestamp of this run; its `milestone` field still reads 5
  and every field it had before (`owner`, `branch`, `claimed_at`, `name`, `type`, `number`) is unchanged. The plan
  printed by `node bin/ac.mjs registry reconcile` (and `--json`) before the apply states, for each of the 15, the
  proof it rests on (the archive folder under `.astrocode/milestones/14/phases/`). Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** any of the 15 is still `active`; `archived_milestone` is missing or copies the claim's own
  `milestone` (5) instead of the folder's (14); the claim's `milestone` is overwritten; a pre-existing field is
  dropped; or the plan retires a claim without saying what proves it.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C3 [core] — A current-roadmap phase is retired only when the roadmap marks it complete or accepted; one that is not complete is never touched, even when named
- **Observe:** In S, mark phase 225 complete/accepted in `P/.astrocode/roadmap.json` the way the project records an
  accepted phase, leave 213-222 and 230 not complete. Run `node bin/ac.mjs registry reconcile --apply`: the claim
  for 225 becomes `complete` with `reconciled_at`/`reconciled_by`, and the plan named the roadmap as its proof; the
  claims for 213-222 and 230 are deep-equal to the registry before. Then, on a fresh S, run
  `node bin/ac.mjs registry reconcile --apply --abandon 213 --retire 214`: the claims for 213 and 214 are still
  deep-equal to before, and the output names both as refused or not eligible. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** a not-complete roadmap phase's claim changes in any field (including a stamped `reconciled_at`),
  `--abandon`/`--retire` can retire or abandon a live roadmap phase, or a roadmap-complete phase stays `active`.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C4 [core] — A phase claim with no folder anywhere is listed for a human and changes only when named with `--abandon`, which never frees the number
- **Observe:** In S, the plan from `node bin/ac.mjs registry reconcile` lists 121, 122, 139 and 223 as needing a
  human decision, each with what was found (no folder, not in the roadmap). After
  `node bin/ac.mjs registry reconcile --apply`, all four claims are deep-equal to before. On a fresh S, after
  `node bin/ac.mjs registry reconcile --apply --abandon 121,139 --reason "never started"`: claims 121 and 139 have
  `status: "abandoned"`, `reason: "never started"`, `reconciled_at` (the date) and `reconciled_by`, and are still
  present with their number; 122 and 223 are deep-equal to before. Claiming the next phase number afterwards through
  `ac` (the verb that adds a phase) hands out a number above every existing phase claim (above 230), never 121 or
  139. Input: `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** an unnamed no-folder claim changes or is left out of the plan; a named one is deleted from the
  registry, marked `complete` instead of `abandoned`, or loses its reason or date; or an abandoned number is handed
  out again.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C5 [core] — A phase claim with a live folder outside the roadmap is offered for retirement with its verdict shown, and retired only when named with `--retire`
- **Observe:** In S, the plan from `node bin/ac.mjs registry reconcile` lists 123, 124 and 131 as offered for
  retirement, showing for each the folder path and the verdict read from its `VERDICT.json`. After
  `node bin/ac.mjs registry reconcile --apply`, the three claims are deep-equal to before. On a fresh S, after
  `node bin/ac.mjs registry reconcile --apply --retire 123,131`: claims 123 and 131 have `status: "complete"`,
  `reconciled_at`, `reconciled_by` and an `evidence` that records that a human retired them and the verdict that was
  seen (it matches that folder's `VERDICT.json`); 124 is deep-equal to before. The folders
  `P/.astrocode/phases/123-*`, `124-*`, `131-*` are untouched. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** any of the three is retired without being named (a verdict alone is treated as proof); the plan
  hides the folder or the verdict; a named one is recorded as if proven automatically, with no trace of the human
  decision or of the verdict seen; or a phase folder is moved, edited or deleted.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C6 [core] — An old milestone claim closes exactly when none of its phase claims is still active after the run; the current milestone never closes
- **Observe:** Run A, in S: `node bin/ac.mjs registry reconcile --apply`. Milestone claim 5 is still `active`
  (121, 122, 139, 123, 124 and 131 are milestone-5 phase claims left active), and the plan says what keeps it open.
  Run B, on a fresh S: `node bin/ac.mjs registry reconcile --apply --abandon 121,122,139 --retire 123,124,131`.
  Check the registry after by rule: every milestone claim that was active before is `complete` (with
  `reconciled_at`/`reconciled_by`) if and only if it is not the roadmap's current milestone and no phase claim
  carrying its number is still `active`; with no milestone-5 phase claim left active, milestone 5 is `complete`.
  Milestone 15 is `active` in both runs. In both runs `P/.astrocode/roadmap.json` and every folder under
  `P/.astrocode/phases/` and `P/.astrocode/milestones/` are byte-identical to before. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** milestone 5 closes while one of its phase claims is still active; it stays open in Run B although
  the same run's human decisions cleared its last active claims; the current milestone (15) is closed; or the
  roadmap or a phase folder is modified.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C7 [core] — Fix claims are retired on proof, an open fix is left alone, and a fix claim with no record anywhere is listed and changes only with `--abandon-fix`
- **Observe:** In S, give the fixture's 21 active fix claims these states in P: one accepted in
  `P/.astrocode/fixes.json`, one rejected in it, one absent from it but archived under
  `P/.astrocode/fixes/archive/<id>/`, one open in it, and the rest with no record anywhere. The plan from
  `node bin/ac.mjs registry reconcile` states the proof for the first three and lists every unrecorded one as
  needing a human. After `node bin/ac.mjs registry reconcile --apply`: the accepted, rejected and archived fix
  claims are `complete` with `reconciled_at`/`reconciled_by`; the open one and every unrecorded one are deep-equal
  to before. On a fresh S, after `node bin/ac.mjs registry reconcile --apply --abandon-fix <one unrecorded id>`:
  that claim is `abandoned` with `reconciled_at`/`reconciled_by` and still present; the other unrecorded ones are
  deep-equal to before. `P/.astrocode/fixes.json` and `P/.astrocode/fixes/` are byte-identical throughout. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** fix claims are ignored (only phases are reconciled); an open fix's claim changes; an unrecorded fix
  claim is retired, abandoned or dropped without being named, or is missing from the plan; a rejected or
  archived-only fix stays `active`.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C8 [core] — The plan lists every duplicated ADR number with both decisions, and no decision moves unless it is named
- **Observe:** In S, give P an ADR folder with two `P/docs/adr/0264-*.md` files added by two different commits and a
  `P/DECISIONS.md` (the project's decisions log) with two `## ADR-0264` headings, while R's `adr-claims.json` has no
  duplicate number. The plan from `node bin/ac.mjs registry reconcile` (and `--json`) lists number 0264 as
  duplicated and shows, for each of the two decisions, its file, its title and the branch or commit that added it.
  After `node bin/ac.mjs registry reconcile --apply` with no `--renumber-adr`, `git -C P status --porcelain` shows no
  change under `P/docs/adr/` or to the decisions log, and R's `adr-claims.json` is byte-identical.
- **Fails if:** a duplicated number is missing from the plan; only one of the two decisions is shown, or it is shown
  without file, title or origin; or `--apply` alone renumbers, renames or rewrites any decision.
- **Files:** `bin/ac.mjs`, `lib/`

### C9 [core] — `--renumber-adr` moves exactly the named decision to a freshly claimed number, with the same result `ac decision renumber` gives, and reports the working-tree change for a commit
- **Observe:** Build the C8 scenario twice, identically (S1, S2), each with a third file in P that cites the decision
  to be moved. In S1 run `node bin/ac.mjs registry reconcile --apply --renumber-adr <one of the two 0264 files>`. In
  S2 move the same decision with `node bin/ac.mjs decision renumber`. Then: the working trees of S1 and S2 are
  identical for `docs/adr/`, the decisions log and the citing file (`diff -r`); R's `adr-claims.json` in S1 holds
  the new number as claimed, with no duplicate and every earlier claim intact; the other 0264 decision is
  byte-identical to before; a following `node bin/ac.mjs registry reconcile` in S1 no longer lists 0264 as
  duplicated; and the S1 output names the working-tree files it changed and says they need a normal commit (the
  change is left in the tree, with no force-push anywhere).
- **Fails if:** the result differs from what `ac decision renumber` produces on the same input (a second
  implementation that drifts: a reference left pointing at the old number, a heading not updated, a number taken
  without a registry claim); the unnamed decision moves; a decision named without `--apply` moves; or the
  working-tree edit is made silently, with nothing telling the human to commit it.
- **Files:** `bin/ac.mjs`, `lib/`

### C10 [core] — Drift between the roadmap and the registry is reported in the plan and never fixed
- **Observe:** In S, phase 222 is milestone 15 on the registry and milestone 14 in `P/.astrocode/roadmap.json`, and
  226-229 are claimed but missing from the roadmap. The plan from `node bin/ac.mjs registry reconcile` (and
  `--json`) reports the 222 milestone mismatch with both values and reports 226-229 as claims missing from the
  roadmap, marked as information, not as changes. After `node bin/ac.mjs registry reconcile --apply`, the claims for
  222 and 226-229 are deep-equal to before and `P/.astrocode/roadmap.json` is byte-identical. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** the mismatch or the missing-from-roadmap claims do not appear in the plan; `--apply` rewrites a
  claim's `milestone` to match the roadmap, edits the roadmap, or retires or abandons 226-229 unnamed.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C11 [core] — `--apply` lands as one normal fast-forward commit on the registry branch that preserves everything it did not decide to change
- **Observe:** In S, set `receive.denyNonFastForwards=true` and `receive.denyDeletes=true` on R and record the tip
  T0. Run `node bin/ac.mjs registry reconcile --apply` (no `--renumber-adr`): it succeeds; the new tip T1 has T0 as
  its only parent and `git -C R rev-list --count T0..T1` is 1; `adr-claims.json`, `DECISIONS.md` and every other
  sibling file at T1 are byte-identical to T0 (`git -C R diff --stat T0 T1` shows only the registry file); in the
  registry file, the claim count is still 402, every claim the plan did not list as a change is deep-equal to before
  (all 341 non-active claims included), the top-level `version` is unchanged, and every changed claim keeps all its
  earlier fields and carries `reconciled_at` and `reconciled_by`. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** the push needs a force (it is rejected by R's settings, or T0 is not an ancestor of T1); the write
  is spread over several commits; a sibling file is dropped or altered; a claim is removed, or an untouched claim
  gains or loses a field; a changed claim lacks `reconciled_at` or `reconciled_by`.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C12 [core] — A claim another writer changed between the plan and the write is skipped and named, and the other writer's change survives
- **Observe:** In S, make the first push of the run lose a race: for example a `pre-receive` hook in R that, on its
  first call only, commits another writer's edit to the registry branch (phase claim 104 set to
  `status: "abandoned"`, `reason: "other writer"`) and rejects the push; any equivalent interleaving is fine. Run
  `node bin/ac.mjs registry reconcile --apply`. It ends successfully after its retry; in the registry after, claim
  104 is exactly the other writer's version (`abandoned`, `reason: "other writer"`, no `reconciled_*` added); the
  output names 104 as skipped because it changed; the other 14 archived claims (105-110, 116-118, 120, 142, 143,
  167, 168) are retired as in C2; and the other writer's commit is an ancestor of the final tip. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** the stale plan is written over the other writer's change (104 ends `complete`); the other writer's
  commit is not in the final history; the run gives up instead of retrying, or applies nothing; or 104 is skipped
  without being named.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C13 [core] — With the registry unreachable, `--apply` refuses and changes nothing
- **Observe:** In S (with the C8 ADR duplicate present), point P's registry remote at a path that does not exist.
  Run `node bin/ac.mjs registry reconcile --apply --abandon 121 --renumber-adr <one of the two 0264 files>`: it
  exits non-zero, says the registry cannot be reached, and does not describe it as uninitialised or suggest
  `ac registry init`. `git -C P status --porcelain` is unchanged (no ADR file renamed, no decisions log edit), and
  the original R, checked directly, still has its tip at the same sha.
- **Fails if:** the command exits 0, reports changes as applied, falls back to a local-only write, renumbers the ADR
  in the working tree before discovering the registry is unreachable, or tells the user to run `ac registry init`.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C14 [core] — An unknown or mistyped flag stops the command before anything is written
- **Observe:** In S, run `node bin/ac.mjs registry reconcile --apply --dry-run`, then
  `node bin/ac.mjs registry reconcile --apply --retier 123`, then
  `node bin/ac.mjs registry reconcile --apply --abandon-fixes <id>`. Each exits non-zero and names the unknown flag;
  after each, R's registry tip is the same sha as before and `git -C P status --porcelain` is unchanged. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** an unknown flag is silently dropped and the run applies with the remaining flags (the
  `ac canon push --dry-run` publish of ADR-029), or the error arrives only after the registry commit was pushed.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C15 [edge] — Naming a number that is not an active claim creates and changes nothing, and says so
- **Observe:** In S, run `node bin/ac.mjs registry reconcile --apply --abandon 9999 --retire 1 --abandon-fix <an id no claim has>`
  (9999 has no claim; phase 1 is already `complete`). In the registry after: no claim numbered 9999 exists, the
  claim for phase 1 is deep-equal to before (still `complete`, no `reason`, no `reconciled_*`), no fix claim was
  created, and the output names each of the three as not found or not eligible. Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** a claim is invented for a number nobody claimed, a finished claim is flipped to `abandoned` or
  re-stamped, or the bad names are ignored without a word.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C16 [core] — After `--apply` the registry matches the repo: a second run finds nothing left to do on its own and rewrites nothing
- **Observe:** In S, run `node bin/ac.mjs registry reconcile --apply`, record the registry file, then run
  `node bin/ac.mjs registry reconcile --json`: it lists zero automatic changes (no phase or fix claim to retire, no
  milestone to close) and still lists every unnamed human decision (121, 122, 139, 223; 123, 124, 131; the
  unrecorded fix claims). Run `node bin/ac.mjs registry reconcile --apply` again: the registry file is deep-equal to
  the recorded one (no claim re-stamped with a new `reconciled_at`). Input:
  `tests/fixtures/registry-astrobot-2026-12-08.json`.
- **Fails if:** the second plan still proposes an automatic change the first apply should have made, a claim
  already reconciled is rewritten or re-stamped on the second apply, or the human-decision items disappear from the
  plan without having been decided.
- **Files:** `bin/ac.mjs`, `lib/`, `tests/fixtures/registry-astrobot-2026-12-08.json`

### C17 [core] — The reconcile tests run on the copied astrobot registry in a throwaway remote and can never reach a real one
- **Observe:** Find the test file(s) under `tests/` whose tests drive `registry reconcile`, and run them with every
  non-local git transport disabled: `GIT_ALLOW_PROTOCOL=file node --test <those files>`. All pass, the count of
  tests executed is above zero (skipped and todo excluded), and at least one executed test loads
  `tests/fixtures/registry-astrobot-2026-12-08.json` into a temporary bare remote and asserts the outcome on its
  claims (the 15 archived claims retired, the unproven ones listed). After the run, this repo's own
  `git status --porcelain` and its registry remote-tracking ref are unchanged.
- **Fails if:** no test exercises the command, the tests need a network remote to pass, they only cover hand-made
  two-claim registries and never the fixture that showed the bug, or a test writes to this repo's own registry or
  working tree.
- **Files:** `tests/`, `tests/fixtures/registry-astrobot-2026-12-08.json`, `bin/ac.mjs`, `lib/`
