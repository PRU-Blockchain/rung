// Collects CoinGecko on-chain trade lists for one November window: GET /networks/solana/pools/{address}/trades/range for every pump
// venue with at least one real-user anchor (venue list from the window's chain.json, see --chain), plus /pools/multi
// (pool_created_at etc.) in groups of 50.
// Key: read ONLY from env COINGECKO_API_KEY, sent ONLY in the header x-cg-pro-api-key; never in a URL, never printed or saved; all
// printed or saved text passes through redact(). Hard stop at --max-calls N; >= 150 ms between calls; stops at the first 401/403/429.
// Resumable: a venue counts as done when done_<address>.json exists (written after its last page); a venue without it is fetched
// again from page 0. Raw bodies: <root>/<W>/range_<address>_<page>.json, pools_<k>.json; call log: <root>/<W>/calls.jsonl.
// <root>: --root DIR, default $MEASURE_DATA_DIR/coingecko/collect (MEASURE_DATA_DIR defaults to measure/data, git-ignored).
// Input (--chain FILE, default <root>/<W>/chain.json): { fromUnix, toUnix, venues: [{ address, type: 'curve'|'pool', nTrades,
// multiHopSigs: [...] }] }: the window's time range and its venues as found on chain (used for the venue list and call estimate).
// Usage: node collect.mjs --window W1|W2|W3 [--max-calls N] [--dry-run] [--root DIR] [--chain FILE]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const WID = arg('--window'), DRY = process.argv.includes('--dry-run'), MAX = Number(arg('--max-calls', '0'));
if (!['W1', 'W2', 'W3'].includes(WID)) { console.error('usage: node collect.mjs --window W1|W2|W3 [--max-calls N] [--dry-run] [--root DIR] [--chain FILE]'); process.exit(2); }
const DATA_DIR = path.resolve(process.env.MEASURE_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
const ROOT = arg('--root', path.join(DATA_DIR, 'coingecko', 'collect'));
const DIR = path.join(ROOT, WID);
fs.mkdirSync(DIR, { recursive: true });
const C = JSON.parse(fs.readFileSync(arg('--chain', path.join(DIR, 'chain.json')), 'utf8'));
const V = C.venues.map((v) => ({ address: v.address, type: v.type, n: v.nTrades, nMulti: v.multiHopSigs.length }));
const est = (v) => Math.max(1, Math.ceil((v.n + v.nMulti) / 300));
const doneSet = new Set(fs.readdirSync(DIR).filter((f) => f.startsWith('done_')).map((f) => f.slice(5, -5)));
const todo = V.filter((v) => !doneSet.has(v.address));
const poolsCalls = Math.ceil(V.length / 50), poolsDone = fs.readdirSync(DIR).filter((f) => /^pools_\d+\.json$/.test(f)).length;
const sum = (a) => a.reduce((s, x) => s + x, 0);
const summary = { window: WID, from: new Date(C.fromUnix * 1000).toISOString(), to: new Date(C.toUnix * 1000).toISOString(), venues: V.length, curves: V.filter((v) => v.type === 'curve').length, pools: V.filter((v) => v.type === 'pool').length,
  chainTrades: sum(V.map((v) => v.n)), multiHopTradesSeen: sum(V.map((v) => v.nMulti)), estRangeCalls: sum(V.map(est)), poolsMultiCalls: poolsCalls,
  venuesDone: doneSet.size, estRemainingCalls: sum(todo.map(est)) + Math.max(0, poolsCalls - poolsDone) };
summary.estTotalCalls = summary.estRangeCalls + poolsCalls;
if (DRY) { console.log(JSON.stringify(summary, null, 1)); process.exit(0); }
const KEY = process.env.COINGECKO_API_KEY || '';
if (KEY.length < 8) { console.error('COINGECKO_API_KEY is not set'); process.exit(2); }
if (!(MAX > 0)) { console.error('give --max-calls N (hard stop)'); process.exit(2); }
const BASE = 'https://pro-api.coingecko.com/api/v3/onchain', GAP = 150;
const redact = (s) => String(s).split(KEY).join('[REDACTED]');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0, last = 0, rows = 0; const LOG = path.join(DIR, 'calls.jsonl');
class Stop extends Error {}
async function call(pq, file) {
  if (n >= MAX) throw new Stop(`--max-calls ${MAX} reached`);
  const w = last + GAP - Date.now(); if (w > 0) await sleep(w);
  n++; last = Date.now(); const t0 = Date.now(); let status = 0, text = '';
  try { const r = await fetch(BASE + pq, { headers: { accept: 'application/json', 'x-cg-pro-api-key': KEY }, signal: AbortSignal.timeout(60000) }); status = r.status; text = await r.text(); }
  catch (e) { text = 'fetch error: ' + (e?.message || e); }
  text = redact(text); let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
  const nr = Array.isArray(body?.data) ? body.data.length : null; if (nr) rows += nr;
  fs.appendFileSync(LOG, JSON.stringify({ n, at: new Date(t0).toISOString(), ms: Date.now() - t0, path: redact(pq.replace(/cursor=[^&]+/, 'cursor=…')), status, rows: nr, file }) + '\n');
  if (status === 401 || status === 403 || status === 429) { console.log(`STOP at call ${n}: HTTP ${status}: ${text.slice(0, 1000)}`); throw new Stop('status ' + status); }
  if (status !== 200) { console.log(`call ${n}: HTTP ${status} ${redact(pq).slice(0, 120)}: ${text.slice(0, 300)}`); return null; }
  fs.writeFileSync(path.join(DIR, file), JSON.stringify(body));
  return body;
}
console.log(JSON.stringify(summary));
try {
  for (let k = poolsDone; k < poolsCalls; k++) await call(`/networks/solana/pools/multi/${V.slice(k * 50, k * 50 + 50).map((v) => v.address).join(',')}`, `pools_${k}.json`);
  let vi = 0;
  for (const v of todo) {
    vi++;
    for (const f of fs.readdirSync(DIR).filter((f) => f.startsWith(`range_${v.address}_`))) fs.unlinkSync(path.join(DIR, f)); // partial venue: start over
    let cursor = null, page = 0, ok = true;
    do {
      const q = `/networks/solana/pools/${v.address}/trades/range?from=${C.fromUnix}&to=${C.toUnix}&per_page=300&include_anomalous=true` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
      const b = await call(q, `range_${v.address}_${page}.json`); if (!b) { ok = false; break; }
      cursor = b.meta?.next_cursor || null; page++;
    } while (cursor && page < 200);
    if (ok) fs.writeFileSync(path.join(DIR, `done_${v.address}.json`), JSON.stringify({ pages: page, at: new Date().toISOString() }));
    if (vi % 10 === 0 || vi === todo.length) console.log(`venues ${doneSet.size + vi}/${V.length}  calls ${n}/${MAX}  rows ${rows}`);
  }
} catch (e) { if (e instanceof Stop) console.log('stopped:', e.message); else console.log('error:', redact(e?.message || e)); }
console.log(`calls ${n}, rows ${rows}, venues done ${fs.readdirSync(DIR).filter((f) => f.startsWith('done_')).length}/${V.length}`);
