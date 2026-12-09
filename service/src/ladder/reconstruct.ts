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
  | "closed form, effective k from row pairs"
  | "token tracking (mayhem)"
  | "average-price path (mayhem, no usable pair)"
  | "average-price path (pool, no usable pair)";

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
  DP_MIN?: number;
  SPAN_MAX?: number;
}

const med = (a: number[]): number | null => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};

function finish(method: ReconstructMethod, R: Row[], S: Float64Array, T: Float64Array, pairs: number, mayhem: boolean): VenueState {
  const trades = R.map((r, i) => ({ slot: r.slot, isBuy: r.buy, priceAfter: S[i] / T[i] }));
  const buyIdx: number[] = [];
  for (let i = 0; i < R.length; i++) if (R[i].buy) buyIdx.push(i);
  return { method, rows: R, slots: Int32Array.from(R.map((r) => r.slot)), S, T, pairs, trades, buyIdx, mayhem };
}

function priceOnly(R: Row[], p: number[], method: ReconstructMethod, mayhem: boolean): VenueState {
  const n = R.length;
  const S = new Float64Array(n).fill(1e12);
  const T = Float64Array.from(p, (x) => 1e12 / x);
  return finish(method, R, S, T, 0, mayhem);
}

/**
 * Rows of one venue (CoinGecko `data[]` items, any order, already SOL-quoted) -> states. Returns null when no row is left.
 * Port of cg-state-lib.mjs `cgVenue`; see the file header.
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
  if (type === "curve" && !mayhem) {
    closed(opt.k ?? CURVE_K);
    return finish(opt.k != null ? "closed form, chain k" : "closed form, protocol k", R, S, T, Tstar.length, false);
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
