// Ek 22 cap sweep. Lines below up to the Ek 22 marker are olcu-ek20.mjs lines 1-240 verbatim.
// ("Ek N" = follow-up N of the internal measurement report.) Repository copy (measure/auto/scripts/): only the windows.json path
// was changed; the computation is as run. Usage: node --max-old-space-size=6144 olcu-ek22-tavan.mjs <cacheDir> <outDir> <outDir>
// <cacheDir> = the cache written by olcu-prep2/mints2/creates2/mayhem2.mjs; <outDir> must hold olcu2-ek13-pumponsel.json,
// olcu2-ek8-durumsecim.json and olcu2-ek21-kazanc.json (see measure/auto/README.md). Writes <outDir>/olcu2-ek22-tavan.json.
// Eighteenth follow-up (Ek 17): last-rung variants. Built from olcu-ek19.mjs (its first 232 lines).
// Usage: node olcu-ek20.mjs <cacheDir> <outDir> <roundOneDir>
// Seventeenth follow-up (Ek 16): safety last rung. Built from olcu-ek18.mjs (its first 230 lines).
// Usage: node olcu-ek19.mjs <cacheDir> <outDir> <roundOneDir>
// Sixteenth follow-up (Ek 15): mayhem-mode curves. Built from olcu-ek16.mjs (its first 203 lines, which include olcu-backtest2.mjs lines 1-157).
// Needs <W>.mints.json, <W>.creates.json, <W>.mayhem.json in cacheDir; olcu2-ek13-pumponsel.json, olcu2-ek8-durumsecim.json in outDir.
// Usage: node olcu-ek18.mjs <cacheDir> <outDir> <roundOneDir>
// Fourteenth follow-up (lines 1-157 copied verbatim from olcu-backtest2.mjs): the price grid. Needs <W>.mints.json, <W>.creates.json
// in cacheDir and olcu2-ek13-pumponsel.json in outDir. Usage: node olcu-ek16.mjs <cacheDir> <outDir> <roundOneDir>
// Round two of the measured-ladder backtest: A2w, Bw, C, D2, E (derin-r1-matematik.md section 6), mapped onto
// round one's ANCHOR clock. Reads the caches written by olcu-prep2.mjs (which reuses round one's loading/join/ks code).
// Usage: node olcu-backtest2.mjs <cacheDir> <outDir> <roundOneDir>
//
// Anchor clock: an anchor = a real successful buy (rows.anc) at slot s; quote state = its post-trade state (S_q, T_q);
// try j (0,1,2) lands at the END of slot s+3+4j; ks[j] = effp(landing, X) / effp(quote, X), X = own lamports (min 1e6).
// Analogs for rung j: earlier buys b on the same venue whose rung-j outcome (end of slot s_b+3+4j) is fully observed
// before the quote: s_b+3+4j <= s-1 (end of slot s is not yet observed at a mid-slot quote). Latest 100, n_eff >= 8.
// R_{b,j} = spot(end of s_b+3+4j)/spot(after b) - 1; D_{b,j} = S(end of s_b+3+4j) - S(after b) (lamports, from states).
// Weighted percentile: sorted values, plotting position (C_k - w_k/2)/W, linear interpolation, clamped at the ends.
import fs from 'node:fs';
import path from 'node:path';

const CD = process.argv[2], OUTD = process.argv[3], R1D = process.argv[4];
if (!CD || !OUTD || !R1D) { console.error('usage: node olcu-backtest2.mjs <cacheDir> <outDir> <roundOneDir>'); process.exit(1); }
const WS = ['W1', 'W2', 'W3'];
const FLOOR = 0.005, CAP = 0.30, NA = 100, NMIN = 8, PHI = 0.0125, LAG = 1, PRIOR_MIN = 30, BOOT = 1000;
const FIXED = { Dar05: [0.005, 0.01, 0.02], Tight: [0.01, 0.02, 0.03], Normal: [0.02, 0.03, 0.05], Fast: [0.05, 0.10, 0.15], Launch: [0.10, 0.20, 0.30] };
const SINGLE = { Always20: [0.20], Fixed08: [0.008] };
const LAUNCH = FIXED.Launch;
const QJ = [[0.6, 0.75, 0.85], [0.9, 0.95], [0.98, 0.995]];
const HS = [300, 600, Infinity], GS = [0, 0.5, 1], N0S = [0, 10];
const MGRID = Array.from({ length: 20 }, (_, k) => Math.round(6 + k) / 10);
const t0 = Date.now();
const log = (...x) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...x);

// ---------- helpers
function pct(sorted, p) { const n = sorted.length; if (!n) return 0; const x = (n - 1) * p, lo = Math.floor(x), hi = Math.ceil(x); return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo); }
const clampL = (xs) => { const out = []; let prev = 0; for (const x of xs) { let y = Math.min(CAP, Math.max(FLOOR, x)); if (y < prev) y = prev; out.push(y); prev = y; } return out; };
const sim = (ks, L) => { for (let k = 0; k < L.length; k++) if (ks[k] <= 1 + L[k]) return { k: k + 1, c: L[k] }; return null; };
function wpct(v, w, n, W, q) { // v ascending, w aligned
  let c = 0, pp = 0, pv = 0;
  for (let k = 0; k < n; k++) { c += w[k]; const pk = (c - w[k] / 2) / W; if (pk >= q) { if (k === 0) return v[0]; return pv + (v[k] - pv) * (q - pp) / (pk - pp); } pp = pk; pv = v[k]; }
  return v[n - 1];
}
const band = (S) => Math.min(20, Math.max(0, Math.floor(2 * Math.log2(S / 1e9 / 20))));
function lastLE(arr, lo, hi, L) { let r = lo - 1; hi--; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= L) { r = m; lo = m + 1; } else hi = m - 1; } return r; } // over arr[lo..hi)
function firstGT(arr, lo, hi, L) { return lastLE(arr, lo, hi, L) + 1; }
const q = (a, p) => { if (!a.length) return null; const s = Float64Array.from(a).sort(); return pct(s, p); };
const sum = (a) => { let s = 0; for (const x of a) s += x; return s; };
let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };

// ---------- load caches
function loadW(w) {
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

// ---------- prior table (from one window): type x band -> per j, 100 percentile points of R and D
function buildPrior(Wd) {
  const acc = new Map();
  for (const v of Wd.ven) for (let x = 0; x < v.bSlot.length; x++) for (let j = 0; j < 3; j++) {
    if (v.bSlot[x] + 3 + 4 * j > Wd.meta.b) continue;
    const k = (v.curve ? 'C' : 'A') + band(v.bS[x]) + ':' + j; let g = acc.get(k); if (!g) { g = { R: [], D: [] }; acc.set(k, g); }
    g.R.push(v.bR[x * 3 + j]); g.D.push(v.bD[x * 3 + j]);
  }
  const tab = new Map(), summary = {};
  for (const [k, g] of acc) {
    summary[k] = g.R.length; if (g.R.length < PRIOR_MIN) continue;
    const R = Float64Array.from(g.R).sort(), D = Float64Array.from(g.D).sort();
    const pts = (s) => Float64Array.from({ length: 100 }, (_, i) => pct(s, (i + 0.5) / 100));
    tab.set(k, { R: pts(R), D: pts(D) });
  }
  return { tab, summary };
}

// ---------- per-anchor percentiles. P index: ((((quant*3+j)*3+qi)*3+h)*2+n0i); quant 0 = R_j, 1 = D_j, 2 = D2's delta (R_{b,0} at q of rung j)
const PSIZE = 3 * 3 * 3 * 3 * 2;
const pidx = (quant, j, qi, h, n0i) => (((quant * 3 + j) * 3 + qi) * 3 + h) * 2 + n0i;
const tv = new Float64Array(NA + 100), tw = new Float64Array(NA + 100);
function pctMixed(v, w, n, own, pts, n0, qv) { // merge own (v,w ascending) with prior points
  let a = 0, b = 0, k = 0, W = own; const pw = n0 / 100;
  while (a < n || b < 100) { if (b >= 100 || (a < n && v[a] <= pts[b])) { tv[k] = v[a]; tw[k] = w[a]; a++; } else { tv[k] = pts[b]; tw[k] = pw; b++; } k++; }
  W += n0; return wpct(tv, tw, k, W, qv);
}
function anchorPcts(Wd, a, prior, P, info) {
  P.fill(NaN);
  const ven = Wd.ven[a.v], tkey = (ven.curve ? 'C' : 'A') + band(a.Sq);
  for (let j = 0; j < 3; j++) {
    const lim = a.s - LAG - 3 - 4 * j;
    const r = lastLE(ven.bSlot, 0, ven.bSlot.length, lim), lo = Math.max(0, r - NA + 1), m = r - lo + 1;
    const vR = new Float64Array(m), vD = new Float64Array(m), age = new Float64Array(m);
    for (let x = 0; x < m; x++) { const b = lo + x; vR[x] = ven.bR[b * 3 + j]; vD[x] = ven.bD[b * 3 + j]; age[x] = a.s - ven.bSlot[b]; }
    const oR = Array.from({ length: m }, (_, x) => x).sort((x, y) => vR[x] - vR[y]), oD = Array.from({ length: m }, (_, x) => x).sort((x, y) => vD[x] - vD[y]);
    const sR = Float64Array.from(oR, (x) => vR[x]), sD = Float64Array.from(oD, (x) => vD[x]);
    if (info) info[j] = { m, analogSlots: Array.from(age, (x) => a.s - x), D: Array.from(vD), R: Array.from(vR) };
    const pe = prior ? prior.tab.get(tkey + ':' + j) : null;
    for (let h = 0; h < 3; h++) {
      const H = HS[h]; const wR = Float64Array.from(oR, (x) => 2 ** (-age[x] / H)), wD = Float64Array.from(oD, (x) => 2 ** (-age[x] / H));
      let neff = 0; for (let x = 0; x < m; x++) neff += wR[x];
      if (info) info[j]['neff' + h] = neff;
      const jobs = [[0, j, sR, wR, pe && pe.R, QJ[j]], [1, j, sD, wD, pe && pe.D, QJ[j]]];
      if (j === 0) { jobs.push([2, 1, sR, wR, pe && pe.R, QJ[1]]); jobs.push([2, 2, sR, wR, pe && pe.R, QJ[2]]); }
      for (const [quant, jj, sv, sw, pts, qs] of jobs) for (let qi = 0; qi < qs.length; qi++) {
        if (neff >= NMIN) { const val = wpct(sv, sw, m, neff, qs[qi]); P[pidx(quant, jj, qi, h, 0)] = val; P[pidx(quant, jj, qi, h, 1)] = val; }
        else if (pts) P[pidx(quant, jj, qi, h, 1)] = pctMixed(sv, sw, m, neff, pts, N0S[1], qs[qi]);
      }
    }
  }
  return P;
}
function rhoOf(Wd, a) {
  const ven = Wd.ven[a.v], p = a.p, s = a.s;
  const f24 = firstGT(Wd.slot, ven.o, p + 1, s - 24), f240 = firstGT(Wd.slot, ven.o, p + 1, s - 240);
  const R24 = (ven.cum[p + 1 - ven.o] - ven.cum[f24 - ven.o]) / 1e9, R240 = (ven.cum[p + 1 - ven.o] - ven.cum[f240 - ven.o]) / 1e9 / 10;
  return Math.min(2, Math.max(0.5, (R24 + 0.2) / (R240 + 0.2)));
}
// cfg: { rule: 'A2w'|'C', qi:[i,i,i], h, n0i, g, m, d2 }  (Bw = C with g = 0). Returns { L, fb }.
function ladderOf(a, P, rho, cfg) {
  const out = [];
  for (let j = 0; j < 3; j++) {
    const x = P[pidx(cfg.rule === 'A2w' ? 0 : 1, j, cfg.qi[j], cfg.h, cfg.n0i)];
    if (Number.isNaN(x)) return { L: LAUNCH, fb: 1 };
    if (cfg.rule === 'A2w') out.push(x);
    else { let d = Math.max(0, x); if (cfg.g) d *= rho ** cfg.g; if (cfg.m) d *= cfg.m; out.push(((a.Sq + d) / a.Sq) ** 2 - 1); }
  }
  const L = clampL(out);
  if (cfg.d2) for (let j = 1; j < 3; j++) {
    const dl = P[pidx(2, j, cfg.qi[j], cfg.h, cfg.n0i)]; if (Number.isNaN(dl)) continue;
    L[j] = Math.min(CAP, Math.max(FLOOR, Math.min(L[j], (a.pobs[j] / a.Pq) * (1 + dl) - 1)));
  }
  return { L, fb: 0 };
}
const cfgName = (c) => `${c.rule}${c.g ? '' : ''} q=${c.qi.map((x, j) => QJ[j][x]).join('/')} H=${HS[c.h]} g=${c.g ?? '-'} n0=${N0S[c.n0i]}${c.m ? ' m=' + c.m : ''}${c.d2 ? ' +D2' : ''}`;
const cfgPlain = (c) => c && ({ rule: c.rule, q: c.qi.map((x, j) => QJ[j][x]), H: HS[c.h] === Infinity ? 'Infinity' : HS[c.h], gamma: c.g ?? null, n0: N0S[c.n0i], m: c.m ?? null, d2: !!c.d2 });

// ---------- metric cells
const newCell = () => ({ n: 0, fb: 0, fill: 0, fill1: 0, ex: [], exC: [], exL: [], exSol: 0, exCSol: 0, swN: 0, swFill: 0, swS: 0, L1: [], L3: [] });
function addTo(c, a, L, fb, single) {
  const h = sim(a.ks, L);
  c.n++; c.fb += fb; if (!single) { c.L1.push(L[0]); c.L3.push(L[2]); }
  const Sq = a.Sq / 1e9, sw = a.sol > PHI * Sq; if (sw) c.swN++;
  if (h) {
    const ks = a.ks[h.k - 1], ex = h.c - (ks - 1), exC = h.c - Math.max(ks - 1, 0), exL = (1 + h.c) / ks - 1;
    c.fill++; if (h.k === 1) c.fill1++; c.ex.push(ex); c.exC.push(exC); c.exL.push(exL); c.exSol += ex * a.sol; c.exCSol += exC * a.sol;
    if (sw) { c.swFill++; c.swS += exC * a.sol * (1 + a.sol / Sq); }
  }
  return h;
}
const finCell = (c) => ({ n: c.n, fallback: c.fb, fbShare: c.n ? c.fb / c.n : null, fill3: c.n ? c.fill / c.n : null, fill1: c.n ? c.fill1 / c.n : null, exMed: q(c.ex, 0.5), exP90: q(c.ex, 0.9), exCMed: q(c.exC, 0.5), exLMed: q(c.exL, 0.5), exLP90: q(c.exL, 0.9), exSolSum: c.exSol, exCSolSum: c.exCSol, sandwich: { n: c.swN, filled: c.swFill, solSum: c.swS }, L1med: q(c.L1, 0.5), L3med: q(c.L3, 0.5) });
const subsFor = (a) => (a.man ? a.subs.concat(a.subs.map((s) => s + '|man')) : a.subs);

// ================= follow-up 14: price grid
const CAPA = 0.5, S_MIN = 1e6, LADCAP = 1.0, YOUNG_S = 40e9, W75 = [0.15, 0.40, 0.75], SLOT_S = 770 / 3599;
const GS_ = [8, 12, 16], DS = [0, 5, 10, 20, 40, 80];
const grid = (G) => Array.from({ length: G }, (_, i) => 0.005 * 200 ** (i / (G - 1)));
const SOLUSD = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(new URL('../../windows.json', import.meta.url), 'utf8'))).map(([k, v]) => [k, v.sol]));
const mcapTol = (m) => (m < 1e6 ? 0.30 : m < 10e6 ? 0.095 : m < 50e6 ? 0.055 : 0.025);
const clampC = (xs, cap) => { const out = []; let prev = 0; for (const x of xs) { let y = Math.min(cap, Math.max(FLOOR, x)); if (y < prev) y = prev; out.push(y); prev = y; } return out; };
const E13 = JSON.parse(fs.readFileSync(path.join(OUTD, 'olcu2-ek13-pumponsel.json'), 'utf8'));
const WD = {}; for (const w of WS) WD[w] = loadW(w);
for (const w of WS) {
  const Wd = WD[w], mints = JSON.parse(fs.readFileSync(path.join(CD, `${w}.mints.json`), 'utf8')), creates = JSON.parse(fs.readFileSync(path.join(CD, `${w}.creates.json`), 'utf8'));
  for (const v of Wd.ven) { const m = mints[v.key]; v.pumpVenue = v.curve || (typeof m === 'string' && m.endsWith('pump')); v.create = v.curve ? creates[v.key.slice(2)] : undefined; }
  for (const a of Wd.anchors) { const ven = Wd.ven[a.v]; a.pump = ven.pumpVenue && a.Sq >= S_MIN && a.Tq > 0; if (!a.pump) continue; a.curve = ven.curve; a.mcap = (a.Sq / 1e9) / (a.Tq / 1e6) * 1e9 * SOLUSD[w]; a.youngI = a.subs.includes('born10'); }
}
const effp = (S, T, X) => (S + X) / T;
const stAt = (Wd, ven, L) => lastLE(Wd.slot, ven.o, ven.e, L);
function horizonsR(Wd, hs, field) { for (const v of Wd.ven) { const nb = v.bi.length, R = new Float64Array(nb * 3); for (let x = 0; x < nb; x++) { const p = v.bi[x]; for (let j = 0; j < 3; j++) { const st = stAt(Wd, v, v.bSlot[x] + hs[j]); R[x * 3 + j] = (Wd.S1[st] / Wd.T1[st]) / (Wd.S1[p] / Wd.T1[p]) - 1; } } v[field] = R; } }
function pumpPrior(Wd, hs, field) { const acc = new Map(); for (const v of Wd.ven) { if (!v.pumpVenue) continue; for (let x = 0; x < v.bSlot.length; x++) { if (v.bS[x] < S_MIN) continue; for (let j = 0; j < 3; j++) { if (v.bSlot[x] + hs[j] > Wd.meta.b) continue; const k = (v.curve ? 'C' : 'A') + band(v.bS[x]) + ':' + j; let g = acc.get(k); if (!g) { g = []; acc.set(k, g); } g.push(v[field][x * 3 + j]); } } } const tab = new Map(); for (const [k, g] of acc) { if (g.length < PRIOR_MIN) continue; const s = Float64Array.from(g).sort(); tab.set(k, Float64Array.from({ length: 100 }, (_, i) => pct(s, (i + 0.5) / 100))); } return tab; }
// A2w rungs at time t (visibility s_b + h_j <= t - 1, weights relative to t), reserve S_t for the band; n0 = 10; only the selected cfg
function a2wAt(Wd, ven, t, St, cfg, hs, field, tab) {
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
const isYoungAt = (ven, a, t, St) => { if (!ven.curve) return false; if (a.youngI && (t === a.s || (t - ven.create) * SLOT_S <= 600)) return true; return ven.create == null && St < YOUNG_S; };
// grid ladder: rungs c relative to P_fresh, limits from P_seen
function gridTry(ks, Pseen, Pfresh, Pland, c, G) { // returns per try {sent, chosen, wide}
  const out = []; const top = Pseen * (1 + G[G.length - 1]);
  for (let j = 0; j < c.length; j++) { const want = Pfresh * (1 + c[j]); if (want > top * (1 + 1e-12)) { out.push(null); continue; } let ch = null; for (const g of G) { const lim = Pseen * (1 + g); if (lim >= want * (1 - 1e-12)) { ch = lim; break; } } out.push({ ch, wide: ch / want - 1 }); }
  return out;
}
const out = {};
// base 3/7/11 analog moves and pump priors (grid rules, the rule is always measured for landing offsets 3/7/11 from t)
const PRI = {}; for (const w of WS) { horizonsR(WD[w], [3, 7, 11], 'bR3'); PRI[w] = pumpPrior(WD[w], [3, 7, 11], 'bR3'); }
const SEL = Object.fromEntries(WS.map((T) => { const s = E13.selection['3/7/11'][T].pump; return [T, { qi: s.q.map((x, j) => QJ[j].indexOf(x)), h: HS.indexOf(s.H === 'Infinity' ? Infinity : s.H) }]; }));
const boot = (Vs, stat) => { const nv = Vs.length, p0 = stat(Vs.map((_, i) => i)), reps = []; for (let b = 0; b < BOOT; b++) { const idx = new Array(nv); for (let i = 0; i < nv; i++) idx[i] = Math.floor(rnd() * nv); reps.push(stat(idx)); } return { p0, ci: (fn) => { const a = reps.map(fn).filter(Number.isFinite); return [q(a, 0.025), q(a, 0.975)]; } }; };
const cmp = (X, ma, mb) => { const vm = new Map(); for (const x of X) { let g = vm.get(x.v); if (!g) { g = [0, 0, 0, 0, 0]; vm.set(x.v, g); } g[0]++; const ra = x.r[ma], rb = x.r[mb]; if (ra && ra.f) { g[1]++; g[2] += ra.own; } if (rb && rb.f) { g[3]++; g[4] += rb.own; } } const Vs = [...vm.values()]; const b = boot(Vs, (idx) => { let n = 0, fa = 0, oa = 0, fb = 0, ob = 0; for (const i of idx) { const g = Vs[i]; n += g[0]; fa += g[1]; oa += g[2]; fb += g[3]; ob += g[4]; } return [(fa - fb) / n, oa / ob]; }); return { venues: Vs.length, dFill: b.p0[0], dFillCI: b.ci((r) => r[0]), ratio: b.p0[1], ratioCI: b.ci((r) => r[1]) }; };
// ================= Ek 15: mayhem curves
const E8 = JSON.parse(fs.readFileSync(path.join(OUTD, 'olcu2-ek8-durumsecim.json'), 'utf8'));
const OLDC = { Normal: FIXED.Normal, Fast: FIXED.Fast, Launch: LAUNCH }, GRAD = { Dar05: FIXED.Dar05, Tight: FIXED.Tight, Normal: FIXED.Normal, Fast: FIXED.Fast };
const SCOPES = { A: (a) => true, B: (a) => !a.agentBuy, C: (a) => !a.mayhemCurve, D: (a) => a.mayhemCurve && !a.agentBuy };
const R = { counts: {} };
for (const w of WS) {
  const Wd = WD[w], M = JSON.parse(fs.readFileSync(path.join(CD, `${w}.mayhem.json`), 'utf8'));
  for (const v of Wd.ven) { const idx = M.agentIdx[v.key] || []; v.agentSet = new Set(idx); v.mayhem = v.curve && idx.length > 0; }
  const c = { pump: 0, agentBuys: 0, othersOnMayhem: 0, rest: 0, agentSol: 0, pumpSol: 0, agentOnPools: 0 };
  for (const a of Wd.anchors) { if (!a.pump) continue; const ven = Wd.ven[a.v]; a.agentBuy = ven.agentSet.has(a.i); a.mayhemCurve = ven.mayhem; c.pump++; c.pumpSol += a.sol; if (a.agentBuy) { c.agentBuys++; c.agentSol += a.sol; if (!ven.curve) c.agentOnPools++; } else if (a.mayhemCurve) c.othersOnMayhem++; else c.rest++; }
  c.mayhemCurves = Wd.ven.filter((v) => v.mayhem).length; c.agentShareSol = c.agentSol / c.pumpSol; R.counts[w] = c; console.log(w, JSON.stringify(c));
}
function priorV(Wd, hs, field, mode) { const acc = new Map(); for (const v of Wd.ven) { if (!v.pumpVenue) continue; if (mode === 'NM' && v.mayhem) continue; const ty = mode === 'TY' && v.mayhem ? 'M' : v.curve ? 'C' : 'A'; for (let x = 0; x < v.bSlot.length; x++) { if (v.bS[x] < S_MIN) continue; for (let j = 0; j < 3; j++) { if (v.bSlot[x] + hs[j] > Wd.meta.b) continue; const k = ty + band(v.bS[x]) + ':' + j; let g = acc.get(k); if (!g) { g = []; acc.set(k, g); } g.push(v[field][x * 3 + j]); } } } const tab = new Map(); for (const [k, g] of acc) { if (g.length < PRIOR_MIN) continue; const s = Float64Array.from(g).sort(); tab.set(k, Float64Array.from({ length: 100 }, (_, i) => pct(s, (i + 0.5) / 100))); } return tab; }
function a2wK(Wd, ven, t, St, cfg, hs, field, tab, ty) { // a2wAt with an explicit venue-type letter for the prior key
  const tkey = ty + band(St), H = HS[cfg.h], xs = [];
  for (let j = 0; j < 3; j++) { const lim = t - 1 - hs[j], r = lastLE(ven.bSlot, 0, ven.bSlot.length, lim), lo = Math.max(0, r - NA + 1), m = r - lo + 1; const ord = Array.from({ length: m }, (_, x) => lo + x).sort((x, y) => ven[field][x * 3 + j] - ven[field][y * 3 + j]); const sv = Float64Array.from(ord, (b) => ven[field][b * 3 + j]), sw = Float64Array.from(ord, (b) => 2 ** (-(t - ven.bSlot[b]) / H)); let ne = 0; for (const x of sw) ne += x; const qv = QJ[j][cfg.qi[j]], pts = tab.get(tkey + ':' + j); if (ne >= NMIN) xs.push(wpct(sv, sw, m, ne, qv)); else if (pts) xs.push(pctMixed(sv, sw, m, ne, pts, 10, qv)); else return { L: LAUNCH, fb: 1 }; }
  return { L: clampC(xs, LADCAP), fb: 0 };
}
const PRI_NM = {}, PRI_TY = {}; for (const w of WS) { PRI_NM[w] = priorV(WD[w], [3, 7, 11], 'bR3', 'NM'); PRI_TY[w] = priorV(WD[w], [3, 7, 11], 'bR3', 'TY'); }
R.priorCells = Object.fromEntries(WS.map((w) => [w, { pump: PRI[w].size, noMayhem: PRI_NM[w].size, typed: PRI_TY[w].size }]));
const hitR = (ks, L) => { const h = sim(ks, L); return h ? { f: 1, k: h.k, own: (h.c - Math.max(ks[h.k - 1] - 1, 0)), d: ks[h.k - 1] - ks[0] } : { f: 0 }; };
const metr = (Y, m) => { const n = Y.length, F = Y.filter((x) => x.r[m].f); return { n, fill3: n ? F.length / n : null, fill1: n ? Y.filter((x) => x.r[m].k === 1).length / n : null, ownSol: F.reduce((z, x) => z + x.r[m].own, 0), ownSolCapped: F.reduce((z, x) => z + x.r[m].ownCap, 0) }; };
const verdict = (vs) => { const fails = []; for (const [p, v] of Object.entries(vs)) { if (v.dFill < -0.01) fails.push(`${p} (a) ${(v.dFill * 100).toFixed(2)}`); if (!(v.ratioCI[1] < 0.5)) fails.push(`${p} (b) ${v.ratioCI[1].toFixed(3)}`); } return { pass: !fails.length, fails }; };
const fmt = (x) => (x * 100).toFixed(2);
// ================= Ek 17: last-rung variants
const hitX = (ks, L, a) => { const h = sim(ks, L); if (!h) return { f: 0 }; const ex = h.c - Math.max(ks[h.k - 1] - 1, 0); return { f: 1, k: h.k, own: ex * a.sol, ownCap: ex * Math.min(a.sol, CAPA) }; };
const VAR = { a: (c) => c, b: (c) => c * 1.5, c: (c) => c * 2, d: (c) => Math.max(c, 0.06), e: (c) => Math.max(c, 0.08), f: (c) => Math.max(c, 0.10) };
const CAP50 = 0.5;
const mono = (L, cap) => { const out = []; let prev = 0; for (const x of L) { let y = Math.min(cap, Math.max(FLOOR, x)); if (y < prev) y = prev; out.push(y); prev = y; } return out; };
const ladV = (Wd, a, T, t, St, v, rungCap) => { const ven = Wd.ven[a.v]; if (isYoungAt(ven, a, t, St)) return mono(W75, rungCap); const L = a2wAt(Wd, ven, t, St, SEL[T], [3, 7, 11], 'bR3', PRI[T]).L; return mono([L[0], L[1], VAR[v](L[2])], rungCap); };
// ================= Ek 22: cap sweep for Auto (AutoM-75 (b)) on scope B, fresh reference, D = 0 and D = 20
// Same execution model, anchors, Auto ladder and McapTable as olcu-ek21-part.mjs; only the cap (limit P_seen x (1 + cap)) varies.
// Ladder limit at try j: min(P_ref (1 + c_j), P_seen (1 + cap)); try j lands at the end of slot R + 3 + 4j.
// Cap rules: fixed 10/15/20/30/50%, none (Infinity, reference only), and ladder- or state-dependent rules a..e.
const T22 = Date.now();
const ROT22 = { rot1: { W2: 'W1', W3: 'W2', W1: 'W3' }, rot2: { W1: 'W2', W2: 'W3', W3: 'W1' } };
const ROTLABEL = { rot1: 'W1->W2, W2->W3, W3->W1', rot2: 'W1->W3, W2->W1, W3->W2' };
// st: 'young' | 'older' | 'pool'; L: the Auto ladder (after the x1.5 last rung and the 100% rung clamp)
const RULES = {
  f10: () => 0.10, f15: () => 0.15, f20: () => 0.20, f30: () => 0.30, f50: () => 0.50, none: () => Infinity,
  a: (st, L) => Math.min(0.5, Math.max(0.15, 2 * L[2])),          // max(15%, 2 x last rung), at most 50%
  b: (st, L) => Math.min(0.5, L[2] + 0.10),                         // last rung + 10%, at most 50%
  c: (st) => (st === 'young' ? 0.5 : 0.2),                          // young curve 50%, else 20%
  d: (st, L) => (st === 'young' ? 0.5 : Math.min(0.3, Math.max(0.15, 2 * L[2]))), // young 50%, else max(15%, 2 x last) at most 30%
  e: (st) => (st === 'young' ? 0.5 : 0.15),                         // young curve 50%, else 15%
};
const RN = Object.keys(RULES);
function evalAnchor22(Wd, a, D) {
  const ven = Wd.ven[a.v], Rr = a.s + D, SR = Wd.S1[stAt(Wd, ven, Rr)];
  const ep = (L) => { const st = stAt(Wd, ven, L); return effp(Wd.S1[st], Wd.T1[st], a.Xo); };
  const Pseen = effp(a.Sq, a.Tq, a.Xo), Pref = ep(Rr), Pland = [0, 1, 2].map((j) => ep(Rr + 3 + 4 * j));
  const ladC = (L, cap) => { const capLim = Pseen * (1 + cap); for (let j = 0; j < L.length; j++) { const lr = Pref * (1 + L[j]), lim = Math.min(lr, capLim); if (Pland[j] <= lim) { const ex = Math.max(0, (lim - Math.max(Pland[j], Pref)) / Pref); return { f: 1, k: j + 1, own: ex * a.sol, ownCap: ex * Math.min(a.sol, CAPA), bind: capLim < lr ? 1 : 0 }; } } return { f: 0 }; };
  const single = (tol) => { const lim = Pseen * (1 + tol); return Pland[0] <= lim ? { f: 1, k: 1, own: (lim - Math.max(Pland[0], Pseen)) / Pseen * a.sol, ownCap: 0 } : { f: 0 }; };
  const young = isYoungAt(ven, a, Rr, SR), st = young ? 'young' : ven.curve ? 'older' : 'pool';
  const r = { McapTable: single(mcapTol(a.mcap)), auto: {} };
  for (const T of WS) {
    if (T === Wd.w) continue;
    const L = ladV(Wd, a, T, Rr, SR, 'b', LADCAP), o = { L, cap: {}, res: {} };
    for (const rn of RN) { const c = RULES[rn](st, L); o.cap[rn] = c; o.res[rn] = ladC(L, c); }
    r.auto[T] = o;
  }
  return { a, key: Wd.w + ':' + a.v, w: Wd.w, st, young, r };
}
const met22 = (Y, g) => { const n = Y.length; let f = 0, f1 = 0, own = 0, sol = 0, bind = 0; const byK = [0, 0, 0]; for (const y of Y) { sol += y.a.sol; const x = g(y); if (x && x.f) { f++; byK[x.k - 1]++; if (x.k === 1) f1++; own += x.own; bind += x.bind || 0; } } return { n, fill3: n ? f / n : null, fill1: n ? f1 / n : null, fills: f, fillsByTry: byK, ownSol: own, buySol: sol, capBoundFills: bind }; };
const cmp22 = (Y, gA, gB) => { const vm = new Map(); for (const y of Y) { let g = vm.get(y.key); if (!g) { g = [0, 0, 0, 0, 0]; vm.set(y.key, g); } g[0]++; const ra = gA(y), rb = gB(y); if (ra && ra.f) { g[1]++; g[2] += ra.own; } if (rb && rb.f) { g[3]++; g[4] += rb.own; } } const Vs = [...vm.values()]; const b = boot(Vs, (idx) => { let n = 0, fa = 0, oa = 0, fb = 0, ob = 0; for (const i of idx) { const g = Vs[i]; n += g[0]; fa += g[1]; oa += g[2]; fb += g[3]; ob += g[4]; } return [(fa - fb) / n, oa / ob]; }); return { venues: Vs.length, dFill: b.p0[0], dFillCI: b.ci((r) => r[0]), ratio: b.p0[1], ratioCI: b.ci((r) => r[1]) }; };
// cap distribution over anchors (anchor-weighted), and the worst-case overpay bound cap / (1 + cap)
function capDist(Y, gc) {
  const cs = Y.map(gc), n = cs.length, ov = Float64Array.from(cs, (c) => (c === Infinity ? 1 : c / (1 + c))).sort();
  const le = (x) => cs.filter((c) => c <= x + 1e-12).length / n;
  return { n, le15: le(0.15), le20: le(0.20), le30: le(0.30), mid30to50: cs.filter((c) => c > 0.30 + 1e-12 && c < 0.5 - 1e-12).length / n, at50: cs.filter((c) => Math.abs(c - 0.5) < 1e-12).length / n, capMedian: q(cs.filter(Number.isFinite), 0.5), overpayMedian: pct(ov, 0.5), overpayMax: ov[n - 1], overpayMean: sum(ov) / n };
}
// lost to the cap: the uncapped ladder fills, the capped one does not
const lostTo = (Y, gA, gN) => Y.filter((y) => { const x = gN(y), z = gA(y); return x.f && !z.f; }).length;
const O22 = { note: 'Ek 22 cap sweep. Scope B, fresh reference (single reference at anchor + D), Auto = AutoM-75 (b) with prior/config from another window, D = 0 and 20, anchor filter as olcu-ek21 (pump, a.s + D + 11 <= window end, agent buys removed). Ladder limit min(P_ref (1 + c_j), P_seen (1 + cap)). ownSol = sum over filled buys of (limit - max(landing, reference)) / reference x buy SOL: a CEILING on what could be taken between price and limit, never money actually taken. capBoundFills = fills whose limit was set by the cap, not by the rung. lostToCap = rows the uncapped ladder fills and the capped one does not. overpay = cap / (1 + cap), the worst-case overpay bound if the reference is written from a pushed price (an upper bound, not money taken).', rules: { f10: 'fixed 10%', f15: 'fixed 15%', f20: 'fixed 20%', f30: 'fixed 30%', f50: 'fixed 50% (today)', none: 'no cap (reference only)', a: 'max(15%, 2 x last rung), at most 50%', b: 'last rung + 10%, at most 50%', c: 'young curve 50%, else 20%', d: 'young curve 50%, else max(15%, 2 x last rung) at most 30%', e: 'young curve 50%, else 15%' }, models: {} };
for (const D of [0, 20]) {
  const tD = Date.now(), rowsW = {};
  for (const w of WS) { const Wd = WD[w]; rowsW[w] = []; for (const a of Wd.anchors) { if (!a.pump || a.s + D + 11 > Wd.meta.b || !SCOPES.B(a)) continue; rowsW[w].push(evalAnchor22(Wd, a, D)); } log('D' + D, w, 'rows', rowsW[w].length); }
  const gT = (y) => y.r.McapTable;
  const block = (Y, tOf, withCmp) => {
    const gA = (rn) => (y) => y.r.auto[tOf(y)].res[rn], o = { n: Y.length, McapTable: met22(Y, gT), rules: {} };
    for (const rn of RN) {
      const m = met22(Y, gA(rn));
      m.lostToCap = lostTo(Y, gA(rn), gA('none'));
      m.capDist = capDist(Y, (y) => y.r.auto[tOf(y)].cap[rn]);
      if (withCmp) { m.vsTable = cmp22(Y, gA(rn), gT); if (rn !== 'f50') m.vsCap50 = cmp22(Y, gA(rn), gA('f50')); }
      o.rules[rn] = m;
    }
    return o;
  };
  const res = { windows: {}, rotations: {}, byState: {} };
  for (const w of WS) { res.windows[w] = {}; for (const T of WS) if (T !== w) res.windows[w][T] = block(rowsW[w], () => T, true); }
  const ALL = WS.flatMap((w) => rowsW[w]);
  for (const [rn, map] of Object.entries(ROT22)) {
    const tOf = (y) => map[y.w];
    res.rotations[rn] = { label: ROTLABEL[rn], map, ...block(ALL, tOf, true) };
    res.byState[rn] = {};
    for (const st of ['young', 'older', 'pool']) {
      const Y = ALL.filter((y) => y.st === st);
      res.byState[rn][st] = { perWindowN: Object.fromEntries(WS.map((w) => [w, Y.filter((y) => y.w === w).length])), buySolShare: sum(Y.map((y) => y.a.sol)) / sum(ALL.map((y) => y.a.sol)), ...block(Y, tOf, true) };
    }
  }
  res.seconds = (Date.now() - tD) / 1000;
  O22.models['fresh_D' + D] = res;
  log('D' + D, 'done in', res.seconds, 's');
}
// sanity: cap 50% must reproduce Ek 21's stored Auto and McapTable numbers exactly
const E21 = JSON.parse(fs.readFileSync(path.join(OUTD, 'olcu2-ek21-kazanc.json'), 'utf8'));
O22.sanity = {}; let allMatch = true;
const eqv = (x, y) => Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x));
for (const D of [0, 20]) {
  const e = E21.models['fresh_D' + D], m = O22.models['fresh_D' + D];
  for (const rn of Object.keys(ROT22)) {
    const ea = e.rotations[rn].auto, ma = m.rotations[rn].rules.f50;
    const s = { n: [ea.n, ma.n], fill3: [ea.fill3, ma.fill3], fill1: [ea.fill1, ma.fill1], ownSol: [ea.ownSol, ma.ownSol], dFillVsTable: [ea.vsTable.dFill, ma.vsTable.dFill], ratioVsTable: [ea.vsTable.ratio, ma.vsTable.ratio] };
    s.match = Object.values(s).every(([x, y]) => eqv(x, y)); allMatch = allMatch && s.match; O22.sanity[`D${D} ${rn} auto`] = s;
  }
  const t = { n: [e.pooled.McapTable.n, m.rotations.rot1.McapTable.n], fill3: [e.pooled.McapTable.fill3, m.rotations.rot1.McapTable.fill3], ownSol: [e.pooled.McapTable.ownSol, m.rotations.rot1.McapTable.ownSol] };
  t.match = Object.values(t).every(([x, y]) => eqv(x, y)); allMatch = allMatch && t.match; O22.sanity[`D${D} table`] = t;
  for (const w of WS) for (const T of WS) if (T !== w) {
    const ea = e.windows[w].auto[T], ma = m.windows[w][T].rules.f50;
    const s = { fill3: [ea.fill3, ma.fill3], ownSol: [ea.ownSol, ma.ownSol] }; s.match = Object.values(s).every(([x, y]) => eqv(x, y)); allMatch = allMatch && s.match; O22.sanity[`D${D} ${T}>${w} auto`] = s;
  }
}
O22.sanityAllMatch = allMatch;
for (const [k, s] of Object.entries(O22.sanity)) console.log('sanity', k, s.match ? 'MATCH' : 'MISMATCH ' + JSON.stringify(s));
O22.totalSeconds = (Date.now() - T22) / 1000;
fs.writeFileSync(path.join(OUTD, 'olcu2-ek22-tavan.json'), JSON.stringify(O22, null, 1));
console.log('written', O22.totalSeconds, 's', 'allMatch', allMatch);
