// Captures a FRESH window from CoinGecko alone (no chain data): discovers the pump.fun curves and PumpSwap pools that trade during
// the window, records them with their attributes, and after the window has ended fetches /trades/range for each of them for exactly
// that window. Output: <root>/<name>/ (--root DIR, default $MEASURE_DATA_DIR/coingecko/live; MEASURE_DATA_DIR defaults to
// measure/data, git-ignored), in this layout:
//   window.json                       name, fromUnix, toUnix, solUsd, discovery log, venues [{address, type, dex, mint, created, ...}]
//   disc_<snapshot>_<page>.json       raw megafilter pages; newpools_<page>.json raw new_pools pages
//   pools_<k>.json                    /pools/multi?include_composition=true (50 addresses each) right after the window
//   range_<address>_<page>.json       /trades/range pages; done_<address>.json once a venue's last page is in
//   calls.jsonl, state.json           call log, progress
//
// Discovery (documentation: https://docs.coingecko.com/reference/pools-megafilter, .../latest-pools-network):
//   every --snap-every minutes during the window and once more 60 s after its end:
//     GET /pools/megafilter?networks=solana&dexes=pump-fun,pumpswap&tx_count_min=1&tx_count_duration=5m&sort=pool_created_at_desc&page=N
//     (20 pools per page; pages until a short page or --max-pages; tx_count over the trailing 5 minutes, so snapshots at most 5
//     minutes apart cover the whole window; sorting by creation time keeps the order stable while paging)
//   after the end: GET /networks/solana/new_pools?page=N until the page's oldest pool predates the window (--new-pages cap), for
//     curves born in the window whose 5-minute count had not been updated yet.
//   Kept: dex pump-fun (curve) or pumpswap (pool), one side wrapped SOL, the other side's mint ending in "pump".
// Fetch: GET /networks/solana/pools/{address}/trades/range?from=<fromUnix>&to=<toUnix>&per_page=300&include_anomalous=true[&cursor]
//   (https://docs.coingecko.com/reference/pool-trades-contract-address-range), after --settle seconds past the window end.
//
// Key: env COINGECKO_API_KEY only, header x-cg-pro-api-key only, never printed or saved (http-lib.mjs). Hard stop --max-calls N;
// >= 150 ms between calls; stops at the first 401/403/429. Resumable: discovery runs only while its window is live (a rerun during
// the window continues the remaining snapshots); once discovery is complete a rerun with the same --name only fetches venues
// without done_<address>.json (a half-fetched venue starts again from page 0).
// Usage: node live-window.mjs --minutes 13 --name D1 --max-calls N [--dry-run] [--start ISO|now] [--snap-every 4] [--max-pages 60]
//        [--new-pages 25] [--settle 180] [--expect-venues 1100] [--accept-partial] [--root DIR] [--api-base URL]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRO_BASE, Stop, sleep, getKey, makeClient } from './http-lib.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const NAME = arg('--name'), MIN = Number(arg('--minutes', '13')), DRY = process.argv.includes('--dry-run'), MAX = Number(arg('--max-calls', '0'));
const SNAP = Number(arg('--snap-every', '4')), MAXP = Number(arg('--max-pages', '60')), NEWP = Number(arg('--new-pages', '25')), SETTLE = Number(arg('--settle', '180'));
const EXPECT = Number(arg('--expect-venues', String(Math.round(1100 * MIN / 13))));
const DATA_DIR = path.resolve(process.env.MEASURE_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
const ROOT = arg('--root', path.join(DATA_DIR, 'coingecko', 'live')), BASE = arg('--api-base', PRO_BASE);
if (!NAME || !/^[A-Za-z0-9_-]+$/.test(NAME) || !(MIN > 0 && MIN <= 60) || !(SNAP > 0 && SNAP <= 4)) { console.error('usage: node live-window.mjs --minutes 13 --name D1 --max-calls N [--dry-run] (name: letters, digits, _ -; minutes <= 60; snap-every <= 4)'); process.exit(2); }
const DIR = path.join(ROOT, NAME);
const WSOL = 'So11111111111111111111111111111111111111112';
const now = () => Date.now() / 1000;
const iso = (u) => new Date(u * 1000).toISOString();

// ---------- window times and snapshot plan
const statePath = path.join(DIR, 'state.json'), winPath = path.join(DIR, 'window.json');
let state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null;
function plan(fromUnix, toUnix) { const t = []; for (let k = 1; fromUnix + k * SNAP * 60 < toUnix; k++) t.push(fromUnix + k * SNAP * 60); t.push(toUnix + 60); return t; } // gaps <= SNAP + 1 minutes <= 5: every 5-minute view overlaps the next
let fromUnix, toUnix;
if (state) { fromUnix = state.fromUnix; toUnix = state.toUnix; }
else { const s = arg('--start', 'now'); fromUnix = s === 'now' ? Math.ceil(now() / 60) * 60 : Math.floor(Date.parse(s) / 1000); toUnix = fromUnix + Math.round(MIN * 60) - 1; }
const snaps = state ? state.snapTimes : plan(fromUnix, toUnix);

// ---------- estimate (also printed before a real run)
const pagesPerSnap = Math.min(MAXP, Math.ceil(EXPECT * 0.6 / 20));
const est = { name: NAME, dir: DIR, from: iso(fromUnix), to: iso(toUnix), minutes: MIN, snapshots: snaps.length, snapshotTimes: snaps.map(iso),
  assumptions: `about ${EXPECT} venues in the window (November average 1,043 venues with a real-user buy per 13 minutes, +5% for venues with only agent or sell trades), ~60% of them active in any 5 minutes, 1.15 /trades/range calls per venue (November dry runs: 3,600 calls for 3,129 venues)`,
  megafilterCalls: `${snaps.length * pagesPerSnap} expected, ${snaps.length * MAXP} at most (${snaps.length} snapshots x ${pagesPerSnap} pages; cap ${MAXP} pages)`,
  newPoolsCalls: `~${Math.min(NEWP, Math.ceil(MIN * 25 / 20) + 3)} expected, ${NEWP} at most`,
  poolsMultiCalls: Math.ceil(EXPECT / 50), rangeCalls: Math.ceil(EXPECT * 1.15),
  totalExpected: snaps.length * pagesPerSnap + Math.min(NEWP, Math.ceil(MIN * 25 / 20) + 3) + Math.ceil(EXPECT / 50) + Math.ceil(EXPECT * 1.15),
  totalUpperBeforeRange: snaps.length * MAXP + NEWP + Math.ceil(EXPECT / 50),
  creditsNote: '1 call = 1 credit (https://www.coingecko.com/en/api/pricing); trade endpoints are not edge-cached and "may use extra credits" (changelog), amount not stated',
  wallClock: `window ${MIN} min + 1 min + settle ${SETTLE} s + ~${Math.ceil(EXPECT * 1.15 * 0.7 / 60)} min fetching (~0.7 s per call measured in the probe)` };
est.suggestedMaxCalls = Math.ceil((est.totalExpected * 1.2) / 50) * 50;
if (DRY) {
  const done = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.startsWith('done_')).length : 0;
  console.log(JSON.stringify({ dryRun: true, network: 'none', existingState: state ? { phase: state.phase, venues: state.venues ? Object.keys(state.venues).length : 0, done } : null, ...est }, null, 1));
  process.exit(0);
}
const KEY = getKey(BASE);
if (!(MAX > 0)) { console.error('give --max-calls N (hard stop); suggested for this window: ' + est.suggestedMaxCalls); process.exit(2); }
fs.mkdirSync(DIR, { recursive: true });
const C = makeClient({ base: BASE, key: KEY, maxCalls: MAX, logFile: path.join(DIR, 'calls.jsonl') });
const R = C.redact;
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
if (!state) { state = { name: NAME, fromUnix, toUnix, snapTimes: snaps, snapsDone: [], newPoolsDone: false, multiDone: false, phase: 'discovery', venues: {}, discovery: [], solUsdSamples: [], createdAt: new Date().toISOString() }; save(); }
console.log(R(JSON.stringify({ ...est, maxCalls: MAX })));

// ---------- discovery helpers
const tokenOf = (rel) => String(rel?.data?.id || '').replace(/^solana_/, '');
function consider(p, how, snapId) {
  const a = p.attributes || {}, rel = p.relationships || {}, dex = rel.dex?.data?.id;
  if (dex !== 'pump-fun' && dex !== 'pumpswap') return 'other dex';
  const base = tokenOf(rel.base_token), quote = tokenOf(rel.quote_token);
  const mint = quote === WSOL ? base : base === WSOL ? quote : null;
  if (!mint) return 'not SOL-quoted';
  if (!mint.endsWith('pump')) return 'mint not ...pump';
  const addr = a.address || String(p.id || '').replace(/^solana_/, '');
  const v = (state.venues[addr] ||= { address: addr, type: dex === 'pump-fun' ? 'curve' : 'pool', dex, mint, solSide: quote === WSOL ? 'quote' : 'base', created: a.pool_created_at ? Date.parse(a.pool_created_at) / 1000 : null, foundBy: [], seenIn: [] });
  if (!v.foundBy.includes(how)) v.foundBy.push(how); if (snapId != null && !v.seenIn.includes(snapId)) v.seenIn.push(snapId);
  v.last = { at: new Date().toISOString(), reserve_in_usd: a.reserve_in_usd ?? null, fdv_usd: a.fdv_usd ?? null, m5: a.transactions?.m5 ?? null, price_native: a.base_token_price_native_currency ?? null };
  if (quote === WSOL && Number(a.quote_token_price_usd) > 0 && state.solUsdSamples.length < 5000) state.solUsdSamples.push(Number(a.quote_token_price_usd));
  return 'kept';
}
async function snapshot(k) {
  const rec = { id: k, plannedAt: iso(state.snapTimes[k]), startedAt: new Date().toISOString(), pages: 0, pools: 0, kept: 0, reasons: {}, capped: false };
  for (let page = 1; page <= MAXP; page++) {
    const q = `/pools/megafilter?networks=solana&dexes=pump-fun,pumpswap&tx_count_min=1&tx_count_duration=5m&sort=pool_created_at_desc&page=${page}`;
    const r = await C.call(q, { file: `disc_${k}_${page}.json`, tag: 'megafilter' }); if (!r.ok) { rec.error = r.status; break; }
    fs.writeFileSync(path.join(DIR, `disc_${k}_${page}.json`), JSON.stringify(r.body));
    const d = Array.isArray(r.body?.data) ? r.body.data : []; rec.pages++; rec.pools += d.length;
    for (const p of d) { const why = consider(p, 'megafilter', k); rec.reasons[why] = (rec.reasons[why] || 0) + 1; if (why === 'kept') rec.kept++; }
    if (d.length < 20) break; if (page === MAXP) rec.capped = true;
  }
  rec.endedAt = new Date().toISOString(); state.discovery.push(rec); state.snapsDone.push(k); save();
  console.log(`snapshot ${k + 1}/${state.snapTimes.length}: ${rec.pages} pages, ${rec.pools} pools, kept ${rec.kept}${rec.capped ? ' (PAGE CAP REACHED: discovery truncated)' : ''}; venues so far ${Object.keys(state.venues).length}; calls ${C.st.n}`);
}
async function newPools() {
  const rec = { id: 'new_pools', startedAt: new Date().toISOString(), pages: 0, pools: 0, kept: 0, reasons: {}, capped: false };
  for (let page = 1; page <= NEWP; page++) {
    const r = await C.call(`/networks/solana/new_pools?page=${page}`, { file: `newpools_${page}.json`, tag: 'new_pools' }); if (!r.ok) { rec.error = r.status; break; }
    fs.writeFileSync(path.join(DIR, `newpools_${page}.json`), JSON.stringify(r.body));
    const d = Array.isArray(r.body?.data) ? r.body.data : []; rec.pages++; rec.pools += d.length; let oldest = Infinity;
    for (const p of d) { const c = Date.parse(p.attributes?.pool_created_at) / 1000; if (c < oldest) oldest = c; if (!(c >= fromUnix && c <= toUnix + 60)) continue;
      const why = consider(p, 'new_pools', null); rec.reasons[why] = (rec.reasons[why] || 0) + 1; if (why === 'kept') rec.kept++; }
    if (d.length < 20 || oldest < fromUnix) break; if (page === NEWP) rec.capped = true;
  }
  state.discovery.push(rec); state.newPoolsDone = true; save();
  console.log(`new_pools: ${rec.pages} pages, kept ${rec.kept}${rec.capped ? ' (PAGE CAP REACHED before the window start)' : ''}; venues ${Object.keys(state.venues).length}`);
}
function writeWindow(extra = {}) {
  const s = [...state.solUsdSamples].sort((x, y) => x - y);
  const venues = Object.values(state.venues).sort((x, y) => (x.address < y.address ? -1 : 1));
  const win = { name: NAME, source: 'coingecko only (live-window.mjs)', fromUnix, toUnix, from: iso(fromUnix), to: iso(toUnix), solUsd: s.length ? s[s.length >> 1] : null,
    counts: { venues: venues.length, curves: venues.filter((v) => v.type === 'curve').length, pools: venues.filter((v) => v.type === 'pool').length,
      onlyNewPools: venues.filter((v) => v.foundBy.length === 1 && v.foundBy[0] === 'new_pools').length, inOneSnapshotOnly: venues.filter((v) => v.seenIn.length === 1).length },
    discovery: state.discovery, ...extra, venues };
  fs.writeFileSync(winPath, JSON.stringify(win, null, 1)); return win;
}

// ---------- run
try {
  if (state.phase === 'discovery') {
    for (let k = 0; k < state.snapTimes.length; k++) {
      if (state.snapsDone.includes(k)) continue;
      const t = state.snapTimes[k];
      if (now() > t + 4 * 60) { // this snapshot's 5-minute view no longer covers the part of the window it was meant for
        if (!process.argv.includes('--accept-partial')) { console.log(`snapshot ${k + 1} was due at ${iso(t)} and its time has passed: the window cannot be discovered completely any more. Rerun with --accept-partial to fetch what was found, or start a new --name.`); process.exit(3); }
        state.discovery.push({ id: k, missed: true, plannedAt: iso(t) }); state.snapsDone.push(k); save(); continue;
      }
      const w = t - now(); if (w > 0) { console.log(`waiting ${Math.round(w)} s for snapshot ${k + 1}/${state.snapTimes.length} at ${iso(t)}`); await sleep(w * 1000); }
      await snapshot(k);
    }
    if (!state.newPoolsDone) await newPools();
    state.phase = 'discovered'; save(); writeWindow();
  }
  if (!state.multiDone) {
    const V = Object.keys(state.venues).sort(); const n = Math.ceil(V.length / 50);
    for (let k = 0; k < n; k++) { if (fs.existsSync(path.join(DIR, `pools_${k}.json`))) continue;
      const r = await C.call(`/networks/solana/pools/multi/${V.slice(k * 50, k * 50 + 50).join(',')}?include_composition=true`, { file: `pools_${k}.json`, tag: 'pools/multi' });
      if (r.ok) fs.writeFileSync(path.join(DIR, `pools_${k}.json`), JSON.stringify(r.body)); }
    // attributes at the end of the window (reserve fields, launchpad state, creation time)
    for (const f of fs.readdirSync(DIR).filter((f) => /^pools_\d+\.json$/.test(f))) for (const d of JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).data || []) {
      const a = d.attributes || {}, v = state.venues[a.address]; if (!v) continue;
      v.atEnd = { reserve_in_usd: a.reserve_in_usd ?? null, base_token_balance: a.base_token_balance ?? null, quote_token_balance: a.quote_token_balance ?? null, launchpad_details: a.launchpad_details ?? null, pool_created_at: a.pool_created_at ?? null };
      if (v.created == null && a.pool_created_at) v.created = Date.parse(a.pool_created_at) / 1000; }
    state.multiDone = true; state.phase = 'fetch'; save(); writeWindow();
  }
  const w = toUnix + SETTLE - now(); if (w > 0) { console.log(`waiting ${Math.round(w)} s (settle) before fetching the trade lists`); await sleep(w * 1000); }
  const V = Object.values(state.venues).sort((x, y) => (x.address < y.address ? -1 : 1));
  const done = new Set(fs.readdirSync(DIR).filter((f) => f.startsWith('done_')).map((f) => f.slice(5, -5)));
  let vi = 0; const todo = V.filter((v) => !done.has(v.address));
  console.log(`fetching ${todo.length} of ${V.length} venues (${done.size} done before)`);
  for (const v of todo) {
    vi++;
    for (const f of fs.readdirSync(DIR).filter((f) => f.startsWith(`range_${v.address}_`))) fs.unlinkSync(path.join(DIR, f)); // partial venue: start over
    let cursor = null, page = 0, ok = true, rows = 0;
    do {
      const q = `/networks/solana/pools/${v.address}/trades/range?from=${fromUnix}&to=${toUnix}&per_page=300&include_anomalous=true` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
      const r = await C.call(q, { file: `range_${v.address}_${page}.json`, tag: 'trades/range' }); if (!r.ok) { ok = false; break; }
      fs.writeFileSync(path.join(DIR, `range_${v.address}_${page}.json`), JSON.stringify(r.body)); rows += Array.isArray(r.body?.data) ? r.body.data.length : 0;
      cursor = r.body?.meta?.next_cursor || null; page++;
    } while (cursor && page < 200);
    if (ok) fs.writeFileSync(path.join(DIR, `done_${v.address}.json`), JSON.stringify({ pages: page, rows, at: new Date().toISOString() }));
    if (vi % 25 === 0 || vi === todo.length) console.log(`venues ${done.size + vi}/${V.length}  calls ${C.st.n}/${MAX}  rows ${C.st.rows}`);
  }
  state.phase = 'complete'; save();
  const win = writeWindow({ fetch: { completedAt: new Date().toISOString() } });
  console.log(R(JSON.stringify({ complete: true, counts: win.counts, calls: C.st.n, byStatus: C.st.byStatus })));} catch (e) {
  if (state && state.phase !== 'discovery') writeWindow();
  if (e instanceof Stop) console.log('stopped: ' + e.message + '; rerun the same command to resume' + (state.phase === 'discovery' ? ' (discovery can only resume while the window is still live)' : ''));
  else console.log('error: ' + R(e?.stack || e?.message || e));
  console.log(`calls ${C.st.n}, statuses ${JSON.stringify(C.st.byStatus)}`); process.exit(1);
}
