// `ac stats` as text (phase 61, C15-C17): pure, no filesystem. Every form prints wall time, agent time,
// tokens per model and tokens per role for every run and every phase, and every cost sits beside the
// price table it came from, with enough decimals to recompute it.

const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m${String(s % 60).padStart(2, '0')}s`;
}

const usd = (n) => (n == null ? 'unknown' : `$${n.toFixed(6)}`);
// An unpriced model is named beside every total that holds it: the figure is never read as complete.
const costText = (t) => usd(t.cost) + (t.complete ? '' : ` incomplete — no known price for ${t.unpriced.join(', ')}`);

const classes = (c) => `input ${fmt(c.input)} · cache write 5m ${fmt(c.cache_write_5m)} · cache write 1h ${fmt(c.cache_write_1h)} · ` +
  `cache read ${fmt(c.cache_read)} · output ${fmt(c.output)}`;

const modelLines = (models, pad) => Object.entries(models).map(([name, m]) =>
  `${pad}model ${name}: ${classes(m)} · cost ${m.cost == null ? 'unknown (no known price)' : usd(m.cost)}`);
const roleLines = (roles, pad) => Object.entries(roles).map(([name, r]) =>
  `${pad}role ${name}: ${fmt(r.total)} tokens (${classes(r)}) · cost ${usd(r.cost)}${r.complete ? '' : ' incomplete'}`);

const verifyText = (v) => `verify runs ${v.runs}${v.short_check ? ' (short check)' : ''} · failed quick checks ${v.quick_check_fails} · first verify ${v.first ?? 'none'}`;

function item(head, t, pad) {
  return [
    `${pad}${head} — wall ${duration(t.wallMs)} · agent ${duration(t.agentMs)} · cost ${costText(t)} · ${verifyText(t.verify)}`,
    ...modelLines(t.byModel, `${pad}    `),
    ...roleLines(t.byRole, `${pad}    `),
  ];
}
const runItem = (r, pad) => item(`${r.id}  ${r.workflow ?? 'workflow'}  phase ${r.phase ?? '(none)'}${r.startedAt ? `  ${r.startedAt}` : ''}`, r, pad);

function summary(s, { since, session }) {
  const secs = Math.round(s.wallMs / 1000);
  const dur = secs >= 3600 ? `${(secs / 3600).toFixed(1)}h` : secs >= 60 ? `${(secs / 60).toFixed(1)}m` : `${secs}s`;
  return [
    `Transcript dirs: ${s.dirs.map((d) => (d.exists ? d.dir : `${d.dir} (does not exist)`)).join(', ')}`,
    `Transcripts: ${s.files} file(s)${since ? ` since ${since}` : ''}${session ? ` (session ${session})` : ''}`,
    `Turns:       ${fmt(s.turns)}`,
    `Output:      ${fmt(s.output)} tokens`,
    `Fresh input: ${fmt(s.fresh)} tokens  (input ${fmt(s.input)} + cache-creation ${fmt(s.cacheCreate)})`,
    `Cache reads: ${fmt(s.cacheRead)} tokens  (cheap — ${(s.cacheHitRatio * 100).toFixed(1)}% cache-hit)`,
    `Wall clock:  ${dur}  (first → last message)`,
    `Cost:        ${costText(s)}  (API-equivalent, price table below)`,
  ];
}

/** The report as an array of lines. `by` is undefined, `role` or `phase`. */
export function renderStats(s, { by, since, session } = {}) {
  const lines = summary(s, { since, session });
  if (by === 'role') lines.push('', 'By role (all recorded runs):', ...roleLines(s.roles, '    '));
  if (!s.runs.length) lines.push('', 'No workflow run was recorded.');
  if (s.phases.length) {
    lines.push('', 'Phases:');
    for (const p of s.phases) {
      lines.push(...item(`phase ${p.phase}`, p, '  '));
      if (by === 'phase') for (const r of s.runs.filter((x) => p.runs.includes(x.id))) lines.push(...runItem(r, '    '));
    }
  }
  if (by !== 'phase' && s.runs.length) lines.push('', 'Runs:', ...s.runs.flatMap((r) => runItem(r, '  ')));
  lines.push('', `Unattributed (outside any recorded run) — cost ${costText(s.unattributed)}`,
    ...modelLines(s.unattributed.byModel, '    '), ...roleLines(s.unattributed.byRole, '    '));
  lines.push('', `Prices (${s.prices.unit}) — source ${s.prices.source}, read ${s.prices.fetched}:`,
    ...Object.entries(s.prices.rows).map(([id, p]) =>
      `    ${id}: input ${p.input} · cache write 5m ${p.cache_write_5m} · cache write 1h ${p.cache_write_1h} · cache read ${p.cache_read} · output ${p.output}`));
  if (s.notes.length) lines.push('', 'Notes:', ...s.notes.map((n) => `  ${n}`));
  lines.push('', 'note: whole session history for this project, not astro-code-only.',
    '      scope one run with --since "<ISO timestamp>" (or --session <id>).');
  return lines;
}
