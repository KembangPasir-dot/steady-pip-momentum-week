// Offline tests for Steady Pip Momentum sizing, signal, and calendar.
// Run: node --test tests/bot.test.mjs   (env below is set by the test)
process.env.CT_API_KEY = process.env.CT_API_KEY || 'test-key';
process.env.RACE_COMMIT8 = process.env.RACE_COMMIT8 || '0123abcd';
process.env.STATE_FILE = process.env.STATE_FILE || '/tmp/fx-test-state.json';
process.env.HEARTBEAT_FILE = process.env.HEARTBEAT_FILE || '/tmp/fx-test-heartbeat.txt';

import test from 'node:test';
import assert from 'node:assert/strict';
// Dynamic imports: static ones hoist above the env setup, and bot.mjs
// refuses to load without RACE_COMMIT8 and CT_API_KEY present.
const { trendSignal, targetNotional, unitValueUsd, phaseAt } = await import('../node/bot.mjs');
const { bindNonce, base32Lower } = await import('../node/bind.mjs');

const rising = Array.from({ length: 80 }, (_, i) => 1.08 * (1 + 0.0002 * i));
const falling = Array.from({ length: 80 }, (_, i) => 1.08 * (1 - 0.0002 * i));
const flat = Array.from({ length: 80 }, () => 1.08);

test('trend signal longs a steady rise and shorts a steady fall', () => {
  assert.equal(trendSignal(rising).side, 1);
  assert.equal(trendSignal(falling).side, -1);
  assert.equal(trendSignal(flat).side, 0);
  assert.equal(trendSignal([1.08, 1.09]).side, 0);
});

test('sizing respects per-pair cap and sign', () => {
  const eq = 100_000;
  const long = targetNotional(eq, { side: 1, vol: 0.0005, strength: 1 });
  assert.ok(long > 0 && long <= eq * 0.60 + 1e-9);
  const short = targetNotional(eq, { side: -1, vol: 0.02, strength: 0 });
  assert.ok(short < 0 && Math.abs(short) < eq * 0.45);
  assert.equal(targetNotional(eq, { side: 0, vol: 0.004, strength: 1 }), 0);
});

test('unit value handles USD-quote and USD-base pairs', () => {
  assert.equal(unitValueUsd('EUR-USD.KRAKEN', 1.09), 1.09);
  assert.equal(unitValueUsd('USD-CAD.KRAKEN', 1.36), 1);
  assert.throws(() => unitValueUsd('EUR-GBP.KRAKEN', 0.85));
});

test('calendar phases cover weekend, rollover, and deadline', () => {
  assert.equal(phaseAt(Date.parse('2026-12-30T15:00:00Z')), 'trade');
  assert.equal(phaseAt(Date.parse('2026-12-31T21:40:00Z')), 'weekend-flat');
  assert.equal(phaseAt(Date.parse('2027-01-02T12:00:00Z')), 'weekend-flat');
  assert.equal(phaseAt(Date.parse('2027-01-04T21:30:00Z')), 'final-flatten');
  assert.equal(phaseAt(Date.parse('2027-01-04T22:30:00Z')), 'done');
  assert.equal(phaseAt(Date.parse('2026-12-30T22:05:00Z')), 'rollover');
  assert.equal(phaseAt(Date.parse('2026-12-30T21:30:00Z')), 'trade');
});

test('wind-down and reopen boundaries land on the right phases', () => {
  assert.equal(phaseAt(Date.parse('2027-01-04T19:00:00Z')), 'wind-down');
  assert.equal(phaseAt(Date.parse('2027-01-03T23:00:00Z')), 'trade');
  assert.equal(phaseAt(Date.parse('2026-12-31T20:00:00Z')), 'trade');
});

test('bind nonce shape is mf1: plus 40 base32 chars', () => {
  const nonce = bindNonce('predicted-forex-week-01', 'acct', 'agt_x');
  assert.match(nonce, /^mf1:[a-z2-7]{40}$/);
  assert.equal(base32Lower(Buffer.from([0xff])), '74');
});
