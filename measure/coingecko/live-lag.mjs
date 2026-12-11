// Measures how far behind the chain CoinGecko's on-chain trade data arrives, on two paths at once, for ~20 active pump venues:
//   REST: GET /networks/solana/pools/{address}/trades?include_anomalous=true (latest trades; otherwise default = "last 300 trades from the past 24 hours")
//         polled every --every seconds per pool (https://docs.coingecko.com/reference/pool-trades-contract-address)
//   WS:   wss://stream.coingecko.com/v1, channel OnchainTrade (G2), action set_pools with "solana:<address>"
//         (https://docs.coingecko.com/websocket/onchaintrade; 0.1 credit per response, 100 pools per channel per socket, server ping
//         every 10 s: https://docs.coingecko.com/websocket)
// For every trade: local time it was first seen on each path vs the trade's block time. Block time = a fit of time over slot made
// from the REST rows (block_number, block_timestamp), so a trade seen only on the WebSocket (which carries the slot `bn`, not the
// block time) gets the same clock; delays against block_timestamp + 0.5 s directly are reported too. Local times are corrected by
// the clock offset measured from HTTP Date headers (first response; then refined over every response).
// Counted trades: block time inside [both paths live, end of the run]; the run keeps listening --grace seconds after the end so late
// arrivals still land; a trade not seen on a path by then counts as "not seen on that path".
// Key: env COINGECKO_API_KEY only, header x-cg-pro-api-key only on both paths (Node's WebSocket sends it in the handshake), never in a
// URL, never printed or saved; request and handshake headers are not logged. Hard stop --max-calls (REST) and --max-ws-messages;
// >= 150 ms between REST call starts; stops at the first 401/403/429 (REST) or a WebSocket error/close it cannot recover from.
// Usage: node live-lag.mjs --minutes 30 --every 10 --max-calls N [--pools 20 | --pool-list a,b,..] [--name L1] [--grace 60]
//        [--max-ws-messages 25000] [--dry-run] [--trades-per-min 15] [--root DIR] [--api-base URL] [--ws-url URL]
//   output: <root>/lag-<name>/ (lag-result.json/.md, trades.jsonl, calls.jsonl, ws-log.jsonl); <root>: --root DIR, default
//   $MEASURE_DATA_DIR/coingecko/live (MEASURE_DATA_DIR defaults to measure/data, git-ignored)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRO_BASE, WS_URL, Stop, sleep, getKey, makeClient } from './http-lib.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const MIN = Number(arg('--minutes', '30')), EVERY = Number(arg('--every', '10')), NP = Number(arg('--pools', '20')), GRACE = Number(arg('--grace', '60'));
const MAX = Number(arg('--max-calls', '0')), MAXWS = Number(arg('--max-ws-messages', '25000')), DRY = process.argv.includes('--dry-run');
const NAME = arg('--name', 'L1'), TPM = Number(arg('--trades-per-min', '15'));
const DATA_DIR = path.resolve(process.env.MEASURE_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
const ROOT = arg('--root', path.join(DATA_DIR, 'coingecko', 'live')), BASE = arg('--api-base', PRO_BASE), WSU = arg('--ws-url', WS_URL);
const LIST = arg('--pool-list') ? arg('--pool-list').split(',').filter(Boolean) : null;
if (!(MIN > 0 && MIN <= 120) || !(EVERY >= 1) || !(NP >= 1 && NP <= 100) || !/^[A-Za-z0-9_-]+$/.test(NAME)) { console.error('usage: node live-lag.mjs --minutes 30 --every 10 --max-calls N [--pools 20] (pools <= 100: one socket, one channel)'); process.exit(2); }
const nPools = LIST ? LIST.length : NP;
const polls = Math.ceil((MIN * 60 + GRACE) / EVERY);
const est = { name: NAME, pools: nPools, minutes: MIN, every: EVERY, grace: GRACE,
  restCalls: nPools * polls + (LIST ? 0 : 2), restRatePerMin: Math.round(nPools * 60 / EVERY),
  wsMessagesExpected: Math.round(nPools * TPM * (MIN + GRACE / 60)) + Math.round((MIN * 60 + GRACE) / 10) + 5,
  assumption: `${TPM} trades per minute per pool on the WebSocket (one message per trade), plus a ping message every 10 s if pings are messages`,
  creditsNote: 'REST 1 credit per call (pricing page); WebSocket 0.1 credit per response (websocket page); latest-trades calls are not edge-cached and "may use extra credits" (changelog, amount not stated)' };
est.wsCreditsExpected = Math.round(est.wsMessagesExpected * 0.1);
est.creditsExpected = est.restCalls + est.wsCreditsExpected;
est.suggestedMaxCalls = Math.ceil(est.restCalls * 1.05 / 50) * 50;
if (DRY) { console.log(JSON.stringify({ dryRun: true, network: 'none', ...est }, null, 1)); process.exit(0); }
const KEY = getKey(BASE, WSU.replace(/^ws/, 'http'));
if (!(MAX > 0)) { console.error('give --max-calls N (hard stop for REST calls); suggested: ' + est.suggestedMaxCalls); process.exit(2); }
const DIR = path.join(ROOT, 'lag-' + NAME); fs.mkdirSync(DIR, { recursive: true });
for (const f of ['calls.jsonl', 'ws-log.jsonl', 'trades.jsonl']) if (fs.existsSync(path.join(DIR, f))) fs.renameSync(path.join(DIR, f), path.join(DIR, f + '.' + Date.now() + '.old'));
const C = makeClient({ base: BASE, key: KEY, maxCalls: MAX, logFile: path.join(DIR, 'calls.jsonl') });
const R = C.redact, WSOL = 'So11111111111111111111111111111111111111112';
const wsLog = (o) => fs.appendFileSync(path.join(DIR, 'ws-log.jsonl'), R(JSON.stringify(o)) + '\n');
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const x = (s.length - 1) * p, lo = Math.floor(x), hi = Math.ceil(x); return s[lo] + (s[hi] - s[lo]) * (x - lo); };
const dist = (a) => ({ n: a.length, median: q(a, 0.5), p90: q(a, 0.9), p99: q(a, 0.99), max: a.length ? Math.max(...a) : null, min: a.length ? Math.min(...a) : null });

// ---------- clock offset (server - local), from Date headers: each response bounds it: Date <= server(t1) and server(t0) < Date + 1
const off = { first: null, lo: -Infinity, hi: Infinity, samples: 0 };
function clockSample(r) { if (!r?.date) return; const d = Date.parse(r.date) / 1000; if (!isFinite(d)) return; off.samples++;
  if (off.first == null) off.first = { offsetS: d + 0.5 - (r.t0 + r.t1) / 2000, plusMinusS: 0.5 + (r.t1 - r.t0) / 2000, date: r.date };
  off.lo = Math.max(off.lo, d - r.t1 / 1000); off.hi = Math.min(off.hi, d + 1 - r.t0 / 1000); }
const offset = () => (isFinite(off.lo) && isFinite(off.hi) && off.lo <= off.hi ? (off.lo + off.hi) / 2 : off.first ? off.first.offsetS : 0);

// ---------- trade records, matched across paths by pool | tx | side and the base-token amount
const groups = new Map(); const recs = []; let wsDupes = 0;
function observe(path_, pool, tx, side, amount, info) {
  const g = `${pool}|${tx}|${side}`; let list = groups.get(g); if (!list) groups.set(g, (list = []));
  let r = list.find((x) => Math.abs(x.amount - amount) <= 1e-6 * Math.max(1, Math.abs(amount)) && !x[path_]);
  if (!r) { const same = list.find((x) => Math.abs(x.amount - amount) <= 1e-6 * Math.max(1, Math.abs(amount))); if (same && path_ === 'ws') { wsDupes++; return; }
    r = { pool, tx, side, amount }; list.push(r); recs.push(r); }
  r[path_] = info; Object.assign(r, info.common || {});
}

// ---------- pool selection
async function pickPools() {
  if (LIST) return LIST.map((a) => ({ address: a }));
  const out = new Map();
  for (let page = 1; page <= 2 && out.size < NP; page++) {
    const r = await C.call(`/pools/megafilter?networks=solana&dexes=pump-fun,pumpswap&tx_count_min=20&tx_count_duration=5m&sort=m5_trending&page=${page}`, { tag: 'megafilter' }); clockSample(r);
    if (!r.ok) break; fs.writeFileSync(path.join(DIR, `pick_${page}.json`), JSON.stringify(r.body));
    for (const p of r.body?.data || []) { const rel = p.relationships || {}, dex = rel.dex?.data?.id, b = String(rel.base_token?.data?.id || '').replace('solana_', ''), qt = String(rel.quote_token?.data?.id || '').replace('solana_', '');
      const mint = qt === WSOL ? b : b === WSOL ? qt : null; if ((dex !== 'pump-fun' && dex !== 'pumpswap') || !mint || !mint.endsWith('pump')) continue;
      const m5 = p.attributes?.transactions?.m5 || {}; out.set(p.attributes.address, { address: p.attributes.address, dex, mint, m5: (m5.buys || 0) + (m5.sells || 0) }); }
  }
  return [...out.values()].sort((x, y) => y.m5 - x.m5).slice(0, NP);
}

// ---------- WebSocket
const wsSt = { messages: 0, byKind: {}, trades: 0, connects: 0, closes: [], errors: 0, subscribedAt: null, gaps: [], stopped: null };
let ws = null, finishing = false;
function connectWs(pools) {
  return new Promise((resolve) => {
    wsSt.connects++; const tOpen = Date.now(); let resolved = false; const done = (x) => { if (!resolved) { resolved = true; resolve(x); } };
    try { ws = new WebSocket(WSU, { headers: { 'x-cg-pro-api-key': KEY } }); } catch (e) { wsSt.errors++; wsLog({ at: new Date().toISOString(), event: 'construct error', msg: R(e?.message || e) }); done(false); return; }
    const ident = JSON.stringify({ channel: 'OnchainTrade' });
    ws.onopen = () => { wsLog({ at: new Date().toISOString(), event: 'open', ms: Date.now() - tOpen }); ws.send(JSON.stringify({ command: 'subscribe', identifier: ident })); };
    ws.onmessage = (e) => {
      const tl = Date.now(); wsSt.messages++; let m; try { m = JSON.parse(String(e.data)); } catch { wsSt.byKind.unparsed = (wsSt.byKind.unparsed || 0) + 1; return; }
      if (m && typeof m.message === 'object' && m.message && (m.message.tx || m.message.c)) m = m.message; // ActionCable-style wrapper
      const kind = m.tx ? 'trade' : m.type || (m.code != null ? 'code ' + m.code : 'other'); wsSt.byKind[kind] = (wsSt.byKind[kind] || 0) + 1;
      if (kind !== 'trade' && kind !== 'ping') wsLog({ at: new Date(tl).toISOString(), event: 'message', body: String(e.data).slice(0, 500) });
      if (m.type === 'confirm_subscription') ws.send(JSON.stringify({ command: 'message', identifier: ident, data: JSON.stringify({ 'network_id:pool_addresses': pools.map((p) => 'solana:' + p.address), action: 'set_pools' }) }));
      if (m.code === 2000 && /Subscription successful/i.test(m.message || '')) { if (!wsSt.subscribedAt) wsSt.subscribedAt = tl; done(true); }
      if (m.tx) { wsSt.trades++; const side = m.ty === 'b' ? 'buy' : m.ty === 's' ? 'sell' : String(m.ty);
        observe('ws', m.pa, m.tx, side, Number(m.to), { seen: tl, t: m.t ?? null, common: { slot: Number(m.bn), payer: m.txf } }); }
      if (wsSt.messages >= MAXWS && !wsSt.stopped) { wsSt.stopped = `--max-ws-messages ${MAXWS} reached`; try { ws.close(); } catch { /* closed */ } }
    };
    ws.onerror = (e) => { wsSt.errors++; wsLog({ at: new Date().toISOString(), event: 'error', msg: R(e?.message || e?.error?.message || 'websocket error') }); };
    ws.onclose = (e) => { wsSt.closes.push({ at: new Date().toISOString(), code: e.code, reason: R(String(e.reason || '').slice(0, 200)) }); wsLog({ at: new Date().toISOString(), event: 'close', code: e.code, reason: R(String(e.reason || '').slice(0, 200)) }); done(false);
      if (!finishing && !wsSt.stopped && wsSt.connects < 10) { const t = Date.now(); setTimeout(async () => { const ok = await connectWs(pools); wsSt.gaps.push({ from: new Date(t).toISOString(), to: new Date().toISOString(), resubscribed: ok }); }, 2000); }
      else if (!finishing && !wsSt.stopped) wsSt.stopped = 'too many reconnects'; };
    setTimeout(() => done(false), 15000);
  });
}

// ---------- REST polling
const restSt = { polls: 0, failed: 0, baselineRows: 0, newRows: 0, fullPages: 0, gapRisk: 0 }; const seenIds = new Set(); const lastPollStart = new Map(); const slotTime = [];
async function poll(p, baseline) {
  const t0req = Date.now(); const r = await C.call(`/networks/solana/pools/${p.address}/trades?include_anomalous=true`, { tag: baseline ? 'baseline' : 'poll' }); clockSample(r);
  restSt.polls++; if (!r.ok) { restSt.failed++; return; }
  const d = Array.isArray(r.body?.data) ? r.body.data : [];
  const prev = lastPollStart.get(p.address) ?? null; lastPollStart.set(p.address, r.t0);
  // a full page (300 rows) whose oldest row is newer than the previous poll may have dropped trades in between
  if (d.length >= 300) { restSt.fullPages++; const oldest = Math.min(...d.map((x) => Date.parse(x.attributes?.block_timestamp) / 1000)); if (!baseline && prev != null && oldest > prev / 1000 + offset() - 1) restSt.gapRisk++; }
  for (const x of d) { const a = x.attributes || {}; const id = String(x.id || '').split('_').slice(0, 4).join('_'); if (seenIds.has(id)) continue; seenIds.add(id);
    const bts = Date.parse(a.block_timestamp) / 1000, slot = Number(a.block_number); if (isFinite(bts) && isFinite(slot) && slotTime.length < 200000) slotTime.push([slot, bts + 0.5]);
    if (baseline) { restSt.baselineRows++; continue; } restSt.newRows++;
    const side = a.kind; const base = side === 'buy' ? (a.to_token_address === WSOL ? a.from_token_amount : a.to_token_amount) : (a.from_token_address === WSOL ? a.to_token_amount : a.from_token_amount);
    observe('rest', p.address, a.tx_hash, side, Number(base), { seen: r.t1, prevPollStart: prev, common: { slot, bts, payer: a.tx_from_address, idTail: Number(String(x.id).split('_')[4]) || null } }); }
  void t0req;
}

// ---------- run
const t = { start: null, liveFrom: null, end: null, stop: null };
let pools = [];
try {
  pools = await pickPools();
  if (!pools.length) throw new Error('no active pump venue found');
  console.log(`pools: ${pools.length} (${pools.map((p) => p.address.slice(0, 6) + (p.m5 != null ? ':' + p.m5 : '')).join(' ')})`);
  if (off.first) console.log(`clock offset (server - local) from the first Date header: ${off.first.offsetS.toFixed(2)} s +- ${off.first.plusMinusS.toFixed(2)} s`);
  const wsOk = await connectWs(pools);
  console.log('websocket ' + (wsOk ? 'subscribed' : 'NOT subscribed (REST continues; see ws-log.jsonl)'));
  // baseline: one poll per pool (trades already listed are not "new")
  await Promise.all(pools.map((p) => poll(p, true)));
  t.start = Date.now(); t.liveFrom = Math.max(t.start, wsSt.subscribedAt || 0) + 2000; t.end = t.start + MIN * 60000; t.stop = t.end + GRACE * 1000;
  console.log(`measuring from ${new Date(t.liveFrom).toISOString()} to ${new Date(t.end).toISOString()}, listening until ${new Date(t.stop).toISOString()}`);
  // each pool polled every EVERY s, pools staggered evenly; up to 4 requests in flight (start times still >= 150 ms apart)
  const next = pools.map((p, i) => t.start + (i + 1) * (EVERY * 1000 / pools.length)); let inflight = 0, lastReport = Date.now();
  while (Date.now() < t.stop && !C.st.stopped) {
    let i = 0; for (let k = 1; k < next.length; k++) if (next[k] < next[i]) i = k;
    const w = next[i] - Date.now(); if (w > 0) await sleep(Math.min(w, 1000));
    if (Date.now() < next[i]) continue; if (inflight >= 4) { await sleep(50); continue; }
    next[i] += EVERY * 1000; inflight++; poll(pools[i], false).catch((e) => { if (!(e instanceof Stop)) console.log('poll error: ' + R(e?.message || e)); }).finally(() => inflight--);
    if (Date.now() - lastReport > 60000) { lastReport = Date.now(); console.log(`${new Date().toISOString()} REST calls ${C.st.n}, WS messages ${wsSt.messages} (trades ${wsSt.trades}), trades seen ${recs.length}`); }
  }
  while (inflight > 0) await sleep(50);
} catch (e) { if (e instanceof Stop) console.log('stopped: ' + e.message); else console.log('error: ' + R(e?.message || e)); }
finishing = true; try { ws?.close(); } catch { /* closed */ }

// ---------- analysis
const fit = (() => { // least squares time = a + b * slot over REST rows (block_timestamp + 0.5)
  if (slotTime.length < 10) return null; const n = slotTime.length; let sx = 0, sy = 0; for (const [x, y] of slotTime) { sx += x; sy += y; } const mx = sx / n, my = sy / n; let sxx = 0, sxy = 0;
  for (const [x, y] of slotTime) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); } const b = sxx ? sxy / sxx : 0.4; const a = my - b * mx; const res = slotTime.map(([x, y]) => Math.abs(y - (a + b * x)));
  return { slotSeconds: b, a, mx, n, absResidualMedianS: q(res, 0.5), absResidualP90S: q(res, 0.9) }; })();
const OFF = offset(); const srvT = (localMs) => localMs / 1000 + OFF;
const blockT = (r) => (fit && isFinite(r.slot) ? fit.a + fit.slotSeconds * r.slot : r.bts != null ? r.bts + 0.5 : null);
const win = t.liveFrom ? [srvT(t.liveFrom), srvT(t.end)] : [Infinity, -Infinity];
const countedArr = recs.filter((r) => { const b = blockT(r); return b != null && b >= win[0] && b <= win[1]; });
const dRest = [], dWs = [], dRestTs = [], dWsTs = [], restLower = [], restMinusWs = [], wsStampLag = [], wsTransport = [], idTailLag = [];
let both = 0, restOnly = 0, wsOnly = 0, wsFirst = 0;
const counted = countedArr; const countedSet = new Set(countedArr);
for (const r of counted) { const b = blockT(r);
  if (r.rest) { dRest.push(srvT(r.rest.seen) - b); if (r.bts != null) dRestTs.push(srvT(r.rest.seen) - (r.bts + 0.5)); if (r.rest.prevPollStart != null) restLower.push(Math.max(0, srvT(r.rest.prevPollStart) - b)); if (r.idTail) idTailLag.push(r.idTail - (r.bts ?? b)); }
  if (r.ws) { dWs.push(srvT(r.ws.seen) - b); if (r.bts != null) dWsTs.push(srvT(r.ws.seen) - (r.bts + 0.5)); if (r.ws.t != null) { wsStampLag.push(r.ws.t / 1000 - b); wsTransport.push(srvT(r.ws.seen) - r.ws.t / 1000); } }
  if (r.rest && r.ws) { both++; restMinusWs.push((r.rest.seen - r.ws.seen) / 1000); if (r.ws.seen < r.rest.seen) wsFirst++; } else if (r.rest) restOnly++; else if (r.ws) wsOnly++; }
for (const r of recs) fs.appendFileSync(path.join(DIR, 'trades.jsonl'), JSON.stringify({ pool: r.pool, tx: r.tx, side: r.side, slot: r.slot, bts: r.bts ?? null, restSeen: r.rest?.seen ?? null, wsSeen: r.ws?.seen ?? null, wsT: r.ws?.t ?? null, counted: countedSet.has(r) }) + '\n');
const N = counted.length;
const res = { name: NAME, startedAt: t.start ? new Date(t.start).toISOString() : null, measuredFrom: t.liveFrom ? new Date(t.liveFrom).toISOString() : null, measuredTo: t.end ? new Date(t.end).toISOString() : null, every: EVERY, graceS: GRACE,
  pools: pools.map((p) => p.address), clock: { offsetServerMinusLocalS: OFF, firstDateHeader: off.first, refinedBounds: isFinite(off.lo) ? [off.lo, off.hi] : null, samples: off.samples, note: 'Date headers have 1 s resolution; the refined bounds use every REST response' },
  slotClock: fit, tradesCounted: N, delayS: { rest_firstSeen_vs_slotTime: dist(dRest), ws_firstSeen_vs_slotTime: dist(dWs), rest_vs_blockTimestamp: dist(dRestTs), ws_vs_blockTimestamp: dist(dWsTs),
    rest_availableNoLaterThan_lowerBound: dist(restLower), rest_minus_ws_sameTrade: dist(restMinusWs), ws_field_t_minus_slotTime: dist(wsStampLag), ws_receive_minus_field_t: dist(wsTransport), rest_idLastField_minus_blockTimestamp: dist(idTailLag) },
  coverage: { both, restOnly, wsOnly, shareRestOnly: N ? restOnly / N : null, shareWsOnly: N ? wsOnly / N : null, wsFirstShareOfBoth: both ? wsFirst / both : null, wsDuplicates: wsDupes },
  usage: { restCalls: C.st.n, restByStatus: C.st.byStatus, restPolls: restSt, ws: { ...wsSt, subscribedAt: wsSt.subscribedAt ? new Date(wsSt.subscribedAt).toISOString() : null }, creditsApprox: C.st.n + wsSt.messages * 0.1, creditsNote: 'REST 1/call; WS 0.1 per message received (pings included if CoinGecko counts them; not documented)' } };
fs.writeFileSync(path.join(DIR, 'lag-result.json'), R(JSON.stringify(res, null, 1)));
const f = (x, d = 2) => (x == null ? '–' : x.toFixed(d)), pc = (x) => (x == null ? '–' : (x * 100).toFixed(1) + '%');
const row = (k, label) => { const x = res.delayS[k]; return `| ${label} | ${x.n} | ${f(x.median)} | ${f(x.p90)} | ${f(x.p99)} | ${f(x.max)} |`; };
const L = [`### CoinGecko delay: ${NAME} (${pools.length} pools, ${MIN} min, REST every ${EVERY} s)`, '',
  `Measured: ${res.measuredFrom} – ${res.measuredTo}; trades counted ${N}. Clock offset (server − local): ${f(OFF, 2)} s (first Date header ${off.first ? f(off.first.offsetS) + ' ± ' + f(off.first.plusMinusS) : '–'} s; range narrowed by ${off.samples} responses ${isFinite(off.lo) ? f(off.lo) + ' … ' + f(off.hi) : '–'}).`,
  `Slot clock (from REST rows): ${fit ? f(fit.slotSeconds, 4) + ' s/slot, residual median ' + f(fit.absResidualMedianS) + ' s, p90 ' + f(fit.absResidualP90S) + ' s, ' + fit.n + ' rows' : 'not enough rows'}.`, '',
  '| measure (seconds) | n | median | p90 | p99 | max |', '|---|---|---|---|---|---|',
  row('rest_firstSeen_vs_slotTime', 'REST first seen − block time'), row('ws_firstSeen_vs_slotTime', 'WS first seen − block time'),
  row('rest_availableNoLaterThan_lowerBound', 'REST lower bound (previous poll − block time)'), row('rest_minus_ws_sameTrade', 'same trade: REST − WS'),
  row('ws_field_t_minus_slotTime', 'WS `t` field − block time'), row('ws_receive_minus_field_t', 'WS receive − `t` field'),
  row('rest_vs_blockTimestamp', 'REST − (block_timestamp + 0.5)'), row('ws_vs_blockTimestamp', 'WS − (block_timestamp + 0.5)'), row('rest_idLastField_minus_blockTimestamp', 'REST `id` last field − block_timestamp'), '',
  `Coverage: on both paths ${both}, REST only ${restOnly} (${pc(res.coverage.shareRestOnly)}), WS only ${wsOnly} (${pc(res.coverage.shareWsOnly)}); WS first among trades seen on both: ${pc(res.coverage.wsFirstShareOfBoth)}; WS duplicates ${wsDupes}.`,
  `Usage: REST calls ${C.st.n} (${JSON.stringify(C.st.byStatus)}), full 300-row pages ${restSt.fullPages}, polls that may have missed trades in between ${restSt.gapRisk}; WS messages ${wsSt.messages} (${JSON.stringify(wsSt.byKind)}), connections ${wsSt.connects}, disconnects ${wsSt.closes.length}; approx. credits ${f(res.usage.creditsApprox, 1)}.`,
  'REST delay includes the polling interval (on average +' + f(EVERY / 2, 1) + ' s); the "lower bound" row is the earliest moment the trade could have entered the list.'];
fs.writeFileSync(path.join(DIR, 'lag-result.md'), R(L.join('\n')) + '\n');
console.log(R(L.join('\n')));
process.exit(0);
