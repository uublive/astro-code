# Decisions — astro-code

> Append-only ADR-lite log. Each entry: what we decided, why, and what we rejected.
> Add entries with `ac decision add "<title>" --why "…" --rejected "…"` or
> `/astro-decision`. Agents read this so past decisions are respected, not relitigated.

## ADR-001 — Dependency-free ESM-only Node ≥22 substrate
_2026-06-05_

**Why:** Claude Code 4.8 runs the framework directly; no build/transpile/bundler and node: builtins only keeps it lean, auditable, and instantly runnable

**Rejected:** TypeScript + build step; runtime deps for CLI/arg parsing

## ADR-002 — Orphan-branch git compare-and-swap for all shared state
_2026-06-05_

**Why:** lib/shared.mjs transact() makes numbering, decisions, and canon collision-proof across developers using a non-force push whose rejection is the mutual exclusion — no server, no gh, works on any remote

**Rejected:** server-side coordination; local-only numbering; gh API

## ADR-003 — Project-global phase numbering (never restart per milestone)
_2026-06-05_

**Why:** registry claims allocate max+1 across the whole project to prevent the milestone-1-twice counter-reset drift

**Rejected:** per-milestone phase counters

## ADR-004 — Plain-file state owned by the CLI; ROADMAP.md generated
_2026-06-05_

**Why:** all .astrocode JSON is mutated only through lock-guarded lib helpers; the human-readable roadmap is rendered, never the source of truth

## ADR-005 — Workflow-tool execution: dependency waves + worktree isolation + sole integrator
_2026-06-05_

**Why:** parallel executors run in isolated worktrees; the integrator is the only git actor (Workflow scripts can't run git) and folds waves onto the branch; same-file tasks are never co-scheduled

**Rejected:** parallel agents committing to one working tree (caused integration collisions)

## ADR-006 — Two-gate phase closure: AI verifies, only humans accept
_2026-06-05_

**Why:** the AI verifier reaches verified at best; ac phase accept refuses unless verified, so a human UAT gate is required to reach complete

**Rejected:** AI auto-closing phases

## ADR-007 — GitFlow mapping: milestone = feature branch (Option A)
_2026-06-05_

**Why:** User-chosen model: each milestone is one feature/m<N> branch off develop, phases commit on it, milestone complete = PR to develop. Simplest and matches the original proposal

**Rejected:** Option B (phase = feature, milestone = release/<N>); long-lived milestone branches must be kept small to avoid develop drift

## ADR-008 — Without the Workflow tool, execution degrades to sequential — never parallel-without-isolation
_2026-06-05_

**Why:** The Workflow path is the only place parallel-safe execution is done deterministically (worktree isolation + integrator). When the Workflow tool is unavailable, the Agent-tool fallback runs tasks one-at-a-time in dependency order (one atomic commit each) so parallel agents can never commit to the same working tree — the root cause of the integration conflicts

**Rejected:** re-implementing the worktree+integrator orchestration in markdown prose (fragile); hybrid auto-strategy in the fallback

## ADR-009 — GitFlow exposed as separate 'ac flow' commands, not by extending lifecycle commands
_2026-06-05_

**Why:** Branching stays decoupled from the planning lifecycle (milestone new / phase add untouched); GitFlow is opt-in per action via explicit ac flow subcommands and gitflow.enabled config. Keeps each command a thin, inspectable git wrapper

**Rejected:** auto-creating branches inside ac milestone new / ac phase add (couples lifecycle to branching)

## ADR-010 — GitFlow Option A: .astrocode state stays on the milestone feature branch (defer orphan-roadmap migration)
_2026-06-05_

**Why:** Phase 3 is pure branch automation; .astrocode roadmap/state lives on the milestone feature branch and merges to develop at close. Moving the roadmap to the shared orphan branch is a separate, later phase (todo.md phasing)

**Rejected:** moving the roadmap onto the astro-registry orphan branch now (too big for branch-automation phase)

## ADR-011 — Opt-in forge CLI for PRs; pure-git pr:none default
_2026-06-11_

**Why:** PR creation defaults to push + compare URL (pure git, any remote); gh/glab run only when gitflow.pr opts in AND the CLI is installed, degrading gracefully to the URL. The never-gh canon constraint protects the registry, which forge CLIs never touch

**Rejected:** pure-git-only phase (defers value); GitLab push-options (forge-specific)

## ADR-012 — Releases are develop-to-main PRs tagged v<milestone>; no release/* branches
_2026-06-11_

**Why:** Under Option A the milestone feature branch already plays the stabilization role, so release branches add ceremony without benefit; tags derive from the project-global milestone number (v3, hotfix patches v3.1) with zero config

**Rejected:** full release start/finish branch pair; user-supplied semver; calver

## ADR-013 — Hotfixes consume no registry numbers
_2026-06-11_

**Why:** hotfix/<user-slug> is named directly so the emergency path works fully offline; push rejection already prevents cross-developer branch collisions and the v<N>.<k> tag carries identity

**Rejected:** a dedicated hotfix claim type (remote round-trip on an emergency path); consuming project-global phase numbers

## ADR-014 — Wave-conflict healing is drop-and-rerun at the integrated tip — never rebase
_2026-06-11_

**Why:** A conflicted worktree branch was written against a stale tip; rescuing it textually is the proven phase-04 trap (auto-merge stacked duplicate helpers with no conflict markers). Re-running the task sequentially on-branch is always semantically fresh and cannot conflict by construction; healed waves are test-gated before the next wave proceeds

**Rejected:** rebase rung with test gate (tests-green does not prove no stale/duplicated code); raw rebase acceptance; skip-and-continue on re-run failure

## ADR-015 — Stale fork-base branches always route to the heal ladder — clean cherry-picks prove nothing
_2026-06-11_

**Why:** Only the integrator advances HEAD, so HEAD at integration time IS the correct fork base; merge-base(HEAD, branch) != HEAD means stale. Phase-04 showed auto-merge can stack duplicate code with zero conflict markers, so textual cleanliness never overrides staleness

**Rejected:** cherry-pick stale branches behind a test gate; warn-only advisories; threading expected-base SHAs through the script

## ADR-016 — File-ownership enforcement is hard only on intra-wave collision
_2026-06-11_

**Why:** Overflow into a file claimed by another task in the same wave is the real co-scheduling hazard and routes to the heal ladder; overflow into unclaimed files integrates with a named warning advisory plus the wave test gate (legitimate out-of-file fixes like phase-04 t14 must not be rejected)

**Rejected:** blanket-hard enforcement (rejects legitimate fixes); warn-only (leaves the phase-04 t5 hazard open)

## ADR-017 — Task commits stamp '(phase NN tK)' in the subject; a found stamp means done on re-run
_2026-06-12_

**Why:** Codifies the suffix executors already converged on (visible in oneline logs, plain-grep matchable, retroactively compatible with pre-feature phases); Discover checks stamps and skips done tasks so /astro-execute is resumable, with the end-of-phase verifier as the backstop for wrongly-skipped work and a missing stamp merely re-running the task (safe-over-fast)

**Rejected:** git trailers (invisible in oneline, no retro match); pre-flight suite or file-touch checks before trusting a stamp

## ADR-018 — RED-test tasks never statically import missing symbols — dynamic-import is the canonical test-first pattern
_2026-06-12_

**Why:** A static import of a not-yet-existing export crashes the whole test file at module load, pushing executors to implement the export and overflow their declared file (the phase-04 t5 trap); await import inside async tests fails only the new tests at call time, preserving test-first cadence and one-file ownership. Test-after serialization stays allowed when explicitly chosen

**Rejected:** test tasks declaring the impl file (blurs ownership); abandoning test-first

## ADR-019 — Worktree-hostile environments: honor use_worktrees + adaptive sequential downgrade
_2026-06-15_

**Why:** The harness creates one git worktree per parallel agent; under wide waves the concurrent 'git worktree add' calls lose a lock race so a majority fail with 'not in a git repository' while a few succeed. The execute-phase workflow now (1) honors config.use_worktrees=false via args to force sequential up front, and (2) latches a sequential downgrade for the rest of a run once a parallel wave shows majority worktree failure — so the failure noise happens at most once and correctness (on-branch commits) is always preserved

**Rejected:** leaving use_worktrees as dead config; per-wave re-run only (repeats the failure noise every wave); throttling the harness's worktree creation (not controllable from the script)

## ADR-020 — M3 'trustworthy self-judgment' opened for the verify-hardening directive; P9 hardens astro-verify (goal-derived criteria + adversarial verification), P10 (per-phase effort dial) is QUEUED and must not start until P9 is accepted
_2026-07-11_

**Why:** Terminal-Bench 2.0 finding: internal verify PASSed work ground-truth scored 0.0; in real projects there is no external verifier so false-PASS silently ships broken work

## ADR-021 — Goal-derived CRITERIA.md is the verifier's bar: a plan-blind agent derives falsifiable, goal-sourced success criteria (each with a concrete observation method) as a NEW FIRST stage of /astro-plan, before the researcher fan-out. The verifier checks ONLY goal + CRITERIA.md + independently-gathered evidence (run the thing, test behavior); it is FORBIDDEN to read PLAN.md or trust task/commit summaries. Overall PASS requires every criterion to independently pass. ACCEPTANCE.md stays the human-UAT doc for /astro-accept
_2026-07-11_

**Why:** Terminal-Bench 2.0: internal verify PASSed work ground-truth scored 0.0. Plan-derived acceptance is self-referential and the verifier re-read the plan and agreed — 'goal-backward' degraded to 'trust the plan'. Structural independence (criteria precede and are separate from the plan; verifier blind to the plan) beats relying on the verifier's willpower, which is exactly what failed

**Rejected:** B repurpose ACCEPTANCE.md (over-couples the AI gate and human UAT into one doc); C verifier self-derives criteria at verify time with no artifact (bar not reviewable pre-execution, cannot catch a bad goal early, independence rests on prompt discipline only)

## ADR-022 — Per-phase effort dial: an AUTOMATED verify->remediate loop in execute-phase, bounded by the level's max cycles AND stop-on-no-progress (no new commit, or the failing-criteria set didn't shrink -> bail to human FAIL). A remediation pass reuses astro-executor scoped to ONLY the unmet criteria + the verifier's evidence, then re-verifies with the P9 adversarial verifier. Levels light/standard/deep map to 0/1/3 cycles (deep also opus tier for execute+verify); research stays 3 angles at every level. Reaches 'verified' at best -> human /astro-accept still closes (REQ-006). effort is an additive roadmap-entry field, default standard
_2026-07-11_

**Why:** Quota tokens are the scarce resource; spend depth on verify->remediate cycles (proven to converge), NOT wider planning fan-outs. Safe to automate only because ADR-021 made the verifier's PASS/FAIL trustworthy

**Rejected:** raw per-phase token budget (hard to choose a number); a new astro-remediator agent (extra surface vs scoping the executor); widening research at high effort (the wrong place to spend); re-running failing tasks unchanged (reproduces the failure)

## ADR-023 — Kit commands use the astro-kit-<verb> naming convention (astro-kit-new, astro-kit-publish, astro-kit-convert)
_2026-08-19_

**Why:** Groups all kit commands as a coherent family in the slash-command list and scales as more are added; chosen over the astro-<verb>-kit suffix form. New kit commands MUST follow this prefix.

## ADR-024 — astro-kit-convert reuses the astro-kit-new scaffold (shared templates/kit tree + vendored tools) rather than forking scaffolding
_2026-08-19_

**Why:** One source of truth for kit anatomy; convert = scaffold + port + parity layer. Prevents drift between the two kit-creation paths.

## ADR-025 — Kit-conversion feature parity is proven by a golden-fixture parity contract: capture the source's real outputs on representative inputs, then the converted kit must reproduce equivalent (normalized) outputs, checked as falsifiable CRITERIA
_2026-08-19_

**Why:** Parity must be measured against the original's actual behavior, not asserted by a human checklist; normalization is limited to declared benign nondeterminism so parity can't be silently loosened.

## ADR-026 — Sequential phases execute as ONE warm batched astro-executor (all tasks flattened in dependency order, one atomic stamped commit per task) when >=2 executable tasks; per-task is the escape hatch (execMode/lean_execution=false) and the worktree-hostile downgrade path
_2026-08-21_

**Why:** Eliminates the per-task cold-start + canon/CONTEXT/PLAN re-read that made small phases far slower than plain Claude Code; preserves ADR-017 stamps/resumability and falls back to per-task for any task the batch fails to commit.

## ADR-027 — The wave integrator is the single documented exception to the opus→sonnet-only rule: models.integrator hard-defaults to haiku (a floor, not an inherit), and integrateWave bails per-BRANCH to the existing heal ladder at executor tier. Every profile (max sonnet, balanced/fast haiku) carries the role so a profile switch cannot leave it unset. Heal re-runs, teardown and the healed-wave test gate stay at models.executor.
_2026-08-22_

**Why:** The integrator is mechanical git, not judgment: with branch→task mapping reduced to an ADR-017 stamp grep, a schema-pinned return, destructive teardown restricted to this-run clean picks and cross-checked script-side via a tornDown subset assertion, and ADR-014/015 routing anything non-clean to drop-and-rerun, the cheap tier has no quality-critical decision left to get wrong. Pinning it to sonnet would have been a literal no-op — models.executor is already sonnet under balanced and fast — so the milestone's win required the carve-out. Bail is per-branch because resolveHealList re-runs every task not confirmed integrated, so stopping the wave early costs more in executor-tier heals than the cheap tier saves.

## ADR-028 — The healed-wave test gate reports THREE outcomes via a required ranSuite flag: no runnable suite (ranSuite:false) lets the wave proceed UNPROVEN behind a loud advisory and still tears down healed branches; a suite that ran and failed — including a load/collect/compile error — still stops the phase as an integration failure.
_2026-08-23_

**Why:** passed was schema-required with no way to say 'this project has no tests', so the gate agent had to guess and a guess of false aborted the whole phase over a suite that never existed — non-deterministically, since the same repo could pass one run and fail the next. Failing closed is wrong here because the gate protects against a bad heal, and a project with no tests has nothing to protect; the end-of-phase verifier remains the backstop. The no-suite path deliberately shares the green-gate branch so teardown still runs — short-circuiting would strand worktree-* branches and false-FAIL the verifier's rev-list check (the phase-05 UAT gap). A suite that exists but cannot be collected stays a hard failure (ADR-020 non-compiling wave boundary).

## ADR-029 — The ac CLI validates flags against a per-verb allowlist on the shared/destructive verbs (canon push, decision add, registry init, phase accept, phase reject) and dies on anything unknown; ac canon push gains a real --dry-run that reads the registry via snapshot() and publishes nothing.
_2026-08-23_

**Why:** parseArgs collected any --x into flags and no verb ever validated them, so an unknown or typo'd flag was silently discarded and the command ran with DEFAULT behavior. Combined with --dry-run not existing, that made 'ac canon push --dry-run' perform a real publish to the branch the whole team reads — the safest-sounding invocation was the most dangerous one, and it was hit in practice on the ocp project. The check runs before any side-effecting work so a typo can never half-apply. Scoped per-verb rather than globally because blanket enforcement would break existing invocations on read-only verbs for no safety gain.

**Rejected:** Global unknown-flag rejection for every verb (breaks harmless stray flags on read-only commands); implementing --dry-run alone (leaves every other typo silently degrading to default behavior); warn-only on unknown flags (a warning on stderr is exactly what gets missed in an agent transcript)

## ADR-030 — Optional external-service integrations live ONLY in the prose layer (commands/agents) and reach the service ONLY through MCP tools — never through lib/, bin/, workflows/, imports, subprocesses, or config keys; absence of the tools is silent, a failing call says so once
_2026-08-23_

**Why:** Keeps the tool standalone-by-construction rather than standalone-by-intention: if no executable code path can reference the service, there is nothing to break when it is absent, and REQ-001's dependency-free substrate stays structurally true. Detection must probe deferred tools (toolset check, then one ToolSearch) because a connected-but-unloaded MCP tool is otherwise indistinguishable from an uninstalled one, and that failure mode looks exactly like correct degradation. Absence is expected and must be invisible; a configured-but-broken server is a real problem and must not stay silent.

**Rejected:** Importing or shelling to the service (hard dependency); a config key toggling the integration (a second source of truth that drifts from actual tool availability); restating the integration rules in each command (drift bait — they live once in templates/ and are referenced); treating a failed call the same as an absent tool (hides a broken server indefinitely)

## ADR-031 — The implementer sees the acceptance bar: execPrompt, healPrompt and batchPrompt all carry CRITERIA.md read-only, with an explicit 'implement the goal, not the criterion text' caution. The verify->remediate re-verify gains a focusIds hint that REDIRECTS adversarial depth to the just-remediated criteria while still independently observing EVERY criterion.
_2026-08-25_

**Why:** Measured on a real project: half of all execute runs failed first-pass verification and cost 2.1x as a result (47min vs 22min mean), and the remediation loop was catching genuine severe defects (an indexing step that soft-deleted every other live policy, a sync tool run on a worker thread against a module-level connection). The failures were structural, not verifier strictness: the executor implemented against PLAN.md and was judged against a pre-registered bar it had never read, while the planner had already aimed every task at that bar. ADR-021 constrains the VERIFIER to stay plan-blind and gather its own evidence; it never required the implementer to be criteria-blind, and showing the acceptance test to whoever writes the code is ordinary engineering. Coverage on re-verify stays total because the stop-on-no-progress bail compares the COMPLETE failing-criteria set across cycles: narrowing re-verify to the previously-failing ids would make a remediation that fixes one criterion while breaking another invisible, and could return passed=true on a phase the cycle just broke.

**Rejected:** Scoping the re-verify to only the failing criteria (defeats the cross-cycle regression comparison the no-progress bail depends on — the exact false-PASS mode ADR-020/021 exist to prevent); folding the bar into OBEY (would also steer the integrator, teardown and test gate, none of which implement anything); weakening or skipping the verify gate to save time (the loop was catching real data-loss bugs); giving the executor PLAN.md-derived acceptance instead (self-referential — the whole point of ADR-021 is that the bar precedes and is independent of the plan)

## ADR-032 — Execution is pipelined against planning: /astro-execute launches the NEXT phase's plan-phase workflow concurrently when that phase is pending, unplanned and passes the ac phase context discuss gate. Phases are sized as the largest chunk with ONE coherent verifiable goal. The fast lane is /astro-fast (renamed from /astro-alex, no alias).
_2026-08-25_

**Why:** Measured on a real project, deduped from transcripts: 9.9h of workflow across 19 runs, of which execution was 8.1h (49min mean) against 1.8h for planning (12min mean). Planning phase N+1 needs nothing from executing phase N, so serializing them wastes ~12min per phase for no benefit. Per-phase fixed overhead (one discuss round, one plan run, one execute run, one verify pass, one human accept) is largely independent of phase size, so two small phases cost roughly twice one merged phase for the same code — but merging is bounded by verifiability: a phase whose criteria cannot be stated as one coherent bar is too big, and verification degrades into a checklist, which is what ADR-021 exists to prevent. The pipelined plan is hard-gated on ac phase context printing ready, because auto-planning an undiscussed phase would defeat the discuss gate.

**Rejected:** Auto-planning the next phase unconditionally (defeats the discuss gate); keeping /astro-alex as a deprecated alias (no alias precedent survives in the repo and the installer prunes renamed commands cleanly, so an alias file would be new phantom surface); merging phases purely to reduce overhead (unbounded merging makes the verify gate a checklist); reordering the human accept gates to overlap phases (REQ-006 closes phases one at a time)

## ADR-033 — Phase acceptance records accepted_kind ('human' | 'agent') alongside accepted_by; an autonomous signer MUST pass 'ac phase accept <p> --agent <name>', which records kind=agent and prints an AGENT marker. Provenance is DECLARED, never detected.
_2026-08-25_

**Why:** REQ-006 is the two-gate guarantee: the AI verifier reaches verified, only a human accept reaches complete. accepted_by defaulted to the repo's git identity, so an agent accepting on the operator's behalf was recorded AS the operator — and --by only renamed the signer, so a machine signature and a human one had the identical shape. The guarantee was therefore unauditable from the record: nothing on disk could distinguish the gate REQ-006 requires from a machine rubber-stamping itself. It cannot be auto-detected — when the operator accepts, their assistant runs the same command, so both paths are an agent invoking ac and the only difference (whether a human made the judgement) lives outside the process; sniffing it would manufacture false confidence in the one record the guarantee rests on. Default stays human because every acceptance to date was genuinely the operator's, and defaulting to unknown would retroactively cast doubt on correct records; the burden sits on the agent path instead.

**Rejected:** Auto-detecting agent context from env or harness signals (impossible in principle — the human's own accepts also run through an agent, so any signal produces false confidence); reusing --by with an agent name (a bare string is indistinguishable from a human with an unusual name, which is the defect); defaulting accepted_kind to 'unattested' (retroactively casts doubt on historically-correct human sign-offs); blocking agents from accepting at all (unattended benchmark and autonomous runs are legitimate — the record just has to say so)

## ADR-034 — ac canon pull preserves and reports local-only ADRs instead of overwriting DECISIONS.md wholesale; the ADR-032 pipeline gate emits one line when it does not fire, and the ordering trap (the next phase must be discussed BEFORE executing the current one) is documented in astro-execute and surfaced by astro-status.
_2026-08-25_

**Why:** Found by the v0.11.0 benchmark. (1) DECISIONS.md is append-only and ac decision add is assumed to be its only writer, but that invariant is unenforced and astro-code's OWN planner emitted a task writing an ADR directly into the file; canon pull then overwrote it from the registry and printed success, canon push refuses to publish DECISIONS.md so there was no repair path, and ac decision add reissued the same id because numbering comes from the shared branch. Three steps, each reporting success, ending in silent data loss. A pull is a refresh, not a reset. (2) The pipeline gate requires the next phase to be discussed, but the documented loop order leaves it undiscussed at execute time, so the feature could never fire; and because the gate was silent when unmet, correctly-gated-off, model-skipped and broken were indistinguishable — the benchmark could only detect it by front-loading every discussion.

**Rejected:** Aborting the pull on divergence (canon pull is best-effort inside /astro-execute; failing it would block execution over a recoverable condition); teaching canon push to publish DECISIONS.md (bulk-pushing an append-only log loses concurrent entries — the reason addDecision uses CAS append); moving the pipeline launch into workflows/execute-phase.mjs (the script would have to nest a workflow, sharing the concurrency cap, so the plan would no longer be genuinely concurrent with execution)

## ADR-035 — ADR-027 is REVERTED: no role runs haiku, integrator included — every profile and the workflow floor are sonnet. Independently, the integrator prompt forbids unscoped destructive git in the shared tree and pins branches[] to SOURCE branches; a phase that discovers ZERO tasks is a hard FAIL; plan artifacts are committed by /astro-plan; ac init gitignores .claude/worktrees/; and /astro-discuss records agent-authored briefs.
_2026-08-25_

**Why:** Benchmark #2 inverted ADR-027's premise. The carve-out argued the integrator was mechanical git with no quality-critical decision left to get wrong. Its cherry-pick JUDGEMENT at haiku was in fact sound — per-branch stale classification correct and well-argued — but it is the ONLY role that runs git in the SHARED main working tree, where untracked files include other phases' completed plan artifacts. It ran a bare 'git stash -u' and never popped it, destroying a finished PLAN/CRITERIA/ACCEPTANCE set, and it filled branches[] with the target branch instead of the sources, aborting a phase whose work had integrated correctly. It is the role with the largest destructive surface, not the smallest. The saving never justified that: executor is already sonnet under balanced and fast, so the carve-out bought one cheap agent per wave and cost a destroyed plan and a dead phase. The zero-task hole is the reason the damage went unseen for four steps — every field of the resulting run read benign and indistinguishable from a small sequential phase, so it is now a hard failure that names the likely cause. Tier is not a substitute for a guard: the prohibitions apply at any model tier.

**Rejected:** Keeping haiku and relying only on the prompt prohibition (two independent defects in one role in one run is enough evidence, and the tier saved nothing measurable); treating the stash incident as operator error (the shared tree is the integrator's designed workplace and sonnet executors already used the correct scoped 'git stash push -- <path>' + pop form); making zero tasks a warning rather than a failure (a warning is what the benign no-op already effectively was); writing the gitignore entry inside initPlanning (lib must not write outside .astrocode/ — it dirtied the tree and made 'ac flow branch' refuse straight after a scaffold)

## ADR-036 — ac preflight warns when local HEAD has diverged from its upstream, and /astro-execute runs it before launching. Advisory only — exit 0 always, silent when in sync, never blocks.
_2026-08-25_

**Why:** The harness creates each parallel executor's worktree by forking the REMOTE branch, not local HEAD, so any unpushed commit makes an entire wave read STALE at integration: ADR-015 correctly refuses the cherry-pick, the heal ladder re-runs every task sequentially, and the phase still reports PASS. Benchmark #2 lost 17 task-executions this way across three phases, while the one phase that launched with HEAD == upstream healed 0 of 11. astro-code cannot fix the fork base — isolation:'worktree' exposes no control and the workflow script runs no git (ADR-008) — but it can stop the condition being invisible: its only other trace is 'executed' exceeding 'tasks' in a JSON payload nobody reads, and nothing in the human-facing verdict mentions that half a wave was discarded. Silent when in sync so the common case adds no noise, and advisory rather than a gate because the operator may legitimately intend to run unpushed.

**Rejected:** Blocking the run on divergence (the operator may have a good reason, and a hard gate on an advisory condition invites --force habits); fixing it in the workflow script (it runs no git, ADR-008); leaving it to prose in astro-execute alone (every 'the model should remember to check X' in this framework has eventually not happened — the ToolSearch probe and the pipeline gate both silently never fired); auto-pushing on the user's behalf (an outward-facing action astro-code has no mandate to take)

## ADR-037 — ADR-034's canon-pull rescue anchors to true end-of-input so a preserved ADR keeps its body, not just its heading; the discuss gate accepts ADR-035's agent marker as well as the human one and exposes contextAuthor(); and every remaining haiku recommendation is purged from the agent-facing docs the ADR-035 revert missed.
_2026-08-26_

**Why:** Benchmark #3. All three were shipped fixes that looked fixed. (1) The rescue regex used a bare end-of-line anchor under the /m flag with a lazy quantifier, so it stopped at the first line break: the heading survived and the date, Why and Rejected were silently dropped, while the message still claimed a full rescue — and a verifier grepping for the ADR id, which is what the check prescribed, passed either way. It failed always for an ADR at EOF, the common case for an append-only log. (2) /astro-discuss instructed agents to write '<!-- astro-discuss: captured by agent: X -->' but the gate regex required 'captured' to be followed immediately by '-->', so an agent-discussed phase read as stub, /astro-plan treated it as undiscussed, and ADR-032's pipeline gate could never be satisfied by an agent-authored discussion — the feature was inert in exactly the configuration it was added for, with a fully green suite and no test covering it. (3) /astro-config still listed haiku as the integrator default and offered it explicitly, a one-command documented path back to the defect ADR-035 exists to prevent, while lib/models.mjs comments contradicted the sonnet values directly beneath them.

**Rejected:** Widening the discuss marker to any comment (the gate must still reject an undiscussed file, and a test now pins that); treating the haiku doc references as cosmetic (they are live agent-facing instruction text, not comments — the runtime was correct and the guidance still steered users back to the defect); leaving the canon truncation as partial-loss-is-better-than-total-loss (a message claiming a full rescue while dropping the substance is worse than a visible failure)

## ADR-038 — Discover's per-task 'file' field is REQUIRED, and the strategy decision returns a strategyReason plus wildcardTasks so a sequential run says WHY; the batch executor treats its stamp grep as the authority over its own belief and amends rather than reporting unstamped; the destructive-git prohibition extends from the integrator to every executor prompt; and /astro-execute sweeps for leaked worktree/branch refs after a run.
_2026-08-26_

**Why:** Benchmark #3. (1) Discover omitted 'file' for all 24 tasks of one phase and supplied it for all 17 of another, same models and plan format. A task with no file claims the '*' wildcard, the wildcard collides with everything including another wildcard, so buildWaves admitted one task per wave: 24 singleton waves, maxWidth 1, and the strategy rule chose sequential for a phase three times the parallel threshold. It reported passed and nothing said why — the worst shape for a benchmark whose central question is whether the parallel path engaged. (2) A batched phase produced 25 commits with zero ADR-017 stamps while reporting every task committed; the test asserting the stamp requirement passed because it checks the prompt string, not the commits. Unstamped commits are invisible to the integrator's branch-to-task mapping and to resumability, which saved 29 re-executions elsewhere in the same run. (3) An executor ran 'git stash -u && git rebase main && git stash pop' inside its own worktree — not the ADR-035 regression, but refs/stash is repository-wide and the && chain means a conflict skips the pop and strands an unscoped stash on the shared stack, exactly where a destroyed plan went in run #2. (4) A worktree and its branch survived a run reporting clean teardown, invisible because .gitignore correctly hides .claude/worktrees/ so git status stays clean.

**Rejected:** Treating a missing file field as acceptable and silently degrading (the fail-safe is defensible; being silent about it is not — a capability loss must not look like a property of the phase); asserting stamps in the workflow script (it runs no git, ADR-008, so the batch agent's own grep is the only available check); auto-deleting leaked refs (a preserved branch may be the only copy of a failed heal under ADR-014, so the sweep reports and shows whether HEAD supersedes it)

## ADR-039 — ac decision add unions the shared DECISIONS.md with local-only entries instead of seeding from the shared copy alone; a local ADR whose id collides with a DIFFERENT shared decision is preserved under a fresh id; both rescues are reported on stderr. canonPull and addDecision now share one unionLocalOnly helper.
_2026-08-26_

**Why:** Reported from a live project and reproduced: addDecision seeded its base from files[DECISIONS_FILE] whenever the registry had a copy, ignoring the working-tree file entirely, then wrote the result over it. A project with 101 local ADRs and 3 in the registry lost 98 on the next add — silently, behind a success line. Numbering then restarted from the registry's count and REISSUED ids that already existed locally, so the survivors collided too. ADR-034 fixed exactly this hazard in canonPull and left it in addDecision, which is the far more common path; fixing one path and not its twin is why it survived. canonPush deliberately never publishes DECISIONS.md, so anything written outside ac decision add — by hand, by an executor task, or before the registry existed — lives only locally and was precisely what got destroyed; unioning also repairs that, because the local-only entries now reach the registry on the next add instead of needing a manual re-add.

**Rejected:** Keying the union on id alone (a local ADR-001 and a different shared ADR-001 are two real decisions; dropping either is the bug); deduping on exact text (formatting drift would duplicate every entry, so comparison is on normalised substance); making canonPush publish DECISIONS.md (bulk-pushing an append-only log loses concurrent entries — the reason addDecision uses a CAS append); leaving the rescue silent (silence is what let the original destruction go unnoticed for an entire session)

## ADR-040 — The parallel executor fast-forwards its own worktree onto the working branch before it starts, so a wave forked behind the tip repairs itself instead of being discarded and re-run.
_2026-08-26_

**Why:** Benchmark #4. ADR-036 diagnosed the stale-fork-base waste correctly and then closed the wrong door: it concluded astro-code "cannot fix the fork base" because `isolation:'worktree'` exposes no control and the script runs no git (ADR-008). Both are true of the SCRIPT and neither is true of the EXECUTOR, which has Bash and is standing in the worktree — the fix was available the whole time, one layer down. That run also falsified ADR-036's model of the cause: it attributes the stale base to the harness forking the REMOTE, which predicts a run launched with HEAD == upstream never goes stale. Run #4 honoured that precondition on all 16 launches — `ac preflight` silent every time, equality verified directly, zero commits during any phase — and still discarded 74 of 223 executions, 50% overhead, with one phase healing all 11 of its tasks. Two sibling worktrees in the SAME wave disagreed with each other, one at merge-base == HEAD and one two commits behind, which no remote-forking rule can produce. The base is racy and the operator cannot influence it, so preflight — correct, and kept — cannot prevent this. The waste also has a second, worse face: an executor forked behind the tip cannot see the dependencies its task declares, so it correctly refuses to commit, produces no branch, and becomes invisible to a heal ladder keyed on branches — five of thirteen runs silently dropped a task that way while reporting `skipped: []` and a passing verdict, and one export was lost permanently across ten green phases. Fixing the base fixes the visible waste and that silent hole at once. The repair is safe because of WHEN it runs: at task start the branch has no commits of its own, so the working branch is strictly ahead and `merge --ff-only` cannot conflict or invent a merge commit; if the branch somehow does carry work, ff-only refuses with HEAD untouched and the executor is told to stop and report, because that state is impossible at task start. Verified on a scratch repo across all three paths: stale worktree fast-forwards and then sees the earlier wave's files, an already-current worktree is a no-op at exit 0, and a worktree carrying its own commit is refused at exit 128 with HEAD unchanged.

**Rejected:** `git rebase` (equivalent when there is nothing to rebase and dangerous the moment there is — ADR-038 caught an executor stranding a repository-wide stash around exactly that command); `git pull` (reaches the network for what is a local-ref problem); teaching the integrator to cherry-pick stale branches anyway (a clean pick proves nothing — ADR-015 exists because phase-04 stacked duplicate helpers with zero conflict markers, so this trades a costly-but-correct outcome for a cheap wrong one); doing it in the script (ADR-008, and the script cannot see which worktree an agent got); relaxing ADR-015's staleness refusal (it is the safety net that made this defect visible at all, and it stays — the executor sync means it should now rarely fire, not that it is redundant); auto-pushing between waves to advance the remote (ADR-036 already rejected acting outward on the user's behalf, and the intra-wave disagreement shows the remote is not the whole cause anyway)

## ADR-041 — A phase FAILS unless every executable task landed a stamped commit: one mechanical stamp-audit agent runs after the waves and before verify, and a missing stamp sets integrationFailed rather than passing silently.
_2026-08-27_

**Why:** Benchmark #4: in 3 of the 4 phases that had one, the task whose only job was wiring modules into the public entry point produced no commit — and the run reported skipped:[], stoppedReason:'passed', verdict.passed:true. Nothing compared executed against tasks. The planner had begun defensively coding around it, writing 'phase 3's and phase 4's barrel tasks may or may not have run' into a later task's body, which is the clearest sign the framework was lying to its callers. Result in astrobench4: 70 modules in src/, 41 reachable through the barrel, with 2505 tests green because tests import modules directly. ADR-040 removes most of the cause by fast-forwarding each worktree before it starts; this is the backstop that makes a recurrence loud instead of silent, and it also catches the independent case of a commit landing without its ADR-017 stamp, which breaks branch-to-task mapping and resumability. The message names both causes rather than guessing, because a stamp grep cannot tell them apart.

**Rejected:** Comparing executed to tasks in the script (executed counts agent returns, not commits — an agent that returns success without committing is exactly the failure mode, so it would miss it); warning instead of failing (a warning is what the benign no-op already effectively was); running the audit in the workflow script (ADR-008 — no git there); auditing after an integration failure (the work never reached the tree, so it would report noise, not signal)

## ADR-042 — readTree returns null when a tree cannot be read instead of an empty map, snapshot propagates that as unreadable, and transact refuses to write when the base is unreadable OR when an existing tip's tree reads as empty.
_2026-08-27_

**Why:** Twice a live shared registry was destroyed by ac decision add: registry.json (172 claims) and DECISIONS.md (109 ADRs) deleted, every step reporting success, the second time from the correct project root with an intact local file. Cause: readTree returned an empty Map when ls-tree FAILED, which transact could not distinguish from 'this branch has no files'. It then built the next tree from that empty base, added only its own update, and committed it WITH the real tip as parent — so the push was a clean fast-forward and was ACCEPTED rather than rejected. Nothing errored. This is distinct from ADR-039, which fixed DECISIONS.md content being clobbered; that fix could not help because it operates on file contents while this destroys the whole tree. A tip that exists but whose tree reads as empty is also refused: an initialised registry always carries at least one file, so an empty read is far more likely a partial fetch than a real state.

**Rejected:** A guard asserting no sibling is dropped (unreachable as written — transact seeds  from , so with an empty base there is nothing to detect a drop against; shipping a safety net that cannot fire is the exact failure pattern this project keeps hitting); force-pushing a repaired tree automatically (the operator must see that the remote diverged); treating an unreadable base as empty and retrying (the retry loop re-reads the same failing source, so it would destroy on a later attempt instead)

## ADR-043 — Number allocation floors on the local roadmaps, and an unreachable remote is never reported as an uninitialised registry
_2026-08-28_

**Why:** Allocation read the shared registry alone, so any drift between it and the local roadmaps handed out a number the roadmap already used. Not hypothetical: an ADR-042-era write deleted registry.json from SALESCRAFT's branch while its roadmaps ran to phase 46, so the next allocation was phase 1 — and addPhase did not even reject it, because milestones 1-2 were archived on another machine and nothing local held a 1 to collide with. nextNumber now takes the max of the registry and the local high-water mark. Separately, fetchTip flattened 'cannot reach the remote' and 'the remote has no such branch' to the same null, so claim() answered both with 'run ac registry init' — the one command that rebuilds a team registry from one developer's disk. probeBranch (ls-remote --exit-code) tells them apart; init now refuses on an unreachable remote, --force included.

**Rejected:** Rolling back the claim when addPhase throws: it treats the symptom, still burns a number, and leaves the duplicate reachable by any other caller of claim().

## ADR-044 — Durable phase notes, because ROADMAP.md is generated and hand-edits are always lost
_2026-08-28_

**Why:** ROADMAP.md is rebuilt from roadmap.json by phase add, verify, accept, effort and roadmap render, so a hand-typed '(parked: awaiting specs)' survived only until the next of those ran. Phases now carry an optional note field, set with ac phase note, that the renderer emits — the intent lives in the canonical file instead of the generated one. The rendered file also carries a generated-by comment so the next person does not hand-edit it either.

**Rejected:** Parsing hand-written text back out of ROADMAP.md on render: makes a generated artifact an input, and silently loses anything the parser does not recognise.

## ADR-045 — Technical debt is a register the verifier fills, not a list humans maintain
_2026-09-17_

**Why:** A markdown list rots because CLOSING an entry needs a human to remember: astro-code's own todo.md described GitFlow as unimplemented while lib/flow.mjs shipped it. So both ends are automated — the phase verifier files non-blocking findings (it is the highest-context observer and VERIFY_SCHEMA previously had no field for them), and an item closes when the fix or phase PAYING it is accepted. Debt never becomes a third lifecycle: it graduates into a fix or a roadmap phase. The non-blocking channel is contained in three layers (required outsideCriteria assertion, findings dropped on a FAIL, re-checked before filing) because it is the first exit the verifier has ever had that avoids failing a phase, and a doubt parked there would be a false PASS with a paper trail.

**Rejected:** A structured DEFERRED.md; a third lifecycle for debt; letting pay close the item immediately

## ADR-046 — Debt pressure is an interest-vs-principal ratio, never a count
_2026-09-17_

**Why:** A volume metric only ever rises, so it recommends paying debt on every day of the project and therefore says nothing — worse, it would punish the verifier for filing, which is the behaviour the register exists to encourage. Pressure instead weighs what debt is CHARGING you (recurrence x3, file concentration x1, age only where it compounds a recurrence x2) against the principal to clear it (small 1, medium 3, large 8). The load-bearing property, pinned by test: filing more isolated debt LOWERS the score, because a fresh finding is pure principal. Debt in code you never touch reads zero, which is the honest answer. The math lives in hooks/_astro-ctx.mjs because the statusline needs it and hooks install without lib/; lib/debt.mjs imports it rather than keeping a second copy that would drift.

**Rejected:** Weighted item count; a score that rises with volume; showing the number on the statusline unconditionally

## ADR-047 — A finding that was never real is dismissed, not dropped
_2026-09-17_

**Why:** Both close a debt item and both keep the record, so the split looks like hair-splitting until you ask what each measures. A drop is a fact about the CODE — it was true and the code moved on. A dismissal is a fact about the FEED — the verifier filed something that was not debt. Collapsing them buries the only precision signal the design has: if dismissals climb, the answer is to tighten the verifier prompt, not to work harder on the register. It would also pollute the drop reasons, which are meant to read as a history of how the codebase actually moved. ac debt score reports the false-positive rate as dismissed over resolved.

**Rejected:** One drop verb with a free-text reason; deleting dismissed items outright

## ADR-048 — The runnable-project contract is Docker convention, not a manifest: Dockerfile + docker-compose.yml with a service named 'app', a healthcheck, and a container port. It is stated in a RUN-CONTRACT.md copied verbatim into the generated project AND distilled into that project's CONVENTIONS.md (mirroring KIT-CONTRACT.md). Scaffolding is agent-authored per stack with no templates, and lands in the command layer because lib/ must not write outside .astrocode/.
_2026-09-19_

**Why:** The fleet must find the app without knowing astro-code exists, and real Docker semantics stay true even if astro-code is removed. A separate manifest is a second source of truth that can claim 'start with X' while compose says Y, with the drift invisible until a preview comes up dead — the compose file cannot lie that way because booting it IS the check. With no templates, RUN-CONTRACT.md is the only thing keeping agent-authored output consistent across projects.

## ADR-049 — Seeding is a separate script behind positive consent, never in the app's boot path and never gated on detection: it asserts one explicitly-handed variable (never NODE_ENV, never 'the database looks empty'). Fixtures are plain source loaded by running code — never a committed binary database. Seeds are idempotent, wired as a compose 'seed' service the 'app' service depends on completing successfully, delegating to the stack-native script. Reset is keyed to the volume: preview (ephemeral) always resets, local dev seeds only if empty.
_2026-09-19_

**Why:** Ephemeral previews are only better than a staging box if every preview starts from an identical known state, which requires the reset; but wiping a local developer's data on 'docker compose up' is a bug, and the volume already distinguishes the two cases. NODE_ENV reaching production as 'development' is a common accident and an empty-looking database is not evidence you may write to it, so consent must be positive and structural. A staged binary database produced a patch that could not be replayed and killed a run outright.

## ADR-050 — Fixture currency is enforced by a behavioural CRITERIA.md entry the verifier actually runs (the cold start must come up holding the state the phase's acceptance items assume), backed by the rule in CONVENTIONS.md and an advisory diff check for lanes that skip verify. Explicitly NOT a hard build gate. ACCEPTANCE.md items must name the precondition state they assume.
_2026-09-19_

**Why:** A convention nobody checks is the known failure mode, but the only thing a build gate can mechanically see is that a file changed when a migration changed — forgeable by touching the file, and false-failing on correct work built differently, which is the exact structural check astro-criteria-author is forbidden to write. Behavioural criteria fail the phase instead of emitting a warning, matching the precedent that debt is a register the verifier fills (ADR-045) and kit parity is proven as falsifiable criteria (ADR-025). The advisory check exists solely because criteria never fire in /astro-fast, where the verifier self-derives its bar.

## ADR-051 — Two run-contract choices this plan settled: RUN_SEED strict-equality consent and a bounded 2-attempt repair budget, plus adopt's wrap-never-rewrite/ask-before-rename rule for an existing seed and web service name
_2026-09-19_

**Why:** ADR-048/049/050 left these specifics to the planner rather than pinning them; phase 16's plan pins them once here so parallel tasks (t1-t8) converge on identical values instead of each task inventing its own, and the choices are recorded where future phases can find the reasoning rather than only the pinned-values table.

**Rejected:** SEED/SEED_ENV as the consent variable name (confusable with an environment name like NODE_ENV); a multi-condition safety ladder for consent (rots first and is unreviewable across arbitrary stacks); unbounded repair retry (C7 fails it, and a looping agent is indistinguishable from a stuck one); editing an adopted project's own seed command in place (breaks the command a developer types daily, C6); silently renaming an existing web service to 'app' (breaks the project's CI without telling anyone)

## ADR-052 — The fixture-currency advisory check is its own ac verb in ac preflight's posture (exit 0 always, silent when clean), wired into /astro-execute after the waves AND into /astro-fast, scoped to the phase's own ADR-017 stamped commits. Data-model paths and seed source are declared in RUN-CONTRACT.md; a project with no declaration is reported as 'not checked', never as clean. Findings are both reported in the run summary and filed as debt. The criteria-author gets a standing, outcome-shaped rule keyed on the goal implying persisted state.
_2026-09-19_

**Why:** The check must fire without anyone remembering, so it takes the slot ADR-041's stamp audit already occupies, where the diff exists and the phase is not yet verified. /astro-fast is the lane ADR-050 named as the reason this layer exists at all — it has no criteria-author, so omitting it there leaves exactly the gap. Stamped commits scope the diff to THIS phase, where branch-versus-base would blame the last phase to run for an earlier one's schema change. A missing declaration must be distinguishable from a clean result, because a project that never opted in looking identical to one that passed is this phase's own failure mode in miniature. The criteria-author is plan-blind and pre-implementation, so it cannot read a diff and must infer from the goal it already reads.

## ADR-053 — Canon sync is refuse-first and content-identified: pull REFUSES to overwrite a diverged CONVENTIONS.md (naming push or an explicit force) instead of merging prose; a decision is identified by normalized CONTENT excluding its date stamp and tolerating dash variants, with strict equality only and never similarity; a genuine same-id-different-content collision REFUSES and reports both rather than renumbering anything; editing a published decision is refused with supersession explained; ac decision add publishes CONVENTIONS.md too; duplicates are detected always but collapsed only on explicit request; and pull reports per file what it changed versus left alone.
_2026-09-19_

**Why:** The canon is read by every planner, executor and verifier before it acts, so corruption is silent and total. Prose three-way merge was rejected despite being possible: conflict markers in the one file agents read as canon would be read as rules. Refusing to renumber removes the failure mode instead of reporting it, because decision numbers are cited by other files and a moved number silently points at nothing. Content identity excluding the date stamp is what lets the same decision recorded on two machines converge rather than collide. Auto-collapse was rejected on a precedent already set elsewhere: an automatic similarity-driven merge was deliberately removed because destructive wrong merges outweighed the convenience, leaving only exact-normalized auto-merge. The immutability rule that projects currently rediscover by corrupting their own canon becomes something the tool teaches and enforces.

## ADR-054 — Fixture-currency specifics this plan pinned: `ac fixtures check [--phase <N>]` as the sole verb/flag; a live-but-empty `<!-- astro-code: fixtures-declaration -->` marker block with `data-model:`/`seed:` keys in `RUN-CONTRACT.md`; stdout-only output using `⚠` (fired) and `⊡` (not checked), with silence as the clean signal; and a phase-invariant debt title
_2026-09-19_

**Why:** ADR-050/052 settled the three layers (canon rule, behavioural criterion, advisory `ac` verb) but deliberately left the verb name, the declaration format and the output shape open; phase 17's plan pins them once here so the doc task, the engine, both scaffolding commands and both rehearsals converge on identical values instead of each inventing its own. Recording the reasoning here, not only in the plan's pinned-values table, keeps it findable once the plan itself is stale.

**Rejected:** a placeholder example declaration shipped live in the template (an un-filled copy would read as declared, i.e. clean — this phase's own failure mode); glob or heuristic inference of data-model paths (D5 — a wrong guess is worse than an honest "not checked"); the phase number or a SHA in the debt title (breaks `dedupeKey`, turning a repeat sighting into a second item); and filing the finding from command prose instead of the verb itself (duplicates the logic across two lanes that already differ in structure).

## ADR-055 — Human-facing agent output leads with the change and keeps evidence beneath it; machine-read artifacts (PLAN.md, CRITERIA.md) stay dense. The verifier keeps writing full evidence and the COMMAND summarises it. Every human-facing reporting slot states a line budget or a silence rule, asserted by a guard test on slot shape; free-form narration gets a canon rule that is explicitly labelled unenforced. The Voice rule ships to generated projects via templates/CONVENTIONS.md.
_2026-09-20_

**Why:** The framework had the instinct but not the principle: eleven ad-hoc per-slot brevity instructions existed only where someone had previously been buried, and the single global voice rule ('high explanatory density') governs code comments and pushes the other way, with no counterpart for writing to a human. The split that matters is things that change what the reader does versus evidence that work happened; the noise is almost entirely the second. Machine-read artifacts are exempt because their detail is what caught real bugs a green suite missed — the failure was relaying that detail into a human channel, not producing it. Enforcement stops at slot shape because whether a paragraph earned its place is not mechanically testable and a word-count gate would produce worse writing; saying so plainly is preferable to implying coverage that does not exist.

## ADR-056 — The backlog is a first-class object peer to fixes and debt, never a debt status or a milestone-less phase
_2026-09-21_

**Why:** ac debt score measures what debt CHARGES you (recurrence, concentration) against principal. A backlog item has no file and no recurrence, so every one filed reads as pure principal and pushes the score down — putting ideas in the debt register corrupts the one number in the system that carries signal. Secondary: drop/dismiss do not map to an idea (it was never 'not true'), and debt's integrity claim is that the verifier files it, which human wishes would break. The rejected alternative from issue #16 — a phase with no milestone — is worse again: the registry, milestone complete, the loop and the statusline would each have to learn a new case, whereas a peer object touches none of them.

**Rejected:** a 'parked' phase status or milestone-less phase tier (issue #16); an idea-flavoured debt entry; a priority field (every backlog grows one and every one becomes meaningless — ordering, if ever needed, comes from earned recurrence like debt, not self-report)

## ADR-057 — The personal principle store lives in the user's home (~/.astro/principles/), outside every project, optionally synced through the user's own private git repo — a deliberate exception to ADR-048's 'lib/ never writes outside .astrocode/'
_2026-09-24 · at b5df0e4_

**Why:** One developer's principles, patterns, preferences and antipatterns must follow them across projects and machines without landing in a teammate's clone; a shared project only gets a principle when it is promoted into its canon on purpose. ac tune and ac install already write outside .astrocode/, so the rule becomes explicit about its exceptions rather than silently broken.

**Rejected:** Storing it in the repo's .astrocode/ (leaks personal preferences to the team); local-only with no sync (container and laptop drift apart); a bare configurable path with no sync logic (concurrent writes clobber).

## ADR-058 — Human data is authoritative over machine proposals: the machine only ever proposes principles; a proposal counts once the user accepts it; anything that re-proposes may refresh still-proposed entries but never touches an accepted, rejected or edited one; rejections are kept with their reason
_2026-09-24 · at b5df0e4_

**Why:** The point of Second Nature is a system the user understands and controls. Accepting is the moment a principle starts governing agents, so it must be a human act; a remembered rejection stops the same proposal returning. Adopted from the forge knowledge graph's existing principle for AI suggestions.

## ADR-059 — Principle-store specifics this plan pinned: one-file-per-entry Markdown format with a fixed header key order, conflict markers always read as damage; exact-id-wins resolution with unique-prefix fallback and ambiguity/none errors naming candidates; --edit and flag forms both refuse on unchanged text, matching git's commit-template rule; the store becomes a git repo only after `ac principles remote`, detected by .git presence (never isRepo, to avoid a dotfiles-managed $HOME), a failed fetch stops the sync outright (unreachable is never empty), and a genuine conflict is written to conflicts/<id>.<sha>.md rather than left as markers or silently resolved; a promotion is an appended record on the entry, never a move or a copy
_2026-09-24 · at 8708356_

**Why:** pins the exact shape lib/principlemd.mjs, lib/principles.mjs and lib/principlesync.mjs implement, so a later change to any of them has a canon line to check against

**Rejected:** YAML front matter (zero-deps rule, and the header shape doesn't need a parser); a JSON index file (one file per entry is what makes different-entry merges conflict-free by construction); orphan-branch CAS sync like the team registry (a personal store has exactly one owner across many machines — nothing to arbitrate); automatic conflict resolution (a human's considered edit must never be silently overwritten)

## ADR-060 — Principle-capture specifics this plan pinned: single spec at templates/principle-capture.md; SURPRISES.jsonl + the verb-owned gate; rejections persisted on the roadmap entry with declared kind; ac milestone harvest as the sweep's only read, ADR window from the previous close; verify's forge capture deleted without replacement
_2026-09-24 · at 789361b_

**Why:** phase 23's four capture moments and the milestone sweep all need the same lift/volume/one-line/human-only rules and the same evidence shape; pinning the invocation, storage and read paths once here keeps every command and the templates spec converging on identical values instead of each command inventing its own, and keeps the record findable once the plan itself is stale

**Rejected:** a per-command copy of the capture rules (drift bait — the two copies would diverge and one of them would be wrong); execute proposing principles directly instead of only recording a surprise note (execute is not a human-answered moment, ADR-058); reading reject reasons from state.blockers (transient scratch, not durable evidence the milestone sweep can rely on); guessing a session id when none reaches a command (checked: hooks, hosts, stats — none carry one)

## ADR-061 — Principle review specifics: exact-equality dedupe, surfaced-only overlap, append-only sightings, merged terminal state, sync unions sightings, reopen needs a reason
_2026-09-24 · at c42e814_

**Why:** Phase 24 pinned the exact mechanics before wave 2 implemented them: (1) exact = normalised string equality only, never a Jaccard/embedding score — a similarity-driven auto-merge destroyed data before (ADR-053 precedent); (2) overlap = at least 2 shared non-stopword tokens (plural-folded), surfaced via ac principles match and never acted on automatically — the capturing agent or a human decides; (3) sighting: is a new repeatable header key, append-only, rendered after history and kept OUT of it so an accepted/rejected entry's history stays byte-identical after a sighting, and so two machines can append offline and merge with no conflict; sightingCount counts only the repeats, never the founding capture; (4) the parser now enforces HEADER_KEYS order as damage, closing a gap ADR-059 always claimed but never checked; (5) merged/merged-into is a new terminal status mirroring superseded/superseded-by (its own key, not an overload), and merge always writes the survivor first so a crash between the two writes can only duplicate evidence, never lose it; (6) sync's resolveMergeConflicts calls reconcileRevisions, which strips sightings, defers to the unchanged compareRevisions for the lifecycle, then unions sightings back in on any non-conflict outcome; (7) reopen (the only way back from rejected) requires a reason, exactly like reject/retire/amend.

**Rejected:** Reusing lib/registry.mjs's classifyMatch (whole-statement Jaccard >= 0.5) was rejected: it misses C4's case where two statements share only 2 of 8 content words yet are unmistakably the same idea, and it cannot explain which words matched. A float overlap score was rejected for the same reason a score was rejected elsewhere in this codebase (ADR-053): no threshold to tune, no explanation, no deps. Auto-merging on overlap was rejected — D1 requires a human or agent judgement, never a silent merge on similarity. A plain sighting COUNTER field was rejected: it cannot be sync-merged the way an array of records with a deterministic union can. A history line per sighting was rejected: it would make an accepted/rejected entry's history diverge on every repeat, breaking C2's byte-identical-history guarantee. Per-entry evidence caps were rejected: capping would mean rewriting or dropping OLD sighting lines, breaking the append-only property two machines' syncs depend on. Reusing reject or superseded-by for a duplicate was rejected: a rejection means 'no', a duplicate means 'yes, but keep the other wording' — conflating them would make a later exact re-proposal of the duplicate's wording land as a rejection instead of a sighting on the survivor.

## ADR-062 — Retrieval specifics phase 25 pinned: structural scope match (AND across stack/work/files dimensions, OR within one, rules bypass scope, only accepted entries served); `ac principles brief/ask/cite` never run principlesSync (hot path of every task/session start); stack detection is manifest-presence only with an `.astrocode/config.json` override that REPLACES detection; canon-clash is a keyword-overlap candidate only (phase 24's matcher reused, never forked), promotion-into-this-project suppresses it, canon always wins; the usage log lives at `<store>/.local/usage.jsonl`, ids only, per-machine and unsynced; the verifier sees hard rules only and a violation is a non-blocking finding, never a criterion failure; every forge read call site (D3 of this phase's CONTEXT.md) is replaced by one `ac principles ask`/`brief` call
_2026-09-24 · at 44366a3_

**Why:** phases 25's plan pinned these mechanics before wave 2+ implemented them, so a later change to lib/stack.mjs, lib/principlebrief.mjs, lib/principleask.mjs, lib/principlecanon.mjs, lib/principleusage.mjs or lib/retrieval.mjs has a canon line to check against. AND-across-dimensions (never OR) is what stops an "any tag overlaps anything" matcher from drowning a shortlist in noise. Never syncing on brief/ask/cite is what keeps a hook from ever waiting on a `git fetch`. The config override REPLACES rather than merges because a monorepo root's manifest can legitimately lie about a subproject's stack, and merging would make that lie unfixable. Canon-clash stays a candidate, never a resolution, for the same reason ADR-053/058 already settled elsewhere: an automatic merge on similarity is destructive and has already caused data loss in this codebase. The usage log is per-machine (`.local/`, already gitignored) because an append-only file is not merge-safe under git without phase-24-style reconciliation, and building that twice was rejected as premature. The verifier stays non-blocking on personal rules because CRITERIA.md is the sole pass/fail bar (ADR-021) and a personal preference must never gate a phase.

**Rejected:** Syncing brief/ask/cite like every other principles verb (rejected — the hot-path cost is the whole reason this phase exists, and an open conflict still surfaces on stderr without blocking); merging the config stack override into detection instead of replacing it (rejected — an unfixable lie is worse than an override that occasionally over-corrects); resolving canon-clash automatically by whichever text is "newer" (rejected — D5 requires an agent or human judgement, canon always wins, nothing is silently reconciled); syncing the usage log now (deferred on purpose — phase-24-style reconciliation for an append-only file is real work with no forcing function yet); embeddings for `ask` (rejected outright by CONTEXT — no external service, no embeddings, ever, in `lib/`).

## ADR-063 — Transcript-miner specifics this plan pinned: read-only scan with an explicit --advance commit step; the per-machine watermark lives under the store's gitignored .local/mine/ holding only pointers and hashes, never transcript text; a chunked reader with a 4 MiB per-line cap so one huge line can never force an unbounded read; per-host human-turn rules (Claude isMeta/isSidechain/origin/entrypoint, Codex payload.type/originator) with headless-session detection on both; one group-key function over token sets plus polarity (never a similarity score) with recurrence counted by distinct session, not raw repeats; an exact store match becomes a sighting and never a fresh candidate; MINE_CAP is guarded against the capture spec's own per-sweep number; the statusline/banner nudge is stat-only, Claude-only and never cached.
_2026-09-24 · at 7ba528e_

**Why:** so a re-plan of this area starts from what was actually decided, not from re-deriving it

**Rejected:** auto-advancing on read (a failed lift would then never get retried); storing excerpts in the watermark (secrets/PII would then live outside the redacted store); a new ~/.astro/mine/ home-dir exception (the store's own .local/ already exists and is already gitignored); reusing lib/stats.mjs's whole-file jsonLines reader (a multi-GB transcript would risk the heap); prefix-matching Claude's lossy project slug (it would silently read another project's sessions); a similarity score for grouping steers (ADR-053 already settled that trap once); a cached unswept-session count (it would go stale the instant a sweep ran); a fifth host-adapter contract point for transcript discovery (kept local to lib/transcripts.mjs until a third host needs it)

## ADR-064 — The transcript miner judges no meaning: ac principles mine is mechanical (human turns, redaction, exact-normalised collapse, exact-store sightings, pointer-only carry-over, a per-sweep batch budget) and the /astro-mine agent does all semantic work — grouping restatements across phrasings and languages, keeping opposite instructions apart, ignoring content-free replies, judging explicit rules, counting distinct sessions, qualifying (≥2 sessions or one explicit rule), the cap of 10, and naming which turns to carry forward
_2026-09-25 · at 57e2d04_

**Why:** Two verify rounds showed that any word-list grouping breaks on the next phrasing (don't/dont, X not Y vs prefer X over Y) and on any language outside the list; the reasoning agent already in the loop handles meaning in any language, and ac stays deterministic, zero-dep and testable on what it still owns

**Rejected:** More contrast/contraction patterns (never converges); a bilingual cue list (breaks on the third language); embeddings or an LLM call inside ac (REQ-001, no hosted dependency)

## ADR-065 — astro-code does not import the forge knowledge graph: the personal principle store starts clean, from what astro-code itself captures. Forge only READS the store, through the versioned read contract, and switches its own graph off on its side.
_2026-09-25 · at 52c817b_

**Why:** The user does not want the old forge data carried over; an importer, its export schema and an interim MCP export command would be kept alive only to move data nobody wants, and every one of them is forge coupling astro-code otherwise no longer has

**Rejected:** The phase-27 importer as built (forge export schema v1, ac principles import --from-forge, /astro-forge-import): working, but it serves data the user chose to leave behind

## ADR-066 — The healed-wave test gate requires a count of tests executed (skipped/todo excluded) and fails closed: a runner that ran zero tests, or a missing/malformed count, stops the phase; only a project with no runner at all keeps ADR-028's unproven path
_2026-09-25 · at 2817db4_

**Why:** passed is vacuously true for a suite that collects nothing, so a wave that lost its tests passed the gate built to catch it (#79); a lost test dir and a brand-new project look the same to the gate, and the gate only runs after a heal or overflow, when proof matters most

## ADR-067 — On a local-model session every subagent runs on the session's model with no reasoning effort: ac resolves every role to the inherit tier, and the workflows pass no model — overriding the config, the deep escalation and the integrator floor; detection is ANTHROPIC_BASE_URL off anthropic.com or a non-Claude ANTHROPIC_MODEL, forced either way by ASTRO_LOCAL_MODEL
_2026-09-25 · at 2cc006f_

**Why:** A local endpoint serves one model and none of the Claude tiers, so every subagent given an explicit tier failed with a model-name error; inheriting the session model is the one choice that always works there. The stored config is never changed, so leaving the local model restores the tiers. Per-role local mapping (e.g. executors on a coder model) is deliberately deferred.

## ADR-068 — Extra MCP tools for astro-code's agents are set per user in ~/.astro/config.json agent_tools (agent name or * → list of mcp__ tool names) and merged into each agent's tools line on every install/update; only MCP names are accepted, and a bad entry is a warning, never an install failure
_2026-09-27 · at 83a054f_

**Why:** The agents are installed once per machine and shared by every project, so a per-project key would have no single project to read at install time; a hand edit of the installed agent was erased by the next install/update (#93). Accepting only MCP names widens what a role can reach through a server the user installed without ever widening its built-in permissions (the verifier never gets Write).

## ADR-069 — Challenge mode is one shared method (templates/challenge.md) applied by /astro-new-project, /astro-adopt, /astro-discuss --challenge and /astro-challenge: rounds of every unblocked decision as a numbered text message with a recommendation each, facts looked up never asked, answers saved after every round, a checkpoint each round, unknowns kept open. A challenge-discussed CONTEXT.md keeps the line-1 discuss marker and adds a line-2 astro-challenge marker
_2026-10-02 · at 6868e19_

**Why:** Four entry points sharing one method drift if each carries a copy (the principle-capture.md precedent). Numbered text rounds work on Codex and fit 5-12 unblocked questions, which AskUserQuestion (max 4, fixed options) cannot. Saving per round keeps the /clear-safe guarantee for long sessions. A separate line-2 marker records provenance without touching the discuss-gate regex that ADR-035/037 had to fix twice

**Rejected:** Inline copies per command (drift); AskUserQuestion pages for the round (4-question cap, squeezed open answers, no picker on Codex); a single write at the end (a long session lives only in context); folding the challenge flag into the line-1 marker (re-opens the ADR-037 regex trap)

## ADR-070 — Non-Claude hosts keep one command source: the host adapter prepends a short tool-mapping note at render time instead of rewriting command bodies per host
_2026-10-07 · at 32cfd72_

**Why:** One body for every host avoids per-host copies drifting; the existing Workflow→Agent→inline tiers already degrade, so the note only has to name each Claude tool's local equivalent

**Rejected:** per-host body rewriting (fragile substitutions, divergent copies); no note at all (models stall on steps naming Claude-only tools)

## ADR-071 — astro-mods is an optional, Claude-only enforcement layer: it enforces only rules the canon already states, no command or agent depends on it, it keeps no state of its own, every feature is off by default behind its own switch, and it fails open; canon-guard and git-guard ship as PreToolUse settings hooks, the other six as mods
_2026-10-11 · at 9f04e5d_

**Why:** (a) The canon is the source of truth: a mod only enforces a rule the canon already states, and its deny message quotes that ADR or convention. (b) No command or agent body may depend on a mod; a parity test guards it (ADR-030 lineage: optional integrations are silent when absent). (c) A mod holds no state of its own and reads/writes only through ac, switches included: the plugin runs 'ac mods status --json --switches-only' at session.start. (d) Off by default, one switch per feature in ~/.astro/config.json under 'mods', beside agent_tools (ADR-068); not plugin userConfig, which is per Claude profile and invisible to settings hooks. (e) Fail open: a failing or overrunning hook, or a missing ac, lets the action through and says so once per session, via the engine's .catch. The split: features that need no per-agent knowledge (canon-guard, git-guard) are PreToolUse settings hooks, which Cursor imports too; the other six (blindfold, spawn-policy, witness, brief-section, phase-band, live-capture) are mods. One version floor for the whole plugin, Claude Code 2.1.292. Distribution is the local marketplace 'astro-code' under ~/.astro/code/mods, fanned out to every Claude config dir; claude plugin honours CLAUDE_CONFIG_DIR (verified on 2.1.292). A different marketplace already named astro-code is refused with a fix line, never re-pointed. File-type exceptions to 'every file .mjs': the plugin's modules are .js (hooks.json and validator convention, no build step), and one register.test.tsx (claude plugin test runs only *.test.ts(x); .tsx keeps a bare node --test on Node >=23 from collecting it). astro-mods is not declared an adopter extension point and backlog 2026-09-22-a-plugin-surface-for-adopters-with is neither linked nor closed: the adopter plugin surface stays an open question.

**Rejected:** plugin userConfig switches (per profile, invisible to settings hooks); one switch for the whole plugin; a public marketplace; making every feature a settings hook

## ADR-072 — A hook-kind astro-mods feature's switch is its registration: ac mods enable writes its settings-hook entry into every Claude profile (and Cursor's native hooks.json when used), disable removes it, ac install/update re-sync entries to the switches; the hook script never reads the switch
_2026-10-11 · at b0bdfde_

**Why:** A PreToolUse guard runs on every tool call; registering only when on makes an off feature cost nothing and keeps the script free of config reads, while re-sync on install/update covers profiles added later. Applies to canon-guard (phase 37) and git-guard (phase 38).

**Rejected:** one always-registered entry that reads ~/.astro/config.json on each call (a node start per tool call even when off)

## ADR-073 — Haiku is the user's choice per role: ADR-035's 'no role runs haiku' ban is lifted; ac models may set haiku for any role, and the integrator's git-safety rules from ADR-035 stay in force
_2026-10-11 · at d8b1268_

**Why:** With Haiku 5.5, a cheap model can be right for simple roles, and the model per role is the user's decision, not the framework's. ADR-035's other parts (integrator destructive-git ban, branches[] pinned to source branches, zero-task phase is a hard FAIL, plan artifacts committed by /astro-plan, gitignored worktrees, agent-authored brief marker) are unchanged.

**Rejected:** keeping the haiku ban; enforcing it at spawn time in the spawn-policy mod

## ADR-074 — Acceptance provenance is declared everywhere and witnessed where the host allows: on Claude Code with the witness mod on, a human-gate command (phase accept/reject, fix accept, the discuss 'captured' marker) counts as human only when the turn began with the human typing the matching command at the composer; otherwise witness adds --agent, and a witnessed sign-off records accepted_evidence 'composer'. Amends ADR-033's 'never detected'
_2026-10-11 · at d6b0961_

**Why:** ADR-033 rejected detection because the human's own accepts also run through an agent, so env or harness signals would manufacture false confidence. A mod sees a stronger signal ac cannot: whether the human typed the prompt that started the turn (origin.kind 'composer', PROBE.md phase 36). Requiring the specific gate command, not any human-started turn, keeps an autonomous turn the human merely kicked off from reading as a sign-off. Elsewhere (Codex, Cursor, mod off) provenance stays declared, and the record says which. Phase 41 probe outcome: the UAT AskUserQuestion answer is not attestable as human (no field names the answerer), so the signal is the typed gate command alone. Subagent calls are never witnessed. An empty-id typed command and an unknown turn stay declared. Remote Control (bridge) prompts and MCP shell tools are not witnessed. ac still never detects; the witness mod is the only detector. A typed `! ac ...` line is invisible to every witness hook (PROBE.md), so it reaches ac undeclared and is not witnessed: only the slash form (`/astro-accept <n>`, `/astro-fix-accept <id>`) earns `--witnessed composer`.

**Rejected:** any human-started turn counts (an autonomous turn would read as human); denying unwitnessed accepts (unattended runs would stall); annotating instead of correcting (the record would still say human)

_Amended 2026-10-12: phase 41 probe outcome_

_Amended 2026-10-12: publish the phase 41 remediation sentence (a typed ! ac line is never witnessed), accepted with phase 41 on 2026-10-12_

## ADR-075 — ac install and ac update install the astro-mods plugin with every mod off wherever Claude Code meets the floor, so ac mods enable/disable only flip switches and never edit settings.json; refines ADR-071's distribution, which installed the plugin on the first enable
_2026-10-12 · at 38cb91b_

**Why:** Phase 42 C6 requires that turning a mod on leaves settings.json untouched. Claude Code records a plugin install in settings.json (extraKnownMarketplaces, enabledPlugins), so the only place that write can live without breaking C6 is install itself. Every mod stays off by default (ADR-071 d), and the plugin is inert with all switches off. ensurePlugin still never runs a plugin command against a config dir that does not exist (phase 39). User decision, 2026-10-12.

**Rejected:** amending C6 to let the first enable edit settings.json; keeping phase 36's install-on-first-enable

## ADR-076 — git-guard lets a refused call through when it provably loses nothing (a clean tree for that command, or a scratch repo whose git common dir is under os.tmpdir()), checked by read-only git status only after the call is judged destructive; and a guard's message is two plain lines, its ADR quoted at most as a short tag, refining ADR-071(a) and phase 38's C9
_2026-10-14 · at a7f0599_

**Why:** A prompt the user approves every time trains them to approve without reading, so the guard must ask only when work can be lost. A clean tree loses nothing to reset --hard (to HEAD), stash, whole-tree checkout/restore or -f, and nothing untracked means git clean deletes nothing. A throwaway clone under the temp directory has no work worth a prompt, while a worktree of the real project placed there shares its stash and still counts. Only the plain shape (git <sub> alone, or after cd <literal path>) qualifies, and an unsure hit or git not answering keeps the ask, so phase 38's ask-when-unsure default stands. Deciding still spawns nothing; git runs only for a call already judged destructive. Six-line messages with rule history and ADR numbers were hard to read mid-flow (user, 2026-10-14); the history lives in MANUAL.md.

**Rejected:** Skipping reset --hard to any ref on a clean tree (it can drop commits). Treating any folder other than the project as scratch (a worktree elsewhere shares refs/stash). An env-var escape (ADR-071 keeps none). Dropping the source tag from canon-guard's deny (its reader is the agent, and phase 37's C7 pins the source).

## ADR-077 — witness: a prompt the engine delivers into the running turn (turnId set) does not start a turn, so who started it stands; and a command that names a gate only inside quoted text nothing can run is a mention, left as written. Refines ADR-074
_2026-10-14 · at eec6b8f_

**Why:** In astro-forge on 2026-10-14 the owner typed /astro-discuss 223-226 and answered every question, yet each CONTEXT.md was recorded as captured by agent: a background workflow's task notification was delivered into the running discussion turn, and witness read every prompt event as a new turn. Separately, witness rewrote any Bash command whose text contained an acceptance phrase, including echo strings, grep patterns and commit messages, so agents' searches and commit messages were corrupted mid-run. A notification that starts its own turn still reads as agent (phase 41 C2c stands), and a gate word outside quotes, or any runner that could execute quoted text (a shell, eval, ssh, the host bridge, xargs, an interpreter, a substitution), still makes the command unreadable and signed as agent.

**Rejected:** Ignoring every non-composer prompt (a notification that starts its own turn is not the human). Dropping the unreadable-text rule entirely (phase 41 found real gates hidden behind quoting and wrappers).

## ADR-078 — The balanced and fast profiles run the wave integrator on Haiku 5.5; max stays sonnet, and no profile puts haiku on a judgement role (amends ADR-035)
_2026-10-15 · at ca74200_

**Why:** ADR-035's premise was Haiku 4.5 (a bare git stash -u in the shared tree; branches[] filled with the target). Haiku 5.5, at about a twentieth of Sonnet's price, was 20/20 on benchmark #2's scenario as a fixture against Sonnet low's 19/20, with no destructive git in 141 integrator runs, and never stashed under a stash-inviting prompt (0/21; Sonnet stashed a path 19/20). It is not good enough for judgement: hard coding tasks 9/16 against 14/16, and in discover 6/20 runs put a task's file at the plan file. The ADR-035 prohibition paragraph in the integrator prompt is load-bearing (branches[] shape wrong 5/20 without it, 0/20 with it) and stays. An unset models.integrator still floors to sonnet. Haiku on any other role remains the user's per-role choice (ADR-073). Evidence: PR #133, issue #125.

**Rejected:** Haiku for discover (a silent wrong file costs more than it saves); haiku in a profile for any judgement role; dropping the prompt paragraph to save tokens; lowering the unset-key floor to haiku (a project that never set the key should not change tier unannounced).

## ADR-079 — A re-verify after a FAIL checks the previously unmet criteria first and stops with a cheap FAIL when any is still unmet; only a run that checked every criterion can mark a phase verified, and each verdict is saved in the phase folder so the next run can narrow (amends ADR-031)
_2026-10-15 · at 3ef3f5b_

**Why:** Full Opus re-runs after 1-3 small local failures were 33% of verifier cost (#129); astro-forge phase 222 was re-verified in full four times over one criterion. Checking the unmet criteria first, in the same run that goes on to full coverage when they pass, makes a still-failing re-verify cheap without a PASS ever resting on carried evidence, so ADR-031's guarantee (no false PASS from a fix that breaks another criterion) holds. A full run is forced when many criteria are unmet, CRITERIA.md changed, the saved verdict's commit is not an ancestor of HEAD, the verifier judges the fix broad, or --full is passed.

**Rejected:** Carrying a PASS into verified with a diff-impact check (a fix's indirect side effect could reach /astro-accept); a narrowed run followed by a separate full run (every pass costs two runs); narrowing only the execute loop (at standard effort it has one cycle, the repeats are hand-run /astro-verify); keeping the verdict local only (lost on a fresh clone, not auditable).

## ADR-080 — A human gate (phase accept/reject, fix accept) may cite a decision made elsewhere with --evidence "<id or URL>", stored beside the record --agent claude; a citation never makes the signer human, and prompts starting with a user-configured machine-typed prefix never count as human in any composer-gated mod (refines ADR-074)
_2026-10-15 · at 5ecfb98_

**Why:** #132: owners who approve on a separate decision board had no way to tie the agent's acceptance to their real decision, and tools that type fixed lines through tmux arrive as composer like a human. An agent can write any citation, so treating one as proof would let automation sign for the human (personal principle 1a0d); storing it as a citation keeps the record auditable while the signer stays what witness saw. The prefix list is per user (their machine's tools type the lines) and matched as a plain prefix, so one bad pattern cannot silently mark the owner's own prompts as machine-typed.

**Rejected:** Counting --evidence as human (an agent could fabricate it); regular expressions for prefixes; a per-project prefix list; honouring the prefixes in witness only (live-capture would capture machine-typed lines as the owner's rules).

**Status:** superseded by ADR-081 (2026-10-15) — the title was corrupted in the recording command (a shell rewrite inserted text into it); same decision, clean text

## ADR-081 — A human gate (phase accept/reject, fix accept) may cite a decision made elsewhere with --evidence "<id or URL>", stored beside the record; a citation never makes the signer human, and prompts starting with a user-configured machine-typed prefix never count as human in any composer-gated mod (refines ADR-074)
_2026-10-15 · at 5ecfb98_

**Why:** #132: owners who approve on a separate decision board had no way to tie the agent's acceptance to their real decision, and tools that type fixed lines through tmux arrive as composer like a human. An agent can write any citation, so treating one as proof would let automation sign for the human (personal principle 1a0d); storing it as a citation keeps the record auditable while the signer stays what witness saw. The prefix list is per user (their machine's tools type the lines) and matched as a plain prefix, so one bad pattern cannot silently mark the owner's own prompts as machine-typed.

**Rejected:** Counting --evidence as human (an agent could fabricate it); regular expressions for prefixes; a per-project prefix list; honouring the prefixes in witness only (live-capture would capture machine-typed lines as the owner's rules).

## ADR-082 — git-guard denies and never asks, on every host; a destructive git call it cannot show to be scoped is refused, and a call it cannot read at all (an expanded subcommand, a shell fed on stdin, nesting three deep) runs (amends phase 38 and ADR-076)
_2026-10-15 · at c98cbd1_

**Why:** Phase 38 chose ask on Claude Code from a -p probe where an ask acted as a refusal. A Workflow agent inside an interactive session is not -p: its ask goes to the user and the whole run waits, so unattended runs stalled for hours on false alarms (a mutation-test script refused because a comment said restore and the script started with $P). A deny reaches the agent at once with the scoped alternative, and nothing waits. Matching the text for git plus a destructive word anywhere caused most false alarms, so unreadable calls now run; destructive calls the parser does see stay refused.

**Rejected:** Removing git-guard (loses the guard against the bare stash that destroyed a completed plan); keeping ask with fewer false alarms (any ask still stalls an unattended run); denying unreadable calls too (an agent cannot rephrase a refusal it cannot understand).

## ADR-083 — Test-strength evidence comes from a deterministic mutation tool (ac mutate), scoped to the phase's changed files under a time cap; the verifier only triages survivors, and falls back to AI-invented mutants only when no tool is installed
_2026-10-21 · at 00220f3_

**Why:** A verifier inventing mutants by hand has no closed list and no natural end (Waupaca phase 23 C11 took hours, every round found new survivors); a tool's list is reproducible and bounded (phase 47, Matteo)

## ADR-084 — When a mutation tool is installed, the verifier never hand-invents mutants: wherever it would, it runs ac mutate and triages survivors; only [mutation]-tagged criteria get the code pass bar (amends ADR-083), and ac mutate scopes to the lines the phase changed and to the phase's own tests by default
_2026-10-22 · at 4551842_

**Why:** Waupaca phase 26: whole-file scope gave 15,022 mutants and a 13-minute full-suite baseline outlasted the cap, while untagged criteria kept the verifier in endless hand-made rounds (phase 48, Matteo)

## ADR-085 — The mutation tool's result is the code-checked bar for every test-strength criterion, tagged or not: when the verifier uses ac mutate for a criterion it marks it test-strength in the verdict, ac verdict record then applies the [mutation] gate, and the mark is sticky for the phase (amends ADR-084's tag-only gate)
_2026-10-22 · at 8c4b061_

**Why:** Untagged criteria (Waupaca phase 26) left the verifier to decide test strength alone, the loop that never closed; the verifier declaring and code holding it needs no edits to old criteria (phase 49, Matteo)

## ADR-086 — ac install writes the additionalDirectories grant for the astro-code folder into each Claude config dir it targets (uninstall removes it) and records the config dirs it published into in ~/.astro/code/published.json, so ac doctor reports only real drift
_2026-10-23 · at 2bdd61b_

**Why:** A doctor that warns on every fresh install is noise, and stale links in dirs install no longer targets cannot be found without a record of where it published (phase 50 planning, Matteo)

## ADR-087 — In a project with an ADR folder, ADR numbers form one registry-claimed series across DECISIONS.md and the folder: ac decision add claims the number and writes both; canon-guard refuses unclaimed numbers, ac doctor and canon check report them, and the old decision-log series is relabelled D-NNN once
_2026-10-24 · at 0fd3f92_

**Why:** Agents picking max+1 on their own branch collided five times in three days in Astrobot, and two overlapping series made ADR-103 ambiguous (phase 53, Matteo)

## ADR-088 — Verifier calibration measures the verifier's own verdict on exact ac mutate defects planted into a blind throwaway clone
_2026-10-26 · at b7a68ef_

**Why:** Phase 51 (GitHub #157). Defects come from this machine's kept ac mutate runs, never a re-run of the tool: EASY are mutants the tests killed, HARD are survivors a human judged test-gap, planted exactly (mutmut from the generated mutant source, Stryker from replacement and location; Gremlins reports no patch and is said to be unsupported). Each trial gets a fresh throwaway clone under the temp dir with the plant and a scrub of SURVIVORS.json, VERDICT.json, the calibration log and tool artefacts folded into the tip commit, so git status is clean and no commit, branch or tag names the plant; blindness is checked in code before every spawn. The verifier runs headless as the installed astro-verifier agent with the contract read from the marked sentence in astro-verify.md, and its own verdict is the measure (every CRITERIA.md id passed is a false PASS; a crash, cap or unparseable answer is invalid, never a catch). The bill is in USD from the cost Claude reports per trial (stated 3 dollar fallback), printed first, and nothing runs without --yes; --budget caps the run and defaults to 1.5 times the bill; trials run in rounds so a stop leaves every defect with k or k-1 runs. Rates are Wilson 95% intervals for the defect rate (headline) and the trial rate, with per-defect pass^k, and a set under 5 defects is marked too few to rely on, never padded. Each run appends one record to the committed .astrocode/CALIBRATION.jsonl, with defects stored by key only, comparable through defect_set_hash. Calibration is on demand (/astro-calibrate), never in the loop, and never writes phase state, so ADR-006 stands.

**Rejected:** Re-running the mutation tool inside calibrate (expensive, needs the tool, grades a different commit). A fresh-init copy with no history (no phase commits, so the verifier would FAIL structurally). A separate neutral plant commit (still points at the defect). Wald intervals (collapse to [0,0] on zero false PASSes). A pooled-trials headline rate (hides a defect caught only sometimes).

## ADR-089 — A targeted verify may mark a phase verified when every carried criterion cites the phase's latest full PASS at an ancestor commit, none of its files changed, and it is not a suite criterion (unless a suite receipt covers the exact clean tree) or a test-strength criterion whose mutate scope changed; carries are one hop from a full PASS and named per criterion (amends ADR-079)
_2026-10-26 · at d1ef95f_

**Why:** GitHub #140: every verify after a full PASS re-ran the whole phase, even after a one-line follow-up (phase 53's verify took about 50 minutes; targeted runs measured 1-5 units against 9-13 for full ones). #141: 16% of all test minutes re-ran suites on an identical clean tree. The floor is code: criteria whose named files the diff touched, criteria that name no file (always observed), suite criteria, and test-strength criteria whose mutate scope changed. The verifier may only widen it. ac verdict record and ac phase verify re-check every carry condition in code (lib/verdict.mjs), so a verifier cannot skip a floor criterion. A diff over MAX_TARGETED_FILES = 20 files, or one that affects over half of the criteria, runs full, as does a phase's first verify and --full. The base (the phase's most recent full PASS) is kept in VERDICT.json as base, so successive targeted verifies compare against the same full PASS and a carry never cites a targeted run. Suite receipts are local (.astrocode/.local), keyed by commit, tree and exact command, and refused on a dirty tree (untracked files included; ignored files are not checked) or a non-zero exit. ADR-079 stays in force for the re-verify after a FAIL (narrowed), and a FAIL always takes precedence over targeting (phase 52, Matteo; GitHub #140, #141)

**Rejected:** Guessing a criterion's files from prose (a false carry). Forcing a full run on any diff file no criterion names (no narrowing in practice; the suite criterion is the backstop). Carrying from the previous targeted run (a chain of carries). Committed receipts (a teammate's run is not this verifier's evidence). Accepting receipts in a full verdict (full means every criterion observed).

_Amended 2026-10-26: phase 52 plan: record the full why and the rejected alternatives the plan pins, instead of a duplicate decision_

## ADR-090 — Deferral: a human may defer failed [edge] criteria at a verify FAIL, each into a tracked fix; core and suite criteria are never deferrable, checked in code (amends ADR-079/ADR-089, what verified means)
_2026-10-28 · at ca0e3c2_

**Why:** Phases 51/52 and astrobot 104/105 spent 7-10 verify rounds because one edge criterion kept a phase from verifying while its goal was met. D1-D3 of phase 54: at a FAIL the human (never the verifier, never automatically; ac verdict defer refuses --agent) names failed criteria to defer. The core/edge tag sits in the criterion heading (### C7 [edge]) and is fixed at pre-registration: untagged means core (fail-closed), a tag added after PLAN.md was committed is refused, and a [suite] criterion is never deferrable. Each deferral opens a fix in the fix register pre-filled with the failing command and output, and VERDICT.json records the criterion as deferred with its fix id. The phase verifies when every non-deferred criterion passes (verified still means AI-checked, accepted still needs a human). Open deferred fixes are listed by /astro-accept, ac phase show, ac status and the band, and block ac milestone complete (not bypassed by --force). All of it is enforced in code (333f/ce7b): lib/verdict.mjs canDefer, verifiedGate, lib/defer.mjs.

**Rejected:** Automatic deferral of any kind; deferral by the verifier; core/edge tags editable after planning (the bar could be bent after a FAIL)

## ADR-091 — Verify rounds: cheap first pass, every observed gap listed, a broad claim checked in code, remediation overlapped in a worktree, a setup cache, and an append-only verdict history with a flapping flag (amends ADR-079/ADR-089)
_2026-10-28 · at ca0e3c2_

**Why:** Phase 54 makes a phase reach verified in fewer, cheaper rounds without weakening core criteria. (1) A criterion may declare a Cheap: command; a cheap first pass runs the suite (through a reusable receipt, ADR-089) plus those commands, and a cheap failure ends the round with every unmet id and no expensive stage; cheap evidence can fail a run but never pass one. (2) Every criterion a run observed unmet is recorded, including on a narrowed re-verify. (3) A broad-fix claim must name files that changed and that the criteria file map ties to a criterion, else the run stays narrowed and says why. (4) With worktrees on, two verifier groups run while remediation starts in its own worktree; the integrator folds the fix only after the verdict (ADR-005/019/040 kept). (5) Declared setup steps in config.json setup.steps are cached under .astrocode/.local by commit plus exact command, with a size cap and oldest-first eviction. (6) VERDICTS.jsonl keeps every run append-only and a flapping flag marks a criterion that passed earlier and now fails, saying whether its files changed; the flag never changes a verdict. Every rule is code, not prose.

**Rejected:** Setup declared in RUN-CONTRACT.md; verifier-judged cheap order; LRU eviction (reuse must not refresh age, so the rule stays deterministic)

## ADR-092 — Challenge rounds are plain text by default; a project can set challenge.ask picker to ask them through AskUserQuestion, split at 4 per call (amends ADR-069)
_2026-11-09 · at 925511c_

**Why:** GitHub #189: a project whose rule is that every choice goes through the picker had to override the template with a hook. The owner chose text as the default (ADR-069's reasons hold: big rounds, open answers, hosts without a picker) and the picker as a per-project opt-in, with big rounds split over several pickers.

**Rejected:** Picker for every project by default (changes every existing user's interview); size-based switching between picker and text (the format would change from round to round)

## ADR-093 — Verify runs a slow test suite last: a suite whose last recorded run exceeded a threshold (10 min default, project setting) or has no timing yet runs only once every other criterion passes; a failing round reports every unmet criterion and the held-back suite as not run (amends ADR-091)
_2026-11-09 · at 6928236_

**Why:** A verify round that fails one quick criterion paid for the whole suite (Astrobot's gate is ~50 min, phase 130 on its 8th run). Holding a slow suite back removes that cost from failing rounds only; a PASS still needs the full suite on the verified commit (ADR-079/089/091).

**Rejected:** Running the race suite once per phase (weakens the full-suite PASS); a declared per-criterion slow tag (a measured duration needs no upkeep); running the suite last for every project (a fast suite would find its failures one round later)

## ADR-094 — Phase verify is fast by default: no full test suite per phase, only an auto-picked targeted test set (phase's changed tests + tests of its changed files) plus criteria; the full suite + every phase's quick re-checks run once on the milestone tip, which blocks milestone close; a project setting restores the full suite per phase (amends ADR-079/089/091/093)
_2026-11-13 · at 2897187_

**Why:** Phase 56 spent ~2.5 h in 6 verify rounds, each paying a 10-15 min suite; measured 2026-11-12: targeted tests 80 s vs suite 11.7 min, an Opus fast verify 3.5-6.3 min caught 3/3 planted defects. Owner (phase 57 discuss) trades mid-milestone release safety for speed: fast-verified phases may be accepted and released, visibly marked 'full check pending'.

## ADR-095 — Phases and milestones are tied to a feature branch through the registry claim's feature_branch field; the band shows only the current branch's work, else only mine
_2026-11-13 · at d28d80c_

**Why:** A tie is stored in the shared claim as a new field feature_branch beside the historic branch, which is never read as a tie (so old develop/main claims are untied and need no migration). Phase states: a string is tied, null is explicitly untied and overrides the milestone's tie, absent inherits the milestone's. ac flow link|unlink write it through transact (ADR-002). The tie is automatic on ac phase context <N> and ac state set active_phase while gitflow is on, HEAD is a feature/ branch, and the claim is mine and has no own key: it never overwrites, never creates or switches a branch (ADR-009), and reports on stderr only. Identity is the repo git email (else name) plus identity.aliases in ~/.astro/config.json, never in the project; a claim with no owner counts as mine. The band has three modes from ac status --json: branch (my rows tied here, +N elsewhere), mine (my open rows across milestones, +N by others; any other branch, gitflow on or off) and full (registry ref unreadable, ADR-043: unknown ownership is never read as nothing is mine). It starts no new process (ADR-071).

**Rejected:** overwriting the branch field (historic claims would all read as tied to develop/main); inferring the tie from the branch name (free-form feature names); hiding work when the registry is unreadable; an automatic milestone tie (deferred)

## ADR-096 — Heavy jobs (ac mutate, ac suite run) take a bounded share of the machine by default and run one at a time per machine: an adaptive worker budget from CPUs and free memory, a machine-wide lock that makes a second job wait, a private capped Go build cache and a per-run temp folder for mutation
_2026-11-22 · at 60d8994_

**Why:** Two kernel panics on the owner's Mac (2026-11-20, 2026-11-22) during Gremlins runs: with no config Gremlins starts a worker per CPU, each running go test on every CPU, and ac passed no bound; mutation left 89 GB in the Go build cache. Slower is acceptable, a crashed machine is not. What a PASS means is unchanged.

**Rejected:** A fixed 2 workers (wastes an idle big machine); no default limit (what crashed the Mac); refusing a second job (fails unattended runs); an early stop on survivors (partial lists cost more verify rounds)

## ADR-097 — `ac registry reconcile` retires a claim only on proof in the repo, changes an unproven claim only when a human names it, and adds the closed claim status `abandoned`, which never frees its number
_2026-12-08 · at d97d43c_

**Why:** stale `active` claims had no command to clear them (astrobot: 38 phase and 21 fix claims) and hand-editing the registry is forbidden. Pinned: an archive folder alone is proof; a claim is matched by its whole recorded content and skipped when it changed; `--apply` refuses whole when a named value is not eligible; a milestone closes only when it is below the roadmap's current one and none of its phase claims is still active; drift is reported and never fixed; an ADR moves only through `ac decision renumber`

**Rejected:** retiring on a verdict alone; freeing an abandoned number; applying the eligible names while ignoring a mistyped one; closing any non-current milestone with no active claims (it would close one claimed ahead); a second renumber implementation

## ADR-098 — Lean workflow mode is a per-project opt-in with a hard verify limit: one independent verification, one remediation, one narrow re-check per phase; after that only criteria pre-registered as serious block, and every other unmet criterion becomes a tracked fix automatically (amends ADR-079 and ADR-090 for lean projects only; every other project is unchanged)
_2026-12-28 · at 7f234dc_

**Why:** Matteo, phase 61 discuss (2026-12-28, answers 1A 2A 3A 4A): since 2026-10-28, 268 phases took 1,052 verifier runs and 81% failed the first; after two runs 168 still had a core criterion unmet and only 5 had only edge ones, so core/edge cannot say what is serious. Serious means privacy, money, data loss, security or a broken main feature; it is set in CRITERIA.md before the plan, unlabelled counts as serious, the verifier may raise it but never lower it. The phase is verified with N open points, shown at accept, and the milestone cannot close until each fix is closed or a human drops it. The re-check covers the failed criteria plus what the fix touched and carries the rest, labelled; the full suite at milestone close (ADR-094) is the safety net. The human's opt-in per project is what authorises the automatic recording.

**Rejected:** Stopping for a human to defer each point (most phases would stop); a full re-check after the fix (safer against side effects, slower); tests only for small changes (tests often miss visual mistakes, so a short independent check stays); keeping the separate researchers and planner in lean (one Opus builder plans and builds; the plan-blind criteria author stays, ADR-021); making lean the default before it is compared

