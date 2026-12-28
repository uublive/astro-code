# Lean workflow mode — the single spec

This is the ONLY place the lean flow is stated in full. Commands point at a section of
`$(ac path templates)/lean.md` and never restate its rules.

## When this applies

Only when `ac config get workflow.mode` prints `"lean"` for this project. A plain project skips
everything here. Turn it on with `ac config set workflow.mode lean` and off with
`ac config unset workflow.mode`; only the project's own `.astrocode/config.json` counts. It is not
`lean_execution` (that setting only batches executors).

## Risk level

Used by discuss. Propose `small` or `risky` with **one line** of why, then have the human confirm it.
Record the confirmed level with `ac phase risk <n> <level>`. A level the human has not confirmed is
recorded only with `ac phase risk <n> <level> --agent <name>`, which leaves the phase `risky`.

**Login or security, money, personal data, deletion, or any unclear case is ALWAYS `risky`.** A
phase that touches one of them never ends as `small`. An unset level is `risky`.

## Run

Used by plan and execute. There is **no separate plan step**: one builder plans and builds. Never run
`plan-phase.mjs`, `execute-phase.mjs`, a researcher or a separate planner, for this phase or the next:
planning ahead does not exist here. Plan and execute are the same run, so when `/astro-plan` has just
run it, `/astro-execute` does not run it again.

1. Resolve the level with `ac phase risk <n>`. A `small` phase that already has a `CRITERIA.md` runs
   as `risky`; say so in **one line**.
2. Run the workflow, passing `ac config get models` and `ac config get reasoning` unchanged
   (`inherit` included):
   `Workflow({ scriptPath: "<ac path workflows>/lean-phase.mjs", args: { root, phase, goal, models, reasoning, risk } })`
3. Read the result by `stoppedReason`, reporting **at most three lines**:
   - `unstamped`: a task has no stamped commit; name it and stop.
   - `verdict-not-saved`: the verdict was not recorded; give the clerk's note and stop.
   - `no-plan`, `no-discovery` or `criteria-not-committed`: nothing was verified; say which and stop.
   - `failed`: the verification failed and no re-check was run; name the unmet criteria and stop.
   - `no-progress`: the remediation committed nothing, so the re-check was not spent; stop.
   - `blocked`: serious criteria are unmet; name them and see **After the limit**.
   - `open-points`: verified with N open points; name each as `<criterion> → <fix id>`.
   - `tests-red` or `check-failed` (small): name what failed and stop for the human.
   - `passed`: one line.
4. Run `ac phase verify <n>` only when the result's `lean.verifiable` is true (risky), or the short
   check passed (small). `open-points` is verifiable: it is a verified phase, not a FAIL.

Without the Workflow tool, run the same agents one after another with the Agent tool, or inline,
**never in parallel**: criteria author (risky, when `CRITERIA.md` is not committed), commit it alone,
one builder, the stamp check (every task id of the
committed `PLAN.md`, not the builder's list), then verify by hand (risky) or one short check of 2-3 criteria by an
agent that did not build (small).

## Criteria

Every criterion carries one body line, exactly `- **Serious:** no` or
`- **Serious:** yes — <privacy | money | data loss | security | main feature>`. Serious means
privacy, money, data loss, security, or a broken main feature. An unlabelled criterion is serious,
and so is anything but an exact `no`. Labels are read from `CRITERIA.md` as it was before the plan
was committed: a label changed after the plan is ignored. The verifier may raise a criterion to
serious, never lower it.

## Verify by hand

1. Run `ac verdict plan <n> --json` first. Exit 1 means the limit is reached: relay its message in
   **one line** and spawn no verifier.
2. A first verify is full: every criterion observed. A re-check observes the plan's `floor` and
   carries the rest, citing the first run and commit.
3. Run `ac verdict cheap <n>`, then `ac verdict record <n> --result '<json>'`, then
   `ac phase verify <n>` when the record says `lean.verifiable`. Report **one line per unmet
   criterion**, or one line when all pass.

The limit for a phase is 2 verifier runs: one verification and one re-check, with at most one
remediation between them (`ac verdict remediate <n>` claims it before it starts). The count covers
the whole phase, across sessions and hand re-runs.

## After the limit

- `blocked`: a serious criterion is still unmet and the phase waits for the human. Two exits, both
  typed by the human: fix it and run `ac verdict reopen <n> --reason "…"` for one full re-check, or
  defer an `[edge]` criterion with `ac verdict defer <n> <id>`.
- `N open points`: every other unmet criterion became a tracked fix and the phase is verified. Close
  each with `ac fix accept <id>`, or the human drops it with `ac fix drop <id> --reason "…"`.
  Open points block `ac milestone complete`.

Never run `reopen`, `defer` or `drop` yourself. Report the state in **at most three lines**.

## Suite

No lean step runs the full suite. It runs once, in the milestone full check
(`ac milestone verify`). Builders and verifiers run only the targeted tests.
