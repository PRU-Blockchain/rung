// replayVenue: for the wallet-less "replay page". For a venue's last M real buys (CoinGecko rows only), what two rules would
// have allowed and whether the buy would have filled:
//   (a) Rung Auto: the rule library's ladder (x1.5 last rung, pump-only prior), three tries landing 3 / 7 / 11 slots after
//       the reference, each limited by min(reference x (1 + rung), seen price x (1 + cap)); the cap is the one the service suggests
//       for the buy's ladder (cap.ts: 50 % on a young curve, else twice the last level within 15 %..30 %) unless a fixed one is given;
//   (b) the market-cap table as a single try: seen price x (1 + 30 %) below $1M market cap, 9.5 % below $10M, 5.5 % below
//       $50M, 2.5 % above; it fills when the first landing price is within it.
// For every filled buy it adds up "the most a sandwich bot could have taken": (limit - max(landing price, reference price))
// / reference price x the buy's SOL, the definition of ~/.rung-tools/olcu-ek20.mjs (Ek 17), with the seen price as the
// reference for the table. It is a CEILING on what the slack of the limit would have let a bot take, never money that was
// actually taken.
//
// The method is cg-replay.mjs's (fresh-reference model, `evalAnchor`), ported line for line: prices are rebuilt from the rows
// by reconstruct.ts without chain data (protocol k on standard curves, pair-estimated k on pools, token tracking on mayhem
// curves), the buyer's own effective price is (S + X) / T with X = max(buy SOL, 0.001), the reference is D slots after the
// buy (D = 0: the buy's own state). tools/compare-cg-replay.mjs and test/replay.test.ts check it against cg-replay.mjs
// with `legacy: true`. By default the v2 corrections of reconstruct.ts apply: rows of one slot in the order their states
// chain (standard curves; pools on the fee model) and, for a pool given `k` and `poolFeeConfig`, PumpSwap's fee model.

import { suggestedCapBps } from "./cap.ts";
import { ladderFor } from "../rule/index.ts";
import type { PriorTable } from "../rule/index.ts";
import { SLOT_SECONDS, isSolQuoted, reconstruct } from "./reconstruct.ts";
import type { PoolFeeTable, ReconstructOptions, SlotOrdering, VenueState } from "./reconstruct.ts";
import type { CgTradeRow, VenueType } from "./types.ts";

export interface ReplayMarket {
  venue: VenueType;
  /** Curve creation time (unix s), if known (CoinGecko pool_created_at or the chain). */
  createdUnix?: number | null;
  /** Pool only: the Pool account's mayhem flag (the fee model is not valid there: the result is marked approximate). */
  isMayhem?: boolean;
  /** Pool only: false when the pool is not the mint's canonical PumpSwap pool (flat fees). Default true. */
  canonical?: boolean;
}

export interface ReplayOptions {
  prior?: PriorTable;
  /** Slots from the buy to the reference (cg-replay's D; default 0). */
  delaySlots?: number;
  /** How many of the latest evaluable real buys to replay (default: all). */
  lastBuys?: number;
  /** A fixed cap against the seen price, bps. Default: the cap the service suggests for each buy's ladder (cap.ts). */
  capBps?: number;
  /** SOL price in USD for the market-cap table (default: median of the rows' SOL legs in USD). */
  solUsd?: number;
  /** Window of the rows (unix s); default: the rows' own first and last block time. */
  fromUnix?: number;
  toUnix?: number;
  /** Include one entry per buy in the result (default true). */
  perBuy?: boolean;
  /**
   * The venue's constant product from the chain (SOL x tokens, UI units; e.g. from readMarket). Default: none, as
   * cg-replay.mjs. Recommended for pools on the page: the pair estimate cg-replay.mjs uses can be far off on pools whose
   * rows are all tiny (volume-bot) trades; the D1 fixture pool rebuilds to ~0.02 SOL of reserve instead of ~313 SOL.
   */
  k?: number;
  /**
   * Pools with `k`: PumpSwap's FeeConfig, for the fee model (reconstruct.ts). Without it the pool is solved by k alone.
   */
  poolFeeConfig?: PoolFeeTable;
  /** The method before the v2 corrections (published order inside a slot, no fee model): cg-replay.mjs's. Default false. */
  legacy?: boolean;
}

export interface ReplayRuleTotals {
  buys: number;
  fills: number;
  fillRate: number | null;
  /** Rung Auto only: fills on the first try. */
  firstTryFills?: number;
  /** Ceiling, not money taken: sum over filled buys of (limit - max(landing, reference)) / reference x buy SOL. */
  mostASandwichBotCouldHaveTakenSol: number;
}

export interface ReplayBuy {
  slot: number;
  tx: string;
  sol: number;
  rungsBps: [number, number, number];
  auto: { filled: boolean; tryNumber: number | null; mostASandwichBotCouldHaveTakenSol: number };
  marketCapTable: { toleranceBps: number; marketCapUsd: number; filled: boolean; mostASandwichBotCouldHaveTakenSol: number };
}

export interface ReplayResult {
  venue: VenueType;
  method: string;
  /** True when the prices were rebuilt approximately (mayhem curve, or a venue without a usable pair of rows). */
  approximate: boolean;
  delaySlots: number;
  /** The fixed cap, or null when each buy used the cap the service suggests for its ladder. */
  capBps: number | null;
  solUsd: number;
  slotRange: [number, number];
  rungAuto: ReplayRuleTotals;
  marketCapTable: ReplayRuleTotals;
  /** Intra-slot ordering of the rows (null when not applied: legacy, mayhem, average-price path, pool without the fee model). */
  slotOrdering?: SlotOrdering | null;
  buys?: ReplayBuy[];
}

/** The market-cap table's single-try tolerance (fraction). */
export const marketCapTolerance = (mcapUsd: number) => (mcapUsd < 1e6 ? 0.3 : mcapUsd < 10e6 ? 0.095 : mcapUsd < 50e6 ? 0.055 : 0.025);

const lastLE = (arr: ArrayLike<number>, L: number) => {
  let lo = 0;
  let hi = arr.length - 1;
  let r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= L) {
      r = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return r;
};
const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};

interface Anchor {
  i: number;
  slot: number;
  sig: string;
  sol: number;
  X: number;
  ts: number;
}

export function replayVenue(rawRows: readonly CgTradeRow[], market: ReplayMarket, options: ReplayOptions = {}): ReplayResult | null {
  const D = options.delaySlots ?? 0;
  const cap = options.capBps === undefined ? null : options.capBps / 1e4;
  const rows = rawRows.filter(isSolQuoted);
  // window and slot range as loadNoChainWindow: first..last block of the rows inside fromUnix..toUnix
  let fromUnix = options.fromUnix;
  let toUnix = options.toUnix;
  if (fromUnix == null || toUnix == null) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of rows) {
      const t = Date.parse(d.attributes.block_timestamp) / 1000;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    fromUnix ??= lo;
    toUnix ??= hi;
  }
  let a = Infinity;
  let b = -Infinity;
  const usd: number[] = [];
  for (const d of rows) {
    const x = d.attributes;
    const ts = Date.parse(x.block_timestamp) / 1000;
    const s = Number(x.block_number);
    if (ts < fromUnix || ts > toUnix) continue;
    if (s < a) a = s;
    if (s > b) b = s;
    const u = Number(x.kind === "buy" ? x.price_from_in_usd : x.price_to_in_usd);
    if (u > 0 && usd.length < 200000) usd.push(u);
  }
  if (!Number.isFinite(a)) return null;
  const solUsd = options.solUsd ?? median(usd) ?? NaN;
  const ropt: ReconstructOptions = { a, b, legacy: options.legacy === true };
  if (options.k != null) {
    ropt.k = options.k;
    if (market.venue === "pool" && options.poolFeeConfig) ropt.poolFees = { feeConfig: options.poolFeeConfig, canonical: market.canonical !== false, mayhem: market.isMayhem === true };
  }
  const st = reconstruct(market.venue, rows, ropt);
  if (!st) return null;
  const average = st.method.startsWith("average");
  const anchors: Anchor[] = [];
  for (let i = 0; i < st.rows.length; i++) {
    const r = st.rows[i];
    if (r.buy && !r.agent && (average || st.S[i] >= 0.001)) anchors.push({ i, slot: r.slot, sig: r.sig, sol: r.sol, X: Math.max(r.sol, 0.001), ts: r.ts });
  }
  const created = market.createdUnix ?? null;
  const reserveSol = (i: number) => (average ? 1e6 : st.S[i]);
  const age = (s: number, Rr: number, an: Anchor) => {
    if (market.venue !== "curve" || created == null || created < fromUnix!) return undefined;
    const youngI = an.ts - created <= 600 && an.ts >= created;
    return youngI && (Rr === s || an.ts + (Rr - s) * SLOT_SECONDS - created <= 600) ? 0 : 1e9;
  };
  const buySlots = Int32Array.from(st.buyIdx, (x) => st.slots[x]);
  const evalAnchor = (an: Anchor) => evaluate(st, an, D, b, cap, solUsd, buySlots, reserveSol, age, market.venue, options.prior);

  const M = options.lastBuys ?? Infinity;
  const done: { an: Anchor; r: NonNullable<ReturnType<typeof evaluate>> }[] = [];
  for (let k = anchors.length - 1; k >= 0 && done.length < M; k--) {
    const r = evalAnchor(anchors[k]);
    if (r) done.push({ an: anchors[k], r });
  }
  done.reverse();
  const auto: ReplayRuleTotals = { buys: done.length, fills: 0, fillRate: null, firstTryFills: 0, mostASandwichBotCouldHaveTakenSol: 0 };
  const table: ReplayRuleTotals = { buys: done.length, fills: 0, fillRate: null, mostASandwichBotCouldHaveTakenSol: 0 };
  for (const { r } of done) {
    if (r.auto.f) {
      auto.fills++;
      if (r.auto.k === 1) auto.firstTryFills!++;
      auto.mostASandwichBotCouldHaveTakenSol += r.auto.own;
    }
    if (r.mc.f) {
      table.fills++;
      table.mostASandwichBotCouldHaveTakenSol += r.mc.own;
    }
  }
  auto.fillRate = done.length ? auto.fills / done.length : null;
  table.fillRate = done.length ? table.fills / done.length : null;
  const out: ReplayResult = {
    venue: market.venue,
    method: st.method,
    approximate: st.approximate,
    delaySlots: D,
    capBps: cap === null ? null : Math.round(cap * 1e4),
    solUsd,
    slotRange: [a, b],
    rungAuto: auto,
    marketCapTable: table,
    slotOrdering: st.slotOrdering,
  };
  if (options.perBuy !== false) {
    out.buys = done.map(({ an, r }) => ({
      slot: an.slot,
      tx: an.sig,
      sol: an.sol,
      rungsBps: r.L.map((x) => Math.round(x * 1e4)) as [number, number, number],
      auto: { filled: !!r.auto.f, tryNumber: r.auto.f ? r.auto.k : null, mostASandwichBotCouldHaveTakenSol: r.auto.f ? r.auto.own : 0 },
      marketCapTable: { toleranceBps: Math.round(r.tol * 1e4), marketCapUsd: r.mcap, filled: !!r.mc.f, mostASandwichBotCouldHaveTakenSol: r.mc.f ? r.mc.own : 0 },
    }));
  }
  return out;
}

/** cg-replay.mjs `evalAnchor` (fresh-reference model). */
function evaluate(
  st: VenueState,
  a: Anchor,
  D: number,
  b: number,
  cap: number | null,
  solUsd: number,
  buySlots: Int32Array,
  reserveSol: (i: number) => number,
  age: (s: number, Rr: number, a: Anchor) => number | undefined,
  venue: VenueType,
  prior: PriorTable | undefined,
) {
  const s = a.slot;
  const Rr = s + D;
  if (Rr + 11 > b) return null;
  const ix = (L: number) => lastLE(st.slots, L);
  const eff = (i: number) => (st.S[i] + a.X) / st.T[i];
  const iR = ix(Rr);
  if (iR < 0) return null;
  const Pseen = eff(a.i);
  const Pref = eff(iR);
  const Pland = [0, 1, 2].map((j) => eff(ix(Rr + 3 + 4 * j)));
  // trades for the rule: chronological up to the end of slot Rr; start ~130 buys back (the rule uses at most 100 visible buys per rung)
  const bpos = lastLE(buySlots, Rr);
  const from = bpos > 130 ? st.buyIdx[bpos - 130] : 0;
  const ladder = ladderFor({ venue, quoteSlot: Rr, trades: st.trades.slice(from, iR + 1), reserveSol: reserveSol(iR), ageSeconds: age(s, Rr, a), amountSol: a.sol, prior });
  const L = ladder.rungs;
  // no fixed cap: the cap the service would suggest for this ladder (cap.ts), as on the buy page
  const capLim = Pseen * (1 + (cap ?? suggestedCapBps(ladder.kind, L[2]) / 1e4));
  let auto: { f: 0 } | { f: 1; k: number; own: number } = { f: 0 };
  for (let j = 0; j < 3; j++) {
    const lim = Math.min(Pref * (1 + L[j]), capLim);
    if (Pland[j] <= lim) {
      auto = { f: 1, k: j + 1, own: Math.max(0, (lim - Math.max(Pland[j], Pref)) / Pref) * a.sol };
      break;
    }
  }
  const mcap = (st.S[a.i] / st.T[a.i]) * 1e9 * solUsd;
  const tol = marketCapTolerance(mcap);
  const mlim = Pseen * (1 + tol);
  const mc = Pland[0] <= mlim ? { f: 1 as const, own: ((mlim - Math.max(Pland[0], Pseen)) / Pseen) * a.sol } : { f: 0 as const, own: 0 };
  return { auto, mc, L, tol, mcap };
}
