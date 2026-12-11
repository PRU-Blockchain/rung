// cgk3 (final v2, 10 Dec 2026): copy of cgk2-lib.mjs plus intra-slot ordering from CoinGecko rows alone (orderSlots below), used
// when opt.order is true for venues whose per-row states do not depend on row order (standard curves: protocol k; pools: reference
// k + fee model). Mayhem curves (token tracking) and average-price paths keep the published order. Stats in st.orderStats.
// cgk2 (v2 replay, 10 Dec 2026): copy of cgk-lib.mjs plus the validated pool fee model (opt.feeModel), see poolStateV2 below.
// What a CoinGecko PumpSwap row's SOL amount is (measured on November chain data, cgk2-chainfees.mjs):
//   buy : the SOL that entered the pool vault = net x (1 + lp)   (protocol and creator fees leave the pool and are not in the row)
//   sell: the SOL the seller received        = gross x (1 - lp - protocol - creator)
// Fee rates: Pump Fees FeeConfig of PumpSwap, tier by the pool's market cap before the trade (effective quote x 1e9 supply / base);
// non-canonical pools: flatFees. Reserves: closed form with the given effective k. No network.
//
// cgk audit (10 Dec 2026): a copy of lines 1-55 of cg-state-lib.mjs (cgVenue and helpers), unchanged except ONE addition in the pool
// branch: if opt.kPool (effective k in SOL x UI tokens) is given, the pool is rebuilt by the same closed form with that k instead of
// the row-pair estimate (method 'closed form, given k (<opt.kLabel>)'); no other line differs. cg-state-lib.mjs is not modified.
// Original header:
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
  // diagnosis only (opt.orderOf: Map sig -> chain transaction index): order rows inside a slot as the chain did
  const oi = (r) => (opt.orderOf && opt.orderOf.has(r.sig) ? opt.orderOf.get(r.sig) : null);
  R.sort((x, y) => x.slot - y.slot || (opt.orderOf && x.sig !== y.sig && oi(x) != null && oi(y) != null ? oi(x) - oi(y) : 0) || (x.sig === y.sig ? x.sub - y.sub : x.k - y.k));
  const n = R.length; if (!n) return null;
  const p = R.map((r) => r.sol / r.tok), sg = R.map((r) => (r.buy ? 1 : -1));
  const Ccum = new Float64Array(n); let c = 0; for (let i = 0; i < n; i++) { c += sg[i] * R[i].tok; Ccum[i] = c; }
  const Tstar = []; // pair estimates of the token reserve before the first row (T* in T1_i = T* - C_i)
  for (let i = 0; i + 1 < n; i++) { if (R[i].agent) continue; let net = sg[i] * R[i].sol;
    for (let j = i + 1; j < n && j <= i + SPAN_MAX; j++) { if (R[j].agent) break; const dp = p[i] - p[j];
      if (Math.abs(dp) / p[i] >= DP_MIN) { const ts = (p[i] * Ccum[i] - p[j] * Ccum[j] - net) / dp; if (ts > Ccum[i] && ts > Ccum[j]) Tstar.push([i, ts]); break; }
      net += sg[j] * R[j].sol; } }
  const S = new Float64Array(n), T = new Float64Array(n); let method, PRE = null;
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
  else if (opt.feeModel) { method = 'closed form, reference k + fee model'; const o = poolStateV2(R, opt.feeModel); for (let i = 0; i < n; i++) { S[i] = o.S[i]; T[i] = o.T[i]; } PRE = o.P0; }
  else if (opt.kPool > 0) { method = `closed form, given k (${opt.kLabel || 'given'})`; const ke = opt.kPool;
    // sensitivity only (opt.wedge): remove half the pool's median buy/sell price gap from each row's average price
    let pc = p; if (opt.wedge) { const g = []; for (let i = 0; i + 1 < n; i++) if (R[i].buy !== R[i + 1].buy) g.push((R[i].buy ? p[i] / p[i + 1] : p[i + 1] / p[i]) - 1);
      const w = g.length >= 5 ? Math.max(0, med(g)) : 0; pc = p.map((x, i) => (R[i].buy ? x / (1 + w / 2) : x * (1 + w / 2))); method += ', wedge-corrected'; }
    for (let i = 0; i < n; i++) { const r = R[i], rt = Math.sqrt(r.sol * r.sol + 4 * pc[i] * ke); S[i] = r.buy ? (r.sol + rt) / 2 : (-r.sol + rt) / 2; T[i] = ke / S[i]; } }
  else { method = 'closed form, effective k from row pairs'; const ks = Tstar.map(([i, ts]) => { const T1 = ts - Ccum[i], S0 = p[i] * T1, T0 = T1 + sg[i] * R[i].tok; return S0 * T0; }).filter((x) => x > 0);
    const ke = med(ks); if (ke == null) { const o = priceOnly(v, R, p, 'average-price path (pool, no usable pair)'); return finishCg(v, o.R, o.S, o.T, o.method, created, 0, W); }
    for (let i = 0; i < n; i++) { const r = R[i], rt = Math.sqrt(r.sol * r.sol + 4 * p[i] * ke); S[i] = r.buy ? (r.sol + rt) / 2 : (-r.sol + rt) / 2; T[i] = ke / S[i]; } }
  // intra-slot ordering (opt.order): only where states are per-row and order-free
  let orderStats = null;
  if (opt.order && (method === 'closed form, protocol k' || method === 'closed form, reference k + fee model')) {
    if (method === 'closed form, protocol k') PRE = Float64Array.from(R, (r, i) => (r.buy ? S[i] - r.sol : S[i] + r.sol));
    const tol = method === 'closed form, protocol k' ? (opt.tolCurve ?? 1e-6) : { move: opt.tolPoolMove ?? 0.25 };
    const o = orderSlots(R, S, T, PRE, S, tol); orderStats = o.stats;
    R = o.perm.map((q) => R[q]); const S2 = Float64Array.from(o.perm, (q) => S[q]), T2 = Float64Array.from(o.perm, (q) => T[q]);
    const st = finishCg(v, R, S2, T2, method, created, Tstar.length, W); st.orderStats = orderStats; st.pre = Float64Array.from(o.perm, (q) => PRE[q]); return st; }
  return finishCg(v, R, S, T, method, created, Tstar.length, W);
}

// ---------- v2 pool fee model
// cfg: the decoded AMM FeeConfig from cg-replay-v2-rpc.json ({ flatFees, feeTiers:[{thresholdLamports, fees:{lp,protocol,creator}}] })
export function feeFor(cfg, mcapSol, canonical) {
  if (canonical === false) { const f = cfg.flatFees; return { lp: f.lp / 1e4, total: (f.lp + f.protocol + f.creator) / 1e4 }; }
  let f = cfg.feeTiers[0].fees; for (const t of cfg.feeTiers) if (Number(t.thresholdLamports) / 1e9 <= mcapSol) f = t.fees;
  return { lp: f.lp / 1e4, total: (f.lp + f.protocol + f.creator) / 1e4 };
}
// R: rows (sol, tok in UI units, buy) in chain order; fm: { k, cfg, canonical }. Returns post-trade effective reserves per row.
export function poolStateV2(R, fm) {
  const n = R.length, S = new Float64Array(n), T = new Float64Array(n), P0 = new Float64Array(n), k = fm.k;
  const pre = (r, f) => { if (r.buy) { const q = r.sol / (1 + f.lp); return (-q + Math.sqrt(q * q + 4 * k * q / r.tok)) / 2; }
    const g = r.sol / (1 - f.total); return (g + Math.sqrt(g * g + 4 * g * k / r.tok)) / 2; };
  for (let i = 0; i < n; i++) { const r = R[i];
    let f = feeFor(fm.cfg, Math.sqrt(k * (r.sol / r.tok)) / (k / Math.sqrt(k * (r.sol / r.tok))) * 1e9, fm.canonical); // first guess: spot ~ average price
    let S0 = pre(r, f); const f2 = feeFor(fm.cfg, S0 / (k / S0) * 1e9, fm.canonical); if (f2.total !== f.total || f2.lp !== f.lp) { f = f2; S0 = pre(r, f); }
    const T0 = k / S0;
    if (r.buy) { S[i] = S0 + r.sol; T[i] = T0 - r.tok; } else { S[i] = S0 - r.sol / (1 - f.total) * (1 - f.lp); T[i] = T0 + r.tok; }
    if (!(T[i] > 0) || !(S[i] > 0)) { S[i] = S0; T[i] = T0; } P0[i] = S0; }
  return { S, T, P0 };
}
// ---------- intra-slot ordering by chaining states (no chain data)
// pre[i], post[i]: effective SOL reserve before/after row i. Inside one slot, row b follows row a when post[a] = pre[b] within the
// relative tolerance tol AND no other row of the slot is also within tol (unique link both ways). Outcomes per slot with rows from
// >= 2 transactions:
//   'full'     : the links form one path through every row -> rows put in that order;
//   'last only': exactly one row has no successor and every other row has one -> that row is moved to the end, the rest keep the
//                published order (the slot-end state is what the replay reads);
//   'fallback' : anything else (no link, two candidates, a break, a cycle) -> published order kept and counted.
// Rows of the same transaction keep their relative order (sub) inside the chain because each is linked on its own states.
// tol: number = relative tolerance on the reserve; or { move: a } = the gap must be at most a x the smaller of the two rows' own
// reserve change (pools: a row's own move can be far below the fee-model noise, then no link is made and the slot falls back).
export function orderSlots(R, S, T, pre, post, tol) {
  const near = typeof tol === 'number' ? (a, b) => Math.abs(post[a] - pre[b]) <= tol * Math.max(pre[b], 1e-12)
    : (a, b) => Math.abs(post[a] - pre[b]) <= tol.move * Math.min(Math.abs(post[a] - pre[a]), Math.abs(post[b] - pre[b]));
  const n = R.length, st = { multiSlots: 0, full: 0, lastOnly: 0, fallback: 0, fallbackWhy: {}, rowsInMulti: 0, bySize: {} };
  const perm = []; let i = 0;
  while (i < n) { let j = i; while (j < n && R[j].slot === R[i].slot) j++;
    const idx = []; for (let q = i; q < j; q++) idx.push(q);
    if (new Set(idx.map((q) => R[q].sig)).size >= 2) { st.multiSlots++; st.rowsInMulti += idx.length; const m = idx.length, sz = m === 2 ? '2' : m === 3 ? '3' : m <= 5 ? '4-5' : '6+';
      const B = (st.bySize[sz] ||= { slots: 0, full: 0, lastOnly: 0, fallback: 0 }); B.slots++;
      const succ = new Map(), pred = new Map(); let ambiguous = false;
      for (const a of idx) { const c = idx.filter((b) => b !== a && near(a, b)); if (c.length > 1) ambiguous = true; else if (c.length === 1) succ.set(a, c[0]); }
      for (const [a, b] of succ) { if (pred.has(b)) ambiguous = true; else pred.set(b, a); }
      const why = (w) => { st.fallback++; B.fallback++; st.fallbackWhy[w] = (st.fallbackWhy[w] || 0) + 1; perm.push(...idx); };
      if (ambiguous) why('two candidates for one link');
      else { const ends = idx.filter((a) => !succ.has(a)), starts = idx.filter((a) => !pred.has(a));
        if (ends.length === 1 && starts.length === 1) { const path = [starts[0]]; const seen = new Set(path); let cur = starts[0];
          while (succ.has(cur) && !seen.has(succ.get(cur))) { cur = succ.get(cur); path.push(cur); seen.add(cur); }
          if (path.length === m) { st.full++; B.full++; perm.push(...path); } else if (ends.length === 1) { st.lastOnly++; B.lastOnly++; perm.push(...idx.filter((q) => q !== ends[0]), ends[0]); } else why('break'); }
        else if (ends.length === 1) { st.lastOnly++; B.lastOnly++; perm.push(...idx.filter((q) => q !== ends[0]), ends[0]); }
        else why(ends.length === 0 ? 'cycle (no row without successor)' : 'no unique last (missing or unmatched rows)'); } }
    else perm.push(...idx);
    i = j; }
  return { perm, stats: st };
}
