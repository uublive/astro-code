// Every duplicated ADR number with both decisions: real git repos shaped like collision() in
// tests/adr_renumber.test.mjs. Read-only, so each test also pins that nothing in the tree moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../lib/git.mjs';
import { initPlanning } from '../lib/planning.mjs';
import { paths } from '../lib/paths.mjs';
import { detectAdrDir, scanAdrFiles, adrConsistency } from '../lib/adr.mjs';
import { listAdrDuplicates } from '../lib/adrdupes.mjs';

const cfg = (w) => {
  git(['config', 'user.email', 't@example.com'], { cwd: w });
  git(['config', 'user.name', 't'], { cwd: w });
  git(['config', 'commit.gpgsign', 'false'], { cwd: w });
};
const commitAll = (w, msg) => { git(['add', '-A'], { cwd: w }); const r = git(['commit', '--quiet', '-m', msg], { cwd: w }); assert.equal(r.status, 0, r.stdout + r.stderr); };
const put = (w, rel, text) => { mkdirSync(join(w, rel, '..'), { recursive: true }); writeFileSync(join(w, rel), text); };
const entry = (id, title) => `\n## ${id} — ${title}\n_2026-01-01_\n\n**Why:** see ${id}\n`;
const UNION = '.astrocode/DECISIONS.md merge=union\n.astrocode/DECISIONS.in-force.md merge=union\n';
const status = (w) => git(['status', '--porcelain', '-uall'], { cwd: w }).stdout;

function repo() {
  const w = mkdtempSync(join(tmpdir(), 'ac-dupes-'));
  git(['init', '--quiet', '-b', 'main'], { cwd: w });
  cfg(w);
  initPlanning(w, { name: 'dupes' });
  put(w, 'docs/adr/0001-old.md', '# ADR-0001 — old\n');
  commitAll(w, 'base');
  return w;
}
// two branches each add a different 0264 (file + log heading), merged with --no-ff
function collision() {
  const w = repo();
  writeFileSync(join(w, '.git/info/attributes'), UNION);
  for (const who of ['alice', 'bob']) {
    git(['checkout', '--quiet', '-b', `feature/${who}`, 'main'], { cwd: w });
    put(w, `docs/adr/0264-${who}-thing.md`, `# ADR-0264 — ${who} thing\n`);
    writeFileSync(paths(w).decisions, readFileSync(paths(w).decisions, 'utf8') + entry('ADR-0264', `${who} thing`));
    commitAll(w, `${who} adds 0264`);
  }
  git(['checkout', '--quiet', 'main'], { cwd: w });
  for (const who of ['alice', 'bob']) {
    const m = git(['merge', '--quiet', '--no-ff', '--no-edit', `feature/${who}`], { cwd: w });
    assert.equal(m.status, 0, m.stdout + m.stderr);
  }
  return w;
}
const adder = (w, rel) => git(['log', '--diff-filter=A', '--format=%H', '--', rel], { cwd: w }).stdout.trim();

test('two files under one number give one row with both decisions, each with file, title, adding commit and target', () => {
  const w = collision();
  const before = status(w);
  const rows = listAdrDuplicates(w);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].id, rows[0].number], ['ADR-0264', 264]);
  assert.deepEqual(rows[0].decisions.map((d) => d.file), ['docs/adr/0264-alice-thing.md', 'docs/adr/0264-bob-thing.md']);
  for (const d of rows[0].decisions) {
    assert.equal(d.target, d.file);
    assert.equal(d.in_log, true);
    assert.ok(adder(w, d.file).startsWith(d.origin.commit), 'origin is the commit that added the file');
    assert.match(d.origin.subject, /adds 0264$/);
    assert.match(d.origin.date, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.deepEqual(rows[0].decisions.map((d) => d.title), ['alice thing', 'bob thing']);
  assert.equal(status(w), before, 'the working tree did not move');
});

test('every adrConsistency duplicate row\'s file appears in the listing', () => {
  const w = collision();
  const det = detectAdrDir(w);
  const dup = adrConsistency({ detection: det, files: scanAdrFiles(det.abs, det.dir), decisionsText: readFileSync(paths(w).decisions, 'utf8') }).filter((r) => r.kind === 'duplicate');
  assert.ok(dup.length >= 1);
  const listed = listAdrDuplicates(w).flatMap((r) => r.decisions.map((d) => d.file));
  for (const r of dup) assert.ok(listed.includes(r.subject), r.subject);
});

test('two headings with different titles and one file give a log-only decision with no file, no target and a note', () => {
  const w = repo();
  put(w, 'docs/adr/0264-alice-thing.md', '# ADR-0264 — alice thing\n');
  writeFileSync(paths(w).decisions, readFileSync(paths(w).decisions, 'utf8') + entry('ADR-0264', 'alice thing') + entry('ADR-0264', 'bob thing'));
  commitAll(w, 'both');
  const [row] = listAdrDuplicates(w);
  assert.equal(row.decisions.length, 2);
  const [file, logOnly] = row.decisions;
  assert.equal(file.target, 'docs/adr/0264-alice-thing.md');
  assert.equal(logOnly.file, null);
  assert.equal(logOnly.title, 'bob thing');
  assert.equal(logOnly.target, null);
  assert.match(logOnly.note, /move the other decision/);
  assert.match(logOnly.origin.subject, /^both$/);
});

test('two headings and no file give the id as the first decision\'s target only', () => {
  const w = repo();
  writeFileSync(paths(w).decisions, readFileSync(paths(w).decisions, 'utf8') + entry('ADR-0264', 'alice thing') + entry('ADR-0264', 'bob thing'));
  commitAll(w, 'log only');
  const [row] = listAdrDuplicates(w);
  assert.deepEqual(row.decisions.map((d) => [d.file, d.target]), [[null, 'ADR-0264'], [null, null]]);
  assert.ok(row.decisions[1].note);
});

test('two headings with the same title are one decision, not a duplicate', () => {
  const w = repo();
  writeFileSync(paths(w).decisions, readFileSync(paths(w).decisions, 'utf8') + entry('ADR-0264', 'same') + entry('ADR-0264', 'same'));
  commitAll(w, 'union merge twin');
  assert.deepEqual(listAdrDuplicates(w), []);
});

test('an uncommitted file and an uncommitted heading read "not committed yet"', () => {
  const w = repo();
  put(w, 'docs/adr/0264-alice-thing.md', '# ADR-0264 — alice thing\n');
  put(w, 'docs/adr/0264-bob-thing.md', '# ADR-0264 — bob thing\n');
  writeFileSync(paths(w).decisions, readFileSync(paths(w).decisions, 'utf8') + entry('ADR-0264', 'alice thing') + entry('ADR-0264', 'carol thing'));
  const before = status(w);
  const [row] = listAdrDuplicates(w);
  assert.equal(row.decisions.length, 3);
  for (const d of row.decisions) assert.deepEqual(d.origin, { commit: null, note: 'not committed yet' });
  assert.equal(status(w), before);
});

test('a project without an ADR folder, and one without duplicates, return []', () => {
  const w = mkdtempSync(join(tmpdir(), 'ac-dupes-none-'));
  git(['init', '--quiet', '-b', 'main'], { cwd: w });
  initPlanning(w, { name: 'none' });
  assert.deepEqual(listAdrDuplicates(w), []);
  assert.deepEqual(listAdrDuplicates(repo()), []);
});
