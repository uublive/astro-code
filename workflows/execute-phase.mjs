// astro-code · execute-phase workflow (Claude Code 4.8 Workflow tool)
//
// Execute a phase wave-by-wave: discover tasks + dependencies, integrate each wave
// onto the working branch (sequential on-branch, or parallel worktrees + an
// integrator agent for wide phases), then verify the phase goal against that branch.
// Invoked by the /astro-execute command via:
//   Workflow({ scriptPath: "<astro-code>/workflows/execute-phase.mjs",
//              args: { root, phase, models } })
//
// Args stay SMALL (scalars + a tiny models map) so they're always valid JSON; the
// spawned agents read canon/CONTEXT from disk. `phase` is a Workflow HOOK, so the
// slug is read as `phaseSlug`.
export const meta = {
  name: 'astro-execute-phase',
  description: 'Execute a phase wave-by-wave on the working branch (sequential, or parallel worktrees+integrator), then verify',
  phases: [
    { title: 'Discover', detail: 'parse plan tasks + dependencies into waves' },
    { title: 'Execute', detail: 'integrate each wave onto the branch (sequential or parallel+integrator)' },
    { title: 'Verify', detail: 'confirm the phase goal is met on the integrated branch' },
  ],
}

// Defensive: accept args as an object, or as a JSON string if the caller stringified it.
const input = typeof args === 'string' ? JSON.parse(args) : args || {}
const { root, phase: phaseSlug } = input
// `ac config get <map>` prints null for a map the project never set; a destructuring
// default covers only undefined, so normalise both maps here.
const baseModels = input.models || {}
const baseReasoning = input.reasoning || {}
if (!root || !phaseSlug) throw new Error('execute-phase requires args { root, phase }')

// Phase-10 (ADR-022): the per-phase effort dial.  `effort` arrives as a run-scoped
// arg — the command resolves the stored level (or the hardcoded `standard` default,
// or a `--effort` one-off override) and passes it in; this script NEVER persists it.
// Depth is bought in exactly two places — the bounded verify→remediate loop and the
// model tier — and NEVER in wider research (C9): quota tokens are the scarce resource,
// so spend them on remediate cycles that provably converge, not on fan-out.
// The level→max-cycles map is inlined as a tiny literal (no MIRROR block is warranted
// for three integers): light spends ZERO cycles (today's single-pass behavior),
// standard up to 1, deep up to 3.  An absent/unknown level normalizes to the standard
// budget (`?? 1`) so a typo can never produce an unbounded or zero-when-meant-more loop (C3).
const effort = input.effort || 'standard'
const maxCycles = ({ light: 0, standard: 1, deep: 3 })[effort] ?? 1
// ADR-079 — `full: true` (the command passes it when the user gave `--full`) forces a FULL
// verify even when a saved verdict would let a re-verify narrow. Handed to the verdict clerk
// as `--full`, so the one place that decides narrow-vs-full (`ac verdict plan`) stays in lib/.
const fullRun = input.full === true
// Resolve the EFFECTIVE model tiers ONCE, up front, so every agent() call below
// (Discover, the execute waves, verify, and remediation) reads the same map.  `deep`
// escalates BOTH the executor and the verifier to opus for THIS phase only — a fresh
// object, never a mutation of the persisted config (C4).  Every other level passes the
// base tiers through untouched; discover is deliberately NOT escalated (the dial spends
// on execute+verify only, ADR-022).  `integrator` (phase-14, ADR-027) is likewise NEVER
// escalated by `deep` — it stays a two-arm ternary on purpose (a third arm here is an
// easy one-arm-only bug) and carries its own floor at the wave-integrator call site below.
// A local-model session hands every role the `inherit` tier (lib/models.mjs SESSION_MODEL):
// the endpoint serves one model and no Claude tier, so NO agent gets a model or an effort —
// not from the config, not from `deep`'s escalation, not from the integrator's floor.
const onSessionModel = Object.values(baseModels).includes('inherit')
const models = onSessionModel ? {}
  : effort === 'deep' ? { ...baseModels, executor: 'opus', verifier: 'opus' } : baseModels

// The per-role REASONING depth, resolved the same way and for the same reason.
// `deep` buys thinking depth on exactly the two roles it already escalates by
// tier — spending on execute+verify, never on wider fan-out (ADR-022) — so the
// two dials stay consistent instead of one silently lagging the other.
// NOTE: `reasoning` (how hard one agent thinks) is NOT `effort` (how many
// verify→remediate cycles the phase may burn). Same script, two dials.
const reasoning = onSessionModel ? {}
  : effort === 'deep'
    ? { ...baseReasoning, executor: 'xhigh', verifier: 'xhigh' }
    : baseReasoning

// Phase-07 / ADR-017: extract the zero-padded phase number from the slug as a
// STRING so the commit-stamp grep pattern "(phase 07 tK)" is correct.
// WHY STRING (not parseInt): the slug prefix "07-…" must become "07", not 7 —
// parseInt strips the leading zero and would produce stamps like "(phase 7 t1)"
// that never match commits stamped with the canonical "(phase 07 t1)" suffix.
// This is the same zero-padding the executor has converged on (13 of the last 30
// commits carry it) and which ADR-017 codifies as the project-wide convention.
// Phase-04 re-run cause: Discover returned every PLAN.md task with no
// done-awareness, so re-running /astro-execute re-executed completed tasks
// unnecessarily — phaseNum feeds into the Discover prompt's stamp-grep
// instruction so it can identify which tasks are already stamped on the branch.
const phaseNum = (phaseSlug.match(/^(\d+)/) || [])[1] || phaseSlug

// Agents read the canon + discussion brief from disk (absolute paths into the main
// repo, so worktree executors see them regardless of git state).
// ADR-038 — the stash prohibition reaches EXECUTORS too, not just the integrator.
//
// ADR-035 forbade unscoped destructive git in the integrator because it works in the shared
// tree. Benchmark #3 found an executor running `git stash -u && git rebase main && git stash
// pop` inside its own worktree. That is not the ADR-035 regression — but `refs/stash` is
// REPOSITORY-wide, not per-worktree, and the `&&` chain means a rebase conflict skips the
// pop and strands an unscoped stash (untracked files included) on the shared stack: exactly
// where run #2's destroyed plan went. It worked only because that rebase happened to be clean.
const NO_BROAD_STASH =
  `\n\nGIT SAFETY: never run a bare \`git stash\` / \`git stash -u\`, \`git clean\`, ` +
  `\`git reset --hard\` or \`git checkout .\`. The stash stack is REPOSITORY-wide even from ` +
  `inside a worktree, so an unscoped stash can capture — and a failed pop can strand — files ` +
  `belonging to other phases. Scope it and restore it: \`git stash push -- <explicit path>\` … ` +
  `\`git stash pop\`. Never chain a stash to a command that can fail (\`stash && rebase && pop\`) ` +
  `— a conflict skips the pop and leaves the stash stranded.`

// ADR-040 — a parallel executor fast-forwards its own worktree onto the working branch
// before it does anything else.
//
// The harness forks each worktree from the REMOTE branch, not local HEAD, and origin is
// frozen for the duration of a phase. So every wave after the first starts N commits behind
// the tip, comes back STALE at integration, and is discarded and re-run — 74 wasted
// executions in benchmark #4. Worse, a pure-integration task whose dependencies live in
// earlier waves finds nothing legitimate to commit from that base, commits nothing, and the
// run reports PASS: the silent barrel-drop.
//
// ff-only is the only conflict-free form, and it is safe precisely because it runs BEFORE any
// work: the branch has no commits of its own yet, so a fast-forward cannot conflict. Once the
// executor has committed, the same command would refuse — which is exactly the signal we want,
// not something to force past. rebase and pull are rejected: both can rewrite or merge, and
// ADR-015 exists because textual cleanliness off a stale base proves nothing.
const SYNC_WORKTREE =
  `\n\nSYNC FIRST (ADR-040) — BEFORE YOU READ OR WRITE ANYTHING in this worktree:\n` +
  `1. Find the working branch: \`git worktree list\` — it is the branch checked out in the ` +
  `MAIN tree (${root}), not your own \`worktree-*\` branch.\n` +
  `2. \`git merge --ff-only <that branch>\`\n` +
  `Your worktree was forked from the REMOTE, which is frozen during a phase, so it very likely ` +
  `starts behind the tip and cannot see work earlier waves already landed. This pulls it level.\n` +
  `- "Already up to date" is NORMAL — you were current. Proceed.\n` +
  `- "Not possible to fast-forward" means your branch already carries commits of its own. That ` +
  `must not happen before you start: STOP and report it rather than merging or rebasing past it.\n` +
  `ff-only or nothing: never rebase, never pull, never merge non-ff. Each of those can rewrite ` +
  `or blend history, and ADR-015 exists because textual cleanliness off a stale base proves nothing.\n` +
  `If after syncing a dependency you were promised is STILL absent, make NO commit and say so ` +
  `plainly in your summary. Do NOT re-implement it: a duplicate implementation cherry-picks ` +
  `cleanly and silently stacks two copies (the phase-04 trap ADR-015 exists for). Reporting the ` +
  `gap is the correct outcome; inventing the dependency is not.`

const OBEY =
  `\n\nRead and OBEY: ${root}/.astrocode/CONVENTIONS.md and ${root}/.astrocode/DECISIONS.in-force.md ` +
  `(project canon; if that file is missing, DECISIONS.md — decisions listed under "Not in force" are ` +
  `superseded or retired: follow the one each names, never the retired one), ` +
  `plus ${root}/.astrocode/phases/${phaseSlug}/CONTEXT.md (this phase's decisions, if present).`

// principles-block:start
// (phase 25 P10, D1) — a workflow script runs no shell (ADR-008), so it cannot read
// the developer's personal principle store itself; instead it tells the agent to run
// its OWN `ac principles brief` (with its stage/files) and apply what comes back —
// the shortlist is scoped and rendered entirely by `ac`, this file only names the
// stage. Personal principles are advisory, not canon: OBEY above still governs when
// the two conflict. CITE closes the loop (D9): the agent records what it actually
// applied, both to `ac principles cite` (the usage log) and as one line in its
// summary — no workflow result schema gains a field (every `additionalProperties:
// false` schema stays byte-identical).
function principlesFor(stage, role, files) {
  const filesFlag = files ? ` --files "${files}"` : ''
  return `\n\nPRINCIPLES (personal, advisory — OBEY above is canon and always wins): run ` +
    `\`ac principles brief --stage ${stage}${filesFlag} --by ${role}\` in ${root} and apply ` +
    `anything it returns — HARD RULES always, the IN SCOPE index at your judgement.`
}
const CITE =
  `\n\nWhen you are done, run \`ac principles cite <id>… --stage <stage> --by <role>\` for every ` +
  `principle you actually applied (skip if you applied none), and add one line to your summary: ` +
  `\`principles applied: <ids | none>\`.`
// (D2) — the verifier sees hard rules ONLY, non-blocking: a violation is a finding, never a
// criterion failure (CRITERIA.md stays the sole bar, ADR-021).
const VERIFY_RULES =
  `\n\nPRINCIPLES (hard rules only, personal — never the bar): run ` +
  `\`ac principles brief --stage verify --rules-only --by verifier\` in ${root}. A violation goes ` +
  `in findings[] titled "principle <id>: …" with outsideCriteria:true — it is NEVER grounds to set ` +
  `passed=false or fail any criterion.`
// principles-block:end

// ADR-031 — the implementer sees the BAR it will be judged against.
//
// CRITERIA.md is pre-registered, goal-derived and plan-blind (ADR-021), written BEFORE the
// plan exists, and the planner already aims every task at it. The EXECUTOR, however, never
// saw it: it implemented against PLAN.md and was then judged against a bar it could not
// read. Measured on a real project, HALF of all execute runs failed first-pass verification
// and cost 2.1x as a result (47min vs 22min mean) — not because the verifier was strict,
// but because the implementer was working blind to the acceptance test.
//
// This does NOT weaken the gate. ADR-021 constrains the VERIFIER — it must stay plan-blind
// and gather its own evidence — and says nothing about the implementer. Showing the
// acceptance test to whoever writes the code is ordinary engineering, not teaching to the
// test.
//
// The "implement the GOAL, not the criterion text" caution is load-bearing: a criterion is
// one falsifiable OBSERVATION of the goal, not a spec to satisfy narrowly. Gaming the
// observation while missing the intent still fails, because the verifier re-derives its
// evidence adversarially and never replays this file.
//
// Appended to the three IMPLEMENTER prompts only (execPrompt / healPrompt / batchPrompt) —
// deliberately NOT to OBEY, which also feeds the integrator, teardown and test gate, none
// of which implement anything and none of which should be steered by the bar.
const BAR =
  `\n\nACCEPTANCE BAR (read-only): ${root}/.astrocode/phases/${phaseSlug}/CRITERIA.md — the ` +
  `pre-registered, goal-derived criteria this phase is verified against (if present; absent is ` +
  `fine, just proceed). Read it BEFORE you start and make sure your work would satisfy every ` +
  `criterion your task touches. Implement the GOAL, not the criterion text: each criterion is ` +
  `one falsifiable observation of the goal, so special-casing to satisfy its literal wording ` +
  `while missing the intent still FAILS — the verifier gathers its own evidence independently ` +
  `and never replays this file. Never edit CRITERIA.md.`

// Phase 55 (C4): every IMPLEMENTER summary ends with a `skipped / not checked:` line (the
// executor agent requires it too; repeated here because a batch or heal prompt is the one
// place a model might drop it). It goes to the HUMAN report only, as `notChecked` in the
// return value, and is NEVER interpolated into a verifier prompt: the verifier stays
// claim-blind (ADR-021). Same implementer set as BAR plus remediate, not the verify, cheap,
// testgate, integrator, teardown or stamp-audit prompts.
const NOT_CHECKED =
  ` End your summary with the line \`skipped / not checked: <items | none>\` — required, even ` +
  `when it is none.`

// Pure: pull the closing line out of a summary (a string, or an object with .summary). Returns
// the items text, or null when the line is absent or says none. The last match wins.
const notCheckedItems = (res) => {
  const text = typeof res === 'string' ? res : res && typeof res.summary === 'string' ? res.summary : ''
  const found = [...text.matchAll(/^[ \t>*_-]*skipped \/ not checked:[ \t*_]*(.*)$/gim)]
  const items = found.length ? found[found.length - 1][1].trim() : ''
  return items && !/^none\b\.?$/i.test(items) ? items : null
}
const notCheckedList = [] // [{ from, items }] — surfaced as `notChecked` for the human report
const viaNotChecked = async (from, pending) => {
  const res = await pending
  const items = notCheckedItems(res)
  if (items) notCheckedList.push({ from, items })
  return res
}

// Phase-07 / ADR-017: TASK_SCHEMA items gain `done: boolean` (required).
// WHY required AND boolean: without a strict schema the Discover agent can omit
// `done` entirely (returns {} or null) and the skip-wiring would treat the
// absence as "unclear" and re-execute — the exact phase-04 re-run trap.
// `additionalProperties: false` at every level is a canon invariant (CONVENTIONS.md).
// The done field drives buildWaves(tasks, preCompleted) pre-seeding so dependents
// of stamped tasks are ready in wave 1 and the stamped tasks never appear in any
// wave (phase-07 resumability, ADR-017).
const TASK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          file: { type: 'string', description: 'The paths of the files this task creates or edits, comma-separated, from its file:/files: line; never the plan\'s own path' },
          depends_on: { type: 'array', items: { type: 'string' } },
          done: { type: 'boolean' },
          // #10 — true ONLY when the plan explicitly declares the task commit-free (a
          // verification-only gate). Such a task is exempt from the completeness audit,
          // which otherwise fails it on every run and skips Verify. Declared, never
          // inferred from a missing `file`: an undeclared no-commit task is still a
          // silently dropped task and must still fail the audit.
          no_commit: { type: 'boolean' },
        },
        // ADR-038 — `file` is REQUIRED. Benchmark #3: Discover omitted it for every task of
        // one 24-task phase (and supplied it for all 17 of another, same models, same plan
        // format). A task with no `file` claims the `*` wildcard, the wildcard collides with
        // everything including another wildcard, so buildWaves admitted exactly one task per
        // wave — 24 singleton waves, maxWidth 1, and the strategy rule silently chose
        // `sequential` for a phase four times the parallel threshold. It reported `passed`
        // and nothing said why. Requiring the field turns a silent capability loss into a
        // schema violation the agent must fix, the same move ADR-035 made for `tasks: 0`.
        required: ['id', 'title', 'file', 'depends_on', 'done'],
      },
    },
  },
  required: ['tasks'],
}

phase('Discover')
// Phase-07 / ADR-017: the Discover prompt's done-detection instruction must be
// DEAD-SIMPLE and mechanical — one grep per task, no reasoning prose.  Discover
// may run on the haiku tier (CONTEXT.md § "Done-detection must be mechanical").
// The exact grep pattern "(phase ${phaseNum} <taskId>)" includes the closing paren
// so `t1` never matches `t14` (the t1/t14 trap, CONTEXT.md note 1).  phaseNum is
// interpolated by the script at prompt-build time (never invented by the agent).
// --fixed-strings ensures parens are literal, not regex metacharacters.
const disc = await agent(
  `Read every plan/task file under ${root}/.astrocode/phases/${phaseSlug}/ (PLAN.md and any NN-*.md). ` +
    `Return the full task list with explicit dependencies — depends_on lists the ids of tasks ` +
    `that must complete before this one. Use the ids exactly as written in the plan.\n\n` +
    `file: the paths of the files this task creates or edits, comma-separated, exactly as the task's ` +
    `\`file:\` or \`files:\` line (or its Files/Touches list) names them — paths only, no backticks or notes. ` +
    `Never the plan itself: not PLAN.md, not any file under .astrocode/phases/. The wave builder runs ` +
    `two tasks in parallel only when their files differ, so a wrong file here makes every task collide. ` +
    `Leave it empty only when the task names no file at all.\n\n` +
    `For each task, set done:true or done:false using this EXACT check (replace <taskId> with the task id):\n` +
    `  git log --oneline --fixed-strings --grep "(phase ${phaseNum} <taskId>)"\n` +
    `If the command returns at least one line, set done:true; otherwise set done:false.\n\n` +
    `Set no_commit:true ONLY for a task the plan explicitly declares commits nothing ` +
    `(\`commits: none\`, e.g. a verification-only gate). Omit it for every other task — never ` +
    `infer it from a missing or empty file.`,
  { schema: TASK_SCHEMA, phase: 'Discover', model: models.discover, effort: reasoning.discover },
)

// >>> MIRROR of lib/waves.mjs — keep in sync (Workflow sandbox can't import) >>>
/**
 * Return the set of files a task claims, for collision detection.
 *
 * Why the wildcard '*':  a task with no declared `file` can't be proven
 * disjoint from anything — we don't know what it touches.  Claiming '*'
 * forces it to run alone (safe over fast).  The planner SHOULD declare files;
 * this is the fallback when it doesn't.
 *
 * Discover often copies the plan's line as written (`` `lib/a.mjs` (new), … ``) or names the plan
 * itself, so the claim is normalised: notes in parentheses, backticks and labels are dropped, only
 * path-like tokens count, and the plan or any file in the phase folder is no claim. A shared
 * `(new)` or `PLAN.md` made every task collide and the run silently sequential (fix
 * 2026-10-27-execute-never-runs-tasks-in-parallel); nothing left means the '*' wildcard.
 *
 * @param {{ file?: string }} task
 * @returns {Set<string>}
 */
function claimedFiles(task) {
  const tokens = String(task.file || '').replace(/\([^)]*\)/g, ' ').split(/[\s,;]+/)
    .map((t) => t.replace(/[`'"*]/g, ''))
    .filter((t) => /^[\w@.~+\/-]+$/.test(t) && /[./]/.test(t) && !/^[-.]+$/.test(t))
    .filter((t) => !/(^|\/)PLAN\.md$/.test(t) && !/(^|\/)\.astrocode\/phases\//.test(t))
  return tokens.length ? new Set(tokens) : new Set(['*'])
}

/**
 * Return true when two file-claim sets overlap and therefore must NOT share a
 * parallel wave.  The wildcard '*' collides with everything, including another
 * '*', because we never know what a no-file task writes.
 *
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {boolean}
 */
function filesCollide(a, b) {
  return a.has('*') || b.has('*') || [...a].some((f) => b.has(f))
}

/**
 * Partition tasks into dependency-respecting waves, further constrained so
 * that no two tasks in the same wave claim an overlapping file.
 *
 * Algorithm — Kahn layering with a file-disjointness guard:
 *   1. Find all tasks whose dependencies are already in `completed`.
 *   2. Greedily admit ready tasks into the current wave, skipping any whose
 *      file-set would collide with a file already claimed in this wave.
 *      The first ready task is ALWAYS admitted, so progress is guaranteed.
 *   3. Mark the admitted tasks complete and repeat until none remain.
 *   4. If no task is ready (cycle or unknown id) put the remainder together
 *      in one final wave — the least-bad fallback that still terminates.
 *
 * Why greedy admission is correct: the skipped tasks are "ready" (deps done)
 * but deferred only for file-safety; their deps stay satisfied, so they will
 * be admitted to the very next wave.  No task is starved indefinitely.
 *
 * Phase-07 resumability — `preCompleted`:
 *   When /astro-execute is re-run after a partial failure, Discover passes the
 *   ids of tasks whose commit stamp was already found on the branch.  Those ids
 *   seed `completed` before the Kahn loop begins, so their dependents are
 *   immediately "ready" in wave 1 (the whole point — without pre-seeding a
 *   dependent would stall behind a dep that is done but absent from `remaining`
 *   and would therefore never enter `completed`).  Pre-seeded tasks are also
 *   filtered OUT of `remaining` so they never appear in any emitted wave —
 *   re-executing a stamped task would be incorrect.  The default `new Set()`
 *   keeps every existing caller compatible with zero behaviour change.
 *
 * @param {Array<{ id: string, file?: string, depends_on: string[] }>} tasks
 * @param {Set<string>} [preCompleted=new Set()]  Task ids already done on the
 *   branch (found via commit-stamp grep).  Safe to omit — defaults to an empty
 *   set so all existing callers are unaffected.
 * #187 — `doneDeps` (done id → its depends_on): a done task stands in for its own predecessors, so
 *   when stamps landed out of order (rb17 done, rb16 pending) rb18 still waits for rb16. Without it a
 *   done dependency satisfies its dependents at once, as before.
 *
 * @returns {{ waves: Array<typeof tasks>, deferredForFiles: number }}
 */
function buildWaves(tasks, preCompleted = new Set(), doneDeps = new Map()) {
  // Seed completed with every pre-done id so their dependents are satisfied
  // from the very first Kahn iteration (phase-07 resumability).
  const completed = new Set(preCompleted)
  const waves = []
  let deferredForFiles = 0
  // Filter pre-done ids out of remaining: a stamped task must never appear in
  // any wave even though its id satisfies dependents' depends_on checks above.
  let remaining = tasks.filter((t) => !completed.has(t.id))
  // A done dependency is replaced by its own predecessors, transitively (`seen` stops a cycle).
  const expand = (d, seen) => {
    if (!doneDeps.has(d)) return [d]
    if (seen.has(d)) return []
    seen.add(d)
    return doneDeps.get(d).flatMap((x) => expand(x, seen))
  }
  const deps = new Map(remaining.map((t) => [t, t.depends_on.flatMap((d) => expand(d, new Set()))]))

  while (remaining.length) {
    const ready = remaining.filter((t) => deps.get(t).every((d) => completed.has(d)))
    if (!ready.length) {
      // Dependency cycle or a depends_on referencing an id that does not exist
      // in this task list.  Running the remainder together is wrong in the
      // general case but it terminates and doesn't lose tasks, which beats an
      // infinite loop or a hard error that leaves the phase stuck.
      waves.push(remaining)
      break
    }

    // Greedy file-disjoint admission into this wave.
    const wave = []
    const waveFiles = new Set()
    for (const t of ready) {
      const tf = claimedFiles(t)
      if (wave.length && filesCollide(tf, waveFiles)) {
        // File collision with something already admitted this wave — defer to
        // the next iteration.  deps remain satisfied; t will be first-in-line.
        deferredForFiles++
        continue
      }
      wave.push(t)
      tf.forEach((f) => waveFiles.add(f))
    }

    waves.push(wave)
    wave.forEach((t) => completed.add(t.id))
    remaining = remaining.filter((t) => !wave.includes(t))
  }

  return { waves, deferredForFiles }
}

/**
 * Identify which tasks of a parallel wave failed to come back.
 *
 * `parallel()` resolves positionally: results[i] corresponds to wave[i], and a
 * failed or skipped executor resolves to `null` — the Workflow tool never
 * rejects the whole call.  An isolation failure (e.g. "Cannot create agent
 * worktree: not in a git repository" when the harness can't make a worktree)
 * therefore shows up as a null HOLE, not an exception.  Blindly `.filter(Boolean)`
 * over the results drops those deliverables silently — the bug that let a whole
 * wave vanish and only surface as a downstream "goal absent" verdict.
 *
 * This returns exactly the subset of `wave` whose executor returned falsy, so
 * the caller can re-run those tasks on-branch (sequential) and degrade
 * gracefully instead of losing work.  A `results` array shorter than `wave`
 * (defensive: should never happen) treats the missing tail as failed.
 *
 * @param {Array<object>} wave      the tasks dispatched into parallel(), in order
 * @param {Array<unknown>} results  the positional parallel() return (nulls = failed)
 * @returns {Array<object>} the subset of `wave` whose executor returned falsy
 */
function missingFromWave(wave, results) {
  return wave.filter((_, i) => !results[i])
}

/**
 * Classify the file-ownership overflow of one branch against the wave's claim map.
 *
 * WHY THIS EXISTS — phase-04 cause #2:
 *   An executor wrote outside its declared file set.  When the overflow file is
 *   also claimed by a PEER task in the same wave, integrating both branches would
 *   stack duplicate code with NO conflict marker (textual clean ≠ correct code).
 *   ADR-016 mandates the collision path routes to the heal ladder; overflow into
 *   unclaimed files integrates with a ⚠ advisory (the phase-04 t14 hooksPath fix
 *   was legitimate — blanket rejection would have thrown away good work).
 *
 * Rules (ADR-016):
 *   - declared set contains '*' → wildcard task; no overflow is possible (clean).
 *   - extraFiles = changedFiles ∖ declaredFiles.
 *   - If extraFiles is empty → clean.
 *   - If any extraFile is claimed by a DIFFERENT task in waveClaimMap → collision.
 *     (The declaringTaskId entry is ignored — a task cannot collide with itself.)
 *   - Otherwise all extraFiles are harmless overflow → advisory only.
 *
 * @param {string[]} changedFiles
 *   Files actually changed by the executor (output of git diff --name-only).
 *
 * @param {Set<string>} declaredFiles
 *   The claimedFiles() set for the declaring task.  '*' means wildcard.
 *
 * @param {Map<string, Set<string>>} waveClaimMap
 *   Mapping of OTHER tasks' ids → their claimedFiles() sets.  The declaring
 *   task's own id should be omitted by the caller but is also excluded here as
 *   a safety net (a task cannot collide with itself).
 *
 * @param {string} [declaringTaskId]
 *   Optional id of the declaring task.  If it appears in waveClaimMap it is
 *   ignored, preventing self-collision false positives.
 *
 * @returns {{ kind: 'clean' | 'collision' | 'harmless', extraFiles: string[] }}
 */
function classifyOverflow(changedFiles, declaredFiles, waveClaimMap, declaringTaskId) {
  // Wildcard task claims '*' — it can touch anything by definition.  No overflow
  // concept applies; skip all classification and return clean immediately.
  if (declaredFiles.has('*')) {
    return { kind: 'clean', extraFiles: [] }
  }

  // Extra files: changed but not among the task's declared set.
  const extraFiles = changedFiles.filter((f) => !declaredFiles.has(f))

  if (!extraFiles.length) {
    // Executor touched only what it declared — the happy path.
    return { kind: 'clean', extraFiles: [] }
  }

  // Check each extra file against every peer's claim set (excluding self).
  for (const [peerId, peerFiles] of waveClaimMap) {
    // Safety net: ignore own entry — a task cannot collide with itself.
    if (peerId === declaringTaskId) continue
    for (const f of extraFiles) {
      if (peerFiles.has(f) || peerFiles.has('*')) {
        // At least one extra file is claimed by a peer — the whole result is
        // collision.  The integrator must NEVER cherry-pick this branch; route
        // to the heal ladder.  We still return ALL extraFiles (not just the
        // colliding ones) for complete observability in the heal report.
        return { kind: 'collision', extraFiles }
      }
    }
  }

  // All extra files are unclaimed by any wave peer — integrate with ⚠ advisory.
  return { kind: 'harmless', extraFiles }
}

/**
 * Given a wave's task list, the integrator's conflict objects, and the set of
 * task ids the integrator confirmed as integrated, return the ordered
 * (plan/wave order) list of tasks that must be re-run on-branch at the
 * integrated tip.
 *
 * WHY THIS EXISTS — the phase-04 wave-2 trap:
 *   Git auto-merged stacked duplicate helper copies with *no conflict marker*;
 *   textual success ≠ correct code.  ADR-014 mandates drop-and-rerun at the
 *   integrated tip — NEVER rebase.  This function resolves exactly which tasks
 *   need that re-run so wide waves don't wastefully re-run confirmed work.
 *
 * Rules (ref ADR-014 + CONTEXT.md § "Branch→task mapping"):
 *   1. A conflict whose taskId is non-null → add that task (if it exists in
 *      the wave; silently ignore phantom ids from a confused integrator).
 *   2. A conflict whose taskId is null → add every wave task NOT in
 *      integratedTaskIds (the set of task-ids the integrator explicitly
 *      confirmed landed).
 *   3. Deduplicate by task id; preserve wave (plan) order throughout.
 *
 * @param {Array<{ id: string, [key: string]: unknown }>} wave
 *   The ordered task list for the current wave (plan order is preserved in output).
 *
 * @param {Array<{ branch: string, taskId: string|null }>} conflicts
 *   Conflict objects from the integrator.  taskId is the wave-task id the
 *   integrator mapped to this branch, or null when it could not map.
 *
 * @param {Set<string>} integratedTaskIds
 *   The set of task ids the integrator explicitly confirmed as integrated.
 *   Used only for null-taskId conflicts: tasks absent from this set are
 *   candidates for re-run.
 *
 * @param {((branch: string) => string) | undefined} branchForTask
 *   Optional inverse lookup (branch → taskId).  Accepted for API symmetry so
 *   callers can pass their mapping closure; the pure computation here does not
 *   need it — taskIds are already encoded in the conflict objects.
 *
 * @returns {Array<typeof wave[number]>} Deduplicated, plan-order subset of
 *   `wave` that must be re-run.
 */
function resolveHealList(wave, conflicts, integratedTaskIds, branchForTask) {
  // Build a fast id→task index; preserves nothing about order (we re-sort at
  // the end against the original wave array to guarantee plan order).
  const waveById = new Map(wave.map((t) => [t.id, t]))

  // Collect the set of task ids that need re-running (dedup via Set).
  const toRerun = new Set()

  for (const conflict of conflicts) {
    if (conflict.taskId !== null && conflict.taskId !== undefined) {
      // Mapped conflict: the integrator is confident this branch belongs to
      // exactly one task.  Add it if it exists in this wave.
      if (waveById.has(conflict.taskId)) {
        toRerun.add(conflict.taskId)
      }
      // If taskId is not in the wave, ignore — the integrator may reference a
      // task from a different wave or a phantom id; we must not throw.
    } else {
      // Unmapped conflict (taskId === null): we cannot trust *any* un-confirmed
      // task — re-run every wave task the integrator did not confirm integrated.
      // This is the conservative path that closes the phase-04 phantom-merge
      // gap for wide waves where the integrator loses track of a branch.
      for (const t of wave) {
        if (!integratedTaskIds.has(t.id)) {
          toRerun.add(t.id)
        }
      }
    }
  }

  // Return the matching tasks in the original wave (plan) order.  Filtering
  // the wave array (rather than iterating toRerun) is what guarantees this.
  return wave.filter((t) => toRerun.has(t.id))
}
// <<< MIRROR <<<

// A task's declared files as one list ('' when none): the normalised claim the wave builder uses,
// so every prompt shows the same files and never the plan path (fix 2026-10-27-…-in-parallel).
const declaredFiles = (t) => (claimedFiles(t).has('*') ? '' : [...claimedFiles(t)].join(', '))

const tasks = disc.tasks

// ADR-035 — a phase that discovers ZERO tasks is a HARD FAILURE, never a quiet no-op.
//
// Benchmark #2: a wave integrator ran an unscoped `git stash -u` in the shared tree and
// swept away another phase's completed PLAN.md/CRITERIA.md/ACCEPTANCE.md. The next
// execute run then found no plan, discovered nothing, and returned
// `{tasks:0, waves:0, executed:0, strategy:"sequential", integrationFailed:null}` —
// every field benign, indistinguishable from a small sequential phase that simply had
// little to do. Four steps, each reporting success, on top of destroyed work.
//
// There is no legitimate reason to reach here with zero tasks: /astro-execute already
// refuses to start without a PLAN.md, so an empty discovery means the plan is missing,
// unreadable, or was destroyed between planning and execution. Failing loudly here is
// the difference between "the phase did nothing" being visible and being invisible.
// (An ALL-STAMPED re-run is a different case entirely and is handled downstream at
// `executableTasks.length === 0 && tasks.length` — that path still short-circuits to
// Verify, because those tasks genuinely landed.)
if (!Array.isArray(tasks) || tasks.length === 0) {
  const reason =
    `Discover found ZERO tasks for phase ${phaseSlug}. A phase always has tasks — ` +
    `/astro-execute will not start without a PLAN.md — so this means the plan is missing, ` +
    `unreadable, or was destroyed after planning (check \`git stash list\` and \`git status\`; ` +
    `plan artifacts are untracked, so a stash/clean in the shared tree can remove them). ` +
    `Refusing to report a benign no-op over work that may have been lost.`
  log(`✖ ${reason}`)
  return {
    phase: phaseSlug,
    tasks: 0,
    waves: 0,
    executed: 0,
    skipped: [],
    blocked: [],
    healed: [],
    remediationCycles: 0,
    stoppedReason: 'no-tasks',
    integrationFailed: null,
    verdict: { passed: false, criteriaFound: false, summary: `FAIL — ${reason}`, criteria: [] },
  }
}
// Phase-07 / ADR-017: tasks Discover marked done (stamp found on branch) pre-seed
// buildWaves so their dependents are immediately "ready" in wave 1 and the stamped
// tasks themselves never appear in any wave (CONTEXT.md § "Wave building: done task
// ids PRE-SEED the completed set").  skippedTaskIds is exposed in the return value
// so /astro-execute can narrate which tasks were skipped.
// Skips are narrated at discovery time ONLY — never re-checked mid-run
// (CONTEXT.md note 4: a task completed by THIS run is tracked by the run itself,
// not by stamps; re-grepping mid-run would produce false positives for in-flight
// work and is explicitly out of scope per the phase-07 plan).
const skippedTaskIds = tasks.filter((t) => t.done).map((t) => t.id)
const preCompleted = new Set(skippedTaskIds)
for (const id of skippedTaskIds) {
  log(`• task ${id} already on branch (stamp found) — skipping`)
}
// Only tasks that are NOT yet stamped on the branch enter the wave builder.
// We filter to executableTasks rather than passing the full tasks array so the
// call site makes the intent explicit (only executable tasks need waves built).
// preCompleted still seeds the completed set inside buildWaves so dependents of
// done tasks are immediately "ready" in wave 1 (the whole point of pre-seeding).
const executableTasks = tasks.filter((t) => !t.done)
// #187: a done task's dependents still wait for its pending predecessors (stamps can land out of order).
const doneDeps = new Map(tasks.filter((t) => t.done).map((t) => [t.id, t.depends_on]))
const pendingIds = new Set(executableTasks.map((t) => t.id))
const doneAhead = tasks.filter((t) => t.done && t.depends_on.some((d) => pendingIds.has(d))).map((t) => t.id)
if (doneAhead.length) log(`• done tasks with pending predecessors: ${doneAhead.join(', ')} — their dependents wait for those predecessors`)
const { waves, deferredForFiles } = buildWaves(executableTasks, preCompleted, doneDeps)
log(
  `${tasks.length} task(s) in ${waves.length} wave(s)` +
    (skippedTaskIds.length ? ` (${skippedTaskIds.length} already done)` : '') +
    (deferredForFiles ? ` (${deferredForFiles} same-file deferral(s) to avoid collisions)` : ''),
)

// ---- pick an execution strategy ---------------------------------------------
// A "sequential": run tasks one at a time directly on the working branch. Each
//   commit is visible to the next task (so depends_on holds by construction) and
//   to the verifier. Correct and simple; no intra-wave parallelism.
// B "parallel": keep worktree isolation within a wave for speed, then an integrator
//   agent merges that wave's commits onto the working branch and advances HEAD, so
//   the NEXT wave's worktrees fork from the integrated tip.
// Auto-rule: stay on A while it's "fast enough" — few tasks, or no wave wide enough
//   for B to pay off — and switch to B otherwise. Override with args.strategy
//   ('sequential' | 'parallel'); tune the A/B cutover with args.seqBudget.
const SEQ_BUDGET = Number(input.seqBudget) || 8
const maxWidth = waves.length ? Math.max(...waves.map((w) => w.length)) : 0
// Worktree robustness: some environments are worktree-HOSTILE — the harness fires
// one `git worktree add` per parallel agent, and under a wide wave the concurrent
// adds lose a lock race, so a MAJORITY fail with "Cannot create agent worktree: not
// in a git repository" while a few win (the partial-success signature: e.g. 6 of 18
// succeeded).  config.use_worktrees (passed through args as `useWorktrees`) lets such
// a project opt out of the parallel path entirely — clean sequential on-branch, zero
// failed-agent noise.  Default true (back-compat).  An explicit args.strategy still
// wins (escape hatch); only the AUTO picker respects the flag.
const useWorktrees = input.useWorktrees !== false
const strategy =
  input.strategy === 'sequential' || input.strategy === 'parallel'
    ? input.strategy
    : !useWorktrees || tasks.length <= SEQ_BUDGET || maxWidth < 2
      ? 'sequential'
      : 'parallel'
// ADR-038 — name the REASON, not just the outcome. `maxWidth < 2` is the only path to
// sequential once the budget is cleared, and it is reachable two very different ways: a
// genuinely serial dependency chain (correct) or every task claiming the `*` wildcard
// because Discover omitted `file` (a silent capability loss). Both used to print the same
// line. `strategyReason` is also returned to the caller, so a benchmark asking "did the
// parallel path engage?" can distinguish them without reading the log.
// Counted through claimedFiles, so a `file` that names only the plan counts as no file too.
const wildcardTasks = executableTasks.filter((t) => claimedFiles(t).has('*')).length
const strategyReason =
  input.strategy === 'sequential' || input.strategy === 'parallel'
    ? `explicit args.strategy=${input.strategy}`
    : !useWorktrees
      ? 'use_worktrees=false'
      : tasks.length <= SEQ_BUDGET
        ? `${tasks.length} task(s) <= seqBudget ${SEQ_BUDGET}`
        : maxWidth < 2
          ? wildcardTasks
            ? `widest wave is 1 — ${wildcardTasks} task(s) declare NO file and claim the '*' wildcard, which collides with everything (ADR-038)`
            : 'widest wave is 1 — the dependency graph is genuinely serial'
          : `widest wave ${maxWidth} > 1 and ${tasks.length} > seqBudget ${SEQ_BUDGET}`
log(`strategy: ${strategy} — ${strategyReason} (worktrees ${useWorktrees}, ${deferredForFiles} same-file deferral(s))`)
if (strategy === 'sequential' && wildcardTasks && tasks.length > SEQ_BUDGET) {
  log(
    `⚠ this phase was large enough to run in parallel but was DOWNGRADED to sequential: ` +
      `${wildcardTasks} of ${executableTasks.length} task(s) declare no \`file\`, so every one claims the ` +
      `'*' wildcard and no two can share a wave. This is a capability loss, not a property of the phase.`,
  )
}

// Per-task agent label: `exec:t9 publish a partial unit…`. The id alone made a long
// /workflows run a column of opaque codes (#39); the title is already on the task.
// Truncated because the value is recognising the row, and the column is narrow.
const LABEL_MAX = 48
const taskLabel = (kind, t) => {
  const full = t.title ? `${kind}:${t.id} ${String(t.title).replace(/\s+/g, ' ').trim()}` : `${kind}:${t.id}`
  return full.length > LABEL_MAX ? full.slice(0, LABEL_MAX - 1) + '…' : full
}

// execPrompt carries the file-ownership hygiene sentence (phase-06 t3 / ADR-016):
// executors must declare up-front if they touch files outside their declared set.
// The integrator — NOT the executor — decides whether that overflow routes to the
// heal ladder (collision) or integrates with a ⚠ advisory (harmless).  Keeping this
// contract in the prompt prevents silent cross-file pollution; the sentence must NOT
// appear in healPrompt because heal re-runs are sequential on-branch and the
// co-scheduling hazard is gone by then (CONTEXT.md note 1).
// #24 — the executor verifies its OWN stamp before reporting. A rule that held for 15 of
// 17 commits in one run is a rule whose failures stay invisible until the integrator
// and the audit need the stamp — each miss then costs a full heal cycle on work that
// was already complete and correct. The executor knows its task id; checking is one git
// call, and amending its own not-yet-integrated commit is the cheapest place to fix it.
// #180 — a post-commit hook may already have pushed the commit; amending it then rewrites a pushed
// commit and the branch diverges from its remote. The heal step and the completeness audit already
// repair an unstamped commit, so a pushed one is reported, never rewritten.
const NO_AMEND_PUSHED =
  `Amend ONLY a commit no remote has: if \`git branch -r --contains HEAD\` prints anything, the commit ` +
  `is already pushed — never rewrite it; report it as committed unstamped, with its hash, and the heal ` +
  `step repairs it. `

const stampSelfCheck = (t) =>
  `Before you report success, CHECK the stamp: run \`git log -1 --format=%s\` and confirm the ` +
  `subject ends with \`(phase ${phaseNum} ${t.id})\`. If it does not, fix it with ` +
  `\`git commit --amend -m "<subject> (phase ${phaseNum} ${t.id})"\` and check again. ${NO_AMEND_PUSHED}Never report ` +
  `an unstamped commit as done: the integrator maps branches by this stamp, and a miss costs a ` +
  `whole heal cycle to repair. `

const execPrompt = (t) =>
  `Implement task ${t.id} — "${t.title}" — of phase ${phaseSlug} in project ${root}.\n` +
  `Plan: ${root}/.astrocode/phases/${phaseSlug}/PLAN.md (your task is ${t.id})\n` +
  `Declared files: ${declaredFiles(t) || 'none declared'}\n` +
  `Make the change test-first where it adds behavior, run the tests, and make ONE atomic ` +
  `commit with a clear message. Match the project canon exactly (stack, naming, patterns). ` +
  `touch ONLY your declared file(s); if other changes are genuinely required, say so in your summary. ` +
  `If this is a RED-test task whose import would crash at module load because the export does not exist yet, use the dynamic-import pattern (\`await import(...)\` inside async tests) — do NOT implement the missing export; that is the impl task's job (ADR-018). ` +
  `End the commit subject with the stamp \`(phase ${phaseNum} ${t.id})\` — this exact suffix ` +
  `enables idempotent re-execution (ADR-017): a later re-run of /astro-execute will detect ` +
  `the stamp and skip this task rather than re-executing it. ` +
  (t.no_commit ? '' : stampSelfCheck(t)) +
  `Return a short summary of what you changed.` + NOT_CHECKED +
  (t.no_commit
    ? `\nThis task is declared COMMIT-FREE in the plan (a verification-only gate): do the ` +
      `checks it describes and report the result, but make NO commit — there is nothing to ` +
      `stamp, and an empty commit made only to satisfy an audit is a fake entry in history.`
    : '') +
  OBEY +
  BAR +
  principlesFor('execute', 'executor', declaredFiles(t)) +
  CITE +
  NO_BROAD_STASH +
  SYNC_WORKTREE

// #21 — a parallel executor reports WHERE its work is: the branch its worktree is on and
// the commit it made. That is evidence from a second agent, independent of the integrator,
// which used to be the only witness to what branches existed: when it failed to list one
// (or excluded it as "the target" from inside the wrong tree), "I did not list it" became
// "the task was never executed" — the heal ladder rebuilt the task differently, and in a
// second report eleven downstream tasks had nothing to build on. The script still runs
// no git (ADR-008); it compares two agents' accounts of the same branches.
const EXEC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    branch: { type: ['string', 'null'] },
    commit: { type: ['string', 'null'] },
  },
  required: ['summary', 'branch', 'commit'],
}
const EXEC_IDENTITY =
  `\nWhen done, report where your work is: branch = the output of \`git rev-parse --abbrev-ref HEAD\` ` +
  `in your working directory, commit = \`git rev-parse HEAD\` if you committed (null if you made no ` +
  `commit). The integrator is checked against this — report what git says, not what you expect.`

const runOnBranch = (t) =>
  // #100 — the on-branch executor reports branch/commit too: without it the script had no
  // signal that a task stopped BLOCKED, and dispatched its dependents on top of nothing.
  viaNotChecked(t.id, agent(execPrompt(t) + EXEC_IDENTITY, { label: taskLabel('exec', t), phase: 'Execute', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: EXEC_SCHEMA }))

// healPrompt is DISTINCT from execPrompt — it tells the executor this is a HEAL
// re-run after an integration cherry-pick conflict, so it must not blindly pick up
// where the failed worktree left off.  The dropped attempt on preservedBranch is
// stale by definition (it was written against an old tip); resurrecting it is the
// exact phase-04 wave-2 trap (ADR-014).
//
// open-question-1 (CONTEXT.md § "Open questions"): the planner resolved to bias
// toward fresh implementation and NOT point the executor at the preserved branch's
// diff for "reference" — the dropped attempt is stale by definition, so diffing it
// would anchor the executor to potentially wrong code.  Only the preserved branch
// name is passed (for orientation/blame), not its diff.
const healPrompt = (t, preservedBranch) =>
  `HEAL RE-RUN — task ${t.id} "${t.title}" — after a cherry-pick conflict (ADR-014 drop-and-rerun).\n` +
  `The previous attempt is on \`${preservedBranch}\` (PRESERVED, stale — do NOT resurrect it).\n\n` +
  `Steps:\n` +
  `1. Inspect current HEAD/working-tree state: read relevant files in ${root} first.\n` +
  `2. Implement FRESH against the integrated tip — the dropped attempt is stale by definition.\n` +
  `3. Make ONE atomic commit with a clear message, ending the subject with the stamp \`(phase ${phaseNum} ${t.id})\`.\n\n` +
  `Plan: ${root}/.astrocode/phases/${phaseSlug}/PLAN.md (your task is ${t.id})\n` +
  `Declared files: ${declaredFiles(t) || 'none declared'}\n` +
  `Make the change test-first where it adds behavior, run the tests. ` +
  `Match the project canon exactly (stack, naming, patterns). ` +
  `The stamp \`(phase ${phaseNum} ${t.id})\` must appear at the end of the commit subject — ` +
  `it enables idempotent re-execution (ADR-017) so future re-runs skip this healed task. ` +
  stampSelfCheck(t) +
  `Return a short summary of what you changed.` + NOT_CHECKED +
  OBEY +
  BAR +
  principlesFor('heal', 'executor', declaredFiles(t)) +
  CITE +
  NO_BROAD_STASH

const runHealOnBranch = (t, preservedBranch) =>
  viaNotChecked(t.id, agent(healPrompt(t, preservedBranch), { label: taskLabel('heal', t), phase: 'Execute', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor }))

// Strict schema for the healed-wave test gate (see the helper below).
//
// Why additionalProperties:false + required:['passed']:
//   Without a strict schema the agent can return {} or omit `passed` entirely and
//   the script would treat the absence as "unclear" and continue — the exact
//   phase-04 trap of a silently-skipped test gate (ADR-014 § "healed waves are
//   test-gated before the next wave proceeds").  The schema forces the agent to
//   commit to a boolean verdict; any deviation is a schema validation failure that
//   stops the phase loudly rather than silently proceeding on broken code.
//
// output is NOT required — a passing suite has no useful failure output to return,
// and requiring it would force the agent to emit an empty string every time.
// `ranSuite` (ADR-028) separates "the suite ran and failed" from "this project has
// no runnable suite at all".  Without it the agent faces a question with no correct
// answer — `passed` is forced by the schema, so a project with no tests yields a
// coin-flip verdict, and a `false` there aborts the whole phase over a suite that
// never existed.  It is REQUIRED, not optional: an omitted flag would default-read
// as "a suite ran", reintroducing exactly the ambiguity it exists to remove.
//
// `testsRun` (#79) is the number of tests EXECUTED, skipped/todo excluded. `passed` alone
// is vacuously true for a suite that collects nothing (`node --test` over a glob that
// matches no file exits 0 with `tests 0`), so a wave that just lost its test directory
// passed the gate built to catch it. The gate decides on the count, not the agent's
// wording, and reads a missing or malformed count as zero — it fails closed.
const TESTGATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ranSuite: { type: 'boolean' },
    passed: { type: 'boolean' },
    testsRun: { type: 'integer' },
    output: { type: 'string' },
  },
  required: ['ranSuite', 'passed', 'testsRun'],
}

// GATEPLAN_SCHEMA — what the healed-wave gate runs (phase 59, debt healed-wave-test-gate-still-runs-the).
// The plan is computed in CODE by `ac suite targeted <phase> --json` (lib/targeted.mjs testGatePlan), never
// by an agent's judgement (ADR-021): fast mode (ADR-094) gates a healed wave on the phase's targeted test
// set, `verify.full_suite: phase` or an empty targeted set gates on the full suite. `command` is the empty
// string when there is none. The plan agent only relays it, so a failed or malformed reply is read as "no
// plan" and the gate falls back to the full suite: it never gets weaker than before.
const GATEPLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', enum: ['targeted', 'full'] },
    command: { type: 'string' },
    tests: { type: 'array', items: { type: 'string' } },
    reason: { type: 'string' },
  },
  required: ['mode', 'command', 'tests', 'reason'],
}

const planTestGate = async () => {
  let plan = null
  try {
    plan = await agent(
      `Run \`ac suite targeted ${phaseSlug} --json\` in ${root} and return its JSON fields unchanged ` +
        `(mode, command, tests, reason). Use an empty string for a null command or reason. Run nothing else.`,
      { label: 'testgate-plan', phase: 'Execute', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: GATEPLAN_SCHEMA },
    )
  } catch (e) { plan = null }
  const ok = plan && plan.mode === 'targeted' && typeof plan.command === 'string' && plan.command.trim() && Array.isArray(plan.tests) && plan.tests.length
  return ok ? plan : null
}

// runTestSuite — run the healed-wave test gate in `root` via an executor agent.
//
// Why an agent (not a direct shell call): Workflow scripts cannot run processes
// directly (the Workflow-tool sandbox has no `exec`/`spawn`); an astro-executor
// agent runs in the main working tree and CAN invoke `node --test` (or the
// project's test script) and return a structured verdict.  Using `agentType:
// 'astro-executor'` + `phase:'Execute'` keeps the gate in the execution phase
// rather than the verify phase (the verifier runs goal-backward; this is a
// pure regression gate for the healed wave's diff).
//
// Two prompts, ONE schema and ONE fail-closed rule (ADR-066/028, #79): `plan` is a targeted plan (fast mode,
// ADR-094) or null (full suite). Both run through `ac suite run --command`, so the job waits for the machine
// lock and takes the worker budget (ADR-096) instead of starting beside a mutation run.
const runTestSuite = (plan) => {
  const tail =
    `- testsRun is the number of tests that actually EXECUTED — skipped and todo tests ` +
    `excluded — read from the runner's own summary, never estimated. A suite that runs ` +
    `zero tests (a glob matching no file, an emptied test directory) proves nothing: report ` +
    `testsRun:0 and the gate treats it as a failure. With no runnable suite, testsRun is 0.\n` +
    `CRITICAL: a suite that EXISTS but fails to load, collect, or compile (an import error, ` +
    `a missing module, a collection error) is ranSuite:true + passed:false — a REAL failure. ` +
    `Do NOT report that as "no suite". The distinction is between "there are no tests here" ` +
    `and "the tests are broken"; only the first is benign.\n` +
    `If passed:false, populate output with the failure summary (test names + error messages) ` +
    `so the caller can surface it in the integration-failure report.`
  return agent(
    plan
      ? `Run the phase's targeted tests for the project at ${root}, as the post-heal test gate.\n` +
          `Run exactly this command, nothing wider: \`ac suite run --command ${JSON.stringify(plan.command)} --json\` ` +
          `in ${root}. It runs ${plan.tests.length} test file(s): ${plan.tests.join(', ')}. ` +
          `Do NOT run the full suite.\n` +
          `- The command ran → ranSuite:true, and passed:true only if every test passed.\n` +
          tail
      : `Run the full test suite for the project at ${root}.\n` +
          `Use \`node --test\` (or the equivalent test command for this project) to run ` +
          `all tests under ${root}, and run it through \`ac suite run --command "<cmd>" --json\` ` +
          `so it waits for the machine lock and takes the worker budget. Do NOT skip any tests.\n` +
          `FIRST decide whether a runnable suite EXISTS at all (a test runner/config, a tests ` +
          `directory, a \`test\` script — anything that defines tests for this project).\n` +
          `- No runnable suite exists → ranSuite:false, passed:true. Say so in output. This is ` +
          `NOT a failure; some projects legitimately have no tests yet.\n` +
          `- A suite exists → ranSuite:true, and passed:true only if every test passed.\n` +
          tail,
    { label: 'testgate', phase: 'Execute', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: TESTGATE_SCHEMA },
  )
}

// #25 — cleanup is BEST-EFFORT, one command at a time. It used to be a fixed three-verb
// chain (remove the worktree, delete the branch, prune); a project whose guard denied
// only the last verb stranded all three, and an agent that correctly refuses to work
// around an owner-approved guard then left every branch behind, reported nowhere but
// prose. `git worktree prune` is gone entirely: `git worktree remove` already
// deregisters the worktree, so prune only mattered for directories deleted by hand.
// Anything that cannot be removed comes back as a structured leftover with a reason.
const CLEANUP_STEPS = (target) =>
  `clean it up best-effort, ONE command at a time: (1) if it has a worktree (find it with ` +
  `\`git worktree list\`), \`git worktree remove --force <path>\`; (2) \`git branch -D ${target}\`. ` +
  `Attempt each step even if the other was refused. If a command is DENIED (a hook, a permission ` +
  `rule) or fails, do NOT retry it another way and do NOT work around the guard — record it in ` +
  `leftover[] as {branch, worktree (its path, or null if removed/none), reason (the command and ` +
  `why it did not run)} and move on. Do NOT run \`git worktree prune\`.`

// The strict schema (like TESTGATE_SCHEMA) prevents a silent no-op teardown from
// reading as success: `removed` is required, so the script can diff it against the
// branches it asked for and ⚠-flag any leftover instead of assuming cleanup happened.
const TEARDOWN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    removed: { type: 'array', items: { type: 'string' } },
    // #25 — what could not be removed, and why (a denied command is a normal outcome)
    leftover: { type: 'array', items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          worktree: { type: ['string', 'null'] },
          reason: { type: 'string' },
        },
        required: ['branch', 'reason'],
      } },
    note: { type: 'string' },
  },
  required: ['removed'],
}

// runTeardown — remove the preserved worktree-* branches of SUCCESSFULLY healed
// tasks, after (and only after) the healed wave's test gate passed.
//
// Why this exists (the phase-05 UAT gap): the heal ladder preserves a conflicted
// branch so no work is lost, but once the task has been re-implemented fresh at the
// integrated tip and the suite is green, the preserved branch holds only the stale
// attempt. Leaving it would (a) accumulate dead worktrees and (b) trip the final
// verifier's `git rev-list HEAD..worktree-*` un-integrated-commits check — a
// correctly healed phase would read as stranded work. The script never runs git
// (ADR-005), so an executor agent does the removal; it is given an EXPLICIT list and
// told to touch nothing else — a heal-FAILED branch must stay preserved for
// inspection (ADR-014).
const runTeardown = (w, branches) =>
  agent(
    `You are the HEAL TEARDOWN step for wave ${w + 1} of phase ${phaseSlug}, running in the MAIN ` +
      `working tree of ${root} (you have NO worktree of your own). The following preserved ` +
      `\`worktree-*\` branches belonged to tasks that have since been HEALED: each task was ` +
      `re-implemented fresh and committed on the current branch, and the post-heal test suite ` +
      `passed — so these branches now hold only the stale, superseded attempts:\n` +
      `${JSON.stringify(branches)}\n` +
      `For EACH listed branch, in ${root}, ${CLEANUP_STEPS('<branch>')} Touch ONLY the listed ` +
      `branches — any other \`worktree-*\` branch must stay untouched (it may be a preserved ` +
      `failed heal under inspection). Return removed=[the branches whose branch ref you actually ` +
      `deleted] and leftover=[everything you could not fully remove].`,
    { label: `teardown:w${w + 1}`, phase: 'Execute', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: TEARDOWN_SCHEMA },
  )

// Each conflict item is an object with branch + taskId so the script can drive
// runOnBranch(t) for exactly the right task when healing a wave conflict (ADR-014).
// Keeping items as plain strings would lose the branch→task mapping and force
// re-running the whole wave remainder unnecessarily.  taskId is nullable: phase-14 t7
// (ADR-027 decision 3) maps it via a MECHANICAL read of the ADR-017 commit-subject
// stamp `(phase NN tK)` — changed-file/message inference survives only as the
// fallback for a stamp-less commit.  If neither maps confidently the integrator
// returns null and the script re-runs every wave task not explicitly confirmed
// as integrated.  additionalProperties:false at every level is required by canon.
//
// Phase-06 t3 additions (ADR-015 cause #1 stale base; ADR-016 cause #2 overflow):
//   - staleBranches: branches whose merge-base(HEAD, branch) ≠ HEAD — stale fork base.
//     Same item shape as conflicts so the wave loop can feed both into resolveHealList
//     with no fan-out.  Never cherry-picked; always routed to the heal ladder.
//   - advisories: branches that overflowed into files NOT claimed by any same-wave peer.
//     Integrated (not rejected — the phase-04 t14 hooksPath fix was legitimate) but
//     logged with a ⚠.  Each item carries extraFiles so the log can name the overflow.
// Both are optional (the happy path has neither), so they are NOT in required[].
//
// Phase-14 t2 (ADR-027 decision 2): `tornDown` — the branches this run's integrator
// actually deleted (`git branch -D` / `git worktree remove --force`).  Optional on
// purpose: a wave that tore nothing down (e.g. it healed the whole wave, or a heal
// hasn't reached teardown yet) must not read as a failure by omitting the field.
// The script cross-checks it against the CLEANLY-integrated set immediately after
// this call returns — pure data comparison, the script still runs no git (ADR-008).
const INTEGRATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    integrated: { type: 'boolean' },
    branches: { type: 'array', items: { type: 'string' } },
    tornDown: { type: 'array', items: { type: 'string' } },
    conflicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          taskId: { type: ['string', 'null'] },
        },
        required: ['branch', 'taskId'],
      },
    },
    staleBranches: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          taskId: { type: ['string', 'null'] },
        },
        required: ['branch', 'taskId'],
      },
    },
    advisories: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          taskId: { type: ['string', 'null'] },
          extraFiles: { type: 'array', items: { type: 'string' } },
        },
        required: ['branch', 'taskId', 'extraFiles'],
      },
    },
    // #24 — branches mapped by the content FALLBACK because no commit carried the stamp.
    // The fallback is right to exist; its silence was the defect.
    unstamped: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          taskId: { type: ['string', 'null'] },
        },
        required: ['branch', 'taskId'],
      },
    },
    // #25 — cleanly picked branches this run could not fully remove, plus candidates skipped
    // as already integrated (residue of earlier waves). Reported, never an error.
    leftover: { type: 'array', items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          worktree: { type: ['string', 'null'] },
          reason: { type: 'string' },
        },
        required: ['branch', 'reason'],
      } },
    // #22 — branches whose fork point is behind BASE but whose files do not overlap what
    // moved: picked, and the wave's test gate proves it. Overlap still routes to heal.
    movedBase: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string' },
          taskId: { type: ['string', 'null'] },
          movedFiles: { type: 'array', items: { type: 'string' } },
        },
        required: ['branch', 'taskId', 'movedFiles'],
      },
    },
    // #21 — where the integrator actually stood. Not in the main tree = it would fold onto
    // the wrong branch and exclude a real candidate as "the target"; the wave stops.
    position: {
      type: 'object',
      additionalProperties: false,
      properties: { toplevel: { type: 'string' }, branch: { type: 'string' } },
      required: ['toplevel', 'branch'],
    },
    note: { type: 'string' },
  },
  required: ['integrated'],
}

// The integrator is the only actor that can run git (Workflow scripts cannot). It
// folds a wave's isolated worktree commits onto the working branch; clean worktrees
// are torn down so the next wave forks from the integrated tip; conflicting worktrees
// are PRESERVED so no work is ever silently lost (ADR-014). A healed task's preserved
// branch is removed later by runTeardown — only after its re-run commit landed AND the
// healed wave's test gate passed; a FAILED heal's branch stays for inspection.
//
// wave tasks are passed as an inlined JSON scalar so the integrator has a target SET
// of taskIds to map each worktree-* branch against.  Phase-14 t7 (ADR-027 decision 3):
// the mapping itself is a MECHANICAL grep of the ADR-017 `(phase NN tK)` commit-subject
// stamp, not a judgement call about commit messages — this is what makes a haiku-tier
// integrator safe rather than merely cheaper.  Changed-file/message inference survives
// ONLY as the labelled fallback for a stamp-less commit.  Without a taskId the
// integrator returns null and the script re-runs every wave task not confirmed
// integrated (safe, if wasteful in wide waves) — see resolveHealList.  The scalar is
// small (id + title + file only) to respect the Workflow-arg-size rule.
//
// Phase-06 t4 (ADR-015 cause #1 stale base; ADR-016 cause #2 overflow):
//   The check order per branch is: staleness FIRST, then overflow classification,
//   then cherry-pick.  Staleness is the cheaper check (one merge-base query) and
//   completely gates the overflow check — a stale branch is NEVER classified for
//   overflow, it is always routed to heal regardless of whether the cherry-pick
//   would apply cleanly.  Phase-04 proved textual cleanliness proves nothing.
const integrateWave = (w, wave, reported = [], labelOverride = null) =>
  agent(
    `You are the WAVE INTEGRATOR for phase ${phaseSlug}, running in the MAIN working tree of ${root} ` +
      `(you have NO worktree of your own). The parallel executors each committed on a separate ` +
      `\`worktree-*\` branch (ADR-040: each executor fast-forwards onto the working branch before ` +
      `starting, so most are level — but the harness does not guarantee the fork base, which is why ` +
      `the staleness check below stays). Fold them onto the CURRENTLY checked-out ` +
      `branch so the next wave and the verifier see one combined tree.\n` +
      `Wave task list (taskId mapping target set + declared-file comparison): ` +
      `${JSON.stringify(wave.map((t) => ({ id: t.id, title: t.title, file: declaredFiles(t) })))}\n` +
      (reported.length
        ? `Branches the executors REPORTED for this wave (their own \`git rev-parse\` output): ` +
          `${JSON.stringify(reported)}\nEvery one of these MUST appear in exactly one of branches[], ` +
          `staleBranches[], conflicts[] or leftover[] — the script checks, and an unaccounted one ` +
          `stops the wave. Never exclude one because it is checked out or looks like the target: a ` +
          `branch carrying a \`(phase ${phaseNum} tK)\` stamp for a wave task is a candidate, full stop. ` +
          `Never write that a task "was never executed" — if you cannot find a task's work, say which ` +
          `refs you enumerated and that the task is UNACCOUNTED FOR.\n`
        : '') +
      `0. POSITION: run \`git rev-parse --show-toplevel\` and \`git rev-parse --abbrev-ref HEAD\` and ` +
      `return them as position {toplevel, branch}. If toplevel is not ${root}, or the branch starts ` +
      `with \`worktree-\`, you are NOT in the main working tree: STOP — change nothing, return ` +
      `integrated=false with a note saying where you are. Then record BASE = \`git rev-parse HEAD\` ` +
      `NOW, before any cherry-pick: every staleness check below is against BASE, not the live ` +
      `HEAD — your own picks move HEAD, and a peer you just picked must not make the next branch ` +
      `look stale.\n` +
      `Do exactly this, in ${root}. Each candidate branch is reported under exactly ONE outcome, ` +
      `and once a branch is preserved you MUST CONTINUE to every remaining candidate — never ` +
      `abort the wave on the first bad branch. A preserved branch's clean peers still land in ` +
      `THIS SAME call: resolveHealList already re-runs every wave task not confirmed integrated, ` +
      `so halting early would push correctly-landed work into an executor-tier heal re-run and ` +
      `spend more than the cheap tier saved. Do NOT self-retry a preserved branch and do NOT ask ` +
      `for a stronger model — that is exactly the textual rescue ADR-014/ADR-015 forbid; a bad ` +
      `branch's task is re-run by the heal ladder, never by you.\n` +
      `1. List candidates: \`git for-each-ref --format='%(refname:short)' refs/heads/ | grep '^worktree-'\`. ` +
      `Keep only branches where \`git cherry HEAD <branch>\` prints at least one line starting with ` +
      `\`+\` (a change HEAD does not already hold). NOT \`git rev-list HEAD..<branch>\`: a cherry-pick ` +
      `makes new commit ids, so an already-integrated branch still lists commits there and would be ` +
      `re-evaluated every wave (#25). A branch whose \`git cherry\` lines are all \`-\` is residue of an ` +
      `earlier wave: do NOT evaluate or touch it — add {branch, worktree, reason:"already integrated ` +
      `(residue)"} to leftover[].\n` +
      `2. MAP each candidate to a taskId — MECHANICAL, never a judgement call about commit ` +
      `messages: run \`git log --format=%s HEAD..<branch>\` and look for the stamp ` +
      `\`(phase ${phaseNum} t<id>)\` among the commit subjects — the closing paren is required ` +
      `(it is what stops \`t1\` matching \`t14\`). Equivalently, mirroring the Discover prompt's ` +
      `idiom, you may grep per wave task id: \`git log --oneline --fixed-strings --grep ` +
      `"(phase ${phaseNum} <taskId>)" HEAD..<branch>\`. Exactly ONE distinct stamp matching a ` +
      `wave task id → that taskId. Zero, or more than one distinct stamp → taskId:null (never ` +
      `guess — resolveHealList already falls back safely). FALLBACK, only for a branch with no ` +
      `stamped commit at all: infer taskId from the commit message and changed files against the ` +
      `wave task list above, AND add \`{branch,taskId}\` to unstamped[] — a fallback mapping is ` +
      `an anomaly the caller must see, never a silent success.\n` +
      `3. For each candidate — checks IN ORDER (staleness first, then overflow, then cherry-pick):\n` +
      `  3a. STALENESS (ADR-015 cause #1): FORK = \`git merge-base BASE <branch>\`. FORK == BASE → ` +
      `level, go to 3b. FORK != BASE → the working branch moved while this branch was being built ` +
      `(#22: often an unrelated commit, e.g. a pipelined plan). Compare what moved with what the ` +
      `branch changed: MOVED = \`git diff --name-only FORK BASE\`, MINE = \`git diff --name-only ` +
      `FORK <branch>\`.\n` +
      `    - They share NO file → MOVED BASE, DISJOINT: go on to 3b/3c as normal, and add ` +
      `\`{branch,taskId,movedFiles}\` (movedFiles = MOVED) to movedBase[] — the script runs the ` +
      `test gate on this wave, so the pick is proven against the moved base rather than assumed.\n` +
      `    - They share ANY file → STALE — do NOT cherry-pick (a clean pick proves nothing when ` +
      `both sides touched the same file; phase-04 stacked duplicate helpers with zero conflict ` +
      `markers). PRESERVE branch/worktree — do NOT tear it down. Add \`{branch,taskId}\` (the ` +
      `taskId from step 2) to staleBranches[]. CONTINUE to the next candidate.\n` +
      `  3b. OVERFLOW (ADR-016 cause #2): \`git diff --name-only <merge-base>..<branch>\` vs ` +
      `declared file(s) from the wave task list. Extra files (changed but not declared):\n` +
      `    - Any extra file claimed by ANOTHER wave task → COLLISION: do NOT cherry-pick, ` +
      `PRESERVE branch — do NOT tear it down. Add \`{branch,taskId}\` to conflicts[], return ` +
      `integrated=false, CONTINUE to the next candidate.\n` +
      `    - All extra files unclaimed by any wave peer → cherry-pick AND add ` +
      `\`{branch,taskId,extraFiles}\` to advisories[] (⚠ advisory; do NOT reject — the phase-04 ` +
      `t14 hooksPath fix was legitimate out-of-file work).\n` +
      `    - No extra files → proceed to cherry-pick.\n` +
      `  3c. CHERRY-PICK: \`git cherry-pick <range>\`. On ANY conflict: run ` +
      `\`git cherry-pick --abort\`, verify \`git status\` shows a clean working tree ` +
      `(nothing to commit) before continuing. PRESERVE that branch and its worktree — ` +
      `do NOT run \`git worktree remove\` or \`git branch -D\` on a conflicting branch. ` +
      `Add it to conflicts[] with the taskId from step 2 (or null if step 2 could not map it). ` +
      `Return integrated=false, CONTINUE to the next candidate.\n` +
      `4. TEARDOWN — BOUNDED: ONLY on a branch YOU cherry-picked cleanly in THIS run (non-stale, ` +
      `non-collision, conflict-free): ${CLEANUP_STEPS('<branch>')} NEVER on a preserved/stale/` +
      `conflicted branch and NEVER on a pre-existing branch you did not pick this run. Add a branch ` +
      `to tornDown[] only when its branch ref was actually deleted — and tornDown[] must contain ` +
      `NOTHING else. A refused cleanup does NOT make the wave fail. The script cross-checks tornDown[] ` +
      `against the branches you report cleanly integrated as pure data and fails the wave loudly ` +
      `on any mismatch (ADR-008: it still runs no git).\n` +
      `5. Confirm: \`git log --oneline -n 20\`.\n\n` +
      `NEVER run a bare \`git stash\`, \`git stash -u\`, \`git clean\`, \`git reset --hard\` or ` +
      `\`git checkout .\` here (ADR-035). You are in the SHARED main working tree, and the ` +
      `untracked files in it include OTHER phases' completed PLAN.md / CRITERIA.md / ` +
      `ACCEPTANCE.md. An unscoped \`git stash -u\` has already destroyed a finished plan in this ` +
      `framework, and every downstream step still reported success. If you must set something ` +
      `aside, scope it AND restore it in the same step: \`git stash push -- <explicit path>\` … ` +
      `\`git stash pop\`. If the tree is too dirty to proceed without a broad stash, STOP and ` +
      `return integrated=false with a note — aborting is always cheaper than destroying work ` +
      `you cannot see.\n\n` +
      `\`branches[]\` means the SOURCE \`worktree-*\` branches you cherry-picked cleanly in THIS ` +
      `run. It is NOT the branch you picked ONTO — never put \`main\`/the working branch in it. ` +
      `The script cross-checks tornDown[] against it, so naming the target here reads as "you ` +
      `deleted branches you never confirmed picking" and fails the wave.\n` +
      `Return integrated=true with branches[] merged, tornDown[] listing exactly what you ` +
      `deleted (empty/omitted if nothing was cleanly picked this run), and advisories[] for any ` +
      `⚠ overflow; or integrated=false with conflicts[]/staleBranches[] (each: {branch,taskId}) ` +
      `and a note.` +
      OBEY,
    // Phase-14 t2 (ADR-027 decision 7): a FLOOR, not the usual "unset = inherit the
    // session model" every other role gets — inheriting here would run the integrator
    // at the session tier (opus) for every project predating this key, the exact
    // opposite of the goal.  The floor stays sonnet: a project that never set the key
    // is not moved to haiku behind its back.  An explicit `models.integrator` (haiku
    // from the balanced/fast profiles, #125; or `ac config set
    // models.integrator sonnet` to opt out) always wins; it is the only role the
    // profiles put on haiku.
    { label: `integrate:w${w + 1}`, phase: 'Execute', agentType: 'astro-executor', model: models.integrator || (onSessionModel ? undefined : 'sonnet'), effort: reasoning.integrator, schema: INTEGRATE_SCHEMA, ...(labelOverride ? { label: labelOverride } : {}) },
  )

// ── Phase-13 (ADR-026): warm batched sequential executor primitives ────────────
//
// BATCH_SCHEMA pins the batch call's return to the ONE field the recovery path is
// load-bearing on: `committed` (the ids the batch executor actually landed a
// stamped commit for). additionalProperties:false at every level is the canon
// invariant (CONVENTIONS.md). `summary` is narration-only and left OPTIONAL —
// mirrors TEARDOWN_SCHEMA/TESTGATE_SCHEMA, which likewise avoid a hollow required
// field with no enforceable content; forcing `summary` would only make the agent
// invent prose on an all-landed batch. `committed` IS required (even though it
// may legitimately be `[]`) so a batch that returns nothing still yields a valid,
// parseable array the caller can Set-diff — never an omitted field the caller
// would have to null-guard twice.
const BATCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    committed: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
  },
  required: ['committed'],
}

/**
 * Compute the subset of an ordered batch task list that a batch executor call
 * did NOT report as committed — the set-diff recovery input for the per-task
 * fallback (ADR-026 partial-failure = per-task fallback).
 *
 * WHY SET-BASED, NOT POSITIONAL (unlike missingFromWave's index-aligned
 * `results[i]` above): missingFromWave's `results` is the POSITIONAL parallel()
 * return — one slot per wave task in dispatch order, so index alignment is exact
 * and cheap. A batch call instead returns ONE object for N tasks; the agent may
 * report `committed` in any order, with the mechanically-derived stamp-grep ids
 * in whatever sequence it ran the greps. Treating `committed` as position-aligned
 * here would silently misattribute or drop correctly-landed tasks — the wrong
 * data structure carried over from the wrong code path. Set membership is
 * order-independent and dedup-safe by construction, so it is the only correct
 * comparison for this shape.
 *
 * NULL-SAFETY (caller contract): the caller wraps the batch's `committed` as
 * `(out && out.committed) || []` before calling this, so a failed/null batch
 * return (schema validation failure, isolation hole) yields an EMPTY committed
 * set here — every task in `orderedTasks` then counts as missing and the
 * per-task fallback re-runs the whole batch rather than silently losing work
 * (mirrors missingFromWave's HOLE-not-exception contract above).
 *
 * @param {Array<{id:string}>} orderedTasks  the tasks handed to the batch call, in order
 * @param {Array<string>} committed          the ids the batch executor reported landed
 * @returns {Array<object>} the subset of orderedTasks whose id is absent from committed
 */
function missingFromBatch(orderedTasks, committed) {
  const c = new Set(committed)
  // a declared commit-free task (#10) has no commit to report — never "missing"
  return orderedTasks.filter((t) => !c.has(t.id) && !t.no_commit)
}

// batchPrompt is the FOURTH executor prompt (sibling to execPrompt/healPrompt/
// remediatePrompt) — and the only one that drives ONE astro-executor call over
// MULTIPLE tasks instead of one call per task. It differs from execPrompt in
// exactly three ways: (1) it opens with an emphatic MULTI-TASK-BATCH override of
// the astro-executor persona's "exactly ONE task" framing (agents/astro-executor.md)
// — without this override a warm executor would stop after task 1, believing it
// had fulfilled its mandate; (2) it inlines the FULL ordered task list as a
// trimmed JSON scalar (mirroring integrateWave's wave.map(...) inlining above) so
// the executor sees every task and its dependency order in ONE prompt; (3) it
// tells the executor to derive `committed` MECHANICALLY — the same stamp-grep
// idiom the Discover prompt uses (line ~111) — rather than trusting its own
// belief about what landed, so a batch that silently died mid-run (e.g. on task 3
// of 4) still reports an honest partial `committed` the recovery path
// (missingFromBatch) can act on. Everything else — test-first, the ADR-018
// dynamic-import guidance, touch-only-declared-files, the per-task
// `(phase <NN> <taskId>)` stamp, DO NOT squash — is execPrompt's per-task contract
// reused VERBATIM, because the ADR-017 resumability guarantee must hold
// identically whether a task ran solo or inside a batch.
const batchPrompt = (orderedTasks) =>
  `MULTI-TASK BATCH — implement ALL tasks below in dependency order, ONE commit per task; ` +
  `do not stop after the first. Your default persona says you implement "exactly ONE task" — ` +
  `that does NOT apply to this run: you must work through the ENTIRE ordered list below.\n\n` +
  `Phase ${phaseSlug} in project ${root}. Ordered task list (dependency order — implement in ` +
  `THIS order):\n` +
  `${JSON.stringify(orderedTasks.map((t) => ({ id: t.id, title: t.title, file: declaredFiles(t), depends_on: t.depends_on })))}\n\n` +
  `For EACH task above, in the order listed:\n` +
  `- Plan: ${root}/.astrocode/phases/${phaseSlug}/PLAN.md; the task's \`file\` above lists the files it declares.\n` +
  `- Make the change test-first where it adds behavior, run the tests, and make ONE atomic ` +
  `commit with a clear message scoped to ONLY that task. Match the project canon exactly ` +
  `(stack, naming, patterns). touch ONLY that task's declared file(s); if other changes are ` +
  `genuinely required, say so in your summary.\n` +
  `- If a task is a RED-test task whose import would crash at module load because the export ` +
  `does not exist yet, use the dynamic-import pattern (\`await import(...)\` inside async test ` +
  `bodies) — do NOT implement the missing export; that is a later task's job (ADR-018).\n` +
  `- End that task's commit subject with the stamp \`(phase ${phaseNum} <taskId>)\` (replace ` +
  `<taskId> with the task's own id) — this enables idempotent re-execution (ADR-017).\n` +
  `- DO NOT squash tasks into one commit — each task gets its OWN atomic commit, in order, so ` +
  `a re-run can detect exactly which tasks landed.\n` +
  `- The stamp is NOT optional and NOT cosmetic (ADR-035). The wave integrator maps a branch ` +
  `back to its task by grepping for it, so an unstamped commit is an unmappable branch — in ` +
  `benchmark #2 four of five commits in one wave shipped unstamped and two were not even ` +
  `conventional-commit shaped. Before you report a task as committed, re-read its subject and ` +
  `confirm the stamp is literally present.\n` +
  `- A task that ends BLOCKED or uncommitted: skip every task whose depends_on reaches it (#100).\n\n` +
  `After implementing every task, derive \`committed\` MECHANICALLY — do NOT rely on your own ` +
  `belief about what landed. For EACH task id, run:\n` +
  `  git log --oneline --fixed-strings --grep "(phase ${phaseNum} <taskId>)"\n` +
  `If it returns at least one line, that task id belongs in committed[]; otherwise omit it. ` +
  `This grep IS the stamp check (ADR-038): a task whose stamp you cannot find is NOT committed, ` +
  `however sure you are that you wrote the code — benchmark #3 saw a batched run produce 25 ` +
  `commits with ZERO stamps while reporting every task as committed. If the grep comes back ` +
  `empty for a task you believe you finished, AMEND that commit to add the stamp ` +
  `(\`git commit --amend\`) and re-run the grep, rather than reporting it committed unstamped. ${NO_AMEND_PUSHED}` +
  `An unstamped commit is invisible to the integrator's branch→task mapping and to re-run ` +
  `resumability, so it is worse than a missing commit: it silently costs the whole phase its ` +
  `ability to resume. ` +
  `Return committed=[the task ids whose stamp you found] and a short summary.` + NOT_CHECKED +
  OBEY +
  BAR +
  principlesFor('execute', 'executor', "each task's own `file`") +
  CITE +
  NO_BROAD_STASH

// runBatchOnBranch — a single agent() call carrying the WHOLE ordered task list
// (matching the shape of every other run* wrapper above). Deliberately NO
// isolation:'worktree' — the batch is a single serial writer directly on the
// current branch (ADR-005/008), the same on-branch contract as
// runOnBranch/runHealOnBranch; batching only ever fires in the sequential
// strategy, where isolation buys nothing and only adds a worktree-creation
// failure mode for no benefit.
const runBatchOnBranch = (orderedTasks) =>
  viaNotChecked('batch', agent(batchPrompt(orderedTasks), {
    label: 'exec:batch',
    phase: 'Execute',
    agentType: 'astro-executor',
    model: models.executor, effort: reasoning.executor,
    schema: BATCH_SCHEMA,
  }))

phase('Execute')
const results = []
// healedTaskIds accumulates the ids of every task that was successfully healed
// by the self-healing ladder in any wave.  Exposed in the return value so the
// outer command (/astro-execute) can report how many tasks were auto-healed
// and which ones — this is the observability surface for the phase-04 wave-2
// class of incident (ADR-014 § "healed waves are test-gated before the next
// wave proceeds").
const healedTaskIds = []
let integrationFailed = null
const unstampedBranches = [] // #24 — fallback-mapped branches, surfaced in the result
// #25 — worktrees/branches cleanup could not remove, by branch (latest report wins), so a
// guarded project's residue is visible in the result instead of only in agent prose.
const leftovers = new Map()
const noteLeftovers = (wave, items) => {
  for (const l of items || []) {
    if (!l || !l.branch) continue
    leftovers.set(l.branch, { wave, branch: l.branch, worktree: l.worktree ?? null, reason: l.reason || 'not removed' })
    log(`⚠ wave ${wave}: left \`${l.branch}\`${l.worktree ? ` (worktree ${l.worktree})` : ''} — ${l.reason || 'not removed'} — clean up manually`)
  }
}
// Adaptive worktree downgrade: once a parallel wave shows the MAJORITY of its
// executors failing to get a worktree (the lock-race signature — partial success,
// not a hard error), the environment is worktree-hostile.  This latch flips the
// wave-loop guard so every REMAINING wave runs on-branch sequentially — the user
// eats the failure noise ONCE, not on every wave.  Correctness is preserved either
// way (on-branch is always valid); only intra-wave parallelism is given up.
let worktreesUnavailable = false
// #100 — dispatch-time dependency gate for every on-branch run. buildWaves orders by
// depends_on, but it is a scheduling-time view: it cannot know that a predecessor came
// back without a commit (an executor stopped at a BLOCKED point). A task whose dependency
// did not land THIS run is not dispatched; it is recorded with the id that stopped it, and
// being unlanded itself, it stops its own dependents in turn (transitive). Only a landed
// task enters `results`, so `executed` counts commits, not attempts. A declared commit-free
// task (no_commit) lands by returning at all — it has no commit to report.
const notLanded = new Map() // task id -> reason
const runGated = async (t) => {
  const dep = t.depends_on.find((d) => notLanded.has(d))
  if (dep) {
    notLanded.set(t.id, `dependency ${dep} did not commit`)
    log(`⊘ ${t.id} not dispatched — dependency ${dep} did not commit`)
    return
  }
  const out = await runOnBranch(t)
  if (out && (out.commit || t.no_commit)) results.push(out)
  else {
    notLanded.set(t.id, out ? 'executor reported no commit' : 'executor returned nothing')
    log(`⚠ ${t.id} landed no commit — its dependents will not be dispatched`)
  }
}
// Phase-07 / ADR-017: all-done short-circuit — when every task is already stamped
// on the branch, executableTasks is empty and waves is empty; the loop below is a
// no-op.  The Verify phase still runs (CONTEXT.md: "a phase may have executed fully
// but failed verification — verify must still run").  We log a narration so the user
// sees why no execution happened rather than an unexplained gap in the log.
// We do NOT early-return here — Verify must execute regardless (never early-return
// before the Verify phase per the phase-07 spec).
if (executableTasks.length === 0 && tasks.length) {
  log(`⊡ all ${tasks.length} task(s) already stamped on branch — skipping Execute, going straight to Verify`)
}

// Phase-13 (ADR-026): the lean/batched opt-out, read straight off `input` (no destructure,
// mirroring `useWorktrees` above) — `execMode:'per-task'` is the explicit-override-wins idiom
// (like `input.strategy`); the `!== false` default keeps callers that never pass `leanExecution`
// (older commands, or a project predating the config key) on the fast batched path.
const leanExecution = input.execMode === 'per-task' ? false : input.leanExecution !== false
// Batching only pays off when there is no worktree isolation to lose (sequential strategy)
// AND at least 2 executable tasks (a lone task gets zero benefit — runOnBranch is already
// one call) AND the opt-out did not fire.  waves.flat() is already a valid, dependency-
// respecting order (buildWaves' Kahn layering already produced it) — no new ordering logic
// is needed, just flatten the waves the existing builder already built.
const leanBatch = strategy === 'sequential' && executableTasks.length >= 2 && leanExecution
if (leanBatch) {
  log(`• lean batch: ONE warm executor over ${executableTasks.length} task(s) in dependency order (ADR-026)`)
  const ordered = waves.flat()
  const out = await runBatchOnBranch(ordered)
  const committed = (out && out.committed) || []
  // One results entry PER COMMITTED TASK — not one entry for the whole batch call — so
  // `results.length` (the "tasks executed" count in the return literal below) stays
  // consistent with every other path, where each entry already corresponds to one task.
  for (const id of committed) results.push({ id, batch: true })
  // Partial-failure = per-task fallback (ADR-026 decision 2): re-run EXACTLY the ids the
  // batch did not report as committed via the existing runOnBranch(t) — conceptually
  // mirrors missingFromWave's recovery above, but is NOT literal reuse: a batch call
  // returns one object for N tasks, not a positional per-task result.
  const missing = missingFromBatch(ordered, committed)
  if (missing.length) {
    log(
      `⚠ batch executor committed ${committed.length}/${ordered.length} task(s) — ` +
        `re-running the missing ${missing.length} on-branch: ${missing.map((t) => t.id).join(', ')}`,
    )
    for (const t of missing) await runGated(t)
  }
}
// leanBatch already handled every executable task above via ONE warm call (+ per-task
// recovery for anything it missed) — skip the wave loop entirely rather than re-running
// runOnBranch(t) a second time for tasks the batch already stamped.  The loop body itself
// stays byte-for-byte untouched (surgical): the worktree-hostile downgrade path and the
// parallel+integrator path are unaffected, they simply never run when leanBatch is true.
for (let w = 0; w < waves.length && !integrationFailed && !leanBatch; w++) {
  const wave = waves[w]
  log(`wave ${w + 1}/${waves.length}: ${wave.map((t) => t.id).join(', ')}`)
  // A, or a single-task wave (nothing to parallelize), or worktrees proven
  // unavailable this run: commit straight on the branch.
  if (strategy === 'sequential' || wave.length === 1 || worktreesUnavailable) {
    for (const t of wave) await runGated(t)
    continue
  }
  // B: isolated parallel executors, then fold the wave onto the working branch.
  const out = await parallel(
    wave.map((t) => () =>
      viaNotChecked(t.id, agent(execPrompt(t) + EXEC_IDENTITY, {
        label: taskLabel('exec', t),
        phase: 'Execute',
        isolation: 'worktree',
        schema: EXEC_SCHEMA,
        agentType: 'astro-executor',
        model: models.executor, effort: reasoning.executor,
      })),
    ),
  )
  results.push(...out.filter(Boolean))
  // Graceful degradation (the worktree-isolation gap): a parallel executor that
  // can't create its worktree — e.g. "Cannot create agent worktree: not in a git
  // repository" in a harness that doesn't expose git to that layer — resolves to
  // `null`, NOT an exception. Don't let `.filter(Boolean)` swallow those tasks:
  // re-run exactly the missing ones on-branch (sequential), which needs no
  // worktree and matches the README's "degrades gracefully" promise. If EVERY
  // executor failed, this re-runs the whole wave on-branch; the integrator then
  // finds no `worktree-*` branches and is a clean no-op.
  const missing = missingFromWave(wave, out)
  if (missing.length) {
    log(
      `⚠ ${missing.length}/${wave.length} parallel executor(s) returned nothing ` +
        `(worktree isolation likely unavailable here) — re-running on-branch sequentially: ` +
        missing.map((t) => t.id).join(', '),
    )
    for (const t of missing) await runGated(t)
    // Adaptive downgrade: a MAJORITY worktree-failure means the harness can't
    // reliably create worktrees here (lock-race under width) — not a one-off
    // flake.  Latch on so the rest of the run goes straight on-branch and the
    // user stops seeing the failure noise wave after wave.  A lone transient
    // failure (minority) does NOT trip this — that task just re-ran above.
    if (!worktreesUnavailable && missing.length * 2 >= wave.length) {
      worktreesUnavailable = true
      log(
        `⚠ worktree isolation unreliable here (${missing.length}/${wave.length} failed) — ` +
          `running all remaining waves sequentially on-branch`,
      )
    }
  }
  // #21 — what the executors say they produced, by task. Only a commit counts: an executor
  // that made none has nothing for the integrator to find.
  const reported = wave
    .map((t, i) => {
      const o = out[i]
      return o && typeof o === 'object' && o.branch && o.commit ? { taskId: t.id, branch: o.branch, commit: o.commit } : null
    })
    .filter(Boolean)
  const integ = await integrateWave(w, wave, reported)
  noteLeftovers(w + 1, integ && integ.leftover)

  // #21 — the integrator must have stood in the main tree. Excluding t3's branch "as the
  // target" is what an integrator placed inside a worktree does; it then folds onto that
  // worktree and every downstream task builds on nothing.
  const pos = integ && integ.position
  if (pos && (pos.toplevel !== root || /^worktree-/.test(pos.branch || ''))) {
    log(`✖ wave ${w + 1}: the integrator ran in ${pos.toplevel} on \`${pos.branch}\`, not the main tree of ${root} — stopping before anything builds on it`)
    integrationFailed = {
      wave: w + 1,
      taskId: null,
      branch: pos.branch || null,
      note:
        `the integrator was not in the main working tree (toplevel ${pos.toplevel}, branch ` +
        `${pos.branch}); it would fold onto the wrong branch and could exclude a real candidate as ` +
        `"the target". Nothing was healed or rebuilt — re-run once the harness places it in ${root}.`,
    }
    continue
  }

  // #21 — every branch an executor reported must be accounted for by the integrator. One
  // it did not list is NOT a task that never ran: the work is on that branch. Stop the
  // wave naming it, instead of letting the heal ladder rebuild the task differently.
  const accounted = new Set([
    ...((integ && integ.branches) || []),
    ...(((integ && integ.staleBranches) || []).map((s) => s.branch)),
    ...(((integ && integ.conflicts) || []).map((c) => c.branch)),
    ...(((integ && integ.leftover) || []).map((l) => l && l.branch)),
  ])
  const unaccounted = reported.filter((r) => !accounted.has(r.branch))
  if (unaccounted.length) {
    for (const u of unaccounted) {
      log(`✖ wave ${w + 1}: task ${u.taskId}'s executor reported \`${u.branch}\` @ ${u.commit}, and the integrator did not account for it`)
    }
    const u0 = unaccounted[0]
    integrationFailed = {
      wave: w + 1,
      taskId: u0.taskId,
      branch: u0.branch,
      note:
        `${unaccounted.length} executor-reported branch(es) the integrator did not account for: ` +
        unaccounted.map((u) => `${u.taskId} → ${u.branch} @ ${u.commit}`).join(', ') +
        `. The work exists on those branches — it was NOT rebuilt. Recover it with ` +
        `\`git cherry-pick <commit>\` onto the working branch, then start a FRESH run (not a resume, ` +
        `which replays the cached integrator verdict); Discover skips the stamped tasks.`,
    }
    continue
  }

  // ── Phase-14 t2 (ADR-027 decision 2): tornDown bound — pure data, no git ──
  //
  // The integrator may destructively remove ONLY a branch it cherry-picked cleanly
  // in THIS run. The script cannot see git (ADR-008) — its only enforcement is
  // comparing the agent's own claims: tornDown[] must be a subset of the CLEANLY-
  // integrated set, i.e. branches[] minus anything ALSO reported as a conflict or
  // stale. Checked against that derived set (not raw branches[]) so a self-
  // contradictory return — a branch listed in both branches[] and conflicts[] and
  // then torn down — is still caught, the same defensiveness as the existing
  // "keyed on the LISTS, not the flag" comment below. Run BEFORE the advisory/heal
  // handling so an out-of-bounds claim never reaches heal or the test gate.
  const conflictSet = new Set([
    ...(((integ && integ.conflicts) || []).map((c) => c.branch)),
    ...(((integ && integ.staleBranches) || []).map((s) => s.branch)),
  ])
  const cleanBranches = ((integ && integ.branches) || []).filter((b) => !conflictSet.has(b))
  const badTeardown = ((integ && integ.tornDown) || []).filter((b) => !cleanBranches.includes(b))
  if (badTeardown.length) {
    log(
      `✖ wave ${w + 1} teardown out of bounds: \`${badTeardown.join('`, `')}\`` +
        ` reported torn down but not confirmed cleanly integrated this run`,
    )
    // Same shape as the two existing integrationFailed assignments below (taskId
    // is unknown here — this is a script-level contract violation, not a specific
    // task's heal failure) so the FAIL formatter further down keeps working.
    integrationFailed = {
      wave: w + 1,
      taskId: null,
      branch: badTeardown[0],
      note:
        `integrator reported tornDown=[${badTeardown.join(', ')}] without confirming a clean ` +
        `pick this run — the delete already happened agent-side (the script runs no git, ` +
        `ADR-008); the ref may still be recoverable via \`git reflog\` / dangling commits before GC`,
    }
    continue
  }

  // ── Self-healing ladder (ADR-014 + CONTEXT.md phase-05/06) ───────────────
  //
  // The phase-04 wave-2 incident: git auto-merged stacked duplicate helper
  // copies with NO conflict marker — textual success ≠ correct code.  The old
  // `integrated !== true → integrationFailed` branch silently accepted that bad
  // merge.  ADR-014 mandates: on ANY cherry-pick conflict, DROP the offending
  // worktree-* branch (the integrator preserves it, never tears it down) and
  // RE-RUN the task sequentially at the integrated tip.  A fresh re-run at the
  // current HEAD cannot produce stale/duplicated code by construction.
  //
  // Phase-06 extension (ADR-015 cause #1 stale base; ADR-016 cause #2 overflow):
  //   - staleBranches (merge-base ≠ HEAD) are folded into the heal list alongside
  //     conflicts — same ladder, no fork (ADR-014/015).
  //   - advisories (harmless overflow — unclaimed extra files) are integrated but
  //     logged with a ⚠ and set overflowFlagged so the test gate still fires.
  //
  // ADR-008 invariant: re-runs are sequential on-branch (no parallel-without-
  // isolation).  The integrator remains the sole git actor; the script only
  // drives agent calls.

  // Per-wave state — declared here (not at phase scope) so a clean later wave
  // never inherits state from an anomalous earlier one.
  let ladderFired = false
  let overflowFlagged = false
  const healedBranches = [] // preserved branches whose task healed — torn down post-gate

  // ── Phase-06 t5: log ⚠ advisories (harmless overflow, ADR-016 cause #2) ──
  //
  // An advisory means the branch overflowed into files no OTHER wave task claims
  // — it integrated successfully, but the deviation must be surfaced so the user
  // can judge whether it was intentional (the phase-04 t14 hooksPath fix was
  // legitimate; blanket rejection would throw away good work).  Still, ANY wave
  // that deviated from its contract must run the test gate before later waves
  // build on it (CONTEXT.md § "The test gate extends to anomalous waves").
  // #24 — a branch the integrator could only map by content: the work may be fine, but
  // its commit lacks the ADR-017 stamp, so the audit and every re-run will miss it.
  for (const u of (integ && integ.unstamped) || []) {
    log(
      `⚠ wave ${w + 1}: branch \`${u.branch}\`` + (u.taskId ? ` (task ${u.taskId})` : '') +
        ` has NO \`(phase ${phaseNum} tK)\` stamp — mapped by content only. The completeness ` +
        `audit and re-runs cannot see it; stamp the commit rather than re-running the task.`,
    )
    unstampedBranches.push({ wave: w + 1, branch: u.branch, taskId: u.taskId ?? null })
  }

  // #22 — the working branch moved during the wave (a pipelined plan's commit, anything),
  // but not in any file this branch changed. It used to be STALE by identity alone, and the
  // heal ladder re-ran the task — up to every task of the wave, at executor tier, producing
  // a different implementation. It is picked instead, and the test gate below must pass.
  for (const mb of (integ && integ.movedBase) || []) {
    log(
      `⚠ wave ${w + 1}: \`${mb.branch}\`` + (mb.taskId ? ` (task ${mb.taskId})` : '') +
        ` forked before ${(mb.movedFiles || []).length} file(s) changed on the working branch, none of ` +
        `its own — integrated on a moved base, test gate required (#22)`,
    )
    overflowFlagged = true
  }

  for (const advisory of (integ && integ.advisories) || []) {
    log(
      `⚠ wave ${w + 1} overflow advisory: branch \`${advisory.branch}\`` +
        (advisory.taskId ? ` (task ${advisory.taskId})` : '') +
        ` touched extra file(s): ${(advisory.extraFiles || []).join(', ')}` +
        ` — integrated with ⚠ (unclaimed overflow, ADR-016)`,
    )
    overflowFlagged = true
  }

  // Keyed on the LISTS, deliberately NOT on the integrated flag: a misbehaving
  // integrator could return integrated=true while still reporting stale/conflicted
  // branches (contradicting its prompt contract) — and silently ignoring those
  // lists would strand preserved branches until the end verifier flags them
  // (the phase-06 UAT finding). Lists present ⇒ heal, whatever the flag says.
  const needsHeal =
    integ &&
    (
      (integ.conflicts && integ.conflicts.length) ||
      (integ.staleBranches && integ.staleBranches.length)
    )

  if (needsHeal) {
    // Log every preserved/stale branch immediately so no work is silently lost.
    for (const conflict of integ.conflicts || []) {
      log(
        `• wave ${w + 1} conflict: preserved branch \`${conflict.branch}\`` +
          (conflict.taskId ? ` (task ${conflict.taskId})` : ' (branch→task mapping unknown)'),
      )
    }

    // Phase-06 t5 (ADR-015 cause #1 stale base): log stale branches routed to heal.
    // A stale branch forked from an old tip; even a textually clean cherry-pick can
    // stack duplicate helpers with no conflict marker (the phase-04 lesson).  The
    // integrator NEVER cherry-picks stale branches — they always route to heal.
    for (const stale of integ.staleBranches || []) {
      log(
        `• wave ${w + 1} stale fork-base: routing \`${stale.branch}\` to heal ladder` +
          (stale.taskId ? ` (task ${stale.taskId})` : ' (branch→task mapping unknown)') +
          ` — merge-base ≠ HEAD, a clean cherry-pick proves nothing (ADR-015)`,
      )
    }

    // Fold staleBranches into the same conflict-shaped list so resolveHealList
    // can treat them identically — same {branch, taskId} shape, same ladder,
    // no fork (ADR-014/015).  Both conflicts and staleBranches are always
    // routed to a fresh re-run at the integrated tip.
    const allHealItems = [
      ...(integ.conflicts || []),
      ...(integ.staleBranches || []),
    ]

    // Compute the precise set of tasks that need healing.  resolveHealList
    // (mirrored from lib/waves.mjs) maps each conflict object to the right task
    // (or falls back to every un-confirmed task when taskId is null) and returns
    // them in plan order.  We build integratedTaskIds from the branches the
    // integrator confirmed before the conflict stopped it.
    const integratedTaskIds = new Set(
      (integ.branches || [])
        .map((b) => {
          const hit = allHealItems.find((c) => c.branch === b)
          // If the integrator confirmed this branch without listing it as a
          // conflict/stale it's integrated — reverse-map via the wave task list.
          return hit ? null : wave.find((t) => t.id === b || b.includes(t.id))?.id
        })
        .filter(Boolean),
    )
    const healList = resolveHealList(wave, allHealItems, integratedTaskIds)
    // allHealItems = [...integ.conflicts, ...integ.staleBranches] — same shape.
    for (const t of healList) {
      // Find preserved branch — check conflicts then staleBranches ({branch,taskId}).
      const conflict =
        allHealItems.find((c) => c.taskId === t.id) ||
        allHealItems.find((c) => !c.taskId) // null-mapped fallback
      const preservedBranch = conflict?.branch || 'unknown'

      const healResult = await runHealOnBranch(t, preservedBranch)
      if (healResult) {
        // Heal succeeded: record the result and the healed task id.  The
        // preserved branch is NOT torn down here — only after the wave's test
        // gate passes (runTeardown below); the script never runs git (ADR-005).
        results.push(healResult)
        healedTaskIds.push(t.id)
        if (preservedBranch !== 'unknown') healedBranches.push(preservedBranch)
        ladderFired = true
      } else {
        // Heal failed: fail the phase immediately with a richer note naming
        // the exact task id and branch.  No retry (ADR-014).  The preserved
        // branch is still untouched so the user can inspect it.
        integrationFailed = {
          wave: w + 1,
          taskId: t.id,
          branch: preservedBranch,
          note:
            `heal re-run failed for task ${t.id} ("${t.title}") on preserved branch \`${preservedBranch}\`` +
            ` — re-run returned nothing; inspect the preserved branch and re-run manually`,
        }
        log(
          `✖ wave ${w + 1} heal re-run failed for task ${t.id} on \`${preservedBranch}\`` +
            ` — stopping before verify`,
        )
        break
      }
    }

  } else if (!integ || integ.integrated !== true) {
    // The integrator returned integrated=false but with no conflicts array (or
    // an empty one) — the ladder cannot map any task, so we fail immediately.
    // This path covers integrator errors and unexpected response shapes.
    integrationFailed = {
      wave: w + 1,
      taskId: null,
      branch: null,
      note: integ?.note || 'integrator did not confirm success',
    }
    log(`✖ wave ${w + 1} integration failed — stopping before verify`)
  }

  // ── Extended test gate (phase-06 t5 / CONTEXT.md § "extended gate") ─────
  //
  // Phase-05 shipped: gate fires only when ladderFired (heal ladder ran).
  // Phase-06 extension: gate also fires when overflowFlagged — any wave that
  // deviated from its contract (healed OR integrated-with-overflow-⚠) must
  // prove itself green before later waves build on it (CONTEXT.md § "The test
  // gate extends to anomalous waves").  Clean, contract-conforming waves
  // still skip the gate and stay fast.
  //
  // A failing suite is treated as an integration failure and stops the phase
  // loudly — this is the guard that would have caught the phase-04 wave-2 bad
  // merge before it poisoned later waves.  A project with NO suite is a third
  // outcome the gate reports separately (ADR-028) — see below.
  if ((ladderFired || overflowFlagged) && !integrationFailed) {
    const gatePlan = await planTestGate()
    const gate = await runTestSuite(gatePlan)
    // ADR-028 — three outcomes, not two. `ranSuite:false` means the project has no
    // suite to run: the gate can prove nothing, but it also has nothing to report,
    // so the wave proceeds UNPROVEN behind a loud advisory rather than aborting a
    // phase over tests that never existed. A suite that EXISTS and fails — including
    // a load/collect/compile error — still stops the phase exactly as before.
    //
    // The no-suite path deliberately joins the SAME branch as a green gate, because
    // that branch owns healed-branch teardown. Short-circuiting before it would
    // strand `worktree-*` branches and then false-FAIL the verifier's
    // `git rev-list HEAD..worktree-*` check — re-opening the phase-05 UAT gap.
    // A targeted plan exists only when ac found the phase's test files and built their command, so
    // "no runnable suite" cannot be true for it: that answer is a gate that ran nothing, and it fails
    // closed like any other zero-test gate (phase 59 C17). The unproven path stays for the full-suite plan.
    const targetedGate = !!gatePlan
    const noSuite = !!gate && gate.ranSuite === false && !targetedGate
    // #79 — fail closed: only a positive integer count of executed tests proves anything.
    const testsRun = gate && Number.isInteger(gate.testsRun) && gate.testsRun > 0 ? gate.testsRun : 0
    const ranNothing = !noSuite && !!gate && (gate.passed || (targetedGate && gate.ranSuite === false)) && testsRun === 0
    if (!noSuite && (!gate || !gate.passed || ranNothing)) {
      integrationFailed = {
        wave: w + 1,
        taskId: null,
        branch: null,
        note: ranNothing
          ? `test suite ran no tests after healing wave ${w + 1} (0 tests executed) — a suite that ` +
            `collects nothing proves nothing. If this wave deleted or moved the tests, or broke the ` +
            `test glob, restore them; a configured runner must execute at least one test to pass the gate (#79).`
          : `test suite failed after healing wave ${w + 1}` +
            (gate?.output ? `: ${gate.output}` : ' (no output returned)') +
            `. If the suite failed to LOAD/COMPILE (a barrel or importer references a module ` +
            `this wave deleted), that is a non-compiling wave boundary — a destructive edit was ` +
            `split from the consumer fixups it forced (ADR-020). Fix the PLAN (fold the deletion ` +
            `and its barrel/import updates into one task), not the gate.`,
      }
      log(
        `✖ wave ${w + 1} test gate failed after heal — stopping before verify`,
      )
    } else {
      if (noSuite) {
        log(
          `⚠ wave ${w + 1} test gate SKIPPED — this project has no runnable test suite, so the ` +
            `healed wave is UNPROVEN (${healedTaskIds.length} task(s) healed). The end-of-phase ` +
            `verifier is the only remaining backstop for this wave.`,
        )
      } else {
        log(`✓ wave ${w + 1} test gate passed after heal (${testsRun} test(s) run, ${healedTaskIds.length} task(s) healed)`)
      }
      // Only now — re-run commits landed AND the suite is green — is a healed
      // task's preserved branch truly superseded. Tearing down earlier would
      // destroy the only copy of the dropped attempt while its replacement was
      // still unproven; tearing down never would strand stale worktrees and
      // false-FAIL the final verifier's rev-list check (the phase-05 UAT gap).
      if (healedBranches.length) {
        const teardown = await runTeardown(w, healedBranches)
        const removed = teardown && Array.isArray(teardown.removed) ? teardown.removed : []
        if (removed.length) {
          log(`✓ wave ${w + 1} healed branch(es) torn down after re-run commits landed: ${removed.join(', ')}`)
        }
        // Cleanup failure is NOT integration failure — the healed work is on
        // the branch and tested. But silence would read as success, so name
        // every leftover branch for manual cleanup (and so the user knows why
        // the final verifier might flag it).
        const reported = teardown && Array.isArray(teardown.leftover) ? teardown.leftover : []
        noteLeftovers(w + 1, reported)
        // a branch neither removed nor reported still must not vanish from the result
        const unreported = healedBranches.filter((b) => !removed.includes(b) && !reported.some((l) => l && l.branch === b))
        noteLeftovers(w + 1, unreported.map((b) => ({ branch: b, worktree: null, reason: 'teardown did not report removing it' })))
        for (const b of removed) leftovers.delete(b)
      }
    }
  }
}

// ── Phase-10 (ADR-022): structured verify verdict + verify→remediate loop ──────
//
// VERIFY_SCHEMA pins the verifier's return to the shape the remediate loop needs:
// a per-criterion result keyed to the EXACT C<n> id from CRITERIA.md, plus — for each
// unmet criterion — the failing command and its output as evidence.  This is what lets
// the loop (a) SCOPE a remediation pass to ONLY the unmet criteria and carry the
// verifier's evidence (C7), and (b) COMPARE failing-criteria sets across cycles for the
// stop-on-no-progress bail (C6).  `criteriaFound` distinguishes a real CRITERIA.md from
// a self-derived bar: when it is false the loop degrades to single-pass (the shrink
// comparison would be undecidable without a stable id set).  additionalProperties:false
// at every level is a canon invariant (CONVENTIONS.md §State).
const VERIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    passed: { type: 'boolean' },
    criteriaFound: { type: 'boolean' },
    summary: { type: 'string' },
    // ADR-079 — all three optional so a verifier that predates narrowing still validates.
    // `mode` is what this run actually covered; `broad` declares the fix touched what many
    // criteria rest on (the run then covers everything); `status` marks a criterion this run
    // did NOT re-check ('carried') — never a pass.
    // Phase 52 — 'targeted' after a recorded full PASS: the floor is observed, the rest carried.
    mode: { type: 'string', enum: ['full', 'narrowed', 'targeted'] },
    broad: { type: 'boolean' },
    // Phase 54 (D6) — the files that make a fix broad. `ac verdict record` checks them against the
    // criteria file map; a bare `broad: true` with none is refused there and the run stays narrowed.
    broad_files: { type: 'array', items: { type: 'string' } },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          passed: { type: 'boolean' },
          status: { type: 'string', enum: ['passed', 'failed', 'carried'] },
          command: { type: 'string' },
          output: { type: 'string' },
          // Phase 49 (ADR-085) — `true` on a criterion the verifier used `ac mutate` for; the code
          // gate in lib/verdict.mjs applies it, so it must reach `ac verdict record`.
          test_strength: { type: 'boolean' },
          // Phase 52 — `suite` marks a criterion whose evidence is the full suite (sticky in the
          // verdict); `receipt` is the key from `ac suite receipt`, cited by a SUITE criterion
          // reported as 'carried'. The code in lib/verdict.mjs checks both; this only lets them through.
          suite: { type: 'boolean' },
          // Phase 56 (ADR-093) — `held: true` on a SUITE criterion the round did not run because ac
          // measured it slow: held back, never passed, never failed. `ac verdict record` stores it.
          held: { type: 'boolean' },
          receipt: { type: 'string' },
          // Phase 47 (ADR-083) — test-strength evidence from `ac mutate <phase> --json`, copied
          // across by the verifier with `triage` added per survivor. The code gate in
          // lib/verdict.mjs (`validateMutation` / `mutationGate`) is the validator; this schema
          // only lets the evidence through to `ac verdict record`, hence extra properties.
          mutation: {
            type: 'object',
            additionalProperties: true,
            properties: {
              outcome: { type: 'string' },
              tool: { type: 'string' },
              version: { type: ['string', 'null'] },
              command: { type: ['string', 'null'] },
              reproduce: { type: 'string' },
              head: { type: 'string' },
              scope: { type: 'array', items: { type: 'string' } },
              cap_seconds: { type: 'number' },
              capped: { type: 'boolean' },
              complete: { type: 'boolean' },
              counts: { type: 'object', additionalProperties: true },
              survivors: { type: 'array', items: { type: 'object', additionalProperties: true } },
              fallback: { type: ['object', 'null'], additionalProperties: true },
            },
          },
        },
        required: ['id', 'passed'],
      },
    },
    // Non-blocking findings → the technical-debt register (lib/debt.mjs).
    //
    // WHY THIS FIELD IS DANGEROUS, AND HOW IT IS CONTAINED. Until now this schema
    // forced a binary: a thing the verifier noticed either failed a criterion or did
    // not exist. That is load-bearing — the verifier is the highest-context observer in
    // the loop, and "a false PASS is the costliest error this project can make". Adding
    // a non-blocking channel hands it a THIRD option for the first time, and a model
    // unsure whether something breaks C4 now has an exit that avoids the confrontation
    // of failing the phase. Ambiguity drifts toward the low-conflict output, so the
    // two-gate guarantee (REQ-006) would quietly acquire a back door.
    //
    // Containment is three-layered and deliberately redundant, because prompt-only
    // discipline is not a guarantee:
    //   1. `outsideCriteria` is REQUIRED — the verifier must make the claim explicitly,
    //      so a finding can never become non-blocking by omission;
    //   2. the return below drops findings unless the phase actually PASSED, so this
    //      can never be a place to park an unverified criterion;
    //   3. `fileFindings` re-checks the flag before anything reaches the register.
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          why: { type: 'string' },
          file: { type: 'string' },
          cost: { type: 'string', enum: ['small', 'medium', 'large'] },
          outsideCriteria: { type: 'boolean' },
        },
        required: ['title', 'outsideCriteria', 'cost'],
      },
    },
  },
  required: ['passed', 'criteriaFound', 'summary'],
}

// REMEDIATE_SCHEMA forces the executor to report the `git rev-parse HEAD` it read
// BEFORE and AFTER its atomic commit.  The Workflow script cannot run git (ADR-005),
// so HEAD-moved is the only trustworthy no-progress signal it can obtain — an
// unchanged SHA means the pass committed nothing and the loop must bail rather than
// grind the same stuck approach (C6).  additionalProperties:false + required both
// heads means a silent empty return cannot read as "made progress".
const REMEDIATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headBefore: { type: 'string' },
    headAfter: { type: 'string' },
    summary: { type: 'string' },
  },
  required: ['headBefore', 'headAfter'],
}

// Phase 54 (D7): a remediation that overlaps the verify runs on its OWN worktree branch, so it also
// reports where its commit is (the same fields EXEC_SCHEMA carries); the integrator folds it after the
// verdict is recorded.
const REMEDIATE_WT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headBefore: { type: 'string' },
    headAfter: { type: 'string' },
    summary: { type: 'string' },
    branch: { type: ['string', 'null'] },
    commit: { type: ['string', 'null'] },
  },
  required: ['headBefore', 'headAfter'],
}

// ADR-041 — COMPLETENESS GATE: prove every executable task actually landed.
//
// Benchmark #4: in 3 of the 4 phases that had one, the task whose only job was wiring
// everything into the public entry point produced NO commit — and the run reported
// `skipped: []`, `stoppedReason: "passed"`, `verdict.passed: true`. The planner had begun
// defensively coding around it ("phase 3's and phase 4's barrel tasks may or may not have
// run"), which is the clearest possible sign the framework was lying to its own callers.
//
// Mechanism: a pure-integration task depends on work living in other worktrees, so from a
// stale fork base there is nothing legitimate to commit. The executor honestly commits
// nothing — and NOTHING downstream checked. `executed` was returned but never compared
// against `tasks`.
//
// This is the ADR-035 `tasks: 0` move applied per-task instead of per-phase. It cannot run
// in the script (ADR-008: no git here), so one cheap agent greps the ADR-017 stamps — the
// same mechanical check the batch executor already performs on itself.
const STAMP_AUDIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    missing: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  required: ['missing'],
}

const runStampAudit = (ids) =>
  agent(
    `COMPLETENESS AUDIT for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix ` +
      `anything, do not commit, do not judge quality.\n` +
      `For EACH task id below, run exactly:\n` +
      `  git log --oneline --fixed-strings --grep "(phase ${phaseNum} <id>)"\n` +
      `Ids: ${JSON.stringify(ids)}\n` +
      `Return missing=[every id whose grep produced NO output]. An id you cannot prove landed ` +
      `belongs in missing[] — never omit one because you believe the work happened. If every ` +
      `id is found, return missing=[].`,
    { label: 'stamp-audit', phase: 'Execute', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: STAMP_AUDIT_SCHEMA },
  )

// #10 — a task the plan DECLARES commit-free (no_commit) has no stamp to find, so auditing
// it failed every run identically and skipped Verify on a tree that was complete.
const commitFreeTasks = executableTasks.filter((t) => t.no_commit)
const auditedTasks = executableTasks.filter((t) => !t.no_commit)
if (commitFreeTasks.length) {
  log(`• completeness audit skips ${commitFreeTasks.length} declared commit-free task(s): ${commitFreeTasks.map((t) => t.id).join(', ')}`)
}
if (!integrationFailed && auditedTasks.length) {
  const audit = await runStampAudit(auditedTasks.map((t) => t.id))
  const missing = (audit && Array.isArray(audit.missing) ? audit.missing : []).filter((id) =>
    auditedTasks.some((t) => t.id === id),
  )
  if (missing.length) {
    // Two causes, and the message must not pretend to know which: the task produced no
    // commit at all (work silently dropped — the benchmark-#4 defect), or it committed
    // without the ADR-017 stamp (which independently breaks the integrator's branch→task
    // mapping and re-run resumability). Either way the phase cannot be called complete,
    // because there is no evidence the task landed — and ADR-021's whole stance is that
    // absence of evidence is failure, not success.
    integrationFailed = {
      wave: waves.length,
      taskId: missing[0],
      branch: null,
      note:
        `completeness audit: ${missing.length} of ${auditedTasks.length} task(s) have no ` +
        `\`(phase ${phaseNum} tK)\` commit on the branch — ${missing.join(', ')}. Either the task ` +
        `produced no commit (work silently dropped: a pure-integration task whose dependencies ` +
        `lived in other worktrees can find nothing legitimate to commit from a stale fork base), ` +
        `or it committed without the ADR-017 stamp (which also breaks branch→task mapping and ` +
        `re-run resumability). Check \`git log --oneline\` for the work itself before re-running: ` +
        `if the change IS present but unstamped, amend the stamp (${NO_AMEND_PUSHED.trim()}); if it is absent, the task never ` +
        `ran and a re-execute will pick it up. A task that is commit-free BY DESIGN must say ` +
        `\`commits: none\` in the plan to be exempt.`,
    }
    log(`✖ completeness audit FAILED — ${missing.length} task(s) never landed a stamped commit: ${missing.join(', ')}`)
  } else {
    log(`✓ completeness audit: all ${auditedTasks.length} committing task(s) landed a stamped commit`)
  }
}

phase('Verify')
let verdict
let remediationCycles = 0
let stoppedReason = 'passed'
if (integrationFailed) {
  // Don't verify a tree the work never reached (phase-04 wave-2 lesson). The richer
  // integrationFailed shape (taskId + branch) is wrapped into the SAME structured
  // verdict object the goal path yields, so the return stays one shape (Phase-10).
  const failDetail = integrationFailed.taskId
    ? `task ${integrationFailed.taskId} on \`${integrationFailed.branch}\``
    : (integrationFailed.branch ? `branch \`${integrationFailed.branch}\`` : 'no branch preserved')
  const summary =
    `FAIL — wave ${integrationFailed.wave} did not integrate onto the working branch ` +
    `(${failDetail}; ${integrationFailed.note}). ` +
    `Executor commits may remain on \`worktree-*\` branches — resolve the conflict and re-run before verifying.`
  verdict = { passed: false, criteriaFound: false, summary, criteria: [] }
  stoppedReason = 'integration-failed'
  log('skipped goal verification — integration failed')
}

// ── ADR-079: the verdict clerks ─────────────────────────────────────────────────
//
// The script cannot import lib/ or run git/ac (ADR-005, ADR-008), so two mechanical clerk
// agents (the stamp-audit pattern) run exactly one `ac verdict …` command each and hand its
// JSON back. NEITHER decides anything: the thresholds, the fingerprint and the narrow-vs-full
// choice live only in lib/verdict.mjs (`ac verdict plan`), and `passed` is derived by
// `ac verdict record`. They are not verifier spawns, so a re-verify still costs ONE verifier.
// A clerk that returns nothing or garbage degrades to a full verify / an unrecorded verdict
// with one visible line; it never throws.
const VERDICT_PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', enum: ['full', 'narrowed', 'targeted'] },
    reason: { type: 'string' },
    first: { type: 'array', items: { type: 'string' } },
    ids: { type: 'array', items: { type: 'string' } },
    total: { type: 'integer' },
    // Phase 52 — the targeted decision, verbatim from `ac verdict plan`. Never decided here.
    floor: { type: 'array', items: { type: 'string' } },
    carry: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          from: { type: 'object', additionalProperties: false, properties: { run: { type: 'integer' }, commit: { type: 'string' } } },
        },
      },
    },
    why: { type: 'object', additionalProperties: { type: 'string' } },
    base: { type: 'object', additionalProperties: false, properties: { run: { type: 'integer' }, commit: { type: 'string' } } },
    changed: { type: 'array', items: { type: 'string' } },
    unmapped_files: { type: 'array', items: { type: 'string' } },
    saved: {
      type: 'object',
      additionalProperties: false,
      properties: { run: { type: 'integer' }, commit: { type: 'string' }, mode: { type: 'string' } },
    },
    range: { type: 'string' },
  },
  required: ['mode', 'first'],
}

const VERDICT_RECORD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    recorded: { type: 'boolean' },
    run: { type: 'integer' },
    mode: { type: 'string' },
    reason: { type: 'string' },
    passed: { type: 'boolean' },
    failing: { type: 'array', items: { type: 'string' } },
    observed: { type: 'integer' },
    carried: { type: 'integer' },
    carriedFrom: {
      type: 'object',
      additionalProperties: false,
      properties: { run: { type: 'integer' }, commit: { type: 'string' } },
    },
    committed: { type: 'boolean' },
    note: { type: 'string' },
    // Phase 54 — what `ac verdict record` printed beyond the verdict itself, each added to the
    // summary as ONE line: failed [edge] criteria a human may defer, criteria that passed earlier
    // and fail now, and a broad claim the code refused.
    deferrable: { type: 'array', items: { type: 'string' } },
    flapping: {
      type: 'array',
      items: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, passed_run: { type: 'integer' }, files_changed: { type: ['boolean', 'null'] } } },
    },
    broad_refused: { type: 'string' },
  },
  required: ['recorded'],
}

// The cheap first pass (phase 54, D4): `ac verdict cheap` runs the suite (through a receipt) and each
// criterion's declared Cheap command, lists EVERY unmet id, and has already recorded a narrowed cheap
// verdict when any is unmet. The clerk only relays it; the expensive verifier runs only when clean.
const CHEAP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    clean: { type: 'boolean' },
    unmet: { type: 'array', items: { type: 'string' } },
    unchecked: { type: 'array', items: { type: 'string' } },
    // Phase 56 (ADR-093) — a slow suite the cheap pass did not run: never unmet, never remediated.
    held: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, command: { type: 'string' }, seconds: { type: ['number', 'null'] }, threshold_seconds: { type: 'number' }, reason: { type: 'string' } } } },
    ran: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: { id: { type: 'string' }, kind: { type: 'string' }, passed: { type: 'boolean' }, command: { type: 'string' }, output: { type: 'string' } },
      },
    },
    note: { type: 'string' },
    // ADR-094: which mode `ac` says the project is in ('milestone' = fast, 'phase' = full suite per phase).
    mode: { type: 'string' },
    // Phase 57 (ADR-094) — fast mode: the targeted test set `ac` computed and ran, instead of the full suite.
    fast: { type: 'object', additionalProperties: true },
  },
  required: ['clean'],
}

const runVerdictPlan = (full = false) =>
  agent(
    `VERDICT PLAN for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit ` +
      `anything. Run exactly this ONE command in ${root} and return its fields verbatim:\n` +
      `  ac verdict plan ${phaseSlug} --json${fullRun || full ? ' --full' : ''}\n` +
      `Return mode, reason, first, ids, total, saved (omit it when the output has saved: null) and range ` +
      `(omit it when null), plus floor, carry, why, base (omit it when null), changed and unmapped_files. ` +
      `If the command fails or prints no JSON, return mode="full", first=[] and ` +
      `put the first stderr line in reason.`,
    { label: 'verdict:plan', phase: 'Verify', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: VERDICT_PLAN_SCHEMA },
  )

const runVerdictRecord = (resultJson) =>
  agent(
    `VERDICT RECORD for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit ` +
      `anything. Run exactly this ONE command in ${root} and return its fields verbatim:\n` +
      `  ac verdict record ${phaseSlug} --result '${resultJson}'\n` +
      `Return recorded=true plus run, mode, reason, passed, failing, observed, carried, carriedFrom ` +
      `(omit when null), committed, and deferrable, flapping and broad_refused (each omitted when absent) ` +
      `from the JSON it prints. If the command exits non-zero, return recorded=false and put ` +
      `the first stderr line in note.`,
    { label: 'verdict:record', phase: 'Verify', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: VERDICT_RECORD_SCHEMA },
  )

const runCheapStage = () =>
  agent(
    `CHEAP FIRST PASS for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit ` +
      `anything. Run exactly this ONE command in ${root} and return its fields verbatim:\n` +
      `  ac verdict cheap ${phaseSlug} --json\n` +
      `It exits 1 when any check is unmet; that is a result, not an error. Return clean, unmet (every ` +
      `id), unchecked, held (each item's id, command, seconds, threshold_seconds, reason; omit when absent) ` +
      `and ran (each item's id, kind, passed, command, output) from the JSON it prints, plus mode (verbatim) and fast (the whole ` +
      `object, verbatim; omit it when the output has none). ` +
      `If it cannot run (non-zero exit with no JSON), return clean=true and put the first stderr line in note.`,
    { label: 'verify:cheap', phase: 'Verify', agentType: 'astro-executor', model: models.executor, effort: reasoning.executor, schema: CHEAP_SCHEMA },
  )

const clip = (x, n = 1500) => (typeof x === 'string' && x.length > n ? x.slice(0, n) : x)

const FULL_PLAN = (reason) => ({ mode: 'full', reason, first: [], ids: [], saved: null, range: null, floor: [], carry: [], why: {}, base: null })

// Ask the clerk, validate, never throw. A narrowed plan must carry everything the narrowed
// prompt cites (first ids, saved run + commit, range); otherwise it is not trusted.
const getVerdictPlan = async (full = false) => {
  let r = null
  try { r = await runVerdictPlan(full) } catch (e) { r = null }
  if (!r || (r.mode !== 'full' && r.mode !== 'narrowed' && r.mode !== 'targeted') || !Array.isArray(r.first)) {
    log('⚠ verdict plan unavailable — running a full verify')
    return FULL_PLAN('verdict plan unavailable')
  }
  const ids = Array.isArray(r.ids) ? r.ids : []
  const plan = {
    mode: r.mode, reason: r.reason || '', first: r.first, ids, saved: r.saved || null, range: r.range || null,
    floor: Array.isArray(r.floor) ? r.floor : [], carry: Array.isArray(r.carry) ? r.carry : [],
    why: r.why && typeof r.why === 'object' ? r.why : {}, base: r.base || null,
  }
  if (plan.mode === 'targeted' && (!Array.isArray(r.floor) || !plan.base || !plan.range)) {
    log('⚠ verdict plan incomplete — running a full verify')
    return { ...plan, mode: 'full', first: [], floor: [], carry: [], reason: 'verdict plan incomplete' }
  }
  if (plan.mode === 'narrowed' && (!plan.first.length || !plan.saved || !plan.range)) {
    log('⚠ verdict plan incomplete — running a full verify')
    return { ...plan, mode: 'full', first: [], reason: 'verdict plan incomplete' }
  }
  log(plan.mode === 'narrowed'
    ? `• verify plan: narrowed — re-check ${plan.first.join(', ')} first`
    : `• verify plan: ${plan.mode} — ${plan.reason}`)
  return plan
}

// What the loop knows across verify rounds. `lastSeen` is id → passed, updated ONLY from
// criteria a run actually checked (never a carried one), so the no-progress comparison below
// always runs on the COMPLETE failing set: carried criteria count as their last-seen outcome,
// and a narrowed run cannot make the set look smaller by leaving criteria out.
const lastSeen = new Map()
const evidence = new Map()
const seenIds = new Set()

// runVerify — the ADR-021 adversarial, plan-blind goal verification, now returning the
// structured VERIFY_SCHEMA verdict so ONE call serves the first verify AND every
// re-verify in the loop (no forked verifier prompt).
// ADR-031 (amended by ADR-079) — a PASS always needs FULL coverage.
//
// The obvious optimization — on a re-verify, only re-check the criteria that failed — is
// WRONG for a passing run, and the loop below depends on it being wrong. The stop-on-no-progress
// bail compares the COMPLETE failing-criteria set across cycles precisely so that a remediation
// which fixes one criterion while incidentally breaking another reads as net-no-progress
// and bails. A verdict resting on re-checking only the previously-failing ids would make that
// regression invisible and could return passed=true on a phase the cycle just broke — the exact
// false-PASS mode ADR-020/021 exist to prevent.
//
// ADR-079 narrows only the still-FAILING re-verify: `plan.mode === 'narrowed'` makes the verifier
// check the previously unmet criteria first and stop with a FAIL if any is still unmet. When they
// all pass, the SAME run continues over every other criterion, so a PASS still costs one run and
// still observed everything. `focusIds` (full mode) only redirects the verifier's depth.
// The structural checks (commits present, no stranded worktree-* branch, the full suite). In a split
// verify (phase 54) only group 1 runs them.
const structuralChecks = () =>
  `Also confirm the phase's commits are present (\`git log --oneline\`) and that no \`worktree-*\` ` +
  `branch still holds un-integrated changes (\`git for-each-ref refs/heads/worktree-*\`, then ` +
  `\`git cherry HEAD <branch>\` must print no \`+\` line — a leftover branch whose changes are ` +
  `all in HEAD is residue, not stranded work). ` +
  (fastInfo
    ? `Run no test beyond the targeted set named above (fast mode, ADR-094)`
    : `Run the full test suite` + (heldSuite.length ? ` LAST, only as the held-back-suite paragraph above says` : '')) +
  `. Flag any project-canon ` +
  `violation.\n\n`

// Phase 56 (ADR-093): a suite `ac` measured as slow is run LAST. `heldSuite` is the ids the cheap pass held
// back (or the verifier reported held last round); `suiteNow` is set once every other criterion passed and
// the loop needs the suite observed. The slow-or-fast decision is ac's (verdict cheap / suite receipt),
// never the verifier's estimate (ADR-021).
let heldSuite = []
let suiteNow = false
// Phase 57 (ADR-094): the cheap pass's `fast` object when the project is in fast mode (the default), else
// null. In fast mode no verifier and no remediation executor runs the full suite: the targeted set is
// computed by `ac`, never by the verifier's judgement (ADR-021), and a suite criterion is carried to the
// milestone full check. `targetedRed` is a red targeted set: a failure that is no criterion id, so it never
// enters `lastSeen` or the recorded criteria, only the remediation prompt.
let fastInfo = null
let targetedRed = null
const targetedCmd = () => (fastInfo && fastInfo.command ? `\`${fastInfo.command}\`` : `the command \`ac suite targeted ${phaseSlug} --json\` names, only when its mode is "targeted"`)
// The clerk may drop the long test list. Only ac's own reason means "no tests"; a lost list is read again from ac by
// the verifier itself, never relayed. Same text in lean-phase.mjs.
const LOST_TEST_LIST =
  `The list of the phase's tests did not reach you; that does NOT mean there are none. Run \`ac suite targeted ` +
  `${phaseSlug} --json\` once. When its mode is "targeted", the phase's tests are the command it names: run only that exact ` +
  `command, and only if a criterion's Observe: needs it. Any other mode: run no tests; verify the criteria only.`
const fastParagraph = () => {
  const carried = Array.isArray(fastInfo.milestone) && fastInfo.milestone.length
    ? ` Suite criterion ${fastInfo.milestone.join(', ')} is left out of your report: ac carries it to the milestone full check.`
    : ''
  const tests = Array.isArray(fastInfo.tests) ? fastInfo.tests : []
  return `FAST MODE (ADR-094): never run the full suite in this verify, for any criterion or structural check. ` +
    (tests.length && fastInfo.command
      ? `The phase's tests are the targeted set \`ac verdict cheap\` computed and ran green on this commit, not your judgement: ` +
        `${targetedCmd()} over ${tests.join(', ')}. Re-run only that exact command, and only if a criterion's Observe: needs it.`
      : fastInfo.reason === 'no linked tests'
      ? `ac found no linked tests (no linked tests), so run no tests; verify the criteria only.`
      : LOST_TEST_LIST) +
    carried + `\n\n`
}
const heldParagraph = () => {
  const ids = heldSuite.join(', ')
  const cmd = `\`ac suite run --command "<the suite command>"\``
  return suiteNow
    ? `SLOW SUITE ${ids} (ADR-093): every non-suite criterion passed last round, so the held suite MUST now be run. ` +
      `Observe every non-suite criterion first; when they all still pass, run ${ids} through ${cmd} (so its timing is ` +
      `recorded) and report it passed or failed with the output. Only if a non-suite criterion is now unmet, do not ` +
      `run it: report it held back.\n\n`
    : `A SLOW SUITE IS HELD BACK (ADR-093): ${ids} is a suite criterion that ac measured as slow (\`ac verdict cheap\` ` +
      `listed it as held; \`ac suite receipt --command "<the suite command>" --json\` prints its slow line — never ` +
      `decide that yourself). ORDER: observe EVERY non-suite criterion first and report EVERY unmet one. Run ${ids} ONLY ` +
      `after every non-suite criterion passed, and only through ${cmd}. If any non-suite criterion is unmet, do NOT run ` +
      `it: report it as {"id":"${heldSuite[0]}","held":true,"suite":true} — held back, not run; never passed and never failed.\n\n`
}

const groupPreamble = (group) =>
  `THIS IS GROUP ${group.index} OF ${group.total} OF A SPLIT VERIFY (phase 54): a sibling verifier checks the other ` +
  `criteria at the same time, on this same unchanged tree. You are responsible ONLY for ${group.ids.join(', ')}: observe ` +
  `every one of them, and report ONLY them in criteria[] (do not check or report the others). ` +
  (group.structural
    ? `You ALSO run the structural checks below.\n\n`
    : `SKIP the structural checks below (commits present, worktree-* branches, the full test suite): group 1 runs them. ` +
      `Set passed from your own criteria only.\n\n`)

const runVerify = (plan = FULL_PLAN(''), focusIds = [], group = null) =>
  agent(
    `Verify phase "${phaseSlug}" of the project at ${root}. The work is committed on the ` +
      `CURRENT branch — verify against HEAD/the working tree, NOT a fresh checkout of main.\n\n` +
      (group ? groupPreamble(group) : '') +
      (plan.mode === 'targeted'
        ? `THIS IS A TARGETED VERIFY (phase 52). The phase's most recent full PASS (run ${plan.base.run}, ` +
          `commit ${plan.base.commit}) is the base; what changed since is \`git diff ${plan.range}\`. ac ` +
          `computed the FLOOR, the criteria that change can affect: ` +
          `${plan.floor.map((id) => `${id}${plan.why?.[id] ? ` (${plan.why[id]})` : ''}`).join('; ') || 'none'}.\n` +
          `1. Observe EVERY floor criterion from scratch and plan-blind, against its own Observe: line. You may ` +
          `WIDEN the floor: when the diff reaches what another criterion rests on (shared code, config, the ` +
          `test harness) observe that one too. You may NEVER skip, or carry, a floor criterion.\n` +
          `2. Report every criterion you did not re-check with status 'carried' (or leave it out). Never report ` +
          `a carried criterion as passed: ac records it as carried from run ${plan.base.run}, not observed. If the ` +
          `fix is BROAD, do not target: first run \`ac verdict plan ${phaseSlug} --broad-files <the changed files that make it broad> --json\`; ` +
          `only when it plans \`full\`, run a FULL verify and return broad=true, mode='full' and broad_files (those files). ` +
          `A bare broad claim with no supporting files is refused by ac and the run stays targeted.\n` +
          (fastInfo
            ? `3. A SUITE criterion is not in the floor in fast mode: ac carries it to the milestone full check. Never run the full suite.\n`
            : `3. A SUITE criterion (its evidence is the full test suite) is in the floor: FIRST run ` +
              `\`ac suite receipt --command "<the suite command>" --json\`. When it is reusable, report that ` +
              `criterion with status 'carried' and receipt set to the printed key; otherwise run the suite through ` +
              `\`ac suite run --command "<the suite command>"\` and observe it. Set suite=true on a criterion whose ` +
              `evidence is the full suite. The same receipt may stand in for the structural full-suite run below.\n`) +
          `4. Return mode='targeted'.\n\n`
        : plan.mode === 'narrowed'
        ? `THIS IS A NARROWED RE-VERIFY (ADR-079). The previous verdict (run ${plan.saved.run}, commit ` +
          `${plan.saved.commit}) left these criteria unmet: ${plan.first.join(', ')}.\n` +
          `1. FIRST inspect \`git diff ${plan.range}\` (the change since that verdict). If the fix is BROAD — ` +
          `it touches what many criteria rest on (shared code, config, the test harness) — do not ` +
          `narrow: FIRST run \`ac verdict plan ${phaseSlug} --broad-files <the changed files that make it broad> --json\`; ` +
          `only when it plans \`full\`, run a FULL verify from the start and return broad=true, mode='full' ` +
          `and broad_files (those files). A bare broad claim with no supporting files is refused by ac and the run stays narrowed.\n` +
          `2. Otherwise re-check ${plan.first.join(', ')} first, from scratch and plan-blind, against their ` +
          `own Observe: lines. Check ALL of them before you stop, so the report names every one still unmet.\n` +
          `3. If ANY is still unmet, stop: return passed=false, mode='narrowed', every criterion you ` +
          `checked with status passed/failed, and EVERY other criterion with status 'carried' — you did ` +
          `not re-check it, so NEVER report a carried criterion as passed.\n` +
          `4. If they ALL now pass, continue in this SAME run and independently observe EVERY other ` +
          `criterion (a remediation may have broken one that passed before), then return mode='full' with ` +
          `every criterion status passed/failed. Never carry forward a previous PASS on trust.\n` +
          (fastInfo
            ? `In fast mode never run the full suite; the targeted tests named below are the only tests.\n\n`
            : `Run the full test suite only when step 4 applies or a previously unmet criterion's Observe: ` +
              `needs it; the test-suite instruction further down applies from step 4.\n\n`)
        : focusIds.length
        ? `THIS IS A RE-VERIFY after a remediation pass that targeted: ${focusIds.join(', ')}. ` +
          `Spend your DEEPEST adversarial effort on those criteria — they are the ones just ` +
          `changed and the most likely to be superficially patched. But you MUST still ` +
          `independently observe EVERY criterion and report a verdict for all of them: the ` +
          `remediation may have broken a criterion that previously passed, and a regression it ` +
          `introduced is invisible unless you check. Never carry forward a previous PASS on ` +
          `trust.\n\n`
        : '') +
      (fastInfo ? fastParagraph() : '') +
      (heldSuite.length ? heldParagraph() : '') +
      `Your job is to PROVE THE WORK IS WRONG. A false PASS is the costliest error — assume the ` +
      `work is broken until you have run the evidence yourself.\n\n` +
      `Check ONLY against: the phase goal, and ${root}/.astrocode/phases/${phaseSlug}/CRITERIA.md ` +
      `(the pre-registered, goal-derived bar). Do NOT read PLAN.md or SPEC.md; do NOT trust task ` +
      `summaries, commit messages, or executor claims; do NOT broad-grep the phase directory (you ` +
      `might incidentally read the plan). If CRITERIA.md is ABSENT, SELF-DERIVE goal criteria from ` +
      `the goal yourself and SAY SO — open the verdict with a provenance line ("CRITERIA.md found ` +
      `(N criteria)" or "CRITERIA.md absent — self-derived N criteria from the goal"); never silently ` +
      `skip the bar, never trust the plan.\n\n` +
      `For EACH criterion, ASSUME IT FAILS until you have independently observed it pass: run its ` +
      `Observe: command / drive the behavior end-to-end, and cite the exact command + its actual ` +
      `output as evidence; actively try its "Fails if:". A green suite is not evidence for a ` +
      `criterion unless it actually exercises that behavior.\n\n` +
      `EVERY GAP IN ONE PASS: never stop at the first failing criterion. Report EVERY criterion you ` +
      `observed unmet, each as failed with its exact command and output, so one round names all the gaps. ` +
      `A stop-early narrowed run reports any other criterion you saw fail as failed, never as carried.\n\n` +
      `A declared setup step (\`ac setup list\`) is run with \`ac setup run <name>\`, which reuses an earlier ` +
      `result for the same commit and command. You can never defer a criterion: deferral is a human act ` +
      `(ac verdict defer), so report an unmet criterion as failed whatever it is.\n\n` +
      (group && !group.structural ? '' : structuralChecks()) +
      `PASS only if EVERY criterion has independent passing evidence you gathered yourself AND the ` +
      `structural checks hold. Otherwise FAIL — name the unmet criterion, the command you ran, the ` +
      `output you saw, and what is needed to close it.\n\n` +
      `RETURN A STRUCTURED VERDICT: set passed=true only if EVERY criterion independently passed; ` +
      `set criteriaFound=true if CRITERIA.md was present (false if you self-derived the bar); put the ` +
      `human-facing FAIL text (unmet criterion, command, output, what closes it) in summary; and for ` +
      `EACH criterion add an item to criteria[] carrying its EXACT C<n> id (verbatim from CRITERIA.md — ` +
      `never re-worded), passed true/false, and for every FAILING criterion the exact failing command ` +
      `and its output as evidence (so the remediate loop can scope + compare the failing set). Also set ` +
      `mode ('narrowed' only for a FAIL that stopped after the previously unmet criteria, otherwise ` +
      `'full'), broad (true only for a broad fix), and a status on each criteria[] item ` +
      `(passed | failed | carried).\n\n` +
      `AFTER your verdict is final — never as a substitute for one — you may also report anything real ` +
      `you noticed that NO criterion covers, in findings[]: {title, why, file, cost small|medium|large, ` +
      `outsideCriteria}. These are filed as technical debt, so they do not block this phase. HARD RULE: ` +
      `set outsideCriteria=true ONLY if you have checked the finding against EVERY criterion and it is ` +
      `none of their business. If it bears on a criterion at all, it belongs in that criterion's verdict ` +
      `— FAIL the phase. Uncertain whether it is covered? FAIL; never park a doubt here. Report nothing ` +
      `rather than pad the list: findings[] is for things you actually observed while driving the code.` +
      OBEY +
      VERIFY_RULES,
    { phase: 'Verify', agentType: 'astro-verifier', model: models.verifier, effort: reasoning.verifier, schema: VERIFY_SCHEMA },
  )

// ── Phase 54 (D7, ADR-091): remediation overlaps the verify, in its own worktree ─────────────
//
// The bug this removes: the verifier found a failure in minute 5 of a 90-minute verify and the
// executor then waited for the other 85 minutes. When worktrees are on, budget remains, the plan is
// full and there are enough criteria to split, the expensive stage runs as TWO verifier spawns (the
// ids split in file order into halves; group 1 also runs the structural checks) inside one
// parallel(). When the first group returns with a failed criterion while the other is still running,
// a remediation executor starts at once on its OWN worktree branch (SYNC FIRST, ADR-040). The
// verifiers never run on that worktree and never see the tree move: the fix is folded onto the
// working branch by the existing integrator only AFTER the verdict is recorded (`landOverlapped`),
// and only then does the next round verify. ADR-005/019/040 hold: the script runs no git, a null or
// failed worktree remediation re-runs on-branch and latches the overlap off, and without
// worktrees the verifier is one spawn and remediation waits for the verdict, as before.
let overlapOk = true
let pendingRem = null // { cycle, promise } — a remediation started by the overlap, not yet landed

const remediateWorktreePrompt = (unmet, cycle) =>
  remediatePrompt(unmet, cycle) + EXEC_IDENTITY + SYNC_WORKTREE +
  `\n\nOVERLAPPED REMEDIATION (phase 54): the verifier is still running on the working branch while you fix ` +
  `this, so you work ONLY on your own worktree branch: sync first, make exactly ONE stamped commit, and report ` +
  `branch and commit. Never run \`ac verdict\`, \`ac state\` or any \`ac phase\` write, and never touch the ` +
  `main working tree. The integrator folds your branch after the verdict is recorded.`

const startOverlappedRemediation = (unmet, cycle) =>
  viaNotChecked(`remediate-c${cycle}`, agent(remediateWorktreePrompt(unmet, cycle), {
    label: `remediate:c${cycle}`,
    phase: 'Execute',
    agentType: 'astro-executor',
    isolation: 'worktree',
    model: models.executor, effort: reasoning.executor,
    schema: REMEDIATE_WT_SCHEMA,
  }))

// Two verifier groups, one remediation started the moment one group reports a failure while the
// other is still running. Returns the merged verifier result.
const runVerifyOverlapped = async (plan, focusIds, cycle) => {
  const ids = plan.ids
  const half = Math.ceil(ids.length / 2)
  const groups = [ids.slice(0, half), ids.slice(half)]
  let running = groups.length
  let started = false
  const thunks = groups.map((gids, i) => async () => {
    let v = null
    try {
      v = await runVerify(plan, focusIds, { index: i + 1, total: groups.length, ids: gids, structural: i === 0 })
    } finally {
      running--
    }
    const failed = v && Array.isArray(v.criteria)
      ? v.criteria.filter((c) => c && gids.includes(c.id) && c.passed !== true && c.status !== 'carried')
      : []
    if (failed.length && running > 0 && !started) {
      started = true
      log(`• verify group ${i + 1}/${groups.length} found ${failed.map((c) => c.id).join(', ')} unmet while the other group is still running — remediation starts now, in its own worktree`)
      pendingRem = {
        cycle,
        promise: startOverlappedRemediation(failed.map((c) => ({ id: c.id, command: c.command, output: c.output })), cycle).catch(() => null),
      }
    }
    return v
  })
  const out = await parallel(thunks)
  return mergeGroups(out, groups)
}

// Combine the groups: passed only if both passed, criteria concatenated (each group's own ids only,
// de-duplicated), mode full only if both are, findings concatenated. The coverage guard in verifyOnce
// then runs on this union, so an id neither group reported withdraws the PASS.
const mergeGroups = (out, groups) => {
  const got = out.filter(Boolean)
  const criteria = []
  out.forEach((v, i) => {
    for (const c of (v && Array.isArray(v.criteria) ? v.criteria : [])) {
      if (c && groups[i].includes(c.id) && !criteria.some((x) => x.id === c.id)) criteria.push(c)
    }
  })
  const missing = out.map((v, i) => (v ? null : i + 1)).filter(Boolean)
  return {
    passed: missing.length === 0 && got.every((v) => v.passed === true),
    criteriaFound: got.every((v) => v.criteriaFound !== false),
    summary: [...got.map((v) => v.summary).filter(Boolean), ...missing.map((n) => `FAIL — verifier group ${n} returned nothing`)].join('\n'),
    mode: got.every((v) => (v.mode || 'full') === 'full') && missing.length === 0 ? 'full' : 'narrowed',
    broad: false,
    criteria,
    findings: got.flatMap((v) => (Array.isArray(v.findings) ? v.findings : [])),
  }
}

// One verify round: plan clerk → ONE verifier → coverage guard → record clerk. `expectFirst`
// (the loop's in-memory failing set) must equal the plan's `first`, else the saved verdict is not
// the one this run just produced and the round degrades to full.
const verifyOnce = async (focusIds = [], expectFirst = null, forceFull = false, overlapCycle = remediationCycles < maxCycles ? remediationCycles : null) => {
  // Phase 54 (D4): the cheap first pass runs BEFORE any expensive stage. Unmet -> the round ends here
  // as a FAIL naming EVERY unmet id and no verifier is spawned; `ac verdict cheap` has already
  // recorded the narrowed cheap verdict. Clean (or unavailable) -> the expensive stage runs. A cheap
  // pass never sets `lastSeen` true: it can fail a run, never pass one.
  let cheap = null
  try { cheap = await runCheapStage() } catch (e) { cheap = null }
  const cheapUnmet = cheap && Array.isArray(cheap.unmet) ? cheap.unmet.map((x) => (x && typeof x === 'object' ? x.id : x)).filter((id) => typeof id === 'string' && /^C\d+$/.test(id)) : []
  const heldIdOf = (x) => (x && typeof x === 'object' ? x.id : x)
  // A cheap pass that did not report (null, thrown, or "could not run" with a note and no fast object) cannot say
  // which mode the project is in; fast mode is the default (ADR-094), so assume it with no targeted set: a verifier
  // must never fall back to the full suite just because the clerk dropped the object.
  // Only an explicit `mode: 'phase'` from `ac` turns fast mode off: a missing mode, a dropped `fast` object or an
  // empty note all keep the default (phase 57 verify C1), so the verifier is never sent to the full suite by accident.
  const perPhase = cheap && cheap.mode === 'phase'
  fastInfo = cheap && cheap.fast && typeof cheap.fast === 'object' && cheap.fast.mode === 'milestone' ? cheap.fast
    : perPhase ? null : { mode: 'milestone', tests: [], command: null, reason: cheap ? 'cheap pass gave no targeted set' : 'cheap pass unavailable', milestone: [] }
  targetedRed = fastInfo && fastInfo.passed === false && Array.isArray(fastInfo.failing) && fastInfo.failing.length
    ? { id: 'targeted-tests', command: fastInfo.command, output: `failing: ${fastInfo.failing.join(', ')}` }
    : null
  if (cheap) heldSuite = fastInfo ? [] : Array.isArray(cheap.held) ? cheap.held.map(heldIdOf).filter((id) => typeof id === 'string' && /^C\d+$/.test(id)) : []
  const heldClause = (ids) => `held back: slow suite (${ids.join(', ')}), not run this round`
  if (cheapUnmet.length) {
    const ran = cheap && Array.isArray(cheap.ran) ? cheap.ran : []
    const items = cheapUnmet.map((id) => {
      const r = ran.find((x) => x && x.id === id) || {}
      return { id, passed: false, status: 'failed', ...(r.command ? { command: r.command } : {}), ...(r.output ? { output: r.output } : {}) }
    })
    for (const c of items) {
      seenIds.add(c.id)
      lastSeen.set(c.id, false)
      evidence.set(c.id, { command: c.command, output: c.output })
    }
    log(`✖ cheap first pass: ${cheapUnmet.length} unmet (${cheapUnmet.join(', ')}) — no expensive verifier this round`)
    return {
      passed: false, criteriaFound: true, mode: 'narrowed', criteria: items,
      summary: `FAIL — cheap first pass: ${cheapUnmet.length} unmet criterion/criteria (${cheapUnmet.join(', ')}); the expensive verifier was not run` + (heldSuite.length ? `; ${heldClause(heldSuite)}` : ''),
    }
  }
  if (targetedRed && !cheapUnmet.length) {
    log(`✖ cheap first pass: targeted tests red (${fastInfo.failing.join(', ')}) — no expensive verifier this round`)
    return {
      passed: false, criteriaFound: true, mode: 'narrowed', criteria: [],
      summary: `FAIL — targeted tests red (${fastInfo.failing.join(', ')}); the expensive verifier was not run`,
    }
  }
  if (!cheap) log('⚠ cheap first pass unavailable — running the full verifier stage')
  let plan = await getVerdictPlan(forceFull)
  if (plan.mode === 'narrowed' && expectFirst) {
    const a = [...plan.first].sort().join(',')
    const b = [...expectFirst].sort().join(',')
    if (a !== b) {
      log('• verify plan: full — the saved verdict does not match this run\'s failing set')
      plan = { ...plan, mode: 'full', first: [], reason: 'saved verdict does not match this run' }
    }
  }
  // D7: split + overlap only when worktrees work, remediation budget remains for the cycle that would
  // start, the plan is full, and there are enough criteria to split (ADR-019: the latch stays off once tripped).
  const overlap = overlapCycle !== null && useWorktrees && !worktreesUnavailable && overlapOk
    && plan.mode === 'full' && plan.ids.length >= 4 && !heldSuite.length // a parallel group would run the held suite regardless of the other half
  const v = overlap ? await runVerifyOverlapped(plan, focusIds, overlapCycle) : await runVerify(plan, focusIds)
  const items = Array.isArray(v.criteria) ? v.criteria : []
  for (const c of items) seenIds.add(c.id)
  // ADR-093: a suite the verifier held back is neither passed nor failed — kept out of lastSeen, so it is
  // never unmet, never remediated and never "absence of evidence".
  const heldItems = items.filter((c) => c && c.held === true && /^C\d+$/.test(c.id))
  const heldNow = heldItems.map((c) => c.id)
  heldSuite = heldNow
  suiteNow = false
  // What this run actually covered. A narrowed plan whose verifier did not say otherwise was
  // narrowed — the safe reading, since only a declared full run can pass.
  const mode = v.broad === true && v.mode !== 'narrowed' ? 'full' : (v.mode || (plan.mode === 'narrowed' || plan.mode === 'targeted' ? plan.mode : 'full'))
  // ADR-094: a suite criterion ac put off to the milestone full check (`fast.milestone`) is not this run's to observe: the
  // verifier was told to leave it out, so its absence withdraws nothing and is never remediated. `ac verdict record`
  // re-checks in code which ids may be put off, and its FAIL still withdraws the PASS below.
  const putOff = new Set(fastInfo && Array.isArray(fastInfo.milestone) ? fastInfo.milestone : [])
  const known = (plan.ids.length ? plan.ids : [...seenIds]).filter((id) => !putOff.has(id))
  const byId = new Map(items.map((c) => [c.id, c]))
  // CODE-SIDE COVERAGE GUARD (ADR-031/079): a PASS needs the verifier's word AND a full run AND
  // an independently passed, non-carried item for every known criterion. Prose cannot buy a pass.
  const covered = known.every((id) => {
    const c = byId.get(id)
    return c && c.passed === true && c.status !== 'carried'
  })
  // Phase 52: a TARGETED pass is covered when every floor id is observed and passed (a suite id may
  // instead be carried by a receipt, which ac checks at record time). Carries are fine outside the floor.
  const floorCovered = plan.mode === 'targeted' && plan.floor.every((id) => {
    const c = byId.get(id)
    return c && c.passed === true && (c.status !== 'carried' || (typeof c.receipt === 'string' && c.receipt !== ''))
  })
  // C12: a withdrawn PASS must never read as the verifier's own 'ok'. The summary leads with the
  // withdrawal and the verifier's pass text is dropped from it (it stays in the log).
  const withdraw = (reason) => {
    log(`⚠ verify PASS withdrawn — ${reason}`)
    if (v.passed) log(`  verifier said: ${String(v.summary || '').split('\n')[0]}`)
    v.passed = false
    v.summary = `FAIL — verify PASS withdrawn: ${reason}`
  }
  if (v.passed && mode === 'targeted') {
    if (!floorCovered) withdraw('a floor criterion was not observed in the targeted run')
  } else if (v.passed && (mode === 'narrowed' || items.some((c) => c.status === 'carried' && !putOff.has(c.id)) || !covered)) {
    withdraw('not every criterion was independently checked in a full run')
  }
  v.mode = mode
  for (const c of items) {
    if (c.held === true) continue
    if (c.status === 'carried') {
      if (mode === 'targeted' && plan.floor.includes(c.id) && typeof c.receipt === 'string' && c.receipt) lastSeen.set(c.id, true)
      continue
    }
    lastSeen.set(c.id, c.passed === true)
    if (c.passed === true) evidence.delete(c.id)
    else evidence.set(c.id, { command: c.command, output: c.output })
  }
  // Absence of evidence is failure: a criterion this run should have covered but never reported
  // (and none ever has) stays unmet, so the comparison cannot shrink by omission. One it reported as carried was not
  // checked, not seen failing: the PASS is withdrawn above and a full verify follows, never a remediation.
  // An id the saved verdict left unmet (`plan.first`) stays unmet when it is only carried.
  const carriedNow = new Set(items.filter((c) => c.status === 'carried' && !plan.first.includes(c.id)).map((c) => c.id))
  for (const id of [...plan.first, ...(mode === 'full' ? known : []), ...(mode === 'targeted' ? plan.floor : [])]) {
    if (!lastSeen.has(id) && !heldNow.includes(id) && !putOff.has(id) && !carriedNow.has(id)) lastSeen.set(id, false)
  }

  if (v.criteriaFound === false) return v
  const checked = items.filter((c) => c.status !== 'carried' && c.held !== true && /^C\d+$/.test(c.id))
  const preRec = v.summary
  // ONE line when a checked criterion fell back to AI mutants; the reason is the evidence's own.
  const fb = checked.find((c) => c.mutation && c.mutation.fallback && c.mutation.fallback.reason)
  if (fb) log(`• ${fb.mutation.fallback.reason}`)
  let rec = null
  try {
    rec = await runVerdictRecord(JSON.stringify({
      mode, broad: v.broad === true,
      ...(Array.isArray(v.broad_files) && v.broad_files.length ? { broad_files: v.broad_files } : {}),
      criteria: [
        // A failed criterion carries the verifier's command and output (capped), so a human's
        // deferral can pre-fill its fix with the real reproduction.
        ...checked.map((c) => ({ id: c.id, passed: c.passed === true, ...(c.passed !== true && c.command ? { command: clip(c.command) } : {}), ...(c.passed !== true && c.output ? { output: clip(c.output) } : {}), ...(c.test_strength === true ? { test_strength: true } : {}), ...(c.suite === true ? { suite: true } : {}), ...(c.mutation ? { mutation: c.mutation } : {}) })),
        ...heldNow.map((id) => ({ id, held: true, suite: true })),
        // A suite criterion carried by a receipt travels as a citation; every other carry is implicit.
        ...(mode === 'targeted'
          ? items.filter((c) => c.status === 'carried' && typeof c.receipt === 'string' && c.receipt && /^C\d+$/.test(c.id))
            .map((c) => ({ id: c.id, carried: true, receipt: c.receipt }))
          : []),
      ],
    }).replace(/'/g, '\\u0027'))
  } catch (e) { rec = null }
  if (rec && rec.recorded === true) {
    log(`• verdict run ${rec.run} saved (${rec.mode || mode})`)
    if (rec.passed === false && v.passed) withdraw('ac verdict record derived a failing verdict')
  } else {
    log(`⚠ verdict not saved — ${(rec && rec.note) || 'the record clerk returned nothing'}`)
  }
  // The record's `failing` is the code's own reckoning (C12): in ANY mode an id it names is unmet,
  // even one the verifier reported passed (a mutation/strength gate can withdraw it).
  if (rec && rec.recorded === true && Array.isArray(rec.failing)) {
    for (const id of rec.failing) lastSeen.set(id, false)
  }
  // Phase 54: what the record printed beyond the verdict, one line each (nothing when absent).
  if (rec && rec.recorded === true) {
    if (Array.isArray(rec.deferrable) && rec.deferrable.length) {
      v.summary = `${v.summary}\ndeferrable: ${rec.deferrable.join(', ')} — a human may defer with \`ac verdict defer ${phaseNum} ${rec.deferrable.join(' ')}\``
    }
    if (Array.isArray(rec.flapping) && rec.flapping.length) {
      v.summary = `${v.summary}\nflapping: ${rec.flapping.map((f) => `${f.id} passed in run ${f.passed_run}, files ${f.files_changed === true ? 'changed' : f.files_changed === false ? 'unchanged' : 'unknown'}`).join('; ')}`
    }
    if (typeof rec.broad_refused === 'string' && rec.broad_refused) {
      v.summary = `${v.summary}\nbroad claim refused: ${rec.broad_refused} — recorded narrowed`
    }
  }
  // ADR-093: a non-PASS round with a held-back suite says so, in code, and names every unmet id; the
  // verifier's own text (which may say anything about the suite) is dropped from the summary.
  if (heldNow.length && !v.passed) {
    const tail = typeof preRec === 'string' && typeof v.summary === 'string' && v.summary.startsWith(preRec) ? v.summary.slice(preRec.length) : ''
    const unmetNow = [...new Set([...checked.filter((c) => c.passed !== true).map((c) => c.id), ...(rec && rec.recorded === true && Array.isArray(rec.failing) ? rec.failing : [])])].filter((id) => !heldNow.includes(id))
    if (v.summary) log(`  verifier said: ${String(v.summary).split('\n')[0]}`)
    v.summary = `FAIL — ${unmetNow.length ? `${unmetNow.length} unmet (${unmetNow.join(', ')})` : 'no criterion unmet'}; ${heldClause(heldNow)}${tail}`
  }
  if (mode === 'targeted' && plan.base) {
    const n = rec && Number.isInteger(rec.carried) ? rec.carried : Math.max(0, known.length - checked.length)
    if (n > 0) v.summary = `${v.summary}\ncarried, not re-observed: ${n} criteria (run ${plan.base.run} @ ${String(plan.base.commit).slice(0, 7)})`
  }
  if (!v.passed && mode === 'narrowed') {
    const n = rec && Number.isInteger(rec.carried) ? rec.carried : Math.max(0, known.length - checked.length)
    const from = (rec && rec.carriedFrom) || plan.saved
    if (n > 0 && from) {
      v.summary = `${v.summary}\ncarried, not re-checked: ${n} criteria (run ${from.run} @ ${String(from.commit).slice(0, 7)})`
    }
  }
  return v
}

// remediatePrompt is the THIRD executor prompt (sibling to execPrompt/healPrompt): a
// remediation pass scoped to ONLY the unmet criteria, carrying the verifier's evidence
// VERBATIM (the exact failing command + its output) so the executor attacks the real gap,
// plan-blind (C7).  It reuses the EXISTING astro-executor — no new agent type (ADR-022).
// It forbids reading PLAN.md/SPEC.md and re-attacking passing criteria, and instructs the
// executor to report HEAD before/after its ONE atomic commit (the no-progress signal, C6).
const remediatePrompt = (unmet, cycle) =>
  `REMEDIATION PASS (cycle ${cycle + 1}) — phase ${phaseSlug} in project ${root}.\n` +
  `The adversarial, plan-blind verifier FAILED this phase against its goal-derived CRITERIA.md. ` +
  `Close ONLY the unmet criteria listed below — do NOT touch, re-attack, or "improve" any criterion ` +
  `that is not listed here (they already pass; changing them risks regressing them):\n` +
  unmet
    .map(
      (c) =>
        `- ${c.id}` +
        (c.command ? `\n    failing command: ${c.command}` : '') +
        (c.output ? `\n    observed output: ${c.output}` : ''),
    )
    .join('\n') +
  `\n\n` +
  (fastInfo
    ? `FAST MODE (ADR-094): run only the targeted tests (${targetedCmd()}), never the full suite; ac carries the ` +
      `suite to the milestone full check.` +
      (targetedRed ? ` The targeted set is RED: make ${targetedRed.output.replace(/^failing: /, '')} pass.` : '') + `\n\n`
    : '') +
  `Stay plan-blind (ADR-021): do NOT read PLAN.md or SPEC.md, and do NOT widen scope beyond the ` +
  `criteria above. First run \`git rev-parse HEAD\` and report it as headBefore. Fix the gap ` +
  `test-first where it adds behavior, run the tests, then make ONE atomic commit whose subject ends ` +
  `with the stamp \`(phase ${phaseNum} remediate-c${cycle})\` (ADR-017 idempotency). After committing, ` +
  `run \`git rev-parse HEAD\` again and report it as headAfter. Match the project canon exactly ` +
  `(stack, naming, patterns). Return headBefore, headAfter, and a short summary of what you changed.` + NOT_CHECKED +
  OBEY +
  principlesFor('remediate', 'executor') +
  CITE

const runRemediation = (unmet, cycle) =>
  viaNotChecked(`remediate-c${cycle}`, agent(remediatePrompt(unmet, cycle), {
    label: `remediate:c${cycle}`,
    phase: 'Execute',
    agentType: 'astro-executor',
    model: models.executor, effort: reasoning.executor,
    schema: REMEDIATE_SCHEMA,
  }))

// One verify that ignores any saved verdict (the plan clerk is asked for --full). C12.
const verifyFullAgain = () => verifyOnce([], null, true)

// One remediation cycle. Normally the executor is spawned now, after the verdict. When the overlap
// already started one in its own worktree (D7), its result is taken instead and its branch is folded
// through the integrator NOW, after the verdict was recorded, before the next round verifies.
// `{ rem }` carries the executor result; `{ stop: true }` ends the loop (an integration failure).
const remediateCycle = async (unmet, cycle) => {
  if (!pendingRem) {
    const rem = await runRemediation(unmet, cycle)
    remediationCycles++
    return { rem }
  }
  const started = pendingRem
  pendingRem = null
  const r = await started.promise
  remediationCycles++
  const moved = r && r.headAfter && r.headBefore && r.headAfter !== r.headBefore && r.branch && r.commit
  if (!moved) {
    // ADR-019: a null or commit-less worktree remediation is not trusted again this run.
    overlapOk = false
    log('⚠ the overlapped worktree remediation returned no commit — re-running it on-branch now, and verifying in one piece for the rest of the run')
    return { rem: await runRemediation(unmet, cycle) }
  }
  const id = `remediate-c${started.cycle}`
  const integ = await integrateWave(started.cycle, [{ id, title: `remediation cycle ${started.cycle + 1}` }], [{ taskId: id, branch: r.branch, commit: r.commit }], `integrate:${id}`)
  const pos = integ && integ.position
  const landed = integ && integ.integrated === true && (integ.branches || []).includes(r.branch)
    && !(pos && (pos.toplevel !== root || /^worktree-/.test(pos.branch || '')))
  if (!landed) {
    stoppedReason = 'integration-failed'
    log(`✖ the overlapped remediation branch \`${r.branch}\` did not integrate — it is preserved; stopping`)
    return { stop: true }
  }
  return { rem: r }
}

if (!integrationFailed) {
  // ADR-021 — adversarial, plan-blind verification (runVerify, defined above).
  // Phase-10 (ADR-022): the FIRST verify, then the bounded verify→remediate loop.
  verdict = await verifyOnce()

  // Automated verify→remediate loop.  Fire ONLY when the first verify FAILED against a
  // REAL CRITERIA.md (criteriaFound) and the level's budget is > 0 — light (0 cycles)
  // and an absent CRITERIA.md both degrade to today's single-pass behavior, keeping the
  // shrink-comparison decidable (a self-derived bar has no stable id set to compare).
  if (!verdict.passed && verdict.criteriaFound && maxCycles > 0) {
    for (let cycle = 0; cycle < maxCycles && !verdict.passed; cycle++) {
      // The COMPLETE failing set (last-seen outcomes), not just this verdict's items: after a
      // narrowed run the carried criteria are part of it (ADR-031's cross-cycle comparison).
      const beforeIds = new Set([...lastSeen].filter(([, ok]) => !ok).map(([id]) => id))
      const unmet = [...beforeIds].map((id) => ({ id, ...(evidence.get(id) || {}) }))
      // ADR-094: a red targeted set is remediated like an unmet id, but is no criterion id (kept out of lastSeen).
      if (targetedRed) unmet.push(targetedRed)
      const redBefore = targetedRed !== null
      log(
        `• remediation cycle ${cycle + 1}/${maxCycles}: ${beforeIds.size} unmet criterion/criteria` +
          (beforeIds.size ? ` (${[...beforeIds].join(', ')})` : ''),
      )
      // C12: a withdrawn PASS can leave NOTHING unmet. An executor handed an empty list has nothing
      // to fix, so no remediation is spawned; one forced-full verify runs instead, and it spends
      // this cycle of the budget so the loop still ends.
      if (beforeIds.size === 0 && !redBefore) {
        log(heldSuite.length
          ? `• every non-suite criterion passed; observing the held-back suite (${heldSuite.join(', ')}) now`
          : '⚠ no unmet criterion to remediate — running one full verify instead')
        suiteNow = heldSuite.length > 0
        remediationCycles++ // the forced verify spends this cycle's budget (and keeps the overlap cycle index in step)
        verdict = await verifyFullAgain()
        if (verdict.passed) {
          log(`✓ cycle ${cycle + 1}: the full verify closed the phase — verified`)
          break
        }
        continue
      }
      const got = await remediateCycle(unmet, cycle)
      if (got.stop) break
      const rem = got.rem

      // STOP-ON-NO-PROGRESS #1 (checked BEFORE consuming more budget, C6): the pass
      // committed nothing — HEAD did not move (or the executor returned no heads at
      // all). Grinding a stuck approach only burns quota, so bail to a human FAIL even
      // with budget remaining. verdict.passed stays false — NEVER `verified`.
      const headMoved = rem && rem.headAfter && rem.headBefore && rem.headAfter !== rem.headBefore
      if (!headMoved) {
        stoppedReason = 'no-progress'
        log(`✖ remediation cycle ${cycle + 1} made no commit (HEAD unchanged) — bailing to human FAIL`)
        break
      }

      // Re-verify with the SAME adversarial, schema'd verifier (no forked prompt).
      // beforeIds REDIRECTS depth (full mode) or is the narrowed run's first-check set (ADR-079);
      // a PASS still needs full coverage, enforced in verifyOnce (see runVerify's note).
      verdict = await verifyOnce([...beforeIds], [...beforeIds])
      if (verdict.passed) {
        log(`✓ remediation cycle ${cycle + 1} closed the phase — verified`)
        break
      }

      // STOP-ON-NO-PROGRESS #2 (C6): the failing-criteria set did not STRICTLY shrink.
      // A plain cardinality comparison is deliberate — a cycle that fixes one criterion
      // but incidentally breaks a different one is net-no-progress and bails (safe over
      // fast). Fires even with budget remaining; keeps verdict.passed=false.
      const afterIds = new Set([...lastSeen].filter(([, ok]) => !ok).map(([id]) => id))
      if (afterIds.size >= beforeIds.size && !(redBefore && !targetedRed)) { // a red targeted set that went green is progress
        stoppedReason = 'no-progress'
        log(
          `✖ remediation cycle ${cycle + 1}: failing-criteria set did not shrink ` +
            `(${beforeIds.size} → ${afterIds.size}) — bailing to human FAIL`,
        )
        break
      }
      // Nothing unmet (a withdrawn carried PASS, or every non-suite criterion passed with a slow suite
      // held back): it is not "still failing", so say what comes next instead (C12, the debt
      // 2026-10-15-after-a-withdrawn-carried-pass-the-loop).
      if (afterIds.size === 0) {
        // On the last cycle the budget allows, no further verify runs: say that, never promise one.
        log(
          cycle + 1 < maxCycles
            ? `• remediation cycle ${cycle + 1}: nothing unmet (was ${beforeIds.size}) — ` +
                `a full verify (with any held-back suite) comes next`
            : `• remediation cycle ${cycle + 1}: nothing unmet (was ${beforeIds.size}), but the remediation ` +
                `budget is spent — no further verify runs this time; re-run /astro-verify for a full verify`,
        )
        continue
      }
      log(
        `⚠ remediation cycle ${cycle + 1}: ${afterIds.size} criterion/criteria still failing ` +
          `(was ${beforeIds.size}) — continuing`,
      )
    }
    // If the loop exhausted its budget still-failing (and did not bail on no-progress),
    // that is `max-cycles`. verdict.passed remains false; the command surfaces it.
    if (!verdict.passed && stoppedReason !== 'no-progress' && stoppedReason !== 'integration-failed') stoppedReason = 'max-cycles'
  }
  // A pass on the very first verify (loop never ran) leaves stoppedReason at its
  // 'passed' default; be explicit for any pass so the report is unambiguous. A single-pass
  // FAIL (light, or an absent/self-derived CRITERIA.md — the loop never fired) must NOT keep
  // the 'passed' default: relabel it honestly so telemetry never reads 'passed' on a failure.
  if (verdict.passed) stoppedReason = 'passed'
  else if (stoppedReason === 'passed') stoppedReason = 'single-pass'
  if (pendingRem) log(`⚠ an overlapped remediation (cycle ${pendingRem.cycle + 1}) was started but never landed — its worktree branch is preserved`)
}

// verdict is now the structured object; verdict.summary / verdict.passed are what the
// commands read. effort/remediationCycles/stoppedReason are additive (Phase-10 t4).
// The loop's best self-produced status is `verified` — it never sets complete/accepts
// (REQ-006 two-gate closure stays intact, C9).
return {
  phase: phaseSlug,
  tasks: tasks.length,
  waves: waves.length,
  strategy,
  strategyReason,
  wildcardTasks,
  deferredForFiles,
  effort,
  executed: results.length,
  skipped: skippedTaskIds,
  // #100 — tasks that did not land this run, in dispatch order: `{ id, reason }`, where the
  // reason names the dependency that stopped a task that was never dispatched.
  blocked: [...notLanded].map(([id, reason]) => ({ id, reason })),
  healed: healedTaskIds,
  unstamped: unstampedBranches,
  // Phase 55 (C4): the executors' `skipped / not checked:` lines, for the human report only.
  notChecked: notCheckedList,
  leftovers: [...leftovers.values()],
  remediationCycles,
  stoppedReason,
  integrationFailed,
  verdict,
  // Non-blocking findings for the debt register, gated in CODE rather than in prose
  // (layer 2 of the containment described at VERIFY_SCHEMA.findings): they travel ONLY
  // from a passing final verdict, and only when the verifier explicitly asserted the
  // finding is outside every criterion. A failing phase yields none — on a FAIL the
  // gap belongs in the verdict the user is about to read, not in a register they will
  // look at next month.
  findings: verdict.passed ? (verdict.findings || []).filter((f) => f?.outsideCriteria === true) : [],
}
