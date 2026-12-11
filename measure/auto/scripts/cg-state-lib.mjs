// Shared by cg-replay.mjs and cg-prior.mjs (no network): CoinGecko /trades rows of one venue -> post-trade state (S SOL, T tokens)
// per row, as described at the top of cg-replay.mjs. Moved here unchanged from cg-replay.mjs (8 Dec 2026); the only edit is that
// the window (slot range a..b, fromUnix, SOL price in USD) is a parameter W instead of the module-level chain.json object C.
export const AGENT_PAYER = 'Gygj9QQby4j2jryqyqBHvLP7ctv2SaANgh4sCb69BUpA', WSOL = 'So11111111111111111111111111111111111111112';
export const KP = 30 * 1.073e9, SLOT_S = 770 / 3599;
export const lastLE = (arr, L) => { let lo = 0, hi = arr.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= L) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
export const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

function finishCg(v, R, S, T, method, created, pairs, W) {
  const n = R.length, st = { method, rows: R, slots: Int32Array.from(R.map((r) => r.slot)), S, T, pairs };
  st.trades = R.map((r, i) => ({ slot: r.slot, isBuy: r.buy, priceAfter: S[i] / T[i] }));
  st.buyIdx = []; for (let i = 0; i < n; i++) if (R[i].buy) st.buyIdx.push(i);
  st.anchors = []; for (let i = 0; i < n; i++) { const r = R[i]; if (r.buy && !r.agent && (method.startsWith('average') || S[i] >= 0.001)) st.anchors.push({ i, slot: r.slot, sig: r.sig, sol: r.sol, X: Math.max(r.sol, 0.001), mcapF: (S, T) => (S / T) * 1e9 * W.solUsd, ts: r.ts }); }
  st.reserveSol = (i) => (method.startsWith('average') ? 1e6 : S[i]);
  st.age = (s, Rr, a) => { if (v.type !== 'curve' || created == null || created < W.fromUnix) return undefined; const youngI = a.ts - created <= 600 && a.ts >= created; return youngI && (Rr === s || a.ts + (Rr - s) * SLOT_S - created <= 600) ? 0 : 1e9; };
  return st;
}
// price-only path: spot = the row's average execution price; the own amount's price impact is ignored (S huge)
function priceOnly(v, R, p, method) { const n = R.length, S = new Float64Array(n).fill(1e12), T = Float64Array.from(p, (x) => 1e12 / x); return { R, S, T, method }; }

// v: { type: 'curve'|'pool', ... }; raw: CoinGecko trade rows (data[] items); created: pool_created_at (unix s) or null;
// W: { a, b, fromUnix, solUsd }; opt: { DP_MIN, SPAN_MAX }
export function cgVenue(v, raw, created, W, opt = {}) {
  const DP_MIN = opt.DP_MIN ?? 0.005, SPAN_MAX = opt.SPAN_MAX ?? 400;
  let R = raw.map((d, k) => { const a = d.attributes, buy = a.kind === 'buy'; const idp = String(d.id || '').split('_');
    return { k, slot: Number(a.block_number), ts: Date.parse(a.block_timestamp) / 1000, sig: a.tx_hash, buy, agent: a.tx_from_address === AGENT_PAYER,
      sol: Number(buy ? a.from_token_amount : a.to_token_amount), tok: Number(buy ? a.to_token_amount : a.from_token_amount), sub: Number(idp[3] ?? 0) }; })
    .filter((r) => r.slot >= W.a && r.slot <= W.b && r.sol > 0 && r.tok > 0);
  if (R.length && R[0].slot > R[R.length - 1].slot) R.reverse().forEach((r, k) => (r.k = k)); // list is newest first
  R.sort((x, y) => x.slot - y.slot || (x.sig === y.sig ? x.sub - y.sub : x.k - y.k));
  const n = R.length; if (!n) return null;
  const p = R.map((r) => r.sol / r.tok), sg = R.map((r) => (r.buy ? 1 : -1));
  const Ccum = new Float64Array(n); let c = 0; for (let i = 0; i < n; i++) { c += sg[i] * R[i].tok; Ccum[i] = c; }
  const Tstar = []; // pair estimates of the token reserve before the first row (T* in T1_i = T* - C_i)
  for (let i = 0; i + 1 < n; i++) { if (R[i].agent) continue; let net = sg[i] * R[i].sol;
    for (let j = i + 1; j < n && j <= i + SPAN_MAX; j++) { if (R[j].agent) break; const dp = p[i] - p[j];
      if (Math.abs(dp) / p[i] >= DP_MIN) { const ts = (p[i] * Ccum[i] - p[j] * Ccum[j] - net) / dp; if (ts > Ccum[i] && ts > Ccum[j]) Tstar.push([i, ts]); break; }
      net += sg[j] * R[j].sol; } }
  const S = new Float64Array(n), T = new Float64Array(n); let method;
  const mayhem = v.type === 'curve' && R.some((r) => r.agent);
  if (v.type === 'curve' && !mayhem) { method = 'closed form, protocol k';
    for (let i = 0; i < n; i++) { const r = R[i], rt = Math.sqrt(r.sol * r.sol + 4 * p[i] * KP); S[i] = r.buy ? (r.sol + rt) / 2 : (-r.sol + rt) / 2; T[i] = KP / S[i]; } }
  else if (mayhem) { method = 'token tracking (mayhem)'; const Ts = med(Tstar.map((x) => x[1]));
    if (Ts == null) { const o = priceOnly(v, R, p, 'average-price path (mayhem, no usable pair)'); return finishCg(v, o.R, o.S, o.T, o.method, created, 0, W); }
    for (let i = 0; i < n; i++) { T[i] = Ts - Ccum[i]; }
    for (let i = 0; i < n; i++) { const r = R[i];
      if (!r.agent) S[i] = p[i] * T[i] + sg[i] * r.sol; // S0 = p*T1, S1 = S0 +- sol
      else if (i + 1 < n && !R[i + 1].agent) S[i] = p[i + 1] * T[i + 1];
      else if (i + 1 < n) S[i] = p[i + 1] * T[i]; // next is an agent trade too: it executes at about this row's post-trade spot
      else S[i] = p[i] * T[i]; } }
  else { method = 'closed form, effective k from row pairs'; const ks = Tstar.map(([i, ts]) => { const T1 = ts - Ccum[i], S0 = p[i] * T1, T0 = T1 + sg[i] * R[i].tok; return S0 * T0; }).filter((x) => x > 0);
    const ke = med(ks); if (ke == null) { const o = priceOnly(v, R, p, 'average-price path (pool, no usable pair)'); return finishCg(v, o.R, o.S, o.T, o.method, created, 0, W); }
    for (let i = 0; i < n; i++) { const r = R[i], rt = Math.sqrt(r.sol * r.sol + 4 * p[i] * ke); S[i] = r.buy ? (r.sol + rt) / 2 : (-r.sol + rt) / 2; T[i] = ke / S[i]; } }
  return finishCg(v, R, S, T, method, created, Tstar.length, W);
}

// ---------- window folders without chain data (cg-live-window.mjs output, the probe folder, a cg/kasim/<W> folder read-only)
import fs from 'node:fs';
import path from 'node:path';
const isSolMint = (x) => x === WSOL;
// Reads the venue list of a folder: window.json (live tool), else chain.json (November prep), else venues.json (probe).
export function readWindowMeta(dir) {
  for (const f of ['window.json', 'chain.json', 'venues.json']) {
    const p = path.join(dir, f); if (!fs.existsSync(p)) continue;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const venues = (j.venues || []).map((v) => ({ address: v.address, type: v.type, mint: v.mint, dex: v.dex ?? (v.type === 'curve' ? 'pump-fun' : 'pumpswap'), created: v.created ?? null }));
    return { source: f, name: j.name || j.window || path.basename(dir), fromUnix: j.fromUnix, toUnix: j.toUnix, solUsd: j.solUsd ?? null, a: j.a ?? null, b: j.b ?? null, venues };
  }
  throw new Error('no window.json / chain.json / venues.json in ' + dir);
}
export function readRangeRows(dir, address) {
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(`range_${address}_`)).sort((x, y) => Number(x.split('_').pop().split('.')[0]) - Number(y.split('_').pop().split('.')[0]));
  if (!files.length) return null;
  return files.flatMap((f) => { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return Array.isArray(j.data) ? j.data : []; });
}
// pool_created_at from pools_*.json / pool_*.json (pools/multi or single pool bodies) and from window.json venues
export function readCreated(dir, venues) {
  const created = new Map();
  for (const v of venues || []) if (v.created != null) created.set(v.address, v.created);
  for (const f of fs.readdirSync(dir).filter((f) => /^pools?_.*\.json$/.test(f))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); for (const d of [].concat(j.data || [])) if (d?.attributes?.address && d.attributes.pool_created_at) created.set(d.attributes.address, Date.parse(d.attributes.pool_created_at) / 1000);
  }
  return created;
}
// Loads every usable venue of a chain-less folder: rows, slot range a..b from the rows (first / last block inside fromUnix..toUnix),
// SOL price (median of the rows' SOL leg in USD) unless the meta has one. If the folder has done_<address>.json markers, only those
// venues are used (a venue without its marker may be half fetched). Rows whose SOL side is not wrapped SOL are dropped (curves or
// pools quoted in another coin are out of scope).
export function loadNoChainWindow(dir, opt = {}) {
  const meta = readWindowMeta(dir);
  const files = fs.readdirSync(dir);
  const done = new Set(files.filter((f) => /^done_.+\.json$/.test(f)).map((f) => f.slice(5, -5)));
  const created = readCreated(dir, meta.venues);
  const out = [], skipped = { noRows: 0, notDone: 0, notSolQuoted: 0 };
  let a = Infinity, b = -Infinity; const solUsd = [];
  for (const v of meta.venues) {
    if (done.size && !done.has(v.address)) { skipped.notDone++; continue; }
    const raw = readRangeRows(dir, v.address); if (!raw || !raw.length) { skipped.noRows++; continue; }
    const rows = raw.filter((d) => { const x = d.attributes; return x && (x.kind === 'buy' ? isSolMint(x.from_token_address) : isSolMint(x.to_token_address)); });
    if (!rows.length) { skipped.notSolQuoted++; continue; }
    for (const d of rows) { const x = d.attributes, ts = Date.parse(x.block_timestamp) / 1000, s = Number(x.block_number);
      if (meta.fromUnix != null && (ts < meta.fromUnix || ts > meta.toUnix)) continue; if (s < a) a = s; if (s > b) b = s;
      const u = Number(x.kind === 'buy' ? x.price_from_in_usd : x.price_to_in_usd); if (u > 0 && solUsd.length < 200000) solUsd.push(u); }
    out.push({ ...v, raw: rows, mayhem: v.type === 'curve' && rows.some((d) => d.attributes.tx_from_address === AGENT_PAYER) });
  }
  if (meta.a != null && opt.useMetaSlots) { a = meta.a; b = meta.b; }
  const W = { name: meta.name, a, b, fromUnix: meta.fromUnix, toUnix: meta.toUnix, solUsd: meta.solUsd ?? med(solUsd), solUsdFrom: meta.solUsd != null ? meta.source : 'median of row SOL legs', metaSource: meta.source, doneMarkers: done.size };
  return { W, venues: out, created, skipped, listed: meta.venues.length };
}
