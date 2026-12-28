#!/usr/bin/env node
// `ac` — the astro-code CLI. A thin, atomic state layer; the heavy thinking lives
// in the markdown commands/agents and the Workflow scripts that Claude Code runs.
import process from 'node:process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join, dirname, resolve, relative } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { findRoot, paths } from '../lib/paths.mjs';
import { initPlanning, phaseContextStatus, classifyContext } from '../lib/planning.mjs';
import { profileModels, PROFILE_NAMES, localModelSession, sessionModels } from '../lib/models.mjs';

// A local-model session (lib/models.mjs) cannot serve the configured tiers: every role runs
// on the session's model with no reasoning effort. Applied where the commands READ models
// and reasoning; the stored config is never changed, so leaving the local model restores it.
// A role the project leaves unset falls back to the user's default in ~/.astro/config.json
// (#110), then to the built-in default.
function effectiveConfig(cfg) {
  const s = localModelSession();
  return s.local ? { ...cfg, models: sessionModels(), reasoning: {} } : withUserRoleDefaults(cfg).cfg;
}
// Phase 36 -- the `claude plugin` commands exist only from the floor up, and astro-mods can
// only have been installed on a Claude at or above it; below it (or with none) every mods
// step of install/update/uninstall is silent (ADR-030: an optional integration says nothing
// when its host is absent).
function claudeMeetsModFloor() {
  const cv = claudeVersion();
  return !!(cv.found && cv.version && compareVersions(cv.version, MOD_FLOOR) >= 0);
}
// Phase 42 (ADR-075) -- install/update put the astro-mods plugin in place with every switch off,
// so the plugin's own settings.json keys are written here and `ac mods enable` never edits that
// file. Only a change, a collision or a failure is worth a line; `already` is silent.
// One flapping flag (phase 54, D9) as one stderr line. The flag never changes the verdict; it only
// tells the human whether a pass-then-fail looks like a regression or an inconsistent verifier.
function flappingLine(f) {
  const how = f.files_changed === true ? 'files changed (regression?)'
    : f.files_changed === false ? 'files unchanged (inconsistent verifier?)' : 'file map unknown';
  return `⚠ ${f.id} passed in run ${f.passed_run} @ ${String(f.passed_commit ?? '').slice(0, 7)}, now fails — ${how}${f.criteria_changed ? '; CRITERIA.md changed since' : ''}`;
}

function reportPluginEnsure(results) {
  for (const r of results) {
    if (r.outcome === 'installed') console.log(`✓ astro-mods installed (every mod off) → ${r.dir} [${r.label}]`);
    else if (r.outcome === 'collision') console.error(`⚠ astro-mods not installed in ${r.dir} [${r.label}]: ${r.message}${r.fix ? `\n  fix: ${r.fix}` : ''}`);
    else if (r.outcome === 'failed') console.error(`⚠ astro-mods install failed in ${r.dir} [${r.label}]: ${r.message}`);
  }
}
// #93 — one line for what `agent_tools` in ~/.astro/config.json added, warnings on stderr.
// Guard re-sync outcomes from install/update: only a change (or a failure) is worth a line.
function reportGuards(res) {
  for (const g of (res && res.guards) || []) {
    if (g.outcome === 'added') console.log(`✓ ${g.feature} → ${g.dir} [${g.label}]`);
    else if (g.outcome === 'removed') console.log(`✓ ${g.feature} removed → ${g.dir} [${g.label}]`);
    else if (g.outcome === 'failed') console.error(`⚠ ${g.feature}: ${g.dir} — ${g.error}`);
  }
}

// One `ac mods status` line for an enforcement row of a hook feature.
function enforcementLine(r) {
  // A row that is enforced says what it answers: `asks` (Claude Code) or `denies`.
  const says = r.verdict ? { ask: 'asks', deny: 'denies' }[r.verdict] || r.verdict : '';
  if (r.host === 'cursor') {
    const word = {
      enforced: `enforced (native preToolUse${says ? `, ${says}` : ''})`,
      'via-claude-import': `via Claude Code import${says ? `, ${says}` : ''}`,
    }[r.state] || 'not enforced on Cursor';
    return `cursor ${r.dir}: ${word}`;
  }
  const word = { enforced: `enforced${says ? ` (${says})` : ''}`, missing: 'missing — run ac install', broken: 'broken — run ac install', unreadable: 'unreadable', 'no-dir': 'no config dir' }[r.state] || r.state;
  return `claude ${r.dir} [${r.label}]: ${word}`;
}

function reportAgentTools(res) {
  const at = res && res.agentTools;
  if (!at) return;
  for (const w of at.warnings) console.error(`⚠ ${w}`);
  if (at.extended.length) console.log(`✓ agent tools from ~/.astro/config.json: ${at.extended.length} agent(s) extended (${at.extended.join(', ')})`);
  // A self-hosted config dir reads agents/ straight from the source checkout, not from
  // ~/.astro/code — the merged copies never reach it, and that must not be silent.
  if (at.extended.length) {
    for (const t of (res.targets || []).filter((x) => x.selfHosted)) {
      console.log(`  • ${t.dir} reads the agents from the source checkout itself — agent_tools does not apply there`);
    }
  }
}
// P9 (phase 35) — a host's `registerHooks` returns either the old boolean (Claude/Codex,
// unchanged) or a report object (a copy-mode host like Cursor): which branch it took, so
// `ac install`/`ac update` can say so instead of a blanket "update banner+statusline".
function hooksPhrase(hooks) {
  if (hooks && typeof hooks === 'object') {
    if (hooks.branch === 'native') return `hooks: native (${(hooks.events || []).join(', ')}) + statusline`;
    if (hooks.branch === 'import') return 'hooks: via Claude Code import — Cursor runs the Claude Code hooks';
    return `⚠ hooks not wired — ${hooks.reason}`;
  }
  return hooks ? 'update banner+statusline' : '';
}
// Every Claude hook event the native branch couldn't map (P7's `mapHookEvents`) gets its
// own line — a future Claude-only hook can never silently go unaccounted for on Cursor.
function reportHookSkips(t) {
  for (const ev of (t.hooks && typeof t.hooks === 'object' && t.hooks.skipped) || []) {
    console.log(`⚠ ${t.hostLabel || t.label}: no equivalent for Claude hook ${ev} — skipped`);
  }
}
function noteLocalModel() {
  const s = localModelSession();
  if (s.local) console.error(`• local model (${s.why}) — every agent runs on the session's model, no reasoning effort`);
}
import { profileReasoning, REASONING_LEVELS, validateReasoning } from '../lib/reasoning.mjs';
import { loadState, updateState } from '../lib/state.mjs';
import { checkCitation } from '../lib/util.mjs';
import { loadRoadmap, addPhase, renderRoadmap, setMilestone, findPhase, setPhaseStatus, rejectPhase, setPhaseEffort, setPhaseNote, setPhaseMilestone, isPhasePlanned, claimLeanRemediation, addLeanReopen, setPhaseRisk, proposePhaseRisk } from '../lib/roadmap.mjs';
import { resolveEffort, DEFAULT_EFFORT } from '../lib/effort.mjs';
import { gitIdentity, git, isRepo } from '../lib/git.mjs';
import { claim, readRegistry, registryBranch, markComplete, findNameMatches, initRegistry, claimFix, markFixComplete, repointPhaseClaim, claimDrift, activateMilestone, milestoneClaims, waitingMilestones, renameMilestone } from '../lib/registry.mjs';
import { addFix, acceptFix, setFixStatus, resolveFix, openFixes, loadFixes, deferredFixes, leanFixes, dropFix, FIX_STATUSES } from '../lib/fixes.mjs';
import { riskOf, validateRisk } from '../lib/lean.mjs';
import { deferCriteria } from '../lib/defer.mjs';
import { runCheapPass } from '../lib/cheappass.mjs';
import { runSetup, listSetup } from '../lib/setupcache.mjs';
import {
  addDebt, openDebt, findDebt, payDebt, dropDebt, dismissDebt, closeDebtFor, staleDebt, missingFileDebt, harvestDebt, setDebtNote,
  debtAgeDays, debtScore, loadDebt, DEBT_COSTS, STALE_DAYS,
} from '../lib/debt.mjs';
import {
  addBacklog, openBacklog, loadBacklog, findBacklog, backlogAgeDays, linkBacklog,
  closeBacklogFor, reopenBacklogFor, markPromoted, archiveBacklog, declinedMatches,
  promotionContext, ARCHIVE_KINDS, BACKLOG_STALE_DAYS,
  setBacklogNote, byCapture,
} from '../lib/backlog.mjs';
import { runFixturesCheck } from '../lib/fixtures.mjs';
import { loadConfig, updateConfig, withUserRoleDefaults, setUserRoleDefaults, leanMode } from '../lib/config.mjs';
import {
  canonText, loadCanon, addDecision, canonPull, canonPush, canonDedupe,
  supersedeDecision, retireDecision, amendDecision, canonCheck, canonStats, canonDrift,
  appendConvention,
} from '../lib/canon.mjs';
import { inForceText } from '../lib/decisions.mjs';
import { backfillAdr } from '../lib/adrbackfill.mjs';
import { renumberDecision } from '../lib/adrrenumber.mjs';
import { reconcileRegistry } from '../lib/reconcile.mjs';
import { renderReconcile } from '../lib/reconcileview.mjs';
import { stampedTaskIds, planIdCollisions } from '../lib/stamps.mjs';
import { completeMilestone, belongsToMilestone, plannedMilestones } from '../lib/milestone.mjs';
import { recordSurprise } from '../lib/surprises.mjs';
import { planReverify, recordVerdict, verifiedGate, carriedOf, readVerdict, verdictFile, leanOf, leanCounts } from '../lib/verdict.mjs';
import { pendingPhases, milestonePhases, fullCheckGate, runFullCheck } from '../lib/fullcheck.mjs';
import { repairFix, repairReport } from '../lib/repair.mjs';
import { VERDICTS_FILE, readHistory } from '../lib/verdicthistory.mjs';
import { runSuite, reusableReceipt, suiteSpeed } from '../lib/receipts.mjs';
import { testGatePlan } from '../lib/targeted.mjs';
import { runMutate, checkMutate, setupFor, dismissTool } from '../lib/mutate.mjs';
import { planCalibration, runCalibration, renderSummary, renderBill, parseCalibrateFlags, publicDefect, CALIBRATE_USAGE } from '../lib/calibrate.mjs';
import { recordJudgements } from '../lib/survivors.mjs';
import { REMINDER as MUTATE_REMINDER } from '../lib/mutnotice.mjs';
import { milestoneHarvest } from '../lib/harvest.mjs';
import { flowInit, flowBranch, flowPR, flowRelease, flowTag, flowHotfixStart, flowHotfixFinish, pendingNotes } from '../lib/flow.mjs';
import { flowLink, flowUnlink, autoTie } from '../lib/flowlink.mjs';
import { readUserAliases, addUserAlias, removeUserAlias, gitOwner } from '../lib/identity.mjs';
import { installClaude, uninstallClaude, installStatusline, baseConfigDir, ASTRO_HOME, refreshAgents, agentNames, republishHost, pinPluginCaches } from '../lib/install.mjs';
// Imported directly (not via getHost) for the model-mapping helpers, which are not part of the host contract.
import opencodeHost, { resolveRoleModels, setOpencodeModel, TIERS as OPENCODE_TIERS, ROLES as OPENCODE_ROLES } from '../lib/hosts/opencode.mjs';
import { readAgentTools, updateAgentTools } from '../lib/agenttools.mjs';
import { GAUGES, GAUGE_MODES, readGaugeModes, setGaugeMode, statuslineDedupe, setStatuslineDedupe } from '../lib/statuslinegauges.mjs';
import { applyTune, undoTune, tuneTarget, UNTUNABLE } from '../lib/tune.mjs';
import { collectStats } from '../lib/stats.mjs';
import { writeAgentsMd } from '../lib/agentsmd.mjs';
import { renderLogo, wantColor, TAGLINE } from '../hooks/_astro-brand.mjs';
import {
  principlesDir, loadPrinciples, resolvePrinciple, addPrinciple, proposePrinciple,
  acceptPrinciple, rejectPrinciple, retirePrinciple, supersedePrinciple, amendPrinciple,
  recordPromotion, recordSighting, matchPrinciple, reopenPrinciple, mergePrinciple,
} from '../lib/principles.mjs';
import { indexLine } from '../lib/principlemd.mjs';
import { buildReviewQueue } from '../lib/principlematch.mjs';
import { editText } from '../lib/editor.mjs';
import { syncPrinciples, openConflicts, getRemote, setRemote, resolveConflict } from '../lib/principlesync.mjs';
import { STAGE_WORK } from '../lib/principlebrief.mjs';
import { shortlist, askStore, cite, usageReview, clashesFor, projectContext } from '../lib/retrieval.mjs';
import { sweep, advanceSweep } from '../lib/mine.mjs';
import { findAstroRoot, ACTIVITY_TTL_SECONDS } from '../hooks/_astro-ctx.mjs';
import { statusJson } from '../lib/nextstep.mjs';
import {
  connect as fleetConnect, disconnect as fleetDisconnect, setPaused as fleetSetPaused,
  setColor as fleetSetColor, status as fleetStatus,
} from '../lib/fleet.mjs';
import { reportOutcome } from '../hooks/_astro-fleet.mjs';
import { configTargets, grantPath } from '../lib/hosts/claude.mjs';
import { runDoctor, renderDoctor } from '../lib/doctor.mjs';
import { briefSectionFeed } from '../lib/modfeed.mjs';
import { FEATURES, MOD_FLOOR, readMods, modsStatus, enableMod, disableMod, claudeVersion, compareVersions, ensurePlugin, updatePlugin, removePlugin } from '../lib/mods.mjs';

function parseArgs(args) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    // Phase 44 — a value that itself starts with `--` (a typed prompt, say) is passed as
    // `--key=value`, and a positional as one after a bare `--`, so neither is read as a flag.
    if (a === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 2) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = args[i + 1] != null && !args[i + 1].startsWith('--') ? args[++i] : true;
      flags[key] = val;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

const die = (msg) => {
  console.error(`✖ ${msg}`);
  process.exit(1);
};

// Phase 58 — the automatic tie: best effort, one line on stderr (or none), never a change to stdout or the
// exit code, because callers compare a command's stdout exactly. See lib/flowlink.mjs autoTie.
const autoTieNote = (root, n) => {
  const { line } = autoTie(root, n);
  if (line) console.error(line);
};

// Every refusal `addDecision` can return, as one die — shared by `decision add` and `principles promote`.
// ADR-053 (D4/D5) — a genuine collision refuses the add outright; nothing is renumbered. ADR-087 — in a
// project with an ADR folder an unreachable registry or an ambiguous folder refuses too: a number guessed
// locally is the collision this prevents.
function dieOnRefusedAdd(res) {
  if (res.ok !== false) return;
  if (res.refused === 'registry-unreachable') die(res.error);
  if (res.refused === 'adr-ambiguous') die(`${res.error}. Fix: ${res.fix}`);
  if (res.refused === 'decision-collision') {
    const lines = res.collisions.map((c) =>
      c.kind === 'edited-published'
        ? `${c.id} was edited locally after publishing — local: "${c.localTitle}", registry: "${c.remoteTitle}". ` +
          `Record a NEW decision that supersedes it instead of editing the published one.`
        : `${c.id} collides — local: "${c.localTitle}", registry: "${c.remoteTitle}". ` +
          `Nothing was changed; record a new decision that supersedes one of them.`,
    );
    die(`refused — ${lines.join(' ')}`);
  }
}
const adrLine = (adr) => `✓ wrote ${adr.file} (ADR folder ${adr.dir}, ${adr.source})`;

// Unknown flags used to parse into `flags` and then be silently discarded, so a typo
// — or an invented flag like `--dry-run` — degraded to the DEFAULT behavior with no
// warning at all. For verbs that publish to the shared registry branch or close out a
// phase, that makes the safest-SOUNDING invocation the most dangerous one: someone
// reaching for `ac canon push --dry-run` published to the whole team's branch.
//
// Enforced per-verb rather than globally: these are the commands with shared or
// hard-to-reverse side effects, where being wrong is expensive. A stray flag on a
// read-only verb (`ac status --verbose`) stays harmless, so it stays permitted —
// blanket enforcement would break existing invocations for no safety gain.
const ALLOWED_FLAGS = {
  // Phase 61 — the lean human exit and the single remediation claim; a typo'd flag must not reopen a phase.
  'verdict reopen': ['reason', 'by'],
  'verdict remediate': ['json'],
  // Phase 50 — read-only report; a typo'd flag must not silently print the human form.
  doctor: ['json'],
  // ADR-053 (D1) — `--force` is the only way past a refused pull other than
  // publishing first (`ac canon push`); a typo'd flag must not silently degrade
  // into "took the registry's copy" (ADR-029).
  'canon pull': ['force'],
  // Phase 36 — flipping a switch writes ~/.astro/config.json and may install a plugin into every
  // Claude profile; `status` is read-only and stays unguarded.
  'mods enable': ['json'],
  'mods disable': ['json'],
  // Phase 42 -- the read-only feed the brief-section mod consumes; `--json` is accepted because
  // every `mods` verb takes it, the output is JSON regardless.
  'mods feed': ['json', 'position'],
  'canon push': ['dry-run'],
  'canon dedupe': [],
  'decision add': ['why', 'rejected'],
  // ADR-087 — backfill is a dry run unless `--apply`; renumber writes unless `--dry-run`
  'decision backfill': ['apply'],
  'decision renumber': ['dry-run'],
  // #36/#35 — these revise a published decision on the shared branch; a typo must not
  // degrade into the wrong revision
  'decision supersede': ['by', 'reason'],
  'decision retire': ['reason'],
  'decision amend': ['reason', 'why', 'rejected', 'body-file'],
  'decision list': ['all'],
  'canon check': [],
  'canon stats': [],
  'registry init': ['force'],
  // Phase 60 — a dry run unless `--apply`: a typo'd flag (`--dry-run`, `--abandon-fixes`) must not be
  // dropped while the rest of the line goes on to write the shared registry.
  'registry reconcile': ['apply', 'json', 'abandon', 'retire', 'abandon-fix', 'reason', 'renumber-adr'],
  // ADR-074 — `witnessed` is the optional witness mod TELLING ac what it saw; ac never detects.
  // ADR-081 — `evidence` is a CITATION of a decision made elsewhere, stored beside the record; it never signs.
  'phase accept': ['by', 'force', 'agent', 'witnessed', 'evidence'],
  'phase show': ['json'],
  // Phase 61 — a typo'd `--agent` must never fall through to the human-confirmed write.
  'phase risk': ['by', 'agent'],
  // Phase 45 (ADR-079) — `--force` is the escape from the full-verdict gate, mirroring
  // `phase accept`; a typo'd flag must not silently verify without the gate's say.
  'phase verify': ['force'],
  // `--full` forces a full re-verify; a typo (`--fulll`) must not degrade into a narrowed run.
  // Phase 54 (D6) — `--broad-files` is the verifier's broad claim, checked in code; a typo'd name must not
  // silently plan without the claim.
  'verdict plan': ['full', 'json', 'broad-files'],
  'verdict cheap': ['json'],
  // Phase 54 (D8) — a typo'd `--commit` must not silently build (and cache) HEAD instead of the commit asked for.
  'setup run': ['commit', 'json'],
  'setup list': ['json'],
  // `--result` is the verifier's checked criteria; a typo must not record an empty verdict.
  'verdict record': ['result'],
  // Phase 54 (D9) — read-only history and the latest verdict; a typo'd flag must not print the wrong form.
  'verdict history': ['json'],
  'verdict show': ['json'],
  // Phase 54 (ADR-090) — deferral is a human act: only `--by` (who) is accepted, and `--agent` is
  // refused outright with the reason rather than as an unknown flag.
  'verdict defer': ['by'],
  // Phase 52 (D6) — a typo'd `--command` must not run, or reuse a receipt for, the wrong command.
  'suite run': ['command', 'json'],
  'suite receipt': ['command', 'json'],
  // Phase 59 — what the healed-wave test gate runs (read-only); a typo'd flag must not print the wrong plan.
  'suite targeted': ['json'],
  // Phase 47 (ADR-083) — a typo'd flag must not degrade `--check` into a real run, or a
  // `setup` into a write the user did not ask for.
  // Phase 51 — spends money: a typo'd flag (`--run 5`) must not fall back to the default and bill it.
  'verify calibrate': ['defects', 'runs', 'seed', 'budget', 'yes', 'json'],
  'mutate': ['check', 'json', 'survivors'],
  'mutate setup': ['json'],
  'mutate dismiss': ['json'],
  // Phase 49 — a typo'd flag must not turn a judgement into a write nobody asked for.
  'mutate judge': ['equivalent', 'test-gap', 'json'],
  // Phase 23 (P2) — a stand-in agent rejects on the human's behalf; `agent` is the
  // declared signer, mirroring `phase accept --agent` (ADR-033, now symmetric).
  'phase reject': ['reason', 'agent', 'witnessed', 'evidence'],
  // Phase 23 (P3) — execute calls this unconditionally; a typo'd flag must not
  // silently drop the very signal the milestone sweep exists to catch.
  'phase surprise': ['healed', 'remediation-cycles', 'stopped-reason', 'note'],
  'fix accept': ['by', 'agent', 'witnessed', 'evidence'],
  // Phase 46 — `--all` lists accepted fixes too; a typo'd flag must not silently list the open ones only.
  'fix list': ['json', 'all'],
  // Phase 61 — dropping an open point is a human exit; a typo'd flag must not slip past it.
  'fix drop': ['reason', 'by'],
  // `drop` is the one debt verb that removes something from the list on a human's
  // say-so, so a typo'd flag must not degrade into "dropped with no reason".
  'debt drop': ['reason'],
  'debt note': ['append', 'replace'],
  'debt dismiss': ['reason'],
  'debt pay': ['as', 'milestone'],
  // Harvest writes to the register, so a typo'd flag must not silently run a plain harvest.
  'debt harvest': ['json'],
  // A typo'd `--phase` must not silently degrade into "checked the wrong phase".
  'fixtures check': ['phase'],
  'backlog add': ['note'],
  'backlog link': ['phase'],
  'backlog archive': ['kind', 'reason'],
  'backlog promote': ['milestone'],
  // #37 — `--planned` declares without activating; `--number` is the guarded repair
  'milestone new': ['name', 'vision', 'planned', 'number'],
  'milestone activate': [],
  'milestone rename': [],
  'agent-tools': ['json'],
  'opencode models': ['json', 'fast'],
  'opencode map': [],
  'opencode set': [],
  'opencode unset': [],
  'agent-tools add': [],
  'agent-tools remove': [],
  'agent-tools clear': [],
  // #63 — the text is an argument, not a flag: `--note` (what `backlog add` takes) used to
  // be ignored here and the call read the note instead of writing it.
  'backlog note': ['append', 'replace'],
  // #106 — a plain write that would drop an existing note is refused; these say what to do.
  'phase note': ['append', 'replace'],
  'milestone complete': ['force'],
  // ADR-094 — the milestone full check and the bounded repair of the fixes it opened.
  'milestone verify': ['json'],
  'milestone repair': ['json'],
  // Phase 23 (P5) — read-only, but still allowlisted: a typo'd flag on the sweep's
  // own read must not silently degrade into the human-readable form when `--json`
  // was intended (or vice versa).
  'milestone harvest': ['json'],
  // `tune` writes a settings.json that grants permissions, so a typo'd flag must be
  // refused rather than silently applying the tuning (#14).
  'tune': ['user', 'undo'],
  // Phase 22 (D3/D7, P10) — the personal principle store. Every verb gets an entry now
  // (including `promote`/`remote`/`resolve`, implemented in t13) so a typo on any of
  // them is refused from day one, and t13 only has to add code, never a flag list.
  'principles add': ['kind', 'strength', 'why', 'stack', 'files', 'work', 'propose', 'from-session', 'from-project', 'from-ref', 'excerpt'],
  'principles list': ['proposed', 'accepted', 'rejected', 'all', 'json', 'usage', 'no-sync'],
  'principles show': ['json', 'no-sync'],
  'principles accept': ['edit', 'statement', 'why'],
  'principles reject': ['reason'],
  'principles retire': ['reason'],
  'principles supersede': ['by'],
  'principles amend': ['reason', 'statement', 'why', 'kind', 'strength', 'stack', 'files', 'work', 'edit'],
  'principles promote': ['as'],
  'principles remote': [],
  'principles resolve': ['take'],
  // Phase 24 (P6) — the review workflow.
  'principles match': ['json'],
  'principles sight': ['from-session', 'from-project', 'from-ref', 'excerpt'],
  'principles reopen': ['reason'],
  'principles merge': ['into'],
  // Phase 25 (P1) — retrieval never runs `principlesSync` (hot path of every agent
  // task and session start), so its flags are read-only knobs only.
  'principles brief': ['stage', 'work', 'files', 'rules-only', 'by', 'json', 'part'],
  'principles ask': ['stage', 'by', 'json'],
  'principles cite': ['stage', 'by'],
  // The fleet connector writes a credential and user-level hooks; a typo'd flag must
  // not silently connect with the default colour or without --hide-names.
  'fleet connect': ['token', 'color', 'name', 'hide-names'],
  'fleet status': ['json'],
  'fleet pause': [],
  'fleet resume': [],
  'fleet disconnect': [],
  'fleet color': [],
  'fleet hook': [],
  // Phase 26 (P1) — the transcript sweep. Read-only towards the watermark unless
  // --advance is given; a typo'd flag must not silently degrade into the wrong scope.
  'principles mine': ['all', 'project', 'rescan', 'json', 'advance', 'keep'],
};

function checkFlags(key, flags) {
  const allowed = ALLOWED_FLAGS[key];
  if (!allowed) return;
  const unknown = Object.keys(flags).filter((f) => !allowed.includes(f));
  if (!unknown.length) return;
  const got = unknown.map((f) => `--${f}`).join(', ');
  const ok = allowed.length ? `accepted: ${allowed.map((f) => `--${f}`).join(', ')}` : 'this command takes no flags';
  die(`unknown flag${unknown.length > 1 ? 's' : ''} for \`ac ${key}\`: ${got} (${ok})`);
}
// ADR-074 — `--witnessed <evidence>` is what the optional witness mod saw, passed on to the
// record. ac never detects it: the allowlist is the only thing it knows, and the flag
// contradicts `--agent` (an agent signed vs a human typed the gate command), so the pair is
// refused BEFORE any state is read or written. Presence is `!== undefined` (the phase-23 rule),
// so a bare `--agent` still counts as declared.
const EVIDENCE = Object.freeze(['composer']);
function witnessedEvidence(flags) {
  if (flags.witnessed === undefined) return undefined;
  if (flags.agent !== undefined) {
    die('--witnessed and --agent contradict each other: --witnessed says a human typed the gate command, --agent says an agent signed (ADR-074)');
  }
  if (!EVIDENCE.includes(flags.witnessed)) {
    die(`--witnessed takes one value, ${EVIDENCE.join(' | ')} (got ${flags.witnessed === true ? 'nothing' : flags.witnessed})`);
  }
  return flags.witnessed;
}
const WITNESSED_NOTE = ' (witnessed: typed at the composer)';

// ASTRO_SIGNER_AGENT=<name> in the environment declares the agent signer when the call itself names
// neither --agent nor --witnessed. The witness mod exports it in front of a gate call it cannot read
// fully (a shell -c string, a variable verb), so every nested ac inherits it however the command is
// quoted (phase 46, C10). It can only make a signer an agent, never a human.
// ASTRO_WITNESS_DROP=1 does the same for a forged claim: witness exports it in front of a call it cannot
// read that mentions --witnessed, which witness itself never adds there, so ac ignores the flag however
// it was quoted (phase 46, C9). It can only remove a witnessed claim, never add one.
function signerFromEnv(flags) {
  if (process.env.ASTRO_WITNESS_DROP === '1') delete flags.witnessed;
  const name = typeof process.env.ASTRO_SIGNER_AGENT === 'string' ? process.env.ASTRO_SIGNER_AGENT.trim() : '';
  if (name && flags.agent === undefined && flags.witnessed === undefined) flags.agent = name;
}
// ADR-081 — `--evidence "<id or URL>"` cites a decision made elsewhere. The rule (one line, at most
// 200 characters) lives in lib/util.mjs `checkCitation`; this only turns its throw into a `die`, and
// runs BEFORE any write. A citation is stored beside the record and never touches who signed.
function citedEvidence(flags) {
  if (flags.evidence === undefined) return undefined;
  try { return checkCitation(flags.evidence); } catch (e) { return die(e.message); }
}
const CITES_NOTE = (v) => (v !== undefined ? ` (cites: ${v})` : '');
// #106 — `ac phase note` / `ac backlog note` text and write mode. The flags are booleans,
// but the parser hands a flag the next word as its value, so `--append "<text>"` and
// `"<text>" --append` must both read the same.
function noteWrite(pos, flags) {
  const text = [...pos.slice(2), ...['append', 'replace'].map((f) => flags[f]).filter((v) => typeof v === 'string')].join(' ');
  return { text, write: pos.length > 2 || text !== '' || flags.append !== undefined || flags.replace !== undefined,
    opts: { append: flags.append !== undefined, replace: flags.replace !== undefined } };
}
// #37 — work may only be put into a milestone the registry knows: planned or active. An
// unclaimed number is how a phase used to reference a milestone nobody had reserved (#32's
// add case), and a closed one is finished. With no shared registry there is nothing to
// check against, as before.
function checkMilestoneTarget(r, n) {
  const reg = readRegistry(r);
  if (reg.unreachable) die(`cannot reach the registry to check milestone ${n} — nothing was changed`);
  if (!reg.available || !reg.registry.claims.length) return;
  const c = milestoneClaims(reg.registry).get(n);
  if (!c) {
    die(`milestone ${n} is not claimed — declare it first: \`ac milestone new --planned --name "…"\` ` +
      `(or \`--number ${n}\` if phases on the roadmap already reference it)`);
  }
  if (c.status === 'complete') die(`milestone ${n} is closed — pick a planned or active milestone`);
}

const root = () => findRoot() || die('no .astrocode/ found — run `ac init` first');
const json = (obj) => console.log(JSON.stringify(obj, null, 2));
// Phase 61: `C3 → <fix>, C4 → <fix>`, one spelling for every surface that names open points.
const openPointList = (points) => points.map((o) => `${o.id} → ${o.fix_id}`).join(', ');
// Empty in a plain project, so every line and key built from it is absent there.
const openPointsOf = (r, slug) => (leanMode(r) ? leanFixes(r, { phases: [slug] }).map((f) => ({ id: f.lean_from.criterion, fix_id: f.id })) : []);
// The extra keys `ac phase show` prints for a lean project.
function leanShow(r, ph) {
  const l = leanOf(r, ph.slug);
  const points = leanFixes(r, { phases: [ph.slug] }).map((f) => ({ id: f.id, criterion: f.lean_from.criterion, title: f.title, status: f.status }));
  return {
    risk: riskOf(ph),
    ...(ph.risk_kind === 'human' ? { risk_confirmed: { level: ph.risk, by: ph.risk_by, at: ph.risk_at } } : {}),
    ...(l ? { lean: { runs: l.runs, limit: l.limit, state: l.state, blocking: l.blocking, ...(l.state === 'blocked' ? { waits_for: 'human' } : {}) } } : {}),
    ...(points.length ? { open_points: points } : {}),
  };
}

// Phase 22 (P10) — `parseArgs` keeps only the LAST value of a repeated flag, so
// `--stack a --stack b` would otherwise lose `a`. `--stack`/`--files`/`--work` are
// documented as repeatable, so this scans the raw `tail` itself instead — `parseArgs`
// stays untouched (it is shared by every other verb in this file).
function flagValues(rawTail, name) {
  const out = [];
  for (let i = 0; i < rawTail.length; i++) {
    if (rawTail[i] === `--${name}`) {
      const v = rawTail[i + 1];
      if (v !== undefined && !v.startsWith('--')) out.push(v);
    }
  }
  return out;
}

// Phase 60 — the list flags of `registry reconcile`, read from the raw `tail` for the same reason as
// `flagValues` (`parseArgs` keeps only the last of a repeated flag) and in BOTH forms, `--flag value` and
// `--flag=value`. Unlike `flagValues` it does not skip a flag that has no value: it reports it, because a
// bare `--abandon` silently dropped would turn a reviewed list into a different one. `{ values, bare }`.
function flagList(rawTail, name) {
  const values = [];
  let bare = false;
  for (let i = 0; i < rawTail.length; i++) {
    const a = rawTail[i];
    if (a === `--${name}`) {
      const v = rawTail[i + 1];
      if (v === undefined || v.startsWith('--')) bare = true;
      else { values.push(v); i++; }
    } else if (a.startsWith(`--${name}=`)) {
      const v = a.slice(name.length + 3);
      if (v === '') bare = true; else values.push(v);
    }
  }
  return { values, bare };
}

// Phase 60 — every check on the arguments of `ac registry reconcile`, BEFORE the registry is read: a
// mistyped list must die here, never half-apply (ADR-029). Returns the `named` and `renumber` inputs.
function reconcileArgs(rawTail, flags, pos) {
  checkFlags('registry reconcile', flags);
  if (pos.length > 1) die(`unexpected argument "${pos[1]}" — usage: ac registry reconcile [--apply] [--json] [--abandon <n,…>] [--retire <n,…>] [--abandon-fix <id,…>] [--reason "…"] [--renumber-adr <file|id>]…`);
  for (const f of ['apply', 'json']) {
    if (flags[f] !== undefined && flags[f] !== true) die(`--${f} takes no value (got "${flags[f]}") — it would swallow the next word`);
  }
  const list = (name, split) => {
    const { values, bare } = flagList(rawTail, name);
    if (bare) die(`--${name} needs a value`);
    return split ? values.flatMap((v) => v.split(',')) : values;
  };
  const numbers = (name) => list(name, true).map((v) => {
    if (!/^\d+$/.test(v)) die(`--${name} takes phase numbers, comma separated (got "${v}")`);
    return Number(v);
  });
  const abandon = numbers('abandon');
  const retire = numbers('retire');
  const abandonFix = list('abandon-fix', true).map((v) => v.trim());
  if (abandonFix.some((v) => !v)) die('--abandon-fix needs fix ids, comma separated (got an empty one)');
  const renumber = list('renumber-adr', false);
  let reason;
  if (flags.reason !== undefined) {
    if (typeof flags.reason !== 'string' || !flags.reason.trim()) die('--reason needs text');
    if (!abandon.length && !abandonFix.length) die('--reason goes with --abandon or --abandon-fix (it is recorded on what is abandoned)');
    reason = flags.reason.trim();
  }
  return { named: { abandon, retire, abandonFix, ...(reason ? { reason } : {}) }, renumber };
}

// Phase 22 (P10) — none of these principles flags ever take a value, but `parseArgs`
// still greedily swallows the next token as one whenever it doesn't start with `--`
// (e.g. `ac principles add --propose "statement"`). Left alone, the statement silently
// vanishes from the positionals. Detected and repaired once, right where `pos`/`flags`
// are read for this command, rather than teaching `parseArgs` about individual verbs.
const PRINCIPLES_BOOLEAN_FLAGS = ['propose', 'edit', 'all', 'proposed', 'accepted', 'rejected', 'json', 'rules-only', 'usage', 'rescan', 'no-sync'];
function fixPrinciplesBooleanFlags(flags, pos) {
  for (const key of PRINCIPLES_BOOLEAN_FLAGS) {
    if (typeof flags[key] === 'string') {
      pos.push(flags[key]);
      flags[key] = true;
    }
  }
}

// Phase 22 (P12) — sync reporting shared by every `ac principles` verb: silent on a
// clean or local-only sync, one line when something arrived, one advisory when the
// remote could not be reached. Exit code is never affected by any of this.
// A verb syncs before and after its write; an unreachable remote is reported ONCE.
let principlesUnreachableReported = false;
function reportPrinciplesSync(res) {
  if (res.pulled?.length) console.log(`• principles: pulled ${res.pulled.length} change(s)`);
  if (res.state === 'unreachable' && !principlesUnreachableReported) {
    principlesUnreachableReported = true;
    console.log('⚠ principles remote unreachable — kept locally, will sync on the next command');
  }
  if (res.state === 'diverged') {
    console.log(
      '⚠ principles store could not merge with the remote — local history diverged in a shape ' +
        'this machine could not reconcile automatically; nothing was pushed (git status in ' +
        'the store directory to resolve by hand)',
    );
  }
}

// `syncPrinciples` acquires its lock by `mkdirSync`-ing `<dir>/.lock` with no parent
// creation, so it throws on a store dir that has never been written to yet. Readers
// must never create that dir (C16), so a verb that runs before anything has ever been
// written skips the sync outright — nothing to pull from a store that does not exist.
async function principlesSync(dir) {
  if (!existsSync(dir)) return { state: 'local', pulled: [], pushed: false, conflicts: [] };
  const res = await syncPrinciples(dir);
  reportPrinciplesSync(res);
  return res;
}

// Phase 22 (P12) — surfaced on EVERY command while a conflict stays open, on both
// machines, until `ac principles resolve` (t13) clears it.
function reportPrinciplesConflicts(dir) {
  for (const c of openConflicts(dir)) {
    const where =
      c.mine === 'entry' ? `this machine's version is in the entry; the other is in ${c.file}`
        : c.mine === 'copy' ? `the entry holds the OTHER machine's version; this machine's is in ${c.file}`
          : `two versions, neither made on this machine: the entry and ${c.file}`;
    const how = c.mine === 'unknown'
      ? `ac principles resolve ${c.id} --take entry|copy`
      : `ac principles resolve ${c.id} keeps yours, --take theirs keeps the other`;
    console.log(`⚠ conflict on ${c.id} — ${where} (${how})`);
  }
}

// Phase 22 (P8) — `editText` hands back the whole edited file with `#` lines already
// stripped; the first non-empty line is the statement, everything after it (trimmed)
// is the why. Shared by `accept --edit` and `amend --edit`.
function parseEditedPrinciple(text) {
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++;
  const statement = (lines[i] || '').trim();
  const why = lines.slice(i + 1).join('\n').trim();
  return { statement, why };
}

// Warn about other developers' claims with the same / similar name.
function warnNameMatches(matches, me) {
  const others = (matches || []).filter((m) => m.owner !== me);
  if (!others.length) return;
  console.log('  ⚠ possible duplicate work — already claimed by another developer:');
  for (const m of others) {
    const where = m.type === 'phase' ? `phase ${m.number} (milestone ${m.milestone})` : `milestone ${m.number}`;
    console.log(`    - ${m.match}: "${m.name}" — ${where} by ${m.owner} on ${m.branch}`);
  }
}

const FRAMEWORK_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// After `ac install`, the Claude-facing framework (esp. workflows) lives in the
// home; prefer it so `ac path workflows` resolves there from any project.
const HOME_ROOT = existsSync(ASTRO_HOME) ? ASTRO_HOME : FRAMEWORK_ROOT;

const [cmd, ...tail] = process.argv.slice(2);
const { flags, pos } = parseArgs(tail);

const HELP = `astro-code — lean, multi-developer planning for Claude Code

  ac init [--name N] [--vision "…"]   scaffold .astrocode/ in the current dir
  ac status                           show project / milestone / phases
  ac state get [key]                  print state (or one field)
  ac state set <key> <value>          atomically update a state field
  ac activity <text> | clear          set/clear the live statusline + banner verb
  ac roadmap list                     list phases
  ac roadmap render                   regenerate .astrocode/ROADMAP.md
  ac milestone new [--name "…"]       claim the next milestone number and start it (+ dup-name check)
  ac milestone new --planned [--name "…"]  declare a later milestone without starting it
                                       (--number N: one-time repair when phases already reference N)
  ac milestone activate <n>           move the project into a planned milestone
  ac milestone rename <n> "<name>"    correct a claimed milestone's name (any status; name only)
  ac agent-tools [--json]             extra MCP tools each astro agent may use (~/.astro/config.json)
  ac agent-tools add|remove <agent|*> <MCP tool…>  change them — applied to the installed agents at once
  ac agent-tools clear [<agent|*>]    drop them (all, or one agent's)
  ac mods [status [<feature>]] [--json]  optional Claude Code enforcement: what is on, and whether it can take effect here
  ac mods enable|disable <feature>    one switch in ~/.astro/config.json; ac install already installed the plugin
  ac mods feed brief-section [--position]   what the SessionStart/PreCompact hooks print, as JSON (read by the brief-section mod)
  ac milestone check "<name>"         see if a milestone with a similar name exists
  ac milestone complete [--force]     archive the current milestone + retire its claims
                                       (refuses while a phase is not complete; --force overrides)
  ac milestone verify [--json]        the milestone full check on the tip: the full suite + every phase's Cheap: checks;
                                        failures become fixes; close needs a passing check on the current tip
  ac milestone repair [<fix>] [--json] re-check one check-created fix (bounded by verify.repair_attempts), or report fixed / still open
  ac milestone harvest [<n>] [--json] the retrospective sweep material for the principle sweep
                                       (defaults to the current milestone; read-only)
  ac phase add <name> [--milestone N] claim the next phase number + add it (+ dup-name check)
  ac phase check "<name>"             see if a phase with a similar name exists
  ac phase context <phase>            discuss-gate status: missing | stub | ready
  ac phase context <phase> --author   who captured it: human | agent <name> | none
  ac phase verify <phase> [--force]   mark a phase verified (AI gate passed; a full or valid targeted verdict; in fast mode its targeted tests must be green on the verdict commit)
  ac verdict plan <phase> [--full] [--broad-files a,b] [--json]  full, narrowed (after a FAIL) or targeted (after a full PASS)
  ac verdict cheap <phase> [--json]    the cheap first pass: each criterion's Cheap: command, plus the phase's targeted tests (fast mode, no suite) or the suite receipt (verify.full_suite: phase); exits 1 on any unmet
  ac verdict record <phase> --result '<json>'  save + commit a verify verdict
  ac verdict history <phase> [--json]  every recorded verdict of the phase, oldest first (VERDICTS.jsonl)
  ac verdict show <phase> [--json]     the latest verdict: unmet ids, deferred ids, flapping flags
  ac verdict defer <phase> <C-id…> [--by name]  a HUMAN defers failed [edge] criteria into tracked fixes (never an agent; core and suite criteria refuse)
  ac phase risk <phase> [small|risky] [--by name | --agent name]  lean projects: read or confirm a phase's risk level (an agent only proposes)
  ac fix drop <id> --reason "…" [--by name]  lean projects: a HUMAN drops an open point without fixing it
  ac verdict reopen <phase> --reason "…" [--by name]  lean projects: a HUMAN allows one more full verifier run past the limit
  ac verdict remediate <phase> [--json]  lean projects: claim the phase's single automated remediation (after one failed verify)
  ac setup run <name> [--commit <ref>] [--json]  run a declared setup step, or reuse its result for the same commit + command (ac config set setup.steps.<name>)
  ac setup list [--json]               declared setup steps and the cached results (.astrocode/.local/setup-cache)
  ac suite run --command "<cmd>" [--json]   run the project's suite and write a local receipt (exits with the suite's status)
  ac suite targeted <phase> [--json]  what the healed-wave test gate runs: the phase's targeted tests (fast mode) or the full suite, and why (read-only)
  ac suite receipt --command "<cmd>" [--json]  is there a reusable receipt for this exact command on HEAD's clean tree, and is the suite slow (held back) or fast? (read-only)
  ac mutate <phase> [--json]          run the project's mutation tool on the lines the phase changed (ADR-083, ADR-084)
                                       heavy jobs (ac suite run, ac mutate) take ONE machine-wide lock and a worker budget (ADR-096):
                                       budget = adaptive (about a quarter of the CPUs, fewer when memory is tight), or
                                       ac config set heavy.workers <n>; it reaches the job as ASTRO_WORKERS, GOMAXPROCS and
                                       GOFLAGS -p=<n> (node --test and go test commands also get --test-concurrency / -p).
                                       A mutation run keeps its own Go build cache (cap: ac config set heavy.go_cache_max_mb <mb>,
                                       default 5120); the lock, run folders and cache live in ASTRO_HEAVY_DIR (default ~/.astro/heavy)
  ac mutate <phase> --survivors [--json]  re-test only the open survivors of the last full run (partial; never a verdict)
  ac mutate --check [<phase>] [--json]  which tool applies, is it installed, how to install it (read-only)
  ac mutate setup                     write a minimal tool config if absent (the only writer; installs nothing)
  ac mutate dismiss [<tool>]          stop showing the full install suggestion for this project
  ac verify calibrate [--defects N] [--runs K] [--seed S] [--budget USD] [--yes] [--json]  plant real mutants in accepted phases, measure the verifier's false-PASS rate (bill first; --yes to run)
  ac mutate judge <phase> <s:key|g:group>... --equivalent "<why>" | --test-gap ["<note>"]  record a survivor judgement (SURVIVORS.json)
  ac phase accept <phase> [--by N]    UAT sign-off → complete (requires verified)
  ac phase accept <p> --agent <name>  machine-signed sign-off (records accepted_kind=agent)
  ac phase accept <p> --witnessed composer  record that a human typed the gate command (set by the witness mod, ADR-074)
  ac phase accept <p> … --evidence "<id or URL>"  cite a decision made elsewhere (stored as cited_evidence; never makes the signer human, ADR-081)
  ac phase show <phase>               print the raw roadmap entry as JSON
  ac fix add "<what is broken>"       open a bugfix (dated id, no phase number)
  ac fix list [--all]                 open fixes (--all: accepted too)
  ac fix status <id> [<status>]       read or move the lifecycle
  ac fix accept <id> [--agent <name> | --witnessed composer] [--evidence "<id or URL>"] human gate → accepted + archived
  ac debt list [--phase N|--file p|--stale]  open technical debt (the verifier files it); --stale: 30+ days old or its file is gone
  ac debt harvest [--json]            file shortcut comments in tracked files as debt (idempotent, on demand)
  ac debt add "<what>" [--why …] [--phase N] [--file p] [--cost small|medium|large]
  ac debt note <id> ["<text>"] [--append|--replace]  read/set/clear a debt's note (title and id stay fixed)
  ac debt score                       is it worth paying debt down right now? (0-100 + why)
  ac debt pay <id> [--as fix|phase] [--milestone N]  graduate it into a fix (default) or a roadmap phase
  ac debt drop <id> --reason "…"      it WAS true and stopped being true
  ac debt dismiss <id> --reason "…"   it was NEVER true — the verifier was wrong
  ac backlog list [--all] [--json]    open ideas (oldest first); --all includes archived/promoted
  ac backlog add "<idea>" [--note …]  capture an idea (no phase/milestone spent)
  ac backlog show <id>                print the raw item as JSON
  ac backlog note <id> ["<text>"] [--append|--replace]  read/set/clear an item's note (the title stays fixed)
  ac backlog link <id> --phase N      commit the item to a phase already in flight
  ac backlog promote <id>             claim a phase number and start it from this idea
  ac backlog archive <id> --kind declined|obsolete --reason "…"  file the idea WITHOUT doing it
  ac principles add "<stmt>" --kind K [--strength rule|default] [--why …]  a personal note in
                                       ~/.astro/principles — accepted directly (--propose queues it)
                                       [--stack t]… [--files g]… [--work w]… [--propose]
                                       [--from-session …] [--from-project …] [--from-ref …] [--excerpt …]
  ac principles list [--proposed|--accepted|--rejected|--all] [--json]  the personal store (default: accepted)
  ac principles show <id> [--json]    one entry — fields, source, promotions, history
  ac principles accept <id> [--edit | --statement … [--why …]]  proposed → accepted (reword first)
  ac principles reject <id> --reason …  proposed → rejected (kept, never deleted)
  ac principles retire <id> --reason …  accepted → retired
  ac principles supersede <id> --by <id>  accepted → superseded by a newer entry
  ac principles amend <id> --reason … [--statement … | --edit] [--why …] [--kind …] [--strength …]
                                       [--stack …] [--files …] [--work …]  reword/rescope, id unchanged
  ac principles promote <id> [--as decision|convention]  accepted → this project's canon (personal copy stays)
  ac principles remote [<url>]        set (and sync) the store's private git remote, or print it
  ac principles resolve <id> [--take mine|theirs|entry|copy]  clear an open sync conflict (mine = this machine's version)
  ac principles match "<stmt>" [--json]  surface exact/overlap candidates against the store — never acts on them
  ac principles sight <id> [--from-session …] [--from-project …] [--from-ref …] [--excerpt …]  record an explicit sighting
  ac principles reopen <id> --reason …  rejected → proposed, the only way back
  ac principles merge <dup> --into <id>  fold a duplicate's evidence into the survivor, dup stays citable as merged
  ac principles brief [--stage s] [--work w,…] [--files a,b] [--rules-only] [--by role] [--json] [--part K/N]
                                       the per-task shortlist: hard rules in full + a compact
                                       in-scope index, never syncs (empty stdout when nothing served)
  ac principles ask "<question>" [--stage s] [--by role] [--json]  keyword-ranked search, says why it matched
  ac principles cite <id>… [--stage s] [--by role]  record that these principles were applied
  ac principles list --usage [--json]  served-never-cited and never-served, from the local usage log
  ac principles mine [--all|--project <path>] [--rescan] [--json]   hand over a batch of past human turns (read-only)
  ac principles mine --advance <sweep-id> [--keep <id,id,...>]   mark that sweep processed, carrying the kept turns forward
  ac principles list|show … --no-sync   read-only: skip the git sync entirely (no lock, no write) — for a read-only consumer
  ac phase reject <phase> --reason … [--agent name | --witnessed composer] [--evidence "<id or URL>"]  UAT failed → rejected + record a blocker
                                       (--agent: machine-signed rejection, not human UAT)
  ac phase surprise <phase> [--healed n] [--remediation-cycles n] [--stopped-reason r] [--note "…"]
                                       record what an /astro-execute run hit sideways (silent; for the milestone sweep)
  ac phase stamps <phase> [--json] [--check]  task ids already stamped on the branch + the next free one; --check fails when PLAN.md reuses one
  ac phase effort <phase> [<level>]   read/resolve (or set) the per-phase effort dial (light|standard|deep)
  ac phase note <phase> ["<text>"] [--append|--replace]  read/set/clear a durable phase note (survives ROADMAP.md renders)
  ac phase milestone <phase> [<N>]    read/correct which milestone a phase belongs to (never moves the project)
  ac flow init                        ensure main + develop exist (gitflow, opt-in)
  ac flow                             create+switch to feature/m<N> off develop
  ac flow pr                          push the feature branch and print the develop PR URL
  ac flow release                     push develop and print the develop→main PR URL
  ac flow tag [version]               tag origin/main as v<N> after the develop→main PR merges
  ac flow hotfix start <name>         branch hotfix/<name> off main (offline-safe)
  ac flow hotfix finish               merge hotfix into main+develop, tag v<N>.<k>, push
  ac flow link <phase|m<N>>           tie a phase (number or slug) or a milestone to the feature branch you are on (shared via the registry)
  ac flow unlink <phase|m<N>>         untie it (an explicit unlink also stops the automatic tie)
  ac identity                         who counts as you for the phase band: git email + personal aliases
  ac identity alias add|remove <email>  keep another email of yours (~/.astro/config.json, never the project)
  ac claim <milestone|phase> [m]      raw number claim (prints the number)
  ac config [get [k] | set k v | unset k]  read/update .astrocode/config.json (incl. models)
                                       (stack override: ac config set stack '["rust"]' — replaces detection)
  ac models [max|balanced|fast] [--preview]  apply a per-role model preset (speed switch)
  ac opencode models [--fast] [--json]  each role's OpenCode model id for this project
  ac opencode map <opus|sonnet|haiku> <provider/model>  how your OpenCode provider spells a tier
  ac opencode set|unset <role> [<provider/model>]  pin one role to any OpenCode model (user-level)
  ac models <profile> --user           set your default for every project (~/.astro/config.json)
  ac preflight                        warn if HEAD diverged from upstream (silent when in sync)
  ac fixtures check [--phase N]       advisory: warn if this phase's stamped commits changed
                                       the declared data model without the declared seed (never blocks, files debt)
  ac canon [pull [--force] | push [--dry-run] | dedupe]  print canon; pull/push shares it on the
                                       orphan branch; dedupe collapses exact-duplicate decisions
  ac decision add "<t>" [--why …] [--rejected …]   append an ADR-lite decision (shared)
  ac decision backfill [--apply]      one-time upgrade for a project with an ADR folder: claim existing numbers, relabel the
                                       old log series to D-NNN (dry run unless --apply)
  ac decision renumber <file|id> <N|next> [--dry-run]  move ONE decision to a fresh claimed number, rewriting its own branch's references
  ac decision list [--all]            decisions in force (stubs for retired ones); --all = the full log
  ac decision supersede <id> --by <id> [--reason …]  mark a decision replaced by another (kept for audit)
  ac decision retire <id> --reason …  mark a decision no longer in force (kept for audit)
  ac decision amend <id> --reason … [--why …] [--rejected …] [--body-file p]  fix its prose; same id and title
  ac canon check                      does the local canon match the registry? (per decision; non-zero on drift)
  ac canon stats                      what every agent is handed: size, rough tokens, live vs retired
  ac stats [--since ISO|--session ID] token usage (fresh vs cache) + wall-clock from transcripts
  ac registry init [--force]          create the orphan registry branch + backfill from roadmaps
  ac registry show                    print the shared numbering registry
  ac registry reconcile [--apply] [--json] [--abandon <n,…>] [--retire <n,…>] [--abandon-fix <id,…>] [--reason "…"] [--renumber-adr <file|id>]…
                                       retire claims the repo proves finished; list the rest for a human (plan only unless --apply)
  ac tune [--user] [--undo]           apply astro-recommended Claude settings (additive, reversible)
  ac statusline [install|preview]     wire the rich statusline (recap·model·ctx-bar·M/P) or preview it
  ac statusline gauges [<gauge|all> <both|bar|percent>]  what each gauge (ctx, 5h, 7d, cap) shows (~/.astro/config.json)
  ac fleet connect <url> --token <t> [--color #rrggbb] [--name <label>] [--hide-names]
                                       report every Claude Code session on this machine to an
                                       Astro Fleet (user-level hooks + ~/.astro/fleet.json)
  ac fleet status [--json]            URL, redacted token, colour, paused, queue depth, last send/error
  ac fleet pause | resume             stop / restart reporting (the hook exits at once while paused)
  ac fleet color <#rrggbb>            change the brand colour (sent with the next batch)
  ac fleet disconnect                 remove only the fleet hooks; delete its config and queue
  ac install | uninstall              (un)install commands + agents into ~/.claude
  ac update [clone-path]              git pull + refresh the global CLI and commands
  ac path [sub]                       print the framework dir, symlinks resolved (e.g. ac path workflows)
  ac doctor [--json]                  is the install consistent? one ⚠ line per problem, ending with its fix; exit 1 on any
  ac --version                        print astro-code's version
  ac help                             this help
  ac logo                             the astro-code mark (colour on a terminal or with FORCE_COLOR=1; NO_COLOR wins)

  Challenge mode: /astro-challenge "<idea>|<backlog id>", /astro-discuss <n> --challenge,
  /astro-autonomous <n> --challenge — /astro-help lists every slash command.
`;

// A request for help must never run the verb (#14, #50). `--help` is the flag a
// person types to find out what a command WOULD do, yet on a writing verb like
// `tune` every spelling of it used to fall through to the default action. Caught
// here, before dispatch, so it holds for every verb — including ones added later:
// `--help` and `-h` anywhere in the tail (checked on the raw tail, so a `-h` that
// parseArgs swallowed as a flag's value still counts), or a bare `help` as the
// first positional. Prints the verb's own HELP lines when it has any.
function verbHelp(verb) {
  const lines = HELP.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith(`  ac ${verb} `) && lines[i] !== `  ac ${verb}`) continue;
    out.push(lines[i]);
    // continuation lines are indented past the command column
    while (i + 1 < lines.length && /^ {10,}\S/.test(lines[i + 1])) out.push(lines[++i]);
  }
  return out.length ? out.join('\n') + '\n' : HELP;
}
const wantsHelp = tail.includes('--help') || tail.includes('-h') || pos[0] === 'help';

// Tell a connected Astro Fleet what a session PRODUCED (hooks/_astro-fleet.mjs). Called
// only after the state change succeeded; not connected or paused is a silent no-op, and
// nothing here can fail or slow the command. Under `node --test` it reports only when
// the test points ASTRO_FLEET_DIR somewhere, so the suite never reaches a real fleet.
function reportFleetOutcome(r, outcome) {
  if (process.env.NODE_TEST_CONTEXT && !process.env.ASTRO_FLEET_DIR) return;
  try { reportOutcome(outcome, { cwd: r }); } catch { /* never surface */ }
}

async function main() {
  if (cmd !== undefined && wantsHelp) {
    process.stdout.write(verbHelp(cmd));
    return;
  }
  switch (cmd) {
    case undefined:
    case 'help':
    case '-h':
    case '--help':
      // the full help leads with the mark — in colour on a real terminal (NO_COLOR respected)
      process.stdout.write(renderLogo({ lines: [TAGLINE], color: wantColor() }) + '\n\n' + HELP.replace(/^[^\n]*\n\n?/, ''));
      return;

    case '--version':
    case '-v': {
      const v = (JSON.parse(readFileSync(join(FRAMEWORK_ROOT, 'package.json'), 'utf8')) || {}).version;
      console.log(`astro-code ${v}`);
      return;
    }

    case 'logo':
      // the mark alone — /astro-help shows this (plain: its output is relayed by the model)
      process.stdout.write(renderLogo({ lines: [TAGLINE], color: wantColor() }) + '\n');
      return;

    // Refresh the managed AGENTS.md block on its own — for projects that predate
    // it, or after upgrading astro-code. Only the region between the markers is
    // touched; everything the user wrote around it is preserved.
    // Bugfixes: peers of phases, never members of a milestone. Identity is a
    // dated slug (ADR-013 — urgent out-of-band work is named, not numbered), so
    // everything sorts chronologically on disk and in the registry.
    case 'fix': {
      const r = root();
      const sub = pos[0];

      if (!sub || sub === 'list') {
        checkFlags('fix list', flags);
        // `--all` adds the accepted fixes (their citation shows here); plain `list` and `--json`
        // stay open-only because phase-band reads `fix list --json`.
        const open = flags.all
          ? [...loadFixes(r).fixes].sort((a, b) => String(b.id).localeCompare(String(a.id)))
          : openFixes(r);
        if (flags.json) { json(open); return; }
        if (!open.length) { console.log('• no open fixes'); return; }
        for (const f of open) {
          const acc = f.status === 'accepted'
            ? `  · by ${f.accepted_by || 'unknown'}${f.accepted_kind === 'agent' ? ' (agent)' : ''}${f.cited_evidence ? ` · cites ${f.cited_evidence}` : ''}`
            : '';
          const from = f.deferred_from ? `  · deferred from ${String(f.deferred_from.phase).match(/^\d+/)?.[0] ?? f.deferred_from.phase} ${f.deferred_from.criterion}` : '';
          const point = f.lean_from ? `  · open point of ${String(f.lean_from.phase).match(/^\d+/)?.[0] ?? f.lean_from.phase} ${f.lean_from.criterion}` : '';
          console.log(`  ${f.id}  ${f.status}  ${f.title}${acc}${from}${point}`);
        }
        return;
      }

      if (sub === 'add') {
        const title = pos.slice(1).join(' ').trim();
        if (!title) die('usage: ac fix add "<what is broken>"');
        const fix = await addFix(r, { title });
        // Registry is advisory for a fix: it warns a second developer that
        // someone is already on this bug. Offline is fine (ADR-013) — the local
        // record stands and the push is the collision detector.
        const reg = claimFix({ root: r, id: fix.id, name: title });
        console.log(`✓ fix ${fix.id}`);
        if (reg.matches?.length) {
          console.log(`⚠ someone may already be on this: ${reg.matches.map((m) => m.name).join(', ')}`);
        } else if (!reg.ok) {
          console.log('• registry not reachable — recorded locally (the push will detect collisions)');
        }
        return;
      }

      if (sub === 'drop') {
        // Refused before anything is read, like `verdict defer`: an agent cannot drop an open point.
        signerFromEnv(flags);
        if (flags.agent !== undefined || flags.witnessed !== undefined) die('dropping an open point is a human act — an agent cannot drop; the human types `ac fix drop <id> --reason "…"`');
        checkFlags('fix drop', flags);
      }

      const res = resolveFix(r, pos[1]);
      if (res.ambiguous) {
        const shown = res.ambiguous.slice(0, 5).join(', ');
        const more = res.ambiguous.length > 5 ? `, … (+${res.ambiguous.length - 5} more)` : '';
        die(`ambiguous fix "${pos[1]}": matches ${shown}${more} — use the full id`);
      }
      const fix = res.fix;
      if (!fix) die(`no such fix: ${pos[1] || '(none given)'} — see \`ac fix list\``);

      if (sub === 'show') { json(fix); return; }

      if (sub === 'status') {
        const next = pos[2];
        if (!next) { console.log(fix.status); return; }
        let updated;
        // The two lean refusals (accepted on an open point, any change to a dropped fix) read as one line.
        try { updated = await setFixStatus(r, fix.id, next); } catch (e) {
          if (!fix.lean_from) throw e;
          die(e.message);
        }
        console.log(`✓ ${updated.id} → ${updated.status}`);
        return;
      }

      if (sub === 'accept') {
        checkFlags('fix accept', flags);
        signerFromEnv(flags);
        // A bare or empty --agent on an ACCEPT would otherwise record a human sign-off (agentSigner
        // falsy): refuse it rather than guess. A reject keeps declaring agent on a bare flag (below).
        if (flags.agent !== undefined && (typeof flags.agent !== 'string' || !flags.agent.trim())) die('fix accept --agent needs a name, e.g. --agent claude (ADR-033: an agent signer is declared by name)');
        const evidence = witnessedEvidence(flags);
        const cite = citedEvidence(flags);
        const done = await acceptFix(r, fix.id, {
          by: typeof flags.by === 'string' ? flags.by : gitIdentity(r).owner,
          agent: typeof flags.agent === 'string' ? flags.agent : '',
          evidence,
          cite,
        });
        markFixComplete({ root: r, id: fix.id });
        reportFleetOutcome(r, {
          kind: 'fix_accepted', ref: fix.id, title: fix.title, by: done.accepted_kind,
          first_try: fix.status !== 'rejected' && !fix.rejections,
        });
        const who = done.accepted_kind === 'agent' ? `agent ${done.accepted_by}` : done.accepted_by;
        console.log(`✓ accepted ${done.id} by ${who}${done.archived ? ' → archived' : ''}${evidence ? WITNESSED_NOTE : ''}${CITES_NOTE(cite)}`);
        // Draining the debt register is a SIDE EFFECT of the gate that already exists.
        // This is the anti-rot mechanism: an item closes because the work was accepted,
        // never because someone remembered to delete a line (see lib/debt.mjs).
        for (const d of await closeDebtFor(r, { kind: 'fix', workRef: fix.id })) {
          console.log(`✓ debt ${d.id} paid`);
        }
        return;
      }

      if (sub === 'drop') {
        let done;
        const by = typeof flags.by === 'string' ? flags.by : gitIdentity(r).owner;
        try { done = await dropFix(r, fix.id, { by, reason: typeof flags.reason === 'string' ? flags.reason : '' }); } catch (e) { die(e.message); }
        markFixComplete({ root: r, id: fix.id });
        console.log(`✓ dropped ${done.id} by ${by}${done.archived ? ' → archived' : ''}: ${done.drop_reason}`);
        return;
      }

      die(`unknown: ac fix ${sub} (add | list | show | status | accept)`);
    }

    // The technical-debt register (lib/debt.mjs). An INBOX, not a plan: items are
    // filed automatically by the phase verifier and leave by graduating into a fix
    // or a phase, or by being dropped with a reason. Nothing here closes an item on
    // a promise — `paid` is set by the acceptance gates, never typed.
    case 'debt': {
      const r = root();
      const sub = pos[0];

      if (!sub || sub === 'list') {
        const items = flags.stale
          ? staleDebt(r)
          : openDebt(r, {
            phase: typeof flags.phase === 'string' ? flags.phase : '',
            file: typeof flags.file === 'string' ? flags.file : '',
          });
        if (flags.json) { json(items); return; }
        if (!items.length) { console.log(flags.stale ? '• no stale debt' : '• no open debt'); return; }
        const fileGone = new Set(missingFileDebt(r).map((d) => d.id));
        for (const d of items) {
          const age = debtAgeDays(d);
          const where = [d.phase ? `phase ${d.phase}` : '', d.file || '', d.cost].filter(Boolean).join(' · ');
          console.log(`  ${d.id}  ${where}`);
          console.log(`    ${d.title}`);
          if (d.status === 'paying') console.log(`    → being paid by ${d.paid_by.kind} ${d.paid_by.ref}`);
          // Repeat sightings are the strongest signal the register has about what
          // actually hurts, so they are surfaced rather than buried in the JSON.
          if (d.also_found_in?.length) console.log(`    ⚠ hit again in phase ${d.also_found_in.join(', ')}`);
          if (age >= STALE_DAYS) console.log(`    ⚠ ${age} days old — pay it or drop it`);
          if (fileGone.has(d.id)) console.log(`    ⚠ file gone — ${d.file}`);
        }
        const total = loadDebt(r).debt.length;
        console.log(`\n${items.length} open · ${total} filed all-time`);
        return;
      }

      if (sub === 'add') {
        const title = pos.slice(1).join(' ').trim();
        if (!title) die('usage: ac debt add "<what is wrong>" [--why …] [--phase N] [--file p] [--cost small|medium|large]');
        const cost = typeof flags.cost === 'string' ? flags.cost : 'small';
        if (!DEBT_COSTS.includes(cost)) die(`unknown --cost "${cost}" (${DEBT_COSTS.join(' | ')})`);
        const res = await addDebt(r, {
          title,
          why: typeof flags.why === 'string' ? flags.why : '',
          phase: typeof flags.phase === 'string' ? flags.phase : '',
          file: typeof flags.file === 'string' ? flags.file : '',
          cost,
        });
        // A duplicate is a convergence, not an error: the filer is usually a verifier
        // running after every phase, and the same finding recurring is information.
        if (res.created) console.log(`✓ debt ${res.entry.id}`);
        else console.log(`• already filed as ${res.entry.id} — recorded another sighting`);
        return;
      }

      // On demand only: nothing in execute / verify / accept calls this (phase 55, C12). Triage of
      // what it files stays in /astro-debt.
      if (sub === 'harvest') {
        checkFlags('debt harvest', flags);
        let res;
        try { res = await harvestDebt(r); } catch (e) { die(e.message); }
        if (flags.json) { json(res); return; }
        for (const d of res.added) {
          console.log(`✓ debt ${d.id}  ${d.file}${d.line ? `:${d.line}` : ''}  ${d.title}`);
          if (res.noTrigger.includes(d.id)) console.log('    ⚠ no upgrade trigger');
        }
        if (res.already) console.log(`• ${res.already} already filed${res.added.length ? '' : ' — nothing new to harvest'}`);
        else if (!res.added.length) console.log('• nothing new to harvest');
        return;
      }

      // The KPI. Prints its own inputs on purpose: a single score nobody can audit
      // gets ignored the first time it disagrees with someone's gut.
      if (sub === 'score') {
        const s = debtScore(r);
        if (flags.json) { json(s); return; }
        if (!s.open) { console.log('• no open debt — nothing to weigh'); return; }

        console.log(`Debt pressure  ${s.pressure}/100 · ${s.band}`);
        console.log(`  interest   ${String(s.interest).padStart(3)} pts   ${s.totals.recurrence} recurrence(s) · ${s.totals.hotspot} hotspot overlap(s) · ${s.totals.stale} stale-and-recurring`);
        console.log(`  principal  ${String(s.principal).padStart(3)} pts   ${s.open} open item(s), by what clearing them would cost`);

        const hot = s.files.filter((f) => f.n > 1);
        if (hot.length) {
          console.log('\nConcentration');
          for (const f of hot) console.log(`  ${f.file}  ${f.n} items`);
        }

        if (s.worst.length) {
          console.log('\nPay these first (most friction per unit of effort)');
          for (const i of s.worst.slice(0, 5)) {
            const why = [
              i.recurrence ? `re-found ${i.recurrence}×` : '',
              i.hotspot ? `${i.hotspot} file overlap(s)` : '',
            ].filter(Boolean).join(', ');
            console.log(`  ${i.id}`);
            console.log(`    ${i.cost} · ${why}`);
          }
        }

        // Precision of the FEED, kept separate from the state of the code.
        console.log(`\nVerifier  ${s.filed} filed · ${s.dismissed} dismissed as not-debt (${s.falsePositiveRate}% false positive)`);

        const verdict = {
          'healthy': 'Your debt is not charging you right now — keep building. Volume alone never moves this number.',
          'watch': 'Debt is concentrating. Fold some in next time you are already in these files — `/astro-discuss` will offer.',
          'pay-now': 'The register is charging you about what clearing it would cost. Worth planning a phase for it.',
        }[s.band];
        console.log(`\n${verdict}`);
        return;
      }

      const item = findDebt(r, pos[1]);
      if (!item) die(`no such debt: ${pos[1] || '(none given)'} — see \`ac debt list\``);

      if (sub === 'show') { json(item); return; }

      if (sub === 'note') {
        // #127 — like `ac backlog note`: no text READS, text WRITES (refusing to overwrite a
        // longer note without --append/--replace), "" CLEARS.
        checkFlags('debt note', flags);
        const nw = noteWrite(pos, flags);
        if (!nw.write) {
          console.log(item.note ?? '');
        } else {
          let updated;
          try { updated = await setDebtNote(r, item.id, nw.text, nw.opts); } catch (e) { die(e.message); }
          console.log(
            updated.note
              ? `✓ debt ${updated.id} note ${nw.opts.append ? 'appended' : 'updated'} (${updated.note.length} chars)`
              : `✓ debt ${updated.id} note cleared`,
          );
        }
        return;
      }

      if (sub === 'pay') {
        checkFlags('debt pay', flags);
        const as = typeof flags.as === 'string' ? flags.as : 'fix';
        if (as !== 'fix' && as !== 'phase') die('usage: ac debt pay <id> [--as fix|phase] [--milestone N]');
        if (as === 'fix' && flags.milestone !== undefined) die('--milestone only applies to --as phase — a fix belongs to no milestone');

        if (as === 'fix') {
          const fix = await addFix(r, { title: item.title });
          claimFix({ root: r, id: fix.id, name: item.title });
          await payDebt(r, item.id, { kind: 'fix', workRef: fix.id });
          console.log(`✓ debt ${item.id} → fix ${fix.id}`);
          console.log(`  it closes when you run \`ac fix accept ${fix.id}\` (or /astro-fix-accept)`);
          return;
        }

        // Refactor-sized debt graduates to the roadmap and goes through the normal
        // loop. Routing it through the fix lifecycle instead would produce a
        // "bugfix" with no reproduction case, which is the one thing that makes
        // `ac fix` trustworthy.
        const st = loadState(r) || {};
        const rm = loadRoadmap(r);
        // #32 — debt is usually paid later than it is filed, so the phase often belongs to a
        // future milestone. Without --milestone the claim always landed on the active one,
        // and the only correction (`ac phase milestone`) was the command that split them.
        let milestone = st.active_milestone || rm.milestone || 1;
        if (flags.milestone !== undefined) {
          milestone = Number(flags.milestone);
          if (!Number.isInteger(milestone) || milestone < 1) die(`--milestone must be a positive integer, got "${flags.milestone}"`);
          checkMilestoneTarget(r, milestone);
        }
        const res = claim({ root: r, type: 'phase', milestone, name: item.title });
        if (res.source === 'error') die(res.error);
        const phase = await addPhase(r, { number: res.number, name: item.title, milestone });
        await payDebt(r, item.id, { kind: 'phase', workRef: phase.slug });
        console.log(`✓ debt ${item.id} → phase ${phase.number} "${item.title}" (milestone ${milestone})`);
        console.log(`  it closes when you run \`ac phase accept ${phase.number}\` (or /astro-accept)`);
        warnNameMatches(res.matches, gitIdentity(r).owner);
        return;
      }

      if (sub === 'drop') {
        checkFlags('debt drop', flags);
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        if (!reason) die('usage: ac debt drop <id> --reason "why it stopped being true"');
        const done = await dropDebt(r, item.id, { reason });
        console.log(`✓ dropped ${done.id}: ${done.drop_reason}`);
        return;
      }

      // `dismiss` is not a synonym for `drop` — drop says the code moved on, dismiss
      // says the verifier was wrong. Only the second is a measurement of the feed.
      if (sub === 'dismiss') {
        checkFlags('debt dismiss', flags);
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        if (!reason) die('usage: ac debt dismiss <id> --reason "why this was never debt"');
        const done = await dismissDebt(r, item.id, { reason });
        console.log(`✓ dismissed ${done.id} (not debt): ${done.dismiss_reason}`);
        console.log('  kept on the record — it counts toward the verifier\'s false-positive rate');
        return;
      }

      die(`unknown: ac debt ${sub} (add | list | show | note | score | pay | drop | dismiss)`);
    }

    case 'backlog': {
      const r = root();
      const sub = pos[0];

      if (!sub || sub === 'list') {
        const db = loadBacklog(r);
        const items = flags.all
          ? [...db.backlog].sort(byCapture)
          : openBacklog(r);
        if (flags.json) { json(items); return; }
        if (!items.length) { console.log('• no open ideas'); return; }
        for (const b of items) {
          const age = backlogAgeDays(b);
          const closed = b.status !== 'open' && b.status !== 'linked'
            ? b.archive_kind ? ` — ${b.archive_kind}: ${b.archive_reason}`
              : b.status === 'promoted' ? ` — promoted to phase ${b.promoted_to?.number}`
                : b.status === 'absorbed' ? ` — absorbed by phase ${b.linked_by?.ref}` : ''
            : '';
          console.log(`  ${b.id}  ${b.status}  ${age}d${closed}`);
          console.log(`    ${b.title}`);
          if (b.status === 'open' && age >= BACKLOG_STALE_DAYS) console.log(`    ⚠ ${age} days old`);
        }
        console.log(`\n${items.length} ${flags.all ? 'total' : 'open'} · ${db.backlog.length} filed all-time`);
        return;
      }

      if (sub === 'add') {
        checkFlags('backlog add', flags);
        const title = pos.slice(1).join(' ').trim();
        if (!title) die('usage: ac backlog add "<idea>" [--note "<short paragraph>"]');
        const note = typeof flags.note === 'string' ? flags.note : '';
        const res = await addBacklog(r, { title, note });
        console.log(`✓ backlog ${res.entry.id}`);
        // "If you are writing a plan, it is a phase" — this register captures an
        // idea, not the plan for it; a long note is a signal the idea is really a
        // phase waiting to be discussed, so it is flagged, never refused (D5/D6).
        if (note.trim().length > 600) {
          console.log('  ⚠ that note reads like a plan, not an idea — if you are writing a plan, it is a phase');
        }
        if (res.similar.length) {
          console.log('⚠ similar open idea(s):');
          for (const s of res.similar) console.log(`  ${s.id}  ${s.title}`);
        }
        return;
      }

      const item = findBacklog(r, pos[1]);
      if (['show', 'link', 'promote', 'archive', 'note'].includes(sub) && !item) {
        die(`no such backlog item: ${pos[1] || '(none given)'} — see \`ac backlog list\``);
      }

      if (sub === 'show') { json(item); return; }

      if (sub === 'link') {
        checkFlags('backlog link', flags);
        const phaseRef = typeof flags.phase === 'string' ? flags.phase : '';
        if (!phaseRef) die('usage: ac backlog link <id> --phase <n>');
        const ph = findPhase(r, phaseRef);
        if (!ph) die(`no such phase: ${phaseRef}`);
        await linkBacklog(r, item.id, { kind: 'phase', workRef: ph.slug });
        console.log(`✓ backlog ${item.id} → phase ${ph.number} "${ph.name}"`);
        console.log(`  it closes when you run \`ac phase accept ${ph.number}\` (or \`ac phase reject\` reopens it)`);
        return;
      }

      if (sub === 'promote') {
        checkFlags('backlog promote', flags);
        // Idempotent (ADR-017 posture): a retry after a partial failure must never
        // spend a second number, so a promoted item dies naming the phase it already
        // became BEFORE claim() runs.
        if (item.promoted_to) {
          die(`backlog ${item.id} was already promoted to phase ${item.promoted_to.number} — a spent number is not reissued`);
        }
        const st = loadState(r) || {};
        const rm = loadRoadmap(r);
        // #37 — promote straight into a planned milestone ("definitely, but after M3")
        let milestone = st.active_milestone || rm.milestone || 1;
        if (flags.milestone !== undefined) {
          milestone = Number(flags.milestone);
          if (!Number.isInteger(milestone) || milestone < 1) die(`--milestone must be a positive integer, got "${flags.milestone}"`);
          checkMilestoneTarget(r, milestone);
        }
        const res = claim({ root: r, type: 'phase', milestone, name: item.title });
        if (res.source === 'error') die(res.error);
        let phase;
        try {
          phase = await addPhase(r, { number: res.number, name: item.title, milestone });
        } catch (e) {
          die(
            `${e.message}\n` +
            `  phase ${res.number} was already claimed on ${res.branch} and stays claimed — it will not be ` +
            `handed out again. Your roadmap and the registry disagree; run \`ac registry show\` to compare.`,
          );
        }
        // The two local writes go LAST — a crash between here and markPromoted must
        // never leave an item marked promoted with no phase behind it.
        writeFileSync(
          join(paths(r).phases, phase.slug, 'CONTEXT.md'),
          promotionContext(item, { number: phase.number }),
        );
        await markPromoted(r, item.id, { number: phase.number, slug: phase.slug });
        console.log(`✓ backlog ${item.id} → phase ${phase.number} "${item.title}" (milestone ${milestone})`);
        console.log(`  run /astro-discuss ${phase.number} before planning — the seed is a captured note, not a discussion`);
        warnNameMatches(res.matches, gitIdentity(r).owner);
        return;
      }

      if (sub === 'note') {
        // Read/set/clear an item's note, exactly like `ac phase note`.
        //   ac backlog note <id>            READ
        //   ac backlog note <id> "<text>"   WRITE
        //   ac backlog note <id> ""         CLEAR
        // The title stays immutable: it seeds the id and feeds the declined-match
        // check, so a mutable title means a duplicate warning that silently changes
        // what it compares against. A title wrong enough to matter is an `obsolete`
        // archive plus a re-capture, which is what that exit is for.
        if (flags.note !== undefined) {
          die(`\`ac backlog note\` takes the text as an argument, not --note: ac backlog note ${item.id} "<text>" (nothing was changed)`);
        }
        checkFlags('backlog note', flags);
        const nw = noteWrite(pos, flags);
        if (!nw.write) {
          console.log(item.note ?? '');
        } else {
          let updated;
          try { updated = await setBacklogNote(r, item.id, nw.text, nw.opts); } catch (e) { die(e.message); }
          console.log(
            updated.note
              ? `✓ backlog ${updated.id} note ${nw.opts.append ? 'appended' : 'updated'} (${updated.note.length} chars)`
              : `✓ backlog ${updated.id} note cleared`,
          );
        }
        return;
      }

      if (sub === 'archive') {
        checkFlags('backlog archive', flags);
        const kind = typeof flags.kind === 'string' ? flags.kind : '';
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        if (!kind || !reason || !ARCHIVE_KINDS.includes(kind)) {
          die(`usage: ac backlog archive <id> --kind ${ARCHIVE_KINDS.join('|')} --reason "…"`);
        }
        const done = await archiveBacklog(r, item.id, { kind, reason });
        console.log(`✓ archived ${done.id} (${done.archive_kind}): ${done.archive_reason}`);
        return;
      }

      die(`unknown: ac backlog ${sub} (add | list | show | note | link | promote | archive)`);
    }

    // The personal principle store (ADR-057, ADR-058; phase 22). Unlike every other
    // case above, this one writes OUTSIDE .astrocode/ on purpose (D1) — `dir` is the
    // user's home, resolved once here and threaded through every verb below; only
    // `promote` (t13) ever needs `root()`. `lib/principles.mjs` has no git in it at
    // all, so the sync wiring (P12) is entirely this file's job: pull before every
    // verb, push after a mutation, and the same advisory/conflict lines on every verb
    // while a remote is unreachable or a conflict is open — none of it changes the
    // exit code (ADR-055).
    case 'principles': {
      const dir = principlesDir();
      fixPrinciplesBooleanFlags(flags, pos);
      const sub = pos[0] || 'list';

      if (sub === 'add') {
        checkFlags('principles add', flags);
        await principlesSync(dir);
        const statement = pos.slice(1).join(' ').trim();
        if (!statement) {
          die('usage: ac principles add "<statement>" --kind <kind> [--strength rule|default] [--why …] ' +
            '[--stack t]… [--files g]… [--work w]… [--propose] [--from-session …] [--from-project …] [--from-ref …] [--excerpt …]');
        }
        const kind = typeof flags.kind === 'string' ? flags.kind : undefined;
        const strength = typeof flags.strength === 'string' ? flags.strength : 'default';
        const why = typeof flags.why === 'string' ? flags.why : '';
        const stack = flagValues(tail, 'stack');
        const files = flagValues(tail, 'files');
        const work = flagValues(tail, 'work');
        const fromSession = typeof flags['from-session'] === 'string' ? flags['from-session'] : undefined;
        const fromProject = typeof flags['from-project'] === 'string' ? flags['from-project'] : undefined;
        const fromRef = typeof flags['from-ref'] === 'string' ? flags['from-ref'] : undefined;
        const excerpt = typeof flags.excerpt === 'string' ? flags.excerpt : undefined;
        const source = fromSession || fromProject || fromRef || excerpt
          ? { session: fromSession, project: fromProject, ref: fromRef, excerpt }
          : undefined;
        // `--propose` calls `proposePrinciple` directly (not `addPrinciple`) so an exact
        // repeat (D2) can be reported as what it actually did — a sighting, never a
        // second entry queued — instead of the generic "(status)" line a plain add uses.
        if (flags.propose === true) {
          let result;
          try {
            result = await proposePrinciple(dir, { statement, kind, strength, why, stack, files, work, source });
          } catch (e) { die(e.message); }
          if (result.sighted) {
            const { id, status } = result.matched;
            const reason = result.entry.reason;
            console.log(`• seen again: ${id} (${status}${reason ? `: ${reason}` : ''}) — sighting recorded (${(result.entry.sightings || []).length} total), not re-queued`);
          } else {
            console.log(`✓ principle ${result.entry.id} (${result.entry.status})`);
          }
          await principlesSync(dir);
          reportPrinciplesConflicts(dir);
          return;
        }
        let entry;
        try {
          entry = await addPrinciple(dir, { statement, kind, strength, why, stack, files, work, source });
        } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} (${entry.status})`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'list' && flags.usage) {
        // (D4/P8) — the review surface: served-often-never-cited and never-served.
        // Never syncs, like brief/ask/cite (P1) — it reads the local, per-machine log.
        checkFlags('principles list', flags);
        const review = usageReview({ dir });
        if (flags.json) { json(review); return; }
        if (review.ignored.length) {
          console.log('served, never cited:');
          for (const r of review.ignored) console.log(`  ${r.id}  served ${r.served}× · last ${r.lastServed}`);
        }
        if (review.unused.length) {
          console.log('never served:');
          for (const r of review.unused) console.log(`  ${r.id}`);
        }
        if (!review.ignored.length && !review.unused.length) console.log('• nothing to review');
        return;
      }

      if (sub === 'list') {
        checkFlags('principles list', flags);
        // Phase 27 (P6, C9) — `--no-sync` is the read-only-consumer path: no lock dir,
        // no git, no write of ANY kind, so a store `chmod -R a-w`'d (or one this process
        // has no write access to at all, e.g. a forge server reading another user's
        // store) can still be listed. Every other behaviour is unchanged.
        if (!flags['no-sync']) await principlesSync(dir);
        const { entries, damaged } = loadPrinciples(dir);
        for (const d of damaged) console.error(`⚠ damaged entry ${d.file}: ${d.error}`);
        const status = flags.all ? null
          : flags.proposed ? 'proposed'
          : flags.rejected ? 'rejected'
          : flags.accepted ? 'accepted'
          : 'accepted';
        // Every entry carries `sightings` (default []) and `sightingCount` (P6). The
        // proposed queue additionally carries `matches`/`groupWith` — the per-item data
        // a review needs (C11) — via `buildReviewQueue`, which already filters to
        // proposed-only. Accepted entries also carry `canonClash` (D5, P6) — a
        // candidate against the project's canon, never resolved automatically.
        const pctx = projectContext(process.cwd());
        const withClash = clashesFor(entries.filter((e) => e.status === 'accepted'), pctx);
        const clashById = new Map(withClash.map((e) => [e.id, e.clash]));
        const enriched = entries.map((e) => {
          const sightings = e.sightings ?? [];
          const canonClash = clashById.get(e.id) || [];
          return { ...e, sightings, sightingCount: sightings.length, canonClash };
        });
        const shown = status === 'proposed'
          ? buildReviewQueue(entries)
          : status === null ? enriched : enriched.filter((e) => e.status === status);
        if (flags.json) { json(shown); return; }
        if (!shown.length) {
          console.log('• no principles yet');
        } else {
          for (const e of shown) {
            console.log(indexLine(e));
            if (e.canonClash && e.canonClash.length) {
              console.log(`  ↳ canon may override: ${e.canonClash.map((c) => c.ref).join(', ')}`);
            }
            if (status !== 'proposed') continue;
            const parts = [];
            if (e.sightingCount) parts.push(`seen again ${e.sightingCount}`);
            const rejectedMatch = e.matches.find((m) => m.status === 'rejected');
            if (rejectedMatch) parts.push(`rejected match ${rejectedMatch.id} ("${rejectedMatch.reason}")`);
            const overlaps = e.matches.filter((m) => m.match === 'overlap');
            if (overlaps.length) {
              const ids = overlaps.map((o) => o.id).join(', ');
              const tokens = [...new Set(overlaps.flatMap((o) => o.shared))].join(', ');
              parts.push(`overlaps ${ids} on ${tokens}`);
            }
            if (e.groupWith.length) parts.push(`group: ${e.groupWith.join(', ')}`);
            if (parts.length) console.log(`  ↳ ${parts.join(' · ')}`);
          }
        }
        const proposedCount = entries.filter((e) => e.status === 'proposed').length;
        if (status !== null && status !== 'proposed' && proposedCount) {
          console.log(`• ${proposedCount} proposed awaiting review — ac principles list --proposed`);
        }
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'show') {
        checkFlags('principles show', flags);
        if (!flags['no-sync']) await principlesSync(dir);
        let resolved;
        try { resolved = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const sightings = resolved.sightings ?? [];
        const entry = { ...resolved, sightings, sightingCount: sightings.length };
        if (flags.json) { json(entry); return; }
        const statusLine = entry.reason ? `${entry.status} — ${entry.reason}`
          : entry.supersededBy ? `${entry.status} — superseded by ${entry.supersededBy}`
          : entry.mergedInto ? `${entry.status} — into ${entry.mergedInto}`
          : entry.status;
        console.log(`${entry.id}  ${statusLine}`);
        console.log(`kind: ${entry.kind}/${entry.strength}`);
        const scopeParts = [];
        if (entry.scopes.stack.length) scopeParts.push(`stack: ${entry.scopes.stack.join(', ')}`);
        if (entry.scopes.files.length) scopeParts.push(`files: ${entry.scopes.files.join(', ')}`);
        if (entry.scopes.work.length) scopeParts.push(`work: ${entry.scopes.work.join(', ')}`);
        if (scopeParts.length) console.log(scopeParts.join('  '));
        console.log('');
        console.log(entry.statement);
        if (entry.why) { console.log(''); console.log(entry.why); }
        if (entry.source) {
          const s = entry.source;
          const pointers = [s.session && `session ${s.session}`, s.project && `project ${s.project}`, s.ref, s.at].filter(Boolean);
          console.log('');
          console.log(`source: ${pointers.join(' · ')}`);
          if (s.excerpt) console.log(`  "${s.excerpt}"`);
        }
        if (entry.promotions.length) {
          console.log('');
          console.log('promotions:');
          for (const p of entry.promotions) console.log(`  ${p.project} (${p.as} ${p.ref}) — ${p.at}`);
        }
        if (entry.history.length) {
          console.log('');
          console.log('history:');
          for (const h of entry.history) console.log(`  ${h.at}  ${h.action}${h.reason ? ` — ${h.reason}` : ''}`);
        }
        if (entry.sightings.length) {
          console.log('');
          console.log(`sightings (${entry.sightings.length}):`);
          for (const s of entry.sightings) {
            const pointers = [
              s.session && `session ${s.session}`, s.project && `project ${s.project}`, s.ref, s.at,
              s.mergedFrom && `from ${s.mergedFrom}`,
            ].filter(Boolean);
            console.log(`  ${pointers.join(' · ')}`);
            if (s.excerpt) console.log(`    "${s.excerpt}"`);
          }
        }
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'accept') {
        checkFlags('principles accept', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        let statement, why;
        if (flags.edit) {
          const initial = `${target.statement}\n\n${target.why || ''}\n`;
          let result;
          try { result = editText(initial, { env: process.env }); } catch (e) { die(e.message); }
          // git's own commit-template rule: unedited text refuses rather than accepting
          // the proposal verbatim under the guise of having reworded it.
          if (!result.changed) die('accept --edit: nothing changed — the proposal was not reworded');
          ({ statement, why } = parseEditedPrinciple(result.text));
        } else if (flags.statement !== undefined) {
          statement = typeof flags.statement === 'string' ? flags.statement : '';
          why = typeof flags.why === 'string' ? flags.why : undefined;
        }
        let entry;
        try { entry = await acceptPrinciple(dir, target.id, { statement, why }); } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} → accepted`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'reject') {
        checkFlags('principles reject', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        let entry;
        try { entry = await rejectPrinciple(dir, target.id, { reason }); } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} → rejected`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'retire') {
        checkFlags('principles retire', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        let entry;
        try { entry = await retirePrinciple(dir, target.id, { reason }); } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} → retired`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'supersede') {
        checkFlags('principles supersede', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const by = typeof flags.by === 'string' ? flags.by : '';
        let entry;
        try { entry = await supersedePrinciple(dir, target.id, { by }); } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} → superseded by ${entry.supersededBy}`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'amend') {
        checkFlags('principles amend', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        let statement, why;
        if (flags.edit) {
          const initial = `${target.statement}\n\n${target.why || ''}\n`;
          let result;
          try { result = editText(initial, { env: process.env }); } catch (e) { die(e.message); }
          if (!result.changed) die('amend --edit: nothing changed — nothing was amended');
          ({ statement, why } = parseEditedPrinciple(result.text));
        } else {
          if (typeof flags.statement === 'string') statement = flags.statement;
          if (typeof flags.why === 'string') why = flags.why;
        }
        const kind = typeof flags.kind === 'string' ? flags.kind : undefined;
        const strength = typeof flags.strength === 'string' ? flags.strength : undefined;
        const stackVals = flagValues(tail, 'stack');
        const filesVals = flagValues(tail, 'files');
        const workVals = flagValues(tail, 'work');
        let entry;
        try {
          entry = await amendPrinciple(dir, target.id, {
            reason, statement, why, kind, strength,
            stack: stackVals.length ? stackVals : undefined,
            files: filesVals.length ? filesVals : undefined,
            work: workVals.length ? workVals : undefined,
          });
        } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} amended`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'promote') {
        checkFlags('principles promote', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        if (target.status !== 'accepted') {
          die(`cannot promote principle "${target.id}" — it is ${target.status}, not accepted (only an accepted principle can be promoted)`);
        }
        const as = typeof flags.as === 'string' ? flags.as : 'decision';
        if (as !== 'decision' && as !== 'convention') die(`invalid --as ${JSON.stringify(as)} (decision|convention)`);

        const r = root();
        const project = loadState(r).project || basename(r);
        let ref;
        if (as === 'decision') {
          // Reuse `ac decision add`'s own refusal/⚠ reporting rather than a thinner copy —
          // see the `case 'decision'` block above for why each of these matters.
          const res = await addDecision(r, { title: target.statement, why: target.why || '' });
          dieOnRefusedAdd(res);
          ref = res.id;
          const tag = res.source === 'remote' ? `[shared: ${res.branch}]` : '[local]';
          console.log(`✓ promoted ${target.id} → ${res.id} ${tag}${res.existing ? ' · already recorded, nothing added' : ''}`);
          if (res.adr) console.log(adrLine(res.adr));
          if (res.publishedConventions) console.log(`✓ published CONVENTIONS.md to ${res.branch}`);
          if (res.conventionsRefused) {
            const c = res.conventionsRefused;
            console.error(
              `⚠ did NOT publish ${c.file} — ${c.reason}. ` +
                `Reconcile first: \`${c.fixes[0]}\` takes the registry's copy (yours is replaced, so keep your edit), ` +
                `then re-apply it and \`${c.fixes[1]}\` to publish deliberately.`,
            );
          }
          if (res.preserved && res.preserved.length) {
            console.error(`⚠ carried ${res.preserved.length} local-only decision(s) into the shared log: ${res.preserved.join(', ')}`);
          }
          if (res.duplicates && res.duplicates.length) {
            for (const d of res.duplicates) {
              console.error(`⚠ duplicate decision "${d.title}": ${d.ids.join(', ')} — run \`ac canon dedupe\` to collapse.`);
            }
          }
        } else {
          const bullet = `- ${target.statement}` + (target.why ? ` — ${target.why}` : '');
          await appendConvention(r, bullet);
          ref = 'convention';
          console.log(`✓ promoted ${target.id} → CONVENTIONS.md`);
          console.log('• publish it to the team: ac canon push');
        }

        try {
          await recordPromotion(dir, target.id, { project, path: r, as, ref });
        } catch (e) { die(e.message); }
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'remote') {
        checkFlags('principles remote', flags);
        const url = pos[1];
        if (url) {
          // `setRemote`'s own lock is `<dir>/.lock` — `mkdirSync` it first so a store that
          // has never been written to (this machine's very first `principles` command)
          // does not fail to acquire a lock whose parent directory does not exist yet.
          mkdirSync(dir, { recursive: true });
          let res;
          try { res = await setRemote(dir, url); } catch (e) { die(e.message); }
          console.log(`✓ principles remote set: ${url}`);
          reportPrinciplesSync(res);
          reportPrinciplesConflicts(dir);
          return;
        }
        await principlesSync(dir);
        const remote = getRemote(dir);
        console.log(remote || '• local only — no remote');
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'resolve') {
        checkFlags('principles resolve', flags);
        await principlesSync(dir);
        if (!pos[1]) die('usage: ac principles resolve <id> [--take mine|theirs|entry|copy]');
        // a unique prefix works here like on every other verb (phase-22 verify, C6)
        let id = pos[1];
        const open = [...new Set(openConflicts(dir).map((c) => c.id))];
        if (!open.includes(id)) {
          const hits = open.filter((c) => c.startsWith(id));
          if (hits.length > 1) die(`ambiguous id "${id}" — matches ${hits.join(', ')}`);
          if (hits.length === 1) id = hits[0];
        }
        const take = typeof flags.take === 'string' ? flags.take : 'mine';
        if (!['mine', 'theirs', 'entry', 'copy'].includes(take)) die(`--take must be mine, theirs, entry or copy, got "${take}"`);
        let res;
        try { res = await resolveConflict(dir, id, { take }); } catch (e) { die(e.message); }
        console.log(`✓ resolved conflict on ${id} (kept the ${res && res.kept === 'copy' ? 'conflict copy' : 'entry'}${take === 'mine' || take === 'theirs' ? ` — ${take}` : ''})`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'match') {
        checkFlags('principles match', flags);
        await principlesSync(dir);
        const statement = pos.slice(1).join(' ').trim();
        if (!statement) die('usage: ac principles match "<statement>" [--json]');
        const result = matchPrinciple(dir, statement);
        if (flags.json) { json(result); return; }
        if (!result.exact.length && !result.overlap.length) {
          console.log('• no candidates');
        } else {
          for (const m of result.exact) {
            console.log(`exact    ${m.id}  ${m.status}${m.reason ? ` — ${m.reason}` : ''}`);
          }
          for (const m of result.overlap) {
            console.log(`overlap  ${m.id}  ${m.status}${m.reason ? ` — ${m.reason}` : ''}  matched on: ${m.shared.join(', ')}`);
          }
        }
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'sight') {
        checkFlags('principles sight', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const fromSession = typeof flags['from-session'] === 'string' ? flags['from-session'] : undefined;
        const fromProject = typeof flags['from-project'] === 'string' ? flags['from-project'] : undefined;
        const fromRef = typeof flags['from-ref'] === 'string' ? flags['from-ref'] : undefined;
        const excerpt = typeof flags.excerpt === 'string' ? flags.excerpt : undefined;
        const source = fromSession || fromProject || fromRef || excerpt
          ? { session: fromSession, project: fromProject, ref: fromRef, excerpt }
          : undefined;
        let result;
        try { result = await recordSighting(dir, target.id, { source }); } catch (e) { die(e.message); }
        console.log(`✓ sighting recorded on ${result.entry.id} (${result.entry.status}) — ${(result.entry.sightings || []).length} total`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'reopen') {
        checkFlags('principles reopen', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        let entry;
        try { entry = await reopenPrinciple(dir, target.id, { reason }); } catch (e) { die(e.message); }
        console.log(`✓ principle ${entry.id} → proposed (reopened)`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'merge') {
        checkFlags('principles merge', flags);
        await principlesSync(dir);
        let target;
        try { target = resolvePrinciple(dir, pos[1]); } catch (e) { die(e.message); }
        const into = typeof flags.into === 'string' ? flags.into : '';
        let result;
        try { result = await mergePrinciple(dir, target.id, { into }); } catch (e) { die(e.message); }
        console.log(`✓ merged ${result.merged.id} into ${result.survivor.id} — kept ${result.survivor.id}, folded ${result.merged.id}'s evidence in as sightings`);
        await principlesSync(dir);
        reportPrinciplesConflicts(dir);
        return;
      }

      // (P1/D1) — brief/ask/cite never call `principlesSync`: they sit on the hot path
      // of every agent task and every session start, and a hook must never wait on a
      // `git fetch`. Open sync conflicts are still surfaced, but on STDERR, so a
      // shortlist on stdout stays clean for hooks and agents to consume directly.
      if (sub === 'brief') {
        checkFlags('principles brief', flags);
        const stage = typeof flags.stage === 'string' ? flags.stage : 'session';
        if (!Object.prototype.hasOwnProperty.call(STAGE_WORK, stage)) {
          die(`unknown --stage "${stage}" — valid stages: ${Object.keys(STAGE_WORK).join(', ')}`);
        }
        const work = flagValues(tail, 'work');
        // Split on comma, semicolon OR whitespace — the workflow scripts' claimedFiles()
        // (lib/waves.mjs/execute-phase.mjs) hands agents a task's files the same way, and
        // a `--files "a b"` from that instruction must scope exactly like `--files a,b`.
        const filesRaw = flagValues(tail, 'files').flatMap((f) => f.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean));
        const files = filesRaw.map((f) => (f.startsWith('./') ? f.slice(2) : f));
        const by = typeof flags.by === 'string' ? flags.by : 'cli';
        // #116 — `--part K/N`: part K of the brief packed into at most N hook-sized parts
        // (each under Claude Code's 10,000-character additionalContext cap). A part with
        // nothing in it prints nothing, so its hook adds no attachment.
        let part;
        if (flags.part !== undefined) {
          const m = /^(\d+)\/(\d+)$/.exec(String(flags.part));
          if (!m || +m[1] < 1 || +m[1] > +m[2]) die(`--part takes K/N with 1 ≤ K ≤ N (got "${flags.part}")`);
          part = { k: +m[1], n: +m[2] };
        }
        const result = await shortlist({
          dir, cwd: process.cwd(), stage, work: work.length ? work : undefined, files,
          rulesOnly: flags['rules-only'] === true, by, part,
        });
        if (flags.json) { json(result.json); return; }
        if (part && !result.text) return;
        if (result.text) console.log(result.text);
        else console.error(`• no principles in scope — stack: ${(result.ctx.stack || []).join(', ') || '(none)'}`);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'ask') {
        checkFlags('principles ask', flags);
        const question = pos.slice(1).join(' ').trim();
        if (!question) die('usage: ac principles ask "<question>" [--stage s] [--by role] [--json]');
        const stage = typeof flags.stage === 'string' ? flags.stage : 'ask';
        if (!Object.prototype.hasOwnProperty.call(STAGE_WORK, stage)) {
          die(`unknown --stage "${stage}" — valid stages: ${Object.keys(STAGE_WORK).join(', ')}`);
        }
        const by = typeof flags.by === 'string' ? flags.by : 'cli';
        const { results, text } = await askStore({ dir, cwd: process.cwd(), question, stage, by });
        if (flags.json) { json(results); return; }
        console.log(text);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'cite') {
        checkFlags('principles cite', flags);
        const refs = pos.slice(1);
        if (!refs.length) die('usage: ac principles cite <id>… [--stage s] [--by role]');
        const stage = typeof flags.stage === 'string' ? flags.stage : 'cli';
        const by = typeof flags.by === 'string' ? flags.by : 'cli';
        const { resolved, unresolved } = await cite({ dir, cwd: process.cwd(), refs, stage, by });
        for (const ref of unresolved) console.error(`⚠ could not resolve principle "${ref}"`);
        if (!resolved.length) die('no principle reference resolved — nothing was cited');
        console.log(`✓ cited ${resolved.length} principle(s)`);
        reportPrinciplesConflicts(dir);
        return;
      }

      if (sub === 'mine') {
        checkFlags('principles mine', flags);
        if (flags.all && flags.project) die('ac principles mine: --all and --project are mutually exclusive');

        if (flags.keep !== undefined && flags.advance === undefined) die('ac principles mine: --keep only goes with --advance <sweep-id>');
        if (typeof flags.advance === 'string' || flags.advance === true) {
          const sweepId = typeof flags.advance === 'string' ? flags.advance : pos[1];
          if (!sweepId) die('usage: ac principles mine --advance <sweep-id> [--keep <id,id,...>]');
          if (flags.keep === true) die('usage: ac principles mine --advance <sweep-id> --keep <id,id,...>');
          const keep = typeof flags.keep === 'string' ? flags.keep.split(',').map((k) => k.trim()).filter(Boolean) : [];
          let res;
          try {
            res = await advanceSweep({ storeDir: dir, id: sweepId, keep });
          } catch (e) { die(e.message); }
          console.log(`✓ advanced sweep ${sweepId}${res && res.kept ? ` — ${res.kept} turn(s) kept for later sweeps` : ''}`);
          return;
        }

        await principlesSync(dir);
        // Claude names a project's transcript dir after the path the session was STARTED
        // in, which may be the unresolved one: `process.cwd()` is already resolved
        // (macOS /var → /private/var), so a project reached through a symlink never
        // matched its own transcripts (C13). `$PWD` keeps the path as the shell spelled it —
        // used only when it really is this same directory, never trusted blindly.
        const bases = [];
        if (flags.project) {
          bases.push(resolve(String(flags.project)));
        } else {
          bases.push(process.cwd());
          const pwd = process.env.PWD;
          if (pwd && pwd !== process.cwd()) {
            try { if (realpathSync(pwd) === realpathSync(process.cwd())) bases.push(pwd); } catch { /* not this dir */ }
          }
        }
        const roots = [];
        for (const base of bases) {
          const root = flags.project ? base : (findAstroRoot(base) || base);
          roots.push(root);
          // realpathSync throws on a non-existent path — fall back to the given root
          // rather than dying on a read-only sweep (macOS /var vs /private/var, D-P2).
          try { roots.push(realpathSync(root)); } catch { /* keep root */ }
        }
        const scope = flags.all
          ? { mode: 'all', roots: [] }
          : { mode: 'project', roots: [...new Set(roots)] };
        let result;
        try {
          result = await sweep({ scope, rescan: !!flags.rescan, storeDir: dir });
        } catch (e) { die(e.message); }

        if (flags.json) { json(result); return; }

        if (result.nothingNew) {
          console.log(`• nothing new to mine (${result.sessions.scanned} session file(s) checked)`);
          return;
        }
        console.log(`• ${result.items.length} turn(s) from ${result.sessions.scanned} session file(s) — sweep ${result.sweep}`);
        for (const it of result.items) {
          const oneLine = it.text.replace(/\s+/g, ' ').trim();
          const shown = oneLine.length > 120 ? `${oneLine.slice(0, 119)}…` : oneLine;
          const n = it.sessions.length;
          console.log(`  ${it.id} [${n} session${n === 1 ? '' : 's'}${it.earlier ? ', earlier' : ''}] ${shown}`);
        }
        if (result.sightings.length) console.log(`• ${result.sightings.length} exact repeat(s) to record as sightings`);
        if (result.remaining) console.log(`• ${result.remaining} more turn(s) held for the next sweep`);
        const skippedTotal = result.skipped.malformed + result.skipped.unrecognised + result.skipped.oversized + result.skipped.stalePending;
        if (skippedTotal > 0) {
          console.log(`⚠ skipped ${skippedTotal} transcript line(s): ${result.skipped.malformed} malformed, ${result.skipped.unrecognised} unrecognised, ${result.skipped.oversized} oversized`);
        }
        return;
      }

      die(`unknown: ac principles ${sub} (add | list | show | accept | reject | retire | supersede | amend | promote | remote | resolve | match | sight | reopen | merge | brief | ask | cite | mine)`);
    }

    case 'agents-md': {
      const root = findRoot() || process.cwd();
      const written = writeAgentsMd(root);
      if (!written.length) console.log('• AGENTS.md already up to date');
      else console.log(`✓ updated ${written.join(' + ')} in ${root}`);
      return;
    }

    case 'init': {
      const cwd = process.cwd();
      const res = initPlanning(cwd, {
        name: typeof flags.name === 'string' ? flags.name : basename(cwd),
        vision: typeof flags.vision === 'string' ? flags.vision : '',
      });
      console.log(res.created ? `✓ ${res.message}` : `• ${res.message}`);
      if (res.agentsMd?.length) console.log(`✓ explained astro-code in ${res.agentsMd.join(' + ')}`);
      // ADR-035 — keep harness-created agent worktrees out of the user's index.
      //
      // Parallel executors are materialised under `.claude/worktrees/` as live git repos, so
      // a `git add -A` during a parallel phase commits them as embedded repos (reproduced in
      // benchmark #2). And `git add -A` mid-phase is NOT user error: committing plan artifacts
      // promptly is the correct defence against the shared-tree stash hazard, so users will do
      // it. Lives HERE and not in initPlanning() deliberately — lib must not write outside
      // `.astrocode/`; doing so dirtied the tree for every lib consumer and made `ac flow
      // branch` refuse straight after a scaffold.
      if (res.created) {
        try {
          const gi = join(cwd, '.gitignore');
          const existing = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
          if (!/^\.claude\/worktrees\/?\s*$/m.test(existing)) {
            const block = '# astro-code: harness-created agent worktrees — never commit these\n.claude/worktrees/\n';
            writeFileSync(gi, existing ? existing.replace(/\n*$/, '\n') + '\n' + block : block);
            console.log('✓ .gitignore: ignoring .claude/worktrees/');
          }
        } catch { /* best-effort — an unwritable .gitignore must never fail init */ }
      }
      return;
    }

    // ADR-036 — warn when local HEAD has diverged from its upstream before a parallel run.
    //
    // The harness creates each parallel executor's worktree by forking `origin/<branch>`,
    // NOT local HEAD. So every commit that exists locally but not on the remote makes an
    // entire wave's branches read as STALE at integration time: ADR-015 refuses to
    // cherry-pick them (correctly — a clean pick proves nothing off a stale base), the heal
    // ladder re-runs every task sequentially, and the phase still reports PASS. Benchmark #2
    // lost 17 task-executions this way across three phases; the one phase that launched with
    // HEAD == upstream healed 0 of 11.
    //
    // astro-code cannot fix the fork base — `isolation: 'worktree'` exposes no control and
    // the workflow script runs no git (ADR-008). But the condition is one cheap comparison,
    // and the ONLY trace it otherwise leaves is `executed` exceeding `tasks` in a JSON
    // payload nobody reads. Advisory by design: exit 0 always, print NOTHING when clean, and
    // never block a run the operator meant to make.
    case 'preflight': {
      const r = root();
      if (!isRepo(r)) return;
      const head = git(['rev-parse', 'HEAD'], { cwd: r });
      const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { cwd: r });
      if (head.status !== 0 || up.status !== 0) return; // no upstream to compare — nothing to say
      const upstream = up.stdout.trim();
      const upSha = git(['rev-parse', upstream], { cwd: r });
      if (upSha.status !== 0 || upSha.stdout.trim() === head.stdout.trim()) return; // in sync
      const ahead = git(['rev-list', '--count', `${upstream}..HEAD`], { cwd: r }).stdout.trim() || '?';
      const behind = git(['rev-list', '--count', `HEAD..${upstream}`], { cwd: r }).stdout.trim() || '?';
      console.error(
        `⚠ HEAD has diverged from ${upstream} (ahead ${ahead}, behind ${behind}).\n` +
          `  Parallel executor worktrees fork from ${upstream}, not from local HEAD — so an entire\n` +
          `  wave can come back STALE, get re-run through the heal ladder, and still report PASS.\n` +
          `  Fix: \`git push\` (or pull) so they match, and avoid committing while a phase runs.\n` +
          `  Or skip the parallel path entirely: \`ac config set use_worktrees false\`.`,
      );
      return;
    }

    // ADR-050/052 layer 3: an advisory net for the lanes a criterion never reaches
    // (`/astro-fast`, or any run that skips the verifier). Own case arm, not folded
    // into `preflight`'s — same posture (exit 0 always, silent when clean, never
    // blocks a run) but a distinct verb with its own flag and its own debt filing.
    // The engine lives in lib/fixtures.mjs (D2 — testable, reusable); this is a
    // thin dispatcher that relays its output verbatim to stdout.
    case 'fixtures': {
      const sub = pos[0];
      if (sub !== 'check') die(`unknown fixtures subcommand "${sub ?? ''}" — try: ac fixtures check`);
      checkFlags('fixtures check', flags);
      const r = root();
      const result = await runFixturesCheck(r, { phase: flags.phase });
      if (result.lines.length) console.log(result.lines.join('\n'));
      return;
    }

    case 'status': {
      const r = root();
      const now = Math.floor(Date.now() / 1000);
      // phase 43 — machine-readable "where am I, what next", read-only and offline: it returns
      // BEFORE readRegistry (a git fetch, ~3 s) so a UI polling it stays fast.
      if (flags.json) { json(statusJson(r, now)); return; }
      const st = loadState(r) || {};
      const rm = loadRoadmap(r);
      const reg = readRegistry(r);
      console.log(`Project:   ${st.project ?? '?'}`);
      console.log(`Status:    ${st.status ?? '?'}`);
      console.log(`Milestone: ${rm.milestone}   (active phase: ${st.active_phase ?? '—'})`);
      const regState = reg.unreachable ? `unreachable — could not read ${registryBranch(r)} from origin (not the same as empty)`
        : !reg.available ? 'no origin remote — add one, then `ac registry init`'
        : reg.registry.claims.length ? `${registryBranch(r)} @ origin (team-coordinated)`
        : 'origin present, not initialized — run `ac registry init`';
      console.log(`Registry:  ${regState}`);
      {
        const lm = localModelSession();
        if (lm.local) console.log(`Models:    session model on every role — local model (${lm.why})`);
      }
      // #37 — planned milestones and what is already scheduled into them; and any phase that
      // references a milestone the registry never claimed (#32's add case, for projects
      // that reached that state before the check existed)
      if (reg.available && reg.registry.claims.length) {
        const ms = milestoneClaims(reg.registry);
        for (const c of waitingMilestones(reg.registry, st?.active_milestone ?? rm.milestone)) {
          const ph = rm.phases.filter((p) => p.milestone === c.number).map((p) => p.number);
          console.log(`Planned:   milestone ${c.number}${c.name ? ` "${c.name}"` : ''}${ph.length ? ` — phases ${ph.join(', ')}` : ' — nothing assigned yet'}  (\`ac milestone activate ${c.number}\`)`);
        }
        const unclaimed = [...new Set(rm.phases.map((p) => p.milestone).filter((m) => m != null && !ms.has(m)))];
        for (const m of unclaimed) {
          const ph = rm.phases.filter((p) => p.milestone === m).map((p) => p.number);
          console.log(`  ⚠ milestone ${m} is not claimed on the registry, but phases ${ph.join(', ')} reference it — \`ac milestone new --planned --number ${m}\``);
        }
      }
      // #35 — one line when the committed canon has drifted from the registry's copy
      if (reg.available && reg.files && reg.files['DECISIONS.md'] != null) {
        const { conventions, decisions } = loadCanon(r);
        const d = canonDrift({
          localDecisions: decisions,
          registryDecisions: reg.files['DECISIONS.md'],
          localConventions: conventions || null,
          registryConventions: reg.files['CONVENTIONS.md'] ?? null,
        });
        if (!d.ok) {
          const n = d.drift.length;
          console.log(`  ⚠ canon differs from the registry: ${n ? `${n} decision(s)` : ''}${n && d.conventions !== 'same' ? ', ' : ''}${d.conventions !== 'same' ? 'CONVENTIONS.md' : ''} — \`ac canon check\` names them`);
        }
      }
      // #32 — the roadmap and the registry both carry each phase's milestone, and nothing
      // compared them: a diverged claim was visible only to someone who ran `registry show`.
      for (const d of reg.available ? claimDrift(rm, reg.registry) : []) {
        console.log(`  ⚠ phase ${d.number} is milestone ${d.roadmap} in the roadmap but ${d.registry} on the registry — ` +
          `\`ac phase milestone ${d.number} ${d.roadmap}\` realigns them`);
      }
      {
        // the same rule the banner prints (nextAction), plus siblings; never re-derived here
        const ns = statusJson(r, now);
        console.log(`Next:      ${ns.next ?? 'wait for the running /astro-execute'}${ns.siblings.length ? `  (also ${ns.siblings.join(', ')})` : ''}`);
      }
      console.log('Phases:');
      if (!rm.phases.length) console.log('  (none)');
      const fcPending = new Set(pendingPhases(r, rm.phases).map((p) => p.number));
      for (const ph of rm.phases) {
        const planned = isPhasePlanned(r, ph.slug) ? 'planned' : 'not planned';
        // Show the discuss state for open, unplanned phases — the signal that
        // routes the next suggestion to /astro-discuss before /astro-plan.
        const discuss = ph.status !== 'complete' && !isPhasePlanned(r, ph.slug)
          ? (phaseContextStatus(r, ph.slug) === 'ready' ? ' · discussed' : ' · undiscussed')
          : '';
        console.log(`  ${String(ph.number).padStart(2, '0')}  ${ph.status.padEnd(9)} ${ph.name}  (${planned}${discuss})${fcPending.has(ph.number) ? ' · fast-verified, full check pending' : ''}`);
      }
      if (st.blockers?.length) console.log(`Blockers:  ${st.blockers.length}`);
      // Passive visibility. A register you have to remember to open is a register you
      // stop opening, so the count rides along on the command already run constantly.
      const debt = openDebt(r);
      if (debt.length) {
        // `staleDebt` is the age-or-file-gone union; status keeps the two counts apart.
        const aged = debt.filter((d) => debtAgeDays(d) >= STALE_DAYS).length;
        const gone = missingFileDebt(r).length;
        const flagged = [aged ? `${aged} stale` : '', gone ? `${gone} file gone` : ''].filter(Boolean).join(', ');
        console.log(`Debt:      ${debt.length} open${flagged ? ` (${flagged})` : ''}  — \`ac debt list${gone ? ' --stale' : ''}\``);
      }
      // Phase 54 (D3): ONE line naming each open deferred fix; absent when there are none.
      const deferred = deferredFixes(r);
      if (deferred.length) {
        console.log(`Deferred:  ${deferred.map((f) => `${f.id} (${String(f.deferred_from.phase).match(/^\d+/)?.[0] ?? f.deferred_from.phase} ${f.deferred_from.criterion})`).join(', ')}  — \`ac fix list\``);
      }
      // Phase 61 (lean only): the open points of the lean limit, and each phase waiting for the human.
      if (leanMode(r)) {
        const nn = (slug) => String(slug).match(/^\d+/)?.[0] ?? slug;
        const points = leanFixes(r);
        if (points.length) {
          console.log(`Open points: ${points.length} — ${points.map((f) => `${f.id} (${nn(f.lean_from.phase)} ${f.lean_from.criterion})`).join(', ')}  — \`ac fix list\``);
        }
        for (const p of loadRoadmap(r).phases.filter((x) => x.status !== 'complete')) {
          const l = leanOf(r, p.slug);
          if (l?.state === 'blocked') console.log(`Waiting:   phase ${nn(p.slug)} waits for the human — serious unmet after the lean re-check: ${l.blocking.join(', ') || l.error || 'the targeted tests'}`);
        }
      }
      // Same posture as Debt: suppressed at zero, and never throws on a project whose
      // .astrocode/ predates this phase and has no backlog.json at all — openBacklog
      // reads an absent file as a true empty, not a damaged one.
      const back = openBacklog(r);
      if (back.length) {
        console.log(`Backlog:   ${back.length} open  — \`ac backlog list\``);
      }
      return;
    }

    case 'state': {
      const r = root();
      if (pos[0] === 'get') {
        const st = loadState(r) || {};
        if (pos[1]) json(st[pos[1]] ?? null);
        else json(st);
      } else if (pos[0] === 'set') {
        const [, key, ...valParts] = pos;
        if (!key) die('usage: ac state set <key> <value>');
        const raw = valParts.join(' ');
        let value = raw;
        try { value = JSON.parse(raw); } catch { /* keep as string */ }
        const next = await updateState(r, (s) => ({ ...s, [key]: value }));
        json({ [key]: next[key] });
        // Execute step 2 (and /astro-fast) record the active phase; on a feature branch that also ties it
        // (phase 58). stderr only, so the JSON above and the exit code are untouched.
        if (key === 'active_phase') {
          const ap = findPhase(r, String(value));
          if (ap) autoTieNote(r, ap.number);
        }
      } else {
        die('usage: ac state <get|set> …');
      }
      return;
    }

    // The live "what's happening" verb the statusline + SessionStart banner surface.
    // Stored as { text, at } so the renderers can expire a stale verb (a command that
    // crashed before clearing). Silent on success — it's called from command steps.
    case 'activity': {
      const r = root();
      // A command run while another still holds the slot (a discuss beside an executing phase)
      // keeps that verb as `prev`, and its clear puts it back, so the run underneath never loses
      // its live status. A `prev` past the TTL is dropped rather than revived.
      const now = Math.floor(Date.now() / 1000);
      const fresh = (a) => a && typeof a === 'object' && typeof a.text === 'string' && a.text
        && typeof a.at === 'number' && now - a.at <= ACTIVITY_TTL_SECONDS;
      if (pos[0] === 'clear' || pos[0] === 'off') {
        await updateState(r, (s) => ({ ...s, activity: fresh(s.activity?.prev) ? s.activity.prev : null }));
      } else {
        const text = pos.join(' ').trim();
        if (!text) die('usage: ac activity <text> | clear');
        await updateState(r, (s) => {
          const cur = fresh(s.activity) ? s.activity : null;
          // the same verb again refreshes it; a different one stacks one level over it
          const prev = cur && cur.text !== text ? { text: cur.text, at: cur.at } : (cur?.prev ?? undefined);
          return { ...s, activity: { text, at: now, ...(fresh(prev) ? { prev } : {}) } };
        });
      }
      return;
    }

    case 'roadmap': {
      const r = root();
      if (pos[0] === 'render') {
        renderRoadmap(r);
        console.log(`✓ wrote ${paths(r).roadmapMd}`);
      } else {
        const rm = loadRoadmap(r);
        json(rm);
      }
      return;
    }

    case 'milestone': {
      const r = root();
      if (pos[0] === 'new') {
        checkFlags('milestone new', flags);
        const name = typeof flags.name === 'string' ? flags.name : pos.slice(1).join(' ').trim();
        const planned = flags.planned === true;
        let number;
        if (flags.number !== undefined) {
          // #37 — the guarded repair: ratify a milestone the roadmap ALREADY uses but the
          // registry never claimed. Only when phases reference it, and never over a claim.
          if (!planned) die('--number is only for `ac milestone new --planned` (the one-time repair)');
          number = Number(flags.number);
          if (!Number.isInteger(number) || number < 1) die(`--number must be a positive integer, got "${flags.number}"`);
          const refs = (loadRoadmap(r).phases || []).filter((ph) => ph.milestone === number).map((ph) => ph.number);
          if (!refs.length) {
            const claims = milestoneClaims(readRegistry(r).registry);
            const next = Math.max(0, ...claims.keys()) + 1;
            die(`no phase on the roadmap references milestone ${number}, so there is nothing to repair — ` +
              `\`ac milestone new --planned\` claims the next free number (${next})`);
          }
          console.log(`claiming ${number}: referenced by phase${refs.length > 1 ? 's' : ''} ${refs.join(', ')}`);
        }
        const res = claim({ root: r, type: 'milestone', name, status: planned ? 'planned' : 'active', number });
        if (res.source === 'error') die(res.error);
        if (planned) {
          // declared as a destination — the project stays on its current milestone
          const cur = (loadState(r) || {}).active_milestone ?? loadRoadmap(r).milestone;
          console.log(`✓ milestone ${res.number}${name ? ` "${name}"` : ''} planned [${res.source}] — the project stays on milestone ${cur}`);
          console.log(`  assign work with \`--milestone ${res.number}\`; start it with \`ac milestone activate ${res.number}\``);
          warnNameMatches(res.matches, gitIdentity(r).owner);
          return;
        }
        await updateState(r, (s) => ({ ...s, active_milestone: res.number, status: 'planning' }));
        await setMilestone(r, res.number);
        console.log(`✓ milestone ${res.number}${name ? ` "${name}"` : ''} [${res.source}] — ${res.message ?? ''}`);
        for (const c of waitingMilestones(readRegistry(r).registry, res.number)) {
          console.log(c.status === 'planned'
            ? `  note: milestone ${c.number}${c.name ? ` "${c.name}"` : ''} is planned — \`ac milestone activate ${c.number}\` starts a planned milestone instead`
            : `  note: milestone ${c.number}${c.name ? ` "${c.name}"` : ''} is waiting — \`ac milestone activate ${c.number}\` starts it instead`);
        }
        warnNameMatches(res.matches, gitIdentity(r).owner);
      } else if (pos[0] === 'activate') {
        // #37 — the separate step that moves the project into a planned milestone
        checkFlags('milestone activate', flags);
        const n = Number(pos[1]);
        if (!Number.isInteger(n) || n < 1) die('usage: ac milestone activate <n>');
        const prev = (loadState(r) || {}).active_milestone ?? loadRoadmap(r).milestone;
        if (prev === n) { console.log(`• milestone ${n} is already the active one`); return; }
        const act = activateMilestone({ root: r, number: n });
        if (!act.ok) die(act.error);
        await updateState(r, (s) => ({ ...s, active_milestone: n, status: 'planning', active_phase: null }));
        await setMilestone(r, n);
        console.log(`✓ milestone ${n}${act.name ? ` "${act.name}"` : ''} is now active${act.source === 'remote' ? ` [${act.branch}]` : ' (no shared registry — local only)'}`);
        const left = (loadRoadmap(r).phases || []).filter((ph) => ph.milestone === prev && ph.status !== 'complete');
        if (left.length) {
          console.log(`  milestone ${prev} still has ${left.length} unfinished phase(s): ${left.map((ph) => ph.number).join(', ')} — they stay on the roadmap`);
        }
      } else if (pos[0] === 'rename') {
        // #78 — a milestone name has no slug or path, so it can be corrected at any status
        checkFlags('milestone rename', flags);
        const n = Number(pos[1]);
        const name = pos.slice(2).join(' ').trim();
        if (!Number.isInteger(n) || n < 1 || !name) die('usage: ac milestone rename <n> "<name>"');
        const ren = renameMilestone({ root: r, number: n, name });
        if (!ren.ok) die(ren.error);
        if (ren.unchanged) { console.log(`• milestone ${n} is already named "${name}"`); return; }
        console.log(`✓ milestone ${n} renamed ${ren.previous ? `"${ren.previous}"` : '(unnamed)'} → "${name}" [${ren.branch}]`);
        warnNameMatches(ren.matches, gitIdentity(r).owner);
      } else if (pos[0] === 'check') {
        const name = pos.slice(1).join(' ').trim();
        if (!name) die('usage: ac milestone check "<name>"');
        const mres = findNameMatches(r, { type: 'milestone', name });
        if (!mres.available) console.error('• no coordinated remote — cannot check across the team');
        else if (!mres.matches.length) console.log(`✓ no milestone named like "${name}" in the registry`);
        else {
          const me = gitIdentity(r).owner;
          console.log(`possible matches for "${name}":`);
          for (const m of mres.matches) {
            const who = m.owner === me ? `${m.owner} (you)` : m.owner;
            console.log(`  - ${m.match}: "${m.name}" — milestone ${m.number} by ${who} on ${m.branch}`);
          }
        }
      } else if (pos[0] === 'complete') {
        // A milestone close archives every phase on the roadmap, so "every phase is
        // complete" must be enforced here, not left as prose in the skill (#29) —
        // `complete` is the human gate, and archiving over it would be the one place
        // that gate could be skipped. `--force` archives unfinished phases on purpose.
        checkFlags('milestone complete', flags);
        // Only the closing milestone's own phases gate it (#29 follow-up): a phase scheduled
        // for a later milestone is not unfinished work of this one, and is not archived.
        const closing = loadRoadmap(r)?.milestone;
        const planned = plannedMilestones(r);
        const unfinished = (loadRoadmap(r)?.phases || [])
          .filter((ph) => belongsToMilestone(ph, closing, planned) && ph.status !== 'complete');
        if (unfinished.length && !flags.force) {
          const list = unfinished.map((ph) => `  ${String(ph.number).padStart(2, '0')}  ${ph.status.padEnd(9)} ${ph.name}`).join('\n');
          die(`${unfinished.length} phase(s) are not complete — refusing to archive them:\n${list}\n` +
            '  finish them (/astro-accept), or pass --force to archive them unfinished');
        }
        const arch = await completeMilestone(r);
        const released = markComplete({ root: r, milestone: arch.milestone });
        await updateState(r, (s) => ({ ...s, status: 'milestone-complete', active_phase: null }));
        console.log(`✓ milestone ${arch.milestone} complete — archived ${arch.archived} phase(s) → ${arch.archiveDir}`);
        if (arch.kept) console.log(`  kept ${arch.kept} phase(s) scheduled for a later milestone on the roadmap`);
        if (released.ok && released.source === 'remote') console.log(`  retired ${released.changed} registry claim(s)`);
        // #76 — a milestone already claimed and waiting is the next cycle; claiming another
        // with `milestone new` would skip it
        const waiting = released.ok && released.source === 'remote' ? waitingMilestones(readRegistry(r).registry, arch.milestone) : [];
        for (const c of waiting) {
          console.log(`  milestone ${c.number}${c.name ? ` "${c.name}"` : ''} is waiting — start it with \`ac milestone activate ${c.number}\``);
        }
        console.log(waiting.length ? '  or claim a new one with `ac milestone new`' : '  start the next cycle with `ac milestone new`');
      } else if (pos[0] === 'verify') {
        // ADR-094 — the milestone full check. Runs the suite once and every phase's Cheap: commands at the
        // tip, opens one fix per failure (deduplicated), never starts a verifier. Exit 1 on any failure.
        checkFlags('milestone verify', flags);
        let res;
        try { res = await runFullCheck(r); } catch (e) { die(e.message); }
        if (flags.json) json(res);
        else {
          const at = String(res.tip).slice(0, 7);
          if (res.passed) console.log(`✓ milestone ${res.milestone} full check PASS on ${at}`);
          else {
            console.log(`✖ milestone ${res.milestone} full check FAIL on ${at} — ${res.failures.length} failure(s), ${res.fixes.length} fix(es) on file`);
            for (const f of res.failures.slice(0, 10)) {
              console.log(`  ${f.kind === 'criterion' ? `${f.criterion} (${String(f.phase).match(/^\d+/)?.[0] ?? f.phase})` : f.kind === 'test' ? f.test : 'suite'}: ${String(f.output).split('\n')[0].slice(0, 120)}`);
            }
            if (res.failures.length > 10) console.log(`  … ${res.failures.length - 10} more — see .astrocode/.local/full-checks/${res.tip}.json`);
            if (res.flaky.length) console.log(`• flaky (passed alone, no fix): ${res.flaky.join(', ')}`);
          }
        }
        for (const w of res.warnings ?? []) console.error(`⚠ ${w}`);
        if (!res.passed) process.exitCode = 1;
      } else if (pos[0] === 'repair') {
        // ADR-094 — one bounded repair re-check of a check-created fix, or the morning report.
        checkFlags('milestone repair', flags);
        if (pos[1] !== undefined) {
          let out;
          try { out = await repairFix(r, pos[1]); } catch (e) { die(e.message); }
          if (flags.json) json(out);
          else if (out.exhausted) console.log(`• exhausted ${out.id} — ${out.limit}/${out.limit} attempts used, a human takes it from here`);
          else console.log(out.passed ? `✓ fixed ${out.id} (attempt ${out.attempt}/${out.limit})` : `• still failing ${out.id} (attempt ${out.attempt}/${out.limit}) — output in ${out.log}`);
        } else {
          const rep = repairReport(r, { milestone: milestonePhases(r).milestone });
          if (flags.json) json(rep);
          else {
            for (const f of rep.fixed) console.log(`✓ fixed ${f.id}`);
            for (const f of rep.open) console.log(`• still open ${f.id} (${f.attempts}/${f.limit} attempts)`);
          }
        }
      } else if (pos[0] === 'harvest') {
        // Phase 23 (P5) — the retrospective sweep material for `/astro-complete-milestone`'s
        // principle sweep. Read-only: never mutates roadmap, state, or the principle store.
        // Defaults to the LIVE roadmap's current milestone; reads the archived snapshot once
        // that milestone has closed (lib/harvest.mjs's module header explains why the
        // archive, not the live project, is the source of truth after close).
        checkFlags('milestone harvest', flags);
        const nArg = pos[1] !== undefined ? Number(pos[1]) : undefined;
        if (pos[1] !== undefined && (!Number.isInteger(nArg) || nArg < 1)) {
          die('usage: ac milestone harvest [<n>] [--json]');
        }
        let result;
        try { result = await milestoneHarvest(r, nArg); } catch (e) { die(e.message); }
        if (flags.json) { json(result); return; }

        console.log(`milestone ${result.milestone} sweep material (${result.source === 'archive' ? 'archived' : 'live'})`);

        const { adrWindow, adrs, contexts, rejections, surprises, skipped } = result;
        const nothing = adrs.length === 0 && contexts.length === 0 && rejections.length === 0
          && surprises.length === 0 && !skipped.agentContexts && !skipped.agentRejections;
        if (nothing) { console.log('• nothing to sweep'); return; }

        if (adrWindow === null) {
          console.log(`⊡ ADRs not swept — milestone ${result.milestone} recorded no close date`);
        } else {
          console.log(`ADRs since ${adrWindow.since ? adrWindow.since.slice(0, 10) : 'the start'}`);
          for (const a of adrs) console.log(`  ${a.id}  ${a.title}`);
        }
        if (contexts.length) {
          console.log('CONTEXT (human)');
          for (const c of contexts) console.log(`  ${c.phase}  ${c.file}`);
        }
        if (rejections.length) {
          console.log('rejections (human)');
          for (const rj of rejections) console.log(`  ${rj.phase}  ${rj.reason}`);
        }
        if (surprises.length) {
          console.log('surprises');
          for (const s of surprises) console.log(`  ${s.phase}  ${s.signals.join(',')}${s.note ? `  ${s.note}` : ''}`);
        }
        if (skipped.agentContexts || skipped.agentRejections) {
          console.log(`• skipped: ${skipped.agentContexts} agent-captured CONTEXT, ${skipped.agentRejections} agent-signed rejection(s)`);
        }
      } else {
        die('usage: ac milestone <new [--name …] [--planned]|activate <n>|rename <n> "<name>"|check "<name>"|complete|verify|repair [<fix>]|harvest [<n>]>');
      }
      return;
    }

    // GitFlow branch automation (ADR-007, ADR-009, ADR-010).
    // `ac flow init` — ensure main + develop exist; idempotent.
    // `ac flow`      — create+switch to the milestone feature branch off develop.
    // Both commands delegate to lib/flow.mjs (thin git wrappers). Any thrown
    // Error is converted to die(msg) so the ✖ glyph + non-zero exit are guaranteed.
    // OPT-IN ONLY: lib/flow.mjs gates on gitflow.enabled — disabling it in config
    // blocks these commands with a clear actionable message.
    case 'flow': {
      const r = root();
      const sub = pos[0];
      if (sub === 'init') {
        // ac flow init — ensure develop exists off main; idempotent.
        const res = flowInit(r);
        if (res.warn) {
          console.log(res.message);
        } else {
          console.log(res.message);
        }
      } else if (sub == null) {
        // ac flow — create+switch to feature/m<N>-<slug> off develop.
        // The worktree base note: you must be on the feature branch before
        // running /astro-execute; ac flow lands you there. See lib/flow.mjs
        // WORKTREE BASE NOTE for details.
        const res = flowBranch(r);
        const verb = res.created ? 'created and switched to' : 'switched to';
        console.log(`✓ ${verb} "${res.branch}"`);
        if (!res.created) {
          console.log('  (branch already existed — switched without recreating)');
        }
        // Worktree-base reminder (PLAN t5 / ACCEPTANCE #7, todo #6): /astro-execute
        // forks one worktree per task from HEAD, so the user must be ON the feature
        // branch when they execute — say so explicitly, not just in a code comment.
        console.log(`• you are now on "${res.branch}" — run /astro-execute from here`);
      } else if (sub === 'pr') {
        // ac flow pr — push the current milestone feature branch and print (or
        // open) a PR targeting develop. Throws on gate/guard failures — die()
        // converts the Error to ✖ + non-zero exit so the caller sees a clean message.
        const res = flowPR(r);
        if (res.url) {
          console.log(`✓ pushed "${res.branch}" → open PR at:`);
          console.log(`  ${res.url}`);
        } else {
          console.log(`✓ pushed "${res.branch}" to origin`);
          console.log(`• open a PR from "${res.branch}" → "${res.base}" manually`);
        }
        if (res.advisory) console.log(`  ${res.advisory}`);
      } else if (sub === 'release') {
        // ac flow release — push develop and print the develop→main PR URL.
        // Never tags here (OQ2/ADR-012): tagging happens after the PR merges via
        // `ac flow tag`. Throws on gate/guard failures — die() handles the ✖ line.
        const res = flowRelease(r);
        if (res.url) {
          console.log(`✓ pushed "${res.head}" → open PR at:`);
          console.log(`  ${res.url}`);
        } else {
          console.log(`✓ pushed "${res.head}" to origin`);
          console.log(`• open a PR from "${res.head}" → "${res.base}" manually`);
        }
        if (res.advisory) console.log(`  ${res.advisory}`);
        // ADR-094: one line per fast-verified phase whose milestone full check is still pending; nothing otherwise.
        for (const l of String(res.notes ?? '').split('\n').filter((x) => x.startsWith('Full check pending'))) console.log(`• ${l}`);
      } else if (sub === 'tag') {
        // ac flow tag [version] — verify develop is in origin/main, then tag and
        // push. An optional version arg (pos[1]) passes a specific semver so the
        // hotfix pr-mode can call `ac flow tag v<N>.<k>` after the main PR merges.
        const version = pos[1] != null ? pos[1] : undefined;
        const res = flowTag(r, version);
        console.log(`✓ tagged "${res.tag}" on origin/main (${res.commit.slice(0, 8)})`);
        for (const l of pendingNotes(r)) console.log(`• ${l}`);
      } else if (sub === 'hotfix') {
        // ac flow hotfix start <name>   — branch hotfix/<name> off main (local, offline-safe)
        // ac flow hotfix finish          — dual-land into main+develop, tag v<N>.<k>, push
        // pos[1] is the hotfix sub-subcommand; pos[2] is the name (for start).
        const hotfixSub = pos[1];
        if (hotfixSub === 'start') {
          const name = pos[2];
          if (!name) die('usage: ac flow hotfix start <name>');
          const res = flowHotfixStart(r, name);
          const verb = res.created ? 'created and switched to' : 'switched to';
          console.log(`✓ ${verb} "${res.branch}"`);
          if (res.advisory) console.log(`  ${res.advisory}`);
        } else if (hotfixSub === 'finish') {
          const res = flowHotfixFinish(r);
          if (res.prs) {
            // PR mode: forge PRs opened (or URLs printed) — no local merge, no auto-tag.
            console.log(`✓ pushed hotfix branch; PRs opened:`);
            for (const pr of res.prs) {
              if (pr.url) console.log(`  • ${pr.base} ← ${pr.url}`);
              else console.log(`  • open a PR from hotfix → "${pr.base}" manually`);
            }
            console.log(`⚠ run \`ac flow tag ${res.tag}\` after the main PR merges`);
          } else {
            // pr:none path: local dual-merge + tag + push all completed.
            console.log(`✓ hotfix merged into main and develop`);
            console.log(`✓ tagged "${res.tag}" on main and pushed`);
          }
        } else {
          die(`usage: ac flow hotfix <start <name> | finish>`);
        }
      } else if (sub === 'link' || sub === 'unlink') {
        // ac flow link <phase|m<N>>   — tie to the branch you are on (never creates or switches one, ADR-009)
        // ac flow unlink <phase|m<N>> — untie; for a phase this is explicit, so the automatic tie leaves it alone
        if (!pos[1]) die(`usage: ac flow ${sub} <phase|m<N>>  (a phase number or slug, or m<N> for a milestone)`);
        let res;
        try { res = sub === 'link' ? flowLink(r, pos[1]) : flowUnlink(r, pos[1]); } catch (e) { die(e.message); }
        console.log(res.message);
      } else {
        die(`unknown ac flow subcommand "${sub}" — usage: ac flow [init | pr | release | tag | link <phase|m<N>> | unlink <phase|m<N>> | hotfix start <name> | hotfix finish]`);
      }
      return;
    }

    // Who counts as "me" for the band's mine-only view: the repo's git email plus personal aliases kept in
    // ~/.astro/config.json (never in the project). Prints only the email and the aliases, never the file.
    case 'identity': {
      const r = root();
      if (pos[0] == null) {
        const aliases = readUserAliases();
        console.log(`me: ${gitOwner(r) || 'unknown'}`);
        console.log(`aliases: ${aliases.length ? aliases.join(', ') : 'none'}`);
      } else if (pos[0] === 'alias' && (pos[1] === 'add' || pos[1] === 'remove') && pos[2]) {
        const res = pos[1] === 'add' ? addUserAlias({ email: pos[2] }) : removeUserAlias({ email: pos[2] });
        if (!res.ok) die(res.error);
        const e = pos[2].trim().toLowerCase();
        console.log(pos[1] === 'add' ? (res.changed ? `✓ alias ${e} added` : `✓ alias ${e} already listed`) : (res.changed ? `✓ alias ${e} removed` : `✓ alias ${e} was not listed`));
      } else {
        die('usage: ac identity [alias add|remove <email>]');
      }
      return;
    }

    case 'phase': {
      const r = root();
      const sub = pos[0];

      if (sub === 'add') {
        const name = pos.slice(1).join(' ').trim();
        if (!name) die('phase name required: ac phase add <name>');
        const st = loadState(r) || {};
        const rm = loadRoadmap(r);
        const milestone = Number(flags.milestone) || st.active_milestone || rm.milestone || 1;
        if (flags.milestone !== undefined) checkMilestoneTarget(r, milestone);
        const res = claim({ root: r, type: 'phase', milestone, name });
        if (res.source === 'error') die(res.error);
        // The number is already committed to the shared registry by the time we get
        // here, so a local failure cannot be silent: say which number was spent and
        // that it will not be reissued, rather than dying on a bare stack trace.
        let phase;
        try {
          phase = await addPhase(r, { number: res.number, name, milestone });
        } catch (e) {
          die(
            `${e.message}\n` +
            `  phase ${res.number} was already claimed on ${res.branch} and stays claimed — it will not be ` +
            `handed out again. Your roadmap and the registry disagree; run \`ac registry show\` to compare.`,
          );
        }
        console.log(`✓ phase ${phase.number} "${name}" (milestone ${milestone}) [registry: ${res.branch}]`);
        // Scheduling for a LATER milestone used to move the project into it silently
        // (issue #16). It no longer does — so say which milestone the project is still
        // on, because the difference is now the whole point and used to be invisible.
        const current = st.active_milestone || rm.milestone || 1;
        if (milestone !== current) {
          console.log(`  scheduled for milestone ${milestone} — the project stays on milestone ${current}`);
        }
        warnNameMatches(res.matches, gitIdentity(r).owner);
        // "Let's plan X" meets the earlier decision against X (D5) — never blocks, never
        // needs --force, the phase above is already created. An `obsolete` archive
        // ("the world moved on") deliberately never raises this.
        for (const m of declinedMatches(r, name)) {
          console.log(`  ⚠ already decided against "${m.title}" (${m.id}): ${m.reason}`);
        }
        return;
      }

      if (sub === 'check') {
        const name = pos.slice(1).join(' ').trim();
        if (!name) die('usage: ac phase check "<name>"');
        const res = findNameMatches(r, { type: 'phase', name });
        if (!res.available) console.error('• no coordinated remote — cannot check across the team');
        else if (!res.matches.length) console.log(`✓ no phase named like "${name}" in the registry`);
        else {
          const me = gitIdentity(r).owner;
          console.log(`possible matches for "${name}":`);
          for (const m of res.matches) {
            const who = m.owner === me ? `${m.owner} (you)` : m.owner;
            console.log(`  - ${m.match}: "${m.name}" — phase ${m.number} (milestone ${m.milestone}) by ${who} on ${m.branch}`);
          }
        }
        return;
      }

      const ph = findPhase(r, pos[1]);
      if (sub === 'context') {
        // Deterministic discuss-gate signal for /astro-plan: did this phase
        // actually get discussed, or does a CONTEXT.md merely exist? Prints
        // missing|stub|ready (exit 0); the command keys its nudge off this
        // instead of mere file presence. See lib/planning.mjs phaseContextStatus.
        if (!ph) die('usage: ac phase context <phase> [--author]');
        // Phase 23 (P4) — `--author` answers a narrower question: WHO captured this
        // discussion, not just whether one exists. `/astro-discuss`'s propose gate
        // (D6) needs exactly `human`, never a substring test on the marker — the
        // ADR-037 trap: `captured` also matches the agent form
        // `<!-- astro-discuss: captured by agent: … -->`. Reuses phaseContextStatus
        // for missing/stub so "what counts as captured" stays defined once.
        // Phase 58: both forms (discuss step 5b, plan step 2) also tie the phase to the current feature
        // branch; the line goes to stderr so the answer on stdout stays byte-identical.
        if (flags.author) {
          const status = phaseContextStatus(r, ph.slug);
          if (status !== 'ready') { console.log('none'); autoTieNote(r, ph.number); return; }
          const file = join(paths(r).phases, ph.slug, 'CONTEXT.md');
          // classifyContext decides: an empty agent name still DECLARES agent provenance
          // (`<!-- astro-discuss: captured by agent:  -->`), and only a line-1 human marker is human.
          const c = classifyContext(readFileSync(file, 'utf8'));
          console.log(c.kind === 'agent' ? `agent${c.author ? ` ${c.author}` : ''}` : c.kind === 'human' ? 'human' : 'none');
          autoTieNote(r, ph.number);
          return;
        }
        console.log(phaseContextStatus(r, ph.slug));
        autoTieNote(r, ph.number);
      } else if (sub === 'risk') {
        // Phase 61 (C10): the risk level of a lean phase. Only a human write changes the effective level.
        if (!leanMode(r)) die('`ac phase risk` is for lean projects only — `workflow.mode` is not "lean" here');
        if (!ph) die('usage: ac phase risk <phase> [small|risky] [--by name | --agent name]');
        const level = pos[2];
        if (level === undefined) { checkFlags('phase risk', flags); console.log(riskOf(ph)); return; }
        signerFromEnv(flags);
        checkFlags('phase risk', flags);
        try { validateRisk(level); } catch (e) { die(e.message); }
        if (flags.agent !== undefined) {
          if (typeof flags.agent !== 'string' || !flags.agent.trim()) die('phase risk --agent needs a name, e.g. --agent claude');
          await proposePhaseRisk(r, ph.slug, level, { by: flags.agent });
          console.log(`• proposed ${level} by agent ${flags.agent} — not confirmed, the phase stays ${riskOf(ph)}`);
          return;
        }
        const by = typeof flags.by === 'string' ? flags.by : gitIdentity(r).owner;
        await setPhaseRisk(r, ph.slug, level, { by });
        console.log(`✓ phase ${ph.number} risk → ${level} (confirmed by ${by})`);
      } else if (sub === 'verify') {
        if (!ph) die('usage: ac phase verify <phase> [--force]');
        checkFlags('phase verify', flags);
        // ADR-079, amended by phase 52 — a phase is verified by a full run, or by a targeted run whose
        // every carry still meets the conditions. Enforced here in code, so a narrowed verdict or a
        // carry that breaks one cannot reach `verified` however the prose reads.
        const gate = verifiedGate(r, ph.slug);
        if (!gate.ok && !flags.force) {
          die(`phase ${ph.number}: ${gate.reason} — run /astro-verify ${ph.number} (or pass --force)`);
        }
        await setPhaseStatus(r, ph.slug, 'verified');
        // `verified` is the AI verifier's verdict by definition (REQ-006), so by: agent.
        reportFleetOutcome(r, { kind: 'phase_verified', ref: ph.number, title: ph.name, by: 'agent' });
        console.log(`✓ phase ${ph.number} "${ph.name}" → verified (run /astro-accept for UAT to close)`);
        const points = openPointsOf(r, ph.slug);
        if (points.length) console.log(`• verified with ${points.length} open points: ${openPointList(points)} — they block milestone close until fixed or dropped`);
      } else if (sub === 'show') {
        // The raw roadmap entry, like `ac fix show` — how a reader sees accepted_kind and
        // accepted_evidence side by side. `--json` is accepted and prints the same.
        if (!ph) die('usage: ac phase show <phase> [--json]');
        checkFlags('phase show', flags);
        // Phase 52 (D7): name the criteria the latest verdict carried instead of observing, so the
        // human sees which passes were not re-observed. Absent when nothing was carried (Voice).
        const carried = carriedOf(r, ph.slug);
        // Phase 54 (D3): the open fixes a human deferred this phase's criteria into; absent when none.
        const deferred = deferredFixes(r, { phases: [ph.slug] })
          .map((f) => ({ id: f.id, title: f.title, status: f.status, criterion: f.deferred_from.criterion }));
        // ADR-094: fast-verified, full check pending; present only when pending.
        const pendingFc = pendingPhases(r, [ph]).length > 0;
        json({
          ...ph, ...(carried.length ? { carried } : {}), ...(deferred.length ? { deferred_fixes: deferred } : {}), ...(pendingFc ? { full_check_pending: true } : {}),
          ...(leanMode(r) ? leanShow(r, ph) : {}),
        });
      } else if (sub === 'accept') {
        if (!ph) die('usage: ac phase accept <phase> [--by name | --agent name | --witnessed composer] [--evidence "<id or URL>"] [--force]');
        checkFlags('phase accept', flags);
        signerFromEnv(flags);
        const evidence = witnessedEvidence(flags);
        const cite = citedEvidence(flags);
        if (ph.status !== 'verified' && !flags.force) {
          die(`phase ${ph.number} is "${ph.status}", not verified — run /astro-verify first (or pass --force)`);
        }
        // ADR-033 — record WHO SIGNED, and of what KIND.
        //
        // REQ-006 is the two-gate guarantee: the AI verifier reaches `verified`, and only a
        // human `/astro-accept` reaches `complete`. Until now `accepted_by` defaulted to the
        // repo's git identity, so an autonomous agent accepting on the operator's behalf was
        // recorded as the operator — indistinguishable from a human sign-off, which made the
        // guarantee unauditable from the record. `--by` did not help: it only renames the
        // signer, so a machine signature and a human one had the exact same shape.
        //
        // This CANNOT be auto-detected. When the operator accepts, their assistant runs this
        // command for them; when an autonomous agent accepts, the same. Both are an agent
        // invoking `ac` — the only difference is whether a human actually made the judgement,
        // which lives outside the process. So provenance is DECLARED, never sniffed. Pretending
        // to detect it would manufacture false confidence in the one record REQ-006 rests on.
        //
        // Default stays `human`: every acceptance to date was genuinely made by the operator,
        // and defaulting to "unknown" would retroactively cast doubt on records that are correct.
        // The burden sits on the agent path — /astro-accept instructs a stand-in signer to pass
        // `--agent`, and the reject path is untouched (a rejection claims no authority).
        //
        // ADR-074 amends the last step, not this one: ac still never sniffs. The optional
        // witness mod can see where a turn began, and TELLS ac what it saw with
        // `--witnessed composer`; ac records that as `accepted_evidence` and nothing else.
        // A bare or empty --agent on an ACCEPT would otherwise record a human sign-off (agentSigner
        // falsy): refuse it rather than guess. A reject keeps declaring agent on a bare flag (below).
        if (flags.agent !== undefined && (typeof flags.agent !== 'string' || !flags.agent.trim())) die('phase accept --agent needs a name, e.g. --agent claude (ADR-033: an agent signer is declared by name)');
        const agentSigner = typeof flags.agent === 'string' ? flags.agent : null;
        const by = agentSigner || (typeof flags.by === 'string' ? flags.by : gitIdentity(r).owner);
        const kind = agentSigner ? 'agent' : 'human';
        await setPhaseStatus(r, ph.slug, 'complete', {
          accepted_by: by,
          accepted_kind: kind,
          accepted_at: new Date().toISOString(),
          ...(evidence ? { accepted_evidence: evidence } : {}),
          ...(cite !== undefined ? { cited_evidence: cite } : {}),
        });
        await updateState(r, (s) => ({ ...s, active_phase: s.active_phase === ph.slug ? null : s.active_phase }));
        reportFleetOutcome(r, {
          kind: 'phase_accepted', ref: ph.number, title: ph.name, by: kind,
          first_try: !(ph.rejections && ph.rejections.length) && ph.status !== 'rejected',
        });
        console.log(
          `✓ phase ${ph.number} "${ph.name}" accepted by ${by}${agentSigner ? ' (AGENT — machine-signed, not human UAT)' : ''}${evidence ? WITNESSED_NOTE : ''}${CITES_NOTE(cite)} → complete`,
        );
        const points = openPointsOf(r, ph.slug);
        if (points.length) console.log(`• ${points.length} open points stay open: ${openPointList(points)}`);
        // Same drain as `ac fix accept`: debt paid by this phase closes here, on the
        // acceptance, so the register can never claim work is done on a promise.
        for (const d of await closeDebtFor(r, { kind: 'phase', workRef: ph.slug })) {
          console.log(`✓ debt ${d.id} paid`);
        }
        // Same drain as debt, for the backlog (D1): a linked item closes automatically
        // the moment the phase that offered to fold it in is accepted — nobody ticks it
        // off by hand.
        for (const b of await closeBacklogFor(r, { kind: 'phase', workRef: ph.slug })) {
          console.log(`✓ backlog ${b.id} absorbed`);
        }
        // ADR-094: a phase verified in fast mode is marked, and the LAST accept of a milestone proposes the
        // milestone full check in ONE line. Never started here; a non-last accept proposes nothing.
        if (pendingPhases(r, [findPhase(r, ph.slug)]).length) {
          console.log(`• phase ${ph.number} is fast-verified — full check pending (runs on the milestone tip before close)`);
        }
        const ms = milestonePhases(r);
        if (ms.phases.length && ms.phases.every((p) => p.status === 'complete')) {
          const g = fullCheckGate(r, ms);
          if (g.required && !g.ok) console.log(`• last phase of milestone ${ms.milestone} accepted — run the milestone full check: \`ac milestone verify\` (/astro-verify-milestone)`);
        }
      } else if (sub === 'reject') {
        if (!ph) die('usage: ac phase reject <phase> --reason "…" [--agent name | --witnessed composer] [--evidence "<id or URL>"]');
        checkFlags('phase reject', flags);
        signerFromEnv(flags);
        const evidence = witnessedEvidence(flags);
        const cite = citedEvidence(flags);
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        // ADR-033, now symmetric on reject (P2, phase 23) — a stand-in agent rejects
        // on the human's behalf; `kind` is DECLARED via `--agent`, never detected, for
        // the same reason `phase accept --agent` declares it: only the caller knows
        // whether a human actually made the judgement. Default stays 'human'.
        //
        // `--agent` present at all — bare (parseArgs gives `true`) or with an empty
        // name (`--agent ""`) — still DECLARES agent provenance; only its ABSENCE
        // (the key never passed) means human. A truthy-string check on the name
        // collapsed both declared-but-unnamed forms back into 'human', letting a
        // stand-in agent's rejection masquerade as genuine human UAT.
        const isAgentSigner = flags.agent !== undefined;
        const agentSigner = typeof flags.agent === 'string' ? flags.agent : '';
        await rejectPhase(r, ph.slug, { reason, agent: isAgentSigner ? agentSigner : undefined, evidence, cite });
        reportFleetOutcome(r, { kind: 'phase_rejected', ref: ph.number, title: ph.name, by: isAgentSigner ? 'agent' : 'human' });
        await updateState(r, (s) => ({
          ...s,
          blockers: [...(s.blockers || []), {
            phase: ph.slug, reason, kind: isAgentSigner ? 'agent' : 'human', at: new Date().toISOString(),
            ...(cite !== undefined ? { cited_evidence: cite } : {}),
          }],
        }));
        console.log(
          `✗ phase ${ph.number} "${ph.name}" → rejected${reason ? `: ${reason}` : ''}` +
            `${isAgentSigner ? ' (AGENT — machine-signed, not human UAT)' : ''}${evidence ? WITNESSED_NOTE : ''}${CITES_NOTE(cite)}`,
        );
        // Q1: a linked item whose phase is REJECTED reverts to open rather than being
        // stranded as `linked` forever — nothing is silently lost either way.
        for (const b of await reopenBacklogFor(r, { kind: 'phase', workRef: ph.slug })) {
          console.log(`• backlog ${b.id} back on the list`);
        }
      } else if (sub === 'surprise') {
        // Phase 23 (P3) — /astro-execute calls this UNCONDITIONALLY after every run;
        // `recordSurprise` (not this verb) decides whether the run adds up to a
        // signal. Prints nothing on success either way (D3: execute prints nothing
        // extra about it) — a clean run and a recorded surprise look identical here.
        if (!ph) die('usage: ac phase surprise <phase> [--healed n] [--remediation-cycles n] [--stopped-reason r] [--note "…"]');
        checkFlags('phase surprise', flags);
        const healedRaw = flags.healed;
        if (healedRaw !== undefined && (typeof healedRaw !== 'string' || Number.isNaN(Number(healedRaw)))) {
          die(`--healed must be a number, got "${healedRaw}"`);
        }
        const remediationRaw = flags['remediation-cycles'];
        if (remediationRaw !== undefined && (typeof remediationRaw !== 'string' || Number.isNaN(Number(remediationRaw)))) {
          die(`--remediation-cycles must be a number, got "${remediationRaw}"`);
        }
        await recordSurprise(r, ph.slug, {
          healed: healedRaw !== undefined ? Number(healedRaw) : undefined,
          remediationCycles: remediationRaw !== undefined ? Number(remediationRaw) : undefined,
          stoppedReason: typeof flags['stopped-reason'] === 'string' ? flags['stopped-reason'] : undefined,
          note: typeof flags.note === 'string' ? flags.note : undefined,
        });
      } else if (sub === 'stamps') {
        // #186: the task ids this phase already stamped on the branch, and the next free one.
        //   ac phase stamps <n> [--json]   list them (the planner numbers new tasks from `next`)
        //   ac phase stamps <n> --check    exit 1 when PLAN.md reuses a stamped id
        if (!ph) die('usage: ac phase stamps <phase> [--json] [--check]');
        if (flags.check) {
          const { collisions, next } = planIdCollisions(r, ph.number, ph.slug);
          if (flags.json) { console.log(JSON.stringify({ collisions, next })); if (collisions.length) process.exitCode = 1; return; }
          if (!collisions.length) { console.log(`✓ phase ${ph.number}: no task id in PLAN.md is already stamped`); return; }
          console.log(`✖ phase ${ph.number}: PLAN.md reuses task id(s) already stamped on this branch: ${collisions.join(', ')}\n` +
            `  execute would skip them as already done. Renumber new or changed tasks from ${next}; keep an id only for the same, already-landed task.`);
          process.exitCode = 1;
          return;
        }
        const { stamped, next } = stampedTaskIds(r, ph.number);
        if (flags.json) { console.log(JSON.stringify({ stamped, next })); return; }
        console.log(stamped.length ? `phase ${ph.number} stamped task ids: ${stamped.join(', ')} · next free id: ${next}` : `phase ${ph.number}: no task id stamped yet · next free id: ${next}`);
      } else if (sub === 'effort') {
        // Per-phase effort dial (ADR-022), mirroring `ac models` ergonomics.
        //   ac phase effort <n>               RESOLVE: print the effective level
        //   ac phase effort <n> --effort <l>  RESOLVE with a one-off, non-persisting
        //                                     override (the `--preview` idiom — a
        //                                     single read, roadmap.json untouched — C5)
        //   ac phase effort <n> <level>       WRITE: persist the level for that phase
        // There is deliberately NO `ac config` effort key — effort is per-phase only,
        // resolved from the phase's own roadmap entry with a hardcoded `standard`
        // default (never sourced from config — C8).
        if (!ph) die('usage: ac phase effort <phase> [<level>] [--effort <level>]');
        const level = pos[2];
        if (level == null) {
          // RESOLVE mode: print the effective level so /astro-execute can consume it.
          // resolveEffort applies precedence override > stored > hardcoded default.
          const override = typeof flags.effort === 'string' ? flags.effort : undefined;
          console.log(resolveEffort(ph.effort ?? DEFAULT_EFFORT, override));
        } else {
          // WRITE mode: setPhaseEffort validates FIRST, so a bogus level throws
          // (→ main().catch → die, non-zero exit) with nothing written to disk (C1).
          await setPhaseEffort(r, ph.slug, level);
          console.log(`✓ phase ${ph.number} "${ph.name}" → ${level}`);
        }
      } else if (sub === 'note') {
        // Durable free-text status for a phase (ADR-044).
        //   ac phase note <n>            READ: print the current note (empty if none)
        //   ac phase note <n> "<text>"   WRITE: persist it; the renderer emits it
        //   ac phase note <n> ""         CLEAR
        // ROADMAP.md is generated, so this is the only place such a note survives.
        //   ac phase note <n> --append "<text>"   ADD a line under the existing note
        //   ac phase note <n> --replace "<text>"  OVERWRITE it — a plain WRITE that would
        //                                         drop an existing note is refused (#106)
        if (!ph) die('usage: ac phase note <phase> ["<text>"] [--append | --replace]');
        checkFlags('phase note', flags);
        const nw = noteWrite(pos, flags);
        if (!nw.write) {
          console.log(ph.note ?? '');
        } else {
          let updated;
          try { updated = await setPhaseNote(r, ph.slug, nw.text, nw.opts); } catch (e) { die(e.message); }
          console.log(
            !updated.note
              ? `✓ phase ${ph.number} "${ph.name}" note cleared`
              : nw.opts.append
                ? `✓ phase ${ph.number} "${ph.name}" note appended (${updated.note.length} chars): ${nw.text.trim()}`
                : `✓ phase ${ph.number} "${ph.name}" note: ${updated.note}`,
          );
        }
      } else if (sub === 'milestone') {
        // Correct which milestone a phase belongs to (issue #16).
        //   ac phase milestone <n>        READ: print it, or say it is unset
        //   ac phase milestone <n> <N>    WRITE: move the phase — and ONLY the phase
        // Deliberately does not touch the project's current milestone: that is
        // `ac milestone new`, and conflating the two is the bug this repairs.
        if (!ph) die('usage: ac phase milestone <phase> [<N>]');
        if (pos.length < 3) {
          // An absent field is reported as absent. Every roadmap written before this
          // landed has phases with no milestone, and printing a number there would
          // invent an assignment the file does not actually record.
          console.log(
            ph.milestone == null
              ? `phase ${ph.number} "${ph.name}" — no milestone recorded (set one with \`ac phase milestone ${ph.number} <N>\`)`
              : String(ph.milestone),
          );
        } else {
          // #32 — the registry claim moves FIRST, then the roadmap. Moving only the roadmap
          // left the claim on the old milestone and printed ✓ over a half-done repair.
          // Validate before either write, so a bogus value changes nothing anywhere.
          const target = Number(pos[2]);
          if (!Number.isInteger(target) || target < 1) die(`milestone must be a positive integer, got "${pos[2]}"`);
          checkMilestoneTarget(r, target);
          const moved = repointPhaseClaim({ root: r, number: ph.number, milestone: target });
          if (!moved.ok) die(`${moved.error}\n  nothing was changed — the roadmap and the registry still agree`);
          const updated = await setPhaseMilestone(r, ph.slug, target);
          console.log(`✓ phase ${updated.number} "${updated.name}" → milestone ${updated.milestone}`);
          if (moved.source === 'remote' && moved.found) {
            console.log(moved.changed
              ? `  registry claim moved: milestone ${moved.from} → ${target} [${moved.branch}]`
              : `  registry claim already on milestone ${target} [${moved.branch}]`);
          } else if (moved.source === 'remote') {
            console.log(`  ⚠ no registry claim for phase ${updated.number} on ${moved.branch} — only the roadmap moved`);
          } else {
            console.log('  no shared registry in use — only the local roadmap moved');
          }
          console.log('  the project\'s active milestone is unchanged — use `ac milestone new` to move it');
        }
      } else {
        die('usage: ac phase <add|check|context|show|verify|accept|reject|surprise|effort|note|milestone> …');
      }
      return;
    }

    // Phase 52 (D6, #141). A thin dispatcher over lib/receipts.mjs: `run` is the one writer of a suite
    // receipt, `receipt` is a read-only query (exit 0 either way). Never prompts (5116).
    case 'suite': {
      const sub = pos[0];
      if (sub !== 'run' && sub !== 'receipt' && sub !== 'targeted') die('usage: ac suite <run|receipt> --command "<cmd>" [--json] | ac suite targeted <phase> [--json]');
      checkFlags(`suite ${sub}`, flags);
      if (sub === 'targeted') {
        // Phase 59: what the healed-wave test gate runs, decided in code (lib/targeted.mjs testGatePlan). Read-only.
        const r = root();
        const ph = pos[1] !== undefined ? findPhase(r, pos[1]) : null;
        if (!ph) die(pos[1] === undefined ? 'usage: ac suite targeted <phase> [--json]' : `unknown phase "${pos[1]}" — usage: ac suite targeted <phase> [--json]`);
        const plan = testGatePlan(r, ph.slug);
        if (flags.json) json(plan);
        else if (plan.mode === 'targeted') console.log(`• targeted: ${plan.tests.length} test file(s) — ${plan.command}`);
        else console.log(`• full suite: ${plan.reason}${plan.command ? ` — ${plan.command}` : ''}`);
        return;
      }
      if (typeof flags.command !== 'string' || !flags.command.trim()) die(`usage: ac suite ${sub} --command "<cmd>" [--json]`);
      const r = root();
      const cmd = flags.command;
      const short = (x) => String(x ?? '').slice(0, 7);
      if (sub === 'run') {
        const rc = runSuite(r, cmd, { json: !!flags.json });
        const reuse = reusableReceipt(r, cmd);
        if (flags.json) json({ ...rc, reusable: reuse.ok, reason: reuse.reason });
        else if (reuse.ok) console.log(`✓ suite receipt ${rc.key.slice(0, 8)}: exit 0 on a clean tree at ${short(rc.commit)} (reusable)`);
        else console.log(`⚠ suite receipt ${rc.key.slice(0, 8)}: not reusable — ${reuse.reason}`);
        // Phase 59 (ADR-096): the budget in one line, and the sweep of dead runs' folders in one line only when it removed something.
        if (!flags.json) {
          console.log(`• workers: ${rc.workers.n} (${rc.workers.reason})`);
          if (rc.cleaned) console.log(`• cleaned ${rc.cleaned.count} dead run folder(s), ${(rc.cleaned.bytes / (1024 * 1024)).toFixed(1)} MB`);
        }
        process.exitCode = rc.exit;
        return;
      }
      const got = reusableReceipt(r, cmd);
      // ADR-093: the ONE slow-or-fast answer both verify tiers act on (never the verifier's estimate).
      const warns = [];
      const slow = suiteSpeed(r, cmd, warns);
      for (const w of warns) console.error(`⚠ ${w}`);
      if (flags.json) json({ reusable: got.ok, reason: got.reason, receipt: got.receipt, slow });
      else {
        if (got.ok) console.log(`✓ reusable receipt ${got.receipt.key.slice(0, 8)} for "${cmd}" at ${short(got.receipt.commit)}`);
        else console.log(`• no reusable receipt: ${got.reason}`);
        console.log(slow.slow
          ? `• slow suite (${slow.reason}) — held back: run it last, through ac suite run, only after every other criterion passes`
          : `• fast suite (${slow.reason}) — run it in order`);
      }
      return;
    }

    // Phase 54 (D8, ADR-091). A thin dispatcher over lib/setupcache.mjs: it decides reuse, runs the
    // step in a detached worktree of the commit, caps the cache. `run` exits with the step's status.
    case 'setup': {
      const sub = pos[0];
      if (sub !== 'run' && sub !== 'list') die('usage: ac setup run <name> [--commit <ref>] [--json] | ac setup list [--json]');
      checkFlags(`setup ${sub}`, flags);
      const r = root();
      const sha7 = (x) => String(x ?? '').slice(0, 7);
      if (sub === 'list') {
        const l = listSetup(r);
        if (flags.json) { json(l); return; }
        const names = Object.keys(l.steps);
        if (!names.length) { console.log('⊡ no setup steps declared — declare one with `ac config set setup.steps.<name> \'{"command":"…"}\'`'); return; }
        for (const n of names) console.log(`  ${n}  ${l.steps[n].command}  @ ${l.steps[n].commit}`);
        const mb = l.entries.reduce((n, e) => n + (e.bytes || 0), 0) / (1024 * 1024);
        console.log(l.entries.length ? `cached: ${l.entries.map((e) => `${e.name}@${sha7(e.commit)}`).join(', ')} — ${mb.toFixed(1)} MB of ${l.max_mb} MB` : `cached: none (cap ${l.max_mb} MB)`);
        return;
      }
      const name = pos[1];
      if (!name) die('usage: ac setup run <name> [--commit <ref>] [--json]');
      if (flags.commit !== undefined && (typeof flags.commit !== 'string' || !flags.commit.trim())) die('--commit needs a ref, e.g. --commit HEAD~1');
      let res;
      try { res = await runSetup(r, name, { commit: flags.commit, json: !!flags.json }); } catch (e) { die(e.message); }
      if (flags.json) json(res);
      else if (res.reused) console.log(`✓ reused ${name} @ ${sha7(res.commit)} — same commit and command (${res.out})`);
      else if (res.exit === 0) console.log(`• ran ${name} @ ${sha7(res.commit)} in ${res.seconds}s${res.kept ? ` → ${res.out}` : ''}${res.evicted.length ? ` (evicted ${res.evicted.length} older)` : ''}`);
      else console.log(`✖ ${name} exited ${res.exit} — not cached, it runs again next time`);
      if (res.warning) console.error(`⚠ ${res.warning}`);
      process.exitCode = res.exit;
      return;
    }

    case 'verdict': {
      const r = root();
      const sub = pos[0];
      if (!['plan', 'record', 'history', 'show', 'defer', 'cheap', 'reopen', 'remediate'].includes(sub)) die('usage: ac verdict <plan|record|history|show|defer|cheap> <phase> …');
      if (sub === 'defer') {
        // ADR-090/074/033: deferral is a human act. An agent signer (the flag, or the env a witness
        // exports) is refused BEFORE anything is read or written, and no prompt is ever shown.
        signerFromEnv(flags);
        if (flags.agent !== undefined || flags.witnessed !== undefined) die('deferral is a human act — an agent cannot defer (ADR-090); the human types `ac verdict defer <phase> <C-id…>`');
      }
      if (sub === 'reopen') {
        // Lean's human exit (ADR-098): the same rule as deferral, refused before anything is read.
        signerFromEnv(flags);
        if (flags.agent !== undefined || flags.witnessed !== undefined) die('a reopen is a human act — an agent cannot reopen; the human types `ac verdict reopen <phase> --reason "…"`');
      }
      checkFlags(`verdict ${sub}`, flags);
      // A stray token (`-full`, a second phase) is refused, never ignored: `-full` silently ran targeted.
      if (sub !== 'defer' && pos.length > 2) die(`unexpected argument for \`ac verdict ${sub}\`: ${pos.slice(2).join(' ')} (flags take two dashes: --full, --json)`);
      // parseArgs reads the token after a flag as its value (`--json -full`), so a switch that took one
      // swallowed a stray argument: refuse it the same way.
      for (const k of ['full', 'json']) {
        if (flags[k] !== undefined && flags[k] !== true) die(`unexpected argument for \`ac verdict ${sub}\`: --${k} takes no value (got ${JSON.stringify(flags[k])})`);
      }
      const ph = findPhase(r, pos[1]);
      if (!ph) die(`usage: ac verdict plan <phase> [--full] [--broad-files a,b] [--json] | ac verdict cheap <phase> [--json] | ac verdict record <phase> --result '<json>' | ac verdict history <phase> [--json] | ac verdict show <phase> [--json]`);
      if (sub === 'reopen' || sub === 'remediate') {
        if (!leanMode(r)) die(`\`ac verdict ${sub}\` is for lean projects only — \`workflow.mode\` is not "lean" here`);
        try {
          const c = leanCounts(r, ph.slug);
          if (sub === 'remediate') {
            await claimLeanRemediation(r, ph.slug, { runs: c.runs, firstFailed: c.firstFailed });
            if (flags.json) json({ claimed: true, phase: ph.slug });
            else console.log(`✓ phase ${ph.number}: the single remediation is claimed — one re-check follows it`);
          } else {
            const by = typeof flags.by === 'string' ? flags.by : gitIdentity(r).owner;
            await addLeanReopen(r, ph.slug, { reason: typeof flags.reason === 'string' ? flags.reason : '', by, runs: c.runs, limit: c.limit });
            console.log(`✓ phase ${ph.number} reopened by ${by}: exactly one more full verifier run`);
          }
        } catch (e) { die(e.message); }
        return;
      }
      if (sub === 'defer') {
        const want = pos.slice(2);
        if (!want.length) die(`name the criteria to defer, e.g. \`ac verdict defer ${ph.number} C2\` — nothing is deferred automatically (see the \`deferrable:\` line of the FAIL)`);
        const bad = want.filter((x) => !/^C\d+$/.test(x));
        if (bad.length) die(`not criterion ids: ${bad.join(' ')} (expected C<n>, e.g. C2)`);
        let res;
        try { res = await deferCriteria(r, ph.slug, want, { by: typeof flags.by === 'string' ? flags.by : gitIdentity(r).owner }); } catch (e) { die(e.message); }
        for (const d of res.deferred) {
          console.log(`✓ ${d.id} deferred → fix ${d.fix_id}`);
          // Registry is advisory for a fix, exactly as `ac fix add` treats it (ADR-013).
          claimFix({ root: r, id: d.fix_id, name: `deferred: phase ${ph.number} ${d.id}` });
        }
        if (!res.committed) console.log('⚠ written, not committed: commit VERDICT.json and fixes.json');
        // Lean: deferring the last serious criterion turns the rest into open points (absent otherwise).
        for (const o of res.open_points ?? []) {
          console.log(`• open point ${o.id} → fix ${o.fix_id}`);
          claimFix({ root: r, id: o.fix_id, name: `open point: phase ${ph.number} ${o.id}` });
        }
        const gate = verifiedGate(r, ph.slug);
        console.log(gate.ok ? `• the phase can now verify — run \`ac phase verify ${ph.number}\`` : `• the phase cannot verify yet: ${gate.reason}`);
        return;
      }
      if (sub === 'history' || sub === 'show') {
        const sha7 = (x) => String(x ?? '').slice(0, 7);
        const hist = readHistory(join(paths(r).phases, ph.slug, VERDICTS_FILE));
        if (hist.damaged) console.error(`⚠ ${hist.damaged} damaged line(s) in ${VERDICTS_FILE} were skipped`);
        if (sub === 'history') {
          if (flags.json) { json(hist.entries); return; }
          if (!hist.entries.length) { console.log(`⊡ no verdicts recorded for phase ${ph.slug}`); return; }
          for (const h of hist.entries) {
            const unmet = Array.isArray(h.unmet) && h.unmet.length ? `  unmet: ${h.unmet.join(', ')}` : '';
            const def = Array.isArray(h.deferred) && h.deferred.length ? `  deferred: ${h.deferred.join(', ')}` : '';
            const held = Array.isArray(h.held) && h.held.length ? `  held: ${h.held.join(', ')}` : '';
            console.log(`run ${h.run}  ${h.mode}${h.stage ? `/${h.stage}` : ''}  ${h.passed ? 'PASS' : 'FAIL'}  ${sha7(h.commit)}${unmet}${def}${held}`);
          }
          return;
        }
        const { verdict, reason } = readVerdict(verdictFile(r, ph.slug));
        if (!verdict) die(`no verdict to show: ${reason}`);
        const line = hist.entries.filter((h) => h.run === verdict.run).pop();
        const unmet = verdict.criteria.filter((c) => c.status === 'failed' || (c.status === 'carried' && c.last === 'failed')).map((c) => c.id);
        const deferred = verdict.criteria.filter((c) => c.status === 'deferred').map((c) => ({ id: c.id, fix_id: c.fix_id }));
        const flapping = line?.flapping ?? [];
        const held = verdict.criteria.filter((c) => c.held).map((c) => c.id);
        const view = {
          phase: ph.slug, run: verdict.run, mode: verdict.mode, ...(verdict.stage ? { stage: verdict.stage } : {}),
          passed: line ? line.passed === true : unmet.length === 0, commit: verdict.commit, unmet, held, deferred, flapping,
        };
        const lean = leanOf(r, ph.slug); // null in a plain project and before the first verifier run
        if (flags.json) { json(lean ? { ...view, lean, open_points: lean.open_points } : view); return; }
        console.log(`run ${view.run}  ${view.mode}  ${view.passed ? 'PASS' : 'FAIL'}  ${sha7(view.commit)}`);
        console.log(unmet.length ? `unmet: ${unmet.join(', ')}` : 'unmet: none');
        if (held.length) console.log(`held back: ${held.join(', ')} (slow suite, not run)`);
        if (deferred.length) console.log(`deferred: ${deferred.map((d) => `${d.id} → ${d.fix_id}`).join(', ')}`);
        for (const f of flapping) console.log(flappingLine(f));
        if (lean?.open_points.length) console.log(`open points: ${openPointList(lean.open_points)}`);
        if (lean?.state === 'blocked') console.log(`blocked — serious unmet: ${lean.blocking.join(', ') || lean.error || 'the targeted tests'} (waits for the human)`);
        return;
      }
      if (sub === 'cheap') {
        // The cheap first pass (phase 54, D4): code runs every declared cheap check and lists EVERY
        // unmet id. Exit 1 on any unmet; a clean pass records nothing.
        const res = await runCheapPass(r, ph.slug);
        const redNote = res.fast && res.fast.passed === false ? `targeted tests red (${res.fast.failing.join(', ')})` : '';
        if (flags.json) json(res);
        else if (!res.ran.length && !res.held.length) console.log('⊡ no cheap observation declared — nothing checked');
        else {
          for (const x of res.ran) {
            console.log(x.passed ? `✓ ${x.id} ${x.kind}: ${x.command}` : `✖ ${x.id} ${x.kind}: ${x.command} — ${String(x.output ?? '').split('\n')[0].slice(0, 160)}`);
          }
          for (const h of res.held) console.log(`• ${h.id} suite: held back — ${h.reason}; not run this round`);
          const heldN = res.held.length ? ` (${res.held.length} held back)` : '';
          console.log(res.clean ? `✓ cheap pass clean (${res.ran.length} checked${res.unchecked.length ? `, ${res.unchecked.length} left to the expensive stage` : ''})${heldN}`
            : `✖ cheap pass: ${[res.unmet.length ? `${res.unmet.length} unmet — ${res.unmet.join(', ')}` : '', redNote].filter(Boolean).join('; ')}${heldN}`);
        }
        // ADR-094 fast mode: ONE line for the targeted set (or `no linked tests`) and ONE for its limits.
        if (!flags.json && res.fast) {
          const carried = res.fast.milestone?.length ? ` — ${res.fast.milestone.join(', ')} carried to the milestone full check` : '';
          if (res.fast.tests.length) console.log(`${res.fast.passed ? '•' : '✖'} fast mode: ${res.fast.passed ? 'targeted tests green' : redNote} (${res.fast.tests.join(', ')})${carried}`);
          else console.log(`• fast mode: no linked tests — no tests run, criteria only${carried}`);
          console.log(`• limits: ${res.fast.limits}`);
        }
        // Phase 59: one budget line, only when this pass ran a suite (a reused receipt ran nothing).
        if (!flags.json && res.workers) console.log(`• workers: ${res.workers.n} (${res.workers.reason})`);
        for (const w of res.warnings) console.error(`⚠ ${w}`);
        if (res.recorded && res.recorded.recorded === false) console.error(`⚠ the cheap verdict was not recorded: ${res.recorded.error}`);
        if (!res.clean) process.exitCode = 1;
        return;
      }
      if (sub === 'plan') {
        let broadFiles;
        if (flags['broad-files'] !== undefined) {
          if (typeof flags['broad-files'] !== 'string' || !flags['broad-files'].trim()) die('--broad-files needs the changed files that make the fix broad, e.g. --broad-files src/a.mjs,lib/b.mjs');
          broadFiles = flags['broad-files'].split(',').map((x) => x.trim()).filter(Boolean);
        }
        let plan;
        try { plan = planReverify(r, ph.slug, { full: flags.full !== undefined, broadFiles }); } catch (e) {
          if (!leanMode(r)) throw e;
          die(e.message);
        }
        if (plan.mode === 'refused') { // lean only: the limit is reached, nothing was started
          if (flags.json) json(plan); else console.log(`✖ ${plan.reason}`);
          process.exitCode = 1;
          return;
        }
        if (plan.broad_refused) console.error(`⚠ broad claim refused: ${plan.broad_refused} — the plan stays ${plan.mode}`);
        if (flags.json) json(plan);
        else if (plan.mode === 'narrowed') {
          console.log(`• narrowed: re-check ${plan.first.join(', ')} first (run ${plan.saved.run} @ ${String(plan.saved.commit).slice(0, 7)})`);
        } else if (plan.mode === 'targeted') {
          console.log(`• targeted: ${plan.reason}: re-check ${plan.floor.join(', ') || 'none'}; carry ${plan.carry.length}`);
        } else console.log(`• full: ${plan.reason}`);
        if (!flags.json && plan.lean) console.log(`• lean: ${plan.lean.runs} of ${plan.lean.limit} verifier runs made · step ${plan.lean.step} · remediation ${plan.lean.remediation}`);
        if (!flags.json && plan.fast) console.log(`• fast mode: ${plan.fast.tests.length ? `${plan.fast.tests.length} targeted test file(s) (${plan.fast.tests.join(', ')})` : 'no linked tests — no tests run, criteria only'}`);
        // ADR-093: the suite criteria go last, and only after every other criterion passes. One line, only
        // when the saved verdict actually held a suite back.
        if (!flags.json && plan.order?.last?.length && readVerdict(verdictFile(r, ph.slug)).verdict?.criteria.some((c) => c.held)) {
          console.log(`• slow suite last: ${plan.order.last.join(', ')}`);
        }
        return;
      }
      if (typeof flags.result !== 'string') die(`usage: ac verdict record <phase> --result '<json>'`);
      let result;
      try { result = JSON.parse(flags.result); } catch { die('--result is not valid JSON'); }
      let out;
      try { out = await recordVerdict(r, ph.slug, result); } catch (e) { die(e.message); }
      if (out.ignored) console.error(`⚠ ${out.ignored} reported criterion id(s) are not in CRITERIA.md and were ignored`);
      for (const f of out.refused ?? []) console.error(`⚠ ${f.id} refused: ${f.reason}`);
      if (out.broad_refused) console.error(`⚠ broad claim refused: ${out.broad_refused} — recorded ${out.mode}`);
      for (const f of out.flapping ?? []) console.error(flappingLine(f));
      if (out.lean) {
        const { label_changes = [], lowered = [], label_error, open_points: points = [], state, blocking } = out.lean;
        if (label_error) console.error(`⚠ ${label_error} — every criterion is treated as serious`);
        for (const id of label_changes) console.error(`⚠ ${id}: its Serious label changed after the plan was committed — still serious`);
        for (const id of lowered) console.error(`⚠ ${id}: a verifier cannot lower seriousness — still serious`);
        if (state === 'open-points') console.error(`• verified with ${points.length} open points: ${openPointList(points)}`);
        if (state === 'blocked') console.error(`✖ serious unmet after the re-check: ${blocking.join(', ') || 'the targeted tests'} — the phase waits for the human`);
        // Registry is advisory for a fix, exactly as `ac fix add` treats it (ADR-013).
        for (const o of points) claimFix({ root: r, id: o.fix_id, name: `open point: ${ph.slug} ${o.id}` });
      }
      // ADR-094: a fast PASS with no green targeted run on this commit is refused; exit 1 so no caller reads it as a pass.
      if (out.fast_refused) { console.error(`⚠ fast PASS refused: ${out.fast_refused}`); process.exitCode = 1; }
      // A FAIL lists what a HUMAN may defer; code decided (canDefer), nothing here defers or asks.
      if (out.deferrable?.length) console.error(`• deferrable: ${out.deferrable.join(', ')} — a human may defer with \`ac verdict defer ${ph.number} ${out.deferrable.join(' ')}\``);
      json(out);
      return;
    }

    // Phase 51 (ADR-088). On demand only: nothing in the loop calls this. A thin dispatcher over
    // lib/calibrate.mjs. Without --yes it prints the bill and stops, writing nothing; every flag is
    // validated before any mutation data is read. Exit 0 for a bill, a finished run, a budget stop or
    // zero usable defects; only a flag error or a missing .astrocode/ dies.
    case 'verify': {
      if (pos[0] !== 'calibrate') die(CALIBRATE_USAGE);
      checkFlags('verify calibrate', flags);
      const opts = parseCalibrateFlags(flags, pos.slice(1));
      if (opts.error) die(opts.error);
      const r = root();
      const plan = planCalibration(r, opts);
      const bill = { usd: plan.bill_usd, per_trial_usd: plan.per_trial_usd, basis: plan.cost_basis, planned_trials: plan.planned_trials };
      const brief = { seed: plan.seed, seed_given: plan.seed_given, requested: plan.requested, selected: plan.selected, available: plan.available, defects: plan.defects.map(publicDefect), shortfall: plan.shortfall, unsupported: plan.unsupported, budget_usd: plan.budget_usd, budget_given: plan.budget_given, bill };
      if (!opts.yes || !plan.defects.length) {
        // Never implies consent: --json without --yes says it still needs one.
        if (opts.json) json({ needs_yes: plan.defects.length > 0, ran: false, ...brief });
        else for (const l of renderBill(plan, { needsYes: !opts.yes })) console.log(l);
        return;
      }
      if (!opts.json) for (const l of renderBill(plan, { needsYes: false })) console.log(l);
      // First Ctrl-C stops between trials (the copy of a running trial is still removed); a second leaves now.
      const ctl = new AbortController();
      const onSigint = () => { if (ctl.signal.aborted) process.exit(130); ctl.abort(); console.error('• interrupt: stopping after the running trial (Ctrl-C again to leave now)'); };
      process.on('SIGINT', onSigint);
      let res;
      try { res = await runCalibration(r, plan, { signal: ctl.signal }); } finally { process.off('SIGINT', onSigint); }
      if (opts.json) {
        json({ ...res.record, bill, trials: res.trials.map(({ spawned, ...t }) => t), log: res.log, notes: res.notes });
      } else {
        for (const l of renderSummary(res)) console.log(l);
        if (res.notes.blindness_reported.length) console.log(`⚠ blindness: project-sourced text the verifier can see (same as /astro-verify): ${res.notes.blindness_reported.join(', ')}`);
        console.log('• limit: a dependency binary embedding the project path in an unrecognised spelling is not detected (MANUAL: Verifier calibration)');
      }
      return;
    }

    // Phase 47 (ADR-083). A thin dispatcher: lib/mutate.mjs does every mechanical step. Exit 0
    // for every reported outcome (a missing tool is a fallback, not a failure); only usage
    // errors die. stdin is never read and nothing is ever installed.
    case 'mutate': {
      const r = root();
      const sub = pos[0] === 'setup' || pos[0] === 'dismiss' || pos[0] === 'judge' ? pos[0] : null;
      checkFlags(sub ? `mutate ${sub}` : 'mutate', flags);
      if (sub === 'setup') {
        const s = await setupFor(r, pos[1] || null);
        if (s.error) die(s.error);
        if (flags.json) { json(s); return; }
        if (!s.exists) {
          writeFileSync(join(r, s.file), s.content);
          console.log(`✓ wrote ${s.file} — minimal ${s.tool} config; nothing installed`);
          if (s.assumed) console.log(`• ${s.assumed}`);
        } else if (s.tool === 'mutmut') {
          // Never rewritten: name what the installed major deprecated and print the replacements (≤3 lines).
          console.log(`• ${s.file} exists — left alone; ${s.note ?? 'add this section to it'}:\n${s.content.trimEnd().replace(/^/gm, '    ')}`);
          if (s.deprecated) console.log(`⚠ deprecated in mutmut ${s.major}: ${s.deprecated.map((d) => `${d.key} → ${d.replacement}`).join(', ')}`);
        } else {
          console.log(`• ${s.file} exists — left alone`);
        }
        return;
      }
      if (sub === 'judge') {
        // Phase 49 (D3/D6): the one writer of SURVIVORS.json. Written, never committed here — `ac verdict
        // record` commits it with the verdict. Every refusal dies before anything is written.
        const usage = 'usage: ac mutate judge <phase> <s:key|g:group>... --equivalent "<one line why>" | --test-gap ["<note>"]';
        const ph = pos[1] !== undefined ? findPhase(r, pos[1]) : null;
        if (!ph) die(pos[1] === undefined ? usage : `unknown phase "${pos[1]}" — ${usage}`);
        const ids = pos.slice(2);
        let note = flags['test-gap'];
        // `--test-gap s:abc` parses the key as the flag's value: a key is never a note.
        if (typeof note === 'string' && /^[sg]:/.test(note)) { ids.push(note); note = true; }
        const eq = flags.equivalent;
        if ((eq !== undefined) === (note !== undefined)) die(`name exactly one of --equivalent and --test-gap — ${usage}`);
        if (!ids.length) die(usage);
        let w;
        try {
          w = eq !== undefined
            ? await recordJudgements(r, ph.slug, { ids, triage: 'equivalent', justification: typeof eq === 'string' ? eq : '' })
            : await recordJudgements(r, ph.slug, { ids, triage: 'test-gap', justification: typeof note === 'string' ? note : null });
        } catch (e) { die(e.message); }
        if (flags.json) { json({ ...w, triage: eq !== undefined ? 'equivalent' : 'test-gap' }); return; }
        console.log(`✓ ${w.written} survivor(s) judged ${eq !== undefined ? 'equivalent' : 'test-gap'} — ${relative(r, w.file)}`);
        console.log('• written, not committed: commit it, or `ac verdict record` will');
        return;
      }
      if (sub === 'dismiss') {
        const d = await dismissTool(r, pos[1] || null);
        if (d.error) die(d.error);
        if (flags.json) json(d);
        else console.log(`✓ install suggestion dismissed for ${d.tool} in this project`);
        return;
      }
      // `--check 1` / `--json 1` parse the phase ref as the flag's value.
      const ref = pos[0] ?? [flags.check, flags.json, flags.survivors].find((v) => typeof v === 'string');
      const ph = ref !== undefined ? findPhase(r, ref) : null;
      if (ref !== undefined && !ph) die(`unknown phase "${ref}" — usage: ac mutate <phase> [--json|--survivors] | --check [<phase>] | setup | dismiss [<tool>] | judge <phase> <id>...`);
      if (!flags.check && !ph) die('usage: ac mutate <phase> [--json|--survivors] | --check [<phase>] | setup | dismiss [<tool>] | judge <phase> <id>...');
      const res = flags.check ? await checkMutate(r, ph?.slug ?? null) : await runMutate(r, ph.slug, { survivors: !!flags.survivors });
      if (flags.json) { json(res); return; }
      const t = res.tool;
      const via = t ? `${t.label} (${t.why})` : '';
      if (res.outcome === 'ready') {
        console.log(`✓ ${via} ${t.version ?? ''} at ${t.path}`.replace(/\s+/g, ' '));
      } else if (res.outcome === 'tool-missing') {
        if (res.notice === 'full') {
          console.log(`⊡ ${t.label} (${t.why}) is not installed — AI mutants used`);
          console.log(`  install: ${res.suggestion.install}`);
          if (res.suggestion.warning) console.log(`  ⚠ ${res.suggestion.warning}`);
          console.log('  astro-code never installs it. Silence this hint: ac mutate dismiss');
        } else console.log(`⊡ ${MUTATE_REMINDER}`);
      } else if (res.outcome === 'not-configured') {
        console.log(`⚠ ${t.label} is installed but not configured — run: ${res.hint}`);
      } else if (res.outcome === 'no-tool' || res.outcome === 'no-scope') {
        console.log(`⊡ ${res.fallback.reason}`);
      } else if (res.outcome === 'error' && (!t || (res.partial && !res.rerun))) {
        console.log(`⚠ ${res.error}`);
      } else {
        // Lead with the change (CONVENTIONS §Voice): outcome and counts, scope, tests, every survivor,
        // then per-file counts only where something needs a look, with the full versions' paths last.
        const c = res.counts;
        const total = Object.values(c).reduce((n, v) => n + v, 0);
        const sym = res.outcome === 'clean' ? '✓' : '⚠';
        if (res.partial) {
          // Never mistaken for a full run (ADR-085): the first line says so, then what the re-test did.
          const n = res.reproduce.match(/ac mutate (\d+)/)?.[1] ?? '<n>';
          const b = res.base_run ?? {};
          console.log(`partial re-run on top of the full run ${String(b.head ?? '?').slice(0, 7)} (${String(b.started_at ?? 'time unknown').replace('T', ' ').slice(0, 16)}) — not a recordable verdict; final: ac mutate ${n}`);
          const rr = res.rerun;
          if (!rr.open) console.log('• no open survivors — record against the last full run');
          else {
            console.log(`re-ran ${rr.open} open survivor(s): ${rr.killed_now} killed now · ${rr.still_open} still open${rr.not_reobserved ? ` · ${rr.not_reobserved} not re-observed` : ''} — the tool ran ${rr.executed} mutants${rr.extra_executed ? ` (${rr.extra_executed} beyond the open ones)` : ''}`);
            console.log(`narrowed: ${rr.narrowing.narrowed} — ${rr.narrowing.why}`);
          }
        }
        console.log(`${sym} ${via} · ${total} mutants: ${c.killed} killed · ${c.timeout} timeout · ${c.survived} survived · ${c['no-coverage']} no-coverage · ${c.error} error${res.ignored_count ? ` (+ ${res.ignored_count} ignored by the tool)` : ''}`);
        if (res.scope.length) {
          // Never the joined file list (it scales with the phase): the source, the sizes and why.
          const d = res.scope_detail;
          const unit = d.narrowed === 'functions' ? `${Object.values(d.functions ?? {}).reduce((n, q) => n + q.length, 0)} functions`
            : d.narrowed === 'files' ? null : `${d.line_ranges} line ranges`;
          console.log(`scope: ${d.source} — ${res.scope.length} files${unit ? `, ${unit}` : ''} (${d.why})`);
        }
        if (res.tests) {
          const t = res.tests;
          const shown = t.files.length ? `${t.files.slice(0, 5).join(', ')}${t.files.length > 5 ? `, +${t.files.length - 5}` : ''}` : 'all tests';
          console.log(`tests: ${t.source} — ${shown} (${t.mechanism})${t.note ? ` — ${t.note}` : ''}`);
        }
        if (res.workers) {
          // Phase 59: one budget line (with the tool's own cap note when there is one), and one cleaned line only when something was swept.
          const tw = res.tool_workers;
          console.log(`• workers: ${res.workers.n} (${res.workers.reason})${tw?.note ? ` — ${tw.flag ?? 'tool'}: ${tw.note}` : ''}`);
          if (res.cleaned) console.log(`• cleaned ${res.cleaned.count} dead run folder(s), ${(res.cleaned.bytes / (1024 * 1024)).toFixed(1)} MB`);
        }
        if (res.flaky) {
          // One line, bounded (e618): names capped at 5; the full list is in --json (`flaky`).
          const f = res.flaky;
          const nm = (t) => (typeof t === 'string' ? t : `(unnamed failure: ${t.command})`);
          const list = (a) => `${a.slice(0, 5).map(nm).join(', ')}${a.length > 5 ? `, +${a.length - 5}` : ''}`;
          if (!f.checked) console.log(`• flaky check not run: ${f.reason ?? 'no reason given'}`);
          else if (f.tests.length) {
            const how = { excluded: 'excluded from the mutation run', discounted: 'discounted by the report\'s attribution', unverified: 'unverified: run marked incomplete' }[f.kills] ?? f.kills;
            console.log(`⚠ flaky: ${list(f.tests)} — kills ${how}`);
          } else if (!f.baseline_failing.length) console.log(`• flaky check: stable (${f.runs} runs, ${(f.duration_ms / 1000).toFixed(1)}s)`);
          if (f.checked && f.baseline_failing.length) console.log(`• tests already fail before mutating: ${list(f.baseline_failing)}`);
        }
        if (res.error) console.log(`⚠ ${res.error}`);
        if (res.survivors.length) {
          // Groups, not a flat dump (e618, D6): open groups only, 20 of them, 3 members each; the full
          // list is `--json`. Judged survivors are counted apart from the ones still needing a verdict.
          const tr = res.triage ?? { judged: 0, open: res.survivors.length, test_gap: 0, untriaged: res.survivors.length };
          const n = res.reproduce.match(/ac mutate (\d+)/)?.[1] ?? '<n>';
          const open = (res.groups ?? []).filter((g) => g.open > 0);
          console.log(`survivors: ${res.survivors.length} in ${(res.groups ?? []).length} groups — ${tr.judged} judged, ${tr.open} open`);
          console.log(`judged (SURVIVORS.json): ${tr.judged} equivalent`);
          console.log(`open: ${tr.open} (${tr.test_gap} test-gap, ${tr.untriaged} untriaged)`);
          const byKey = new Map(res.survivors.map((s) => [s.key, s]));
          for (const g of open.slice(0, 20)) {
            const where = g.text_only ? 'text-only (string/message literals)' : `${g.file} · ${g.fn ?? '(outside any function)'} · ${g.kind}`;
            console.log(`⚠ ${where} — ${g.open} open [${g.id}]`);
            const members = g.keys.map((k) => byKey.get(k)).filter((m) => m && !(m.triage === 'equivalent' && m.judged));
            for (const m of members.slice(0, 3)) console.log(`    ${g.text_only ? `${m.file}:` : ''}${m.line ?? '?'} ${m.key}${m.triage === 'test-gap' ? ' (test-gap)' : ''}`);
            if (members.length > 3) console.log(`    +${members.length - 3} more`);
          }
          if (open.length > 20) console.log(`+${open.length - 20} more groups — ac mutate ${n} --json`);
          if (tr.stale) console.log(`• ${tr.stale} judgement(s) match no survivor now — kept in ${tr.file}`);
          if (tr.invalid) console.log(`⚠ ${tr.invalid} invalid entr${tr.invalid === 1 ? 'y' : 'ies'} in ${tr.file} ignored`);
        }
        const look = Object.entries(res.per_file).filter(([, k]) => k.survived || k['no-coverage'] || k.timeout || k.error || k.not_run || k.ignored);
        for (const [f, k] of look.slice(0, 20)) {
          console.log(`  ${f} — ${k.killed} killed · ${k.survived} survived · ${k.timeout} timeout · ${k['no-coverage']} no-coverage · ${k.error} error${k.ignored ? ` · ${k.ignored} ignored` : ''}${k.not_run ? ` · ${k.not_run} not run` : ''}`);
        }
        if (look.length > 20) console.log(`  +${look.length - 20} more files (full list below)`);
        if (res.out_of_scope_count) console.log(`  ${res.out_of_scope_count} mutants outside the scope not counted`);
        if (res.capped) {
          // Name the step, how far it got and the key to raise (D4); the cap is doubled as a first guess.
          const cp = res.cap;
          const n = res.reproduce.match(/ac mutate (\d+)/)?.[1] ?? '<n>';
          console.log(`⚠ cap reached after ${res.cap_seconds}s during ${cp.step ?? 'step unknown'} — ${cp.tested ?? 0} of ${cp.total ?? '?'} mutants tested; raise for this phase: ac config set mutation.phases.${n}.cap_seconds ${res.cap_seconds * 2}`);
          if (res.not_run_files.length) console.log(`⚠ not run: ${res.not_run_files.length} file(s): ${res.not_run_files.join(', ')}${res.not_run_note ? ` (${res.not_run_note})` : ''}`);
        } else if (res.outcome === 'incomplete' && res.not_run_count) {
          console.log(`⚠ incomplete — ${res.not_run_count} mutants not run`);
        }
        for (const w of res.warnings) console.log(`⚠ ${w}`);
        if (res.full_list) console.log(`full list: ${res.full_list}`);
        if (res.log) console.log(`log: ${res.log}`);
      }
      return;
    }

    case 'claim': {
      const r = root();
      const type = pos[0];
      if (type !== 'milestone' && type !== 'phase') die('usage: ac claim <milestone|phase> [milestone-number]');
      const milestone = type === 'phase' ? Number(pos[1]) : undefined;
      if (type === 'phase' && !Number.isInteger(milestone)) die('usage: ac claim phase <milestone-number>');
      const res = claim({ root: r, type, milestone });
      if (res.source === 'error') die(res.error);
      console.log(res.number); // machine-readable: just the number on stdout
      console.error(`[${res.source}] ${res.message ?? ''}`);
      return;
    }

    case 'registry': {
      const r = root();
      if (pos[0] === 'init') {
        checkFlags('registry init', flags);
        const res = initRegistry({ root: r, force: !!flags.force });
        if (!res.ok) die(res.error);
        if (res.created) console.log(`✓ registry initialized on ${res.branch} — backfilled ${res.claims} claim(s)`);
        else console.log(`• registry already initialized (${res.claims} claim(s)) — pass --force to rebuild from roadmaps`);
        return;
      }
      if (pos[0] === 'reconcile') {
        const { named, renumber } = reconcileArgs(tail, flags, pos);
        const report = await reconcileRegistry({ root: r, apply: flags.apply === true, named, renumber });
        // an ADR move that failed AFTER the registry write: the write stands, the exit code says so
        const renumberFailed = report.ok && report.applied && report.adr.renumber.some((x) => !x.ok);
        if (flags.json === true) {
          json(report); // exactly one document on stdout; the exit code carries the failure
          if (!report.ok || renumberFailed) process.exitCode = 1;
          return;
        }
        if (!report.ok) {
          if (report.changes) for (const line of renderReconcile(report)) console.log(line);
          die(report.error);
        }
        for (const line of renderReconcile(report)) console.log(line);
        if (renumberFailed) process.exitCode = 1;
        return;
      }
      if (pos[0] !== 'show') die('usage: ac registry <show|init [--force]|reconcile [--apply] [--json] [--abandon <n,…>] [--retire <n,…>] [--abandon-fix <id,…>] [--reason "…"] [--renumber-adr <file|id>]>');
      const reg = readRegistry(r);
      if (!reg.available) {
        console.error(
          reg.unreachable
            ? `cannot reach \`${reg.remote}\` to read ${reg.branch} — the registry may be intact; this is a connectivity failure, not an empty registry`
            : 'no coordinated remote — add an origin, then `ac registry init`',
        );
        json({ available: false, unreachable: !!reg.unreachable });
      } else {
        json(reg.registry);
      }
      return;
    }

    case 'config': {
      const r = root();
      const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
      if (pos[0] === 'set') {
        const [, key, ...valParts] = pos;
        if (!key) die('usage: ac config set <key[.subkey]> <value>');
        const raw = valParts.join(' ');
        let value = raw;
        try { value = JSON.parse(raw); } catch { /* keep string */ }
        const segs = key.split('.');
        const next = await updateConfig(r, (c) => {
          let node = c;
          for (let i = 0; i < segs.length - 1; i++) {
            if (node[segs[i]] == null || typeof node[segs[i]] !== 'object') node[segs[i]] = {};
            node = node[segs[i]];
          }
          node[segs[segs.length - 1]] = value;
          return c;
        });
        json({ [key]: getPath(next, key) });
      } else if (pos[0] === 'unset') {
        const key = pos[1];
        if (!key) die('usage: ac config unset <key[.subkey]>');
        const segs = key.split('.');
        await updateConfig(r, (c) => {
          let node = c;
          for (let i = 0; i < segs.length - 1; i++) {
            if (node[segs[i]] == null || typeof node[segs[i]] !== 'object') return c;
            node = node[segs[i]];
          }
          delete node[segs[segs.length - 1]];
          return c;
        });
        json({ unset: key });
      } else if (pos[0] === 'get') {
        const cfg = effectiveConfig(loadConfig(r));
        if (!pos[1] || /^(models|reasoning)\b/.test(pos[1])) noteLocalModel();
        json(pos[1] ? (getPath(cfg, pos[1]) ?? null) : cfg);
      } else {
        noteLocalModel();
        json(effectiveConfig(loadConfig(r)));
      }
      return;
    }

    case 'models': {
      // Speed switch: apply a whole per-role tier preset in one shot, instead of
      // six `ac config set models.<role>` calls. The profile ladder is opus→sonnet, except
      // the wave `integrator`, which balanced and fast run on haiku 5.5 (#125); any other
      // role may still be set to haiku by the user (ADR-073). See lib/models.mjs.
      //   ac models                  print the current effective tiers
      //   ac models <profile>        apply the preset (persist to config.models)
      //   ac models <profile> --preview   print the preset JSON without writing
      //                                   (used by /astro-execute --fast for a
      //                                    one-off run that doesn't persist)
      // A profile sets the model tier AND the reasoning depth together: both
      // move cost, and leaving one at the host default while switching the
      // other makes "go faster" only half-work.
      //   ac models <profile> --user      write the preset as YOUR default for every
      //                                   project (~/.astro/config.json, #110); a
      //                                   project's own config still wins per role
      const name = pos[0];
      if (flags.user && name) {
        let preset;
        try { preset = { models: profileModels(name), reasoning: profileReasoning(name) }; } catch (e) {
          die(`${e.message} (usage: ac models [${PROFILE_NAMES.join('|')}] [--user] [--preview])`);
        }
        const res = setUserRoleDefaults(preset);
        if (!res.ok) die(res.error);
        console.log(`✓ your default models + reasoning → ${name} profile (${res.file}) — a project's .astrocode/config.json still wins per role`);
        json(preset);
        return;
      }
      const r = root();
      if (!name) {
        const c = effectiveConfig(loadConfig(r));
        noteLocalModel();
        const out = { models: c.models || {}, reasoning: c.reasoning || {} };
        // Where each role's value comes from — project, user (~/.astro/config.json) or
        // built-in (unset: the session model / the default reasoning).
        if (!localModelSession().local) out.sources = withUserRoleDefaults(loadConfig(r)).sources;
        json(out);
        return;
      }
      let preset;
      let reasoningPreset;
      try {
        preset = profileModels(name);
        reasoningPreset = profileReasoning(name);
      } catch (e) {
        die(`${e.message} (usage: ac models [${PROFILE_NAMES.join('|')}] [--user] [--preview])`);
      }
      if (flags.preview) {
        noteLocalModel();
        json(localModelSession().local ? { models: sessionModels(), reasoning: {} } : { models: preset, reasoning: reasoningPreset });
        return;
      }
      const next = await updateConfig(r, (c) => ({ ...c, models: preset, reasoning: reasoningPreset }));
      console.log(`✓ models + reasoning → ${name} profile`);
      if (localModelSession().local) console.log(`• stored, but this session is on a local model (${localModelSession().why}) — agents keep running on the session's model`);
      json({ models: next.models, reasoning: next.reasoning });
      return;
    }

    case 'canon': {
      const r = root();
      if (pos[0] === 'check') {
        // #35 — the gate projects built by hand: is the committed mirror the registry's copy?
        checkFlags('canon check', flags);
        const res = canonCheck(r);
        // ADR-087 — one row per ADR finding, each with its fix; silent when the project is clean.
        const adr = res.adr || [];
        for (const f of adr) console.error(`✖ ${f.subject}: ${f.detail} → ${f.fix}`);
        const adrTail = adr.length ? `${adr.length} ADR problem(s)` : '';
        if (res.error) die(adr.length ? `${res.error} · ${adrTail}` : res.error);
        if (!res.available) {
          if (adr.length) die(adrTail);
          console.log(`• no shared registry in use (${res.reason}) — nothing to compare`);
          return;
        }
        if (res.ok && !adr.length) { console.log(`✓ local canon matches ${res.branch}`); return; }
        if (res.ok) die(adrTail);
        for (const d of res.drift) console.error(`✖ ${d.id}: ${d.kind}`);
        if (res.conventions !== 'same') console.error(`✖ CONVENTIONS.md: ${res.conventions}`);
        die(`local canon differs from ${res.branch} (${res.drift.length} decision(s)${res.conventions !== 'same' ? ', CONVENTIONS.md' : ''})${adrTail ? ` · ${adrTail}` : ''}`);
      }
      if (pos[0] === 'stats') {
        checkFlags('canon stats', flags);
        const s = canonStats(r);
        const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
        console.log(`handed to every agent: ${kb(s.injectedBytes)} ≈ ${s.injectedTokens.toLocaleString('en-US')} tokens` +
          (s.fullBytes > s.injectedBytes ? `  (the full log would be ${kb(s.fullBytes)})` : ''));
        console.log(`  CONVENTIONS.md ${kb(s.conventionsBytes)} · DECISIONS.md ${kb(s.decisionsBytes)}`);
        const c = s.counts;
        console.log(`  decisions: ${c.live} in force · ${c.superseded} superseded · ${c.retired} retired · ${c.duplicate} duplicate stub(s)`);
        return;
      }
      if (pos[0] === 'pull') {
        checkFlags('canon pull', flags);
        const res = canonPull(r, { force: flags.force === true });
        if (!res.ok) {
          console.error('• no coordinated remote — canon is local-only');
        } else {
          // ADR-053 (D7/C9) — the two observably different outcomes ("I changed your
          // files" and "I changed nothing") must never print the same line: that
          // byte-identical success line is what let both production incidents hide in
          // plain sight. Reported per file, so a partial pull (one file updated, one
          // refused, one already current) is never flattened into one summary line.
          const names = Object.keys(res.files);
          if (!names.length) {
            console.log(`• nothing to pull — ${res.branch} has no canon yet`);
          } else if (names.every((n) => res.files[n].status === 'unchanged')) {
            console.log(`• already up to date with ${res.branch} — ${names.join(', ')} unchanged`);
          } else {
            for (const name of names) {
              const { status } = res.files[name];
              if (status === 'updated') console.log(`✓ ${name}: updated from ${res.branch}`);
              else if (status === 'unchanged') console.log(`• ${name}: already up to date`);
              else console.error(`⚠ ${name}: refused`);
            }
          }
          for (const ref of res.refused) {
            console.error(
              `⚠ ${ref.file} was NOT overwritten — ${ref.reason}.${ref.fixes.length ? ` Fix: ${ref.fixes.join(', ')}.` : ''}`,
            );
          }
          // ADR-034: a preserved entry means the local file diverged from the registry.
          // Silence here is what let the old overwrite destroy work unnoticed.
          if (res.preserved.length) {
            console.error(
              `⚠ kept ${res.preserved.length} local-only decision(s) the registry has never seen: ${res.preserved.join(', ')} — ` +
                `re-add them via \`ac decision add\` so they reach the team (DECISIONS.md is never bulk-pushed).`,
            );
          }
          // A local paragraph before the first ADR is replaced by the registry's preamble: named
          // here and saved, never dropped silently (fix 2026-10-23-canon-pull-silently-deletes-hand).
          if (res.discarded && res.discarded.length) {
            const first = res.discarded[0].split('\n')[0];
            console.error(
              `⚠ removed ${res.discarded.length} paragraph(s) before the first ADR in DECISIONS.md (the registry's preamble wins): "${first.length > 80 ? `${first.slice(0, 79)}…` : first}"` +
                (res.discardedFile ? ` — saved to ${relative(r, res.discardedFile)}` : ''),
            );
          }
          // ADR-053 (D5) — a genuine same-id collision refuses and names BOTH sides;
          // nothing is ever renumbered or moved.
          for (const c of res.collisions) {
            console.error(
              `⚠ ${c.id} collision — local has "${c.localTitle}", the registry has "${c.remoteTitle}". ` +
                `Nothing was changed; record a new decision that supersedes one of them.`,
            );
          }
          // ADR-053 (D6) — reported on EVERY sync, never collapsed by a plain pull.
          for (const d of res.duplicates) {
            console.error(
              `⚠ duplicate decision "${d.title}": ${d.ids.join(', ')} — run \`ac canon dedupe\` to collapse.`,
            );
          }
        }
      } else if (pos[0] === 'push') {
        checkFlags('canon push', flags);
        const res = canonPush(r, { dryRun: flags['dry-run'] === true });
        if (!res.ok) die(res.error || 'no coordinated remote — cannot push canon');
        else if (res.dryRun) {
          const what = !res.remoteExists
            ? `would CREATE CONVENTIONS.md on ${res.branch}`
            : res.wouldChange
              ? `would UPDATE CONVENTIONS.md on ${res.branch}`
              : `CONVENTIONS.md on ${res.branch} is already identical — a real push would change nothing`;
          console.log(`◆ dry run: ${what}. NOTHING was published.`);
        } else console.log(`✓ published ${res.pushed.join(', ')} to ${res.branch}`);
      } else if (pos[0] === 'dedupe') {
        checkFlags('canon dedupe', flags);
        const res = canonDedupe(r);
        if (!res.ok) die(res.error);
        // #45 — say WHERE each duplicate was removed: a local-only collapse used to print
        // the same ✓ and was silently undone by the next pull.
        const seen = new Set();
        for (const rem of [...res.registryRemoved, ...res.removed]) {
          if (seen.has(rem.id)) continue;
          seen.add(rem.id);
          const onReg = res.registryRemoved.some((x) => x.id === rem.id);
          const onLocal = res.removed.some((x) => x.id === rem.id);
          const where = onReg && onLocal ? `${res.branch} + local` : onReg ? res.branch : 'local only';
          console.log(`✓ removed ${rem.id} — duplicate of ${rem.keptId} ("${rem.title}") [${where}]`);
        }
        if (!seen.size) console.log('• no exact-duplicate decisions found — nothing collapsed');
        else if (res.scope === 'local') console.log('  no shared registry in use — only the local DECISIONS.md changed');
      } else {
        const text = canonText(r);
        process.stdout.write((text || '(no canon yet — fill in .astrocode/CONVENTIONS.md)') + '\n');
      }
      return;
    }

    case 'decision': {
      const r = root();
      if (pos[0] === 'add') {
        const title = pos.slice(1).join(' ').trim();
        if (!title) die('usage: ac decision add "<title>" [--why "…"] [--rejected "…"]');
        checkFlags('decision add', flags);
        const res = await addDecision(r, {
          title,
          why: typeof flags.why === 'string' ? flags.why : '',
          rejected: typeof flags.rejected === 'string' ? flags.rejected : '',
        });
        dieOnRefusedAdd(res);
        const tag = res.source === 'remote' ? `[shared: ${res.branch}]` : '[local]';
        // #77 — the identical decision is already in force: nothing is added, and the
        // existing id is what a retry (or a caller citing the decision) needs.
        if (res.existing) {
          console.log(`• already recorded as ${res.id} — ${res.title} ${tag} · in force, nothing added`);
          if (res.adr) console.log(adrLine(res.adr));
          return;
        }
        console.log(`✓ ${res.id} — ${res.title} (${res.date}) ${tag}`);
        if (res.adr) console.log(adrLine(res.adr));
        if (res.publishedConventions) console.log(`✓ published CONVENTIONS.md to ${res.branch}`);
        // ADR-053 (D3) — the implicit publish REFUSED because it would have overwritten a
        // teammate's newer published copy. Loud on stderr: the decision still landed, so a
        // caller reading only the ✓ line would otherwise believe their convention edit is
        // shared when it is not — and the destructive version of this was silent too.
        if (res.conventionsRefused) {
          const c = res.conventionsRefused;
          console.error(
            `⚠ did NOT publish ${c.file} — ${c.reason}. ` +
              `Reconcile first: \`${c.fixes[0]}\` takes the registry's copy (yours is replaced, so keep your edit), ` +
              `then re-apply it and \`${c.fixes[1]}\` to publish deliberately.`,
          );
        }
        // ADR-039: an add that had to rescue local-only entries means the working tree had
        // decisions the registry has never seen. Silence here is what let them be destroyed.
        if (res.preserved && res.preserved.length) {
          console.error(`⚠ carried ${res.preserved.length} local-only decision(s) into the shared log: ${res.preserved.join(', ')}`);
        }
        if (res.duplicates && res.duplicates.length) {
          for (const d of res.duplicates) {
            console.error(
              `⚠ duplicate decision "${d.title}": ${d.ids.join(', ')} — run \`ac canon dedupe\` to collapse.`,
            );
          }
        }
      } else if (pos[0] === 'list') {
        checkFlags('decision list', flags);
        const { decisions } = loadCanon(r);
        // #36 — by default what agents see (live in full, stubs for the rest); --all = the log
        process.stdout.write((decisions ? (flags.all ? decisions : inForceText(decisions).trim()) : '(no decisions yet)') + '\n');
      } else if (pos[0] === 'supersede' || pos[0] === 'retire' || pos[0] === 'amend') {
        const sub = pos[0];
        const id = String(pos[1] || '').toUpperCase();
        if (!/^(?:ADR|D)-\d+$/.test(id)) die(`usage: ac decision ${sub} <ADR-NNN|D-NNN> …  (see \`ac help decision\`)`);
        checkFlags(`decision ${sub}`, flags);
        const str = (k) => (typeof flags[k] === 'string' ? flags[k] : undefined);
        let res;
        if (sub === 'supersede') {
          res = supersedeDecision(r, id, { by: String(str('by') || '').toUpperCase(), reason: str('reason') || '' });
        } else if (sub === 'retire') {
          res = retireDecision(r, id, { reason: str('reason') || '' });
        } else {
          const bodyFile = str('body-file');
          if (flags['body-file'] !== undefined && !bodyFile) die('--body-file needs a path');
          const body = bodyFile ? readFileSync(bodyFile, 'utf8') : undefined;
          res = amendDecision(r, id, { reason: str('reason') || '', why: str('why'), rejected: str('rejected'), body });
        }
        if (!res.ok) die(res.error);
        const where = res.source === 'remote' ? `[shared: ${res.branch}]` : '[local]';
        const what = sub === 'supersede' ? `superseded by ${String(str('by')).toUpperCase()}` : sub === 'retire' ? 'retired' : 'amended';
        console.log(`✓ ${id} ${what} ${where}`);
        if (sub !== 'amend') console.log('  agents now see it as a one-line stub — its full text stays in DECISIONS.md');
      } else if (pos[0] === 'backfill') {
        checkFlags('decision backfill', flags);
        const res = backfillAdr(r, { apply: flags.apply === true });
        if (res.refused) die(res.fix ? `${res.error}. Fix: ${res.fix}` : res.error);
        if (!res.active) { console.log('• no ADR folder in this project — nothing to backfill'); return; }
        if (res.already) { console.log(`• already backfilled ${res.already} — nothing changed`); return; }
        const map = Object.entries(res.relabel);
        const shown = map.slice(0, 8).map(([from, to]) => `${from}→${to}`).join(', ');
        const refs = res.rewrites.reduce((n, x) => n + x.count, 0);
        console.log(
          `${res.applied ? '✓ claimed' : '• would claim'} ${res.claims.length} existing number(s), ` +
            `relabel ${map.length} log entr(ies)${map.length ? ` (${shown}${map.length > 8 ? `, +${map.length - 8} more` : ''})` : ''}, ` +
            `rewrite ${refs} reference line(s) in ${res.rewrites.length} file(s)` +
            (res.applied ? '' : ' — run again with --apply'),
        );
        for (const w of res.rewrites) console.log(`  ${res.applied ? 'rewrote' : 'rewrite'} ${w.file} (${w.count} line(s))`);
        for (const a of res.ambiguous) console.log(`⚠ ${a.file}:${a.line} — a log id that is also a folder number; check by hand`);
        for (const f of res.findings) console.log(`✖ ${f.subject}: ${f.detail} → ${f.fix}`);
      } else if (pos[0] === 'renumber') {
        checkFlags('decision renumber', flags);
        if (!pos[1] || !pos[2]) die('usage: ac decision renumber <file|id> <N|next> [--dry-run]');
        const res = await renumberDecision(r, pos[1], pos[2], { dryRun: flags['dry-run'] === true });
        if (!res.ok) die(res.error);
        for (const c of res.changed) console.log(`${res.dryRun ? '•' : '✓'} ${res.dryRun ? 'would change' : 'changed'} ${c}`);
        for (const u of res.unattributed) console.log(`⚠ ${u.file}:${u.line} cites ${res.fromId} — not added by this decision's branch, left unchanged`);
        console.log(
          `• ${res.fromId} → ${res.toId}: ${res.changed.length} file(s) ${res.dryRun ? 'would change' : 'changed'}, ` +
            `${res.unattributed.length} left for you, ${res.otherSide} other-side citation(s) left alone` +
            (res.dryRun ? ' (dry run — nothing written)' : ''),
        );
      } else {
        die('usage: ac decision <add|list|supersede|retire|amend|backfill|renumber>');
      }
      return;
    }

    case 'tune': {
      // Apply (or undo) the astro-recommended Claude Code settings — the officially
      // supported settings.json subset only, additively and reversibly.
      checkFlags('tune', flags);
      if (pos.length) die(`unexpected argument${pos.length > 1 ? 's' : ''} for \`ac tune\`: ${pos.join(' ')} (usage: ac tune [--user] [--undo])`);
      const scope = flags.user ? 'user' : 'project';
      const target = tuneTarget(scope, {
        projectRoot: flags.user ? undefined : root(),
        configDir: flags.user ? baseConfigDir() : undefined,
      });
      if (flags.undo) {
        const res = undoTune(target);
        console.log(res.undone
          ? `✓ tune undone in ${res.file} — removed ${res.removed.allow.length} allow entr(ies), ${res.removed.keys.length} key(s)`
          : `• nothing to undo in ${res.file} (no tune manifest recorded)`);
        return;
      }
      const res = applyTune(target);
      console.log(`✓ tuned ${res.file}  [${scope}]`);
      console.log(`  permissions.allow: +${res.added.allow.length} added` +
        (res.skippedAllow ? ` (${res.skippedAllow} already present)` : '') +
        ` — ac CLI, node --test, read-only git → fewer prompts outside Bypass mode`);
      console.log(res.added.keys.length
        ? `  set (were absent): ${res.added.keys.join(', ')}`
        : '  keys: all already user-set — left untouched');
      console.log(`  not touchable (internal-only /config state): ${UNTUNABLE.join(' · ')}`);
      console.log('  reverse any time: ac tune --undo' + (flags.user ? ' --user' : ''));
      return;
    }

    case 'statusline': {
      const sub = pos[0] || 'preview';
      if (sub === 'install') {
        const res = installStatusline(FRAMEWORK_ROOT);
        console.log(`✓ statusline deployed (${res.hooks} hook file(s)) and wired into ${res.wired.length} config dir(s):`);
        for (const w of res.wired) {
          console.log(`  ${w.ok ? '✓' : '⚠'} ${w.label}: ${w.dir}${w.ok ? '' : '  (skipped — unparseable settings.json)'}`);
        }
        console.log('  takes effect on the next statusline repaint (a keystroke or the next turn).');
        return;
      }
      if (sub === 'gauges') {
        // Per user, like agent_tools: `ac statusline gauges` shows, `<gauge|all> <mode>` sets.
        if (pos.length > 1) {
          if (pos.length !== 3) die(`usage: ac statusline gauges <${GAUGES.join('|')}|all> <${GAUGE_MODES.join('|')}>`);
          const res = setGaugeMode({ gauge: pos[1], mode: pos[2] });
          if (!res.ok) die(res.error);
          console.log(`✓ ${pos[1]} → ${pos[2]}  (~/.astro/config.json; next statusline repaint)`);
        }
        const modes = readGaugeModes();
        for (const g of GAUGES) console.log(`  ${g.padEnd(4)} ${modes[g]}`);
        return;
      }
      if (sub === 'dedupe') {
        // Per user: with the phase-band mod drawing, drop from the line what the band shows.
        if (pos.length > 1) {
          if (pos.length !== 2 || !['on', 'off'].includes(pos[1])) die('usage: ac statusline dedupe [on|off]');
          const res = setStatuslineDedupe({ on: pos[1] === 'on' });
          if (!res.ok) die(res.error);
        }
        console.log(`  dedupe ${statuslineDedupe() ? 'on' : 'off'}  — with the phase-band mod drawing, the statusline ${statuslineDedupe() ? 'drops' : 'keeps'} the milestone, phase track, state and live verb`);
        return;
      }
      if (sub !== 'preview') die(`unknown statusline subcommand "${sub}" — use install | preview | gauges | dedupe`);
      // Render the real hook against a representative Claude stdin blob so the
      // preview is WYSIWYG (dot + bar included). A tiny synthetic transcript drives
      // the recap + context-fill; --tokens/--model/--recap override the samples.
      // We run it under an isolated HOME so the leading busy/idle dot can be shown
      // (seeded here) without reading or writing the real session-state file.
      const cwd = process.cwd();
      const previewHome = join(tmpdir(), `ac-sl-preview-${process.pid}`);
      mkdirSync(join(previewHome, '.astro', 'code'), { recursive: true });
      const tp = join(previewHome, 'transcript.jsonl');
      const cacheRead = Number(flags.tokens) || 88_000;
      writeFileSync(tp,
        JSON.stringify({ type: 'user', message: { content: typeof flags.recap === 'string' ? flags.recap : 'wire up the new statusline' } }) + '\n' +
        JSON.stringify({ message: { usage: { input_tokens: 12_000, cache_creation_input_tokens: 4_000, cache_read_input_tokens: cacheRead } } }) + '\n');
      const now = Math.floor(Date.now() / 1000);
      const rec = flags.idle ? { prompt: now - 10, stop: now } : { prompt: now, at: now };
      writeFileSync(join(previewHome, '.astro', 'code', 'session-state.json'), JSON.stringify({ preview: rec }));
      // …and the user's gauge modes, so the preview draws what their real line will.
      writeFileSync(join(previewHome, '.astro', 'config.json'), JSON.stringify({ statusline: { gauges: readGaugeModes() } }));
      // seed the version file so the preview shows the ⊡ astro v<version> mark like the real line
      try { const v = (JSON.parse(readFileSync(join(FRAMEWORK_ROOT, 'package.json'), 'utf8')) || {}).version; if (v) writeFileSync(join(previewHome, '.astro', 'code', 'version'), v + '\n'); } catch { /* best-effort */ }
      const blob = {
        session_id: 'preview',
        workspace: { current_dir: cwd }, cwd,
        model: { id: typeof flags.model === 'string' ? flags.model : 'claude-opus-4-8', display_name: typeof flags.name === 'string' ? flags.name : 'Opus 4.8' },
        transcript_path: tp,
      };
      const hook = join(HOME_ROOT, 'hooks', 'astro-statusline.mjs');
      const r = spawnSync(process.execPath, [hook, ''], { input: JSON.stringify(blob), encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME: previewHome } });
      process.stdout.write((r.stdout || '(empty)') + '\n');
      return;
    }

    // Astro Fleet connector (lib/fleet.mjs, hooks/_astro-fleet.mjs). Needs no project:
    // it is machine-level, and reports sessions in any repo.
    case 'fleet': {
      const sub = pos[0];
      const usage = 'usage: ac fleet connect <url> --token <t> [--color #rrggbb] [--name <label>] [--hide-names] | status [--json] | pause | resume | color <#rrggbb> | disconnect';
      if (!sub) die(usage);
      checkFlags(`fleet ${sub}`, flags);
      const configDirs = [...configTargets().keys()];
      switch (sub) {
        case 'connect': {
          let url = pos[1];
          // `--hide-names <url>` parses as a flag value; give the URL back.
          let hide = flags['hide-names'];
          if (typeof hide === 'string') { if (!url) url = hide; hide = true; }
          if (!url) die(usage);
          const res = await fleetConnect({
            url, token: flags.token, color: flags.color, name: flags.name,
            hideNames: hide === undefined ? undefined : !!hide,
            frameworkRoot: FRAMEWORK_ROOT, hooksDir: join(ASTRO_HOME, 'hooks'), configDirs,
          });
          if (!res.ok) die(`not connected: ${res.error}`);
          console.log(`connected ✓  ${res.config.url}  colour ${res.config.color}${res.config.name ? `  as ${res.config.name}` : ''}${res.config.hide_names ? '  (project names hashed)' : ''}`);
          for (const w of res.wired) {
            if (w.ok) console.log(`✓ hooks → ${w.file}`);
            else console.error(`⚠ hooks NOT installed: ${w.error}`);
          }
          console.log('  new Claude Code sessions report to the fleet; a session already running picks it up on restart');
          return;
        }
        case 'status': {
          const s = fleetStatus({ configDirs });
          if (flags.json) { json(s); return; }
          if (!s.connected) { console.log('• not connected — `ac fleet connect <url> --token <t>`'); return; }
          console.log(`Fleet:     ${s.url}`);
          console.log(`Token:     ${s.token}`);
          console.log(`Colour:    ${s.color}${s.name ? `   Name: ${s.name}` : ''}${s.hide_names ? '   (project names hashed)' : ''}`);
          console.log(`Reporting: ${s.paused ? 'paused' : s.stopped ? 'STOPPED — token refused' : 'on'}`);
          console.log(`Queue:     ${s.queue} event(s)${s.backoff_until ? `, backing off until ${s.backoff_until}` : ''}`);
          console.log(`Last sent: ${s.last_success || 'never'}`);
          if (s.last_error) console.log(`Last error: ${s.last_error.at}  ${s.last_error.message}`);
          const missing = s.hooks.filter((h) => !h.installed);
          if (missing.length) console.log(`⚠ hooks missing in ${missing.map((h) => h.dir).join(', ')} — re-run \`ac fleet connect\``);
          return;
        }
        case 'pause':
        case 'resume': {
          const res = fleetSetPaused(sub === 'pause');
          if (!res.ok) die(res.error);
          console.log(sub === 'pause' ? '✓ fleet reporting paused — `ac fleet resume` to restart' : '✓ fleet reporting resumed');
          return;
        }
        case 'color': {
          const res = fleetSetColor(pos[1]);
          if (!res.ok) die(res.error);
          console.log(`✓ colour ${res.config.color} — sent with the next batch`);
          return;
        }
        case 'disconnect': {
          const res = fleetDisconnect({ configDirs });
          for (const u of res.unwired) {
            if (!u.ok) console.error(`⚠ ${u.error}`);
            else if (u.changed) console.log(`✓ fleet hooks removed from ${u.file}`);
          }
          console.log('✓ disconnected — fleet config and queue deleted');
          return;
        }
        case 'hook':
          // The same script the installed hook runs; reads stdin, exits 0, prints nothing.
          await import('../hooks/astro-fleet-hook.mjs');
          return;
        default:
          die(usage);
      }
      return;
    }

    case 'install': {
      const res = installClaude(FRAMEWORK_ROOT);
      // remember the clone path when installing from a git checkout, so `ac update` works later
      if (isRepo(FRAMEWORK_ROOT)) {
        try { mkdirSync(ASTRO_HOME, { recursive: true }); writeFileSync(join(ASTRO_HOME, 'source'), FRAMEWORK_ROOT + '\n'); } catch { /* best-effort */ }
      }
      console.log(`✓ home: ${res.home}  (${res.commands} commands, ${res.agents} agents, ${res.workflows} workflows, ${res.hooks} hooks)`);
      for (const t of res.targets) {
        if (t.selfHosted) {
          console.log(`✓ self-hosted → ${t.dir}  [${t.label}]  (source files in place — not symlinked)`);
          continue;
        }
        const hk = hooksPhrase(t.hooks);
        const who = t.hostLabel ? `${t.hostLabel} ` : '';
        console.log(`✓ ${who}→ ${t.dir}  [${t.label}]  (${t.commands} cmds, ${t.agents} agents${hk ? `, ${hk}` : ''})`);
        reportHookSkips(t);
      }
      reportAgentTools(res);
      reportGuards(res);
      if (claudeMeetsModFloor()) {
        reportPluginEnsure(ensurePlugin());
        pinPluginCaches(FRAMEWORK_ROOT, [...configTargets().keys()]);
        console.log('• optional on Claude Code: enforcement mods — see `ac mods status`, turn one on with `ac mods enable <feature>`');
      }
      console.log('  after pulling updates, refresh the global CLI: npm install -g .');
      return;
    }

    case 'opencode': {
      // OpenCode names models <provider>/<id>, not tiers. Translation and per-role pins live in
      // ~/.astro/config.json `opencode` (lib/hosts/opencode.mjs). The commands' host note has the
      // controller run `ac opencode models --json` and pass each role's id as the subagent's
      // `model`, so a project's own tiers and `--fast` apply at dispatch time.
      const sub = pos[0] || 'models';
      checkFlags(`opencode ${sub}`, flags);
      if (sub === 'models') {
        const res = resolveRoleModels({ root: findRoot(), fast: !!flags.fast });
        if (flags.json) { json(res.models); return; }
        for (const r of OPENCODE_ROLES) console.log(`  ${r.padEnd(11)} ${(res.models[r] || '(session model)').padEnd(46)} ${res.sources[r]}`);
        return;
      }
      let res;
      if (sub === 'map') {
        if (pos.length !== 3) die(`usage: ac opencode map <${OPENCODE_TIERS.join('|')}> <provider/model>`);
        res = setOpencodeModel({ kind: 'models', key: pos[1], id: pos[2] });
      } else if (sub === 'set') {
        if (pos.length !== 3) die(`usage: ac opencode set <${OPENCODE_ROLES.join('|')}> <provider/model>`);
        res = setOpencodeModel({ kind: 'roles', key: pos[1], id: pos[2] });
      } else if (sub === 'unset') {
        if (pos.length !== 2) die(`usage: ac opencode unset <${OPENCODE_ROLES.join('|')}>`);
        res = setOpencodeModel({ kind: 'roles', key: pos[1], id: null });
      } else {
        die('usage: ac opencode [models [--fast] [--json] | map <tier> <provider/model> | set <role> <provider/model> | unset <role>]');
      }
      if (!res.ok) die(res.error);
      const dirs = existsSync(join(ASTRO_HOME, 'commands')) ? republishHost(opencodeHost, FRAMEWORK_ROOT) : [];
      console.log(`✓ saved to ${res.file}${dirs.length ? ` and re-stamped the OpenCode agents in ${dirs.join(', ')}` : ''}`);
      return;
    }

    case 'agent-tools': {
      // #93 — extra MCP tools for astro-code's agents, per user (~/.astro/config.json). The
      // only writer of that key: validated, other keys preserved, applied to the installed
      // agents at once. /astro-config drives this from the session's own tool list.
      const names = agentNames(FRAMEWORK_ROOT);
      const sub = pos[0];
      if (!sub || sub === 'list') {
        checkFlags('agent-tools', flags);
        const at = readAgentTools({ agents: names });
        let config = {};
        try { config = (JSON.parse(readFileSync(join(homedir(), '.astro', 'config.json'), 'utf8')) || {}).agent_tools || {}; } catch { /* reported below */ }
        const perAgent = Object.fromEntries(names.map((n) => [n, at.forAgent(n)]));
        if (flags.json) { json({ config, agents: perAgent, agentNames: names, warnings: at.warnings }); return; }
        for (const w of at.warnings) console.error(`⚠ ${w}`);
        if (!Object.values(perAgent).some((l) => l.length)) {
          console.log('• no extra tools for the agents — add some with `ac agent-tools add <agent|*> <MCP tool name>` or /astro-config');
          return;
        }
        for (const [n, list] of Object.entries(perAgent)) console.log(`  ${n.padEnd(22)} ${list.length ? list.join(', ') : '—'}`);
        return;
      }
      if (!['add', 'remove', 'clear'].includes(sub)) die('usage: ac agent-tools [list|add <agent|*> <tool…>|remove <agent|*> <tool…>|clear [<agent|*>]] [--json]');
      checkFlags(`agent-tools ${sub}`, flags);
      const target = pos[1];
      const tools = pos.slice(2);
      if (sub !== 'clear' && (!target || !tools.length)) die(`usage: ac agent-tools ${sub} <agent|*> <MCP tool name>…`);
      const res = updateAgentTools({ agents: names, op: sub, target, tools });
      if (!res.ok) die(res.error);
      if (!existsSync(join(ASTRO_HOME, 'agents'))) {
        console.log('✓ saved to ~/.astro/config.json — astro-code is not installed yet; `ac install` applies it');
        return;
      }
      const applied = refreshAgents(FRAMEWORK_ROOT);
      for (const w of applied.warnings) console.error(`⚠ ${w}`);
      console.log(`✓ saved to ~/.astro/config.json and applied: ${applied.extended.length} agent(s) extended${applied.extended.length ? ` (${applied.extended.join(', ')})` : ''}`);
      console.log('  new sessions pick it up — restart Claude Code for a session already running');
      return;
    }

    case 'mods': {
      // Phase 36 (ADR-071) — the optional Claude Code enforcement layer. A thin renderer: the
      // registry, the switches and every `claude plugin` call live in lib/mods.mjs, the only
      // writer of the `mods` key in ~/.astro/config.json.
      for (const k of ['json', 'switches-only', 'position']) if (typeof flags[k] === 'string') { pos.push(flags[k]); flags[k] = true; }
      const names = FEATURES.map((f) => f.name);
      const unknownFeature = (n) => die(`unknown feature "${n}" — use one of: ${names.join(', ')}`);
      const sub = pos[0] || 'status';
      const feature = pos[1];
      if (sub === 'status') {
        if (feature !== undefined && !names.includes(feature)) unknownFeature(feature);
        if (flags['switches-only']) {
          // the hot path (the plugin's session.start, the settings hooks): the file and nothing else
          const r = readMods();
          json({ switches: r.switches, warnings: r.warnings, machinePrefixes: r.machinePrefixes });
          return;
        }
        const st = modsStatus();
        if (feature !== undefined) st.features = st.features.filter((f) => f.name === feature);
        if (flags.json) { json(st); return; }
        const cc = st.claude.found ? (st.claude.version || 'an unreadable version') : 'not found';
        console.log(`Claude Code ${cc} · astro-mods plugin installed in ${st.plugin.dirs.filter((d) => d.installed).length}/${st.plugin.total} config dir(s)`);
        for (const f of st.features) {
          console.log(`  ${f.name.padEnd(14)} ${f.on ? 'on ' : 'off'}  ${f.kind.padEnd(4)}  ${f.why || 'takes effect'}`);
          if (f.on) for (const r of f.enforcement || []) console.log(`    ${enforcementLine(r)}`);
        }
        for (const w of st.warnings) console.error(`⚠ ${w}`);
        return;
      }
      if (sub === 'feed') {
        // Phase 42 -- what the SessionStart / PreCompact hooks print, as JSON, for the brief-section
        // mod (lib/modfeed.mjs). Read-only: never syncs, never logs usage.
        checkFlags('mods feed', flags);
        if (feature !== undefined && !names.includes(feature)) unknownFeature(feature);
        if (feature !== 'brief-section') die(feature ? `no feed for ${feature} (the only feed is brief-section)` : `usage: ac mods feed brief-section [--position]   (features: ${names.join(', ')})`);
        json(await briefSectionFeed({ cwd: process.cwd(), dir: principlesDir(), positionOnly: flags.position === true }));
        return;
      }
      if (sub !== 'enable' && sub !== 'disable') die('usage: ac mods [status [<feature>]|enable <feature>…|disable <feature>…|feed brief-section [--position]] [--json]');
      checkFlags(`mods ${sub}`, flags);
      if (!feature) die(`usage: ac mods ${sub} <feature>…   (features: ${names.join(', ')})`);
      // several features at once; every name is checked before any switch changes
      const wanted = [...new Set(pos.slice(1))];
      for (const n of wanted) if (!names.includes(n)) unknownFeature(n);
      const results = [];
      const one = (feature) => {
        if (sub === 'disable') {
          const res = disableMod({ feature });
          if (!res.ok) die(res.error);
          if (flags.json) { results.push(res); return; }
          if (res.hooks) {
            const n = res.hooks.filter((r) => r.outcome === 'removed').length;
            console.log(`✓ ${feature} off — guard removed from ${n} config dir(s)`);
            for (const r of res.hooks.filter((x) => x.outcome === 'failed')) console.error(`⚠ ${r.dir} [${r.label}]: ${r.error}`);
            return;
          }
          console.log(`✓ ${feature} off${res.kind === 'mod' ? ' — the astro-mods plugin stays installed and inert' : ''}`);
          return;
        }
        const res = enableMod({ feature });
        if (!res.ok) die(res.error);
        const failed = (res.plugin || []).some((r) => r.outcome === 'collision' || r.outcome === 'failed')
          || (res.hooks || []).some((r) => r.host === 'claude' && r.outcome === 'failed');
        if (failed) process.exitCode = 1;
        if (flags.json) { results.push(res); return; }
        console.log(`✓ ${feature} on — saved to ~/.astro/config.json`);
        if (!res.built) console.log(res.parked ? `• parked — ${res.parked}; the switch is recorded but does nothing yet` : `• not built yet — takes effect when phase ${res.phase} lands`);
        for (const r of res.hooks || []) {
          if (r.host === 'claude') {
            if (r.outcome === 'added') console.log(`✓ guard → ${r.dir} [${r.label}]`);
            else if (r.outcome === 'failed') console.error(`⚠ ${r.dir} [${r.label}]: ${r.error}`);
          } else if (r.outcome === 'native') console.log(`✓ Cursor: native preToolUse → ${r.dir}`);
          else if (r.outcome === 'import') console.log('• Cursor: via Claude Code import');
          else console.error(`⚠ Cursor: not enforced (${r.error || r.outcome})`);
        }
        if (res.claude === 'absent') console.error(`⚠ ${feature} is a Claude Code mod — no Claude Code found here, so it cannot take effect (switch recorded)`);
        else if (res.claude === 'old' || res.claude === 'unknown') console.error(`⚠ ${feature} needs Claude Code ≥ ${MOD_FLOOR} (found ${res.version || 'an unreadable version'}) — switch recorded; plugin not installed`);
        if (res.install === 'needed') console.error('⚠ astro-mods is not shipped yet (~/.astro/code/mods missing) — run `ac install` first, then re-run `ac mods enable ' + feature + '` (switch recorded)');
        // enable never installs the plugin (ADR-075): a dir without it is named with `ac install`
        for (const r of (res.plugin || []).filter((x) => x.outcome !== 'already')) {
          console.error(`⚠ ${r.dir} [${r.label}]: ${r.message}`);
          if (r.fix) console.error(`  fix: ${r.fix}`);
        }
      };
      for (const f of wanted) one(f);
      if (flags.json) json(results.length === 1 ? results[0] : results);
      return;
    }

    case 'uninstall': {
      // astro-mods FIRST: the marketplace Claude holds points INTO the astro home that
      // uninstallClaude() deletes, so removing the plugin afterwards would leave a dangling
      // marketplace registered in every profile. Silent without a qualifying claude.
      if (claudeMeetsModFloor()) {
        for (const r of removePlugin()) {
          if (r.outcome === 'removed') console.log(`✓ astro-mods removed → ${r.dir} [${r.label}]`);
          else if (r.outcome === 'failed') console.error(`⚠ astro-mods removal failed in ${r.dir} [${r.label}]: ${r.message}`);
        }
      }
      // The fleet hook runs from ~/.astro/code/hooks, which uninstall deletes: leaving
      // its settings.json entries behind would fail on every tool call in every session.
      const fleet = fleetStatus();
      if (fleet.connected) {
        fleetDisconnect({ configDirs: [...configTargets().keys()] });
        console.log('✓ fleet reporting disconnected (its hooks run from the astro home)');
      }
      const res = uninstallClaude();
      console.log(`✓ removed ${res.removed} symlink(s) across all config dirs and deleted ${res.home}`);
      return;
    }

    case 'stats': {
      // Transcripts are keyed by the project dir, not by .astrocode — so stats works
      // in any repo. Try the .astrocode root, then the cwd.
      const since = typeof flags.since === 'string' ? flags.since : undefined;
      const session = typeof flags.session === 'string' ? flags.session : undefined;
      const candidates = [...new Set([findRoot(), process.cwd()].filter(Boolean))];
      let s = null;
      for (const c of candidates) {
        const x = collectStats(c, { since, session });
        if (x.available) { s = x; break; }
        s = s || x;
      }
      if (!s || !s.available) die(`no transcripts found (looked in ${s ? s.dir : 'the project dir'})`);
      if (flags.json) { json(s); return; }
      const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      const secs = Math.round(s.wallMs / 1000);
      const dur = secs >= 3600 ? `${(secs / 3600).toFixed(1)}h` : secs >= 60 ? `${(secs / 60).toFixed(1)}m` : `${secs}s`;
      console.log(`Transcripts: ${s.files} file(s)${since ? ` since ${since}` : ''}${session ? ` (session ${session})` : ''}`);
      console.log(`Turns:       ${fmt(s.turns)}`);
      console.log(`Output:      ${fmt(s.output)} tokens`);
      console.log(`Fresh input: ${fmt(s.fresh)} tokens  (input ${fmt(s.input)} + cache-creation ${fmt(s.cacheCreate)})`);
      console.log(`Cache reads: ${fmt(s.cacheRead)} tokens  (cheap — ${(s.cacheHitRatio * 100).toFixed(1)}% cache-hit)`);
      console.log(`Wall clock:  ${dur}  (first → last message)`);
      console.log('');
      console.log('note: whole session history for this project, not astro-code-only.');
      console.log('      scope one run with --since "<ISO timestamp>" (or --session <id>).');
      return;
    }

    case 'update': {
      const sourceFile = join(ASTRO_HOME, 'source');
      // locate the clone: explicit arg → running from a checkout → remembered source
      let clone = pos[0] ? resolve(pos[0]) : null;
      if (!clone && isRepo(FRAMEWORK_ROOT)) clone = FRAMEWORK_ROOT;
      if (!clone && existsSync(sourceFile)) clone = readFileSync(sourceFile, 'utf8').trim();
      if (!clone || !existsSync(clone)) die('cannot locate the astro-code clone — run `ac update <path-to-clone>` once to register it');
      if (!isRepo(clone)) die(`${clone} is not a git repository`);
      mkdirSync(ASTRO_HOME, { recursive: true });
      writeFileSync(sourceFile, clone + '\n');

      console.log(`updating from ${clone} …`);
      const pull = git(['pull', '--ff-only'], { cwd: clone });
      process.stdout.write(pull.stdout);
      if (pull.status !== 0) die(`git pull failed:\n${(pull.stderr || '').trim()}`);

      // if the global CLI is a copy (not running from the clone), reinstall it
      if (resolve(FRAMEWORK_ROOT) !== resolve(clone)) {
        console.log('refreshing global `ac` (npm install -g) …');
        const npm = spawnSync('npm', ['install', '-g', clone], { encoding: 'utf8', windowsHide: true });
        if (npm.status !== 0) console.error(`⚠ npm install -g failed — run it manually in ${clone}:\n${(npm.stderr || '').trim()}`);
        else console.log('✓ global `ac` refreshed');
      }

      const res = installClaude(clone);
      // The cached update check describes the version we just replaced; drop it so the
      // banner/statusline stop advertising an applied update (the SessionStart hook
      // re-runs the worker when the cache is missing).
      rmSync(join(ASTRO_HOME, 'update-check.json'), { force: true });
      console.log(`✓ installed → ${res.home} (${res.commands} cmds, ${res.agents} agents, ${res.workflows} workflows, ${res.hooks} hooks) across ${res.targets.length} config dir(s)`);
      // Boolean hook reports (Claude/Codex) stay folded into the summary line above; a
      // report object (a copy-mode host like Cursor, P9) gets its own line per target —
      // which branch it took and any Claude hook event it couldn't map.
      for (const t of res.targets) {
        if (t.hooks && typeof t.hooks === 'object') {
          console.log(`  ${t.hostLabel || t.label} → ${hooksPhrase(t.hooks)}`);
          reportHookSkips(t);
        }
      }
      reportAgentTools(res);
      reportGuards(res);
      // install astro-mods where it is absent (every mod off, ADR-075), then refresh it
      if (claudeMeetsModFloor()) {
        const ensured = ensurePlugin();
        reportPluginEnsure(ensured);
        const fresh = new Set(ensured.filter((r) => r.outcome === 'installed').map((r) => r.dir));
        for (const r of updatePlugin({ targets: [...configTargets()].filter(([dir]) => !fresh.has(dir)) })) {
          if (r.outcome === 'updated') console.log(`✓ astro-mods refreshed → ${r.dir} [${r.label}]`);
          else if (r.outcome === 'failed') console.error(`⚠ astro-mods refresh failed in ${r.dir} [${r.label}]: ${r.message}`);
        }
        pinPluginCaches(clone, [...configTargets().keys()]);
      }
      let version = '?';
      try { version = (JSON.parse(readFileSync(join(clone, 'package.json'), 'utf8')) || {}).version || '?'; } catch { /* ignore */ }
      console.log(`✓ astro-code is now at v${version} — restart Claude Code if the command list doesn't refresh`);
      // Phase 50 D4 — end with the doctor, failures only: nothing when clean. The update did
      // succeed, so its exit code stays its own and the doctor can never fail it (P3).
      try {
        for (const l of renderDoctor(runDoctor({ astroHome: ASTRO_HOME, clone }), { failuresOnly: true })) console.log(l);
      } catch { /* the doctor never fails an update */ }
      return;
    }

    case 'doctor': {
      checkFlags('doctor', flags);
      const rows = runDoctor({ astroHome: ASTRO_HOME });
      if (flags.json) json(rows);
      else for (const l of renderDoctor(rows)) console.log(l);
      process.exitCode = rows.some((r) => !r.ok && !r.advisory) ? 1 : 0;
      return;
    }

    case 'path': {
      // Print the RESOLVED path (#15): where /home is a symlink (/var/home on ostree
      // distros), the unresolved form never matches the directory Claude Code asks
      // `permissions.additionalDirectories` to grant, so a grant copied from here
      // silently failed. A sub-path that doesn't exist yet is joined onto the
      // resolved home instead.
      // The same rule as the doctor's grant check (claude.grantPath).
      const home = grantPath(HOME_ROOT);
      const target = pos[0] ? join(home, pos[0]) : home;
      let out = target;
      try { out = realpathSync(target); } catch { /* sub-path absent — keep the joined form */ }
      console.log(out);
      return;
    }

    default:
      die(`unknown command "${cmd}" — run \`ac help\``);
  }
}

main().catch((e) => die(e?.message || String(e)));
