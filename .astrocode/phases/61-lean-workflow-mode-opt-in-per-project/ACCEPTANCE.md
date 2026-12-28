# Phase 61 — Acceptance (human UAT)

Nothing here touches the installed astro-code or this repository's own `.astrocode/`. Every item runs in a throwaway project.

Shared precondition, unless an item says otherwise:
- Branch `feature/lean-workflow-mode` checked out at `/Users/buu/Development/astro-code`.
- `ac` below means `node /Users/buu/Development/astro-code/bin/ac.mjs`, run inside the scratch project.
- `L` is a lean scratch project built with `node tests/fixtures/leanscenario.mjs`; `P` is a plain one built with `node tests/fixtures/leanscenario.mjs --plain`. Each prints its path and ready-to-paste `ac verdict record` lines. Both hold one milestone with phase 1, whose `CRITERIA.md` was committed before its `PLAN.md` and has: C1 `Serious: yes`, C2 with no label, C3 and C4 `Serious: no`, C5 naming no file.
- Items 2–5 run in order on `L`; each names the state it starts from. Build a fresh `L` for item 6.

1. **The user can switch the lean mode on and off for one project, and another project is not affected.**
   - Precondition: fresh `L` and `P`, no verdict recorded in either.
   - Steps: in `P` run `ac config get workflow.mode`; in `L` run it too. In `P` run `ac config set lean_execution false`. In `L` run `ac config unset workflow.mode`, then `ac config set workflow.mode lean`.
   - Check: `P` prints `null` and `L` prints `"lean"`; changing `lean_execution` does not turn the mode on in `P`; `P`'s `.astrocode/config.json` has no `workflow` key.

2. **The user sees a third verification refused, in a new shell and after a new commit.**
   - Precondition: `L` with the opt-in on and no verdict yet.
   - Steps: paste the first-FAIL line (C3 and C4 unmet). Commit any small change. Run `ac verdict plan 1`, then paste the re-check line in which C3 and C4 are still unmet and C1, C2, C5 pass. Open a new shell, commit another change, and paste the re-check line again; run `ac verdict plan 1`.
   - Check: after the first run, `ac verdict plan 1` names what the re-check must observe and what it carries. The third record and the last `ac verdict plan 1` are both refused with a message that names the limit (2 verifier runs), and `git status` shows nothing new.

3. **The user sees the phase verified with "2 open points", everywhere it matters.**
   - Precondition: `L` as item 2 left it (first FAIL and re-check recorded, C3 and C4 unmet, nothing serious unmet).
   - Steps: run `ac phase verify 1`, `ac status`, `ac phase show 1`, `ac verdict show 1`, `ac fix list`, then `ac phase accept 1`.
   - Check: the phase is verified without any deferral command. "2 open points" with C3 and C4 and their fix ids appears in `ac status`, `ac phase show`, `ac verdict show` and in what `ac phase accept` prints. `ac fix list` shows two new fixes, each naming its criterion; `ac fix show <id>` holds the failing command and output. C3 and C4 are shown as unmet, never as passed.

4. **The user cannot close the milestone until each open point is fixed or dropped by a human.**
   - Precondition: `L` as item 3 left it (phase 1 accepted, two open fixes from the lean limit).
   - Steps: run `ac milestone complete`, then `ac milestone complete --force`. Run `ac fix drop <first id> --agent claude --reason "test"`. Then `ac fix accept <first id>` and `ac fix drop <second id> --reason "not worth it"`. Run `ac milestone complete` again.
   - Check: the first two refuse and name both fixes. The agent-signed drop is refused and changes nothing. After the accept and the human drop, the open-points refusal is gone (a "full check" refusal may still appear: that is the existing milestone check).

5. **The user sees a phase stop and wait for them when something serious is still unmet.**
   - Precondition: a fresh `L`, no verdict yet.
   - Steps: record a first FAIL with C2 unmet (C2 has no label), commit a change, record a re-check with C2 still unmet. Run `ac phase verify 1`, `ac status`, `ac phase show 1`, `ac fix list`. Then edit `CRITERIA.md` so C2 reads `Serious: no`, commit, and run `ac phase verify 1` again.
   - Check: `ac phase verify 1` refuses and names C2; `ac status` and `ac phase show` name C2 and say the phase waits for the human; no fix was opened for C2. Relabelling C2 after the plan changes nothing: the phase is still blocked. The refusal names the two ways out (`ac verdict reopen`, `ac verdict defer`).

6. **The user can set a risk level for a phase, and only their confirmation makes it `small`.**
   - Precondition: a fresh `L` (phase 1 with no level set) and `P`.
   - Steps: in `L` run `ac phase show 1`, `ac phase risk 1 medium`, `ac phase risk 1 small --agent claude`, `ac phase show 1`, `ac phase risk 1 small`, `ac phase show 1`. In `P` run `ac phase show 1`. Read the "Risk level" section of `templates/lean.md` and the lean block of `commands/astro-discuss.md`.
   - Check: unset reads `risky`; `medium` is refused; the agent proposal leaves it `risky`; the plain command records `small` and shows who confirmed. `P` shows no level. The text has the agent propose, the human confirm, and says login or security, money, personal data, deletion or an unclear case is always `risky`.

7. **The user can run one real lean phase and see one Opus builder, criteria written first, and a stamped commit per task.**
   - Precondition: a new scratch project with `ac init`, `ac config set workflow.mode lean`, one discussed phase for a small real change (for example a "larger text" setting in a one-page app) with level `risky`, and no `CRITERIA.md` or `PLAN.md` yet. Nothing is installed: Claude Code is started in that project from a shell where `ac` resolves to this branch (a temp folder, first on `PATH`, holding an `ac` script that runs `node /Users/buu/Development/astro-code/bin/ac.mjs "$@"`), so the agents' own `ac` calls reach this branch too.
   - Steps: ask Claude to follow the "Run" section of `/Users/buu/Development/astro-code/templates/lean.md` for phase 1, with the script `/Users/buu/Development/astro-code/workflows/lean-phase.mjs`. Watch `/workflows`. Then read `git log --oneline`.
   - Check: the run shows a criteria author first, then ONE builder on Opus that plans and builds, then a separate verifier; no researchers, no planner, no parallel executors. `CRITERIA.md` has a `Serious:` line on every criterion and was committed on its own before `PLAN.md`. Every task has its own commit ending `(phase 01 tK)`. No step ran the full test suite. The phase ends verified, verified with N open points, or blocked with the serious ids named.

8. **The user can see what a run cost, per run and per phase, in a lean and in a plain project.**
   - Precondition: the project of item 7 after its run (its transcripts are under the current Claude config dir), and a plain project that ran `/astro-execute` in the last 30 days, for example this repository itself (`ac stats` only reads).
   - Steps: in each run `ac stats`, `ac stats --by phase`, `ac stats --by role` and `ac stats --by phase --json`.
   - Check: for every run and every phase the report gives wall time, agent time (larger than wall time when agents overlapped), tokens per model and per role, an API-equivalent cost, the number of verify runs, failed quick checks as a separate number, and the first-verify result. The price table with its source and date is printed, and one cost recomputes by hand from the printed tokens and prices. The first line names the transcript folder that was read. The report has the same shape in both projects.

9. **The user sees no change in a project that did not opt in.**
   - Precondition: `P`, no verdict yet.
   - Steps: record four FAIL verdicts in a row with C3 unmet, then run `ac phase verify 1`, `ac status`, `ac phase show 1`, `ac fix list`.
   - Check: all four records are accepted; the phase is not verified; no fix was opened; no line mentions lean, open points, a risk level or a limit.
