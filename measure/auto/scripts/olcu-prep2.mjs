// Round two, step 1: load one window exactly as round one (olcu-backtest.mjs) and write a compact cache
// (per-venue trade arrays + per-anchor model-independent fields) for olcu-backtest2.mjs.
// Usage: node olcu-prep2.mjs <W1|W2|W3> <cacheDir>
// Env: MEASURE_DATA_DIR (read only). Loading, venue preprocessing, rule A, join, ks and subsOf are copied verbatim from round one.
import fs from 'node:fs';
import path from 'node:path';
import { loadForRows } from '../../lib/load.mjs';
import { DATA_DIR } from '../../lib/config.mjs';

const WID = process.argv[2], OUTD = process.argv[3];
if (!WID || !OUTD) { console.error('usage: node olcu-prep2.mjs <W1|W2|W3> <cacheDir>'); process.exit(1); }
const DATA = DATA_DIR; // MEASURE_DATA_DIR, default measure/data (measure/lib/config.mjs); the original read process.env.MEASURE_DATA_DIR directly
const W = JSON.parse(fs.readFileSync(new URL('../../windows.json', import.meta.url), 'utf8'))[WID];
const D_DELAY = 3, GAP = 4, FLOOR = 0.005, CAP = 0.30, MIN_TRADES = 30, N_LOOK = 100;
const t0 = Date.now();
const D = loadForRows(W.dir, W.a, W.b);
const V = [...D.venues.values()];
const vmap = new Map(V.map((v) => [v.key, v]));
const createSlot = new Map(D.creates.map((c) => [c.mint, c.slot]));
const migSlot = new Map(); for (const m of D.migs) for (const p of m.pools) migSlot.set('A:' + p, m.slot);
const bt = (s) => { const x = D.slotInfo.get(s); if (x) return x.bt; let d = 1; while (d < 200) { const y = D.slotInfo.get(s - d) || D.slotInfo.get(s + d); if (y) return y.bt; d++; } return 0; };
const effp = (S, T, X) => (S + X) / T;
function lastIdxAtOrBefore(v, L) { let lo = 0, hi = v.slots.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (v.slots[m] <= L) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
for (const v of V) {
  const tr = v.tr, n = tr.length;
  v.slots = tr.map((t) => t.slot);
  v.pos = new Map();
  v.chg = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = tr[i];
    const key = t.slot + ':' + t.idx; let a = v.pos.get(key); if (!a) { a = []; v.pos.set(key, a); } a.push(i);
    if (i > 0) { const p0 = tr[i - 1].S1 / tr[i - 1].T1, p1 = t.S1 / t.T1; v.chg[i] = p0 > 0 && isFinite(p1) ? Math.abs(p1 / p0 - 1) : 0; }
  }
}
function pct(sorted, p) { const n = sorted.length; if (!n) return 0; const x = (n - 1) * p, lo = Math.floor(x), hi = Math.ceil(x); return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo); }
const clampL = (xs) => { const out = []; let prev = 0; for (const x of xs) { let y = Math.min(CAP, Math.max(FLOOR, x)); if (y < prev) y = prev; out.push(y); prev = y; } return out; };
const P3 = [0.80, 0.95, 0.99];
function ruleA(v, i) {
  if (i + 1 < MIN_TRADES) return null;
  const a = Array.from(v.chg.subarray(Math.max(1, i - (N_LOOK - 2)), i + 1)).sort((x, y) => x - y);
  return clampL(P3.map((p) => pct(a, p)));
}
const J = JSON.parse(fs.readFileSync(path.join(DATA, `rows_${WID}.json`), 'utf8'));
const rows = J.rows;
const subsOf = (r, v, t) => { // round one's subsOf without the |man copies (man is stored separately)
  const out = ['all'];
  for (const s of ['a', 'b', 'c', 'd']) if (r.ss.includes(s)) out.push(s);
  if (v.key[0] === 'C') { const c = createSlot.get(v.key.slice(2)); if (c != null && c >= W.a && t.slot >= c && bt(t.slot) - bt(c) <= 600) out.push('born10'); }
  return out;
};
// venue ids and arrays
const vid = new Map(); V.forEach((v, k) => vid.set(v.key, k));
let nt = 0; for (const v of V) nt += v.tr.length;
const off = new Int32Array(V.length + 1), slot = new Int32Array(nt), buy = new Int8Array(nt), S1 = new Float64Array(nt), T1 = new Float64Array(nt), dS = new Float64Array(nt);
let p = 0;
V.forEach((v, k) => { off[k] = p; for (const t of v.tr) { slot[p] = t.slot; buy[p] = t.buy === true ? 1 : t.buy === false ? 0 : -1; S1[p] = t.S1; T1[p] = t.T1; dS[p] = t.dS || 0; p++; } });
off[V.length] = p;
const anchors = [];
let nAnchor = 0, joinMiss = 0, ladMismatch = 0, ladChecked = 0;
for (const r of rows) {
  if (!r.anc) continue;
  const v = vmap.get(r.v); const cand = v && v.pos.get(r.slot + ':' + r.idx);
  let i = -1;
  if (cand) for (const c of cand) { const t = v.tr[c]; if (t.buy === true && Math.abs(t.dS / 1e9 - r.sol) < 1e-12) { i = c; break; } }
  if (i < 0) { joinMiss++; continue; }
  nAnchor++;
  const t = v.tr[i], Xo = Math.max(t.dS, 1e6), base = effp(t.S1, t.T1, Xo), ks = [];
  for (let k = 1; k <= 3; k++) { const sk = v.tr[lastIdxAtOrBefore(v, t.slot + GAP * (k - 1) + D_DELAY)]; ks.push(effp(sk.S1, sk.T1, Xo) / base); }
  if (r.ladO) { ladChecked++; if (ks.some((x, k) => Math.abs(Math.round(x * 1e5) / 1e5 - r.ladO[k]) > 2e-5)) ladMismatch++; }
  const pobs = [null, 4, 8].map((d) => { if (d == null) return null; const so = v.tr[lastIdxAtOrBefore(v, t.slot + d)]; return so.S1 / so.T1; });
  anchors.push({ v: vid.get(v.key), i, s: t.slot, sol: r.sol, man: r.cls === 'man' && r.usd >= 5 && r.usd <= 500 ? 1 : 0, subs: subsOf(r, v, t), ks, A: ruleA(v, i), Sq: t.S1, Tq: t.T1, Xo, pobs });
}
fs.mkdirSync(OUTD, { recursive: true });
const pre = path.join(OUTD, WID);
for (const [nm, arr] of Object.entries({ off, slot, buy, S1, T1, dS })) fs.writeFileSync(`${pre}.${nm}.bin`, Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
fs.writeFileSync(`${pre}.meta.json`, JSON.stringify({ window: WID, label: W.label, a: W.a, b: W.b, rows: rows.length, anchors: nAnchor, joinMiss, ladChecked, ladMismatch, nVenues: V.length, nTrades: nt, keys: V.map((v) => v.key), anchorList: anchors }));
const fill = (L) => anchors.filter((a) => a.ks.some((x, k) => x <= 1 + L[k])).length / anchors.length;
console.log(JSON.stringify({ window: WID, rows: rows.length, anchors: nAnchor, joinMiss, ladChecked, ladMismatch, venues: V.length, trades: nt, tight: fill([0.01, 0.02, 0.03]), normal: fill([0.02, 0.03, 0.05]), seconds: Math.round((Date.now() - t0) / 1000) }));
