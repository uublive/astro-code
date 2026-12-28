// The API price table and the cost of one usage record (phase 61, C16). `ac stats` prints this table with
// its source and date beside every cost, so a figure can be recomputed by hand.
//
// An unknown or newer model has NO row and is never priced as an older one: a made-up price (or zero)
// would make a lean-versus-plain comparison read as cheaper than it was.

export const CLASSES = ['input', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'output'];

const row = (input, cache_write_5m, cache_write_1h, cache_read, output) => ({ input, cache_write_5m, cache_write_1h, cache_read, output });
const HAIKU = 'claude-haiku-5-5';
const LONG_PROMPT = 100_000;

export const PRICES = {
  source: 'https://platform.claude.com/docs/en/about-claude/pricing',
  fetched: '2026-12-28',
  unit: 'USD per million tokens',
  rows: {
    'claude-fable-5-2': row(8, 10, 16, 0.2, 40),
    'claude-opus-5-6': row(4, 5, 8, 0.2, 20),
    'claude-opus-5-5': row(4, 5, 8, 0.2, 20),
    'claude-sonnet-5-6': row(2, 2.5, 4, 0.1, 10),
    'claude-sonnet-5-5': row(2, 2.5, 4, 0.1, 10),
    [HAIKU]: row(0.1, 0.125, 0.2, 0.01, 0.5),
    [`${HAIKU}>100k`]: row(0.5, 0.625, 1, 0.05, 2.5),
    'claude-haiku-4-5': row(1, 1.25, 2, 0.1, 5),
  },
};

/** `claude-opus-5-5[1m]` and `claude-haiku-4-5-20251001` to their table id; nothing fuzzier than that. */
export const normalizeModel = (id) => String(id ?? '').replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');

/** The five token classes of one `usage` object, with what had to be assumed or left out. */
export function classesOf(usage) {
  const u = usage ?? {};
  const split = u.cache_creation;
  const hasSplit = typeof split?.ephemeral_5m_input_tokens === 'number' || typeof split?.ephemeral_1h_input_tokens === 'number';
  const written = u.cache_creation_input_tokens || 0;
  return {
    classes: {
      input: u.input_tokens || 0,
      // No split recorded: the whole write is priced at the cheaper 5m rate, and flagged.
      cache_write_5m: hasSplit ? split.ephemeral_5m_input_tokens || 0 : written,
      cache_write_1h: hasSplit ? split.ephemeral_1h_input_tokens || 0 : 0,
      cache_read: u.cache_read_input_tokens || 0,
      output: u.output_tokens || 0,
    },
    assumed: !hasSplit && written > 0,
    uncounted: (Array.isArray(u.iterations) ? u.iterations : []).filter((i) => i?.type !== 'message').length,
  };
}

/** `{ id, price, reason }`: the table row for one message, or `id: null` with why it has none. */
export function priceRow(model, usage) {
  const none = (reason) => ({ id: null, price: null, reason });
  const name = normalizeModel(model);
  if (usage?.speed && usage.speed !== 'standard') return none(`speed "${usage.speed}" has no price here`);
  if (usage?.inference_geo === 'us') return none('US-only inference has no price here');
  if (!Object.hasOwn(PRICES.rows, name)) return none('no known price');
  let id = name;
  if (name === HAIKU) {
    const { classes: c } = classesOf(usage);
    // Each request is priced on its own prompt length, cache reads and writes included.
    if (c.input + c.cache_read + c.cache_write_5m + c.cache_write_1h > LONG_PROMPT) id = `${HAIKU}>100k`;
  }
  return { id, price: PRICES.rows[id], reason: null };
}

export const costOf = (classes, price) => CLASSES.reduce((sum, k) => sum + (classes[k] || 0) * price[k], 0) / 1e6;
