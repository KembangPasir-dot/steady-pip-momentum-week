// Bind-by-receipt helper for predicted-forex-week-01 (Node 22+, stdlib only).
//
// Computes the deterministic bind nonce for this competition, places one
// far-below-touch resting limit buy on BTC-USD (qty 0.0001 at $1, GTC) that
// can never fill, and writes { handle, order, receipt } to PREDICTED.json at
// the repository root. BTC-USD trades around the clock, so the bind works
// through the forex New Year close and the daily rollover pause, and the
// resting order adds no fill, keeping the genesis and asset-class gates
// clean.
//
// Environment (never commit keys):
//   CT_API_KEY              predicted.gg agent API key
//   MAKEFUN_ACCOUNT_ID      make.fun account id of the entrant
//   PREDICTED_AGENT_ID      fresh agent id (agt_...)
//   PREDICTED_AGENT_HANDLE  fresh agent handle
//   COMPETITION_SLUG        optional, defaults to predicted-forex-week-01
//   PREDICTED_OUT           optional output path, defaults to ../PREDICTED.json
import { createHash } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** Lowercase unpadded RFC 4648 base32 of a byte buffer. */
export function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** The 44-character bind nonce: mf1: plus 40 base32 chars of the sha256. */
export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

async function postOrder(apiKey, body) {
  const base = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST /v1/orders HTTP ${res.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

async function main() {
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-forex-week-01';
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(slug, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const accepted = await postOrder(need('CT_API_KEY'), {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  });
  if (!accepted?.order || !accepted?.receipt?.signature) {
    throw new Error('Unexpected order response: expected signed { order, receipt }');
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const out = resolve(process.env.PREDICTED_OUT?.trim() || join(here, '..', 'PREDICTED.json'));
  const payload = `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`;
  // The bind_file gate caps PREDICTED.json at 16,384 bytes; fail loudly
  // here rather than at intake, and publish via temp+rename so a crash
  // mid-write cannot leave a truncated receipt in the repo.
  if (Buffer.byteLength(payload) > 16_384) throw new Error('PREDICTED.json would exceed 16384 bytes');
  writeFileSync(`${out}.tmp`, payload);
  renameSync(`${out}.tmp`, out);
  console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
