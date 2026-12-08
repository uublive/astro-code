// Every duplicated ADR number, with both decisions, for `ac registry reconcile`'s plan.
//
// Read-only. The collision this lists is NOT a registry claim: it lives in the repo, where two
// branches each took the same number (two `docs/adr/0264-*.md` files, two `## ADR-0264` headings).
// The plan shows a human both decisions and the `target` `--renumber-adr` must be given to move
// exactly one of them; the move itself is `ac decision renumber` (lib/adrrenumber.mjs, ADR-087),
// never a second implementation.
//
// The inputs are the ones `ac doctor` uses: `detectAdrDir`, `scanAdrFiles`, the text of the
// decisions log and `parseDecisionEntries`. The "two files share a number" rule is NOT restated:
// it is read off `adrConsistency`'s `duplicate` rows (one rule, principle 9173). The one extra case
// is a number whose folder-width heading appears twice in the log with two different titles even
// when fewer than two files carry it — that is also a collision, and `adrConsistency` does not
// flag it.
//
// A file and the log entry with the same number and title are ONE decision (the log mirrors the
// file); `file` is null for a decision that exists only as a log heading.
import { existsSync, readFileSync } from 'node:fs';
import { paths } from './paths.mjs';
import { git, addingCommit, blameCommits } from './git.mjs';
import { detectAdrDir, scanAdrFiles, adrConsistency, parseAdrRef, formatAdrId, normTitle } from './adr.mjs';
import { ENTRY_ID, parseDecisionEntries, decisionTitle } from './decisions.mjs';

const ZERO = '0'.repeat(40);
const NOT_COMMITTED = { commit: null, note: 'not committed yet' };

// `{ commit: <short sha>, date, subject }` for a full sha, or the "not committed yet" answer.
function describeCommit(root, sha) {
  if (!sha || sha === ZERO) return { ...NOT_COMMITTED };
  const r = git(['log', '-1', '--format=%h%x09%cs%x09%s', sha], { cwd: root });
  if (r.status !== 0 || !r.stdout.trim()) return { ...NOT_COMMITTED };
  const [commit, date, ...subject] = r.stdout.trim().split('\t');
  return { commit, date, subject: subject.join('\t') };
}

export function listAdrDuplicates(root) {
  const det = detectAdrDir(root);
  if (!det.active) return [];
  const files = scanAdrFiles(det.abs, det.dir);
  const p = paths(root);
  const text = existsSync(p.decisions) ? readFileSync(p.decisions, 'utf8') : '';

  // Each entry with its heading line, aligned with the order parseDecisionEntries returns.
  const lineOf = [...text.matchAll(new RegExp(`^##\\s+(${ENTRY_ID})`, 'gm'))].map((m) => text.slice(0, m.index).split('\n').length - 1);
  const entries = parseDecisionEntries(text).map((e, i) => ({
    ...e, ref: parseAdrRef(e.id), title: normTitle(decisionTitle(e.text)), line: lineOf[i],
  }));
  const folderEntries = entries.filter((e) => e.ref.series === 'ADR' && e.ref.width === det.width);

  const numbers = new Set();
  const rows = adrConsistency({ detection: det, files, decisionsText: text, claims: null }).filter((r) => r.kind === 'duplicate');
  for (const r of rows) {
    const f = files.find((x) => x.rel === r.subject);
    if (f) numbers.add(f.number);
  }
  const titlesBy = new Map();
  for (const e of folderEntries) titlesBy.set(e.ref.number, new Set([...(titlesBy.get(e.ref.number) || []), e.title]));
  for (const [n, titles] of titlesBy) if (titles.size > 1) numbers.add(n);

  let blame; // lazily: only a log-only decision needs it
  const logOrigin = (e) => {
    if (blame === undefined) blame = blameCommits(root, '.astrocode/DECISIONS.md');
    return describeCommit(root, blame ? blame[e.line] : null);
  };

  const out = [];
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const atNumber = files.filter((f) => f.number === number).sort((a, b) => (a.name < b.name ? -1 : 1));
    const logged = folderEntries.filter((e) => e.ref.number === number);
    const decisions = atNumber.map((f) => ({
      file: f.rel,
      title: f.title,
      in_log: logged.some((e) => e.title === normTitle(f.title)),
      origin: describeCommit(root, addingCommit(root, f.rel)),
      target: f.rel,
    }));
    const seen = new Set(atNumber.map((f) => normTitle(f.title)));
    let firstLogOnly = true;
    for (const e of logged) {
      if (seen.has(e.title)) continue;
      seen.add(e.title);
      const d = { file: null, title: e.title, in_log: true, origin: logOrigin(e), target: null };
      if (!atNumber.length && firstLogOnly) d.target = e.id;
      else d.note = atNumber.length
        ? 'a file carries this number, and an id would move that file — move the other decision'
        : 'an id moves the first heading with this number — move the other decision';
      firstLogOnly = false;
      decisions.push(d);
    }
    out.push({ id: formatAdrId(number, det.width), number, decisions });
  }
  return out;
}
