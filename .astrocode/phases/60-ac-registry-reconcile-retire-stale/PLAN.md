# Phase 60 — Plan: `ac registry reconcile`

Goal: one command makes the shared registry match what the repo shows. It retires phase and fix claims that are provably finished, closes old milestones with nothing live, lists every unproven claim for a human (changed only when named), moves a named duplicate ADR through the existing `ac decision renumber` engine, and reports drift. A plain run is a dry run; `--apply` writes through `transact` (one commit, normal push, never a force-push).

Bar: CRITERIA.md C1–C17. Canon:
- CONTEXT.md decisions 1–9 (owner, 2026-12-08).
- ADR-002 / CONVENTIONS: every registry write goes through `transact`; sibling files preserved; no local fallback.
- ADR-029: unknown flags die before any side effect.
- ADR-042 / ADR-043: an unreadable or unreachable registry is never read as empty, and never answered with `ac registry init`.
- ADR-003: numbers are never reissued (`nextNumber` is max+1 over every claim; nothing here deletes a claim).
- ADR-087: an ADR moves only through `renumberDecision` (`lib/adrrenumber.mjs`); no second implementation.
- ADR-018 / ADR-020.
- CONVENTIONS: `node:` built-ins only, named function exports, no classes, one responsibility per lowercase `lib/` module, sentence-form tests on a real filesystem and real git, `die()` plus the `✓ • ⚠ ⊡` glyphs, `json()` for `--json`.

`ac principles brief --stage plan --by planner` returned "no principles in scope".

Test strategy (ADR-018):
- **t1–t5, t8–t10: test-first inside each task.** The task writes its spec test first, in its own test file, and lands it in the same commit as the implementation. No RED test sits in an earlier wave than its implementation, so every wave boundary is green.
- **t11–t13: test-after, by choice.** They drive the finished CLI end to end against scenario S and depend on t10.
- A test file statically imports only symbols that exist when its own task commits (its own new module, or a dependency's). A test that reaches a NEW export of an EXISTING module (`parseRegistry` in `lib/registry.mjs`) loads it with `await import('../lib/registry.mjs')` inside the async test body.

Tree state at plan time: `.astrocode/state.json` is modified and this folder's `CRITERIA.md` is untracked. Both pre-date execution; no task edits or reverts them.

Safety (decision 9): no task and no test ever runs against astrobot's registry or this repo's own registry. Every test passes through `tests/fixtures/reconcilescenario.mjs` (t5), which builds a bare remote under `tmpdir()` reached by local path.

## Settled design (every task builds to this contract)

### Modules

| Module | Owner | Role |
|---|---|---|
| `lib/claimproof.mjs` | t1 | `collectEvidence(root)`: what the repo shows, as plain data. Filesystem only: no git, no registry. |
| `lib/reconcile.mjs` | t2, then t8 | `planReconcile` and `applyPlan` (pure, t2); `reconcileRegistry` (async orchestrator, t8). |
| `lib/adrdupes.mjs` | t3 | `listAdrDuplicates(root)`: read-only listing of duplicated ADR numbers. |
| `lib/reconcileview.mjs` | t9 | `renderReconcile(report)`: the text plan, as lines. Pure. |
| `bin/ac.mjs` | t10 | the `registry reconcile` verb: flags, dispatch, output. |

### Evidence (`collectEvidence(root)`, t1)

Returns a JSON-able object. Paths are project-relative with `/`.

```
{
  current: 15 | null,          // roadmap.json `milestone` (the roadmap's current milestone)
  state_milestone: 15 | null,  // state.json `active_milestone`
  roadmap:  [ { number, name, milestone, status } ],   // phases of .astrocode/roadmap.json, as recorded
  archived: [ { number, milestone, folder, verdict } ],// one per .astrocode/milestones/<m>/phases/<n>-*
  live:     [ { number, folder, verdict } ],           // one per .astrocode/phases/<n>-*
  fixes:    [ { id, status } ],                        // loadFixes(root).fixes
  fix_archive: [ id ],                                 // folders under .astrocode/fixes/archive/
  fix_live:    [ id ],                                 // other folders under .astrocode/fixes/
}
```

- A phase folder matches on `/^(\d+)-/` and `number = Number(match)`, so `01-x` is phase 1 and `12-x` never matches phase 120. Other entries are ignored.
- A milestone folder counts only when its name is an integer (`milestones/14`). `milestone` is that integer.
- The archive is read from the FOLDERS, not from `milestones/<m>/roadmap.json`: scenario S has no archived roadmap, and `eachLocalPhase` in `lib/registry.mjs` walks roadmaps only.
- `verdict` is `null` when the folder has no `VERDICT.json` (name from `VERDICT_FILE`, `lib/verdict.mjs`), else `{ file, passed: true|false|null, summary }`. `readVerdict` is NOT used: it rejects any shape it does not know, and the summary must record whatever was seen.
  - A boolean `passed` field: `passed` or `failed`.
  - A `criteria` array (the project's shape): passed when no entry is `failed` (or `carried` with `last: 'failed'`); summary `passed (N/M criteria)` or `failed (N/M criteria passed)`.
  - Unparseable: `passed: null`, summary `unreadable`.
  - Any other shape: `passed: null`, summary `present: <first 200 characters of the file, whitespace collapsed>`.
- Never throws: a missing roadmap, state, fixes file or folder gives `null` or `[]`.

### Plan (`planReconcile(registry, evidence, named)`, t2)

`named = { abandon: number[], retire: number[], abandonFix: string[], reason?: string }` (all optional).

Returns:

```
{
  current,
  changes:    [ Change ],     // every claim --apply would write, in registry order
  milestones: [ { number, name, action: 'close'|'keep', why, blockers: number[] } ],  // every ACTIVE milestone claim
  human:      [ Human ],      // active claims that need a decision and were not named
  drift:      [ { number, name, roadmap, registry } ],   // claimDrift({ phases: evidence.roadmap }, registry)
  missing:    [ { number, milestone, name, folder } ],   // claimed, not in the roadmap, live folder, no verdict
  conflicts:  [ { type, number|id, why } ],              // report-only, never changed
  untouched:  { roadmap_live: n, fixes_open: n },
  refused:    [ { flag, value, why } ],                  // named but not eligible
  summary:    { retire_phases, retire_fixes, abandon, close_milestones, needs_human, refused },
}
Change = { type: 'phase'|'fix', number | id, milestone?, name, action: 'retire'|'abandon',
           by: 'proof'|'human', to: 'complete'|'abandoned', proof, set: { … }, was: <deep copy of the claim> }
Human  = { kind: 'abandon'|'retire'|'abandon-fix', type, number | id, milestone?, name, owner, claimed_at,
           feature_branch?, found, folder?, verdict?, flag }      // flag is the text to paste: `--abandon 121`
```

Only claims with `status: 'active'` are ever considered. Each claim OBJECT is classified on its own (a registry may carry two claims under one number).

**An active phase claim** (first rule that matches):
1. Its number is in `evidence.roadmap`:
   - roadmap status `complete` → Change `retire` by proof; `proof: "roadmap.json marks phase <n> complete"`.
   - any other status → untouched, counted in `untouched.roadmap_live`. Naming it is refused: `in the current roadmap and not complete`.
2. Archive folders exist under exactly one milestone → Change `retire` by proof; `set.archived_milestone` is the FOLDER's milestone (never the claim's own `milestone`); `proof` names the folder and its verdict summary (or `no VERDICT.json`). The folder alone is the proof: the milestone that archived it is closed, whatever the verdict says. Naming it is refused: `provably finished, retired without a flag`.
   - Archive folders under two or more milestones → `conflicts`, untouched (`archived under milestones 12 and 14`). Nothing is guessed.
3. A live folder with a verdict → Human `retire` (`found` names the folder and the verdict summary). Named in `retire` → Change `retire` by human. Named in `abandon` → refused: `has a live folder — use --retire`.
4. A live folder without a verdict → `missing`, untouched. Named → refused: `live folder without a verdict`.
5. No folder anywhere → Human `abandon` (`found: "no folder anywhere, not in the roadmap"`). Named in `abandon` → Change `abandon` by human, with `set.reason` when `named.reason` is given. Named in `retire` → refused: `nothing to retire on — use --abandon`.

**An active fix claim:**
1. `fixes.json` status `accepted` or `rejected` → Change `retire` by proof (`fixes.json: accepted`).
2. Any other `fixes.json` status → untouched, counted in `untouched.fixes_open`. If an archive folder also exists, add a `conflicts` row. Named → refused: `has an open record`.
3. Not in `fixes.json`, folder under `fixes/archive/<id>/` → Change `retire` by proof (the folder path).
4. Otherwise → Human `abandon-fix` (`found` says: not in fixes.json, no archive folder, and whether a live folder exists). Named in `abandonFix` → Change `abandon` by human, with `set.reason` when given.

**A named value that matches no active claim** → refused: `no phase claim <n>` / `no fix claim <id>`, or `already complete` / `already abandoned`. A number named in both `abandon` and `retire` → refused for both.

**Fields a Change sets** (`set`, applied with `status: to`):
- every Change: `evidence` (the `proof` text). For `by: 'human'` the text starts `retired by a human decision (--retire)` or `abandoned by a human decision (--abandon)` / `(--abandon-fix)` and, for a retire, carries the folder and the verdict summary seen.
- archive retire: `archived_milestone`.
- abandon with a reason: `reason`. With no `--reason`, no `reason` key is written.
- `reconciled_at` and `reconciled_by` are added by `applyPlan`, not stored in the plan.
- The claim's own `milestone`, `owner`, `branch`, `claimed_at`, `name`, `feature_branch` are never rewritten. No claim is ever deleted.

**Milestones.** For every active milestone claim, evaluated AFTER the Changes are applied to a copy of the registry:
- `number === evidence.current` → keep (`current milestone`).
- `evidence.current == null` → keep (`no roadmap milestone to compare with`).
- `number > evidence.current` → keep (`claimed ahead of the current milestone`). "Old" in decision 3 means a lower number; this guard is what stops a stale checkout, or a milestone claimed ahead with no phases yet, from being closed.
- `number === evidence.state_milestone` → keep (`state.json's active milestone`).
- otherwise `blockers` = the numbers of phase claims with `milestone === number` still `active`. None → `close`. Some → keep, with `why` naming them.
- `planned` milestone claims are never touched. A closed milestone gets `status: 'complete'`, `reconciled_at`, `reconciled_by`, `evidence: "no phase claim of this milestone is still active"`.
- The roadmap, `state.json`, phase folders and fix files are never written.

### Apply (`applyPlan(registry, plan, { now, who })`, t2)

Pure: no filesystem, no git, no clock. It mutates the `registry` object it is given and returns
`{ changed, applied: [ { type, number|id, action } ], closed: [ number ], skipped: [ { type, number|id, action, why } ], kept_open: [ { number, blockers } ] }`.

- For each Change, find a claim of the same type and number/id whose `JSON.stringify` equals `JSON.stringify(change.was)`. Found → set `status`, the `set` fields, `reconciled_at: now`, `reconciled_by: who`. Not found → `skipped`, with `why`: `changed since the plan was made (now <status>)` or `no longer in the registry`.
- Then close milestones: a milestone is closed only when the plan listed it as `close` AND the rule above still holds on this registry after the claim changes. One that no longer qualifies goes to `kept_open`.
- `planReconcile` builds `plan.milestones` by running this same function on a `structuredClone` of the registry, so the printed plan and the write cannot diverge.
- A second run on an already reconciled registry yields no Change and `changed: 0`.

### Orchestrator (`reconcileRegistry`, t8)

```
reconcileRegistry({ root, apply = false, named = {}, renumber = [], remote, branch, retries = 6,
                    now = new Date().toISOString() })
  → Promise<Report>
Report = { ok: true, applied, registry: { remote, branch }, ...plan fields,
           adr: { duplicates: [ … ], renumber: [ … ] }, result: null | ApplyResult & { noop } }
       | { ok: false, refused: 'unreachable'|'no-registry'|'not-eligible'|'write-failed', error, ...plan fields when built }
```

Order, and nothing is skipped:
1. `readRegistry(root, { remote, branch })` (read-only, no transaction).
   - `unreachable` → `{ ok:false, refused:'unreachable' }`. The error says the registry cannot be reached and that nothing was changed. It never says "not initialised" and never mentions `ac registry init`.
   - no repo, no remote, or no `registry.json` on the branch → `{ ok:false, refused:'no-registry' }`.
   - This holds for a dry run too: there is no plan without the registry.
2. `collectEvidence(root)`, `planReconcile(...)`, `listAdrDuplicates(root)`.
3. For each `renumber` target, in order: `await renumberDecision(root, target, 'next', { dryRun: true })`. A refusal becomes a `plan.refused` row (`flag: '--renumber-adr'`, `why` = the engine's error). The preview goes into `adr.renumber` with `dry_run: true`.
4. Not `apply` → return the report with `applied: false`, `result: null`.
5. `apply` and `plan.refused` is not empty → `{ ok:false, refused:'not-eligible' }` with the plan attached. Nothing is written: a mistyped name stops the whole run (the ADR-029 rule: a typo never half-applies).
6. `apply` with at least one Change or `close`: one `transact(root, { remote, branch, retries, message: 'registry: reconcile (<n> claim(s))' }, fn)`.
   - `fn(files, identity)` parses `files[REGISTRY_FILE]` with `parseRegistry`, runs `applyPlan(fresh, plan, { now, who: identity.owner })`, and returns `updates: { [REGISTRY_FILE]: JSON.stringify(fresh, null, 2) + '\n' }` only when `changed > 0`, else `updates: {}` (no commit).
   - `fn` runs once per retry: every result it reports is rebuilt from scratch on each call.
   - `files[REGISTRY_FILE] == null` inside `fn` → write nothing and refuse (`write-failed`: the registry could not be read at write time).
   - `!res.ok` (contention, unreadable base, `source: 'local'`) → `{ ok:false, refused:'write-failed' }`. No local fallback.
   - With no Change and no `close`, `transact` is not called at all (`result.noop: true`).
7. Only after the registry step succeeded: each `renumber` target, in order, `await renumberDecision(root, target, 'next')`. Each result is recorded in `adr.renumber` (`{ target, ok, dry_run: false, from, to, changed, unattributed, other_side, error }`). A failure does not undo the registry write and does not stop the remaining targets; it is reported.
8. `lib/registry.mjs` gains two exports and nothing else changes there: `parseRegistry` and `REGISTRY_FILE`.

### ADR duplicates (`listAdrDuplicates(root)`, t3)

Read-only. Returns `[ { id, number, decisions: [ { file, title, in_log, origin, target, note? } ] } ]`, `[]` when the project has no managed ADR folder.

- Inputs are the ones `ac doctor` uses: `detectAdrDir`, `scanAdrFiles`, the text of `paths(root).decisions`, `parseDecisionEntries`.
- A number shared by two files is taken from `adrConsistency(...)` rows of `kind: 'duplicate'` (the one rule for that; the test pins that every such row's file appears here).
- A number whose folder-width `## ADR-NNNN` heading appears twice in the decisions log with two different titles (`normTitle`) is added, even when fewer than two files carry it.
- A file and the log entry with the same number and title are ONE decision. `file` is `null` for a log-only decision.
- `origin`: for a file, `addingCommit(root, file)` shown as `{ commit: <short sha>, date, subject }` (`git log -1`). For a log-only decision, the commit `blameCommits` gives for its heading line. `{ commit: null, note: 'not committed yet' }` when git has no answer. Git CLI only.
- `target` is what `--renumber-adr` must be given to move exactly this decision: the file path for a decision with a file; the id for a log-only decision when no file carries the number and it is the first such entry; `null` otherwise, with a `note` saying to move the other one.

### CLI (`ac registry reconcile`, t10)

```
ac registry reconcile [--apply] [--json] [--abandon <n,…>] [--retire <n,…>]
                      [--abandon-fix <id,…>] [--reason "…"] [--renumber-adr <file|id>]…
```

- `ALLOWED_FLAGS['registry reconcile'] = ['apply', 'json', 'abandon', 'retire', 'abandon-fix', 'reason', 'renumber-adr']`, and `checkFlags('registry reconcile', flags)` runs before anything is read.
- `parseArgs` keeps only the last value of a repeated flag, so the four list flags are collected from the raw `tail`, in both the `--flag value` and `--flag=value` forms, every occurrence kept. `--abandon`, `--retire` and `--abandon-fix` also split on commas. `--renumber-adr` is repeatable and never split.
- All of these die before the registry is read:
  - a list flag with no value;
  - an `--abandon` / `--retire` value that is not `/^\d+$/`;
  - `--apply` or `--json` carrying a value (a swallowed stray word);
  - `--reason` empty, or given with neither `--abandon` nor `--abandon-fix`;
  - any positional after `reconcile`.
- Exit codes: 0 for a dry run that produced a plan (refused names are shown as `would be refused`); 0 for an apply, skipped claims included; non-zero for any `ok:false` report and for an apply where a renumber failed after the registry write.
- `--json`: stdout is exactly one JSON document, the report. Status lines never go to stdout in this mode. On `ok:false` the report is still printed, then the exit code is non-zero.
- Text mode: `renderReconcile(report)` to stdout. On `ok:false` with a plan, the plan is printed first (its `✖ not eligible` lines included), then `die()` names every refused value on stderr.
- The usage string and the help block (near line 746) gain the verb.

### Text plan (`renderReconcile(report)`, t9)

Returns lines. The first line is the change, with counts; evidence is beneath. Every section is one line per item and is omitted when empty. Nothing is truncated: C2, C4 and C7 need every item named in the text plan, and `--json` carries the same items.

1. Lead line.
   - dry run: `• would retire <a> phase claim(s) and <b> fix claim(s), abandon <c>, close <d> milestone(s); <e> need your decision — run again with --apply`.
   - nothing to do: `• nothing to retire or close — the registry matches the repo` (plus `; <e> need your decision` when any).
   - applied: `✓ retired …, abandoned …, closed … on <branch>` (plus `; <k> skipped` and `; <e> still need your decision` when any). A no-op apply says so.
2. `retire (proof found):` each proof Change: the claim, `→ complete`, its proof (and `archived_milestone` when set).
3. `by your decision:` each human Change, with the reason when given.
4. `milestones:` each `close`, and each `keep` that has blockers, naming them.
5. `needs your decision (nothing changes unless named):` each Human: claim, owner, claim date, what was found, the folder and verdict when present, and the flag to paste.
6. `duplicate ADR numbers (nothing moves unless named):` each number, then each decision on its own line: file (or `DECISIONS.md only`), title, origin, and `--renumber-adr <target>` or the note.
7. `reported, never changed:` each drift row with both milestones; each `missing` claim with its folder; each `conflicts` row.
8. `✖ not eligible:` each `refused` row (flag, value, why).
9. After an apply: `skipped (changed since the plan was made):` each skipped claim; then per renumber `✓ ADR-A → ADR-B`, every working-tree file it changed, lines the engine left for a human, and one line saying these working-tree changes need a normal commit (nothing was committed or pushed for them). A failed renumber prints `✖` with the engine's error and says the registry changes above were applied.

### Scenario S (`tests/fixtures/reconcilescenario.mjs`, t5)

```
export const FIXTURE                       // absolute path of tests/fixtures/registry-astrobot-2026-12-08.json
export const ac = (args, cwd) => spawnSync(process.execPath, [AC, ...args], { cwd, encoding: 'utf8' })
export function buildScenario({ adr = false } = {})
  → { R, P, branch, tip(), registry(), phase(n), fix(id), milestone(n), sibling(name), status(),
      fixes: { accepted, rejected, archived, open, unrecorded: [ ids ] }, verdictOf(n), adr }
export function loseFirstPush(s, edit) → { otherCommit }
```

- `R`: a bare repo under `tmpdir()`, the only remote of `P`, reached by path. Its `astro-registry` branch holds `registry.json` (the fixture text), `adr-claims.json` and `DECISIONS.md`, written with `transact` from `P`.
- `P`: `git init`, a git identity, `initPlanning`, then the state CRITERIA.md describes: roadmap milestone 15; phases 213–222 in the roadmap tagged milestone 14 and 225, 230 tagged 15, all `pending`; archive folders with a `VERDICT.json` for 104–110, 116–118, 120, 142, 143, 167, 168 under `.astrocode/milestones/14/phases/`; live folders with a `VERDICT.json` for 123, 124, 131; live folders without one for 226–229; nothing for 121, 122, 139, 223.
- Fixes: of the fixture's 21 active fix claims, the first is `accepted` in `fixes.json`, the second `rejected`, the third only archived under `.astrocode/fixes/archive/<id>/`, the fourth `open`, the rest unrecorded. The ids are returned in `fixes`.
- `adr: true` adds `docs/adr/` with two `0264-*.md` files added by two different commits (two branches merged with `--no-ff`, as `collision()` in `tests/adr_renumber.test.mjs`), two `## ADR-0264` entries in `.astrocode/DECISIONS.md`, a file that cites the decision to be moved, and an `adr-claims.json` on `R` with a backfill marker and no duplicate number. Two builds give identical file contents.
- `loseFirstPush(s, edit)`: installs a `pre-receive` hook in `R` that, on its first call only, lets another writer land `edit(registry)` on the branch and then rejects the push. Verified on this machine while planning:
  - the other writer's commit is prepared in a second clone; the hook writes a marker file, then runs `env -u GIT_DIR -u GIT_QUARANTINE_PATH -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES git -C <clone> push -q origin HEAD:<branch>`, then `exit 1`;
  - `R` needs `git config core.hooksPath <R>/hooks`: a global `core.hooksPath` (set on the owner's Mac) otherwise hides a bare repo's own hooks and the hook never runs.
- Run directly (`node tests/fixtures/reconcilescenario.mjs [--adr]`), it builds one scenario and prints `P` and `R`, for the human UAT.
- The file name has no `.test.` so `node --test` does not collect it.

## Tasks

### t1 — `lib/claimproof.mjs`: what the repo shows about every phase and fix
- **id:** t1
- **files:** lib/claimproof.mjs, tests/claimproof.test.mjs
- **depends_on:** []

Build `collectEvidence(root)` to the Evidence contract. Tests on a real temp `.astrocode/` (`initPlanning`): archive folders under two milestones are each reported with the folder's milestone; `01-x` is phase 1 and `12-x` is not phase 120; a non-integer milestone folder is ignored; a live folder with and without `VERDICT.json`; each verdict shape gives the pinned `passed` and `summary` (boolean, `criteria` passed and failed, unparseable, unknown shape with its excerpt); fixes come from `fixes.json` with their status, archive and live fix folders are listed apart; a project with no roadmap, no state file and no fixes returns `null`s and empty arrays without throwing.

### t2 — `lib/reconcile.mjs`: the pure plan and the pure apply
- **id:** t2
- **files:** lib/reconcile.mjs, tests/reconcile_plan.test.mjs
- **depends_on:** []

Build `planReconcile` and `applyPlan` to the Plan and Apply contracts. No import of `lib/claimproof.mjs`: evidence arrives as data. Reuse `claimDrift` from `lib/registry.mjs`. The module header says why a claim is matched by its whole recorded content and why milestones are closed only after the claim changes.

Tests load `tests/fixtures/registry-astrobot-2026-12-08.json` and a hand-written evidence object that mirrors scenario S:
- the 15 archived claims become `retire` Changes with `archived_milestone: 14` and a proof naming the folder; their `milestone` stays 5;
- 213–222, 225, 230 yield no Change; 225 marked `complete` in the roadmap is retired with the roadmap as proof;
- 121, 122, 139, 223 are Human `abandon`; 123, 124, 131 are Human `retire` with folder and verdict; 226–229 are `missing`; 222 is in `drift` with both milestones;
- fixes: accepted, rejected and archived-only retire; an open one is untouched; an unrecorded one is Human `abandon-fix`; open plus an archive folder is a `conflicts` row;
- named decisions become Changes with the pinned `evidence` and `reason`; no `reason` key without a reason;
- every refusal in the contract (roadmap-live, provably finished, wrong flag for the state, no such claim, already complete, a number in both lists);
- an archive under two milestones is a `conflicts` row and no Change;
- milestone 5 is `keep` with blockers 121, 122, 123, 124, 131, 139 by default and `close` once those six are named; milestone 15 is never closed; a milestone above the current one, one equal to `state_milestone`, and a `planned` one are kept; with `current: null` nothing closes;
- `applyPlan`: every changed claim keeps all earlier fields and gains `reconciled_at` and `reconciled_by`; untouched claims are deep-equal; the claim count is unchanged; a claim edited between plan and apply is skipped and named while the others apply; a milestone whose blocker was skipped is `kept_open`; applying twice changes nothing the second time.

### t3 — `lib/adrdupes.mjs`: every duplicated ADR number with both decisions
- **id:** t3
- **files:** lib/adrdupes.mjs, tests/adrdupes.test.mjs
- **depends_on:** []

Build `listAdrDuplicates(root)` to its contract. Tests use real git repos shaped like `collision()` in `tests/adr_renumber.test.mjs`: two files under one number give one row with two decisions, each with file, title, the short commit that added it and a `target` equal to its path; every `adrConsistency` `duplicate` row's file appears in the listing; two headings with different titles and one file give a row whose log-only decision has `file: null` and `target: null` with a note; two headings and no file give the id as the first decision's target; an uncommitted file reads `not committed yet`; a project without an ADR folder returns `[]`; nothing in the working tree changes.

### t4 — an `abandoned` claim is closed work everywhere claims are read
- **id:** t4
- **files:** lib/nextstep.mjs, hooks/_astro-team.mjs, tests/status_json.test.mjs, tests/team_phases.test.mjs
- **depends_on:** []

`CLOSED_CLAIM` (`lib/nextstep.mjs`) and `CLOSED` (`hooks/_astro-team.mjs`) list `complete` and `retired`; an `abandoned` claim would show as an open registry-only row in `ac status --json` and in the band. Add `abandoned` to both sets, with a comment naming phase 60. Tests first: a registry-only phase claim with `status: 'abandoned'` is not a row in `ac status --json`, and is not counted among a teammate's open phases.

### t5 — scenario S: the copied astrobot registry in a throwaway remote
- **id:** t5
- **files:** tests/fixtures/reconcilescenario.mjs, tests/reconcile_scenario.test.mjs
- **depends_on:** []

Build the helper to the Scenario S contract. The self-test proves the scenario is the one CRITERIA.md describes: `R` is under `tmpdir()` and is `P`'s only remote; the registry at `R`'s tip has 402 claims, 61 active (38 phase, 21 fix, 2 milestone: 5 and 15); both sibling files are present; every folder group in `P` exists as listed; the five fix states are as returned; with `adr: true` two `0264-*.md` files have different adding commits and the log has two `## ADR-0264` headings; two builds produce identical file contents for `docs/adr/`, the decisions log and the citing file; `loseFirstPush` makes the first `git push` to the branch fail and leaves the other writer's commit as the tip, and the second push succeeds.

### t6 — record the decision
- **id:** t6
- **files:** .astrocode/DECISIONS.md, .astrocode/DECISIONS.in-force.md
- **depends_on:** []

Run ONE `ac decision add "<title>" --why "…" --rejected "…"` from the project root. It claims the ADR number; never pick a number or write an entry by hand. Commit what it wrote.
- Title: `ac registry reconcile` retires a claim only on proof in the repo, changes an unproven claim only when a human names it, and adds the closed claim status `abandoned`, which never frees its number.
- Why, in short: stale `active` claims had no command to clear them (astrobot: 38 phase and 21 fix claims) and hand-editing the registry is forbidden. Pinned by this plan: an archive folder alone is proof; a claim is matched by its whole recorded content and skipped when it changed; `--apply` refuses whole when a named value is not eligible; a milestone closes only when it is below the roadmap's current one and none of its phase claims is still active; drift is reported and never fixed; an ADR moves only through `ac decision renumber`.
- Rejected: retiring on a verdict alone; freeing an abandoned number; applying the eligible names while ignoring a mistyped one; closing any non-current milestone with no active claims (it would close one claimed ahead); a second renumber implementation.

### t7 — MANUAL.md: the reconcile verb
- **id:** t7
- **files:** MANUAL.md
- **depends_on:** []

In the registry section (after "The registry is the single source of truth…"), add a short subsection: what `ac registry reconcile` retires on proof, what it only lists, the five flags, that a plain run changes nothing, that an abandoned number is never handed out again, and that `--renumber-adr` leaves working-tree changes to commit. Change the reference line `ac registry init|show` to include `reconcile`. Lead with what the command changes; keep it under 25 lines.

### t8 — `reconcileRegistry`: read, plan, one transaction, then the named ADR moves
- **id:** t8
- **files:** lib/reconcile.mjs, lib/registry.mjs, tests/reconcile_engine.test.mjs
- **depends_on:** [t1, t2, t3, t5]

Add `reconcileRegistry` to `lib/reconcile.mjs` per the Orchestrator contract and export `parseRegistry` and `REGISTRY_FILE` from `lib/registry.mjs` (additive; no other change there). Do NOT use `markComplete`: it matches on the claim's own milestone, which is the bug this phase repairs.

Tests on `buildScenario()`, calling the engine with `root: s.P`:
- a dry run returns the plan and `R`'s tip and `s.status()` are unchanged, named decisions and a `renumber` target included;
- `apply` lands exactly one commit whose only parent is the old tip; only `registry.json` differs; `adr-claims.json` and `DECISIONS.md` are byte-identical; 402 claims; `version` unchanged;
- a second `apply` returns `result.noop` and the tip does not move;
- with `loseFirstPush` setting claim 104 to `abandoned`, the run succeeds on its retry, 104 is the other writer's version and is in `result.skipped`, the other 14 are retired, and the other writer's commit is an ancestor of the tip;
- with `origin` pointed at a path that does not exist, `apply` returns `refused: 'unreachable'`, the error matches neither `/registry init/` nor `/not initiali[sz]ed/`, and nothing in `P` changes (`adr: true`, a `renumber` target given);
- a not-eligible name under `apply` returns `refused: 'not-eligible'` and the tip does not move;
- with `adr: true`, `apply` plus one `renumber` target moves that decision, the report lists the changed files, and `R`'s `adr-claims.json` holds the new number; without a target nothing under `docs/adr/` changes;
- after `--abandon 121`, `findNameMatches(P, { type: 'phase', name: <claim 121's name> })` no longer returns it (an abandoned claim does not block a new claim of that name).

### t9 — `lib/reconcileview.mjs`: the text plan
- **id:** t9
- **files:** lib/reconcileview.mjs, tests/reconcileview.test.mjs
- **depends_on:** [t2, t3]

Build `renderReconcile(report)` per the Text plan contract. Tests build a real plan with `planReconcile` on the fixture and an S-shaped evidence object, then add `adr` and `result` by hand in the pinned shapes: the first line carries the counts and `run again with --apply`; every Change, Human, drift, `missing`, `conflicts` and `refused` item of the report appears in the text (walk the report and assert each number or id is present, so text and `--json` cannot drift apart); each of the 15 archived claims' lines contains its archive folder; each Human line contains its paste-ready flag; an empty section prints no heading; the applied form names skipped claims, each renumber's changed files and the "commit these" line; an empty plan prints the "matches the repo" line.

### t10 — `ac registry reconcile`: the verb, its flags and its output
- **id:** t10
- **files:** bin/ac.mjs, tests/registry_reconcile.test.mjs
- **depends_on:** [t5, t8, t9]

Wire the verb per the CLI contract: the `ALLOWED_FLAGS` entry with a comment in the file's style ("Phase 60 — … dry run unless `--apply`"), the raw-`tail` list-flag collector next to `flagValues`, the `reconcile` branch in `case 'registry'`, the usage string and the help block.

Tests drive the real CLI on `buildScenario()`:
- C1: `registry reconcile`, `--json`, and `--abandon 121 --retire 123 --abandon-fix <unrecorded id> --renumber-adr <file>` each leave `R`'s tip and `s.status()` unchanged and print a plan that names phase 104 with its archive folder; the `--json` stdout parses as one document and every item it lists is in the text plan;
- C2: `--apply` gives each of the 15 claims `status: complete`, `archived_milestone: 14`, `reconciled_by`, a `reconciled_at` inside the run's time window, `milestone` still 5, every earlier field unchanged;
- C14: `--apply --dry-run`, `--apply --retier 123` and `--apply --abandon-fixes <id>` each exit non-zero, name the flag, and move nothing;
- flags: `--abandon 121 --abandon 139` keeps both; `--abandon=121,139` works; a bare `--abandon`, `--abandon abc`, `--apply foo`, `--reason x` alone and an extra positional each die before the registry tip can move.

### t11 — end to end: claims, milestones, fixes, drift, idempotence (test-after)
- **id:** t11
- **files:** tests/registry_reconcile_claims.test.mjs
- **depends_on:** [t10]

One test per criterion on a fresh `buildScenario()`, through the CLI, asserting on `R`'s registry claim by claim:
- C3: 225 marked `complete` in the roadmap is retired with the roadmap as proof, 213–222 and 230 are deep-equal; `--apply --abandon 213 --retire 214` leaves both deep-equal and names both as not eligible.
- C4: the plan lists 121, 122, 139, 223 with what was found; plain `--apply` leaves them deep-equal; `--apply --abandon 121,139 --reason "never started"` sets `abandoned`, the reason, `reconciled_at`, `reconciled_by`, keeps both claims, leaves 122 and 223 deep-equal; then `ac phase add` hands out 231.
- C5: the plan shows folder and verdict for 123, 124, 131; plain `--apply` leaves them deep-equal; `--retire 123,131` records the human decision and `s.verdictOf(n)` in `evidence`, 124 is deep-equal, the three folders are byte-identical.
- C6: run A keeps milestone 5 open and says which claims hold it; run B (`--abandon 121,122,139 --retire 123,124,131`) closes it; milestone 15 stays `active` in both; `roadmap.json`, `phases/` and `milestones/` are byte-identical.
- C7: the three proven fix claims retire, the open and unrecorded ones are deep-equal, every unrecorded id is in the plan; `--abandon-fix <id>` abandons only that one; `fixes.json` and `fixes/` are byte-identical.
- C10: the plan reports 222 with both milestones and 226–229 as missing from the roadmap; after `--apply` those five claims and `roadmap.json` are unchanged.
- C15: `--apply --abandon 9999 --retire 1 --abandon-fix <unknown id>` creates and changes nothing and names all three.
- C16: after `--apply`, `--json` shows zero Changes and no `close`, still lists every Human item; a second `--apply` leaves the registry deep-equal and the tip unmoved.

A failing test here means a defect in a file t1–t10 own: fix it there in this task and name the file in the commit body (no task in this wave declares those files).

### t12 — end to end: the write itself (test-after)
- **id:** t12
- **files:** tests/registry_reconcile_write.test.mjs
- **depends_on:** [t10]

- C11: with `receive.denyNonFastForwards=true` and `receive.denyDeletes=true` on `R`, `--apply` succeeds; the new tip's only parent is the old one and `rev-list --count` is 1; `git diff --stat` shows only `registry.json`; 402 claims; `version` unchanged; all 341 non-active claims and every claim the plan did not list are deep-equal; every changed claim keeps its fields and has `reconciled_at` and `reconciled_by`.
- C12: `loseFirstPush` sets claim 104 to `{ status: 'abandoned', reason: 'other writer' }`; `--apply` exits 0; 104 is exactly the other writer's version with no `reconciled_*`; the output names 104 as skipped; the other 14 are retired; the other writer's commit is an ancestor of the tip.
- C13: on `buildScenario({ adr: true })`, `git remote set-url origin <missing path>`, then `--apply --abandon 121 --renumber-adr <one 0264 file>` exits non-zero, says the registry cannot be reached, matches neither `/registry init/` nor `/not initiali[sz]ed/`; `s.status()` is unchanged and the original `R` tip is the same sha.
- C17: every `R` these tests touch is under `tmpdir()` and reached by path, and the phase's test files pass with every other transport off: `GIT_ALLOW_PROTOCOL=file node --test tests/registry_reconcile*.test.mjs tests/reconcile_*.test.mjs` (run it once in this task and fix whatever needs a non-local remote).

Same rule as t11 for a defect found here.

### t13 — end to end: duplicate ADRs (test-after)
- **id:** t13
- **files:** tests/registry_reconcile_adr.test.mjs
- **depends_on:** [t10]

On `buildScenario({ adr: true })`:
- C8: the plan and `--json` list 0264 as duplicated and show file, title and adding commit for both decisions; `--apply` with no `--renumber-adr` leaves `git status --porcelain` unchanged under `docs/adr/` and for the decisions log, and `R`'s `adr-claims.json` byte-identical; a dry run WITH `--renumber-adr` moves nothing.
- C9: build S1 and S2. In S1 `registry reconcile --apply --renumber-adr <file>`; in S2 `decision renumber <file> next`. `docs/adr/`, the decisions log and the citing file are identical between the two; S1's `adr-claims.json` on `R` holds the new number once and every earlier claim; the other 0264 file is byte-identical to before; a following `registry reconcile` in S1 no longer lists 0264; the S1 output names each changed working-tree file and says they need a commit.

Same rule as t11 for a defect found here.

## Waves

1. t1, t2, t3, t4, t5, t6, t7 (no dependencies, disjoint files).
2. t8, t9.
3. t10.
4. t11, t12, t13.

`lib/reconcile.mjs` is touched by t2 then t8 (serialized). `bin/ac.mjs` and `lib/registry.mjs` each have one owner. No task deletes or renames a symbol; every change is additive, so every wave boundary loads and the suite stays green.

Run a task's tests with `node scripts/test.mjs tests/<file>` (it scopes `TMPDIR`).

## Deferred (not tasks)

- Checking each unproven claim's feature branch on the remote (`git ls-remote`) and flagging "branch still exists". The plan shows owner, claim date and tie instead.
- An archived roadmap entry with no folder as proof of a finished phase.
- Refusing the ADR step on uncommitted decision files: `ac decision renumber` does not, and C9 requires the same result.
- Fixing drift or rewriting a claim's `milestone` (decision 7: reported only).
- A hint in `ac status` / `ac doctor` pointing at reconcile, a slash command, README / ARCHITECTURE / CHANGELOG entries.
- Shortening long plan sections in text mode.
- Running it on astrobot's real registry: the owner does that after accepting (decision 9).
