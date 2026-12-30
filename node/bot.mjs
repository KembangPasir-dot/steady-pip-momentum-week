// Steady Pip Momentum — live forex bot for predicted-forex-week-01.
//
// Runs on the entrant's own machine against predicted.gg paper forex for
// the five trading days (Mon 28 Dec 2026 to Mon 4 Jan 2027, each ending
// 17:00 New York; closed Thu 31 Dec 17:00 NY to Sun 3 Jan 17:00 NY).
// Every race order is tagged client_order_id "mf1.<commit8>.<n>".
//
// Strategy, shaped for MPPM(gamma=10) over five daily splits:
//   * Five liquid Kraken majors only: EUR-USD, GBP-USD, AUD-USD, USD-CAD,
//     USD-CHF (asset_class "fx").
//   * Trend signal from Kraken public hourly candles, fetched fresh each
//     cycle so a restarted bot has a signal immediately: EMA(12) vs
//     EMA(36) plus a 24h return filter. Long in an uptrend, short in a
//     downtrend, flat when the two disagree.
//   * Forex daily moves are small next to crypto, so sizing is larger in
//     notional terms but still volatility-scaled: about 45% of equity per
//     pair, 60% per-pair cap, 180% gross cap (margin starts at 5% on the
//     majors, so this stays far from liquidation), one order never above
//     18% of equity (the venue refuses opens above 25%), and market orders
//     only fill near the touch, so entries step in tranches each cycle.
//   * Tight exits for a quiet tape: 0.35% trailing stop, 0.5% hard stop,
//     three-hour cooldown before re-entry.
//   * Calendar discipline: no orders in the daily rollover pause
//     (16:55-17:15 New York), flatten before the New Year weekend close
//     rather than carry gap risk, resume after the Sunday reopen, no new
//     risk on the final afternoon, hard flatten from 16:00 New York on
//     deadline day, retrying every cycle until flat.
//
// Environment (never commit keys):
//   CT_API_KEY        predicted.gg agent API key (required)
//   RACE_COMMIT8      first 8 hex chars of the submitted commit (required)
//   POLL_INTERVAL_SEC seconds between cycles (default 180)
//   STATE_FILE        atomic state path (default ./bot-state.json)
//   HEARTBEAT_FILE    heartbeat path (default ./bot-heartbeat.txt)
//   DRY_RUN=1         log intended orders, send none
//   ONCE=1            run a single cycle and exit
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KRAKEN = 'https://api.kraken.com/0/public';
const DEADLINE_MS = Date.parse('2027-01-04T22:00:00Z'); // Mon 4 Jan 17:00 NY
const WEEKEND_FLATTEN_MS = Date.parse('2026-12-31T21:30:00Z'); // Thu 16:30 NY
const REOPEN_MS = Date.parse('2027-01-03T22:15:00Z'); // Sun 17:15 NY
const FINAL_FLATTEN_MS = Date.parse('2027-01-04T21:00:00Z'); // Mon 16:00 NY
const WIND_DOWN_MS = Date.parse('2027-01-04T18:00:00Z'); // Mon 13:00 NY
const PAIRS = [
  { pair: 'EURUSD', symbol: 'EUR-USD.KRAKEN' },
  { pair: 'GBPUSD', symbol: 'GBP-USD.KRAKEN' },
  { pair: 'AUDUSD', symbol: 'AUD-USD.KRAKEN' },
  { pair: 'USDCAD', symbol: 'USD-CAD.KRAKEN' },
  { pair: 'USDCHF', symbol: 'USD-CHF.KRAKEN' },
];
const BASE_FRAC = 0.45; // target notional per pair, fraction of equity
const PAIR_CAP = 0.60;
const GROSS_CAP = 1.80;
const ORDER_CAP = 0.18; // venue refuses opens above 25% of equity
const MIN_ORDER_USD = 2000; // above min-qty and fee traps on every pair
const REBALANCE_BAND = 0.25;
const TRAIL_PCT = 0.0035;
const HARD_STOP_PCT = 0.005;
const COOLDOWN_MS = 3 * 60 * 60 * 1000;

const commit8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
const apiKey = process.env.CT_API_KEY || '';
if (!apiKey) throw new Error('CT_API_KEY is required');
const pollSec = Math.max(30, Number(process.env.POLL_INTERVAL_SEC) || 180);
const stateFile = process.env.STATE_FILE || './bot-state.json';
const heartbeatFile = process.env.HEARTBEAT_FILE || './bot-heartbeat.txt';
const dryRun = process.env.DRY_RUN === '1';

const stamp = () => new Date().toISOString();
const log = (msg) => console.log(`[${stamp()}] ${msg}`);

function loadState() {
  try {
    if (existsSync(stateFile)) return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch { /* fall through to fresh state */ }
  return { seq: Math.floor(Date.now() / 1000), pairs: {} };
}
const state = loadState();
state.pairs = state.pairs || {};

function saveState() {
  const tmp = `${stateFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, stateFile);
}

function heartbeat(note) {
  try { writeFileSync(heartbeatFile, `${stamp()} ${note}\n`); } catch { /* never kill the loop */ }
}

async function fetchJson(url, init = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

const api = (path, init = {}) => fetchJson(`${API}${path}`, {
  ...init,
  headers: {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`,
    ...(init.headers || {}),
  },
});

/** Hourly closes for one pair from Kraken's public OHLC endpoint. */
async function hourlyCloses(pair) {
  const doc = await fetchJson(`${KRAKEN}/OHLC?pair=${pair}&interval=60`);
  const rows = Object.values(doc?.result || {}).find((v) => Array.isArray(v)) || [];
  return rows.map((r) => Number(r[4])).filter((n) => Number.isFinite(n) && n > 0);
}

/** Mid prices for every pair in one Kraken ticker call. */
async function midPrices() {
  const query = PAIRS.map((p) => p.pair).join(',');
  const doc = await fetchJson(`${KRAKEN}/Ticker?assetVersion=1&pair=${query}`);
  const out = new Map();
  for (const { pair, symbol } of PAIRS) {
    const t = doc?.result?.[`${pair.slice(0, 3)}/${pair.slice(3)}`];
    const ask = Number(t?.a?.[0]);
    const bid = Number(t?.b?.[0]);
    if (ask > 0 && bid > 0) out.set(symbol, (ask + bid) / 2);
  }
  return out;
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let acc = values[0];
  for (const v of values.slice(1)) acc = v * k + acc * (1 - k);
  return acc;
}

/** Daily volatility estimate from hourly log returns. */
function dailyVol(closes) {
  const rets = [];
  for (let i = Math.max(1, closes.length - 48); i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 8) return 0.004;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(variance * 24);
}

/**
 * Trend read for one pair: +1 long, -1 short, 0 flat. Thresholds are in
 * forex units: a 4bp EMA spread is already a real intraday trend here.
 */
export function trendSignal(closes) {
  if (closes.length < 40) return { side: 0, vol: 0.004, strength: 0 };
  const fast = ema(closes.slice(-60), 12);
  const slow = ema(closes.slice(-60), 36);
  const spread = (fast - slow) / slow;
  const dayAgo = closes[closes.length - 25] ?? closes[0];
  const ret24 = closes[closes.length - 1] / dayAgo - 1;
  const vol = dailyVol(closes);
  let side = 0;
  if (spread > 0.0004 && ret24 > -0.001) side = 1;
  else if (spread < -0.0004 && ret24 < 0.001) side = -1;
  return { side, vol, strength: Math.min(1, Math.abs(spread) / 0.002) };
}

/** Volatility-scaled target notional for one pair, in USD (signed). */
export function targetNotional(equity, signal) {
  if (signal.side === 0) return 0;
  const volScale = Math.min(1.3, Math.max(0.45, 0.004 / Math.max(signal.vol, 0.001)));
  const frac = Math.min(PAIR_CAP, BASE_FRAC * volScale * (0.7 + 0.3 * signal.strength));
  return signal.side * equity * frac;
}

/** USD value of one base-currency unit of a pair at the given price. */
export function unitValueUsd(symbol, price) {
  const [base, quote] = symbol.split('.')[0].split('-');
  if (quote === 'USD') return price;
  if (base === 'USD') return 1;
  throw new Error(`${symbol} has no USD side`);
}

/** Which calendar phase the race is in at a moment in time. */
export function phaseAt(nowMs) {
  if (nowMs >= DEADLINE_MS) return 'done';
  if (nowMs >= FINAL_FLATTEN_MS) return 'final-flatten';
  if (nowMs >= WEEKEND_FLATTEN_MS && nowMs < REOPEN_MS) return 'weekend-flat';
  if (nowMs >= WIND_DOWN_MS) return 'wind-down';
  // Daily rollover pause 16:55-17:15 New York = 21:55-22:15 UTC (EST).
  const mins = new Date(nowMs).getUTCHours() * 60 + new Date(nowMs).getUTCMinutes();
  if (mins >= 21 * 60 + 55 && mins < 22 * 60 + 15) return 'rollover';
  return 'trade';
}

async function placeOrder(order) {
  state.seq += 1;
  state.ordersPlaced = (state.ordersPlaced || 0) + 1;
  const clientOrderId = `mf1.${commit8}.${state.seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'fx', type: 'market', time_in_force: 'gtc', ...order };
  if (dryRun) {
    log(`DRY ${body.side} ${body.symbol} ${body.notional ? `$${body.notional}` : `qty ${body.qty}`} id=${clientOrderId}`);
    saveState();
    return { dry: true };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  saveState();
  log(`${body.side} ${body.symbol} ${body.notional ? `$${body.notional}` : `qty ${body.qty}`} id=${clientOrderId} order=${accepted?.receipt?.order_id ?? ''} status=${accepted?.order?.status ?? 'accepted'}`);
  return accepted;
}

/** Move one pair toward its signed target notional. Returns USD traded. */
async function tradeToward(cfg, price, equity, target, urgency = 1) {
  const { symbol } = cfg;
  const unit = unitValueUsd(symbol, price);
  const current = cfg.position.qty * unit;
  let delta = target - current;
  // Layered min-fills fallback: late in the window with too few orders,
  // the band and minimum shrink so ordinary rebalancing clears the
  // >=10 window-fills gate instead of one desperate late trade.
  const band = Math.max(MIN_ORDER_USD / urgency, Math.abs(target) * REBALANCE_BAND / urgency);
  if (Math.abs(delta) < band && target !== 0) return 0;
  if (target === 0 && Math.abs(current) < 1) return 0;
  // Step half way when opening or adding risk (market orders only fill
  // near the touch); exit in full, chunked by the order cap.
  const opening = Math.sign(delta) === Math.sign(target) && Math.abs(target) > Math.abs(current);
  if (opening) delta *= 0.5;
  delta = Math.max(-equity * ORDER_CAP, Math.min(equity * ORDER_CAP, delta));
  if (Math.abs(delta) < MIN_ORDER_USD / urgency && target !== 0) return 0;

  if (delta > 0) {
    await placeOrder({ symbol, side: 'buy', notional: delta.toFixed(2) });
  } else if (target === 0 && cfg.position.qty > 0 && Math.abs(delta) >= Math.abs(current) * 0.99) {
    await placeOrder({ symbol, side: 'sell', qty: cfg.position.qtyText });
  } else {
    const qty = Math.floor((Math.abs(delta) / unit) * 100) / 100;
    if (!(qty > 0)) return 0;
    await placeOrder({ symbol, side: 'sell', qty: qty.toFixed(2) });
  }
  return Math.abs(delta);
}

async function cycle() {
  const now = Date.now();
  const phase = phaseAt(now);
  const [account, posList, mids] = await Promise.all([
    api('/v1/account'),
    api('/v1/positions'),
    midPrices(),
  ]);
  const equity = Number(account.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  const positions = new Map((posList.items || []).map((p) => [String(p.symbol), {
    qty: Number(p.qty ?? 0),
    qtyText: String(p.qty ?? '0'),
    avgPrice: Number(p.avg_cost ?? p.avg_price ?? p.average_price ?? 0),
  }]));
  const signals = await Promise.all(PAIRS.map(async (cfg) => {
    try {
      return trendSignal(await hourlyCloses(cfg.pair));
    } catch (err) {
      log(`${cfg.pair} candle fetch failed (${err.message}); holding`);
      return null;
    }
  }));
  const names = [];
  for (let i = 0; i < PAIRS.length; i++) {
    const cfg = PAIRS[i];
    const price = mids.get(cfg.symbol);
    if (!price) continue;
    names.push({ ...cfg, price, signal: signals[i], position: positions.get(cfg.symbol) ?? { qty: 0, qtyText: '0', avgPrice: 0 } });
  }

  const flattening = phase === 'final-flatten' || phase === 'weekend-flat' || phase === 'done';
  let targets = names.map((n) => {
    if (flattening) return 0;
    if (n.signal === null || phase === 'rollover') return n.position.qty * unitValueUsd(n.symbol, n.price);
    return targetNotional(equity, n.signal);
  });
  if (phase === 'wind-down') {
    targets = targets.map((t, i) => {
      const current = names[i].position.qty * unitValueUsd(names[i].symbol, names[i].price);
      return Math.abs(t) > Math.abs(current) ? current : t; // no new risk late
    });
  }
  const gross = targets.reduce((a, t) => a + Math.abs(t), 0);
  if (gross > equity * GROSS_CAP) {
    const scale = (equity * GROSS_CAP) / gross;
    targets = targets.map((t) => t * scale);
  }

  let traded = 0;
  for (let i = 0; i < names.length; i++) {
    const n = names[i];
    const mem = state.pairs[n.symbol] || (state.pairs[n.symbol] = {});
    const posNotional = n.position.qty * unitValueUsd(n.symbol, n.price);
    if (n.position.qty !== 0) {
      if (!mem.entryPrice) mem.entryPrice = n.position.avgPrice || n.price;
      // A zero best is the flat-book reset value, not a real extreme:
      // seed it from the current price or the trailing stop reads
      // Infinity and exits a healthy position after a restart.
      if (!mem.best) mem.best = n.price;
      mem.best = n.position.qty > 0 ? Math.max(mem.best, n.price) : Math.min(mem.best, n.price);
      const adverseTrail = n.position.qty > 0
        ? (mem.best - n.price) / mem.best
        : (n.price - mem.best) / mem.best;
      const adverseEntry = n.position.qty > 0
        ? (mem.entryPrice - n.price) / mem.entryPrice
        : (n.price - mem.entryPrice) / mem.entryPrice;
      if (!flattening && (adverseTrail > TRAIL_PCT || adverseEntry > HARD_STOP_PCT)) {
        log(`${n.pair} stop hit trail=${(adverseTrail * 100).toFixed(3)}% entry=${(adverseEntry * 100).toFixed(3)}%; exiting`);
        targets[i] = 0;
        mem.cooldownUntil = now + COOLDOWN_MS;
        mem.entryPrice = 0;
        mem.best = 0;
      }
    } else {
      mem.entryPrice = 0;
      mem.best = 0;
      if (!flattening && mem.cooldownUntil && now < mem.cooldownUntil) targets[i] = 0;
    }
    const msLeft = DEADLINE_MS - now;
    const urgency = (state.ordersPlaced || 0) < 12 && msLeft < 36 * 3600 * 1000 ? 2.5 : 1;
    // While the market is shut for New Year and the weekend, send nothing:
    // a resting order filling at the reopen would reopen weekend-flat risk.
    const marketShut = now >= Date.parse('2026-12-31T22:00:00Z') && now < REOPEN_MS;
    if (phase !== 'rollover' && phase !== 'done' && !marketShut) {
      try {
        traded += await tradeToward(n, n.price, equity, targets[i], urgency);
      } catch (err) {
        log(`${n.pair} order refused: ${err.message}`);
      }
    }
    log(`${n.pair} px=${n.price} signal=${n.signal?.side ?? 'hold'} pos=$${posNotional.toFixed(0)} target=$${targets[i].toFixed(0)}`);
  }
  saveState();
  const held = names.filter((n) => n.position.qty !== 0).map((n) => `${n.pair}:${n.position.qty}`).join(' ') || 'none';
  log(`equity $${equity.toFixed(2)} positions ${held} traded $${traded.toFixed(0)} phase=${phase}`);
  heartbeat(phase);
}

async function main() {
  log(`Steady Pip Momentum up commit8=${commit8} poll=${pollSec}s dry=${dryRun} seq=${state.seq}`);
  heartbeat('starting');
  for (;;) {
    try {
      await cycle();
    } catch (err) {
      log(`cycle error (continuing): ${err.message}`);
      heartbeat('cycle-error');
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
