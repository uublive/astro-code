// Recorded run data in the form `ac stats` reads (Claude Code's own files), with known figures. Shared by
// tests/stats_runs.test.mjs and tests/stats_cli.test.mjs. Not a `.test.` file, so it is not collected.
//
// Phase 01-alpha: run wf_a (builder on opus and clerk on sonnet, overlapping) and run wf_b (verifier on
// opus, its message written on two lines). Phase 02-beta: run wf_c (builder on sonnet). One main-session
// opus message outside every run. VERDICTS.jsonl: 01 = FAIL, 3 failed cheap, PASS; 02 = one PASS.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcriptSlug } from '../../hooks/_astro-ctx.mjs';

export const T0 = Date.parse('2026-06-01T10:00:00.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();

// Each message has the same usage, so every figure is a multiple of these.
export const USAGE = {
  input_tokens: 100, cache_creation_input_tokens: 30, cache_read_input_tokens: 1000, output_tokens: 50,
  cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 },
};
export const OPUS = 'claude-opus-5-6';
export const SONNET = 'claude-sonnet-5-6';
export const COST = { [OPUS]: 0.00181, [SONNET]: 0.000905 };

const made = [];
process.on('exit', () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const scratch = (p) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); made.push(d); return d; };

const line = (id, model, s) => JSON.stringify({ timestamp: at(s), message: { id, model, usage: USAGE } });

export function writeRun(cfg, root, { session = 'sess1', runId, phase, start, seconds, agents, result }) {
  const dir = join(cfg, 'projects', transcriptSlug(root), session);
  const usage = join(dir, 'subagents', 'workflows', runId);
  mkdirSync(join(dir, 'workflows'), { recursive: true });
  mkdirSync(usage, { recursive: true });
  writeFileSync(join(dir, 'workflows', `${runId}.json`), JSON.stringify({
    runId, workflowName: 'astro-lean-phase', args: { root, phase }, startTime: T0 + start * 1000, durationMs: seconds * 1000,
    ...(result ? { result } : {}),
    workflowProgress: agents.map((a) => ({
      type: 'workflow_agent', agentId: a.id, label: a.label, agentType: a.type, model: a.model,
      startedAt: T0 + a.from * 1000, durationMs: a.ms,
    })),
  }));
  for (const a of agents) {
    if (a.silent) continue;
    const lines = (a.messages ?? [[`m-${a.id}`, a.model]]).map(([id, model]) => line(id, model, a.from));
    writeFileSync(join(usage, `agent-${a.id}.jsonl`), lines.join('\n') + '\n');
    writeFileSync(join(usage, `agent-${a.id}.meta.json`), JSON.stringify({ agentType: a.type, description: a.label }));
  }
}

export const history = (root, slug, entries) => {
  const dir = join(root, '.astrocode', 'phases', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'VERDICTS.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
};

/** `unpriced` adds one message of a model with no price to run wf_c; `verdicts: false` writes no history. */
export function statsFixture({ root = scratch('ac-stats-root-'), unpriced = false, verdicts = true } = {}) {
  const cfg = scratch('ac-stats-cfg-');
  writeRun(cfg, root, {
    runId: 'wf_a', phase: '01-alpha', start: 0, seconds: 100,
    agents: [
      { id: 'a1', label: 'lean:build', type: 'astro-executor', model: OPUS, from: 0, ms: 80_000 },
      { id: 'a2', label: 'verdict:record', type: 'astro-executor', model: SONNET, from: 20, ms: 70_000 },
    ],
  });
  writeRun(cfg, root, {
    runId: 'wf_b', phase: '01-alpha', start: 200, seconds: 50,
    agents: [{ id: 'b1', label: 'Verify it', type: 'astro-verifier', model: OPUS, from: 200, ms: 40_000, messages: [['m-b1', OPUS], ['m-b1', OPUS]] }],
  });
  writeRun(cfg, root, {
    runId: 'wf_c', phase: '02-beta', start: 1000, seconds: 30,
    agents: [{ id: 'c1', label: 'lean:build', type: 'astro-executor', model: SONNET, from: 1000, ms: 25_000,
      messages: [['m-c1', SONNET], ...(unpriced ? [['m-c2', 'claude-nova-9']] : [])] }],
  });
  const main = join(cfg, 'projects', transcriptSlug(root), 'sess1.jsonl');
  writeFileSync(main, line('m-main', OPUS, 5) + '\n');
  if (verdicts) {
    const cheap = (s) => ({ run: 2, at: at(s), stage: 'cheap', passed: false });
    history(root, '01-alpha', [{ run: 1, at: at(60), passed: false }, cheap(70), cheap(71), cheap(72), { run: 5, at: at(240), passed: true }]);
    history(root, '02-beta', [{ run: 1, at: at(1020), passed: true }]);
  }
  return { cfg, root };
}
