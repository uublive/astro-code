---
description: Verify a phase actually achieves its goal (goal-backward, not just "tasks ran")
argument-hint: <phase number or slug> [--full]
allowed-tools: Bash, Read, Agent
---

Verify phase `$ARGUMENTS` — the **AI gate** (the human UAT gate is `/astro-accept`).

1. Resolve the phase slug and read its goal from `.astrocode/phases/<slug>/` and the
   roadmap.
<!-- lean:start -->
**Lean project only** (`ac config get workflow.mode` prints `"lean"`; a plain project skips this block). Before you run any check below, follow
section **Verify by hand** of `$(ac path templates)/lean.md`; where it differs from the steps below, it wins. When the limit
is reached, report it in **one line** and stop.
<!-- lean:end -->
2. **Cheap pass first.** Run `ac verdict cheap <number>` (phase 54): it runs the suite through a
   reusable receipt plus each criterion's declared `Cheap:` command, and it can only fail a run,
   never pass one. When it reports any unmet criterion, **stop with a FAIL** that lists EVERY unmet
   id it printed (one line each, as in step 3), spawn no verifier, and do not record anything (it
   already recorded the narrowed cheap verdict); the expensive stage runs only when it is clean.
   In fast mode (the default, `verify.full_suite: milestone`) it runs no suite: it computes the phase's targeted tests in
   code and runs them, and prints `fast` (the mode, `fast.tests`, the command, and the limits line). A red targeted set is
   a FAIL like an unmet id (no verifier, nothing recorded). Say the targeted set in **one line** (the files and the limits),
   or `no linked tests` in **one line** when `fast.tests` is empty (no tests run, criteria only), and nothing otherwise. A
   suite criterion is carried to the milestone full check (`fast.milestone`), never deferred and never run here.
   With `verify.full_suite: phase` the paragraph below applies.
   A suite `ac` measured as slow is **not run** by the cheap pass: it prints it under `held` (held
   back, never unmet), and a reusable receipt still counts as met. Carry the held ids into step 2b.
2b. **Plan the run.** Run `ac verdict plan <slug> --json` (add `--full` when the user
   passed `--full`, which forces a full run). It decides, in code, whether this re-verify may
   narrow (ADR-079); the thresholds and the fallbacks live there, so never restate or second-guess
   them here. Surface the live status (`ac activity '⚙ verifying'`), then spawn **ONE**
   **astro-verifier** invocation — a narrowed re-verify is still a single run that continues to
   full coverage, never a second spawn. Its bar is the pre-registered, goal-derived
   `.astrocode/phases/<slug>/CRITERIA.md` — it checks the result against **that**, not
   the plan. This command spawns the verifier directly (bypassing the execute-phase
   prompt), so restate the contract when you spawn it: <!-- verifier-contract -->check goal + CRITERIA.md only;
   **do NOT read PLAN.md/SPEC.md or trust task/commit summaries**; per criterion, assume
   FAIL until you run its `Observe:` evidence yourself and cite the command output; run
   in fast mode (the default) never run the full suite: run only the targeted tests `ac verdict cheap` ran (`fast.tests`), or
   none when it reports no linked tests, and leave a suite criterion out of your report (it is carried to the milestone full
   check); with `verify.full_suite: phase`, run the full suite; observe every non-suite criterion first; a slow suite runs only after every non-suite criterion
   passes, and only through `ac suite run` (it takes the one machine lock, so it may wait behind another heavy job, and the
   worker budget: `node --test` gets `--test-concurrency`, `go test -p <n>`, any other command sees `ASTRO_WORKERS`,
   `GOMAXPROCS` and `GOFLAGS -p=<n>`, in a private `TMPDIR` removed afterwards); the slow-or-fast decision comes from `ac suite receipt` (its `slow` line)
   or `ac verdict cheap` (`held`), never your own estimate; otherwise report it `held: true` (held back, not run),
   never passed or failed; PASS only if **every** criterion independently passes. If CRITERIA.md
   is absent, self-derive goal criteria and open the verdict with a provenance line — never
   silently trust the plan; never stop at the first failing criterion: report EVERY criterion you observe
   unmet, each with its failing command and output; a verifier never defers a criterion (deferral is
   a human act); a declared setup step is run with `ac setup run <name>`; a broad-fix claim names its
   `broad_files`, checked with `ac verdict plan <slug> --broad-files <files>`.<!-- /verifier-contract -->
   - **When the plan says `narrowed`**, restate the same narrowed contract the execute workflow
     sends: re-check the plan's `first` ids first (the saved run and commit are in the plan),
     from scratch against their own `Observe:` lines; inspect `git diff <range>` first, and a
     **broad** fix (one touching what many criteria rest on) means a full run from the start with
     `broad: true`; **check ALL** of the `first` ids before stopping; if any is still unmet, stop
     with a FAIL and report every other criterion as `carried` (never as passed); if they all now
     pass, **continue in the same run** over EVERY other criterion and return `mode: full`.
   - **When the plan says `targeted`** (a verify after a recorded full PASS), still spawn **ONE**
     verifier and restate the targeted contract the execute workflow sends: the plan's `floor` ids
     (each with its `why`), the base (the full PASS's run and commit) and the `range`. The floor may
     only be **widened**, never shortened: the verifier observes every floor id from scratch, widens
     when `git diff <range>` reaches what another criterion rests on (a **broad** fix means a full
     run with `broad: true`), reports every other criterion as `carried` (or leaves it out) and never
     as passed, and returns `mode: targeted`. For a suite criterion in the floor it runs
     `ac suite receipt --command "<cmd>" --json` first and cites a reusable receipt as
     `receipt: <key>` with `carried: true`; otherwise it runs `ac suite run --command "<cmd>"` and
     observes it. The rules are not restated here: `ac verdict record` and `ac phase verify` re-check
     every carry in code.
   - **Ask the verifier to end with a fenced JSON block**
     `{"mode": "full"|"narrowed"|"targeted", "broad": <bool>, "criteria": [{"id": "C1", "passed": <bool>, "suite": <bool>, "mutation": {…}}, {"id": "C2", "carried": true, "receipt": "<key>"}, {"id": "C3", "held": true, "suite": true}]}`
     listing only the criteria it actually checked this run (omit carried ones; the `carried` form is
     only for a suite criterion standing on a receipt, in a targeted run; the `held` form is only for a
     slow suite criterion not run this round, and is never a pass or a failure). `mutation` is
     optional per criterion: the `ac mutate <slug> --json` evidence with `triage` added per survivor,
     and `"test_strength": true` on every criterion the verifier used the tool for, tagged or not
     (gated in code once marked, and the mark is sticky; the survivors file and the rules are
     `lib/survivors.mjs` and `lib/verdict.mjs`). A `'` inside it is written `\u0027` so the single-quoted
     `--result '<json>'` survives.
3. Clear the live status first (`ac activity clear`). **Record the verdict** whenever the plan's
   `ids` is non-empty: `ac verdict record <slug> --result '<that JSON>'` (it saves and commits
   `VERDICT.json`, and derives `passed` itself). PASS requires the record's `passed: true`; if the
   record or the gate refuses, that is a FAIL line, not a PASS. On PASS: run
   `ac phase verify <slug>` (marks the phase **verified**, NOT complete — it refuses without a full
   recorded verdict or a valid targeted one), then report **in one line**: verified, plus
   the next command by number (`/astro-accept <number>`) for UAT sign-off. The `/clear`-before-
   `/astro-accept` nudge (state lives in `.astrocode/`, so context is safe to drop) is optional
   and, if given, stays to one line too. On FAIL: **one line per unmet criterion** — what is
   missing, not how it was observed — and, for a narrowed run, **one more line** for the carried
   criteria: `carried, not re-checked: <n> (run <R> @ <sha7>)`, citing the saved run and commit;
   plus **one line** `held back: <ids> (slow suite, not run)` when the record printed `held` (it is not
   unmet and is never handed to a remediation); then one line pointing to the verifier's full
   per-criterion report for the reproduction detail, then stop. Do not mark it verified.
   When `ac verdict record` printed a `deferrable:` line, relay it in **one line**: the ids and the
   form for the human to type, `ac verdict defer <number> <ids>`; say nothing when it printed none.
   Never run it yourself: deferral is the human's choice. When it printed `flapping` flags, add
   **one line per flagged id** (`C2 passed in run 1, now fails: files unchanged`); say nothing when
   there are none.
   A targeted PASS says in that same one line what was not re-observed: `verified (targeted):
   observed <n>, carried <k> from run <R> @ <sha7>`, citing the full PASS the record names.
   On PASS or FAIL, when a criterion's `mutation` evidence has a `fallback`, add **at most one
   line**: the evidence's `fallback.report`, verbatim (it is worded from the reason, so it says AI
   mutants stood in only when they did); say nothing about mutation otherwise.
3b. **On PASS only, file the verifier's non-blocking findings as debt.** If the agent
   returned `findings[]`, file each item whose `outsideCriteria` is **explicitly `true`**:

   ```
   ac debt add "<title>" --why "<why>" --phase <number> --file <file> --cost <small|medium|large>
   ```

   Then report the count in one line (`filed 2 debt items — \`ac debt list\``), or say
   nothing when there are none. **Discard any finding that omits `outsideCriteria`, and
   file nothing at all on a FAIL** — on a FAIL the gap belongs in the missing-list the
   user is about to read, not in a register they will open next month. This mirrors the
   gate the execute-phase workflow applies in code; here it is yours to apply, so apply
   it literally and never file a finding of your own.

Verification is the machine gate; it never closes the phase on its own.
