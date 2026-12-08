// Scenario S for `ac registry reconcile` (phase 60): the copied astrobot registry in a throwaway
// remote, and a project whose repo state matches what that registry's stale claims were born from.
//
// Nothing here ever touches a real registry or this repo's own (CONTEXT decision 9). `R` is a bare
// repo under tmpdir(), the only remote of `P`, reached by LOCAL PATH, so the tests also pass with
// every other git transport switched off (`GIT_ALLOW_PROTOCOL=file`). Its `astro-registry` branch
// holds `registry.json` (the fixture text, byte for byte) and two sibling files, written with
// `transact` from P exactly the way the product writes them.
//
// The file name has no `.test.` so `node --test` does not collect it. Run directly it builds one
// scenario and prints P and R, for a human UAT:
//   node tests/fixtures/reconcilescenario.mjs [--adr]
import { spawnSync } from 'node:child_process';
import { mkdtempSync as mkdtemp, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';

// Every scenario folder is removed when the test process exits, pass or fail: a run used to leave ~50 behind.
const made = [];
const mkdtempSync = (prefix) => { const d = mkdtemp(prefix); made.push(d); return d; };
process.on('exit', () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { git } from '../../lib/git.mjs';
import { initPlanning } from '../../lib/planning.mjs';
import { paths } from '../../lib/paths.mjs';
import { transact } from '../../lib/shared.mjs';
import { claimsText } from '../../lib/adr.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AC = join(HERE, '..', '..', 'bin', 'ac.mjs');
export const FIXTURE = join(HERE, 'registry-astrobot-2026-12-08.json');
export const ac = (args, cwd) => spawnSync(process.execPath, [AC, ...args], { cwd, encoding: 'utf8' });

const BRANCH = 'astro-registry';
const ARCHIVED = [104, 105, 106, 107, 108, 109, 110, 116, 117, 118, 120, 142, 143, 167, 168];
const LIVE_WITH_VERDICT = [123, 124, 131];
const LIVE_NO_VERDICT = [226, 227, 228, 229];
const IN_ROADMAP_M14 = [213, 214, 215, 216, 217, 218, 219, 220, 221, 222];
const IN_ROADMAP_M15 = [225, 230];

const must = (r, what) => {
  if (r.status !== 0) throw new Error(`${what} failed: ${r.stdout}${r.stderr}`);
  return r.stdout;
};
const g = (cwd, ...args) => must(git(args, { cwd }), `git ${args.join(' ')}`);
const cfg = (w, name) => {
  g(w, 'config', 'user.email', `${name}@example.test`);
  g(w, 'config', 'user.name', name);
  g(w, 'config', 'commit.gpgsign', 'false');
};
const put = (w, rel, text) => {
  mkdirSync(dirname(join(w, rel)), { recursive: true });
  writeFileSync(join(w, rel), text);
};
const commitAll = (w, msg) => { g(w, 'add', '-A'); g(w, 'commit', '--quiet', '-m', msg); };
const slugOf = (n) => `${n}-phase-${n}`;
const verdictFile = { version: 1, criteria: [{ id: 'C1', status: 'passed' }, { id: 'C2', status: 'passed' }] };
const entry = (id, title) => `\n## ${id} — ${title}\n_2026-01-01_\n\n**Why:** see ${id}\n`;
const UNION = '.astrocode/DECISIONS.md merge=union\n.astrocode/DECISIONS.in-force.md merge=union\n';

export function buildScenario({ adr = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'ac-recon-'));
  const R = join(base, 'registry-remote.git');
  const P = join(base, 'project');
  g(base, 'init', '--quiet', '--bare', R);
  // a global core.hooksPath (set on the owner's Mac) otherwise hides this bare repo's own hooks
  g(R, 'config', 'core.hooksPath', join(R, 'hooks'));

  mkdirSync(P);
  g(P, 'init', '--quiet', '-b', 'main');
  cfg(P, 'dev');
  g(P, 'remote', 'add', 'origin', R);
  initPlanning(P, { name: 'reconcile-scenario' });

  // the repo state the stale claims were born from
  const p = paths(P);
  const roadmap = [
    ...IN_ROADMAP_M14.map((n) => [n, 14]),
    ...IN_ROADMAP_M15.map((n) => [n, 15]),
  ].map(([number, milestone]) => ({ number, slug: slugOf(number), name: `phase ${number}`, milestone, status: 'pending' }));
  writeFileSync(p.roadmap, JSON.stringify({ version: 1, milestone: 15, phases: roadmap }, null, 2) + '\n');
  const state = JSON.parse(readFileSync(p.state, 'utf8'));
  writeFileSync(p.state, JSON.stringify({ ...state, active_milestone: 15, updated_at: '2026-12-08T00:00:00.000Z' }, null, 2) + '\n');
  for (const n of ARCHIVED) put(P, `.astrocode/milestones/14/phases/${slugOf(n)}/VERDICT.json`, JSON.stringify(verdictFile, null, 2) + '\n');
  for (const n of LIVE_WITH_VERDICT) put(P, `.astrocode/phases/${slugOf(n)}/VERDICT.json`, JSON.stringify(verdictFile, null, 2) + '\n');
  for (const n of LIVE_NO_VERDICT) put(P, `.astrocode/phases/${slugOf(n)}/CONTEXT.md`, `# phase ${n}\n`);

  const text = readFileSync(FIXTURE, 'utf8');
  const fixtureClaims = JSON.parse(text).claims;
  const ids = fixtureClaims.filter((c) => c.type === 'fix' && c.status === 'active').map((c) => c.id);
  const fixes = { accepted: ids[0], rejected: ids[1], archived: ids[2], open: ids[3], unrecorded: ids.slice(4) };
  put(P, '.astrocode/fixes.json', JSON.stringify({
    version: 1,
    fixes: [[fixes.accepted, 'accepted'], [fixes.rejected, 'rejected'], [fixes.open, 'open']]
      .map(([id, status]) => ({ id, title: `fix ${id}`, status })),
  }, null, 2) + '\n');
  put(P, `.astrocode/fixes/archive/${fixes.archived}/FIX.md`, `# ${fixes.archived}\n`);
  commitAll(P, 'scenario base');

  let adrInfo = null;
  if (adr) {
    adrInfo = { dir: 'docs/adr', log: '.astrocode/DECISIONS.md', files: [], citing: [] };
    put(P, 'docs/adr/0001-old.md', '# ADR-0001 — old\n');
    commitAll(P, 'adr base');
    writeFileSync(join(P, '.git/info/attributes'), UNION);
    for (const who of ['alice', 'bob']) {
      g(P, 'checkout', '--quiet', '-b', `feature/${who}`, 'main');
      const file = `docs/adr/0264-${who}-thing.md`;
      put(P, file, `# ADR-0264 — ${who} thing\n\nOwn reference: ADR-0264.\n`);
      put(P, `docs/${who}.md`, `# ${who}\n${who} cites ADR-0264 here.\nSee ${file} too.\n`);
      writeFileSync(p.decisions, readFileSync(p.decisions, 'utf8') + entry('ADR-0264', `${who} thing`));
      commitAll(P, `${who} adds 0264`);
      adrInfo.files.push(file);
      adrInfo.citing.push(`docs/${who}.md`);
    }
    g(P, 'checkout', '--quiet', 'main');
    for (const who of ['alice', 'bob']) g(P, 'merge', '--quiet', '--no-ff', '--no-edit', `feature/${who}`);
    put(P, 'docs/later.md', 'later cites ADR-0264 after the merge.\n');
    commitAll(P, 'later citation');
    adrInfo.citing.push('docs/later.md');
  }

  // the registry branch: the fixture text plus two sibling files, written like the product writes them
  const siblings = adr
    ? claimsText({
      claims: [1, 264].map((number) => ({ number, title: `adr ${number}`, owner: 'scenario@example.test', branch: 'main', claimed_at: '2026-01-01T00:00:00.000Z', source: 'backfill' })),
      backfill: { at: '2026-01-01T00:00:00.000Z', owner: 'scenario@example.test', log_width: 4, folder_width: 4, relabel: {} },
    })
    : claimsText({});
  const seeded = transact(P, { remote: 'origin', branch: BRANCH, message: 'registry: seed scenario' }, () => ({
    updates: { 'registry.json': text, 'adr-claims.json': siblings, 'DECISIONS.md': '# Decisions\n\n## ADR-0001 — shared canon\n' },
  }));
  if (!seeded.ok) throw new Error(`could not seed the scenario registry: ${seeded.error}`);

  const tip = () => g(R, 'rev-parse', `refs/heads/${BRANCH}`).trim();
  const sibling = (name) => g(R, 'show', `${BRANCH}:${name}`);
  const registry = () => JSON.parse(sibling('registry.json'));
  const claimOf = (type, key, v) => registry().claims.find((c) => c.type === type && c[key] === v);
  return {
    R, P, branch: BRANCH, tip, registry, sibling,
    phase: (n) => claimOf('phase', 'number', n),
    fix: (id) => claimOf('fix', 'id', id),
    milestone: (n) => claimOf('milestone', 'number', n),
    status: () => g(P, 'status', '--porcelain', '-uall'),
    fixes,
    // the summary the evidence reader gives for a live folder's VERDICT.json
    verdictOf: (n) => {
      const v = JSON.parse(readFileSync(join(P, `.astrocode/phases/${slugOf(n)}/VERDICT.json`), 'utf8'));
      return `passed (${v.criteria.length}/${v.criteria.length} criteria)`;
    },
    adr: adrInfo,
  };
}

// The other writer wins the first push: a pre-receive hook on R lets `edit(registry)` land on the
// branch (committed in a second clone and pushed from inside the hook), then rejects the push that
// triggered it. Only the first call does this; later calls pass, so the product's retry succeeds.
export function loseFirstPush(s, edit) {
  const clone = mkdtempSync(join(tmpdir(), 'ac-recon-other-'));
  g(clone, 'clone', '--quiet', '-b', s.branch, s.R, clone);
  cfg(clone, 'other');
  const file = join(clone, 'registry.json');
  const registry = JSON.parse(readFileSync(file, 'utf8'));
  edit(registry);
  writeFileSync(file, JSON.stringify(registry, null, 2) + '\n');
  g(clone, 'commit', '--quiet', '-am', 'other writer edits the registry');
  const otherCommit = g(clone, 'rev-parse', 'HEAD').trim();
  const marker = join(clone, '.first-push-seen');
  const hook = join(s.R, 'hooks', 'pre-receive');
  mkdirSync(dirname(hook), { recursive: true });
  const q = (x) => `'${x}'`;
  writeFileSync(hook, [
    '#!/bin/sh',
    `if [ -e ${q(marker)} ]; then exit 0; fi`,
    `: > ${q(marker)}`,
    `env -u GIT_DIR -u GIT_QUARANTINE_PATH -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES git -C ${q(clone)} push -q origin HEAD:${s.branch} >/dev/null 2>&1`,
    'exit 1',
    '',
  ].join('\n'));
  chmodSync(hook, 0o755);
  return { otherCommit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = buildScenario({ adr: process.argv.includes('--adr') });
  console.log(`P (project): ${s.P}`);
  console.log(`R (registry remote): ${s.R}`);
  console.log(`try: cd ${s.P} && node ${AC} registry reconcile`);
}
