// CoinGecko /trades rows of ONE venue -> the post-trade state (S SOL, T tokens, UI units) of every row, and from it the
// trade list the rule needs ({ slot, isBuy, priceAfter }).
//
// Port of `cgVenue` in ~/.rung-tools/cg-state-lib.mjs (8 Dec 2026), kept line for line so that the replay helper reproduces
// cg-replay.mjs; test/reconstruct.test.ts checks this port against that file on the fixture venues. The one addition is the
// `k` option: when the caller knows the venue's constant product from the chain (curve: virtual SOL x virtual tokens;
// PumpSwap: (vault SOL + virtual_quote_reserves) x vault tokens), every row is solved with that k instead of the protocol
// constant (curve) or the pair estimate (pool). The ladder service uses it; the replay helper does not, by default.
//
//   standard curve : closed form with k = 30 SOL x 1.073e9 tokens. A row's SOL is the net amount that moved the curve, so
//                    S1 = (sol + sqrt(sol^2 + 4 p k)) / 2 for a buy, (-sol + sqrt(...)) / 2 for a sell, T1 = k / S1.
//                    Exact on standard curves (cg-yapilabilirlik.md F, E).
//   mayhem curve   : the mayhem agent's fee-free trades break constant product; the virtual token reserve is tracked
//                    instead. Approximate (median price error ~10%, section F/G); the ladder service never uses it.
//   pool           : effective constant product; k from pairs of rows (median), or the chain's k when given.
//
// Two corrections of the final v2 replay (cg-replay-v2.md, 10 Dec 2026) are on by default; `legacy: true` switches both off
// and gives the method above, line for line (the parity tests against cg-state-lib.mjs / cg-replay.mjs use it):
//   1. PumpSwap fee model (`poolFees`, with the chain's k): a CoinGecko pool row's SOL is NOT the same thing for both sides.
//      Buy: the SOL that entered the pool vault = net x (1 + LP fee) (protocol and creator fees leave the pool). Sell: the
//      SOL the seller received = gross x (1 - LP - protocol - creator). The fee tier is the FeeConfig tier of the pool's
//      market cap before the trade (effective SOL reserve x 1e9 supply / token reserve); non-canonical pools pay the flat
//      fees. Port of cgk3-lib.mjs `poolStateV2` / `feeFor`. Not valid on mayhem pools: there it is used but the state is
//      marked approximate and not ordered.
//   2. Intra-slot ordering: CoinGecko rows carry no position inside the block, so rows of one slot are put in the order
//      their own states chain (one row's post-trade SOL reserve = another's pre-trade reserve). Port of cgk3-lib.mjs
//      `orderSlots`. Applied where every row's state is order-free: standard curves (protocol or chain k) and pools on the
//      fee model; never on mayhem curves, mayhem pools or the average-price paths.

import { pickFeeTier } from "@rung/client";
import type { FeeConfig } from "@rung/client";
import type { CgTradeRow, VenueType } from "./types.ts";

/** Fee payer of the pump.fun mayhem agent's trades (cg-yapilabilirlik.md G). */
export const AGENT_PAYER = "Gygj9QQby4j2jryqyqBHvLP7ctv2SaANgh4sCb69BUpA";
export const WSOL = "So11111111111111111111111111111111111111112";
/** Standard pump.fun curve: virtual SOL x virtual tokens = 30 SOL x 1.073e9 tokens (UI units). */
export const CURVE_K = 30 * 1.073e9;
/** Seconds per slot measured on the D1/W windows (770 s / 3,599 slots), as cg-state-lib.mjs. */
export const SLOT_SECONDS = 770 / 3599;

export interface Row {
  k: number;
  slot: number;
  /** Block time, unix seconds. */
  ts: number;
  sig: string;
  buy: boolean;
  agent: boolean;
  /** SOL leg (UI units). */
  sol: number;
  /** Token leg (UI units). */
  tok: number;
  /** Index of the swap inside its transaction (4th field of the row id). */
  sub: number;
}

export type ReconstructMethod =
  | "closed form, protocol k"
  | "closed form, chain k"
  | "closed form, chain k + fee model"
  | "closed form, effective k from row pairs"
  | "token tracking (mayhem)"
  | "average-price path (mayhem, no usable pair)"
  | "average-price path (pool, no usable pair)";

/** The parts of Pump's PumpSwap FeeConfig the fee model reads (client `decodeFeeConfig` gives a superset). */
export type PoolFeeTable = Pick<FeeConfig, "flatFees" | "feeTiers">;

export interface PoolFeeModel {
  feeConfig: PoolFeeTable;
  /** False for a pool that is not the mint's canonical PumpSwap pool (flat fees). Default true. */
  canonical?: boolean;
  /** The pool's mayhem flag: the fee model is not valid there; the state is marked approximate and not ordered. */
  mayhem?: boolean;
}

/** Outcome of the intra-slot ordering over one venue (slots with rows from at least two transactions). */
export interface SlotOrdering {
  multiRowSlots: number;
  /** The links form one path through every row: rows put in that order. */
  fullChain: number;
  /** Only the last row is known: it is moved to the end, the others keep the published order. */
  lastOnly: number;
  /** Anything else: the published order is kept. */
  fallback: number;
  fallbackWhy: Record<string, number>;
}

export interface VenueState {
  method: ReconstructMethod;
  rows: Row[];
  slots: Int32Array;
  S: Float64Array;
  T: Float64Array;
  /** Pair estimates used (0 on the average-price paths). */
  pairs: number;
  /** The rule's trade list, chronological. */
  trades: { slot: number; isBuy: boolean; priceAfter: number }[];
  buyIdx: number[];
  /** True when a row comes from the mayhem agent (a curve in mayhem mode). */
  mayhem: boolean;
  /** True when the prices are approximate: mayhem curve, average-price path, or a mayhem pool on the fee model. */
  approximate: boolean;
  /** Intra-slot ordering counts; null when the ordering was not applied (legacy, or a method it does not apply to). */
  slotOrdering: SlotOrdering | null;
}

/** True when a row's SOL side is wrapped SOL (the only rows Rung uses; loadNoChainWindow drops the others). */
export function isSolQuoted(d: CgTradeRow): boolean {
  const x = d?.attributes;
  if (!x) return false;
  return x.kind === "buy" ? x.from_token_address === WSOL : x.to_token_address === WSOL;
}

/** Row id without its last field (the indexing time), i.e. network_block_tx_index: the same swap in two responses. */
export function rowKey(d: CgTradeRow): string {
  return String(d.id ?? "").split("_").slice(0, 4).join("_");
}

export interface ReconstructOptions {
  /** Keep rows with a <= slot <= b (cg-replay's window); default: all. */
  a?: number;
  b?: number;
  /** Constant product from the chain (SOL x tokens, UI units). Not used on mayhem curves. */
  k?: number;
  /** PumpSwap fee model (pools with `k` only; ignored with `legacy`). Without it a pool with `k` is solved by k alone. */
  poolFees?: PoolFeeModel;
  /** The method before the v2 corrections: published order inside a slot, no fee model. Default false. */
  legacy?: boolean;
  DP_MIN?: number;
  SPAN_MAX?: number;
}

/** Ordering tolerances of cgk3-lib.mjs: curves relative 1e-6; pools: gap <= 0.25 x the smaller of the two rows' own moves. */
export const ORDER_TOL_CURVE = 1e-6;
export const ORDER_TOL_POOL_MOVE = 0.25;

const med = (a: number[]): number | null => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};

function finish(
  method: ReconstructMethod,
  R: Row[],
  S: Float64Array,
  T: Float64Array,
  pairs: number,
  mayhem: boolean,
  extra: { approximate?: boolean; slotOrdering?: SlotOrdering | null } = {},
): VenueState {
  const trades = R.map((r, i) => ({ slot: r.slot, isBuy: r.buy, priceAfter: S[i] / T[i] }));
  const buyIdx: number[] = [];
  for (let i = 0; i < R.length; i++) if (R[i].buy) buyIdx.push(i);
  const approximate = extra.approximate ?? (mayhem || method.startsWith("average"));
  return { method, rows: R, slots: Int32Array.from(R.map((r) => r.slot)), S, T, pairs, trades, buyIdx, mayhem, approximate, slotOrdering: extra.slotOrdering ?? null };
}

// ---------- v2 pool fee model (cgk3-lib.mjs feeFor / poolStateV2)

/** Fee rates (fractions) of a pool trade: the FeeConfig tier of the market cap (SOL, 1e9 supply); flat fees off-canonical. */
export function poolFeeRates(cfg: PoolFeeTable, mcapSol: number, canonical: boolean): { lp: number; total: number } {
  let f;
  if (canonical === false) f = cfg.flatFees;
  else {
    const x = mcapSol * 1e9;
    // threshold <= x  <=>  threshold <= floor(x) for whole thresholds; NaN -> first tier, Infinity -> last (as the research's loop)
    const lamports = Number.isFinite(x) ? BigInt(Math.floor(Math.max(0, x))) : x > 0 ? 1n << 127n : 0n;
    f = pickFeeTier(cfg as FeeConfig, lamports);
  }
  return { lp: Number(f.lpFeeBps) / 1e4, total: Number(f.lpFeeBps + f.protocolFeeBps + f.creatorFeeBps) / 1e4 };
}

/**
 * Rows (sol, tok in UI units, buy) -> post-trade effective reserves per row (S, T) and the pre-trade SOL reserve (P0), each
 * row solved on its own with the reference k: buy net = sol / (1 + lp), S0 from the constant product, S1 = S0 + sol,
 * T1 = T0 - tok; sell gross = sol / (1 - total), S1 = S0 - gross x (1 - lp), T1 = T0 + tok. Tier from the market cap at
 * the average price first, then once more at S0. Port of cgk3-lib.mjs `poolStateV2`, same arithmetic.
 */
export function poolStateV2(R: readonly Row[], fm: { k: number; feeConfig: PoolFeeTable; canonical?: boolean }) {
  const n = R.length;
  const S = new Float64Array(n);
  const T = new Float64Array(n);
  const P0 = new Float64Array(n);
  const k = fm.k;
  const canonical = fm.canonical !== false;
  const pre = (r: Row, f: { lp: number; total: number }) => {
    if (r.buy) {
      const q = r.sol / (1 + f.lp);
      return (-q + Math.sqrt(q * q + (4 * k * q) / r.tok)) / 2;
    }
    const g = r.sol / (1 - f.total);
    return (g + Math.sqrt(g * g + (4 * g * k) / r.tok)) / 2;
  };
  for (let i = 0; i < n; i++) {
    const r = R[i];
    let f = poolFeeRates(fm.feeConfig, (Math.sqrt(k * (r.sol / r.tok)) / (k / Math.sqrt(k * (r.sol / r.tok)))) * 1e9, canonical); // first guess: spot ~ average price
    let S0 = pre(r, f);
    const f2 = poolFeeRates(fm.feeConfig, (S0 / (k / S0)) * 1e9, canonical);
    if (f2.total !== f.total || f2.lp !== f.lp) {
      f = f2;
      S0 = pre(r, f);
    }
    const T0 = k / S0;
    if (r.buy) {
      S[i] = S0 + r.sol;
      T[i] = T0 - r.tok;
    } else {
      S[i] = S0 - (r.sol / (1 - f.total)) * (1 - f.lp);
      T[i] = T0 + r.tok;
    }
    if (!(T[i] > 0) || !(S[i] > 0)) {
      S[i] = S0;
      T[i] = T0;
    }
    P0[i] = S0;
  }
  return { S, T, P0 };
}

// ---------- intra-slot ordering by chaining states (cgk3-lib.mjs orderSlots)

/**
 * pre[i], post[i]: effective SOL reserve before / after row i; rows sorted by slot. Inside one slot, row b follows row a when
 * post[a] = pre[b] within the tolerance AND no other row of the slot is also within it (unique link both ways). `tol`: a
 * number = relative tolerance on the reserve (curves); `{ move }` = the gap must be at most move x the smaller of the two
 * rows' own reserve changes (pools). Returns the permutation (indices into R) and the counts. Port of cgk3-lib.mjs.
 */
export function orderSlots(R: readonly Pick<Row, "slot" | "sig">[], pre: ArrayLike<number>, post: ArrayLike<number>, tol: number | { move: number }) {
  const near =
    typeof tol === "number"
      ? (a: number, b: number) => Math.abs(post[a] - pre[b]) <= tol * Math.max(pre[b], 1e-12)
      : (a: number, b: number) => Math.abs(post[a] - pre[b]) <= tol.move * Math.min(Math.abs(post[a] - pre[a]), Math.abs(post[b] - pre[b]));
  const n = R.length;
  const stats: SlotOrdering = { multiRowSlots: 0, fullChain: 0, lastOnly: 0, fallback: 0, fallbackWhy: {} };
  const perm: number[] = [];
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && R[j].slot === R[i].slot) j++;
    const idx: number[] = [];
    for (let q = i; q < j; q++) idx.push(q);
    if (new Set(idx.map((q) => R[q].sig)).size >= 2) {
      stats.multiRowSlots++;
      const m = idx.length;
      const succ = new Map<number, number>();
      const pred = new Map<number, number>();
      let ambiguous = false;
      for (const a of idx) {
        const c = idx.filter((b) => b !== a && near(a, b));
        if (c.length > 1) ambiguous = true;
        else if (c.length === 1) succ.set(a, c[0]);
      }
      for (const [a, b] of succ) {
        if (pred.has(b)) ambiguous = true;
        else pred.set(b, a);
      }
      const why = (w: string) => {
        stats.fallback++;
        stats.fallbackWhy[w] = (stats.fallbackWhy[w] || 0) + 1;
        perm.push(...idx);
      };
      const lastOnly = (end: number) => {
        stats.lastOnly++;
        perm.push(...idx.filter((q) => q !== end), end);
      };
      if (ambiguous) why("two candidates for one link");
      else {
        const ends = idx.filter((a) => !succ.has(a));
        const starts = idx.filter((a) => !pred.has(a));
        if (ends.length === 1 && starts.length === 1) {
          const path = [starts[0]];
          const seen = new Set(path);
          let cur = starts[0];
          while (succ.has(cur) && !seen.has(succ.get(cur)!)) {
            cur = succ.get(cur)!;
            path.push(cur);
            seen.add(cur);
          }
          if (path.length === m) {
            stats.fullChain++;
            perm.push(...path);
          } else lastOnly(ends[0]);
        } else if (ends.length === 1) lastOnly(ends[0]);
        else why(ends.length === 0 ? "cycle (no row without successor)" : "no unique last (missing or unmatched rows)");
      }
    } else perm.push(...idx);
    i = j;
  }
  return { perm, stats };
}

function priceOnly(R: Row[], p: number[], method: ReconstructMethod, mayhem: boolean): VenueState {
  const n = R.length;
  const S = new Float64Array(n).fill(1e12);
  const T = Float64Array.from(p, (x) => 1e12 / x);
  return finish(method, R, S, T, 0, mayhem);
}

/**
 * Rows of one venue (CoinGecko `data[]` items, any order, already SOL-quoted) -> states. Returns null when no row is left.
 * Port of cg-state-lib.mjs `cgVenue` (with `legacy`), plus the fee model and the ordering of cgk3-lib.mjs; see the header.
 */
export function reconstruct(type: VenueType, raw: readonly CgTradeRow[], opt: ReconstructOptions = {}): VenueState | null {
  const DP_MIN = opt.DP_MIN ?? 0.005;
  const SPAN_MAX = opt.SPAN_MAX ?? 400;
  const a = opt.a ?? -Infinity;
  const b = opt.b ?? Infinity;
  let R: Row[] = raw
    .map((d, k) => {
      const x = d.attributes;
      const buy = x.kind === "buy";
      const idp = String(d.id || "").split("_");
      return {
        k,
        slot: Number(x.block_number),
        ts: Date.parse(x.block_timestamp) / 1000,
        sig: x.tx_hash,
        buy,
        agent: x.tx_from_address === AGENT_PAYER,
        sol: Number(buy ? x.from_token_amount : x.to_token_amount),
        tok: Number(buy ? x.to_token_amount : x.from_token_amount),
        sub: Number(idp[3] ?? 0),
      };
    })
    .filter((r) => r.slot >= a && r.slot <= b && r.sol > 0 && r.tok > 0);
  if (R.length && R[0].slot > R[R.length - 1].slot) R.reverse().forEach((r, k) => (r.k = k)); // list is newest first
  R.sort((x, y) => x.slot - y.slot || (x.sig === y.sig ? x.sub - y.sub : x.k - y.k));
  const n = R.length;
  if (!n) return null;
  const p = R.map((r) => r.sol / r.tok);
  const sg = R.map((r) => (r.buy ? 1 : -1));
  const Ccum = new Float64Array(n);
  let c = 0;
  for (let i = 0; i < n; i++) {
    c += sg[i] * R[i].tok;
    Ccum[i] = c;
  }
  const Tstar: [number, number][] = []; // pair estimates of the token reserve before the first row (T* in T1_i = T* - C_i)
  for (let i = 0; i + 1 < n; i++) {
    if (R[i].agent) continue;
    let net = sg[i] * R[i].sol;
    for (let j = i + 1; j < n && j <= i + SPAN_MAX; j++) {
      if (R[j].agent) break;
      const dp = p[i] - p[j];
      if (Math.abs(dp) / p[i] >= DP_MIN) {
        const ts = (p[i] * Ccum[i] - p[j] * Ccum[j] - net) / dp;
        if (ts > Ccum[i] && ts > Ccum[j]) Tstar.push([i, ts]);
        break;
      }
      net += sg[j] * R[j].sol;
    }
  }
  const S = new Float64Array(n);
  const T = new Float64Array(n);
  const mayhem = type === "curve" && R.some((r) => r.agent);
  const closed = (k: number) => {
    for (let i = 0; i < n; i++) {
      const r = R[i];
      const rt = Math.sqrt(r.sol * r.sol + 4 * p[i] * k);
      S[i] = r.buy ? (r.sol + rt) / 2 : (-r.sol + rt) / 2;
      T[i] = k / S[i];
    }
  };
  const legacy = opt.legacy === true;
  // order-free per-row states -> rows of one slot put in the order their states chain (not in legacy mode)
  const ordered = (method: ReconstructMethod, S1: Float64Array, T1: Float64Array, pre: ArrayLike<number>, tol: number | { move: number }) => {
    const o = orderSlots(R, pre, S1, tol);
    return finish(method, o.perm.map((q) => R[q]), Float64Array.from(o.perm, (q) => S1[q]), Float64Array.from(o.perm, (q) => T1[q]), Tstar.length, false, { slotOrdering: o.stats });
  };
  if (type === "curve" && !mayhem) {
    closed(opt.k ?? CURVE_K);
    const method = opt.k != null ? "closed form, chain k" : "closed form, protocol k";
    if (legacy) return finish(method, R, S, T, Tstar.length, false);
    // a curve row's SOL is the net amount that moved the curve: pre-trade reserve = S1 -+ sol
    return ordered(method, S, T, Float64Array.from(R, (r, i) => (r.buy ? S[i] - r.sol : S[i] + r.sol)), ORDER_TOL_CURVE);
  }
  if (mayhem) {
    const Ts = med(Tstar.map((x) => x[1]));
    if (Ts == null) return priceOnly(R, p, "average-price path (mayhem, no usable pair)", true);
    for (let i = 0; i < n; i++) T[i] = Ts - Ccum[i];
    for (let i = 0; i < n; i++) {
      const r = R[i];
      if (!r.agent) S[i] = p[i] * T[i] + sg[i] * r.sol; // S0 = p*T1, S1 = S0 +- sol
      else if (i + 1 < n && !R[i + 1].agent) S[i] = p[i + 1] * T[i + 1];
      else if (i + 1 < n) S[i] = p[i + 1] * T[i]; // next is an agent trade too: it executes at about this row's post-trade spot
      else S[i] = p[i] * T[i];
    }
    return finish("token tracking (mayhem)", R, S, T, Tstar.length, true);
  }
  if (opt.k != null) {
    if (!legacy && opt.poolFees) {
      const o = poolStateV2(R, { k: opt.k, feeConfig: opt.poolFees.feeConfig, canonical: opt.poolFees.canonical });
      // mayhem pool: the fee model is not valid there (cg-replay-v2.md section 2); kept, marked approximate, not ordered
      if (opt.poolFees.mayhem) return finish("closed form, chain k + fee model", R, o.S, o.T, Tstar.length, false, { approximate: true });
      return ordered("closed form, chain k + fee model", o.S, o.T, o.P0, { move: ORDER_TOL_POOL_MOVE });
    }
    closed(opt.k);
    return finish("closed form, chain k", R, S, T, Tstar.length, false);
  }
  const ks = Tstar.map(([i, ts]) => {
    const T1 = ts - Ccum[i];
    const S0 = p[i] * T1;
    const T0 = T1 + sg[i] * R[i].tok;
    return S0 * T0;
  }).filter((x) => x > 0);
  const ke = med(ks);
  if (ke == null) return priceOnly(R, p, "average-price path (pool, no usable pair)", false);
  closed(ke);
  return finish("closed form, effective k from row pairs", R, S, T, Tstar.length, false);
}
