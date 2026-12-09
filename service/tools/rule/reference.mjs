// The reference implementation the golden fixtures and the pump-only prior come from. The functions below are
// copied VERBATIM (same statements, same constants, same order of floating-point operations) from the round-two
// backtest scripts, which are not part of this package:
//   - olcu-backtest2.mjs lines 1-157 (shared by every follow-up script): pct, wpct, band, lastLE, loadW, pctMixed
//   - olcu-ek20.mjs (Ek 17, last-rung variants; built from olcu-ek19/ek18/ek16): the pump classification loop,
//     horizonsR, pumpPrior, a2wAt, isYoungAt, the mayhem loop, VAR, mono, ladV.
// The only edits: loadW takes the cache directory as a parameter (the scripts read it from argv), module-level
// state (WD, PRI, SEL) is exported instead of being filled by the script's main code, and the market-cap field of
// the classification loop (unused by the ladder) is dropped. a2wInfo at the end is NOT reference code: it is an
// instrumented duplicate of a2wAt that also reports analog counts, effective samples and raw percentiles, and the
// exporter checks that it reproduces a2wAt's ladder exactly.
// Do not "clean up" this file: its purpose is to be the old code, not good code.
import fs from 'node:fs';
import path from 'node:path';

// ---------- olcu-backtest2.mjs constants
export const FLOOR = 0.005, NA = 100, NMIN = 8, PHI = 0.0125, LAG = 1, PRIOR_MIN = 30;
export const FIXED = { Dar05: [0.005, 0.01, 0.02], Tight: [0.01, 0.02, 0.03], Normal: [0.02, 0.03, 0.05], Fast: [0.05, 0.10, 0.15], Launch: [0.10, 0.20, 0.30] };
export const LAUNCH = FIXED.Launch;
export const QJ = [[0.6, 0.75, 0.85], [0.9, 0.95], [0.98, 0.995]];
export const HS = [300, 600, Infinity], N0S = [0, 10];

// ---------- helpers (olcu-backtest2.mjs)
export function pct(sorted, p) { const n = sorted.length; if (!n) return 0; const x = (n - 1) * p, lo = Math.floor(x), hi = Math.ceil(x); return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo); }
export const sim = (ks, L) => { for (let k = 0; k < L.length; k++) if (ks[k] <= 1 + L[k]) return { k: k + 1, c: L[k] }; return null; };
export function wpct(v, w, n, W, q) { // v ascending, w aligned
  let c = 0, pp = 0, pv = 0;
  for (let k = 0; k < n; k++) { c += w[k]; const pk = (c - w[k] / 2) / W; if (pk >= q) { if (k === 0) return v[0]; return pv + (v[k] - pv) * (q - pp) / (pk - pp); } pp = pk; pv = v[k]; }
  return v[n - 1];
}
export const band = (S) => Math.min(20, Math.max(0, Math.floor(2 * Math.log2(S / 1e9 / 20))));
export function lastLE(arr, lo, hi, L) { let r = lo - 1; hi--; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= L) { r = m; lo = m + 1; } else hi = m - 1; } return r; } // over arr[lo..hi)

// ---------- load caches (olcu-backtest2.mjs; CD is a parameter here)
export function loadW(CD, w) {
  const meta = JSON.parse(fs.readFileSync(path.join(CD, `${w}.meta.json`), 'utf8'));
  const rd = (nm, T) => { const b = fs.readFileSync(path.join(CD, `${w}.${nm}.bin`)); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const Wd = { w, meta, off: rd('off', Int32Array), slot: rd('slot', Int32Array), buy: rd('buy', Int8Array), S1: rd('S1', Float64Array), T1: rd('T1', Float64Array), dS: rd('dS', Float64Array) };
  const { off, slot, buy, S1, T1, dS } = Wd;
  Wd.ven = meta.keys.map((key, k) => {
    const o = off[k], e = off[k + 1];
    const bi = []; for (let p = o; p < e; p++) if (buy[p] === 1 && dS[p] > 0) bi.push(p);
    const nb = bi.length, bSlot = new Int32Array(nb), bR = new Float64Array(nb * 3), bD = new Float64Array(nb * 3), bS = new Float64Array(nb);
    bi.forEach((p, x) => {
      bSlot[x] = slot[p]; bS[x] = S1[p];
      for (let j = 0; j < 3; j++) { const st = lastLE(slot, o, e, slot[p] + 3 + 4 * j); bR[x * 3 + j] = (S1[st] / T1[st]) / (S1[p] / T1[p]) - 1; bD[x * 3 + j] = S1[st] - S1[p]; }
    });
    const cum = new Float64Array(e - o + 1); for (let p = o; p < e; p++) cum[p - o + 1] = cum[p - o] + (buy[p] === 1 ? dS[p] : 0);
    return { key, curve: key[0] === 'C', o, e, bi: Int32Array.from(bi), bSlot, bR, bD, bS, cum };
  });
  Wd.anchors = meta.anchorList; delete meta.anchorList;
  for (const a of Wd.anchors) { a.p = Wd.off[a.v] + a.i; a.Pq = a.Sq / a.Tq; }
  return Wd;
}

// ---------- olcu-backtest2.mjs: own analogs merged with the prior's points
const tv = new Float64Array(NA + 100), tw = new Float64Array(NA + 100);
export function pctMixed(v, w, n, own, pts, n0, qv) { // merge own (v,w ascending) with prior points
  let a = 0, b = 0, k = 0, W = own; const pw = n0 / 100;
  while (a < n || b < 100) { if (b >= 100 || (a < n && v[a] <= pts[b])) { tv[k] = v[a]; tw[k] = w[a]; a++; } else { tv[k] = pts[b]; tw[k] = pw; b++; } k++; }
  W += n0; return wpct(tv, tw, k, W, qv);
}

// ================= olcu-ek20.mjs (follow-up 14 block, shared by ek16-ek20)
export const CAPA = 0.5, S_MIN = 1e6, LADCAP = 1.0, YOUNG_S = 40e9, W75 = [0.15, 0.40, 0.75], SLOT_S = 770 / 3599;
export const clampC = (xs, cap) => { const out = []; let prev = 0; for (const x of xs) { let y = Math.min(cap, Math.max(FLOOR, x)); if (y < prev) y = prev; out.push(y); prev = y; } return out; };
export const WD = {};
// olcu-ek20.mjs lines 178-180 (per window; the mcap field is dropped)
export function classifyPump(Wd, mints, creates) {
  for (const v of Wd.ven) { const m = mints[v.key]; v.pumpVenue = v.curve || (typeof m === 'string' && m.endsWith('pump')); v.create = v.curve ? creates[v.key.slice(2)] : undefined; }
  for (const a of Wd.anchors) { const ven = Wd.ven[a.v]; a.pump = ven.pumpVenue && a.Sq >= S_MIN && a.Tq > 0; if (!a.pump) continue; a.curve = ven.curve; a.youngI = a.subs.includes('born10'); }
}
export const stAt = (Wd, ven, L) => lastLE(Wd.slot, ven.o, ven.e, L);
export function horizonsR(Wd, hs, field) { for (const v of Wd.ven) { const nb = v.bi.length, R = new Float64Array(nb * 3); for (let x = 0; x < nb; x++) { const p = v.bi[x]; for (let j = 0; j < 3; j++) { const st = stAt(Wd, v, v.bSlot[x] + hs[j]); R[x * 3 + j] = (Wd.S1[st] / Wd.T1[st]) / (Wd.S1[p] / Wd.T1[p]) - 1; } } v[field] = R; } }
export function pumpPrior(Wd, hs, field) { const acc = new Map(); for (const v of Wd.ven) { if (!v.pumpVenue) continue; for (let x = 0; x < v.bSlot.length; x++) { if (v.bS[x] < S_MIN) continue; for (let j = 0; j < 3; j++) { if (v.bSlot[x] + hs[j] > Wd.meta.b) continue; const k = (v.curve ? 'C' : 'A') + band(v.bS[x]) + ':' + j; let g = acc.get(k); if (!g) { g = []; acc.set(k, g); } g.push(v[field][x * 3 + j]); } } } const tab = new Map(); for (const [k, g] of acc) { if (g.length < PRIOR_MIN) continue; const s = Float64Array.from(g).sort(); tab.set(k, Float64Array.from({ length: 100 }, (_, i) => pct(s, (i + 0.5) / 100))); } return tab; }
// A2w rungs at time t (visibility s_b + h_j <= t - 1, weights relative to t), reserve S_t for the band; n0 = 10; only the selected cfg
export function a2wAt(Wd, ven, t, St, cfg, hs, field, tab) {
  const tkey = (ven.curve ? 'C' : 'A') + band(St), H = HS[cfg.h], xs = [];
  for (let j = 0; j < 3; j++) {
    const lim = t - 1 - hs[j], r = lastLE(ven.bSlot, 0, ven.bSlot.length, lim), lo = Math.max(0, r - NA + 1), m = r - lo + 1;
    const ord = Array.from({ length: m }, (_, x) => lo + x).sort((x, y) => ven[field][x * 3 + j] - ven[field][y * 3 + j]);
    const sv = Float64Array.from(ord, (b) => ven[field][b * 3 + j]), sw = Float64Array.from(ord, (b) => 2 ** (-(t - ven.bSlot[b]) / H)); let ne = 0; for (const x of sw) ne += x;
    const qv = QJ[j][cfg.qi[j]], pts = tab.get(tkey + ':' + j);
    if (ne >= NMIN) xs.push(wpct(sv, sw, m, ne, qv)); else if (pts) xs.push(pctMixed(sv, sw, m, ne, pts, 10, qv)); else return { L: LAUNCH, fb: 1 };
  }
  return { L: clampC(xs, LADCAP), fb: 0 };
}
export const isYoungAt = (ven, a, t, St) => { if (!ven.curve) return false; if (a.youngI && (t === a.s || (t - ven.create) * SLOT_S <= 600)) return true; return ven.create == null && St < YOUNG_S; };
export const PRI = {}, SEL = {};
// olcu-ek20.mjs line 218 (Ek 15): a mayhem curve = a curve with at least one mayhem-agent buy in the window
export function classifyMayhem(Wd, M) { for (const v of Wd.ven) { const idx = M.agentIdx[v.key] || []; v.agentSet = new Set(idx); v.mayhem = v.curve && idx.length > 0; } for (const a of Wd.anchors) { if (!a.pump) continue; const ven = Wd.ven[a.v]; a.agentBuy = ven.agentSet.has(a.i); a.mayhemCurve = ven.mayhem; } }
// ================= Ek 17: last-rung variants (olcu-ek20.mjs lines 237-240)
export const VAR = { a: (c) => c, b: (c) => c * 1.5, c: (c) => c * 2, d: (c) => Math.max(c, 0.06), e: (c) => Math.max(c, 0.08), f: (c) => Math.max(c, 0.10) };
export const CAP50 = 0.5;
export const mono = (L, cap) => { const out = []; let prev = 0; for (const x of L) { let y = Math.min(cap, Math.max(FLOOR, x)); if (y < prev) y = prev; out.push(y); prev = y; } return out; };
export const ladV = (Wd, a, T, t, St, v, rungCap) => { const ven = Wd.ven[a.v]; if (isYoungAt(ven, a, t, St)) return mono(W75, rungCap); const L = a2wAt(Wd, ven, t, St, SEL[T], [3, 7, 11], 'bR3', PRI[T]).L; return mono([L[0], L[1], VAR[v](L[2])], rungCap); };

// ================= NOT reference code: instrumented duplicate of a2wAt (same statements) that also returns, per
// rung, the analog count m, the effective sample ne, the index lo of the first analog, the raw percentile (NaN when
// the rung would fall back) and whether the prior was mixed in. It does not stop at the first missing rung.
export function a2wInfo(Wd, ven, t, St, cfg, hs, field, tab) {
  const tkey = (ven.curve ? 'C' : 'A') + band(St), H = HS[cfg.h], rungs = [];
  for (let j = 0; j < 3; j++) {
    const lim = t - 1 - hs[j], r = lastLE(ven.bSlot, 0, ven.bSlot.length, lim), lo = Math.max(0, r - NA + 1), m = r - lo + 1;
    const ord = Array.from({ length: m }, (_, x) => lo + x).sort((x, y) => ven[field][x * 3 + j] - ven[field][y * 3 + j]);
    const sv = Float64Array.from(ord, (b) => ven[field][b * 3 + j]), sw = Float64Array.from(ord, (b) => 2 ** (-(t - ven.bSlot[b]) / H)); let ne = 0; for (const x of sw) ne += x;
    const qv = QJ[j][cfg.qi[j]], pts = tab.get(tkey + ':' + j);
    let raw = NaN, usedPrior = false;
    if (ne >= NMIN) raw = wpct(sv, sw, m, ne, qv); else if (pts) { raw = pctMixed(sv, sw, m, ne, pts, 10, qv); usedPrior = true; }
    rungs.push({ m, ne, lo, raw, usedPrior });
  }
  return rungs;
}
