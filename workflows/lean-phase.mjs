// astro-code · lean-phase workflow (Claude Code 4.8 Workflow tool), phase 61 / ADR-098
//
// The lean flow of a project that set `workflow.mode lean`: a plan-blind criteria author, ONE builder
// that plans and builds the whole phase, one independent verification, at most one remediation and one
// narrow re-check. Invoked by /astro-plan or /astro-execute (templates/lean.md) via:
//   Workflow({ scriptPath: "<astro-code>/workflows/lean-phase.mjs",
//              args: { root, phase, goal, models, reasoning, risk } })
//
// `risk: 'small'` (a human-confirmed level) runs builder, targeted tests and ONE short check of 2-3
// outcomes by an agent that did not build: no criteria author, no verdict, no remediation. Any other
// value is `risky`.
//
// Why a separate script and not a branch of execute-phase.mjs: a project that did not opt in must get
// byte-identical agents and prompts (tests/plain_workflows_golden.test.mjs). Workflow scripts cannot
// import, so the prompt text shared with execute-phase.mjs and plan-phase.mjs (OBEY, the git-safety and
// stamp rules, the verifier contract, the clerk prompts) is a COPY.
//
// `effort` is accepted and ignored: the limit is fixed at every level and counted by `ac` for the whole
// phase. This script runs no git and no shell (ADR-008) and decides no rule: `ac verdict plan`,
// `ac verdict record` and `ac verdict remediate` do.
export const meta = {
  name: 'astro-lean-phase',
  description: 'Lean phase: criteria, one builder, one verification, at most one remediation and one re-check',
  phases: [
    { title: 'Discover', detail: 'what is already committed and stamped' },
    { title: 'Criteria', detail: 'plan-blind: pre-register CRITERIA.md with Serious labels' },
    { title: 'Build', detail: 'one builder plans and builds, one stamped commit per task' },
    { title: 'Verify', detail: 'one independent check, one remediation, one narrow re-check' },
  ],
}

// Defensive: accept args as an object, or as a JSON string if the caller stringified it.
const input = typeof args === 'string' ? JSON.parse(args) : args || {}
const { root, phase: phaseSlug, goal = '(see PROJECT.md)' } = input
const baseModels = input.models || {}
const baseReasoning = input.reasoning || {}
if (!root || !phaseSlug) throw new Error('lean-phase requires args { root, phase }')
const risk = input.risk === 'small' ? 'small' : 'risky'
const phaseNum = (phaseSlug.match(/^(\d+)/) || [])[1] || phaseSlug
const dir = `${root}/.astrocode/phases/${phaseSlug}`

// ADR-067: on a local-model session every role inherits the session model, so nothing is named.
const onSessionModel = Object.values(baseModels).includes('inherit')
const models = onSessionModel ? {} : baseModels
const reasoning = onSessionModel ? {} : baseReasoning
// The builder never runs on `models.executor`: it plans as well as builds (D4).
const builder = { model: onSessionModel ? undefined : models.builder || 'opus', effort: reasoning.builder || reasoning.executor }
const author = { model: models.planner, effort: reasoning.planner }
const checker = { model: onSessionModel ? undefined : models.verifier || 'opus', effort: reasoning.verifier }
const clerk = { model: models.discover || models.executor, effort: reasoning.discover || reasoning.executor }

const OBEY =
  `\n\nRead and OBEY: ${root}/.astrocode/CONVENTIONS.md and ${root}/.astrocode/DECISIONS.in-force.md ` +
  `(project canon; if that file is missing, DECISIONS.md — decisions listed under "Not in force" are ` +
  `superseded or retired: follow the one each names, never the retired one), ` +
  `plus ${dir}/CONTEXT.md (this phase's decisions, if present).`
const NO_BROAD_STASH =
  `\n\nGIT SAFETY: never run a bare \`git stash\` / \`git stash -u\`, \`git clean\`, ` +
  `\`git reset --hard\` or \`git checkout .\`. The stash stack is REPOSITORY-wide, so scope it and ` +
  `restore it: \`git stash push -- <explicit path>\` … \`git stash pop\`, never chained to a command that can fail.`
const NO_AMEND_PUSHED =
  `Amend ONLY a commit no remote has: if \`git branch -r --contains HEAD\` prints anything, the commit ` +
  `is already pushed — never rewrite it; report it as committed unstamped, with its hash. `
const principlesFor = (stage, role) =>
  `\n\nPRINCIPLES (personal, advisory — OBEY above is canon and always wins): run ` +
  `\`ac principles brief --stage ${stage} --by ${role}\` in ${root} and apply ` +
  `anything it returns — HARD RULES always, the IN SCOPE index at your judgement.`
const CITE =
  `\n\nWhen you are done, run \`ac principles cite <id>… --stage <stage> --by <role>\` for every ` +
  `principle you actually applied (skip if you applied none), and add one line to your summary: ` +
  `\`principles applied: <ids | none>\`.`
const VERIFY_RULES =
  `\n\nPRINCIPLES (hard rules only, personal — never the bar): run ` +
  `\`ac principles brief --stage verify --rules-only --by verifier\` in ${root}. A violation goes ` +
  `in findings[] titled "principle <id>: …" with outsideCriteria:true — it is NEVER grounds to set ` +
  `passed=false or fail any criterion.`
const BAR =
  `\n\nACCEPTANCE BAR (read-only): ${dir}/CRITERIA.md — the pre-registered, goal-derived criteria this ` +
  `phase is verified against. Read it BEFORE you start. Implement the GOAL, not the criterion text: ` +
  `special-casing the literal wording while missing the intent still FAILS. Never edit CRITERIA.md.`
const NOT_CHECKED =
  ` End your summary with the line \`skipped / not checked: <items | none>\` — required, even when it is none.`
const TARGETED_ONLY =
  `Run only the targeted tests (\`ac suite targeted ${phaseSlug} --json\` names them); never run the full ` +
  `suite: it runs once, at milestone close.`

const ask = (prompt, label, phaseTitle, agentType, who, schema) =>
  agent(prompt, { label, phase: phaseTitle, agentType, model: who.model, effort: who.effort, schema })
const mechanical = (prompt, label, phaseTitle, schema) => ask(prompt, label, phaseTitle, 'astro-executor', clerk, schema)

const strings = { type: 'array', items: { type: 'string' } }
const DISCOVER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    criteriaCommitted: { type: 'boolean' },
    planned: { type: 'boolean' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { id: { type: 'string' }, title: { type: 'string' }, done: { type: 'boolean' }, no_commit: { type: 'boolean' } },
        required: ['id', 'title', 'done'],
      },
    },
  },
  required: ['criteriaCommitted', 'planned', 'tasks'],
}
const COMMIT_SCHEMA = { type: 'object', additionalProperties: false, properties: { committed: { type: 'boolean' }, note: { type: 'string' } }, required: ['committed'] }
const BUILD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { tasks: strings, committed: strings, summary: { type: 'string' } },
  required: ['tasks', 'committed'],
}
const AUDIT_SCHEMA = { type: 'object', additionalProperties: false, properties: { tasks: strings, missing: strings, note: { type: 'string' } }, required: ['tasks', 'missing'] }
const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    mode: { type: 'string', enum: ['full', 'targeted', 'refused'] },
    reason: { type: 'string' },
    first: strings,
    floor: strings,
    carry: { type: 'array', items: { type: 'object', additionalProperties: true } },
    why: { type: 'object', additionalProperties: true },
    base: { type: 'object', additionalProperties: true },
    range: { type: 'string' },
    lean: { type: 'object', additionalProperties: true },
  },
  required: ['mode'],
}
const CHEAP_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: { clean: { type: 'boolean' }, unmet: strings, fast: { type: 'object', additionalProperties: true }, note: { type: 'string' } },
  required: ['clean'],
}
const VERIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    passed: { type: 'boolean' },
    criteriaFound: { type: 'boolean' },
    summary: { type: 'string' },
    mode: { type: 'string', enum: ['full', 'targeted'] },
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
          serious: { type: 'boolean' },
          test_strength: { type: 'boolean' },
          suite: { type: 'boolean' },
          mutation: { type: 'object', additionalProperties: true },
        },
        required: ['id', 'passed'],
      },
    },
    findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
  },
  required: ['passed', 'criteriaFound', 'summary'],
}
const RECORD_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    recorded: { type: 'boolean' },
    run: { type: 'integer' },
    passed: { type: 'boolean' },
    failing: strings,
    note: { type: 'string' },
    lean: { type: 'object', additionalProperties: true },
  },
  required: ['recorded'],
}
const CLAIM_SCHEMA = { type: 'object', additionalProperties: true, properties: { claimed: { type: 'boolean' }, note: { type: 'string' } }, required: ['claimed'] }
const REMEDIATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { headBefore: { type: 'string' }, headAfter: { type: 'string' }, summary: { type: 'string' } },
  required: ['headBefore', 'headAfter'],
}

const GATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { ranSuite: { type: 'boolean' }, passed: { type: 'boolean' }, testsRun: { type: 'integer' }, output: { type: 'string' } },
  required: ['ranSuite', 'passed'],
}
const CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    passed: { type: 'boolean' },
    criteria: {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { id: { type: 'string' }, claim: { type: 'string' }, passed: { type: 'boolean' }, command: { type: 'string' }, output: { type: 'string' } },
        required: ['passed'],
      },
    },
    summary: { type: 'string' },
  },
  required: ['passed', 'criteria', 'summary'],
}

const outcome = { phase: phaseSlug, risk, tasks: [], committed: [], skipped: [], stoppedReason: null, verdict: null, check: null, lean: null }
const stop = (reason, extra = {}) => ({ ...outcome, stoppedReason: reason, ...extra })

// ── Discover ────────────────────────────────────────────────────────────────────
phase('Discover')
const found = await mechanical(
  `LEAN DISCOVER for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit anything.\n` +
    `1. criteriaCommitted: true only when \`git log --oneline -1 -- ${dir}/CRITERIA.md\` prints a line.\n` +
    `2. planned: true only when ${dir}/PLAN.md exists.\n` +
    `3. tasks: every task of that PLAN.md (id and title exactly as written; [] when not planned). For each, ` +
    `done=true only when \`git log --oneline --fixed-strings --grep "(phase ${phaseNum} <taskId>)"\` prints a line. ` +
    `Set no_commit:true only for a task the plan declares \`commits: none\`.`,
  'lean:discover', 'Discover', DISCOVER_SCHEMA,
)
if (!found) return stop('no-discovery')
const planTasks = Array.isArray(found.tasks) ? found.tasks : []
const todo = planTasks.filter((t) => !t.done)
outcome.skipped = planTasks.filter((t) => t.done).map((t) => t.id)

// ── Criteria (plan-blind, before the builder plans) ─────────────────────────────
if (risk === 'risky' && !found.criteriaCommitted) {
  phase('Criteria')
  await ask(
    `Author the pre-registered success criteria for phase "${phaseSlug}" (goal: ${goal}).\n` +
      `You are PLAN-BLIND: derive the criteria from the GOAL + CONTEXT + canon ONLY — do NOT read PLAN.md / ` +
      `ACCEPTANCE.md / SPEC.md even if one is present.\n` +
      `Write ${dir}/CRITERIA.md as falsifiable, goal-level/behavioral criteria — each exactly:\n` +
      `  ### C<n> — <one-line observable claim about the finished system>\n` +
      `  - **Observe:** <command to run + expected observable result, OR artifact/behavior to inspect>\n` +
      `  - **Fails if:** <the failure mode that makes it FAIL>\n` +
      `  - **Serious:** no — OR — **Serious:** yes — <privacy | money | data loss | security | main feature>\n` +
      `The Serious line is required on EVERY criterion. Serious means a failure of it would hit privacy, money, ` +
      `data loss, security, or break the main feature; anything else is exactly \`- **Serious:** no\` with nothing ` +
      `after it. When in doubt it is serious. Ban structural/existence checks.\n\n` +
      `RE-REGISTRATION: if CRITERIA.md already exists it is the registered bar — keep every criterion and its ` +
      `id, never drop one silently. Do not commit; the next step commits it.` +
      OBEY,
    'lean:criteria', 'Criteria', 'astro-criteria-author', author,
  )
  const c = await mechanical(
    `Commit the criteria of phase ${phaseSlug} in ${root}. Purely mechanical — do not edit the file.\n` +
      `Run \`git add -- ${dir}/CRITERIA.md\` then \`git commit -m "docs(phase-${phaseNum}): pre-register criteria" -- ` +
      `${dir}/CRITERIA.md\` — that file ALONE, unchanged. Return committed=true only when the commit exists.`,
    'criteria:commit', 'Criteria', COMMIT_SCHEMA,
  )
  // An uncommitted bar is no bar: the labels are read from before the plan.
  if (!c || c.committed !== true) return stop('criteria-not-committed')
}

// ── Build (one builder, one stamped commit per task) ────────────────────────────
// Ids claimed so far; the audit below reads the full list from the plan itself, never from the builder.
let claimed = todo.filter((t) => !t.no_commit).map((t) => t.id)
outcome.tasks = planTasks.map((t) => t.id)
if (!found.planned || todo.length) {
  phase('Build')
  const work = found.planned
    ? `The phase is already planned (${dir}/PLAN.md): do NOT re-plan. Build ONLY these tasks, in dependency ` +
      `order: ${todo.map((t) => `${t.id} (${t.title})`).join(', ')}. The others already have stamped commits.\n`
    : `There is no plan yet. First write ${dir}/PLAN.md (numbered tasks, each with \`id\`, title, one ` +
      `\`- **files:**\` line and depends_on, numbered from the next free id \`ac phase stamps ${phaseSlug}\` prints) ` +
      `and ${dir}/ACCEPTANCE.md (a short user-facing checklist), commit the two with NO task stamp, then build ` +
      `every task in dependency order.\n`
  const built = await ask(
    `You are the ONE builder of phase "${phaseSlug}" (goal: ${goal}) in ${root}. No other agent builds it.\n` +
      work +
      `For EVERY task: test-first where it adds behavior, then ONE atomic commit whose subject ends with ` +
      `\`(phase ${phaseNum} <taskId>)\` — one commit per task, never squash two tasks into one. After each commit ` +
      `check \`git log -1 --format=%s\` ends with the stamp. ${NO_AMEND_PUSHED}\n` +
      `When done, derive committed MECHANICALLY: for each task id run \`git log --oneline --fixed-strings --grep ` +
      `"(phase ${phaseNum} <taskId>)"\` and list the id only when it prints a line. Return tasks=[every task id of ` +
      `the plan you worked from], committed and a short summary.` + NOT_CHECKED + `\n` + TARGETED_ONLY +
      OBEY + (risk === 'risky' ? BAR : '') + principlesFor('execute', 'executor') + CITE + NO_BROAD_STASH,
    'lean:build', 'Build', 'astro-executor', builder, BUILD_SCHEMA,
  )
  if (!found.planned) {
    outcome.tasks = [...new Set([...((built && built.tasks) || []), ...((built && built.committed) || [])])]
    claimed = outcome.tasks
    // A builder that returns nothing leaves no id to prove: that is a failure, never a pass.
    if (!claimed.length) return stop('unstamped')
  }
}
{
  const audit = await mechanical(
    `COMPLETENESS AUDIT for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix anything, do not commit.\n` +
      `1. Read the COMMITTED plan yourself: \`git -C ${root} show HEAD:./.astrocode/phases/${phaseSlug}/PLAN.md\`. ` +
      `Return tasks=[every task id it defines, except a task it declares \`commits: none\`]; [] when it cannot be read.\n` +
      `2. For EACH id in tasks, and each of these claimed ids: ${JSON.stringify(claimed)}, run exactly:\n` +
      `  git log --oneline --fixed-strings --grep "(phase ${phaseNum} <id>)"\n` +
      `The claimed list may be too short: the plan decides. Return missing=[every id whose grep produced NO ` +
      `output]. An id you cannot prove landed belongs in missing[].`,
    'stamp-audit', 'Build', AUDIT_SCHEMA,
  )
  // The plan's own list decides, and a reported gap is never dropped. No list means nothing is proven.
  const planned = (audit && Array.isArray(audit.tasks) && audit.tasks) || []
  const proven = planned.length > 0 && Array.isArray(audit.missing)
  const ids = [...new Set([...claimed, ...planned])]
  const missing = proven ? [...new Set(audit.missing)] : ids
  outcome.tasks = [...new Set([...outcome.tasks, ...planned])]
  outcome.committed = ids.filter((id) => !missing.includes(id) && !outcome.skipped.includes(id))
  if (!proven || missing.length) {
    if (!missing.length) missing.push('any task: the committed PLAN.md could not be read')
    log(`✖ no stamped commit for ${missing.join(', ')} — the phase is not built`)
    return stop('unstamped', { verdict: { passed: false, summary: `FAIL — no (phase ${phaseNum} tK) commit for ${missing.join(', ')}`, criteria: [] } })
  }
}

// ── Small: targeted tests, then one short independent check ─────────────────────
// `check.passed` is always a boolean once either ran: `ac stats` reads it as the phase's verify result.
if (risk === 'small') {
  phase('Verify')
  const gate = await mechanical(
    `TARGETED TEST STEP for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix or edit anything.\n` +
      `Run \`ac suite targeted ${phaseSlug} --json\`. Only when its mode is "targeted", run the command it names and ` +
      `report ranSuite=true, passed (true only if every test passed), testsRun (tests that actually executed) and, ` +
      `on failure, output. In any other mode run NOTHING and report ranSuite=false, passed=true, testsRun=0: ` +
      `never run the full suite.`,
    'testgate', 'Verify', GATE_SCHEMA,
  )
  if (!gate || gate.passed !== true || (gate.ranSuite === true && !(gate.testsRun > 0))) {
    const summary = `targeted tests red${gate && gate.output ? ` — ${String(gate.output).slice(0, 500)}` : gate ? '' : ' — the test step returned nothing'}`
    log(`✖ ${summary}`)
    return stop('tests-red', { check: { passed: false, criteria: [], summary } })
  }
  const v = await ask(
    `SHORT CHECK of phase "${phaseSlug}" (goal: ${goal}) in ${root}. You did not build it.\n` +
      `Pick the TWO or THREE most important observable outcomes of the goal and ${dir}/CONTEXT.md, and check ` +
      `ONLY those, by running or inspecting the thing yourself: assume each fails until you saw it pass, and cite ` +
      `the command and output. Do NOT read PLAN.md, and do not trust commit messages. Run no test suite: the ` +
      `targeted tests already ran. Return passed (true only if every one holds), criteria (exactly those 2 or 3, ` +
      `each with passed, command and output) and a short summary.` + OBEY + VERIFY_RULES,
    'lean:check', 'Verify', 'astro-verifier', checker, CHECK_SCHEMA,
  )
  const criteria = (v && v.criteria) || []
  const passed = !!v && v.passed === true && criteria.length >= 2 && criteria.every((c) => c.passed === true)
  log(passed ? '✓ short check passed' : '✖ short check failed')
  return stop(passed ? 'passed' : 'check-failed', { check: { passed, criteria, summary: (v && v.summary) || 'the short check returned nothing' } })
}

// ── Verify (risky): at most two verifier calls and one remediation per run ──────
const planVerify = () => mechanical(
  `VERDICT PLAN for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit anything. ` +
    `Run exactly this ONE command and return its JSON fields verbatim:\n  ac verdict plan ${phaseSlug} --json\n` +
    `It exits 1 when the plan is \`refused\`: that is a result, return its fields.`,
  'verdict:plan', 'Verify', PLAN_SCHEMA,
)
const usable = (p) => !!p && (p.mode === 'full' || (p.mode === 'targeted' && Array.isArray(p.floor) && !!p.base))
// Nothing was verified: a refusal says the limit is spent and what state the phase was left in.
const unplanned = (p) => {
  if (p && p.mode === 'refused') {
    const lean = p.lean || {}
    const state = lean.state === 'passed' || lean.state === 'open-points' ? lean.state : 'blocked'
    log(`• ${p.reason || 'lean verify limit reached'}`)
    return stop(state, { lean: { ...lean, verifiable: state !== 'blocked' } })
  }
  log('⚠ verdict plan unavailable — nothing was verified')
  return stop('no-plan')
}

// The clerk may drop the long test list. Only ac's own reason means "no tests"; a lost list is read again from ac by
// the verifier itself, never relayed. Same text in execute-phase.mjs.
const LOST_TEST_LIST =
  `The list of the phase's tests did not reach you; that does NOT mean there are none. Run \`ac suite targeted ` +
  `${phaseSlug} --json\` once. When its mode is "targeted", the phase's tests are the command it names: run only that exact ` +
  `command, and only if a criterion's Observe: needs it. Any other mode: run no tests; verify the criteria only.`

const verifyRound = async (plan) => {
  const cheap = await mechanical(
    `CHEAP FIRST PASS for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit anything. ` +
      `Run exactly this ONE command and return its fields verbatim:\n  ac verdict cheap ${phaseSlug} --json\n` +
      `It exits 1 when any check is unmet; that is a result, not an error. Return clean, unmet and fast (omit when absent). ` +
      `If it cannot run (no JSON), return clean=true and put the first stderr line in note.`,
    'verify:cheap', 'Verify', CHEAP_SCHEMA,
  )
  const recheck = plan.mode === 'targeted'
  const seen = (cheap && cheap.unmet) || []
  const red = cheap && cheap.fast && cheap.fast.passed === false
  const tests = (cheap && cheap.fast && cheap.fast.tests) || []
  const command = cheap && cheap.fast && cheap.fast.command
  const v = await ask(
    `Verify phase "${phaseSlug}" of the project at ${root}. The work is committed on the CURRENT branch — ` +
      `verify against HEAD/the working tree.\n\n` +
      (recheck
        ? `THIS IS THE ONE RE-CHECK (lean). The first run is run ${plan.base.run}, commit ${plan.base.commit}; what ` +
          `changed since is \`git diff ${plan.range}\`.\n` +
          `1. Observe exactly the FLOOR, from scratch: ${plan.floor.map((id) => `${id}${plan.why && plan.why[id] ? ` (${plan.why[id]})` : ''}`).join('; ') || 'none'}.\n` +
          `2. Carry these, citing run ${plan.base.run} @ ${plan.base.commit}, status 'carried' and never reported as ` +
          `passed by you: ${(plan.carry || []).map((c) => c.id).join(', ') || 'none'}.\n` +
          `3. Never continue to a run of every criterion, whatever you find. Return mode='targeted'.\n\n`
        : `Observe EVERY criterion; none is carried. Return mode='full'.\n\n`) +
      (seen.length ? `Already observed failing by \`ac verdict cheap\` (report them failed unless your own evidence shows otherwise): ${seen.join(', ')}.\n` : '') +
      (red ? `The targeted tests are RED (${(cheap.fast.failing || []).join(', ')}).\n` : '') +
      `FAST MODE: never run the full suite, for any criterion or structural check. ` +
      (tests.length && command
        ? `The phase's tests are the targeted set ac computed: \`${command}\` over ${tests.join(', ')}. Run only that command, and only if a criterion's Observe: needs it.`
        : cheap && cheap.fast && cheap.fast.reason === 'no linked tests'
        ? `ac found no linked tests, so run no tests; verify the criteria only.`
        : LOST_TEST_LIST) +
      ` A suite criterion is left out of your report: ac carries it to the milestone full check.\n\n` +
      `Your job is to PROVE THE WORK IS WRONG. Check ONLY against the phase goal and ${dir}/CRITERIA.md. Do NOT ` +
      `read PLAN.md or SPEC.md; do NOT trust task summaries or commit messages. For EACH criterion you observe, ` +
      `assume it fails until you ran its Observe: evidence yourself, try its "Fails if:", and cite the command ` +
      `and output. EVERY GAP IN ONE PASS: never stop at the first failing criterion. Set serious=true on a ` +
      `criterion whose failure touches privacy, money, data loss, security or the main feature (you may raise ` +
      `seriousness, never lower it). You can never defer a criterion. A declared setup step is run with ` +
      `\`ac setup run <name>\`. Also confirm the phase's commits are present and no \`worktree-*\` branch holds ` +
      `un-integrated changes.\n\n` +
      `RETURN A STRUCTURED VERDICT: passed, criteriaFound, summary (unmet criterion, command, output, what ` +
      `closes it) and criteria[] with each EXACT C<n> id, passed, status, and the failing command and output.` +
      OBEY + VERIFY_RULES,
    recheck ? 'lean:recheck' : 'lean:verify', 'Verify', 'astro-verifier', checker, VERIFY_SCHEMA,
  )
  if (!v) return { verdict: null, record: null }
  const criteria = []
  for (const c of v.criteria || []) {
    if (c.status === 'carried') {
      // A first verify sends no carry: an unreported criterion is recorded as failed.
      if (recheck) criteria.push({ id: c.id, carried: true })
      continue
    }
    const out = { id: c.id, passed: c.passed === true }
    for (const k of ['command', 'output', 'serious', 'test_strength', 'suite', 'mutation']) if (c[k] !== undefined) out[k] = c[k]
    criteria.push(out)
  }
  // The single-quoted --result argument survives a quote inside the JSON.
  const result = JSON.stringify({ mode: plan.mode, criteria }).replace(/'/g, '\\u0027')
  const record = await mechanical(
    `VERDICT RECORD for phase ${phaseSlug} in ${root}. Purely mechanical — do not fix, judge or edit anything. ` +
      `Run exactly this ONE command:\n  ac verdict record ${phaseSlug} --result '${result}'\n` +
      `When it prints JSON (whatever its exit code), return recorded=true plus run, passed, failing and the whole ` +
      `lean object verbatim. When it prints no JSON, return recorded=false and the first stderr line in note.`,
    'verdict:record', 'Verify', RECORD_SCHEMA,
  )
  return { verdict: v, record }
}

const settle = ({ verdict: v, record }) => {
  outcome.verdict = v
  if (!record || record.recorded !== true) {
    log(`✖ the verdict was not saved${record && record.note ? ` — ${record.note}` : ''}`)
    return 'verdict-not-saved'
  }
  outcome.lean = record.lean || null
  return (record.lean && record.lean.state) || (record.passed ? 'passed' : 'failed')
}

const remediate = async (unmet) => {
  const claim = await mechanical(
    `Claim the phase's single automated remediation. Purely mechanical. In ${root} run exactly:\n` +
      `  ac verdict remediate ${phaseSlug} --json\n` +
      `Return claimed=true only when it exits 0; otherwise claimed=false and the first stderr line in note.`,
    'lean:remediate-claim', 'Verify', CLAIM_SCHEMA,
  )
  if (!claim || claim.claimed !== true) {
    log(`• no remediation${claim && claim.note ? ` — ${claim.note}` : ''}`)
    return 'refused'
  }
  const r = await ask(
    `REMEDIATION for phase ${phaseSlug} in ${root} — the only one this phase gets. Fix ONLY the unmet criteria:\n` +
      `${unmet}\n` +
      `Read \`git rev-parse HEAD\` first (headBefore), fix, make ONE atomic commit whose subject ends with ` +
      `\`(phase ${phaseNum} remediate)\`, then read HEAD again (headAfter). ${TARGETED_ONLY}` + NOT_CHECKED +
      OBEY + BAR + principlesFor('execute', 'executor') + CITE + NO_BROAD_STASH,
    'lean:remediate', 'Verify', 'astro-executor', builder, REMEDIATE_SCHEMA,
  )
  return r && r.headAfter && r.headAfter !== r.headBefore ? 'done' : 'no-progress'
}

const unmetText = (v) => {
  const bad = ((v && v.criteria) || []).filter((c) => c.passed !== true && c.status !== 'carried')
  return bad.length
    ? bad.map((c) => `- ${c.id}${c.command ? `: \`${c.command}\`` : ''}${c.output ? ` → ${String(c.output).slice(0, 1500)}` : ''}`).join('\n')
    : `- read \`ac verdict show ${phaseSlug} --json\` and ${dir}/VERDICT.json for the failing commands; ${(v && v.summary) || ''}`
}

phase('Verify')
let plan = await planVerify()
if (!usable(plan)) return unplanned(plan)
let state = null
// A resumed run whose first verify failed and was never remediated gets its remediation BEFORE the
// re-check, so the re-check is not spent on unchanged code.
let spent = false
if (plan.lean && plan.lean.step === 'recheck' && plan.lean.remediation === 'available' && plan.first && plan.first.length) {
  const r = await remediate(unmetText(null))
  if (r === 'no-progress') return stop('no-progress')
  if (r === 'done') {
    spent = true
    plan = await planVerify()
    if (!usable(plan)) return unplanned(plan)
  }
}
let round = await verifyRound(plan)
state = settle(round)
if (state === 'failed' && !spent && (!plan.lean || plan.lean.step === 'verify')) {
  const r = await remediate(unmetText(round.verdict))
  if (r === 'no-progress') return stop('no-progress')
  if (r === 'done') {
    plan = await planVerify()
    if (!usable(plan)) return unplanned(plan)
    round = await verifyRound(plan)
    state = settle(round)
  }
}
log(`• lean verify: ${state}`)
return stop(state)
