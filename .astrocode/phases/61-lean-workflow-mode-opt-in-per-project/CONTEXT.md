<!-- astro-discuss: captured by agent: claude -->
# Phase 61: Lean workflow mode (opt-in per project)

## Goal
A project can switch on a leaner astro-code workflow in its config, so it can be compared with today's
workflow on the same small work. Today's workflow stays the default and behaves exactly as now: a project
that does not opt in sees no change in commands, prompts, gates, files or output. `ac` also reports, for
both modes, what a run cost.

Asked by Matteo on 2026-12-28; the six choices below are his answers (1A 2A 3A 4A 5A 6A).

## Decisions
**D1. Limit per phase, then only serious points block (amends ADR-090, lean only).**
- One independent verification by an agent that did not write the code. After a FAIL: one remediation, one
  re-check. The limit counts for the whole phase, across sessions and hand re-runs, not per execute run
  (today's `standard` effort already stops after one cycle; the extra rounds come from restarting).
- After the re-check, an unmet SERIOUS criterion still blocks and the phase stops for the human. Serious =
  privacy, money, data loss, security, or a broken main feature. A serious problem first seen at the
  re-check blocks too.
- Every other unmet criterion is recorded automatically as a tracked fix (reuse the deferral/fix register),
  and the phase is marked verified with "N open points". Never silently passed: the open points show in
  the verdict, `ac status`, `ac phase show` and at accept.
- The milestone cannot close until each such fix is fixed, or the human explicitly drops it.
- Seriousness is set in CRITERIA.md before any plan exists. Unlabelled = serious (fail closed). The verifier
  may raise a criterion to serious, never lower it. A label changed after the plan is refused.
- Outside lean, ADR-090 stands unchanged: only a human defers, core and suite criteria never.

**D2. The re-check is narrow (amends ADR-079, lean only).** It observes the failed criteria plus every
criterion the fix touched. The rest keeps its first result, labelled as carried with its run and commit.
Reuse the ADR-089 file mapping: a criterion that names no file is always re-observed. The full suite at
milestone close is the safety net. A first verify is always full.

**D3. Process matched to risk.** Two levels, `small` and `risky`. The discuss step proposes, the human
confirms. Login/security, money, personal data, deletion, or an unclear case is always `risky`.
- `small` (small or visual changes): targeted tests plus one short independent check of 2-3 criteria.
- `risky`: the full lean process (criteria, one builder, independent verification, D1, D2).

**D4. One strong builder.** One Opus agent plans and builds the whole phase. A separate, plan-blind agent
still writes the success criteria first (ADR-021 stands). The three researchers and the separate planner are
not run. No split among parallel executors. Atomic stamped commits per task stay, so a run is resumable.
Reuse the existing warm batched executor and what `/astro-fast` already does.

**D5. Slow suite.** The full suite runs once, at milestone close: reuse phase 57 (ADR-094), add nothing.

**D6. Measurement, both modes, and backlog #154 folded in** (`ac stats --by role|phase`). Per run: wall
time, agent time, tokens by model, API-equivalent cost (with the price table printed), verify runs,
first-verify result. Already recorded: verify runs and first result (VERDICTS.jsonl), total tokens and
elapsed time (`ac stats`). Missing: by model, by role, by phase, agent time, cost. Verifier runs and failed
quick checks (`stage: cheap`) must be counted separately. A model with no known price is reported as such,
never priced at zero.

## Naming
`lean_execution` already exists and means something else (one batched executor). The mode's setting must not
be confusable with it. "lean" is a working name.

## Comparison (agreed design; NOT part of this phase, do not start it)
- Work: a "larger text" setting in a private web app (visual); `ac canon brief` + `ac decision show <id>` in
  astro-code, #156 (logic); a new small shared-expenses app with rounding, private notes, delete with undo
  (risky).
- Same starting commit, written request and prepared answers for both modes, in separate copies.
- A hidden acceptance check, written by a separate session before any run, applied equally to every result.
- One run at a time, alternating modes. Today's workflow is restarted until it passes, at most 8 verify runs.
- 3 repeats per mode per project (18 runs). One pair first to learn the cost, then Matteo decides on the rest.
- It compares whole workflows: it does not show which single change helped, and only large differences.

## Out of scope
Starting the comparison, installing globally, releasing, pushing to main: all wait for Matteo.
#156 is comparison material: do not build it here.

## Constraints
- The installed astro-code is shared by every project on this Mac and other sessions are using it.
- Prefer removing steps and reusing code to adding machinery.
- Work on `feature/lean-workflow-mode` in this folder: no worktree, clone or copy of the repository.

## Evidence (recounted from the local trial notes)
Verdicts since 2026-10-28: 268 phases with verifier runs, 1,052 runs (3.9 per phase), 81% failed the first.
After two verifier runs 168 phases still had an untagged/core criterion unmet and 5 had only edge ones, so
core/edge cannot stand in for seriousness. In 59 phases later runs found ids the first two had not reported:
that is the known cost of the limit.
