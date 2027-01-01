# Changelog

Release notes in full live on the [GitHub releases page](https://github.com/uublive/astro-code/releases).

## Unreleased

- New: the phase band's banner shows the project's workflow mode after the branch, `[m:lean]` or `[m:standard]`, and follows a switch at the next turn. `ac status --json` carries it as `mode`
- Fix: a verify PASS that left a full-suite criterion to the milestone full check, as told, was withdrawn and the phase read FAIL. It now stands. A criterion the verifier only carried gets a full verify instead of a remediation

## v0.63.0

- New: **lean workflow mode**, opt-in per project and off by default (phase 61, ADR-098). `ac config set workflow.mode lean` switches it on, `ac config unset workflow.mode` off. A project that does not opt in keeps today's workflow. The full flow is in `templates/lean.md`
  - One Opus builder plans and builds the phase against criteria written before any plan, then one independent verification. After a FAIL: at most one remediation and one narrow re-check, counted across sessions
  - Only criteria marked `Serious: yes` (or unmarked) block the phase. Other unmet ones become tracked fixes ("open points"), which block `ac milestone complete` until they are accepted, or dropped by a human with `ac fix drop <id> --reason "…"`
  - `ac phase risk <phase> small|risky` records the risk level a human confirmed; unset means `risky`. A `small` phase gets its targeted tests and one short check
  - `ac verdict reopen <phase> --reason "…"` gives a blocked phase one more full check, on a human's word
- New: `ac stats` reports wall time, agent time, tokens per model, verify runs, the first verify result and an API-equivalent cost for every run and phase, in both modes. `--by role|phase` regroups it, `--config-dir` reads other Claude config folders. Addresses #154
- Fix, both modes: when the helper agent dropped the phase's test list from its report, the verifier was told the phase had no tests and could fail a phase whose tests were green. Only `ac`'s own "no linked tests" now means none; otherwise the verifier reads the list itself with `ac suite targeted`

## v0.62.1

- Fleet: Astro Fleet is moving to `world.astrolize.com`. A client whose `~/.astro/fleet.json` points to `fleet.astrolize.com` is moved to `world.astrolize.com` the first time the fleet config is read after the update, keeping its token, colour and queued events. No reconnect is needed

## v0.62.0

- New: `ac registry reconcile` makes the shared registry match what the repo shows (phase 60). A plain run only prints the plan; `--apply` writes it as one normal commit on the registry branch (no force-push), re-checking each claim at write time and naming any another writer changed meanwhile. An unreachable registry refuses and changes nothing
  - Phase claims are retired on proof: the folder is archived under `.astrocode/milestones/<m>/phases/`, recorded as `archived_milestone`, or the roadmap marks the phase complete. A current-roadmap phase that is not complete is never touched
  - An old milestone closes once none of its phase claims is still active. The current milestone, the roadmap and phase folders are never modified
  - Fix claims are retired when the fix is accepted, rejected or archived. An open fix is left alone
  - Anything it cannot prove is listed with its evidence and changes only when named:
    - `--abandon <n,…>` / `--abandon-fix <id,…>` (status `abandoned`, with `--reason`; the number is never handed out again)
    - `--retire <n,…>` for a phase with a live folder outside the roadmap
  - Duplicate ADR numbers in the repo are listed with both decisions. `--renumber-adr <file|id>` moves the one you name through `ac decision renumber`, leaving the change for a normal commit
  - Roadmap/registry milestone drift and claims missing from the roadmap are reported, never fixed

## v0.61.2

- Fix: `ac milestone repair` no longer reads a long, passing re-check as "still failing". It ran the fix's re-check through a piped 1 MB buffer, so a full suite that prints more (astrobot's gate, about 54k lines) was killed after about 11 minutes. The output now goes to `.astrocode/.local/repairs/<fix>-<attempt>.log`, and a failing attempt names its log

## v0.61.1

- Kits: any number of `kit.json` artifacts may carry the `email_attachment` tag (it was at most one); Halo 0.8.3 attaches each by its literal path. Each tagged path must be literal (no glob, no placeholder such as `{month}`, `<x>` or `$X`) and no two may share a path (`validate_manifest.py` M-02, `kit_test` R-12). Kits carry their own `tools/`, so take the new copies to use it

## v0.61.0

- Kits: a recipe phase output may be marked optional, `{path: <path>, optional: true}`, beside the plain path string (required). `kit_test` R-11 counts a declared artifact as produced when any phase lists it, required or optional; R-07 needs at least one REQUIRED output per phase and refuses a malformed entry (only `path` and `optional` are allowed); R-09 and R-10 read both forms, and R-09 warns on a glob character (paths are literal). The Tier 2 local run reports a missing optional output as skipped and counts only a regular file as produced. **The object form needs Halo 0.8.3 or later**: an older Halo cannot parse the recipe, and `kit_test` warns when a recipe uses it. `kit_test`'s builtin recipe parser (used without PyYAML) reads the object form both ways: a block mapping item and an inline flow list such as `output: ["_report/run_log.json", {"path": "_report/change_set.json", "optional": true}]`. Existing kits carry their own `tools/kit_test.py`, so take the new copy to use the form
- The planner role runs on Fable in this repo's own config

## v0.60.0

- Heavy jobs take a bounded share of the machine by default (ADR-096). `ac mutate`, `ac suite run` and the cheap pass compute a worker budget from the CPUs and the memory free right now (about a quarter of the cores, fewer when memory is tight, never under 1) and hand it to Gremlins (`--workers`, `GOMAXPROCS`, `GOFLAGS -p`; never `--test-cpu`), mutmut, Stryker, `go test` and `node --test`; any other suite command sees `ASTRO_WORKERS`. `ac config set heavy.workers <n>` overrides it; a project tool config that asks for less is respected, one that asks for more is capped and the result says so
- One heavy job runs per machine: a second mutation run or suite run waits its turn, says what it waits for, and takes over a lock whose holder died. Waiting never counts against a mutation cap
- Mutation cleans up: its own Go build cache under `~/.astro/heavy`, capped (5 GB, `heavy.go_cache_max_mb`) and trimmed oldest-first, and a per-run temp folder removed when the run ends, on success, failure, cap or Ctrl-C; leftovers of killed runs go at the next run. `ac suite run` gets the same per-run temp folder
- Gremlins mutates only the phase's changed lines for a Go module below the repo root too (it runs `--diff` in a scratch git copy of the module), and when its `--diff` skips mutants on changed lines a second whole-file pass runs them, so one run ends complete. It always passes `-count=1`, so a cached `go test` result never stands in for a mutant
- In fast mode the healed-wave test gate runs the phase's targeted tests instead of the full suite, and a gate that ran nothing stops the phase
- Kits: `kit_test` mirrors the data-change guard and checks declared writes (SRC-16..19), and KIT-CONTRACT documents writes, free writes and approval

## v0.59.2

- Fix: `ac install`/`ac update` also pin `ac` in each Claude config's cached astro-mods copy (the one Claude Code actually loads). v0.59.1 pinned only `~/.astro/code/mods`, so after updating to it the mods could still run a bare `ac`; run `ac update` once more after installing this release

## v0.59.1

- Fix: the astro-mods hooks run `ac` by absolute path. On macOS, Claude Code can start them with a minimal PATH where a bare `ac` is `/usr/sbin/ac` (login accounting, "total 0.00"), so every mod switched off with "ac printed output that is not JSON". `ac install`/`ac update` pin the installed copy to this node and the checkout's `bin/ac.mjs`. Reported by Andrea (@topastro73-it)

## v0.59.0

- Phase verify is fast by default (ADR-094): it no longer runs the full test suite. `ac verdict cheap <phase>` computes the phase's targeted tests in code (the test files its stamped commits changed, plus the tests that import or name a changed source file) and runs only those; a PASS needs that set green on the verified commit, a docs-only phase reports `no linked tests`, and a suite criterion is carried to the milestone full check. `verify.full_suite: phase` keeps the old behaviour. Fast-verified phases are marked `full check pending` in `ac status`, the band, accept output and release notes
- `ac milestone verify` (`/astro-verify-milestone`) runs the full suite and every phase's `Cheap:` checks on the milestone tip, opens a fix tied to the phase that broke for each failure, and `ac milestone repair` bounds the repair of each fix (`verify.repair_attempts`, default 2). `ac milestone complete` now needs a passing full check on the current tip; `ac phase accept` of the last phase proposes it. New settings: `verify.full_suite`, `verify.repair_attempts`, `verify.targeted_command`, `verify.suite_command`
- Phases and milestones tie to a feature branch (ADR-095): discussing, planning or executing a phase on a feature branch ties it in the team registry, and `ac flow link|unlink <phase|m<N>>` ties, moves or unties one by hand. On a feature branch the phase band shows only the work tied to it (`+N elsewhere` for the rest); on develop/main, or a branch with nothing tied, it shows only your open phases. Other people's phases are never in your rows or buttons (`+N by others`); `ac status` text still lists everything. `ac status --json` phase rows carry `owner`, `feature_branch`, `mine` and `onBranch`
- `ac identity alias add|remove <email>` counts claims made under your other emails as yours (personal `~/.astro/config.json`, never committed); if the registry cannot be read, the band keeps the full view

## v0.58.0

- The phase band's banner shows the current git branch (`── ✦ astro-code v0.58.0 ⎇ develop ──`): read from `.git/HEAD` with no `git` process, worktrees followed, refreshed at turn boundaries; a detached HEAD shows a short sha, no repo shows nothing, long names are truncated

## v0.57.0

- Verify runs a slow test suite last (ADR-093): a suite whose newest recorded run took longer than `verify.slow_suite_minutes` (10 by default), or that has never been timed on this machine, is skipped by the cheap first pass and run only once every other criterion passes. A failing round still lists every unmet criterion and shows the suite as "held back, not run this round", never as passed or failed; a PASS still needs the full suite on the verified commit. `ac suite receipt` says whether a suite counts as slow and why
- The phase band has a COUNTS row with the open backlog, debt and fix counts (`COUNTS   backlog 19 · debt 26 · fixes 5`), from the lists it already reads
- Fix: a remediation cycle that leaves nothing unmet says so (and, on the last cycle, that the budget is spent) instead of "0 criteria still failing — continuing"
- Fix: the fleet end-to-end test waits for its queue to drain, so it no longer flakes under a loaded full suite

## v0.56.0

- `ac phase stamps <n>` lists the task ids a phase already stamped and the next free one; the planner numbers a re-plan's tasks from it, and `/astro-plan` checks the plan (`--check`) so a reused id is never skipped as already done (GitHub #186)
- Challenge rounds stay plain text by default; `ac config set challenge.ask picker` asks them through the question picker, a round of more than 4 questions split across several (ADR-092, GitHub #189)
- `mutation.max_children` (or `mutation.phases.<n>.max_children`) bounds mutmut 3's workers through its own `--max-children` (GitHub #188)
- Fix: `ac mutate` runs Gremlins and the `go test` baseline from a Go module in a subfolder (`host/go.mod`), with module-relative paths in and repo paths back out
- Fix: execute no longer makes a task ready while a done task it depends on still has pending predecessors, so a serial chain stays serial (GitHub #187)
- Fix: an executor never amends a stamp onto a commit a remote already has; a pushed commit is reported unstamped for the heal step (GitHub #180)
- Fix: git-guard judges a program run by an expanded path (`"$HOME/bin/tool" --reason switch`) by its name; `$GIT` and other possible git expansions are still refused (GitHub #169)
- Fix: `ac milestone complete` neither gates on nor archives phases of a planned lower-numbered milestone (GitHub #184, by @luigi-lauro)

## v0.55.0

- Executors and planners follow a smallest-complete-change rule: reuse what exists, then the standard library, then an installed dependency, then the minimum code. Validation, data-loss handling, security, accessibility and anything the criteria require are never cut, and a deliberate shortcut is marked in code as `shortcut: <the limit>, <when to upgrade>`. The verifier and criteria-author are told to ignore minimal-code advice from other tools: their only bar is the criteria and the phase goal. A one-off with/without run (8 tasks × 3 runs per arm) passed 24/24 with the rule and 23/24 without
- Every executor summary ends with `skipped / not checked: <items | none>`; `/astro-execute` shows those lines in its report (bounded, silent when all say none), and they never reach the verifier
- `ac debt harvest` files `shortcut:` code comments from tracked files into the debt register, never twice for the same marker (closed entries included); a marker with no upgrade trigger is flagged
- `ac debt list --stale` also lists open debt whose file no longer exists, and `ac status` shows the count (GitHub #150)
- `ac doctor` warns, without failing, when lean-ctx injects its own solution guidance into subagents, with the one setting that turns it off; astro-code never edits the lean-ctx config
- The planner has guidance for a test-first task split from its implementation across waves
- Fix: `ac update` no longer deletes and relinks the tracked command and agent files of an astro-code source checkout that a Claude config dir's `commands/` or `agents/` links into
- Tests no longer depend on the machine's git PATH, global git excludes or GNU vs BSD `sed`

## v0.54.4

- `ac canon pull` and `ac decision add` no longer refuse a published decision that cites an old id (e.g. ADR-034): the D-series relabel now applies to both the local copy and the registry before they are compared

## v0.54.3

- Repo tidy: personal per-machine tooling (`.claude/settings.local.json`, the lean-ctx rules and `LEAN-CTX.md`) is no longer published, and merged release/feature branches are gone from GitHub

## v0.54.2

- The README header follows the Astro-family style: logo, tagline, release/node/tests/licence badges and a "What astro-code is" section

## v0.54.1

- The README opens with the animated astro-code logo (light and dark); the brand assets live in `assets/brand/astro-code/` (not shipped in the npm package)

## v0.54.0

- Verify in fewer, cheaper rounds (ADR-090, ADR-091; amend ADR-079 and ADR-089): `ac verdict cheap <phase>` runs a cheap first pass (the suite through a receipt plus each criterion's `- **Cheap:** `<command>`` line) before any expensive stage, and can only fail a run; a FAIL lists every unmet criterion in one pass; a broad-fix claim must name changed files the criteria map ties to a criterion (`ac verdict plan <phase> --broad-files src/a.mjs`), else the run stays narrowed and says why
- Deferral (ADR-090): criteria are tagged `[core]` or `[edge]` in their heading (untagged is core); at a FAIL a human runs `ac verdict defer <phase> C2` to move a failed `[edge]` criterion into a fix pre-filled with the failing command and output. The phase verifies when every non-deferred criterion passes; open deferred fixes show in `/astro-accept`, `ac phase show`, `ac status` and the band, and block `ac milestone complete`
- `ac verdict history <phase>` and `ac verdict show <phase>`: every record appends a line to the append-only `VERDICTS.jsonl`; a criterion that passed earlier and now fails is flagged with whether its files changed (flapping), without changing the verdict
- `ac setup run <name>` and `ac setup list`: a declared setup step (`ac config set setup.steps.<name> …`) is run once per commit and exact command and reused after, cached under `.astrocode/.local/setup-cache/` with a size cap (`setup.max_mb`)
- With worktrees on, a full verify of four or more criteria runs as two verifier groups and remediation starts in its own worktree as soon as one group reports a failure; the integrator folds the fix after the verdict is recorded
- Fixed: after a withdrawn carried PASS the execute loop no longer spends a remediation cycle on zero unmet criteria, and the round's summary no longer reads `ok`

## v0.53.1

- Execution runs disjoint tasks in parallel again: Discover filled every task's `file` with the plan's own path (its prompt never said what `file` means, and the executor prompt labelled it "Plan/task file"), so every task claimed `PLAN.md` and each wave held one task, silently. Claims are now normalised in code (backticks and `(new)` notes dropped, only paths count, the plan or any phase-folder file is no claim, so the no-file warning fires), Discover's prompt and schema define `file`, and the planner writes one `- **files:**` line per task

## v0.53.0

- Targeted verify (ADR-089, amends ADR-079; #140, #141): a verify after a recorded full PASS observes only the criteria the diff since that PASS can affect (the floor, computed by `ac verdict plan`; the verifier may only widen it) and carries the rest, citing the phase's most recent full PASS. A targeted PASS may mark the phase verified when every carry still meets its conditions, re-checked in code by `ac verdict record` and `ac phase verify`; a first verify, a broad diff, a moved base and `--full` run full. `VERDICT.json` names each criterion `observed` or `carried`, and `ac phase show` and `/astro-accept` list the carried ones
- `ac suite run|receipt --command "<cmd>"`: local suite receipts keyed by commit, tree and exact command, reused only on the identical clean tree with a passing exit. CRITERIA.md gains an optional `- **Files:**` line and a `[suite]` heading tag
- The phase band and the statusline track show only the current milestone's phases, rejected ones hidden (the current phase always stays); other milestones still holding work get one `OTHER` row (`M2 4 open · M4 6 to accept, 2 open`). With no active phase, the current phase is taken from the current milestone first
- `ac verify calibrate` and `/astro-calibrate` (ADR-088, #157): plant real `ac mutate` mutants from accepted phases (mutmut and Stryker, exactly; killed mutants as the easy set, `test-gap` survivors as the hard set) into a blind throwaway clone, run the installed `astro-verifier` with `/astro-verify`'s own contract, and report the false-PASS rate per set with Wilson 95% intervals and per-defect pass^k. It prints the bill first and runs only with `--yes`; `--budget <usd>` caps the run; `--seed` repeats the plants; each run appends a record to the committed `.astrocode/CALIBRATION.jsonl`
- `ac mutate` keeps each mutant's exact change in its full list (`<slug>.mutants.jsonl`), so a kept list from an older version needs one more `ac mutate <n>` before it can feed calibration

## v0.52.0

- ADR numbers in a project's own ADR folder (`docs/adr`, `adr`, `doc/adr`) are one registry-claimed series with `DECISIONS.md` (ADR-087): `ac decision add` claims the number and writes both the log entry and `<adr_dir>/NNNN-<slug>.md`, and refuses when the registry is unreachable; the folder and width are detected from the project's files and `decisions.adr_dir` overrides or turns it off
- `ac decision backfill [--apply]` claims every existing number and relabels the old decision-log series to `D-NNN` once; `ac decision renumber <file|id> <N|next>` moves one decision and rewrites only the references its own branch added, listing what it could not attribute
- `canon-guard` refuses to create an ADR file or add an `ADR-NNNN` heading under an unclaimed number; `ac canon check` and `ac doctor` report unclaimed, duplicate, old-series and mismatched ADRs, each with its fix

## v0.51.0

- `ac doctor [--json]` and `/astro-doctor`: one read-only report on whether the install is consistent. It names version and update-cache drift (#40), dead or non-running hook interpreters (#126), hook registrations that disagree with the `ac mods` switches, registered hook scripts missing from the home (fix `2026-10-12-hook-registrations-can-point-at-scripts`), missing, dangling and stale command/agent links on every installed host, a missing `additionalDirectories` grant (#15), registry drift and a stale astro-mods plugin version, each with its fix command (#159)
- `ac --version` prints astro-code's version
- `ac update` ends by running the doctor and prints only its failures; its exit code is unchanged
- `ac install`/`ac update` write the `additionalDirectories` grant for `ac path` into every Claude config dir (`ac uninstall` removes it) and record each config dir they publish into in `~/.astro/code/published.json`, so a fresh install is clean and the doctor finds stale entries in a dir install no longer targets

## v0.50.2

- `ac stats` counts each API response once (it counted one per transcript line, ~1.7-2x) and includes `<session>/subagents/` and workflow transcripts (#152, #153)
- `ac status` offers the next phase in milestone order: the active milestone first, later ones in order, earlier never (#142)
- `ac canon pull` names and saves (`.astrocode/.local/decisions-discarded-<time>.md`) a hand-written paragraph above the first ADR that the registry's preamble replaces, instead of dropping it silently
- A same-id decision collision names the ways out (`ac canon check`, `ac decision add`, `ac decision amend`) instead of an empty "Fix: ."
- `ac backlog list` sorts by capture time, so same-day ideas list oldest first
- The statusline hook exits quietly when its reader closes early, instead of an EPIPE stack trace

## v0.50.1

- The astro-mods plugin manifest now carries astro-code's version. It sat at 0.41.0, and Claude Code keys its plugin cache by that version, so `ac update` refreshed nothing: band and mod changes since v0.41 (the version in the band title, teammates' phase tags) never reached an installed plugin. A test keeps the two versions equal
## v0.50.0

- The phase band's title shows astro-code's version (`✦ astro-code v0.50.0`), and the statusline drops its own version while the band is drawing, so it never shows twice. `ac status --json` carries `version`
- `ac mutate` now hands back a survivor list a person or the verifier can get through, and the verdict loop ends. Survivors are grouped by function and mutation kind, with string/message literals in their own `g:text-only` group; judgements (`ac mutate judge <n> <s:key|g:group>... --equivalent "<why>"` or `--test-gap`) are kept in a committed `SURVIVORS.json` beside `VERDICT.json` and carry over while the same mutant exists (a changed line re-opens it, a line shift does not). `ac mutate <n> --survivors` re-tests only the open survivors (exactly on mutmut 3 and Stryker; mutmut 2 by files and Gremlins by files and kinds, which say so and discard the extra results) and is labelled partial, never a recordable verdict. The phase's tests run twice on the unchanged code first, inside the same cap, and flaky tests are named with their kills excluded, discounted or marked unverified. The tool's result is now the code-checked bar for every test-strength criterion, tagged or not: the verifier marks the criterion `test_strength`, `ac verdict record` applies the `[mutation]` gate, and the mark is sticky for the phase (ADR-085, amends ADR-084). Also: a Gremlins built with `go install` reports its module version (read from the binary), and `/astro-verify` words the fallback line from the reason instead of always saying AI mutants stood in

## v0.49.0

- The statusline phase track and the phase band show teammates' phases in the current milestone, tagged with who claimed them (`P84(a)`), read from the local copy of the shared registry (never fetched). A phase not merged into your roadmap yet is dimmed and never offered as a next step
- `ac mutate` now mutates only the lines a phase changed (Stryker line ranges, Gremlins `--diff`, mutmut 3 functions) against the phase's own tests, so a large project finishes instead of hitting the cap. A capped run names the step, the mutants tested and the key to raise (`mutation.phases.<n>.cap_seconds`); the tool log and the full mutant list are kept beside the run in `.astrocode/.local/mutate-runs/`; survivors are listed in full and the rest are per-file counts; mutmut 3 mutants carry real source lines. Install hints follow the project (uv venv, pnpm, yarn) and warn on pins; an installed but unconfigured mutmut 3 is `not-configured` with `ac mutate setup`, which writes the current mutmut keys. Settings: `mutation.files`, `mutation.exclude`, `mutation.tests`. The verifier runs `ac mutate` wherever it would hand-make mutants when a tool is installed; only `[mutation]`-tagged criteria stay a code gate (ADR-084)

## v0.48.0

- `ac mutate <phase>` runs the project's own mutation tool (Stryker, Gremlins or mutmut) on the files a phase's commits changed, under a time cap (`mutation.cap_seconds`, default 10 minutes), and the verifier triages only the survivors for criteria tagged `[mutation]`. `ac verdict record` keeps the evidence and refuses a pass over a test gap, an unjustified equivalent or a capped run. A missing tool is suggested once per project (`ac mutate dismiss` silences it, `ac mutate --check` always shows it), never installed. The evidence is bound to the last `ac mutate` run kept on the machine (`.astrocode/.local/mutate-runs/`), so an edited survivor list cannot hide one nobody triaged. New: `/astro-mutate`, `ac mutate setup` (ADR-083)

## v0.47.0

- Licensed under Apache-2.0 (`LICENSE`, `NOTICE`); `package.json` said MIT with no licence file. The licence does not cover the astro-code/Astrolize names or logo
- OpenCode is a supported host: `ac install` publishes every command to `~/.config/opencode/commands` and every agent to `~/.config/opencode/agents` as a registered subagent, so `/astro-plan`, `/astro-execute` and the rest run natively, dispatching `astro-executor`, `astro-verifier`, … by name. Pick each role's model with `ac opencode map <tier> <provider/model>` (what a tier means on your provider) and `ac opencode set <role> <provider/model>` (pin a role to any model, e.g. DeepSeek for the executor); `ac opencode models` shows the result. The controller passes each role's model at dispatch, as obra/superpowers does, so project tiers and `--fast` apply without a reinstall.

## v0.46.0

- The fleet hook tags each prompt it reports as `human` or `auto`, from fixed markers a machine puts there (`[scheduled]`, `[heartbeat]` and the `/clear` before it, `[from:system|comms|jobs]`, `[forge:`, `<task-notification>`, the loop sentinel, the comms triage judge and the chat summarizer), looking through a pasted-content wrapper. Only the word is sent, never the prompt text

## v0.45.1

- The agents that run Bash (executor, mapper, planner, researcher, verifier) write a variable in a path they delete or overwrite as `"${d:?}"` and prefer absolute paths over `cd … &&`, so Claude Code's own safety check no longer stops an unattended run on a permission prompt (e.g. "Dangerous rm operation on possibly-empty variable path"). `tests/agent_shell.test.mjs` keeps the section identical in every Bash agent

## v0.45.0

- `--evidence "<id or URL>"` on `ac phase accept`, `ac phase reject` and `ac fix accept` cites a decision made elsewhere. It is stored as `cited_evidence` beside the record, shown by `ac phase show` and the new `ac fix list --all`, and never makes the signer human (ADR-081, #132)
- `mods.machinePrefixes` in `~/.astro/config.json` lists strings your own tools type at the head of a prompt: witness signs a gate in such a turn as the agent and live-capture never reads it. A malformed list means no prefixes and one warning in `ac mods status` (ADR-081, #132)
- witness closes four holes: a quoted gate with escaped quotes behind an `ac` head is left alone, a gate verb in a shell variable is signed as the agent, a Bash write of the human CONTEXT.md marker is rewritten like a Write, and a `--witnessed` with no known turn is dropped (ADR-081, #132)
- `ac fix accept` on a slug that matches several fixes says it is ambiguous and names them, instead of "no such fix" (ADR-081, #132)
- witness judges a Bash write of a phase CONTEXT.md by its effect: if line 1 becomes the human marker during an unwitnessed turn, it is set to the agent marker afterwards, whatever the spelling (`sed -i '1d'`, escapes, a copy from /tmp)
- witness no longer breaks the commands it signs: `--agent` goes inside a subshell or a `bash -c` string, after the ref when `--evidence` comes first, and a printf format split by quotes stays one word. It used to corrupt a CONTEXT.md body, turn a subshell into a syntax error, and break your own typed accept with `--evidence` before the id
- `ac` reads `ASTRO_SIGNER_AGENT=<name>` as `--agent <name>` and `ASTRO_WITNESS_DROP=1` as "ignore `--witnessed`" when a gate call declares no signer. witness exports them in front of calls it cannot read fully (a variable verb, a nested shell, backticks, `eval`, `xargs`), so a nested `ac` is signed as the agent however it is quoted. Neither can make a record human

## v0.44.0

- A re-verify after a FAIL re-checks the criteria that failed first and stops with FAIL while any is still unmet, so a still-failing phase no longer pays a full verifier run each time. A pass still checks every criterion in that same run. The verdict is saved and committed as `VERDICT.json` beside CRITERIA.md (written only by `ac verdict record`, protected by canon-guard), `ac phase verify` refuses without a full recorded pass, and a full run is forced when many criteria are unmet, CRITERIA.md changed, history moved, the fix is broad, or with `/astro-verify <n> --full` (ADR-079, #129)
- `git-guard` never asks any more: a destructive git call it cannot show to be scoped is denied, so the agent gets the reason and the scoped form at once instead of an unattended workflow waiting on a prompt until you come back. A call it cannot read at all (a subcommand that is an expansion, a script fed to a shell on stdin) runs; it no longer refuses a script just because its text mentions git and a word like "restore" (ADR-082)
- `git-guard` lets a probe in a scratch copy reset and then run its test in one command (assignments, `cd`, a `lean-ctx -c` wrapper); the same command aimed back at the project is still refused

## v0.43.0

- The balanced and fast profiles run the wave integrator on Haiku 5.5 at low reasoning (ADR-078, amends ADR-035; #125, thanks @luigi-lauro). `max` keeps sonnet, an unset `models.integrator` still floors to sonnet, and no profile puts haiku on a judgement role. Opt out with `ac config set models.integrator sonnet`.
- The verifier runs on the 1-hour prompt cache, like the executor (#128).

## v0.42.2

- live-capture works on a local model: when the endpoint refuses Haiku with a 4xx, the session's own model judges for the rest of the session instead of failing with `api-error` on every session. A 429 or 5xx on Haiku is an outage and never moves capture to the session model.

## v0.42.1

- The verifier runs test suites, builds and type-checkers one at a time and, when the project routes them elsewhere (a `host` helper), runs them there, its own compiler scripts included. Its in-container `tsc` runs on top of a busy box were the spike before an out-of-memory restart.
- `git-guard` judges a `for f in <named paths>; do … git checkout -- $f; done` loop path by path, so a probe that blanks and restores a list of files no longer stops for a prompt. A loop over a glob, `$(…)`, `.` or a reassigned variable still asks.
- `/astro-execute` and `/astro-plan` no longer crash on their first launch in a project with no `reasoning` map: the workflows treat a `null` `models` or `reasoning` arg (what `ac config get` prints for an unset map) as empty.

## v0.42.0

- `witness` keeps a typed `/astro-discuss <n>` or `/astro-accept <n>` witnessed when a background workflow's notification arrives during that turn; it used to record your own discussion as written by the agent. It also stops rewriting commands that only mention an acceptance inside quotes (an `echo`, a `grep` pattern, a commit message), which used to get `--agent claude` appended (ADR-077, #132)

- `/astro-config` offers `haiku` per role under Custom, as ADR-073 already allowed; it had kept saying "never offer haiku". The Balanced, Fast and Max profiles are unchanged (sonnet floor) (#125, in part)

- The principles brief is about a quarter shorter, so more rules fit before it is cut: each `⚠ canon may override` reference is printed once at the end, naming the rules it applies to, and ids are printed as their 4-character suffix (`e618`) where that is unique. Every `ac principles` command (`show`, `cite`, …) accepts the suffix; an ambiguous one is refused (#130)

- `npm test` no longer leaves temp folders behind: it runs the suite with `TMPDIR` set to one fresh folder and removes it afterwards, also after a failure or Ctrl-C. A full run used to leave about 1,370 folders (42k entries), enough to fill a tmpfs `/tmp` (#131)

- Hook commands now use the `node` on your `PATH` when it is the same binary (e.g. Homebrew's `/home/linuxbrew/.linuxbrew/bin/node`), not the versioned path a `brew upgrade node` deletes. `ac install` and `ac update` also repair astro's existing entries that point at a node that is gone (#126)

- `ac debt note <id> ["<text>"] [--append|--replace]` adds what a debt item teaches you after it was filed (a second occurrence, a measurement), like `ac phase note` and `ac backlog note`. The id, title and age stay, so a debt no longer has to be dropped and re-filed (#127)

- `git-guard` also skips asking in a throwaway copy marked with `touch .git/astrocode-scratch`, for copies that must live outside `/tmp`. The verifier marks the probe copies it makes

- `git-guard` reads a path held in a variable set once in the same command (`F=src/a.js; …; git checkout -- $F`, how a verifier puts back a file it probed), and treats a glob below a named folder as scoped. A destructive git inside `<(…)` is now asked about; before, such commands crashed the parser and went through unchecked

- `git-guard` no longer asks when the command can lose nothing: a clean tree for `reset --hard` (bare or to `HEAD`), `stash`, a whole-tree `checkout`/`restore` or `-f`, no untracked files for `git clean`, or a scratch repo under the temp directory. It checks with read-only `git status` and still asks whenever it can't tell
- `canon-guard`'s refusal is two lines: the `ac` command to use, then the escapes

## v0.41.0

- astro-mods: an optional enforcement layer for Claude Code 2.1.292+, off by default with one switch per feature (`ac mods`, `ac mods enable <feature>…`, `ac mods disable <feature>…`, several at once). It enforces only rules the canon already states, nothing in the loop depends on it, and a failing mod lets the action through and says so once. Codex, Cursor and an older Claude Code work as before. `ac install` and `ac update` install the plugin with every mod off, so switching a mod never edits `settings.json`. See MANUAL "Enforcement mods"
- `canon-guard` refuses hand edits to the files `ac` owns or generates (`roadmap.json`, `state.json`, `ROADMAP.md`, the registry-owned files, the personal principle store) and names the `ac` verb to use instead. `git-guard` refuses unscoped destructive git (`git stash` without a pathspec, `git clean`, `git reset --hard`, a whole-tree `checkout`/`restore`). Both are plain settings hooks: enabling one writes its entry into every Claude profile, and into Cursor's own `hooks.json` when Claude Code is absent
- `blindfold` keeps the verifier and the criteria author from reading the phase plan. `witness` records whether a phase or fix acceptance was typed by you (`accepted_evidence: "composer"`) or run by an agent, which it marks `--agent`
- `phase-band` draws a panel above the prompt under an `✦ astro-code` banner with the milestone's progress: `ROADMAP` shows every phase of the milestone as a coloured chip, `RUNNING` shows each astro-code workflow in flight with its live agents (`⚙ execute 110 · 3 executors   ✎ plan 112 · 2 researchers`), and `NEXT` has up to three buttons for the next commands, never one for a phase already running. A button only fills the composer; you press Enter. It also offers ids as you type: phase numbers after the loop commands, and open debt, backlog and fix ids after their commands
- `live-capture` turns a rule you type at the composer into a *proposed* principle, judged by one Haiku call per typed prompt. It never accepts one for you, proposes at most three per session, and shows the count once as `N proposed — /astro-principles-review`, or in the phase band
- With the phase band drawing, the statusline no longer repeats it: the milestone, phase track, phase state and live verb leave the line, and everything else stays. `ac statusline dedupe off` keeps them
- `ac status` prints a `Next:` line, and `ac status --json` gives the same recommendation plus the phase list, the activity text and when that text expires (`activityUntil`)
- A command run while `/astro-execute` is working (say `/astro-discuss` for the next phase) no longer wipes the run's `⚙ executing` status when it finishes: `ac activity clear` puts the earlier status back. While a phase executes, `ac status` and the phase band stop recommending executing it again and offer the next phase's step instead
- `ac` accepts `--flag=value`, and treats everything after a bare `--` as plain arguments, so a value that itself starts with `--` is no longer read as a flag
- Haiku is allowed for any role in `ac models` (ADR-073); the integrator's git-safety rules still apply

- `ac mods enable brief-section` (Claude Code 2.1.292+) gives the model the principles brief once, as one cached system-prompt section, instead of four SessionStart hook outputs plus a PreCompact note. The section holds the whole brief and a one-line position that changes only when the phase or its state does, so the prompt cache holds between turns and across `/compact`. The mod drops the hooks' brief parts and position note only when they match what the hooks print exactly; the update banner, other tools' hooks and `settings.json` are untouched, and Cursor and Codex keep the hooks' brief. If the brief cannot be built it adds nothing, drops nothing and tells you once. New: `ac mods feed brief-section` prints what those hooks print, as JSON

## v0.40.2

- Cursor's slash menu shows each astro command's description again, instead of "Running on Cursor" for every command. The menu reads the first line of the command body, not the `description` frontmatter, so the description now leads the body, ahead of the Cursor host note. Claude Code and Codex commands are unchanged. Run `ac update` to rewrite `~/.cursor/commands`
- `astro-executor` asks Claude Code for the 1-hour prompt cache (`experimental: {cacheTtl: 1h}`). An executor often waits more than 5 minutes for a build or test run, so with the default 5-minute cache its next call wrote the whole prompt again. Measured over a week, the executor was the only astro agent where those rewrites cost more than the 1-hour premium, so the other agents keep the default. Codex and Cursor do not get the key

## v0.40.1

- Windows: `ac install` no longer stops with EPERM when `~/.claude` exists and Developer Mode is off. A file symlink Windows refuses is copied instead, so the Cursor commands get written too. Copies refresh on the next `ac install`/`ac update`, and uninstall removes them
- Cursor commands installed from a Windows clone keep their `description`: frontmatter with CRLF line endings is now read correctly. `.gitattributes` keeps `*.md` and `*.mjs` LF on new clones
- On Cursor, the host note tells the agent to run `astrocode` instead of `ac` in PowerShell, where `ac` is the built-in Add-Content alias

## v0.40.0

- The principles brief now reaches the model whole at every session start, `/clear` and compaction. Claude Code cuts a hook's context over 10,000 characters to a 2 KB preview, so a large brief is split across up to four SessionStart hooks, each under 9,500 characters. Hard rules then come without their why (`ac principles show <id>` has it), and anything that still does not fit is named in a closing `⚠ CUT` line. Set `"principles": { "sessionBrief": false }` in `~/.astro/config.json` to turn the brief off. Run `ac update` to register the new hooks
- Per-role models and reasoning can be set once for all your projects: `ac models <profile> --user` writes them to `~/.astro/config.json`. A project's own setting still wins per role; `ac models` shows where each value comes from. New projects follow your default; an existing project follows it for the roles you `ac config unset` there
- `/astro-status` no longer reports a healthy registry; it speaks up only when the registry needs action

## v0.39.0

- Cursor is a supported host, alongside Claude Code and Codex. `ac install` puts the commands and agents in `~/.cursor` (honouring `$CURSOR_CONFIG_DIR`). It detects Cursor by its config folder or by `cursor-agent` on `PATH`, and never touches a binary named `agent`. Install Cursor's CLI with `brew install --cask cursor-cli`
- On Cursor, each command opens with a short note mapping Claude Code tools to Cursor's. Agents run in Cursor's built-in subagents (`explore` for read-only roles, `generalPurpose` for the rest), with the agent file as their instructions. Agents use the session's model, and `/astro-config` never offers Claude tiers
- When Claude Code is not installed, the hooks and status line are wired into Cursor's own `hooks.json` and `cli-config.json`, kept alongside your own entries. When Claude Code is installed, Cursor runs the Claude hooks itself, so astro-code wires none and they don't fire twice
- Codex skills are tagged `metadata.surfaces: codex`, so Cursor, which also reads `~/.codex/skills`, no longer lists every astro-code command twice
- Headless Cursor runs need a logged-in session: `cursor-agent` reads its login from the macOS keychain, which is locked over SSH. Without an API key (paid plans), run it from a local terminal

## v0.38.0

- Astro Fleet now receives outcomes as well as activity. It is told when a phase is verified, rejected or accepted, when a fix is accepted, and about every `git commit`, with who signed it and whether an accept was a first try. A fleet can then rank sessions by what they deliver

## v0.37.0

- Challenge mode: a thorough, opt-in interview for `/astro-new-project`, `/astro-adopt`, `/astro-discuss --challenge`, `/astro-autonomous --challenge` and the new `/astro-challenge`
- On Codex, `/astro-config` no longer offers Claude models, and never writes a model into the shared config

## v0.36.1

- `ac fleet connect` no longer leaves an 'unknown' bay in the Forge
