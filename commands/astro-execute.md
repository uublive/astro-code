---
description: Execute a phase wave-by-wave on the working branch — sequential, or parallel worktrees+integrator, then verify
argument-hint: <phase number or slug>
allowed-tools: Bash, Read, Write, Workflow
---

Execute phase `$ARGUMENTS`.

<!-- lean:start -->
**Lean project only** (`ac config get workflow.mode` prints `"lean"`; a plain project skips this block). Follow section **Run** of `$(ac path templates)/lean.md`: it replaces
step 1's PLAN.md check, step 4's fan-out and step 5's PASS/FAIL rules, and step 4b never runs (no phase
is planned ahead); the other steps stay as written. Report its result in **at most three lines**.
<!-- lean:end -->
1. Resolve the project root (where `.astrocode/` lives) and the phase slug from
   `ac roadmap list`. Confirm `.astrocode/phases/<slug>/PLAN.md` exists — if not,
   tell the user to run `/astro-plan <number>` first (reference the phase by its
   number, e.g. `/astro-plan 3`).
2. Mark the phase active and surface the live status: `ac state set active_phase <slug>`
   then `ac activity '⚙ executing'` (the statusline/banner pick it up). Set it again
   whenever you launch or resume the workflow (a `resumeFromRunId` call included): the
   status belongs to the run, so a resumed run must show it too. `ac state set
   active_phase` also ties the phase to the current feature branch when gitflow is on:
   relay a `⚠` tie line it prints on stderr in one line, and say nothing otherwise.
2b. **Pre-flight the fork base:** run `ac preflight`. It prints nothing when local `HEAD`
   matches its upstream, and otherwise warns that parallel executor worktrees fork from the
   REMOTE, not from `HEAD` — so a whole wave can come back STALE, be re-run through the heal
   ladder, and still report PASS. If it warns, **relay it and suggest `git push` before
   continuing, in one line**; it is advisory, so proceed if the user prefers. `ac preflight`
   prints nothing when in sync — **silence means in-sync**, so say nothing yourself when it
   is quiet. Benchmark #2 lost 17 task-executions to this across three phases; the one phase
   that launched in sync healed 0 of 11.

3. Refresh the team canon best-effort (`ac canon pull`). The workflow's agents read
   the canon + CONTEXT.md from disk — you do NOT pass them as args. A refusal or collision
   warning is **not** a failure to retry or force — report it in the run summary and
   continue, **in one line** naming the file and the two escapes, never the diff; never
   pass `--force` from an agent.
4. Run the execution fan-out. Use the **best available** mechanism (graceful fallback):
   - **Workflow tool available (preferred):** keep `args` to small scalars only — pass
     it as a real JSON object, never a string:
     ```
     Workflow({
       scriptPath: "<ac path workflows>/execute-phase.mjs",   // from `ac path workflows`
       args: { root: "<project root>", phase: "<phase slug>",
               models: <the JSON object from `ac config get models`>,
               reasoning: <the JSON object from `ac config get reasoning`>,
               effort: <the level from `ac phase effort <slug>` (see the --effort note below)>,
               full: <true only when the user passed --full; otherwise omit it>,
               useWorktrees: <the boolean from `ac config get use_worktrees`>,
               leanExecution: <the boolean from `ac config get lean_execution`> }
     })
     ```
     `useWorktrees` honors `config.use_worktrees`: set it `false` (e.g. `ac config set
     use_worktrees false`) on a worktree-hostile machine — where parallel agents fail
     with "Cannot create agent worktree: not in a git repository" — and the workflow
     runs sequentially on-branch instead of fighting the harness. (Even when `true`,
     the workflow auto-downgrades a run to sequential after the first wave where a
     majority of worktree creations fail, so the noise happens at most once.)
     `leanExecution` honors `config.lean_execution` (default **true**): a sequential
     phase with 2+ executable tasks runs as **ONE warm/batched `astro-executor`** over
     all tasks in dependency order (reads canon once, still one atomic stamped commit
     per task) instead of a cold executor per task — small phases then run about as lean
     as plain Claude Code. Turn it off with a persisted `ac config set lean_execution
     false`, or a one-off `args.execMode: "per-task"` on this call, to restore the
     original one-executor-per-task behavior.
     **Speed override:** if the user passed `--fast`, use the JSON from
     `ac models fast --preview` as the `models` arg instead (a one-off fast preset —
     sonnet everywhere except the opus verify gate and the haiku integrator — that is NOT persisted to config).
     To make it the project default instead, they'd run `ac models fast` once.
     **Effort override:** resolve the effective effort level and pass it as `args.effort`.
     Default = `ac phase effort <slug>` (the phase's stored level, or the hardcoded
     `standard` when it carries none). If the user passed `--effort <light|standard|deep>`,
     resolve `ac phase effort <slug> --effort <level>` instead — a one-off, run-scoped
     override that is NEVER written back to `roadmap.json` (mirrors `--fast`). Do NOT
     recompute model tiers here: the workflow applies `deep`→opus (executor + verifier,
     in-memory only) and the level→cycle budget itself. The level sets an **automated
     verify→remediate loop**: on a mid-phase verify FAIL the workflow re-runs the
     `astro-executor` scoped to only the unmet criteria (up to `light`=0 / `standard`=1 /
     `deep`=3 cycles) and re-verifies, **bailing early to a human-facing FAIL on
     no-progress** (HEAD didn't move, or the failing-criteria set didn't shrink). A
     re-verify after a FAIL narrows first — it re-checks the previously unmet criteria, then
     continues to full coverage in the same run (`ac verdict plan` decides; `--full` forces a
     full run), so that run still observes every criterion. A verify after a recorded full PASS
     is **targeted**: it observes only the criteria the diff since that PASS can affect and
     carries the rest, citing that PASS (`ac verdict plan` decides, and the gate re-checks every
     carry in code). It
     reaches `verified` at best — never auto-accepts (REQ-006).
     It discovers the plan's tasks + dependencies, groups them into waves, and
     executes them **on the current working branch**, picking a strategy automatically:
     small phases (or any with no parallelizable wave) run **sequentially on-branch**
     — each atomic commit is visible to the next task and to the verifier; larger,
     wide phases run each wave's tasks **in parallel inside isolated worktrees** and
     then an **integrator agent folds the wave back onto the branch** before the next
     wave (so dependencies see prior changes and nothing is stranded). The integrator
     runs at the `models.integrator` tier — **haiku 5.5 under the balanced and fast
     profiles, sonnet under max, and sonnet when the project config never mentions the
     role** (#125, amending ADR-035: the haiku 4.5 integrator ran a bare `git stash -u` in the
     shared working tree and destroyed a completed phase plan; haiku 5.5 plus the prompt's
     prohibition paragraph did neither in the trials. `ac config set models.integrator
     sonnet` opts out).
     Its job is mechanical git (a stamp-mapped cherry-pick), so the bail a user
     actually sees stays per-branch, not per-wave: a stale, peer-colliding, or
     conflicted branch is **preserved and reported** while its clean peers still land
     in the same pass, and only that branch's task is re-run through the heal ladder
     at the full `models.executor` tier — heal, the post-heal test gate, and teardown
     are never cheapened. Override with
     `args.strategy: "sequential" | "parallel"`, or tune the cutover with
     `args.seqBudget` (default 8 tasks). The verifier runs against the integrated
     branch, never a pristine `main`. It runs in the background — tell the user to
     **watch `/workflows`** for live wave-by-wave progress; you'll be notified on
     completion. If the result has `integrationFailed`, surface it **in one line plus the
     hint verbatim** and stop (do not mark the phase verified) — this also fires when the
     integrator claims a teardown outside the branches it cleanly cherry-picked in
     this run, which the script catches as a plain data check before trusting the
     agent's report.
   - **No Workflow tool, but the Agent tool is available:** without the Workflow tool
     there is no worktree isolation or integrator, so tasks run sequentially — never
     spawn parallel executors that commit to the same working tree (ADR-008). Read the
     plan's tasks + `depends_on`, produce a valid topological order, then spawn one
     `astro-executor` call at a time (NOT parallel, NOT batched in a single message) —
     each makes one atomic commit so the next task and the verifier can see prior
     changes. After all tasks complete, spawn `astro-verifier`. Tell each agent to read
     the canon + CONTEXT.md. Tell each `astro-executor` to end its commit subject with
     `(phase NN tK)` — NN is the leading number from the phase slug, tK is the task id —
     so the run is resumable if re-executed (ADR-017).
     Honor the effort dial here too: resolve the level (`ac phase effort <slug>`, or
     `ac phase effort <slug> --effort <level>` for a `--effort` one-off) and, for `deep`,
     use the opus tier for both the `astro-executor` and `astro-verifier` calls — unless
     `ac config get models` returns `inherit` (a local-model session): then spawn every
     agent with no model at all, so it runs on the session's model (in-memory
     only — never persisted). Follow `/astro-verify`'s sequence around every verify:
     `ac verdict plan <slug> --json` (add `--full` when the user passed it; its mode is full,
     narrowed after a FAIL, or targeted after a full PASS), verify, then
     `ac verdict record <slug> --result '<json>'` — so these tiers record verdicts too, passing
     the verifier's per-criterion `mutation` blocks through unchanged.
     On a verify FAIL, run the same bounded verify→remediate loop:
     re-spawn the existing `astro-executor` scoped to ONLY the unmet criteria (with the
     verifier's failing command + output as evidence, plan-blind — never a new agent type),
     one atomic commit, then re-verify — up to the level's budget (`light`=0 / `standard`=1
     / `deep`=3 cycles) and **bailing early to FAIL on no-progress** (HEAD unchanged, or the
     failing-criteria set didn't shrink).
     **Fast mode (ADR-094, the default):** a remediation executor runs only the targeted tests `ac verdict cheap`
     reported (`fast.tests`, its command), never the full suite; a red targeted set is handed to it like an unmet id, and a
     suite criterion is carried to the milestone full check, not remediated. With `verify.full_suite: phase` the rule below applies.
     **Slow suite last (ADR-093):** observe every non-suite criterion first; a slow suite runs only after every
     non-suite criterion passes, and only through `ac suite run`. Which suite is slow comes from
     `ac verdict cheap` (`held`) or `ac suite receipt` (its `slow` line), never the verifier's estimate; the
     verifier reports a suite it did not run as `held: true`. Held back is not unmet: it is never handed to the
     remediation executor, and a round with nothing unmet but a held suite verifies once more, running the
     suite, instead of remediating.
     The warm/batched executor described above is a **Workflow-tool optimization only** — at
     this tier every task is already spawned one-at-a-time by construction (ADR-008), so
     there's no per-task cold-start to eliminate and no `leanExecution` equivalent here.
   - **No subagents at all:** execute the tasks inline, in dependency order, one
     atomic commit each, then verify yourself.
4b. **Pipeline the next phase's planning (ADR-032).** Execution is the long pole — a
   measured 49min mean against 12min for planning — and planning phase N+1 needs
   *nothing* from executing phase N. So immediately after launching the execute
   workflow, and in the SAME turn, check whether the next phase is ready to plan:

   - `ac roadmap list` — is there a phase after this one with status `pending`?
   - `ac phase context <next>` — does it print `ready` (genuinely discussed)?
   - is it still unplanned (no `PLAN.md` in its phase dir)?

   If all three hold, launch `plan-phase.mjs` for that phase too, as a second
   background Workflow, using the same `models`/`root` args. Both run concurrently and
   you are notified separately. A phase that has not been discussed must NEVER be
   auto-planned — that would defeat the discuss gate.

   **When the gate is NOT met, say so in exactly one line** — e.g.
   `pipeline: phase 3 is undiscussed, not planning ahead` or `pipeline: no phase after
   this one`. Do not skip silently. Benchmarking v0.11.0 showed why: "correctly gated
   off", "the model skipped this step", and "the feature is broken" all produced no
   output whatsoever and were indistinguishable. One line makes the gate observable
   without making absence noisy.

   **Ordering trap — read this.** Under the naive loop (`discuss N → plan N → execute N →
   accept N`) phase N+1 is still undiscussed when execute N runs, so this gate NEVER
   passes and pipelining never happens. To actually get the win, run `/astro-discuss` for
   the next phase BEFORE `/astro-execute` on the current one — or discuss several phases
   up front. Suggest this to the user when the gate reports "undiscussed": it is the
   difference between the feature working and being permanently off.

   Do **not** set `ac activity` for the pipelined plan: there is one activity slot and
   the executing phase owns it. Skip this entirely if the user passed `--no-pipeline`.

   **Hold the pipelined plan's commit until this execution returns (#22).** `/astro-plan`
   step 3b says to commit plan artifacts at once — NOT while a wave is in flight. Any
   commit to the working branch mid-wave moves the base every running branch forked from.
   The integrator now integrates a branch whose files don't overlap what moved (and runs
   the test gate), but an overlapping one is still stale and re-run from scratch. The
   untracked window is safe: the integrator is forbidden any unscoped `git stash`/`git
   clean` (ADR-035). When you launch the pipelined plan, say so in one line — e.g.
   `pipeline: planning phase 4 alongside — its commit waits until this run returns` — and
   make that commit (step 3b's command) right after reporting the execute verdict.

   Two things this deliberately does not do: it never *starts* a phase (planning is
   read-only against the repo and writes only into the next phase's own directory), and
   it never reorders the human gates — you still report the execute verdict first, and
   `/astro-accept` still closes phases one at a time. If execution fails, the pipelined
   plan is simply wasted work, which is cheap and harmless.

4c. **Sweep for leaked refs (ADR-038).** After the workflow returns, run:

   ```
   git worktree list && git for-each-ref --format='%(refname:short)' refs/heads/ | grep -E '^(worktree-|main-sync)' || true
   ```

   A completed run should leave no `worktree-*` worktree or branch. Benchmark #3 found one
   of each surviving a run that reported `integrationFailed: null` and clean teardown — and
   nothing surfaced it, because `.gitignore` (correctly) hides `.claude/worktrees/`, so
   `git status` stays clean. It was caught only because a verifier volunteered it.

   **Say nothing when the sweep is clean.** If anything survives: **one line per
   surviving worktree/branch**, plus whether `git cherry HEAD <branch>` shows any `+`
   line (a change HEAD does not hold) — so the user can see whether HEAD already
   supersedes it. **Do not delete anything automatically** — a preserved branch may be
   the only copy of a failed heal (ADR-014).

   The workflow also returns `leftovers[]` (#25): each `{wave, branch, worktree, reason}`
   is something cleanup could not remove — usually a command the project's own guard
   denied, which the agents correctly did not work around. Name each one with its reason
   and, when `git cherry` shows it fully integrated, the two commands that clear it
   (`git worktree remove --force <path>` if it has one, then `git branch -D <branch>`),
   for the user to run — never run them yourself.

4d. **File the verifier's non-blocking findings as debt.** The workflow returns
   `findings[]` — things the verifier observed that no criterion covered. It has already
   gated them (only from a PASSING verdict, only where `outsideCriteria` was explicitly
   asserted), so file each one verbatim, without re-judging it:

   ```
   ac debt add "<title>" --why "<why>" --phase <number> --file <file> --cost <small|medium|large>
   ```

   Then say in **one line** how many were filed (`filed 3 debt items — \`ac debt list\``),
   or nothing at all when the array is empty. Do not list them in full: they are
   non-blocking by construction, and burying the phase verdict under them is exactly the
   noise this register exists to prevent. `ac debt add` is idempotent — a finding already
   in the register is recorded as a repeat sighting, not a duplicate.

   **Never file a finding yourself**, and never re-add one the workflow dropped. The
   filter is the safeguard that stops the debt channel becoming a way for a criterion
   failure to avoid failing the phase.

4e. **Check fixture currency (ADR-050/052).** Run `ac fixtures check`, unconditionally —
   no flag, no "if the user asks", no "when the phase looks data-related": a command nobody
   invokes fails exactly the way a convention nobody checks does (D7). It exits `0` by
   design and never blocks the verdict. Fold its output **verbatim** into the final summary
   you report in step 5 — a warning that lands in scrollback nobody opens is the same as no
   warning (D6). Silence means the fixtures are clean; a `⊡ fixtures not checked` line means
   the project has no data-model/seed declaration, which is information, not a failure. The
   check **files its own debt** on a finding — do not re-file its output with `ac debt add`,
   that would duplicate step 4d's filing path and fragment the register.

5. Clear the live status (`ac activity clear` — also clear it on an early stop or
   `integrationFailed`, **except** a stop because a workflow for this phase is already
   running: that run owns the status, so leave it set), then report the verdict. `verdict` is now a **structured object**
   — read `verdict.passed` (boolean) for PASS/FAIL and `verdict.summary` for the
   human-facing reason text (the workflow has returned by now — safe to suggest `/clear`).
   **Lead with one line**: PASS or FAIL plus the one-line cause from `verdict.summary` —
   `verdict.summary` is *summarised here, not relayed verbatim*; the verifier's long-form
   evidence was never the bug. Then the next command, one line.
   - **`verdict.passed` true** → run `ac phase verify <slug>` (marks it **verified** — the
     AI gate; it refuses without a recorded full or valid targeted verdict, and then you report that in one line
     and point at `/astro-verify <number>` instead), then tell the user to run **`/astro-accept <number>`** (by number, e.g.
     `/astro-accept 3`) for UAT sign-off, which is what actually closes the phase.
     Optionally add: state is saved to `.astrocode/`, so `/clear` before `/astro-accept`
     (or the next phase) keeps context lean and loses nothing — a suggestion, not a
     requirement.
   - **`verdict.passed` false** → **at most one line per unmet criterion** (and, when
     present, `stoppedReason: 'no-progress' | 'max-cycles'` from the verify→remediate
     loop) plus one line pointing at where the full per-criterion evidence lives (the
     workflow log — `/workflows`), **never the evidence itself**, then stop; leave the
     phase unverified.
   - **Deferrable criteria (a human's call).** When the FAIL's `verdict.summary` carries a
     `deferrable:` line (the failed `[edge]` criteria `ac verdict record` says may be deferred),
     relay it in **one line** with the command for the human to type, `ac verdict defer <number>
     <ids>`. Say nothing when there is no such line. **Only the human may run `ac verdict defer`**:
     never run it yourself, never on their behalf, never as part of a loop. It refuses an agent
     signer, and a deferral is a decision about the bar, not a repair.
   - **The assembled summary is one shape, not five separate walls of text**: **verdict
     first**, then each fold-in (4c's sweep, 4d's debt count, 4e's fixtures line) at
     exactly the one line or silence it already promises above, then the next command —
     nothing else. This is a shape rule, not a length gate: five individually-terse
     fold-ins printed one after another still read as noise if nothing orders them.
   - **Not checked** (a fold-in, after the verdict): from the result's `notChecked`, one line per
     entry (`<from>: <items>`), **at most 8 lines**, then `+N more — see /workflows`; say nothing
     when it is empty. Without a Workflow (the no-Workflow tiers), collect the same
     `skipped / not checked:` line from each executor's own summary, under the same bound. This line
     is for the human only: it is **never** passed to `/astro-verify` or the verifier (ADR-021).
   - **Record surprises for the milestone sweep — after the verdict above is already
     reported, never before, and never changes or gates it.** Unconditionally run
     `ac phase surprise <N> --healed <healed.length> --remediation-cycles
     <remediationCycles> --stopped-reason <stoppedReason> --note "<one line: what
     surprised — the heal's trap, the wrong assumption, the abandoned approach>"` —
     the verb itself decides whether any signal fired; propose nothing, print nothing
     (say nothing about it either way). This is milestone-sweep material only, not a
     principle proposal — that happens later, in a batch, when the milestone closes.

Execution + the in-workflow verifier produce a **verified** phase at best — never
**complete**. Only human UAT (`/astro-accept`) closes a phase.
