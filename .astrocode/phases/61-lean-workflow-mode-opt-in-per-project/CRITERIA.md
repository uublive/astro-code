# Criteria — Phase 61: Lean workflow mode (opt-in per project)

Pre-registered before any plan exists, from the phase goal, CONTEXT.md (D1-D6) and ADR-098.

Terms used by every `Observe:` line:

- **BASE** is `git merge-base HEAD main` (the released workflow, "today"). Extract it with
  `git archive` into a folder under the temp dir; never check it out in this repository.
- **Scratch project** is a fresh folder under the temp dir with `git init`, a bare remote where the
  registry needs one, and `ac init` run through this repository's `bin/ac.mjs` at HEAD (or BASE's copy
  where a criterion compares the two). Never use this repository's own `.astrocode/`, and never
  change the installed astro-code that other sessions share.
- **Lean project** is a scratch project whose own config has the opt-in on. **Plain project** is a
  scratch project that never set it. A lean phase is `risky` unless a criterion says `small`.
- **Recording a verifier run** means feeding a hand-built verdict through the same `ac` verbs the
  verify command uses (`ac verdict record`, `ac phase verify`). No real agent is spawned, no network.
- **Driving a workflow** means loading a script under `workflows/` with recording stand-ins for the
  Workflow hooks (`phase`, `agent`, `parallel`, `log`) and scripted agent replies, and reading the
  recorded calls: agent type, model, prompt text, order.

### C1 [core] — A project that did not opt in gets exactly today's gates, files and output from `ac`
- **Observe:** Build two identical plain projects with one phase whose CRITERIA.md has a failing
  untagged criterion, a failing `[edge]` criterion and a `[suite]` criterion. Run the same command
  sequence against one with BASE's `bin/ac.mjs` and against the other with HEAD's: `ac status`,
  `ac status --json`, `ac phase show`, three or more recorded FAIL verifier runs in a row,
  `ac verdict defer` (as a human, with `--agent`, on the core id, on the suite id), `ac phase verify`,
  `ac phase accept`, `ac milestone complete`. Stdout, stderr and exit codes match line for line, and
  the resulting `.astrocode/` trees match apart from timestamps and generated ids. At HEAD: nothing is
  deferred or opened as a fix without the human command, `--agent` deferral is refused, core and suite
  ids are refused, a fourth verifier run is accepted, and a FAIL with only the `[edge]` criterion unmet
  leaves the phase unverified. `ac stats` output and data recorded only for the D6 measurement are
  the one allowed difference.
- **Fails if:** any gate, message, exit code, state file or config key differs for the plain project
  (a seeded opt-in key, a verify limit, an automatic fix, a "open points" line, a risk level, a new
  prompt for a choice), or ADR-090's human-only, edge-only deferral is loosened outside lean.
- **Files:** `bin/ac.mjs`, `lib/`, `templates/`

### C2 [core] — A project that did not opt in gets today's agents, prompts and command steps
- **Observe:** Drive every script under `workflows/` at BASE and at HEAD with the args a plain project
  produces and the same scripted replies (a passing run, a run whose verifier fails, each effort level).
  The two recordings are identical in agent type, model, prompt text, order and `log` lines. Then read
  `git diff <BASE>..HEAD -- commands/ agents/ templates/ hooks/`: every added or changed instruction is
  explicitly conditioned on the project's opt-in, or only reports the D6 measurements.
- **Fails if:** a plain run spawns a different set or order of agents, a prompt changes by one word,
  a researcher or the planner is dropped, the remediation cycle count changes, or a command step that
  a plain project follows now reads differently or asks a new question.
- **Files:** `workflows/`, `commands/`, `agents/`, `templates/`, `hooks/`, `lib/`

### C3 [core] — The mode is switched on per project, in that project's config, and is not `lean_execution`
- **Observe:** Take two scratch projects and turn the opt-in on in one through its
  `.astrocode/config.json` (the documented `ac` verb or key). The opted-in one shows the lean limit of
  C4; the other still passes C1. In a plain project set `lean_execution` to `true`, then `false`:
  neither turns the mode on. In a lean project flip `lean_execution` both ways: the lean limit stays.
  Put the opt-in key in the per-user config (`~/.astro/config.json`, with `HOME` pointed at a temp
  folder) and nowhere else: the plain project stays plain. Turn the opt-in off again in the first
  project: it behaves as a plain project for a new phase.
- **Fails if:** the mode follows `lean_execution`, changes what `lean_execution` does, can be turned
  on for a project from outside that project's own config, leaks to a sibling project, or cannot be
  turned off.
- **Files:** `bin/ac.mjs`, `lib/`, `templates/`

### C4 [core] — A lean phase gets one verification, at most one remediation and one re-check, counted for the whole phase
- **Observe:** In a lean project record a full FAIL verifier run, then a re-check run, each from a
  separate `ac` process. Try a third: starting it or recording its verdict is refused with a message
  that names the limit, and state is unchanged. Repeat the attempt after a new commit and from a fresh
  shell: still refused. Drive the execute workflow in `workflows/` for a lean phase at every effort
  level, `deep` included, with a verifier that always fails: the recording holds at most two verifier
  calls and at most one remediation call. Drive it again for a phase whose saved verdict history
  already holds both runs: no verifier and no remediation call is made.
- **Fails if:** a third verifier run or a second remediation can be reached by re-running the verify
  or execute command, by a new session, or by raising the effort level, or the count restarts per
  execute run.
- **Files:** `bin/ac.mjs`, `lib/`, `workflows/`, `commands/`

### C5 [core] — After the re-check, an unmet serious criterion blocks the phase and stops for the human
- **Observe:** In a lean project use a CRITERIA.md with one criterion labelled serious, one with no
  seriousness label, and one labelled not serious. Case A: the unlabelled one is unmet at the first
  run and at the re-check. Case B: the labelled-serious one passed the first run and is unmet only at
  the re-check. Case C: a criterion tagged `[edge]` with no seriousness label is unmet at both. In all
  three the phase is not verified, `ac phase verify` refuses, `ac status` and `ac phase show` name the
  blocking ids and say the phase waits for the human, and no fix is opened for those ids.
- **Fails if:** an unlabelled criterion is treated as not serious, `[edge]` alone stands in for "not
  serious", a serious problem first seen at the re-check is recorded as a fix or ignored, or the phase
  reaches verified with a serious criterion unmet.
- **Files:** `bin/ac.mjs`, `lib/`

### C6 [core] — After the re-check, every other unmet criterion becomes a tracked fix and the phase is verified with "N open points"
- **Observe:** In a lean project record a first FAIL and a re-check in which exactly two criteria
  labelled not serious are still unmet and every serious one passes. With no human command in
  between: the phase is verified; the fix register holds exactly two new fixes, each naming its
  criterion id and carrying the failing command and output; the saved verdict in the phase folder
  lists both ids as unmet with their fix ids, never as passed. "2 open points" (the count and the ids
  or fix ids) appears in the verdict, in `ac status`, in `ac phase show`, and in what the human sees at
  accept (`ac phase accept` output and the list `commands/astro-accept.md` tells the agent to show).
- **Fails if:** an unmet criterion is stored or shown as passed, a fix is missing or not tied to its
  criterion, the count is absent from any of the four places, the phase stays unverified waiting for
  a human deferral, or a serious id is among the recorded fixes.
- **Files:** `bin/ac.mjs`, `lib/`, `commands/astro-accept.md`

### C7 [core] — The milestone cannot close while a fix opened by the lean limit is still open
- **Observe:** Continue from C6 and accept the phase. `ac milestone complete` refuses, naming the two
  open fixes, with and without `--force`. Close one fix through its normal accept path and have the
  human explicitly drop the other: that refusal is gone (other close gates, such as the full suite,
  may still apply). Where the drop verb can be signed as an agent (`--agent`), an agent-signed drop
  leaves the milestone blocked.
- **Fails if:** the milestone closes with such a fix open, `--force` bypasses the block, a fix
  disappears without being fixed or dropped by a human, or a closed or dropped fix still blocks.
- **Files:** `bin/ac.mjs`, `lib/`

### C8 [core] — Seriousness is fixed before the plan: a later label change is refused, and the verifier can raise it but never lower it
- **Observe:** In a lean project commit CRITERIA.md, then PLAN.md. Case A: edit CRITERIA.md so a
  serious (or unlabelled) criterion reads not serious, commit, then record a re-check where it is
  unmet: the change is refused or ignored with a message naming the criterion, and the phase is
  blocked as in C5. Case B: record a re-check whose verdict raises a not-serious criterion to serious
  and leaves it unmet: the phase is blocked. Case C: record a re-check whose verdict marks a serious
  unmet criterion as not serious: the verdict is refused or the criterion still blocks.
- **Fails if:** a label edited after the plan was committed changes the outcome, a verdict can turn a
  serious criterion into a tracked fix, or a verifier's raise is dropped.
- **Files:** `bin/ac.mjs`, `lib/`

### C9 [core] — The re-check is narrow: failed criteria plus what the fix touched are observed, the rest is carried and labelled
- **Observe:** In a lean project use criteria CA (names file `a.txt`), CB (names `b.txt`), CC (names
  `c.txt`) and CD (names no file). First run: CA unmet, the rest pass. Commit a fix that changes
  `a.txt` and `b.txt`. Ask `ac` which criteria the re-check must observe, or record re-check verdicts
  and see which are accepted: the required set is CA, CB and CD; a verdict that carries CA, CB or CD
  is refused; a verdict that observes those three and carries CC is accepted. The saved verdict and
  `ac phase show` mark CC as carried, with the first run's id and commit. Separately, record a first
  run for a fresh lean phase with one criterion carried: refused, a first verify is full.
- **Fails if:** the re-check must re-observe every criterion, a criterion that names no file or whose
  file the fix changed can be carried, a carried result shows as freshly observed or lacks its run and
  commit, or a first verify may be narrow.
- **Files:** `bin/ac.mjs`, `lib/`

### C10 [core] — Each lean phase has a risk level, `small` or `risky`, that the human confirms, and anything unclear is `risky`
- **Observe:** In a lean project a phase with no level set reads as `risky` in `ac phase show`.
  Setting a value other than `small` or `risky` is refused. A level proposed by an agent without the
  human's confirmation (the agent-signed path of the verb that records it) leaves the phase `risky`;
  the human-confirmed path records `small` and `ac phase show` says who confirmed. Read the lean
  discuss instructions an agent receives (`commands/astro-discuss.md` and what it references): they
  have the agent propose a level, have the human confirm it, and state that login or security, money,
  personal data, deletion, or an unclear case is always `risky`. A plain project shows no level.
- **Fails if:** an unset or unconfirmed phase runs as `small`, an agent alone can set `small`, a third
  level exists, or the discuss instructions let a phase touching one of the named areas end as `small`.
- **Files:** `bin/ac.mjs`, `lib/`, `commands/astro-discuss.md`, `templates/`

### C11 [core] — The process follows the level: `small` gets targeted tests plus one short independent check, `risky` gets the full lean process
- **Observe:** Drive the lean flow in `workflows/` for a `small` phase and for a `risky` phase. `small`:
  the recording holds the build, a targeted test step, and exactly one check by an agent other than
  the builder whose prompt limits it to two or three criteria; no full verifier run and no full
  suite. `risky`: the recording holds the criteria author, one builder, and an independent full
  verification of every criterion, with the limit of C4 and the re-check of C9.
- **Fails if:** a `small` phase skips the independent check or has the builder check its own work, a
  `small` check covers the whole bar, or a `risky` phase is checked on fewer than all its criteria at
  the first verify.
- **Files:** `workflows/`, `commands/`, `agents/`, `lib/`

### C12 [core] — A lean phase is planned and built by one Opus agent, after a plan-blind agent has written the criteria
- **Observe:** Drive the lean plan and build flow in `workflows/` for a `risky` phase under each shipped
  model profile with no per-role override. The recording shows, in order: a criteria-author call whose
  prompt forbids reading the plan and that runs before any planning; then exactly one agent that both
  plans and builds the phase, on the Opus tier, whose prompt carries CRITERIA.md read-only; then a
  verifier that is a separate agent and is told not to read the plan. There is no researcher call, no
  separate planner call, no `parallel` fan-out of executors and no worktree isolation. On a
  local-model session (ADR-067) every role inherits the session model instead.
- **Fails if:** research or a separate planner still runs in lean, the work is split among several
  executors, the builder runs below Opus under a shipped profile, the criteria are written after or by
  the builder, or the builder verifies its own work.
- **Files:** `workflows/`, `commands/`, `agents/`, `lib/`

### C13 [core] — A lean build still lands one stamped commit per task, so an interrupted run resumes
- **Observe:** Drive the lean build flow in `workflows/` twice for a four-task phase. Run 1: the builder
  prompt requires one atomic commit per task with the `(phase NN tK)` stamp. Run 2: the scripted
  replies report stamped commits for t1 and t2 only; the builder is asked for t3 and t4 only. Run 3:
  the builder reports success but the stamp check reports t4 without a stamp; the run ends as a
  failure, not a pass.
- **Fails if:** a resumed run redoes tasks that already have a stamped commit, the builder may land
  one commit for the whole phase, or a task with no stamped commit passes silently.
- **Files:** `workflows/`, `agents/`, `lib/`

### C14 [core] — In a lean project the full suite runs once, at milestone close, and nowhere else
- **Observe:** In a lean project with default settings and a declared suite command, take a phase to
  verified through a first run and a re-check with no full-suite receipt: `ac phase verify` accepts,
  and the phase reads "full check pending". `ac milestone complete` refuses until the full suite has
  passed on the milestone tip, then stops refusing on that ground. In the workflow recordings of C11
  and C12, no lean prompt (builder, verifier, re-check, `small` check) directs a run of the full suite;
  they direct the targeted test set.
- **Fails if:** a lean phase needs or runs the full suite to verify, the re-check adds a suite run,
  the milestone closes without a full-suite pass on its tip, or lean adds a second suite run of its own.
- **Files:** `bin/ac.mjs`, `lib/`, `workflows/`, `agents/`, `commands/`

### C15 [core] — `ac stats` reports wall time, agent time, tokens by model and by role, per run and per phase, in both modes
- **Observe:** Build recorded run data in the form `ac stats` reads (as `tests/` builds it), with a
  redirected config dir, for a lean project and for a plain project: two phases, two runs in one of
  them, two models, three roles, known token counts per record, and two agents whose times overlap.
  `ac stats`, `ac stats --by role`, `ac stats --by phase` and their `--json` forms print, for each run
  and each phase: wall time, agent time, tokens per model, tokens per role. Every figure equals the
  fixture's known value; the per-model, per-role and per-phase totals agree with each other; agent
  time is the sum of the agents' own durations and exceeds wall time for the overlapping pair. The
  report has the same shape in the lean and the plain project.
- **Fails if:** a dimension is missing or only totals are shown, `--by role` or `--by phase` is
  refused or ignored, agent time just repeats wall time, tokens of one model or role are folded into
  another, or the report works in one mode only.
- **Files:** `bin/ac.mjs`, `lib/`

### C16 [core] — `ac stats` gives an API-equivalent cost with its price table, and never prices an unknown model at zero
- **Observe:** With the fixture of C15, `ac stats` prints the price table it used and a cost per run
  and per phase. Recompute each cost from the printed prices and the printed token counts: it matches
  within rounding, in the text and in `--json`. Add records for a model id that has no price: the
  report names that model as having no known price, and every total that includes it says it is
  incomplete, in the text and in `--json`.
- **Fails if:** a cost is shown with no price table, the cost cannot be reproduced from the printed
  figures, an unpriced model adds 0 to a total that still reads as complete, or its tokens vanish.
- **Files:** `bin/ac.mjs`, `lib/`

### C17 [core] — `ac stats` reports verify runs and the first-verify result, with failed quick checks counted apart
- **Observe:** In a lean and in a plain project give one phase a verdict history of: a verifier FAIL,
  three failed quick checks (`stage: cheap`), then a verifier PASS; give a second phase a single
  verifier PASS. `ac stats --by phase` (text and `--json`) reports for the first phase 2 verify runs,
  3 failed quick checks as a separate figure, and first-verify result FAIL; for the second, 1 verify
  run, 0 failed quick checks, first-verify result PASS. The per-run view shows the same figures for
  the run each belongs to.
- **Fails if:** the first phase reads as 5 verify runs, quick-check failures are dropped, the
  first-verify result is taken from the last run, or the figures appear in one mode only.
- **Files:** `bin/ac.mjs`, `lib/`

### C18 [suite] [core] — The whole test suite passes, with tests for the new engine behaviour
- **Observe:** `ac suite run` (the project's full suite, `node --test` over `tests/`) exits 0 on the
  phase's final commit with a clean tree and a non-zero count of tests run. The suite includes tests
  that exercise the lean limit, the serious and not-serious outcomes, the narrow re-check, the opt-out
  path and the new `ac stats` figures: breaking any one of those behaviours by hand in a scratch copy
  turns at least one test red.
- **Fails if:** any test fails or is skipped to get green, the suite collects zero tests, or one of
  the behaviours above can be broken with the suite still green.
- **Files:** `tests/`, `lib/`, `bin/ac.mjs`, `workflows/`
