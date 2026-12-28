# Phase 61 — Plan: lean workflow mode (opt-in per project)

Goal: a project can switch on a leaner workflow in its own config (one independent verification, at most one remediation and one narrow re-check per phase, then only serious criteria block and every other unmet criterion becomes a tracked fix; a risk level per phase; one Opus builder; the full suite only at milestone close), and `ac stats` reports what a run cost in both modes. A project that does not opt in behaves exactly as today.

Bar: CRITERIA.md C1–C18. Canon:
- CONTEXT.md D1–D6 and ADR-098 (lean amends ADR-079 and ADR-090 for lean projects only).
- ADR-021: a plan-blind agent writes the criteria first; the verifier never reads the plan.
- ADR-017 / ADR-041: one stamped commit per task; a task with no stamp fails the run.
- ADR-033 / ADR-074: who signed is declared; a human-only verb refuses `--agent`.
- ADR-089 file mapping (`lib/impact.mjs`), ADR-094 fast mode and the milestone full check: reused, nothing added.
- ADR-067: on a local-model session no agent gets a model.
- ADR-008: a workflow script runs no git and no shell; clerk agents run `ac`.
- ADR-018 / ADR-020.
- CONVENTIONS: `node:` built-ins only, named function exports, lowercase single-word `lib/` modules, lock-guarded state writes, sentence-form tests on a real filesystem and real git, `die()` and the `✓ • ⚠ ⊡` glyphs, `json()` for `--json`, workflow scripts without semicolons, comments that say why.

`ac principles brief --stage plan --by planner` returned "no principles in scope".

Test strategy (ADR-018):
- **Test-first inside each task.** Every task that adds behaviour writes its spec test first, in its own test file, and lands it in the same commit as the code. No RED test sits in an earlier wave than its implementation, so every wave boundary is green.
- **t1 and t21 are test-only, by choice** (they pin behaviour that must NOT change). t21 is test-after and depends on the finished CLI. t23 is a test fixture with its own test.
- A test file statically imports only symbols that exist when its own task commits. A test that reaches a NEW export of an EXISTING module (`lib/config.mjs`, `lib/fixes.mjs`, `lib/roadmap.mjs`, `lib/verdict.mjs`, `lib/defer.mjs`, `lib/milestone.mjs`, `lib/nextstep.mjs`, `lib/stats.mjs`) loads it with `await import('../lib/x.mjs')` inside the async test body.

Working rules for every task:
- Work on `feature/lean-workflow-mode` in `/Users/buu/Development/astro-code`. No worktree, clone or copy of the repository.
- The installed astro-code is shared with other sessions: never run the installer, `ac install` or `ac update`. Run this repo's CLI as `node bin/ac.mjs`. Tests build scratch projects under `tmpdir()` and never touch this repo's `.astrocode/` or its registry.
- Tree state at plan time: `.astrocode/state.json` is modified and this folder's `CRITERIA.md` is untracked. No task edits or reverts them.

## Plain-project guard rails (C1, C2): they bind every task

1. `workflows/execute-phase.mjs` and `workflows/plan-phase.mjs` are not edited. The lean flow is its own script.
2. Nothing under `agents/` or `hooks/` is edited. Under `templates/` only the new `templates/lean.md` is added; `templates/config.json` gets no key. `ac init` seeds nothing new.
3. In `bin/ac.mjs` and `lib/`: no existing output line, usage string, error message, JSON key or exit code changes. `ac help` gains new lines only. Every new read, write, key and line is behind `leanMode(root)`, or behind data only a lean run can create (a fix with `lean_from`, a fix with status `dropped`, a verdict with a `lean` key). `ac stats` is the one exception (C1 allows it).
4. Every block added to a file under `commands/` sits between the markers `<!-- lean:start -->` and `<!-- lean:end -->`, starts with the words `**Lean project only**`, and names the check (`ac config get workflow.mode` prints `"lean"`) and what a plain project does (skip the block). Each reporting slot in it states a bound (`tests/commands.test.mjs`). Outside the markers a command file is byte-identical to what it was.
5. A new verb used in a plain project refuses in one line and changes nothing: `ac phase risk`, `ac verdict reopen` and `ac verdict remediate` name `workflow.mode`; `ac fix drop` refuses any fix the lean limit did not open.

## Settled design (every task builds to this contract)

### Modules

| Module | Owner | Role |
|---|---|---|
| `lib/config.mjs` | t2 | `workflowMode`, `leanMode`; lean forces `verify.full_suite` to `milestone`. |
| `lib/lean.mjs` (new) | t3 | The lean rules as pure functions plus the label anchor reader. Imports `lib/impact.mjs`, `lib/git.mjs`, `lib/paths.mjs` only. It must NOT import `lib/verdict.mjs` (verdict imports it). |
| `lib/fixes.mjs` | t4 | the `lean_from` link, `leanFixes`, `findLeanFix`, `dropFix`, the status guards. |
| `lib/prices.mjs` (new) | t5 | dated price table, model id normalisation, cost of one usage record. |
| `templates/lean.md` (new) | t6 | the one description of the lean flow that every command points to. |
| `workflows/lean-phase.mjs` (new) | t7, then t11 | the lean flow: criteria, one builder, verify (risky) or short check (small). |
| `lib/roadmap.mjs` | t8 | `setPhaseRisk`, `proposePhaseRisk`, `claimLeanRemediation`, `addLeanReopen`. |
| `lib/milestone.mjs` | t9 | the close gate for open points. |
| `lib/stats.mjs` | t10 | runs, phases, roles, models, times, verify figures, cost. |
| `lib/verdict.mjs` | t13, then t15 | lean branch in `planReverify`, `recordVerdict`, `verifiedGate`; `leanOf` reader. |
| `lib/statsview.mjs` (new) | t14 | the text report, as lines. Pure. |
| `lib/defer.mjs` | t15 | `openLeanPoints`: unmet non-serious criteria into fixes. |
| `lib/nextstep.mjs` | t16 | `open_points` and `lean_blocked` in `ac status --json`. |
| `bin/ac.mjs` | t17 → t18 → t19 → t20 | verbs and output, one area per task. |

### 1. The opt-in (C3)

- Key: `workflow.mode` in the PROJECT's `.astrocode/config.json`. On: `ac config set workflow.mode lean`. Off: `ac config unset workflow.mode`.
- `workflowMode(root, warnings = [])` returns `'lean'` or `'default'`. Absent or `"default"` is `'default'`. Any other value is `'default'` plus the warning `workflow.mode "<raw>" is not lean or default — using the default workflow`. Same shape as `verifyFullSuite`.
- `leanMode(root)` is `workflowMode(root) === 'lean'`. It reads `loadConfig(root)` only: never `~/.astro/config.json`, never `withUserRoleDefaults`.
- It is unrelated to `lean_execution`: neither reads the other.
- In lean, `verifyFullSuite(root, warnings)` always returns `'milestone'`. When the project set `phase` it also pushes `verify.full_suite "phase" is ignored in lean mode — the full suite runs once, at milestone close`. Outside lean the function is unchanged.

### 2. The seriousness label (C5, C8)

- Syntax: one body line per criterion, `- **Serious:** no` (not serious) or `- **Serious:** yes — <privacy | money | data loss | security | main feature>`. It is a body line on purpose: `[suite]` and `[mutation]` must sit directly after the id and `[edge]` must be the last heading tag, so a new heading tag would break one of them.
- `notSeriousIds(text)` (uses `criterionBlocks`): an id is not serious only when its block has EXACTLY ONE line matching `/^[ \t]*(?:[-*][ \t]*)?\*\*Serious:?\*\*:?[ \t]*(.*)$/im` and that value, trimmed, is exactly `no`. Everything else is serious: no line, `yes`, `No`, `no.`, `no (minor)`, two `Serious` lines. `[edge]` plays no part.
- Anchor, `seriousAnchor(root, slug, current)` returns `{ text }` or `{ error }`:
  - a commit added the phase's `PLAN.md` (the same `git log --diff-filter=A` lookup as `deferReference`): the anchor is `CRITERIA.md` in that commit's FIRST PARENT. Not present there (it was added together with the plan, or later) gives `{ text: '' }`: nothing was pre-registered, so every criterion is serious. This differs from `deferReference` on purpose: in lean the builder writes the plan, so labels committed WITH the plan do not count.
  - no commit added `PLAN.md`: the `HEAD` blob of `CRITERIA.md`, else `current` (the same leniency `deferReference` has before a plan exists).
  - git failure: `{ error }`; the caller treats every criterion as serious and reports the error.
- `seriousOf({ ids, anchorText, currentText, raised })` returns `{ serious, changed }`:
  - `serious` = every id except those not serious in the ANCHOR, plus every id in `raised`;
  - `changed` = ids that read not serious now but not in the anchor. They stay serious and are named in a message.
  - An id added after the anchor is serious. A removed id is ignored, as today.
- Verifier raise: a result criterion may carry `serious: true`. The entry is saved with `serious: true` and the mark is sticky for the phase, carried by every later record (cheap ones included), like the `suite` mark. `serious: false` never lowers anything: it is ignored with a warning that names the id. Outside lean the key is dropped as today.

### 3. Counting and steps (C4)

- Verifier runs = lines of the phase's `VERDICTS.jsonl` with `stage !== 'cheap'`, whatever mode the project was in when they were recorded. Cheap lines never count. `leanRuns(entries)` returns `{ runs, quickFails, first, latest }` (`first` and `latest` are the first and the latest verifier line).
- `LEAN_VERIFY_LIMIT = 2`. The limit of a phase is `2 + (ph.lean?.reopens?.length ?? 0)`.
- `leanStep({ runs, limit })`: `0 → 'verify'`, `1 → 'recheck'`, `2..limit-1 → 'reverify'` (only after a human reopen), `>= limit → 'none'`.
- Integrity, lean only: when `VERDICT.json` exists and the history file is missing, has a damaged line, or its highest `run` is below the verdict's `run`, both plan and record refuse with `the verdict history is missing or damaged — a lean phase cannot count its runs; restore VERDICTS.jsonl from git`.
- Turning the opt-in off and on, re-planning, a new commit or a new session change nothing: the count is the committed history.

### 4. The re-check floor (C9)

`recheckFloor({ ids, failed, changed, paths, suite })` returns `{ floor, why, carry }`:
- `changed` is `git diff --name-only <first.commit> HEAD -- . ':(exclude).astrocode'`. `null` (the commit is not an ancestor of `HEAD`, or git failed) puts EVERY id in the floor. So does a `CRITERIA.md` whose hash differs from the first run's `criteria_sha`.
- floor = ids that failed in the first run (`why`: `unmet in run <n>`), plus ids whose `criterionPaths` entry touches a changed file (`named file changed: <file>`), plus ids that name no file (`names no files`).
- suite ids are left out of floor and carry: fast mode carries them to the milestone full check as today.
- carry = every other id, each `{ id, from: { run: first.run, commit: first.commit } }`.

### 5. `ac verdict plan` in lean

Same keys as today plus `lean: { runs, limit, step, remediation: 'available' | 'spent' }`.
- step `verify` / `reverify`: `mode: 'full'`, `reason: 'lean: verify <k> of <limit> — every criterion observed'`.
- step `recheck`: `mode: 'targeted'`, `first` = the failed ids, `floor`, `why`, `carry`, `base` = the first run's `{ run, commit }`, `range` = `<first.commit>..HEAD`. `--full` widens it to `full`.
- step `none`: `mode: 'refused'`, `reason` = the limit message below, `lean.state` and `lean.blocking` from the saved verdict. The CLI prints it and exits 1.
- Limit message (one text, used by plan and record): `lean verify limit reached: phase <N> has <runs> of <limit> verifier runs (one verification, one re-check) — nothing was started or recorded.` followed by the next step for the saved state: blocked → `Serious unmet: <ids>. A human decides: fix it and run \`ac verdict reopen <N> --reason "…"\` for one full re-check, or defer an [edge] criterion with \`ac verdict defer\`.`; open points or passed → `Run \`ac phase verify <N>\`.`

### 6. `ac verdict record` in lean (C4, C5, C6, C8, C9)

A cheap-stage result is recorded exactly as today (never counted), and carries the `serious` marks forward. For any other result, inside the lock and before anything is written:
- integrity check, then `runs >= limit` throws the limit message;
- step `verify` or `reverify`: `mode` must be `full` and no item may be `carried: true`, else it throws `a first verify is always full — observe every criterion` (C9, last case);
- step `recheck`: `mode` must be `targeted` or `full`; `narrowed` throws and points to `ac verdict plan`. In a `targeted` result a floor id that is carried or not reported throws `<ids> must be observed in the re-check (<why>)`; a carry whose `from` is not the first run throws; an id outside the floor that is not reported is carried. A carried entry is saved as `{ status: 'carried', evidence: 'carried', last: 'passed', from: { run, commit } }`, the shape `carriedOf` already reads;
- fast evidence: when the result would otherwise end `passed` or `open-points`, targeted tests exist and no receipt covers the graded commit, it throws `targeted tests were not run on <sha> — run \`ac verdict cheap <N>\` first`. A missing receipt never burns a run. A RED receipt is a real failure and is recorded.

Outcome, `leanOutcome({ entries, serious, testsRed })`:
- step `verify`: `passed` when everything is met, else `failed` (the remediation and the re-check come next). Nothing else changes for this run.
- step `recheck` or `reverify`: `unmet` = entries with status `failed`. `blocking` = unmet ∩ serious. State is `blocked` when `blocking` is non-empty or the targeted tests are red; else `open-points` when `unmet` is non-empty; else `passed`.
- Saved on the verdict: `lean: { run: <k>, limit, step, state, blocking, first: { run, commit } }`. The history line gets `lean: { run: <k>, state }`. `passed` is true only for state `passed`.
- State `open-points`, after the lock: `openLeanPoints(root, slug)` (t15) opens one fix per unmet id, sets `fix_id` and `open_point: true` on those entries (their status STAYS `failed`), sets `lean.open_points: [{ id, fix_id }]`, and commits `VERDICT.json` and `fixes.json` as `chore(verdict): phase <NN> run <k> — <n> open points`. No fix is opened in state `blocked`, for any id.
- Output adds `lean: { run, limit, step, state, blocking, open_points, label_changes, raised, verifiable }` (`verifiable` is true for `passed` and `open-points`). The CLI prints on stderr: one `⚠ <id>: its Serious label changed after the plan was committed — still serious` per changed label, one `⚠ <id>: a verifier cannot lower seriousness — still serious` per ignored `serious: false`, then `• verified with <n> open points: C3 → <fix>, C4 → <fix>` or `✖ serious unmet after the re-check: <ids> — the phase waits for the human`. Exit code as today (0 for a recorded verdict).

### 7. The verified gate in lean (C5, C6, C8)

`verifiedGate` takes the lean branch only when `leanMode(root)` and the verdict's `lean.step` is `recheck` or `reverify`. The checks shared with today stay (cheap stage, fast evidence, `criteria_sha`, ancestor, code unchanged since the verdict). Then, re-derived from disk and never trusted from the file:
- the history holds at least 2 verifier lines;
- every `failed` entry is not serious (fresh `seriousAnchor` + sticky marks) and names a fix that exists with `lean_from` equal to this phase and criterion. A serious one refuses with `serious criteria unmet after the lean re-check: <ids> — the phase waits for the human (fix it and run \`ac verdict reopen <N> --reason "…"\`, or defer an [edge] criterion with \`ac verdict defer\`)`;
- every `carried` entry cites the first run and is outside the floor computed now;
- a `deferred` entry goes through the existing ADR-090 check, unchanged.

A lean verdict read with the opt-in off has `failed` entries, so today's rules refuse it by construction. `canDefer` is not edited.

### 8. Human exits and the remediation claim

- `ac verdict defer`: unchanged (ADR-090).
- `ac verdict reopen <phase> --reason "<why>" [--by name]`: human only; `--agent` and `--witnessed` are refused before anything is read, like `verdict defer`. Allowed when lean is on and `runs >= limit`. `addLeanReopen` appends `{ at, by, reason, after_run }` to `ph.lean.reopens`. It grants ONE more FULL verifier run and no remediation.
- `ac verdict remediate <phase> [--json]`: claims the phase's single automated remediation. `claimLeanRemediation` succeeds when lean is on, there is exactly 1 verifier run, it failed, and `ph.lean.remediation` is unset; it writes `{ at, after_run: 1 }` and the CLI exits 0. Otherwise exit 1 with the reason and nothing written. The workflow calls it BEFORE it spawns the remediation.

### 9. Fixes, drop and the milestone (C6, C7)

- Link: `lean_from: { phase, criterion, run, commit }`, kept apart from `deferred_from` like `fullcheck_from`, so `deferredFixes`, the `Deferred:` line and ADR-090's gate never list a machine-opened fix. Title `open point: phase <NN> <id> — <claim>`; `repro` as `deferCriteria` builds it (failing command and output).
- `leanFixes(root, { phases })`: fixes with `lean_from` that are neither `accepted` nor `dropped`. `findLeanFix(root, { phase, criterion })`: the open one for that key, or null (opening is idempotent).
- `dropFix(root, ref, { by, reason, now })`: only a fix with `lean_from`; `reason` required. Sets `status: 'dropped'`, `dropped_at`, `dropped_by`, `dropped_kind: 'human'`, `drop_reason`, and archives the fix folder as `acceptFix` does. `dropped` is NOT added to `FIX_STATUSES` (its error text must not change); `openFixes` also leaves out `dropped`.
- `setFixStatus` refuses `accepted` for a fix with `lean_from` (`use \`ac fix accept\`, which records who signed`) and refuses any change to a dropped fix.
- `ac fix drop <id> --reason "…" [--by name]`: `--agent` and `--witnessed` refused before anything is read. `ac fix accept` is unchanged and is the "fixed" path.
- `completeMilestone`: after the deferred check and before `fullCheckGate`, refuse while `leanFixes(root, { phases: mine })` is non-empty: `<n> open point(s) of milestone <m> are still open — refusing to close it:` then `  <fix id>  (phase <NN> <criterion>)` per fix, then `  fix and accept each (ac fix accept <id>), or a human drops it (ac fix drop <id> --reason "…") — --force does not bypass this`.

### 10. Risk level (C10)

- `RISK_LEVELS = ['small', 'risky']`, `DEFAULT_RISK = 'risky'` applied at the read site. `validateRisk(level)` throws on anything else. `riskOf(ph)` is `'small'` only when `ph.risk === 'small' && ph.risk_kind === 'human'`, else `'risky'`.
- `setPhaseRisk(root, slug, level, { by, now })` writes `risk`, `risk_by`, `risk_kind: 'human'`, `risk_at`. `proposePhaseRisk(root, slug, level, { by, now })` writes only `risk_proposed: { level, by, at }`, which is never read as the level.
- `ac phase risk <n>` prints the effective level. `ac phase risk <n> <level> [--by name]` is the human-confirmed write. `ac phase risk <n> <level> --agent <name>` records the proposal only and prints `• proposed <level> by agent <name> — not confirmed, the phase stays <effective>`.

### 11. Where it shows (lean only; every key and line absent otherwise)

- `ac phase show`: `risk` (effective), `risk_confirmed: { level, by, at }` when a human confirmed, `lean: { runs, limit, state, blocking, waits_for: 'human' }` (from `leanOf`), `open_points: [{ id, criterion, title, status }]` (from `leanFixes`). `carried` is the existing key.
- `ac verdict show`: `open points: C3 → <fix>, C4 → <fix>` or `blocked — serious unmet: <ids> (waits for the human)`; `--json` adds `lean` and `open_points`.
- `ac phase verify`: after its success line, `• verified with <n> open points: C3 → <fix>, C4 → <fix> — they block milestone close until fixed or dropped`.
- `ac phase accept`: after its success line, `• <n> open points stay open: C3 → <fix>, C4 → <fix>`.
- `ac status`: `Open points: <n> — <fix> (<NN> C3), <fix> (<NN> C4)  — \`ac fix list\`` and, per blocked phase, `Waiting:   phase <NN> waits for the human — serious unmet after the lean re-check: <ids>`.
- `ac status --json`: `open_points: [{ id, title, status, phase, criterion }]` and `lean_blocked: [{ number, slug, blocking }]`.
- `ac fix list`: a fix with `lean_from` gets `  · open point of <NN> <criterion>`.

### 12. The lean workflow, `workflows/lean-phase.mjs` (C4, C11–C14)

`meta.name` is `astro-lean-phase`. Args: `{ root, phase, goal, models, reasoning, risk, effort }`. `effort` is accepted and ignored: the limit is fixed, at every level. Workflow scripts cannot import, so the prompt constants it shares with `execute-phase.mjs` (`OBEY`, the destructive-git ban, the stamp rules, `VERIFY_SCHEMA`, the verifier contract in its fast-mode wording, the clerk prompts) are copied. No `parallel()` call and no `isolation`.

Models: `onSessionModel` as in the other scripts (any `inherit` → no model and no effort for anyone). Otherwise the builder and the remediation run on `models.builder || 'opus'` (never `models.executor`), the criteria author on `models.planner`, the verifier and the short check on `models.verifier || 'opus'`, clerks on `models.discover || models.executor`.

Agent calls, by label:

| Label | Agent type | What |
|---|---|---|
| `lean:discover` | `astro-executor` | Mechanical. Is `CRITERIA.md` committed, does `PLAN.md` exist, and for each task in it, does a `(phase NN <id>)` stamp exist. Returns `{ criteriaCommitted, planned, tasks: [{ id, title, done }] }`. |
| (criteria author) | `astro-criteria-author` | `risky` only, and only when `criteriaCommitted` is false. The plan-phase criteria prompt (plan-blind, must not read PLAN.md, re-registration rule) plus the `Serious:` line of §2 on every criterion and the five serious kinds. |
| `criteria:commit` | `astro-executor` | Mechanical. Commits `CRITERIA.md` ALONE, unchanged, before the builder starts. |
| `lean:build` | `astro-executor` | The one builder. Not planned: write `PLAN.md` (the task shape `/astro-execute` reads) and `ACCEPTANCE.md`, commit them with no stamp, then build every task. Planned: do not re-plan; build ONLY the tasks named (those not `done`). Always: one atomic commit per task ending `(phase NN <id>)`, never squash, derive `committed` by the stamp grep; `CRITERIA.md` is read-only and is the bar (`risky`); never edit `CRITERIA.md`; run only the targeted tests, never the full suite. Returns `{ tasks: [ids], committed: [ids], summary }`. Skipped when every task is `done`. |
| `stamp-audit` | `astro-executor` | The existing audit prompt over the tasks that were not `done`. Any `missing` ends the run as a failure (`stoppedReason: 'unstamped'`), with no verify. |
| `verdict:plan` | `astro-executor` | `ac verdict plan <slug> --json`. A missing, invalid or `refused` answer STOPS the run: no verifier, no remediation. |
| `verify:cheap` | `astro-executor` | `ac verdict cheap <slug> --json` (the targeted test step of a `risky` phase). Its unmet ids are given to the verifier as already-observed failures; the verifier still runs. |
| (verifier) | `astro-verifier` | Run 1: every criterion, plan-blind, told not to read PLAN.md, never the full suite, may set `serious: true`. Re-check: observe exactly the plan's `floor`, carry the rest citing the run and commit, never continue to a full run. |
| `verdict:record` | `astro-executor` | `ac verdict record`. `recorded: false` STOPS the run (`stoppedReason: 'verdict-not-saved'`). Returns the `lean` object too. |
| `lean:remediate-claim` | `astro-executor` | `ac verdict remediate <slug> --json`. A refusal means no remediation. |
| `lean:remediate` | `astro-executor` | The one remediation, scoped to the unmet criteria and the verifier's evidence. No commit (`HEAD` unchanged) stops the run before the re-check is spent (`stoppedReason: 'no-progress'`). |
| `testgate` | `astro-executor` | `small` only: run the command `ac suite targeted <slug> --json` names and report `ranSuite`, `passed`, `testsRun`. |
| `lean:check` | `astro-verifier` | `small` only: ONE short check. Pick the two or three most important observable outcomes of the goal and CONTEXT.md, check only those, do not read PLAN.md, run no suite. Returns `{ passed, criteria: [2–3 items], summary }`. |

Order for `risky`: discover → criteria author → `criteria:commit` → `lean:build` → `stamp-audit` → `verdict:plan` → `verify:cheap` → verifier → `verdict:record`; on a FAIL: `lean:remediate-claim` → `lean:remediate` → `verdict:plan` → `verify:cheap` → verifier (re-check) → `verdict:record`. At most two verifier calls and one remediation call in a run, whatever the replies.

Order for `small`: discover → `lean:build` → `stamp-audit` → `testgate` → `lean:check`. No criteria author, no verdict clerk, no remediation. A failed check or red tests stop for the human.

Return: `{ phase, risk, tasks, committed, skipped, stoppedReason, verdict, check, lean }`.

### 13. Stats (C15–C17)

Sources (Claude Code's own files, so parse defensively and show what is missing):
- a run is one `<transcripts>/<session>/workflows/wf_*.json`: `runId`, `workflowName`, `args.phase`, `startTime`, `durationMs`, and `workflowProgress[]` items of `type: 'workflow_agent'` with `agentId`, `label`, `agentType`, `model`, `startedAt`, `durationMs`;
- an agent's usage is `<session>/subagents/workflows/<runId>/agent-<agentId>.jsonl` (model from `message.model`; one count per `message.id`, last line wins, as today) and `agent-<agentId>.meta.json` (`agentType`, `description` = the label);
- verify figures come from `VERDICTS.jsonl` in `.astrocode/phases/<slug>/` or `.astrocode/milestones/*/phases/<slug>/`.

Rules:
- Wall time of a run is its `durationMs` (absent: the union of its agents' intervals). Wall time of a phase is the union of its runs' intervals. Agent time is the SUM of the agents' own `durationMs` (absent: the transcript's first to last timestamp), so it exceeds wall time when agents overlap.
- Role, by label first, then agent type: `verdict:*`, `verify:cheap`, `stamp-audit`, `testgate*`, `lean:discover`, `criteria:commit`, `lean:remediate-claim` → `clerk`; `lean:build` → `builder`; `exec:*` and heal runs → `executor`; remediation labels → `remediation`; integrate and teardown → `integrator`; `research:*`, `Explore`, `astro-researcher` → `researcher`; `astro-verifier` → `verifier`; `astro-criteria-author` → `criteria`; `astro-planner` → `planner`; an agent in the `Discover` workflow phase → `discover`; anything else → `other`. The executor checks the real labels in `execute-phase.mjs` and keeps the map in one table.
- Tokens are kept in five classes: `input`, `cache_write_5m`, `cache_write_1h`, `cache_read`, `output`. The cache write split comes from `usage.cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`; when the split is missing the whole `cache_creation_input_tokens` is priced at the 5m rate and a note says so.
- Usage outside any recorded run (the main session, Agent-tool subagents, interrupted runs) goes to one `unattributed` bucket with roles `orchestrator` and `subagent`. It is in the grand total and in no run or phase.
- Verify figures: verify runs = history lines with `stage !== 'cheap'`; failed quick checks = lines with `stage === 'cheap'` and `passed === false`; first-verify result = `PASS` or `FAIL` of the first verifier line. A run gets the lines whose `at` falls inside its window. A `small` lean phase writes no `VERDICTS.jsonl`: its short check is read from the run file's own `result.check` (`wf_*.json` keeps the script's return value) and counts as ONE verify run, with first-verify `PASS` or `FAIL` from the phase's earliest such run, and is marked `short_check: true` (text: `short check`) so it is never mistaken for a full verification. Without this the comparison would show no verify result for a small phase.

Prices (`lib/prices.mjs`), USD per million tokens, source `https://platform.claude.com/docs/en/about-claude/pricing`, fetched 2026-12-28. The executor re-reads that page before committing and uses the page when it differs, with the date it read it:

| row id | input | cache write 5m | cache write 1h | cache read | output |
|---|---|---|---|---|---|
| `claude-fable-5-2` | 8 | 10 | 16 | 0.20 | 40 |
| `claude-opus-5-6`, `claude-opus-5-5` | 4 | 5 | 8 | 0.20 | 20 |
| `claude-sonnet-5-6`, `claude-sonnet-5-5` | 2 | 2.50 | 4 | 0.10 | 10 |
| `claude-haiku-5-5` (prompt up to 100k) | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| `claude-haiku-5-5>100k` (prompt over 100k) | 0.50 | 0.625 | 1 | 0.05 | 2.50 |
| `claude-haiku-4-5` | 1 | 1.25 | 2 | 0.10 | 5 |

- `normalizeModel(id)` strips a trailing `[…]` suffix (`[1m]`) and a trailing `-YYYYMMDD`, then matches EXACTLY. An unknown or newer id has no row: it is never priced as an older model.
- The Haiku 5.5 tier is decided per deduped message on `input + cache read + cache write`. Its two tiers are two rows, so tokens are bucketed per ROW and a cost can be recomputed from the printed figures.
- A message with `speed` other than `standard` or with `inference_geo: 'us'` is reported as unpriced with that reason. A `usage.iterations[]` entry whose `type` is not `message` is counted in a note as not counted.
- An unpriced model keeps its tokens in every table, has `cost: null`, is listed under `unpriced`, and every total that includes it carries `complete: false` and prints `incomplete — no known price for <model>`. Never 0.

Output, the same shape in a lean and in a plain project:
- `--json`: today's keys stay, plus `dirs`, `runs[]`, `phases[]`, `roles`, `models`, `unattributed`, `prices`, `notes`. Each run and each phase has `wallMs`, `agentMs`, `byModel` (five classes + `cost` per row), `byRole` (five classes + `total` + `cost`), `cost`, `complete`, `unpriced`, `verify: { runs, quick_check_fails, first }`. A run also has `id`, `workflow`, `phase`, `startedAt`; a phase has `phase` and `runs` (ids).
- text: today's summary lines, then a `Phases:` section and a `Runs:` section (one header line per item with wall time, agent time, cost, verify runs, failed quick checks, first verify; then one indented line per model row and per role), then `Unattributed:`, then the price table with source and date, then the notes. `--by role` puts a project-wide table by role first; `--by phase` nests each phase's runs under it. Every form prints all four dimensions for every run and every phase. Any other `--by` value dies.
- `--config-dir <a,b>` reads several Claude config dirs (default: the current one). The first line names every transcript dir read and any that does not exist.

## Tasks

### t1 — Golden recording of the two plain workflows
- **id:** t1
- **files:** tests/plain_workflows_golden.test.mjs
- **depends_on:** []

Test-only, written first. Drive `workflows/plan-phase.mjs` and `workflows/execute-phase.mjs` with recording stand-ins (the `AsyncFunction` harness of `tests/verify_fast_workflow.test.mjs`) and the args a plain project produces: a passing run, a run whose verifier fails, and each effort level (`light`, `standard`, `deep`). For each scenario build the recording (agent type, model, label, full prompt, order, `log` lines) and compare its SHA-256 with a constant in the test. Generate the constants from the scripts as they are at `git merge-base HEAD main` (extract with `git archive` into `tmpdir()`, never a checkout here), and confirm the same constants match the scripts at HEAD. The test header says how to regenerate a constant and that a change to it must be deliberate. Aims at C2 and C18 (opt-out).

### t2 — The per-project opt-in in `lib/config.mjs`
- **id:** t2
- **files:** lib/config.mjs, tests/config_workflow_mode.test.mjs
- **depends_on:** []

`workflowMode`, `leanMode` and the lean branch of `verifyFullSuite`, per §1. Tests on a scratch project (new exports through `await import`): absent key is `default` with no warning; `lean` is lean; a bad value (`Lean`, `true`, `1`) is `default` with the warning; the key in a temp `HOME`'s `~/.astro/config.json` alone leaves the project plain; `lean_execution` true or false changes neither reader, and `leanExecutionEnabled` is unchanged by `workflow.mode`; `ac config set workflow.mode lean` then `ac config unset workflow.mode` flips it; in lean `verifyFullSuite` is `milestone` even with `verify.full_suite: "phase"` and warns; outside lean `verifyFullSuite` returns exactly what it did. Aims at C3, C14.

### t3 — `lib/lean.mjs`: the lean rules as pure functions
- **id:** t3
- **files:** lib/lean.mjs, tests/lean.test.mjs
- **depends_on:** []

Exports per §2, §3, §4, §6 and §10: `LEAN_VERIFY_LIMIT`, `RISK_LEVELS`, `DEFAULT_RISK`, `validateRisk`, `riskOf`, `notSeriousIds`, `seriousAnchor`, `seriousOf`, `leanRuns`, `leanStep`, `recheckFloor`, `leanOutcome`. The module header says why each rule exists (the 268-phase evidence of CONTEXT.md, the label anchor trap, the fragile counter).

Table tests:
- labels: exact `no` only; absent, `yes`, `No`, `no.`, two lines, and `[edge]` alone are all serious;
- anchor on a real scratch repo: CRITERIA.md committed and then PLAN.md gives the parent's text; a label changed in the SAME commit that adds PLAN.md does not count; CRITERIA.md first added with PLAN.md gives `''`; no PLAN.md commit gives the `HEAD` blob, then the working text;
- `seriousOf`: a later relabel lands in `changed` and stays serious; a raised id is serious; an id added after the anchor is serious;
- `leanRuns` / `leanStep`: cheap lines never count; 0, 1, 2 runs; a reopen raises the limit and gives `reverify`;
- `recheckFloor`: the C9 case (CA failed, CB file changed, CD no file, CC carried from run 1); `changed: null` puts every id in the floor; suite ids are in neither list;
- `leanOutcome`: step `verify` passed and failed; re-check with a serious unmet id is `blocked`; a serious id first unmet at the re-check is `blocked`; only non-serious unmet is `open-points`; nothing unmet is `passed`; red tests are `blocked`;
- `riskOf`: unset, `small` with `risk_kind: 'human'`, `small` without it, `risk_proposed` only.

Aims at C4, C5, C8, C9, C10.

### t4 — Fix register: the lean link, the readers and the human drop
- **id:** t4
- **files:** lib/fixes.mjs, tests/fixes_lean.test.mjs
- **depends_on:** []

Per §9: `addFix({ leanFrom })`, `leanFixes`, `findLeanFix`, `dropFix`, `openFixes` leaving out `dropped`, the two `setFixStatus` refusals. Tests (new exports through `await import`): a lean fix is listed by `leanFixes` and NOT by `deferredFixes` or `fullCheckFixes`; `findLeanFix` returns the open one and null after accept or drop; `dropFix` needs a reason, refuses a fix without `lean_from`, records who and why, archives the folder; a dropped or accepted fix leaves `leanFixes` and `openFixes`; `setFixStatus(…, 'accepted')` on a lean fix is refused and on any other fix works as before; `FIX_STATUSES` and the `validateFixStatus` error text are unchanged. Aims at C6, C7, C1.

### t5 — `lib/prices.mjs`: the price table and the cost of one usage record
- **id:** t5
- **files:** lib/prices.mjs, tests/prices.test.mjs
- **depends_on:** []

Per §13: `PRICES` (`source`, `fetched`, `unit`, `rows`), `normalizeModel`, `priceRow(model, usage)` (row or null with a reason), `costOf(classes, row)`, `classesOf(usage)` (the five classes and whether the write split was assumed). Tests: `claude-opus-5-5[1m]` and `claude-haiku-4-5-20251001` normalise and price; bare `opus`, `claude-opus-9-9` and `claude-sonnet-5-7` have no row; each class is priced at its own rate, cache read per model (never a flat fraction of input); the 5m and 1h write rates differ; Haiku 5.5 switches row past 100k prompt tokens; `speed: 'fast'` and `inference_geo: 'us'` are unpriced with a reason; a missing split is priced at 5m and flagged; a non-`message` iteration is reported. Aims at C16.

### t6 — `templates/lean.md`: the one description of the lean flow
- **id:** t6
- **files:** templates/lean.md, tests/lean_spec.test.mjs
- **depends_on:** []

One file every command points to (the `challenge.md` / `principle-capture.md` precedent), read through `$(ac path templates)/lean.md`. Sections:
- **When this applies**: only when `ac config get workflow.mode` prints `"lean"`; how to turn it on and off; that it is not `lean_execution`.
- **Risk level** (discuss): the agent proposes `small` or `risky` with one line of why; the human confirms; the confirmed level is recorded with `ac phase risk <n> <level>`, an unconfirmed proposal with `--agent <name>`. Login or security, money, personal data, deletion, or any unclear case is ALWAYS `risky`; a phase touching one of them never ends as `small`.
- **Run** (plan and execute): there is no separate plan step; resolve the level with `ac phase risk <n>`; a `small` phase that already has a `CRITERIA.md` runs as `risky` (say so in one line); the `Workflow` call for `lean-phase.mjs` with its args (`models` from `ac config get models`, passed unchanged, `inherit` included); how to read the result (`unstamped`, `verdict-not-saved`, `no-progress`, `blocked`, `open-points`, passed) with a line budget for each report; then `ac phase verify <n>` only when `lean.verifiable` (risky) or the check passed (small). Fallback tiers without the Workflow tool: the same agents one after another with the Agent tool, or inline, never in parallel.
- **Criteria**: the `Serious:` line of §2, the five serious kinds, unlabelled means serious, a label changed after the plan is ignored.
- **Verify by hand**: `ac verdict plan <n> --json` first; exit 1 means the limit: relay its message in one line and spawn no verifier; a re-check observes the `floor` and carries the rest; then `ac verdict record` and `ac phase verify`.
- **After the limit**: what `blocked` and `N open points` mean, the two human exits (`ac verdict reopen`, `ac verdict defer`), `ac fix accept` and `ac fix drop`, and that open points block `ac milestone complete`.
- **Suite**: no lean step runs the full suite; it runs once, in the milestone full check.

The test asserts the file states each rule above (the four always-risky areas and "unclear", propose then confirm, the limit numbers, the exact label line, no full suite), that every reporting slot states a bound, and that `ac init` on a scratch project copies nothing named `lean` into `.astrocode/` and writes no `workflow` key. Aims at C10, C6, C14, C1.

### t7 — `workflows/lean-phase.mjs`: the risky flow
- **id:** t7
- **files:** workflows/lean-phase.mjs, tests/lean_workflow.test.mjs
- **depends_on:** []

The script per §12 for `risk: 'risky'` (any value other than `small` is `risky`). Workflow style: no semicolons, small scalar args, no shadowing of a hook name (`tests/workflows.test.mjs` walks every script). The header says why lean is a separate script (plain prompts stay byte-identical) and that its shared prompt text is a copy.

Tests drive the script with recording stand-ins and scripted replies:
- fresh risky run under each shipped profile (the maps of `profileModels('max' | 'balanced' | 'fast')` from `lib/models.mjs`): order is criteria author (prompt forbids reading the plan) → one `lean:build` call with model `opus` and CRITERIA.md as the read-only bar → a verifier with agent type `astro-verifier` told not to read PLAN.md; no researcher, no planner, no `parallel` call, no `isolation` option;
- an `inherit` models map: no call carries a model or an effort;
- a config with `executor: 'sonnet'` still builds on `opus`;
- a verifier that always fails, at `light`, `standard` and `deep`: at most two verifier calls and exactly one `lean:remediate` call; the remediation claim precedes it; the second verifier prompt names the floor and the carries and does not continue to a full run;
- `verdict:plan` answering `refused`: no verifier and no remediation call; an invalid plan answer: the same;
- `verdict:record` answering `recorded: false`: the run stops, no remediation;
- a refused remediation claim: no `lean:remediate` call;
- four tasks, none done: the builder prompt requires one commit per task with the `(phase NN <id>)` stamp and forbids squashing; t1 and t2 reported `done`: the builder prompt names t3 and t4 only and says not to re-plan; the builder reports all four but `stamp-audit` returns `missing: ['t4']`: the result is a failure and no verifier ran;
- no prompt of any call directs a full-suite run (`ac suite run`, "full suite" as an instruction); builder and verifier name the targeted tests.

Aims at C4, C12, C13, C14.

### t23 — Scenario builder for lean and plain scratch projects
- **id:** t23
- **files:** tests/fixtures/leanscenario.mjs, tests/leanscenario.test.mjs
- **depends_on:** []

One builder for every end-to-end test and for the human UAT (the `tests/fixtures/reconcilescenario.mjs` precedent). It runs in wave 1; the id is only a label. `buildLeanScenario({ plain = false, criteria, tasks })` creates a project under `tmpdir()` the way `tests/defer_cli.test.mjs` does (`git init`, `ac init` through this repo's `bin/ac.mjs`, one milestone, one phase), commits a `CRITERIA.md` and then, in a second commit, a `PLAN.md`, and sets `workflow.mode lean` unless `plain`. The default `CRITERIA.md` has C1 `Serious: yes`, C2 with no label, C3 and C4 `Serious: no`, each naming one file (`c1.txt` … `c4.txt`), plus C5 that names no file. It returns `{ root, slug, ac(args), record(result), commitFile(path, text) }`. Run as a script (`node tests/fixtures/leanscenario.mjs [--plain]`) it prints the project path and ready-to-paste `ac verdict record` lines for a first FAIL and for a re-check (both observe every criterion in mode `full`, so they are valid whatever was committed in between; the unmet ids are an argument, default C3 and C4). It uses only verbs that exist today, so it is green on its own. Its test builds both variants and asserts: the opt-in key is present in one and absent in the other; `CRITERIA.md` is committed before `PLAN.md`; nothing was written outside `tmpdir()`. Aims at C18 and the UAT.

### t8 — Roadmap entry: risk level, remediation claim, reopen
- **id:** t8
- **files:** lib/roadmap.mjs, tests/roadmap_lean.test.mjs
- **depends_on:** [t3]

`setPhaseRisk`, `proposePhaseRisk`, `claimLeanRemediation`, `addLeanReopen` per §8 and §10, each under the lock like `setPhaseEffort` (static import of `validateRisk` from `lib/lean.mjs`). The claim and the reopen take the facts they need (`runs`, `firstFailed`, `limit`) as arguments, so this module does not read the verdict history. Tests (new exports through `await import`): an invalid level throws and writes nothing; the human path stores level, who and when; the proposal path leaves `riskOf` at `risky`; the remediation claim succeeds once and is refused the second time, with 0 or 2 runs, and when the first run passed; a reopen needs a reason and is refused below the limit; a roadmap with none of these fields renders the same `ROADMAP.md` as before. Aims at C4, C10.

### t9 — Milestone close refuses while an open point is open
- **id:** t9
- **files:** lib/milestone.mjs, tests/milestone_lean.test.mjs
- **depends_on:** [t4]

The refusal of §9 in `completeMilestone`, placed after the deferred check and before `fullCheckGate`. Tests on a scratch project: two open lean fixes of the closing milestone's phase refuse with both ids named and nothing moved; accepting one and dropping the other removes that refusal; a lean fix of a phase in another milestone does not block; a project with no lean fix closes exactly as before. Aims at C7.

### t10 — `lib/stats.mjs`: runs, phases, roles, models, times, verify figures, cost
- **id:** t10
- **files:** lib/stats.mjs, tests/stats_runs.test.mjs
- **depends_on:** [t5]

Extend `collectStats(root, { since, session, configDirs })` per §13. Every key it returns today keeps its meaning and value (`tests/stats.test.mjs` and `tests/fix_stats_dedupe_subagents.test.mjs` stay green). The dedupe rule (one count per `message.id`, last line wins) is unchanged.

Tests build a fixture under a redirected `CLAUDE_CONFIG_DIR`, as `tests/stats.test.mjs` does: two phases, two runs in one of them, two models, three roles, known token counts per record, two agents whose intervals overlap, one main-session record, and a `VERDICTS.jsonl` per phase. They assert, for a lean and for a plain scratch project:
- every per-run and per-phase figure equals the fixture's value;
- per-model, per-role and per-phase totals agree with each other and with the grand total minus `unattributed`;
- agent time is the sum of the agents' durations and exceeds wall time for the overlapping pair; phase wall time is the union of its runs;
- a role is taken from the label before the agent type (a `verdict:record` clerk running as `astro-executor` is `clerk`, not `executor`);
- costs equal the price rows times the five classes; a model with no price has `cost: null`, appears in `unpriced`, and makes its run, its phase and the grand total `complete: false` while its tokens stay in every table;
- verify figures: a history of FAIL, three failed cheap lines, PASS reads 2 verify runs, 3 failed quick checks, first `FAIL`; a single PASS reads 1, 0, `PASS`; each line is attributed to the run whose window holds its `at`;
- a `small` lean phase with no `VERDICTS.jsonl` and two runs whose `result.check.passed` is false then true reads 2 verify runs, 0 failed quick checks, first `FAIL`, `short_check: true`; a run whose result has no `check` adds none;
- a missing `workflows/` folder, a `wf_*.json` that does not parse and an agent with no transcript degrade to notes, never a throw;
- two config dirs are both read and both named in `dirs`.

Aims at C15, C16, C17.

### t11 — `workflows/lean-phase.mjs`: the small flow
- **id:** t11
- **files:** workflows/lean-phase.mjs, tests/lean_workflow_small.test.mjs
- **depends_on:** [t7]

The `risk: 'small'` branch per §12. Tests: the recording holds `lean:discover`, one `lean:build`, `stamp-audit`, one `testgate` call and exactly one `lean:check` call whose agent type is `astro-verifier` (not the builder) and whose prompt limits it to two or three criteria; no criteria author, no `verdict:*` clerk, no verifier run of the whole bar, no remediation; no prompt directs a full-suite run; red targeted tests or a failed check end with `stoppedReason` set and `check.passed` false; an unknown `risk` value runs the risky flow; the returned `check` always carries a boolean `passed` when the check or the test gate ran (`ac stats` reads it, §13), and is null when neither did. Aims at C11, C14.

### t12 — The lean block in the six loop commands
- **id:** t12
- **files:** commands/astro-discuss.md, commands/astro-plan.md, commands/astro-execute.md, commands/astro-verify.md, commands/astro-accept.md, commands/astro-status.md, tests/lean_commands.test.mjs
- **depends_on:** [t6]

One added block per command, each built to guard rail 4, each pointing to a section of `$(ac path templates)/lean.md` and never restating its rules. No existing line is changed or moved.
- `astro-discuss.md`: propose the risk level and record the human's confirmation (section Risk level), before the brief is saved.
- `astro-plan.md`: placed before step 1: a lean project has no separate plan step; say so in one line and follow section Run.
- `astro-execute.md`: placed before step 1: section Run replaces step 1's PLAN.md check and step 4's fan-out; the other steps stay as written.
- `astro-verify.md`: placed before the first step that runs a check: section Verify by hand.
- `astro-accept.md`: a step after 2c: when `ac phase show <slug> --json` has an `open_points` key, state `N open points` and list each in one line (`<criterion> → <fix id> — <title>`) before the walkthrough, and say they block `ac milestone complete` until fixed or dropped; relay the `open points` line `ac phase accept` prints in one line.
- `astro-status.md`: repeat an `Open points:` and a `Waiting:` line in one line each; say nothing when neither is printed.

Tests (no git at test time): every command has exactly one marked block, it starts with `**Lean project only**` and names the config check, and each reporting slot in it states a bound; with the marked block removed, each file's SHA-256 equals a constant in the test, generated from the file as it is at `git merge-base HEAD main` (read with `git show`, never a checkout), so a change outside the markers turns the test red; no other file under `commands/` contains a lean marker; `tests/commands.test.mjs` stays green. The test header says how to regenerate a constant. Aims at C2, C6, C10.

### t13 — Verdict engine: the limit, the lean plan and the narrow re-check
- **id:** t13
- **files:** lib/verdict.mjs, tests/verdict_lean_limit.test.mjs
- **depends_on:** [t2, t3, t8, t23]

The lean branch at the top of `planReverify` and `recordVerdict` per §3, §5 and the refusal half of §6 (integrity, limit, first verify full, re-check floor and carries, the missing-receipt throw). `chooseMode`, `canDefer` and every non-lean path are untouched. In this task a re-check whose observed ids all pass ends `passed`; a re-check with an unmet id is saved with `passed: false` and `lean.state: 'blocked'` (fail closed until t15 adds the labels).

Tests on scratch projects from `buildLeanScenario` (t23), with real git (new exports through `await import`):
- a full FAIL, then a re-check, then a third record is refused naming the limit, with `VERDICT.json`, `VERDICTS.jsonl` and `git status` unchanged; still refused after a new commit; `planReverify` at the limit returns `mode: 'refused'`;
- cheap-stage records between the runs do not count;
- the C9 case: the plan lists floor CA, CB, CD and carry CC; a result carrying CA, CB or CD throws and writes nothing; a result observing the three and carrying CC is accepted, and `carriedOf` returns CC with run 1 and its commit;
- a first run with one carried criterion throws; a first run in mode `narrowed` or `targeted` throws;
- a deleted or damaged `VERDICTS.jsonl` beside an existing `VERDICT.json` refuses plan and record;
- a reopen (through `addLeanReopen`) allows exactly one more run, which must be full;
- the opt-in switched off and on again does not reset the count;
- a plain project: four FAIL records in a row are accepted, and the record output, `VERDICT.json` and the history lines have no `lean` key.

Aims at C4, C9, C1.

### t14 — `lib/statsview.mjs`: the text report
- **id:** t14
- **files:** lib/statsview.mjs, tests/statsview.test.mjs
- **depends_on:** [t10]

`renderStats(stats, { by, since, session })` returns the lines of §13's text form. Pure: no filesystem. Tests feed a hand-built stats object: the default form, `--by role` and `--by phase` each print wall time, agent time, a line per model row and a line per role for EVERY run and EVERY phase; the price table is printed with its source and date; recomputing each printed cost from the printed prices and printed token classes matches within rounding; an unpriced model is named and each total that includes it prints `incomplete`; verify runs, failed quick checks and the first-verify result are separate figures; an empty `runs` list prints one line saying no workflow run was recorded and still prints the summary. Aims at C15, C16, C17.

### t15 — Verdict engine: seriousness, open points and the lean gate
- **id:** t15
- **files:** lib/verdict.mjs, lib/defer.mjs, tests/verdict_lean_outcome.test.mjs
- **depends_on:** [t13, t4]

Scratch projects come from `buildLeanScenario` (t23, reached through t13).

The outcome half of §6 (labels at the anchor, the sticky raise, `leanOutcome`, the `lean` object, the stderr facts returned in `out.lean`), `openLeanPoints` in `lib/defer.mjs` (the `deferCriteria` steps: validate, `addFix` outside the lock, rewrite `VERDICT.json` under the lock after checking the run did not move, one commit; idempotent through `findLeanFix`), the lean branch of `verifiedGate` per §7, and `leanOf(root, slug)` returning `{ runs, limit, step, state, blocking, open_points }` or null. `recordVerdict` calls `openLeanPoints` through `await import('./defer.mjs')` after its lock is released (`lib/defer.mjs` imports this module).

Tests on scratch projects with real git (CRITERIA.md committed, then PLAN.md, unless the case says otherwise):
- C5 A: an unlabelled criterion unmet at both runs: not verified, the gate names it, no fix opened;
- C5 B: a labelled-serious criterion that passed run 1 and is unmet only at the re-check: blocked;
- C5 C: an `[edge]` criterion with no label unmet at both: blocked, no fix;
- C6: two `Serious: no` criteria unmet at the re-check, the rest passing: `verifiedGate` is ok with no human step; exactly two new fixes, each with `lean_from` naming its criterion and a `repro` holding the failing command and output; the saved entries are `failed` with `fix_id` and `open_point`, never `passed`; recording is not repeated by calling `openLeanPoints` twice;
- C8 A: a label edited to `no` after the plan commit: ignored, reported in `label_changes`, blocked; C8 B: `serious: true` on a not-serious criterion left unmet: blocked, and the mark survives a later cheap record; C8 C: `serious: false` on a serious unmet criterion: still blocked, reported;
- a hand-edited `VERDICT.json` that marks a serious criterion as an open point, or names a fix that does not exist, is refused by the gate;
- the same lean verdict with the opt-in switched off is refused by today's rules;
- a plain project: a FAIL whose only unmet criterion is `[edge]` stays unverified, no fix is opened, `canDefer` answers as before.

Aims at C5, C6, C8, C1.

### t16 — `ac status --json`: open points and blocked phases
- **id:** t16
- **files:** lib/nextstep.mjs, tests/status_lean.test.mjs
- **depends_on:** [t15]

`statusJson` adds `open_points` and `lean_blocked` per §11, computed only when `leanMode(root)`, each absent when empty. Tests: a lean project with two open points and one blocked phase carries both keys with the ids; a plain project's `statusJson` has neither key and is deep-equal to what it was for the same state (`tests/status_json.test.mjs` stays green). Aims at C5, C6, C1.

### t17 — CLI: the lean verdict verbs
- **id:** t17
- **files:** bin/ac.mjs, tests/lean_cli_verdict.test.mjs
- **depends_on:** [t15, t8]

In the `verdict` case: `plan` prints the lean line and exits 1 on `refused` (text and `--json`); `record` prints the stderr lines of §6; `show` prints the lines of §11; the new subs `reopen` and `remediate` per §8, with `ALLOWED_FLAGS` entries (`verdict reopen`: `reason`, `by`; `verdict remediate`: `json`). The existing usage strings are not edited; `ac help` gains one line per new verb.

End-to-end tests, each `ac` call a separate process (`node bin/ac.mjs`) on a scratch lean project: FAIL, re-check, then a third `ac verdict record` and a third `ac verdict plan` both exit non-zero naming the limit, with the phase folder unchanged; the same after a new commit; `ac verdict remediate` succeeds once, then exits 1; `ac verdict reopen` refuses `--agent`, refuses below the limit, and after a human reopen one full record is accepted and the next is refused; the C9 flow through the CLI (`ac verdict plan --json` names floor CA, CB, CD and carry CC; a record carrying a floor id exits non-zero and writes nothing; the accepted record leaves CC in `VERDICT.json` as carried from run 1 and its commit); in a plain project `reopen` and `remediate` refuse naming `workflow.mode`, and `ac verdict plan --json` and `ac verdict record` print exactly today's keys. Aims at C4, C9, C1.

### t18 — CLI: risk level, phase show, verify, accept, status
- **id:** t18
- **files:** bin/ac.mjs, tests/lean_cli_phase.test.mjs
- **depends_on:** [t17, t16]

`ac phase risk` per §10 (`ALLOWED_FLAGS` entry `phase risk`: `by`, `agent`); the lean keys of `ac phase show`; the extra lines of `ac phase verify`, `ac phase accept` and `ac status` per §11. The `ac phase` usage string is not edited; `ac help` gains one line.

End-to-end tests on scratch projects: an unset phase reads `risky` in `ac phase show`; `ac phase risk 1 medium` is refused; `--agent` records a proposal and the phase stays `risky`; the human path records `small` and `ac phase show` says who confirmed; a plain project's `ac phase show` has no `risk` key and `ac phase risk` refuses. The C6 flow: after the re-check `ac phase verify` succeeds with no human command and `2 open points` with the ids appears in `ac verdict show`, `ac status`, `ac status --json`, `ac phase show` and the output of `ac phase accept`. The C9 flow: `ac phase show` lists CC under `carried` with run 1 and its commit. The C14 flow: a lean phase with a `[suite]` criterion and a declared suite command reaches verified through a first run and a re-check with no suite receipt, and `ac phase show` reads `full_check_pending`. The C5 flow: `ac phase verify` refuses naming the blocking id, and `ac status` and `ac phase show` name it and say the phase waits for the human. Aims at C5, C6, C9, C10, C14.

### t19 — CLI: `ac fix drop`, the status guard and the milestone refusal
- **id:** t19
- **files:** bin/ac.mjs, tests/lean_cli_fixes.test.mjs
- **depends_on:** [t18, t9]

`ac fix drop` per §9 (`ALLOWED_FLAGS` entry `fix drop`: `reason`, `by`; `--agent` and `--witnessed` refused first, as `verdict defer` does; `markFixComplete` like `fix accept`); `ac fix status <id> accepted` on a lean fix refuses with the `ac fix accept` hint; the `ac fix list` annotation. The `ac fix` unknown-sub message is not edited; `ac help` gains one line.

End-to-end test continuing the C6 flow: accept the phase; `ac milestone complete` and `ac milestone complete --force` both refuse naming the two fixes; `ac fix status <id> accepted` is refused; `ac fix drop <id> --agent x --reason y` is refused and the milestone stays blocked; `ac fix accept` on one and a human `ac fix drop --reason` on the other remove that refusal (a full-check refusal may remain); `ac fix list` no longer lists either. Aims at C7.

### t20 — CLI: `ac stats` by run, phase and role
- **id:** t20
- **files:** bin/ac.mjs, tests/stats_cli.test.mjs
- **depends_on:** [t19, t14]

The `stats` case passes `--by`, `--config-dir`, `--since`, `--session` to `collectStats`, prints `renderStats` or the JSON, and dies on an unknown `--by` value. `ac help` gains one line; the existing `ac stats` help line is not edited.

End-to-end test with the t10 fixture and a redirected `CLAUDE_CONFIG_DIR`, for a lean and for a plain scratch project: `ac stats`, `ac stats --by role`, `ac stats --by phase` and their `--json` forms each print wall time, agent time, tokens per model and per role for every run and every phase; the two projects' outputs have the same shape; the price table is printed and each cost recomputes from the printed figures; the unpriced model is named and its totals read incomplete in text and JSON; the C17 figures (2 / 3 / FAIL and 1 / 0 / PASS) appear per phase and per run. Aims at C15, C16, C17.

### t21 — Opt-out end to end: a plain project sees no change
- **id:** t21
- **files:** tests/lean_optout_cli.test.mjs
- **depends_on:** [t19]

Test-only, test-after by choice. On a plain scratch project whose phase has a failing untagged criterion, a failing `[edge]` criterion and a `[suite]` criterion, run through `node bin/ac.mjs`: `ac status`, `ac status --json`, `ac phase show`, four recorded FAIL verifier runs in a row (all accepted), `ac verdict defer` as a human on the edge id (accepted), with `--agent` (refused), on the core id and on the suite id (refused), `ac phase verify` (refused while a core criterion is unmet), a FAIL with only the `[edge]` criterion unmet (stays unverified, no fix opened), `ac phase accept`, `ac milestone complete`. Assert: no output line contains `lean`, `open point`, `risk` or `Waiting:`; no JSON has a `lean`, `risk`, `open_points` or `lean_blocked` key; `config.json` has no `workflow` key after `ac init`; `fixes.json` holds only the human deferral. Then the C3 cases: `lean_execution` true and false leave the project plain; the opt-in key only in a temp `HOME`'s `~/.astro/config.json` leaves it plain; a sibling lean project hits the limit while this one does not; `ac config unset workflow.mode` in the lean one makes a NEW phase accept a third run. If this test is red, the defect is in an earlier task's file: fix it there and name the file in the summary. Aims at C1, C3, C18.

### t22 — MANUAL.md section, and the full suite as the closing gate
- **id:** t22
- **files:** MANUAL.md, tests/lean_docs.test.mjs
- **depends_on:** [t1, t11, t12, t20, t21]

A `Lean workflow mode` section in `MANUAL.md`: the key and how to switch it on and off; what changes (limit, serious label, open points, risk level, one builder, suite at milestone close); every new verb (`ac phase risk`, `ac verdict reopen`, `ac verdict remediate`, `ac fix drop`, `ac stats --by role|phase`, `--config-dir`); the two human exits; where prices come from and their date. The test asserts the section names the key, each verb and the limit, and that `ac help` lists each new verb.

Closing gate, in this task: after committing, run the project's full suite with `node bin/ac.mjs suite run --command "node scripts/test.mjs"` on the clean tree. It must exit 0 with a non-zero test count. A red test is fixed in the file of the task that owns it, named in the summary; no test is skipped or deleted to get green. Aims at C3 (documented key), C18.

## Waves

1. t1, t2, t3, t4, t5, t6, t7, t23
2. t8, t9, t10, t11, t12
3. t13, t14
4. t15
5. t16, t17
6. t18
7. t19
8. t20, t21
9. t22

`bin/ac.mjs` is owned by one task per wave (t17 → t18 → t19 → t20), `lib/verdict.mjs` by t13 then t15, `workflows/lean-phase.mjs` by t7 then t11. No task deletes or renames a symbol, so no wave boundary breaks the build.

## Criteria coverage

| Criterion | Tasks |
|---|---|
| C1 | guard rails; t4, t13, t15, t16, t17, t21 |
| C2 | guard rails; t1, t12 |
| C3 | t2, t21, t22 |
| C4 | t3, t7, t8, t13, t17 |
| C5 | t3, t15, t16, t18 |
| C6 | t4, t12, t15, t16, t18 |
| C7 | t4, t9, t19 |
| C8 | t3, t15 |
| C9 | t3, t13, t17, t18 |
| C10 | t3, t6, t8, t12, t18 |
| C11 | t11 |
| C12 | t7 |
| C13 | t7 |
| C14 | t2, t6, t7, t11, t18 |
| C15 | t10, t14, t20 |
| C16 | t5, t10, t14, t20 |
| C17 | t10, t14, t20 |
| C18 | every task's tests; t23; t22 |

## Deferred (not tasks)

- An ADR that pins these specifics (key name, label line, `reopen`, `dropped`). ADR-098 already records the decision; recording the specifics publishes to the shared registry, so it waits for Matteo.
- A drift guard between the prompt text copied into `lean-phase.mjs` and `execute-phase.mjs`.
- A `builder` role in `lib/models.mjs` profiles and `ac models`. The script defaults it to `opus`; `models.builder` in the project config already overrides it.
- A band row and a statusline mark for open points and blocked phases (`mods/`, `hooks/`). The next-step hint still says `/astro-plan <n>` for an unplanned lean phase; the lean block in `astro-plan.md` redirects it.
- The witness mod treating `ac phase risk`, `ac fix drop` and `ac verdict reopen` as human gates.
- Test-strength (mutation scope) ids in the re-check floor.
- Saving a per-run stats record under `.astrocode/` so figures survive Claude Code's transcript clean-up; scanning every account's config dir by default.
- Prices for `speed: "fast"` and `inference_geo: "us"`: such usage is reported as unpriced.
- The comparison itself, a global install, a release, #156.
