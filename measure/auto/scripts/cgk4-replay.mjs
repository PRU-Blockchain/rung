// cgk4-replay.mjs = cgk3-replay.mjs with the product's suggested cap instead of a flat 50% (10 Dec 2026). CGK4_CAP=fixed50 gives cgk3 back.
// Rebuilds the headline table (AutoM-75, last rung x1.5, pump-only prior, fresh reference, user cap 50% against the seen price,
// D = 0 and D = 20; comparator = market-cap table single try at the same D) from CoinGecko rows alone, and the same numbers from
// the chain data, side by side. No network. The ladder comes from the rule library (service/src/rule/ in this repository).
// (The "user cap 50%" above is the cgk3 setting; this copy replaces it with the suggested cap, see `capUse` below.)
//
// Repository copy (measure/auto/scripts/): only import paths and data folders were changed; the computation is as run.
// Data folders are read from MEASURE_DATA_DIR (default measure/data, as in measure/lib/config.mjs); see measure/auto/README.md.
// Run with tsx available (the rule library is TypeScript), e.g. from service/ after `npm ci`:
//   cd service && node --max-old-space-size=8192 --import tsx ../measure/auto/scripts/cgk4-replay.mjs --window W3 [--rows DIR] [--synthetic N] [--chain-only] [--tag NAME]
//   --rows DIR      folder with range_<address>_<page>.json (+ optional pools_*.json / pool_<address>.json); default cg/kasim/<W>
//   --synthetic N   build rows from the chain trades of N venues instead (a test of the pipeline; net SOL, 6-decimal tokens)
//   --chain-only    skip CoinGecko; chain table for every real-user anchor (to check against olcu-tur2-tablolar.md, Ek 17)
// Added 8 Dec 2026:
//   --dir DIR       NO-CHAIN mode: CoinGecko rows only, no chain.json needed. DIR holds range_<address>_<page>.json and a venue list
//                   (window.json from cg-live-window.mjs; or chain.json / venues.json, of which only the venue list and the window
//                   times are read). Slot range = first..last block of the rows inside the window; SOL price = median of the rows'
//                   SOL legs in USD unless window.json has one. If DIR has done_<address>.json markers only those venues are used.
//                   Table split: all / curve / curve, standard / curve, mayhem / pool.
//   --prior F[,F2]  use these prior tables (rule-library format, e.g. from cg-prior.mjs) instead of the chain priors of the other
//                   November windows; refused when a table was trained on the tested window (override: --allow-same-window).
//                   Without --prior, --dir mode uses the chain priors W1/W2/W3 except the tested window's.
//   --out DIR       where replay-<tag>.json/.md go (default: the window folder)
//
// Price path from CoinGecko rows (SOL per token, tokens in UI units): see cg-state-lib.mjs (moved there unchanged)
//   standard curve  : closed form with the protocol constant k = 30 SOL x 1.073e9 tokens (row SOL = net, measured 1.000)
//   mayhem curve    : the agent's trades break constant product, so the virtual token reserve is tracked instead:
//                     T1_i = T* - C_i (C = cumulative tokens out); a normal trade obeys S0 = p_avg * T1 exactly, S1 = S0 +- sol;
//                     T* = median over consecutive normal-normal pairs of (p_i C_i - p_j C_j - sigma_i sol_i) / (p_i - p_j);
//                     after an agent trade the state is the next normal trade's pre-state (p_next * T1_next), else p_avg * T1
//   pool            : effective constant product (vault + virtual quote amount): the same pair equation gives T1 and S0 = p*T1 for
//                     each pair, k_i = S0 * T0; k_e = median of k_i; every row then by the closed form with k_e
// Anchors: CoinGecko = listed buys whose tx_from_address is not the mayhem agent's fee payer (Gygj9Q...); chain = real-user anchors.
import fs from 'node:fs';
import path from 'node:path';
// ---- (inherited header of cgk-replay.mjs; --kmode is gone in this v2 copy, see the cgk2 block below)
// ---- cgk audit copy (10 Dec 2026). Identical to cg-replay.mjs except:
//   --kmode rowpair    (default) published method; must reproduce the published tables
//   --kmode chain      November: every pool's k = median over the window's chain swaps of (vault quote S1 + V) x vault base T1, with V =
//                      virtual_quote_reserves read from the Pool account (havuz-k-rpc.json); fallback V = poolV (chain buys); if neither,
//                      the row-pair k is kept and counted in out.kSource
//   --kmode ref        --dir (no-chain) mode: k = (composition quote balance + V) x composition base balance (window.json atEnd + RPC V)
//   --kmode drop-pools pools are left out (curves only; needs no k)
//   output goes to --out (default <MEASURE_DATA_DIR>/cgk4/<window>), never to the published window folder.
import { fileURLToPath } from 'node:url';
import { ladderFor } from '../../../service/src/rule/index.ts';
import { loadNoChainWindow, readRangeRows, AGENT_PAYER, WSOL, KP, SLOT_S, lastLE, med } from './cg-state-lib.mjs';
import { cgVenue as cgVenueLib } from './cgk3-lib.mjs';
import { DATA_DIR } from '../../lib/config.mjs';
// ---- cgk3 (final, 10 Dec 2026): copy of cgk2-replay.mjs; adds intra-slot ordering from CoinGecko rows (cgk3-lib.mjs orderSlots)
//   for standard curves and v2 pools, on by default (--no-order to switch off). Order outcomes in out.orderStats.
// ---- cgk2 "v2" (10 Dec 2026): copy of cgk-replay.mjs; the only mode is v2:
//   curves: CoinGecko rows alone (unchanged). Pools: CoinGecko rows + reference k + fee model (cgk2-lib.mjs poolStateV2).
//   reference k: November = median over the window's chain swaps of (vault quote + V) x vault base; --dir mode = (composition quote
//   + V) x composition base (window.json atEnd). V and the pool flags from one read of the Pool account (havuz-k-rpc.json,
//   cg-replay-v2-rpc.json). Pools without k (no Pool account, quote not WSOL, no composition) and mayhem pools (fee model not
//   valid, cgk2-validate.mjs) are LEFT OUT and counted in out.leftOut, chain side included, so chain and CoinGecko cover the same
//   venues. The chain's pool reserves include V read from the Pool account (fallback: V from chain buys).
//   --exclude ADDR[,ADDR]  leave these venues out too (counted as 'excluded by option').
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const KMODE = 'v2';
const RPCJ = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'cg', 'havuz-k-rpc.json'), 'utf8'));
const RPC2 = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'cg', 'cg-replay-v2-rpc.json'), 'utf8'));
const EXCL = new Set((arg('--exclude', '') || '').split(',').filter(Boolean));
const kSource = {}, leftOut = {};
const NODIR = arg('--dir');
const NOCHAIN = !!NODIR;
let WID = arg('--window');
if (!NOCHAIN && !['W1', 'W2', 'W3'].includes(WID)) { console.error('need --window W1|W2|W3, or --dir DIR for the no-chain mode'); process.exit(2); }
const BASE = NOCHAIN ? NODIR : path.join(DATA_DIR, 'cg', 'kasim', WID);
const ROWS = arg('--rows', BASE), SYN = Number(arg('--synthetic', '0')), CHAIN_ONLY = process.argv.includes('--chain-only');
if (NOCHAIN && (SYN || CHAIN_ONLY || arg('--rows'))) { console.error('--dir (no-chain mode) cannot be combined with --rows, --synthetic or --chain-only'); process.exit(2); }
const PRIOR_FILES = arg('--prior') ? arg('--prior').split(',') : null;
const DS = (arg('--d', '0,20')).split(',').map(Number);
const DP_MIN = Number(arg('--dp-min', '0.005')), SPAN_MAX = Number(arg('--span-max', '400'));
const CAP50 = 0.5, PRIOR_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../service/src/rule/prior');
// window: chain.json (November) or the rows themselves (no-chain mode)
let C, NC = null;
if (NOCHAIN) { NC = loadNoChainWindow(NODIR); WID = arg('--window', NC.W.name); C = { ...NC.W, venues: NC.venues };
  if (!isFinite(C.a) || !(C.solUsd > 0)) { console.error('no usable rows in ' + NODIR); process.exit(2); } }
else C = JSON.parse(fs.readFileSync(path.join(BASE, 'chain.json'), 'utf8'));
const TAG = arg('--tag', 'v2-final');
const OUT = arg('--out', path.join(DATA_DIR, 'cgk4', WID)); if (path.resolve(OUT) === path.resolve(BASE)) { console.error('refusing to write into the published folder'); process.exit(2); } fs.mkdirSync(OUT, { recursive: true });
// pool k for --kmode chain / ref (SOL x UI tokens)
const metaAtEnd = NOCHAIN && fs.existsSync(path.join(NODIR, 'window.json')) ? new Map(JSON.parse(fs.readFileSync(path.join(NODIR, 'window.json'), 'utf8')).venues.map((x) => [x.address, x.atEnd])) : new Map();
// v2 pool options, or { skip: reason }
function kOpt(v) {
  if (EXCL.has(v.address)) return { skip: 'excluded by option' };
  if (v.type !== 'pool') return {};
  const p = RPCJ.pools[v.address], p2 = RPC2.pools[v.address];
  if (p?.status !== 'ok' || p2?.status !== 'ok') return { skip: 'no Pool account' };
  if (p.quoteMint !== WSOL) return { skip: 'quote not WSOL' };
  if (p2.isMayhemMode) return { skip: 'mayhem pool (fee model not valid)' };
  const Vr = Number(p.virtualQuoteReserves); let k;
  if (!NOCHAIN) { const t = v.tr, ks = []; for (let i = 0; i < t.slot.length; i++) if (t.buy[i] >= 0 && t.T1[i] > 0) ks.push((t.S1[i] + Vr) / 1e9 * t.T1[i] / 1e6); k = med(ks); if (!(k > 0)) return { skip: 'no chain swaps' }; }
  else { const e = metaAtEnd.get(v.address); const Q = Number(e?.quote_token_balance), B = Number(e?.base_token_balance); if (!(Q >= 0) || !(B > 0)) return { skip: 'no composition' }; k = (Q + Vr / 1e9) * B; }
  kSource[NOCHAIN ? 'composition + Pool V' : 'chain vault + Pool V'] = (kSource[NOCHAIN ? 'composition + Pool V' : 'chain vault + Pool V'] || 0) + 1;
  return { feeModel: { k, cfg: RPC2.ammFeeConfig, canonical: p2.canonical } };
}
// priors: the window a table was trained on = its "window" field (cg-prior.mjs) or the first word of trainedOn (rule library)
const priorWindow = (j) => j.window ?? String(j.trainedOn || '').split(' ')[0];
let TRAINS, PRIOR;
if (PRIOR_FILES) {
  PRIOR = {}; for (const f of PRIOR_FILES) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); const w = priorWindow(j);
    if (w === WID && !process.argv.includes('--allow-same-window')) { console.error(`prior ${f} was trained on ${w}, the window under test; use a prior from another window (or --allow-same-window)`); process.exit(2); }
    PRIOR[(j.source === 'coingecko' ? 'cg:' : '') + w] = j; }
  TRAINS = Object.keys(PRIOR);
} else {
  TRAINS = ['W1', 'W2', 'W3'].filter((t) => t !== WID);
  PRIOR = Object.fromEntries(TRAINS.map((t) => [t, JSON.parse(fs.readFileSync(path.join(PRIOR_DIR, `prior-pump-${t}.json`), 'utf8'))]));
}
const mcapTol = (m) => (m < 1e6 ? 0.30 : m < 10e6 ? 0.095 : m < 50e6 ? 0.055 : 0.025);
const btOf = (s) => { const i = s - C.a; for (let d = 0; d < 300; d++) { const x = C.slotBt[i - d]; if (x != null) return x; } return null; };

// ---------- chain venues: states in raw units (lamports, raw tokens; pools = vault balances, as the backtest)
// pool's virtual quote amount V implied by its chain buys (V = dS*T1/dT - S0, median; report F1); 0 for curves
function poolV(v) { if (v.type !== 'pool') return 0; const t = v.tr, a = []; for (let i = 0; i < t.slot.length; i++) if (t.buy[i] === 1 && t.dS[i] > 0 && t.dT[i] > 0) a.push(t.dS[i] * t.T1[i] / t.dT[i] - (t.S1[i] - t.dS[i])); return med(a) ?? 0; }
function chainVenueEff(v) { const st = chainVenue(v), pr = RPCJ.pools[v.address], V = pr?.status === 'ok' && pr.quoteMint === WSOL ? Number(pr.virtualQuoteReserves) : poolV(v); if (!V) return st; st.S = Float64Array.from(st.S, (x) => x + V); st.trades = st.trades.map((x, i) => ({ ...x, priceAfter: st.S[i] / st.T[i] })); st.reserveSol = (i) => st.S[i] / 1e9; st.V = V; return st; }
function chainVenue(v) {
  const t = v.tr, n = t.slot.length, st = { slots: Int32Array.from(t.slot), S: Float64Array.from(t.S1), T: Float64Array.from(t.T1) };
  st.trades = t.slot.map((s, i) => ({ slot: s, isBuy: t.buy[i] === 1 && t.dS[i] > 0, priceAfter: t.S1[i] / t.T1[i] }));
  st.buyIdx = []; for (let i = 0; i < n; i++) if (st.trades[i].isBuy) st.buyIdx.push(i);
  st.anchors = []; for (let i = 0; i < n; i++) if (t.anchor[i]) st.anchors.push({ i, slot: t.slot[i], sig: t.sig[i], sol: t.dS[i] / 1e9, X: Math.max(t.dS[i], 1e6), unit: 1e9, mcapF: (S, T) => (S / 1e9) / (T / 1e6) * 1e9 * C.solUsd });
  st.reserveSol = (i) => st.S[i] / 1e9;
  st.age = (s, Rr) => { if (v.type !== 'curve' || v.create == null || v.create < C.a) return undefined; const youngI = s >= v.create && btOf(s) - btOf(v.create) <= 600; return youngI && (Rr === s || (Rr - v.create) * SLOT_S <= 600) ? 0 : 1e9; };
  return st;
}
// ---------- CoinGecko rows -> venue states
function readRows(v) {
  if (NOCHAIN) return v.raw;
  if (SYN) return synthRows(v);
  return readRangeRows(ROWS, v.address);
}
function synthRows(v) {
  const t = v.tr, out = [];
  for (let i = t.slot.length - 1; i >= 0; i--) { if (t.buy[i] < 0 || !(t.dS[i] > 0 && t.dT[i] > 0)) continue;
    if (v.type === 'pool' && i > 0 && (t.buy[i] === 1) !== (t.S1[i] > t.S1[i - 1])) continue; // deposit / withdraw, not a swap
    const buy =t.buy[i] === 1, sol = t.dS[i] / 1e9, tok = t.dT[i] / 1e6, p = sol / tok;
    out.push({ id: `solana_${t.slot[i]}_${t.sig[i]}_${t.idx[i]}_0`, attributes: { block_number: t.slot[i], block_timestamp: new Date((btOf(t.slot[i]) || 0) * 1000).toISOString(), tx_hash: t.sig[i], tx_from_address: t.agent[i] ? AGENT_PAYER : 'user',
      kind: buy ? 'buy' : 'sell', from_token_address: buy ? WSOL : v.mint, to_token_address: buy ? v.mint : WSOL, from_token_amount: String(buy ? sol : tok), to_token_amount: String(buy ? tok : sol),
      price_to_in_currency_token: String(buy ? p : 1), price_from_in_currency_token: String(buy ? 1 : p), is_anomalous: false } }); }
  return out;
}
const ORACLE = process.argv.includes('--oracle-order'); // diagnosis: within-slot order of CoinGecko rows taken from the chain
const ORDER = !process.argv.includes('--no-order');
const orderStats = { multiSlots: 0, full: 0, lastOnly: 0, fallback: 0, fallbackWhy: {} };
const cgVenue = (v, raw, created) => { const st = cgVenueLib(v, raw, created, C, { DP_MIN, SPAN_MAX, ...kOpt(v), order: ORDER, ...(ORACLE && !NOCHAIN ? { orderOf: new Map(v.tr.sig.map((s, i) => [s, v.tr.idx[i]])) } : {}) });
  if (st?.orderStats) { const o = st.orderStats, t = (orderStats[v.type] ||= { multiSlots: 0, full: 0, lastOnly: 0, fallback: 0, fallbackWhy: {} });
    for (const x of [orderStats, t]) { x.multiSlots += o.multiSlots; x.full += o.full; x.lastOnly += o.lastOnly; x.fallback += o.fallback; for (const [w, c] of Object.entries(o.fallbackWhy)) x.fallbackWhy[w] = (x.fallbackWhy[w] || 0) + c; } }
  return st; };
// ---------- one anchor under the fresh-reference model (olcu-ek20.mjs runModel 'fresh', variant b = rule library default)
function evalAnchor(v, st, a, D, prior) {
  const s = a.slot, Rr = s + D; if (Rr + 11 > C.b) return null;
  const ix = (L) => lastLE(st.slots, L), eff = (i) => (st.S[i] + a.X) / st.T[i];
  const iR = ix(Rr); if (iR < 0) return null;
  const Pseen = eff(a.i), Pref = eff(iR), Pland = [0, 1, 2].map((j) => eff(ix(Rr + 3 + 4 * j)));
  // trades for the rule: chronological up to the end of slot Rr; start ~130 buys back (the rule uses at most 100 visible buys per rung)
  const bpos = lastLE(st.buySlots || (st.buySlots = Int32Array.from(st.buyIdx, (x) => st.slots[x])), Rr); const from = bpos > 130 ? st.buyIdx[bpos - 130] : 0;
  const ladR = ladderFor({ venue: v.type, quoteSlot: Rr, trades: st.trades.slice(from, iR + 1), reserveSol: st.reserveSol(iR), ageSeconds: st.age(s, Rr, a), amountSol: a.sol, prior }); const lad = ladR.rungs;
  // cgk4: the suggested cap of the product (service/src/ladder/cap.ts): young curve 50%, else twice the last level within 15%..30%
  if (typeof ladR.kind !== 'string') throw new Error('ladderFor gave no kind');
  const capUse = process.env.CGK4_CAP === 'fixed50' ? CAP50 : ladR.kind === 'young-fixed' ? 0.5 : Math.min(0.30, Math.max(0.15, 2 * lad[2]));
  const capLim = Pseen * (1 + capUse);
  let auto = { f: 0 };
  for (let j = 0; j < 3; j++) { const lim = Math.min(Pref * (1 + lad[j]), capLim); if (Pland[j] <= lim) { auto = { f: 1, k: j + 1, own: Math.max(0, (lim - Math.max(Pland[j], Pref)) / Pref) * a.sol }; break; } }
  const mlim = Pseen * (1 + mcapTol(a.mcapF(st.S[a.i], st.T[a.i])));
  const mc = Pland[0] <= mlim ? { f: 1, own: (mlim - Math.max(Pland[0], Pseen)) / Pseen * a.sol } : { f: 0 };
  return { auto, mc, L: lad };
}
const cell = () => ({ n: 0, f: 0, f1: 0, own: 0, mf: 0, mown: 0 });
const addC = (c, r) => { c.n++; if (r.auto.f) { c.f++; if (r.auto.k === 1) c.f1++; c.own += r.auto.own; } if (r.mc.f) { c.mf++; c.mown += r.mc.own; } };
const fin = (c) => ({ n: c.n, fill3: c.n ? c.f / c.n : null, fill1: c.n ? c.f1 / c.n : null, ownSol: c.own, mcapFill: c.n ? c.mf / c.n : null, mcapSol: c.mown, dFill: c.n ? (c.f - c.mf) / c.n : null, solRatio: c.mown ? c.own / c.mown : null });

// ---------- created times (pools/multi or single pool files)
let created = new Map();
if (NOCHAIN) created = NC.created;
else if (!CHAIN_ONLY && !SYN && fs.existsSync(ROWS)) for (const f of fs.readdirSync(ROWS).filter((f) => /^pools?_.*\.json$/.test(f))) {
  const j = JSON.parse(fs.readFileSync(path.join(ROWS, f), 'utf8')); for (const d of [].concat(j.data || [])) if (d?.attributes?.address) created.set(d.attributes.address, Date.parse(d.attributes.pool_created_at) / 1000);
}
if (SYN) for (const v of C.venues) if (v.create != null) created.set(v.address, btOf(v.create));
// ---------- venues to use
let VEN = C.venues;
if (SYN) { const step = Math.max(1, Math.floor(VEN.length / SYN)); VEN = VEN.filter((_, i) => i % step === 0).slice(0, SYN); }
const out = { window: WID, tag: TAG, trains: TRAINS, D: DS, rowsDir: CHAIN_ONLY ? null : SYN ? 'synthetic' : NOCHAIN ? NODIR : ROWS, venues: 0, methods: {}, coverage: { chainTrades: 0, listedRows: 0, matched: 0, chainMissing: 0, listedNotOnChain: 0, why: {} }, recon: [], cells: {}, disagreeByVenue: {} };
if (NOCHAIN) { out.mode = 'no-chain'; out.windowInfo = { name: C.name, metaSource: C.metaSource, fromUnix: C.fromUnix, toUnix: C.toUnix, from: C.fromUnix != null ? new Date(C.fromUnix * 1000).toISOString() : null, to: C.toUnix != null ? new Date(C.toUnix * 1000).toISOString() : null, slotA: C.a, slotB: C.b, solUsd: C.solUsd, solUsdFrom: C.solUsdFrom, venuesListed: NC.listed, venuesWithRows: NC.venues.length, skipped: NC.skipped, doneMarkers: C.doneMarkers }; delete out.coverage; }
out.priors = Object.fromEntries(Object.entries(PRIOR).map(([k, j]) => [k, String(j.trainedOn || '').slice(0, 200)]));
const C_ = {}; const cellOf = (k) => (C_[k] ||= cell());
const anchorDiff = {};
for (const v of VEN) {
  { const ko = kOpt(v); if (ko.skip) { const raw = NOCHAIN ? v.raw : readRangeRows(ROWS, v.address); const lo = (leftOut[`${v.type}: ${ko.skip}`] ||= { venues: 0, listedRealUserBuys: 0, chainRealUserAnchors: 0 }); lo.venues++;
      if (raw) lo.listedRealUserBuys += raw.filter((d) => d.attributes.kind === 'buy' && d.attributes.tx_from_address !== AGENT_PAYER && Number(d.attributes.block_number) >= C.a && Number(d.attributes.block_number) <= C.b).length;
      if (!NOCHAIN) lo.chainRealUserAnchors += v.tr.anchor.filter(Boolean).length; continue; } }
  const ch = NOCHAIN ? null : chainVenue(v), chE = !NOCHAIN && v.type === 'pool' ? chainVenueEff(v) : null;
  let cg = null;
  if (!CHAIN_ONLY) { const raw = readRows(v); if (!raw) continue; cg = cgVenue(v, raw, created.get(v.address) ?? null); if (!cg) { out.methods['no state (too few rows)'] = (out.methods['no state (too few rows)'] || 0) + 1; continue; } out.methods[cg.method] = (out.methods[cg.method] || 0) + 1; }
  out.venues++;
  if (NOCHAIN) { // CoinGecko rows only
    const sub = v.type === 'curve' ? (v.mayhem ? 'curve, mayhem' : 'curve, standard') : null;
    for (const T of TRAINS) for (const D of DS) { const key = `${T}>${WID} D${D}`;
      for (const a of cg.anchors) { const r = evalAnchor(v, cg, a, D, PRIOR[T]); if (!r) continue;
        for (const ty of [v.type, 'all', sub, `${v.type}: ${cg.method}`]) if (ty) addC(cellOf(`${key}|CoinGecko only, listed real-user buys|${ty}`), r); } }
    continue;
  }
  // coverage and reconstruction error (matched rows: CoinGecko spot after the trade vs chain spot, relative)
  if (cg) {
    const chainSig = new Map(); v.tr.sig.forEach((s, i) => { if (v.tr.buy[i] >= 0 && s) chainSig.set(s + (v.tr.buy[i] === 1 ? ':b' : ':s'), i); });
    const seen = new Set(); const multi = new Set(v.multiHopSigs); const used = new Set();
    for (let i = 0; i < cg.rows.length; i++) { const r = cg.rows[i]; out.coverage.listedRows++; const ci = chainSig.get(r.sig + (r.buy ? ':b' : ':s'));
      if (ci != null && !used.has(ci)) { used.add(ci); out.coverage.matched++; const spC = (v.tr.S1[ci] / 1e9) / (v.tr.T1[ci] / 1e6), spG = cg.S[i] / cg.T[i];
        if (out.recon.length < 400000) { const avg = cg.method.startsWith('average'); out.recon.push([avg ? 'average-price venues (' + v.type + ')' : v.type === 'curve' ? (v.mayhem ? 'mayhem' : 'curve') : 'pool vs chain vault balance', spG, spC, r.agent ? 1 : 0]); if (chE && !avg) out.recon.push(['pool vs chain incl. V', spG, ((v.tr.S1[ci] + chE.V) / 1e9) / (v.tr.T1[ci] / 1e6), 0]); } }
      else { out.coverage.listedNotOnChain++; const why = multi.has(r.sig) ? 'multi_hop_swap (loader drops it)' : seen.has(r.sig) || [...chainSig.keys()].some((k) => k.startsWith(r.sig)) ? 'second swap in a tx the loader nets' : 'other'; out.coverage.why[why] = (out.coverage.why[why] || 0) + 1; }
      seen.add(r.sig); }
    const nChain = v.tr.buy.filter((b) => b >= 0).length; out.coverage.chainTrades += nChain; out.coverage.chainMissing += nChain - used.size;
  }
  for (const T of TRAINS) for (const D of DS) {
    const key = `${T}>${WID} D${D}`;
    const chainRes = new Map();
    const chainResE = new Map();
    for (const a of ch.anchors) { const r = evalAnchor(v, ch, a, D, PRIOR[T]); if (!r) continue; chainRes.set(a.sig, r); addC(cellOf(`${key}|chain, all real-user anchors|${v.type}`), r); addC(cellOf(`${key}|chain, all real-user anchors|all`), r);
      if (chE) { const rE = evalAnchor(v, chE, a, D, PRIOR[T]); if (rE) { chainResE.set(a.sig, rE); addC(cellOf(`${key}|chain with pool reserve incl. V, all real-user anchors|pool`), rE); } } }
    if (!cg) continue;
    for (const a of cg.anchors) { const r = evalAnchor(v, cg, a, D, PRIOR[T]); if (!r) continue; addC(cellOf(`${key}|CoinGecko only, listed real-user buys|${v.type}`), r); addC(cellOf(`${key}|CoinGecko only, listed real-user buys|all`), r);
      const rE = chainResE.get(a.sig); if (rE) addC(cellOf(`${key}|chain with pool reserve incl. V, matched anchors|pool`), rE);
      const rc = chainRes.get(a.sig); if (rc) { for (const ty of [v.type, 'all', `${v.type}: ${cg.method}`]) { addC(cellOf(`${key}|CoinGecko only, matched anchors|${ty}`), r); addC(cellOf(`${key}|chain, matched anchors|${ty}`), rc); } if (rE) addC(cellOf(`${key}|chain with pool reserve incl. V, matched anchors|${v.type}: ${cg.method}`), rE);
        const dk = `${key}|${v.type}`; const d = (anchorDiff[dk] ||= { n: 0, fillDisagree: 0, rungAbsDiff: [] }); d.n++; if (r.auto.f !== rc.auto.f) { d.fillDisagree++; const pv = (out.disagreeByVenue[`${key}|${v.address.slice(0, 8)}|${v.type}${v.mayhem ? '/mayhem' : ''}`] ||= { autoCgOnly: 0, autoChainOnly: 0, mcapDiffer: 0 }); if (r.auto.f) pv.autoCgOnly++; else pv.autoChainOnly++; } if (r.mc.f !== rc.mc.f) { const pv = (out.disagreeByVenue[`${key}|${v.address.slice(0, 8)}|${v.type}${v.mayhem ? '/mayhem' : ''}`] ||= { autoCgOnly: 0, autoChainOnly: 0, mcapDiffer: 0 }); pv.mcapDiffer++; } for (let j = 0; j < 3; j++) d.rungAbsDiff.push(Math.abs(r.L[j] - rc.L[j])); } }
  }
}
for (const [k, c] of Object.entries(C_)) out.cells[k] = fin(c);
out.kmode = KMODE; out.kSource = kSource; out.leftOut = leftOut; out.excluded = [...EXCL]; out.orderStats = orderStats; out.order = ORDER;
out.anchorDiff = Object.fromEntries(Object.entries(anchorDiff).map(([k, d]) => { const s = d.rungAbsDiff.sort((x, y) => x - y); return [k, { n: d.n, fillDisagree: d.fillDisagree, rungAbsDiffMedian: s[s.length >> 1] ?? null, rungAbsDiffP90: s[Math.floor(0.9 * (s.length - 1))] ?? null }]; }));
const rel = {}; for (const [ty, g, c, ag] of out.recon) { const e = Math.abs(g / c - 1); (rel[ty + (ag ? ' agent rows' : '')] ||= []).push(e); }
out.reconError = Object.fromEntries(Object.entries(rel).map(([k, a]) => { a.sort((x, y) => x - y); const q = (p) => a[Math.floor(p * (a.length - 1))]; return [k, { n: a.length, median: q(0.5), p90: q(0.9), p99: q(0.99) }]; }));
delete out.recon;
if (NOCHAIN) { delete out.anchorDiff; delete out.reconError; delete out.disagreeByVenue; }
fs.writeFileSync(path.join(OUT, `replay-${TAG}.json`), JSON.stringify(out, null, 1));
// ---- table (the original printed Turkish labels with decimal commas; the repository copy prints the same table in English)
const pc = (x) => (x == null ? '–' : (x * 100).toFixed(2) + '%'), f1 = (x, d = 1) => (x == null ? '–' : x.toFixed(d));
const L = [`### ${WID}, ${TAG} (${out.venues} venues)`, ''];
if (NOCHAIN) { const w = out.windowInfo; L.push(`No-chain mode: window ${w.from} – ${w.to}, slots ${w.slotA}–${w.slotB}, SOL ${f1(w.solUsd, 2)} USD (${w.solUsdFrom}); ${w.venuesListed} venues listed, ${w.venuesWithRows} with rows, skipped ${JSON.stringify(w.skipped)}. Prior: ${Object.entries(out.priors).map(([k, t]) => `${k} (${t.slice(0, 60)})`).join('; ')}.`, ''); }
L.push('| train→test, D | set | type | anchors | fill 3 tries / first try | own-rung SOL (room) | table: fill / SOL (room) | fill difference (points) | SOL ratio |', '|---|---|---|---|---|---|---|---|---|');
for (const [k, c] of Object.entries(out.cells).sort()) { const [kk, set, ty] = k.split('|'); L.push(`| ${kk} | ${set} | ${ty} | ${c.n} | ${pc(c.fill3)} / ${pc(c.fill1)} | ${f1(c.ownSol)} | ${pc(c.mcapFill)} / ${f1(c.mcapSol)} | ${f1(c.dFill * 100, 2)} | ${f1(c.solRatio, 3)} |`); }
if (NOCHAIN) L.push('', `Methods: ${JSON.stringify(out.methods)}.`);
else if (!CHAIN_ONLY) { L.push('', `Coverage: chain trades ${out.coverage.chainTrades}, listed rows ${out.coverage.listedRows}, matched ${out.coverage.matched}, chain trades not listed ${out.coverage.chainMissing}, listed rows not on chain ${out.coverage.listedNotOnChain} (${JSON.stringify(out.coverage.why)}). Methods: ${JSON.stringify(out.methods)}.`);
  L.push('', 'Price reconstruction error (matched rows, spot price after the trade): ' + Object.entries(out.reconError).map(([k, x]) => `${k}: n ${x.n}, median ${pc(x.median)}, p90 ${pc(x.p90)}, p99 ${pc(x.p99)}`).join('; '));
  L.push('', 'CoinGecko vs chain on the same anchor: ' + Object.entries(out.anchorDiff).map(([k, d]) => `${k}: ${d.n} anchors, fill differs on ${d.fillDisagree}, rung difference median ${f1(d.rungAbsDiffMedian * 100, 2)} / p90 ${f1(d.rungAbsDiffP90 * 100, 2)} points`).join('; ')); }
fs.writeFileSync(path.join(OUT, `replay-${TAG}.md`), L.join('\n') + '\n');
console.log(L.join('\n'));
