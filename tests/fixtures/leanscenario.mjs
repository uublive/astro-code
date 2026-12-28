// One scratch-project builder for the lean end-to-end tests and the human UAT (phase 61).
//
// `buildLeanScenario` makes a project under tmpdir(): `git init`, `ac init` through THIS repo's
// bin/ac.mjs, one phase, a committed CRITERIA.md and then (second commit, so the labels are
// pre-registered) a PLAN.md. Lean unless `plain`. It never touches this repo's .astrocode/.
//
// The file name has no `.test.` so `node --test` does not collect it. Run directly it builds one
// scenario and prints the project path and ready-to-paste record lines:
//   node tests/fixtures/leanscenario.mjs [--plain] [C3 C4]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addPhase, findPhase } from '../../lib/roadmap.mjs';

const AC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'ac.mjs');
export const IDS = ['C1', 'C2', 'C3', 'C4', 'C5'];

const crit = (id, serious, file) => [
  `### ${id} — claim ${id}`,
  `- **Observe:** ${file ? `\`${file}\` says ok` : 'the thing behaves'}`,
  '- **Fails if:** it does not',
  ...(serious ? [`- **Serious:** ${serious}`] : []),
  '',
].join('\n');

export const DEFAULT_CRITERIA = [
  crit('C1', 'yes — main feature', 'c1.txt'),
  crit('C2', null, 'c2.txt'),
  crit('C3', 'no', 'c3.txt'),
  crit('C4', 'no', 'c4.txt'),
  crit('C5', null, null),
].join('\n');

/** A full-mode result over `ids` in which `unmet` fail, with the failing command and output. */
export const fullResult = (unmet = [], ids = IDS) => ({
  mode: 'full',
  criteria: ids.map((id) => (unmet.includes(id)
    ? { id, passed: false, command: `check ${id}`, output: `${id} said no` }
    : { id, passed: true })),
});

export async function buildLeanScenario({ plain = false, criteria = DEFAULT_CRITERIA, tasks = ['t1'], keep = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ac-lean-scenario-')));
  if (!keep) process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, ASTRO_SIGNER_AGENT: '' };
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env });
  const must = (r, what) => { if (r.status !== 0) throw new Error(`${what} failed: ${r.stdout}${r.stderr}`); return r; };
  const git = (...a) => must(run('git', a), `git ${a.join(' ')}`);
  const ac = (...a) => run(process.execPath, [AC, ...a.flat()]);
  const commit = (message) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', message); };
  const commitFile = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    git('add', '--', path);
    git('commit', '-q', '-m', `edit ${path}`, '--', path);
  };

  git('init', '-q');
  git('config', 'user.email', 't@example.test');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  must(ac('init', '--name', 'leanproj'), 'ac init');
  if (!plain) must(ac('config', 'set', 'workflow.mode', 'lean'), 'ac config set');
  await addPhase(root, { number: 1, name: 'Do a thing' });
  const slug = findPhase(root, '1').slug;
  const dir = join(root, '.astrocode', 'phases', slug);
  for (let i = 1; i <= 4; i++) writeFileSync(join(root, `c${i}.txt`), 'ok\n');
  writeFileSync(join(dir, 'CRITERIA.md'), criteria);
  commit('criteria');
  writeFileSync(join(dir, 'PLAN.md'), `# plan\n\n${tasks.map((t) => `### ${t}\n- **id:** ${t}\n`).join('\n')}`);
  commit('plan');

  const record = (result) => ac('verdict', 'record', slug, '--result', JSON.stringify(result));
  return { root, slug, ac, record, commitFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const plain = process.argv.includes('--plain');
  const named = process.argv.slice(2).filter((a) => /^C\d+$/.test(a));
  const unmet = named.length ? named : ['C3', 'C4'];
  const s = await buildLeanScenario({ plain, keep: true });
  console.log(s.root);
  const line = `node ${AC} verdict record ${s.slug} --result '${JSON.stringify(fullResult(unmet))}'`;
  console.log(`\n# first run, FAIL (${unmet.join(', ')})\n${line}`);
  console.log(`\n# re-check, ${unmet.join(', ')} still unmet\n${line}`);
}
