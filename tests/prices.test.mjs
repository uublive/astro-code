// Phase 61 t5 (C16): the price table and the cost of one usage record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRICES, CLASSES, normalizeModel, priceRow, costOf, classesOf } from '../lib/prices.mjs';

const M = 1_000_000;

test('a context suffix and a date suffix normalise, then only an exact id is priced', () => {
  assert.equal(normalizeModel('claude-opus-5-5[1m]'), 'claude-opus-5-5');
  assert.equal(priceRow('claude-opus-5-5[1m]', {}).id, 'claude-opus-5-5');
  assert.equal(priceRow('claude-haiku-4-5-20251001', {}).id, 'claude-haiku-4-5');
  for (const m of ['opus', 'claude-opus-9-9', 'claude-sonnet-5-7', 'toString', '']) {
    const r = priceRow(m, {});
    assert.equal(r.price, null, m);
    assert.equal(r.reason, 'no known price');
  }
});

test('each class is priced at its own rate, cache reads per model', () => {
  const opus = PRICES.rows['claude-opus-5-6'];
  const one = (k) => costOf({ [k]: M }, opus);
  assert.deepEqual(CLASSES.map(one), [4, 5, 8, 0.2, 20]);
  assert.equal(PRICES.rows['claude-sonnet-5-6'].cache_read, 0.1);
  assert.equal(PRICES.rows['claude-haiku-4-5'].cache_read, 0.1);
  assert.equal(PRICES.rows['claude-fable-5-2'].cache_read, 0.2);
  assert.match(PRICES.source, /pricing/);
  assert.match(PRICES.fetched, /^\d{4}-\d\d-\d\d$/);
});

test('Haiku 5.5 switches row past 100k prompt tokens, cache included', () => {
  assert.equal(priceRow('claude-haiku-5-5', { input_tokens: 40_000, cache_read_input_tokens: 60_000 }).id, 'claude-haiku-5-5');
  const long = priceRow('claude-haiku-5-5', { input_tokens: 40_000, cache_read_input_tokens: 60_000, cache_creation_input_tokens: 1 });
  assert.equal(long.id, 'claude-haiku-5-5>100k');
  assert.equal(long.price.input, 0.5);
});

test('fast mode and US-only inference are unpriced with the reason', () => {
  assert.match(priceRow('claude-opus-5-6', { speed: 'fast' }).reason, /fast/);
  assert.match(priceRow('claude-opus-5-6', { inference_geo: 'us' }).reason, /US-only/);
  assert.ok(priceRow('claude-opus-5-6', { speed: 'standard', inference_geo: 'global' }).price);
});

test('the write split is read, assumed at 5m when missing, and odd iterations are reported', () => {
  const split = classesOf({ cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } });
  assert.equal(split.classes.cache_write_5m, 10);
  assert.equal(split.classes.cache_write_1h, 20);
  assert.equal(split.assumed, false);
  const none = classesOf({ cache_creation_input_tokens: 30, iterations: [{ type: 'message' }, { type: 'compaction' }] });
  assert.equal(none.classes.cache_write_5m, 30);
  assert.equal(none.assumed, true);
  assert.equal(none.uncounted, 1);
});
