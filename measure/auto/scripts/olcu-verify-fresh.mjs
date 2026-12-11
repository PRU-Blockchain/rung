// Independent check of the "fresh on-chain reference" model (report section Ek 14b), written without looking at
// the subagent's script. Read-only. Pump tokens only. No prior: A2w falls back to Launch when history is short.
// Usage: MEASURE_DATA_DIR=... node olcu-verify-fresh.mjs <W>
// Repository copy (measure/auto/scripts/): only the loader import and the windows.json path were changed. The feed-delay runs set
// LAG_SLOTS=0, 25, 50, 165 (results/decoded-blocks/feed-delay-excerpt.txt).
//
// Model. The user sees P_seen at the anchor (slot s) and signs after D slots. At R = s + D the program records the
// venue state (P_ref). Rungs are computed at R from the history visible at R. Try j lands at R + 3 + 4j and fills if
//   price(landing) <= min( P_ref * (1 + c_j), P_seen * (1 + CAP) ).
// Comparators (McapTab, Single15, Single30) are signed against P_seen and land at s + D + 3.
import fs from 'node:fs';
import path from 'node:path';
import { loadForRows } from '../../lib/load.mjs';
const WID = process.argv[2];
const W = JSON.parse(fs.readFileSync(new URL('../../windows.json', import.meta.url), 'utf8'))[WID];
const Q = [0.85, 0.95, 0.995], H = 300, FLOOR = 0.005, RULE_CAP = 1.0;
const LAUNCH = [0.10, 0.20, 0.30], FAST = [0.05, 0.10, 0.15], WIDE = [0.15, 0.40, 0.75];
const LAG_SLOTS = Number(process.env.LAG_SLOTS || 0);
const AGENT = 'BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s'; // the mayhem agent's user account (zero-fee trades)
const DS = [0, 5, 10, 20, 40, 80], CAPS = [0.30, 0.50, 1.00, Infinity];
const D = loadForRows(W.dir, W.a, W.b);
const V = [...D.venues.values()], vmap = new Map(V.map((v) => [v.key, v]));
const createSlot = new Map(D.creates.map((c) => [c.mint, c.slot]));
const bt = (s) => { const x = D.slotInfo.get(s); if (x) return x.bt; let d = 1; while (d < 200) { const y = D.slotInfo.get(s - d) || D.slotInfo.get(s + d); if (y) return y.bt; d++; } return 0; };
const lastAt = (slots, L) => { let lo = 0, hi = slots.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (slots[m] <= L) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
// Pool price reserve: PumpSwap prices with (WSOL vault balance + Pool.virtual_quote_reserves). The loader gives the vault
// balance only. V_MODE=est adds a per-pool estimate of that virtual amount (median over the pool's buys of
// dS*T1/dT - S0, from constant product; pools with fewer than 3 usable buys get the median of the other pools);
// V_MODE=flat adds 17.5 SOL to every pool; default none.
const V_MODE = process.env.V_MODE || 'none';
const med = (a) => { const o = [...a].sort((x, y) => x - y); return o.length ? o[o.length >> 1] : null; };
if (V_MODE !== 'none') {
  const ests = new Map();
  for (const v of V) {
    if (v.key[0] === 'C') continue;
    const xs = []; for (const t of v.tr) if (t.buy === true && t.dS >= 1e7 && t.dT > 0 && t.S0 > 0 && t.T1 > 0) xs.push(t.dS / 1.002 * t.T1 / t.dT - t.S0);
    if (xs.length >= 3) ests.set(v.key, med(xs));
  }
  const global = med([...ests.values()]);
  let nEst = 0, nPool = 0;
  for (const v of V) {
    if (v.key[0] === 'C') continue; nPool++;
    let add = V_MODE === 'flat' ? 17.5e9 : (ests.has(v.key) ? (nEst++, ests.get(v.key)) : global);
    if (!(add > -1e12)) add = 0;
    for (const t of v.tr) { t.S1raw = t.S1; if (t.S1 != null) t.S1 += add; if (t.S0 != null) t.S0 += add; }
  }
  const es = [...ests.values()].sort((x, y) => x - y);
  console.log(`# V_MODE ${V_MODE}: pools ${nPool}, with own estimate ${nEst}, estimate SOL p10/median/p90 ${(es[Math.floor(es.length * 0.1)] / 1e9).toFixed(2)} / ${(global / 1e9).toFixed(2)} / ${(es[Math.floor(es.length * 0.9)] / 1e9).toFixed(2)}`);
}
for (const v of V) {
  v.slots = v.tr.map((t) => t.slot);
  v.pos = new Map(); v.tr.forEach((t, i) => { const k = t.slot + ':' + t.idx; (v.pos.get(k) || v.pos.set(k, []).get(k)).push(i); });
  v.bSlot = []; v.bR = [[], [], []];
  v.tr.forEach((t) => {
    if (t.buy !== true || !(t.S1 > 0) || !(t.T1 > 0)) return;
    const p0 = t.S1 / t.T1; v.bSlot.push(t.slot);
    for (let j = 0; j < 3; j++) { const e = v.tr[lastAt(v.slots, t.slot + 3 + 4 * j)]; v.bR[j].push(e.S1 / e.T1 / p0 - 1); }
  });
  v.mint = v.key[0] === 'C' ? v.key.slice(2) : (v.tr.find((x) => x.mint) || {}).mint;
  v.mayhem = v.key[0] === 'C' && v.tr.some((t) => t.u === AGENT); // curve traded by pump.fun's mayhem agent in this window
}
function wpct(vals, wts, q) {
  const o = vals.map((x, i) => [x, wts[i]]).sort((a, b) => a[0] - b[0]); const Wt = o.reduce((s, x) => s + x[1], 0);
  let c = 0; const pos = o.map(([, w]) => { c += w; return (c - w / 2) / Wt; });
  if (q <= pos[0]) return o[0][0]; if (q >= pos[pos.length - 1]) return o[o.length - 1][0];
  for (let i = 1; i < o.length; i++) if (q <= pos[i]) return o[i - 1][0] + (o[i][0] - o[i - 1][0]) * (q - pos[i - 1]) / (pos[i] - pos[i - 1]);
}
function a2w(v, s) { // rungs from the history visible at slot s
  const L = []; let prev = 0;
  for (let j = 0; j < 3; j++) {
    const hi = lastAt(v.bSlot, s - 1 - 3 - 4 * j); if (hi + 1 < 8) return null;
    const lo = Math.max(0, hi - 99), vals = [], wts = []; let neff = 0;
    for (let b = lo; b <= hi; b++) { const w = 2 ** (-(s - v.bSlot[b]) / H); vals.push(v.bR[j][b]); wts.push(w); neff += w; }
    if (neff < 8) return null;
    let c = Math.min(RULE_CAP, Math.max(FLOOR, wpct(vals, wts, Q[j]))); if (c < prev) c = prev; L.push(c); prev = c;
  }
  return L;
}
const rows = JSON.parse(fs.readFileSync(path.join(process.env.MEASURE_DATA_DIR, `rows_${WID}.json`), 'utf8')).rows;
const EXCL = new Set((process.env.EXCL_POOLS || '').split(',').filter(Boolean).map((x) => 'A:' + x)); let nExcl = 0; // pools left out (sensitivity runs)
const acc = new Map();
const cell = (d, cap, st) => { const k = d + '|' + cap + '|' + st; let c = acc.get(k); if (!c) { c = { n: 0, fill: 0, fill1: 0, bind: 0, lost: 0, sol: 0, fb: 0, young: 0, solFb: 0, solYoung: 0, drift: 0, fsol: 0, tsol: 0 }; acc.set(k, c); } return c; };
let nPump = 0;
for (const r of rows) {
  if (!r.anc) continue;
  const v = vmap.get(r.v); let i = -1;
  if (EXCL.has(v.key)) { nExcl++; continue; }
  for (const c of v.pos.get(r.slot + ':' + r.idx) || []) { const t = v.tr[c]; if (t.buy === true && Math.abs(t.dS / 1e9 - r.sol) < 1e-12) { i = c; break; } }
  if (i < 0) continue;
  const t = v.tr[i];
  if (!((t.S1raw ?? t.S1) >= 1e6 && t.T1 > 0)) continue;
  const isCurve = v.key[0] === 'C';
  if (!(isCurve || (v.mint && v.mint.endsWith('pump')))) continue;
  nPump++;
  const X = Math.max(t.dS, 1e6), Pseen = (t.S1 + X) / t.T1;
  const grp = t.u === AGENT ? ['.agent'] : v.mayhem ? ['.mayhemOther', '.noAgent'] : ['.plain', '.noAgent'];
  const big = t.dS > 0.0125 * (t.S1 - t.dS); // the buy is larger than 1.25% of the SOL reserve it met
  const mc = (t.S1 / 1e9) / (t.T1 / 1e6) * 1e9 * W.sol, tol = mc < 1e6 ? 0.30 : mc < 1e7 ? 0.095 : mc < 5e7 ? 0.055 : 0.025;
  const cs = isCurve ? createSlot.get(v.mint) : null, bornIn = cs != null && cs >= W.a;
  for (const d of DS) {
    const R = t.slot + d, eR = v.tr[lastAt(v.slots, R)], Pref = (eR.S1 + X) / eR.T1;
    const kl = [0, 1, 2].map((j) => { const e = v.tr[lastAt(v.slots, R + 3 + 4 * j)]; return (e.S1 + X) / e.T1 / Pref; }); // landing price over the reference
    const seenOverRef = Pseen / Pref;
    const young = isCurve && (bornIn ? (R >= cs && bt(R) - bt(cs) <= 600) : eR.S1 / 1e9 < 40);
    let L = null, fb = 0; if (young) L = WIDE; else { L = a2w(v, R - LAG_SLOTS); if (!L) { L = LAUNCH; fb = 1; } } // LAG_SLOTS: the rule only sees trades up to that many slots ago (a delayed data feed)
    const lastFloor = (f) => [L[0], L[1], Math.max(L[2], f)]; // same ladder, last rung at least f (a safety rung)
    const lastTimes = (m) => young ? L : [L[0], L[1], Math.min(RULE_CAP, L[2] * m)]; // measured ladders only: last rung times m (the young-curve ladder 15-40-75 is left as it is)
    for (const [st, LL] of [['AutoM75', L], ['AutoM75m15', lastTimes(1.5)], ['AutoM75m20', lastTimes(2)], ['AutoM75f6', lastFloor(0.06)], ['AutoM75f8', lastFloor(0.08)], ['AutoM75f10', lastFloor(0.10)], ['LaunchF', LAUNCH], ['FastF', FAST]]) {
      let freeFill = false; for (let j = 0; j < 3; j++) if (kl[j] <= 1 + LL[j]) { freeFill = true; break; }
      for (const cap of CAPS) {
        const cells = [cell(d, cap, st)]; if (st.startsWith('AutoM75') || st === 'LaunchF' || st === 'FastF') cells.push(cell(d, cap, st + (big ? '.big' : '.small')), cell(d, cap, st + (isCurve ? '.curve' : '.pool')), ...grp.map((g) => cell(d, cap, st + g)));
        const capLim = (1 + cap) * seenOverRef;
        for (const c of cells) {
          c.n++; c.tsol += r.sol; if (st === 'AutoM75') { c.fb += fb; c.young += young ? 1 : 0; }
          let hit = false;
          for (let j = 0; j < 3; j++) {
            const lim = Math.min(1 + LL[j], capLim);
            if (kl[j] <= lim) {
              hit = true; c.fill++; if (j === 0) c.fill1++; if (j === 2) c.fill3 = (c.fill3 || 0) + 1; if (capLim < 1 + LL[j]) c.bind++;
              const ex = Math.max(0, lim - Math.max(kl[j], 1)) * r.sol; c.sol += ex;
              if (st === 'AutoM75') { if (fb) c.solFb += ex; if (young) c.solYoung += ex; }
              c.drift += (kl[j] / seenOverRef - 1) * r.sol; c.fsol += r.sol; // price paid over the seen price, weighted by SOL
              break;
            }
          }
          if (!hit && freeFill) c.lost++;
        }
      }
    }
    const k0 = kl[0] / seenOverRef; // landing at s + D + 3 over the seen price
    for (const [st, tl] of [['McapTab', tol], ['Single15', 0.15], ['Single30', 0.30]]) for (const c of [cell(d, 'seen', st), cell(d, 'seen', st + (big ? '.big' : '.small')), cell(d, 'seen', st + (isCurve ? '.curve' : '.pool')), ...grp.map((g) => cell(d, 'seen', st + g))]) { c.n++; c.tsol += r.sol; if (k0 <= 1 + tl) { c.fill++; c.fill1++; c.sol += (tl - Math.max(k0 - 1, 0)) * r.sol; c.drift += (k0 - 1) * r.sol; c.fsol += r.sol; } }
  }
}
const pc = (a, b) => (a / b * 100).toFixed(2);
console.log(`# ${WID} pump anchors ${nPump}` + (EXCL.size ? ` (left out ${nExcl} anchors in ${EXCL.size} pools)` : ''));
for (const d of DS) {
  const m = acc.get(d + '|seen|McapTab');
  for (const st of ['McapTab', 'Single15', 'Single30']) { const c = acc.get(d + '|seen|' + st); console.log(WID, 'D', String(d).padStart(2), 'seen    ', st.padEnd(8), 'fill', pc(c.fill, c.n), 'sol', c.sol.toFixed(0)); }
  for (const st of ['AutoM75', 'LaunchF', 'FastF']) for (const cap of CAPS) {
    const c = acc.get(d + '|' + cap + '|' + st);
    console.log(WID, 'D', String(d).padStart(2), ('cap' + (cap === Infinity ? 'inf' : cap * 100)).padEnd(8), st.padEnd(8), 'fill', pc(c.fill, c.n), 'fill1', pc(c.fill1, c.n), 'capBind%', pc(c.bind, c.n), 'lostToCap%', pc(c.lost, c.n), 'sol', c.sol.toFixed(0),
      'dFill', ((c.fill / c.n - m.fill / m.n) * 100).toFixed(2), 'solRatio', (c.sol / m.sol).toFixed(3), st === 'AutoM75' ? `fb% ${pc(c.fb, c.n)} young% ${pc(c.young, c.n)} solFb ${c.solFb.toFixed(0)} solYoung ${c.solYoung.toFixed(0)}` : '');
  }
  // price paid over the seen price (SOL-weighted mean over fills), and the split by buy size against the reserve
  for (const [cap, st] of [['seen', 'McapTab'], [0.3, 'AutoM75'], [1, 'AutoM75'], [Infinity, 'AutoM75'], [0.5, 'AutoM75'], [0.5, 'AutoM75m15'], [0.5, 'AutoM75m20'], [0.5, 'AutoM75f6'], [0.5, 'AutoM75f8'], [0.5, 'AutoM75f10'], [1, 'AutoM75f10'], [0.5, 'LaunchF'], [0.5, 'FastF']]) for (const suf of ['', '.big', '.small', '.curve', '.pool', '.agent', '.mayhemOther', '.plain', '.noAgent']) {
    const c = acc.get(d + '|' + cap + '|' + st + suf); if (!c) continue;
    console.log(WID, 'D', String(d).padStart(2), 'PAID', ('cap' + (cap === Infinity ? 'inf' : cap === 'seen' ? 'seen' : cap * 100)).padEnd(8), (st + suf).padEnd(14), 'n', c.n, 'share%', pc(c.n, m.n), 'solShare%', pc(c.tsol, m.tsol), 'fill', pc(c.fill, c.n), 'filledSolShare%', pc(c.fsol, c.tsol), 'thirdTry%', pc(c.fill3 || 0, c.fill), 'dFill', ((c.fill / c.n - (acc.get(d + '|seen|McapTab' + suf) || m).fill / (acc.get(d + '|seen|McapTab' + suf) || m).n) * 100).toFixed(2), 'solRatio', (c.sol / (acc.get(d + '|seen|McapTab' + suf) || m).sol).toFixed(3), 'paidOverSeen%', (c.drift / c.fsol * 100).toFixed(3), 'driftSOL', c.drift.toFixed(1), 'ownRungSOL', c.sol.toFixed(0));
  }
}
