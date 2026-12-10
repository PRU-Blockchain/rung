// getLadder: the Rung Auto ladder (three slippage rungs) for one pump.fun token, for a website's API route.
//
// Where each number comes from:
//   - The ORDER's reserves, price and quote (what the buy transaction carries) come from `readMarket`, i.e. from the
//     Solana chain at `market.slot`. CoinGecko is never used for them.
//   - CoinGecko onchain trade rows (`fetchTrades`) only feed the rule's HISTORY: the price moves this token's recent buys
//     saw 3 / 7 / 11 slots later. The rows are turned into post-trade prices with the closed form of reconstruct.ts,
//     using the constant product the chain reports now; on a pool also PumpSwap's fee model (FeeConfig from readMarket),
//     and rows of one slot are put in the order their states chain (reconstruct.ts header; counts in data.slotOrdering).
//   - The rule itself is @rung/rule `ladderFor` (unchanged): young curve (<= 600 s) -> 15 / 40 / 75 %; otherwise weighted
//     percentiles 0.85 / 0.95 / 0.995 of the moves, half-life 300 slots, prior mixed in below an effective sample of 8,
//     fallback 10 / 20 / 30 % (third rung x1.5) when the prior has no cell; then the user cap (default 50 %).
//   - Mayhem curves: the closed form does not hold there (the mayhem agent's trades break constant product), so the rows
//     are NOT used; the rule is run with an empty history and no prior, which gives exactly what the rule library
//     prescribes without history: the young-curve ladder for a curve up to 600 s old, the fallback ladder otherwise,
//     with the "mayhem-curve" warning. (The rule library on its own only adds the warning and keeps the numbers; it is
//     this service that refuses to build numbers on a wrong reconstruction.)

import { suggestedCapBps } from "./cap.ts";
import { YOUNG_CURVE_MAX_AGE_SECONDS, RUNG_PERCENTILES, DEFAULT_HORIZON_SLOTS, SPLIT_RESERVE_SHARE, capLadder, ladderFor } from "../rule/index.ts";
import type { LadderKind, LadderResult } from "../rule/index.ts";
import { AGENT_PAYER, isSolQuoted, reconstruct, rowKey } from "./reconstruct.ts";
import type {
  CgTradeRow,
  LadderDeps,
  LadderInputJson,
  LadderServiceKind,
  LadderServiceResult,
  LadderServiceWarning,
  Market,
  RungDetail,
} from "./types.ts";

export interface LadderOptions {
  /** How far back the history is asked for, seconds (default 900). A buy 900 s (~4,200 slots) old weighs 2^-14 in the rule. */
  lookbackSeconds?: number;
  /**
   * `stale-data` when the newest row is older than this, seconds (default 180). 180 s is the largest delay between a
   * trade's block time and its first appearance in CoinGecko's REST list measured on 8 Dec (lag-L1: median 11 s, p99 83 s,
   * max 181 s). An older newest row means either the token has not traded for 3 minutes or the list is behind; either way
   * the history does not describe the last 3 minutes (a buy 180 s old already weighs only ~0.14 in the rule).
   */
  staleAfterSeconds?: number;
  /** `history-behind-chain` when the chain's spot differs from the spot after the newest row by more than this (bps, default 300). */
  chainGapWarnBps?: number;
}

export const DEFAULTS = { lookbackSeconds: 900, staleAfterSeconds: 180, chainGapWarnBps: 300, capBps: 5000 } as const;
const MAX_CAP_BPS = 10_000;

const KIND: Record<LadderKind, LadderServiceKind> = {
  "young-fixed": "young-curve",
  measured: "measured",
  "measured-with-prior": "measured+prior",
  fallback: "fallback",
};

export function parseAmountLamports(x: bigint | string | number): bigint {
  let v: bigint;
  if (typeof x === "bigint") v = x;
  else if (typeof x === "number") {
    if (!Number.isSafeInteger(x)) throw new RangeError("amountLamports must be a whole number of lamports");
    v = BigInt(x);
  } else if (typeof x === "string" && /^\d+$/.test(x.trim())) v = BigInt(x.trim());
  else throw new RangeError("amountLamports must be a whole number of lamports");
  if (v <= 0n) throw new RangeError("amountLamports must be above zero");
  return v;
}

export function parseCapBps(x: number | undefined): number {
  if (x === undefined) return DEFAULTS.capBps;
  if (!Number.isInteger(x) || x < 1 || x > MAX_CAP_BPS) throw new RangeError(`capBps must be a whole number in 1..${MAX_CAP_BPS}`);
  return x;
}

const tsOf = (d: CgTradeRow) => Date.parse(d.attributes.block_timestamp) / 1000;

/** Rows that can feed the history: SOL-quoted, valid, inside [sinceUnix, ...] and not after the chain's slot; one per swap. */
export function usableRows(rows: readonly CgTradeRow[], sinceUnix: number, maxSlot: number): CgTradeRow[] {
  const seen = new Set<string>();
  const out: CgTradeRow[] = [];
  for (const d of rows) {
    if (!d?.attributes || !isSolQuoted(d)) continue;
    const ts = tsOf(d);
    const slot = Number(d.attributes.block_number);
    if (!Number.isFinite(ts) || !Number.isFinite(slot) || ts < sinceUnix || slot > maxSlot) continue;
    const key = rowKey(d);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

function ageOf(market: Market, nowUnix: number): { seconds: number | undefined; source: string } {
  if (market.venue !== "curve") return { seconds: undefined, source: "pool (age not used)" };
  if (market.createdUnix != null) return { seconds: nowUnix - market.createdUnix, source: market.ageSource ?? "creation time" };
  if (market.minAgeSeconds != null && market.minAgeSeconds > YOUNG_CURVE_MAX_AGE_SECONDS) {
    return { seconds: market.minAgeSeconds, source: market.ageSource ?? "lower bound" };
  }
  return { seconds: undefined, source: "unknown (the rule uses the reserve test: young when the virtual SOL reserve is below 40 SOL)" };
}

const pow10 = (d: number) => 10 ** d;

/** The ladder for one buy. Throws only on bad input or when the chain cannot be read; CoinGecko trouble degrades to a warning. */
export async function getLadder(input: LadderInputJson, deps: LadderDeps, options: LadderOptions = {}): Promise<LadderServiceResult> {
  const amountLamports = parseAmountLamports(input.amountLamports);
  // no cap named: the service suggests one from the ladder (cap.ts); a named cap is taken as it is, up to 100%
  const namedCapBps = input.capBps === undefined ? undefined : parseCapBps(input.capBps);
  const mint = String(input.mint ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new RangeError("mint is not a base58 address");
  const lookback = options.lookbackSeconds ?? DEFAULTS.lookbackSeconds;
  const staleAfter = options.staleAfterSeconds ?? DEFAULTS.staleAfterSeconds;
  const gapWarn = options.chainGapWarnBps ?? DEFAULTS.chainGapWarnBps;

  const market = await deps.readMarket(mint, { amountLamports });
  const nowUnix = deps.now() / 1000;
  const sinceUnix = Math.floor(nowUnix - lookback);
  const warnings: LadderServiceWarning[] = [];

  let fetched: CgTradeRow[] = [];
  let fetchError: string | undefined;
  try {
    fetched = await deps.fetchTrades(market.venueAddress, { sinceUnix });
    if (!Array.isArray(fetched)) throw new TypeError("fetchTrades returned no list");
  } catch (e) {
    fetchError = e instanceof Error ? e.message : String(e);
    fetched = [];
    warnings.push("history-unavailable");
  }
  const rows = usableRows(fetched, sinceUnix, market.slot);
  const agentRows = rows.some((d) => d.attributes.tx_from_address === AGENT_PAYER);
  const mayhemCurve = market.venue === "curve" && (market.isMayhem || agentRows);
  const agentPool = market.venue === "pool" && agentRows;

  const reserveSol = Number(market.venue === "curve" ? market.seenQuoteReserve : market.realQuoteReserve) / 1e9;
  const amountSol = Number(amountLamports) / 1e9;
  const age = ageOf(market, nowUnix);

  let state = null as ReturnType<typeof reconstruct>;
  let ladder: LadderResult;
  if (mayhemCurve || agentPool) {
    // No usable reconstruction: the rule without history and without a prior (young-curve or fallback ladder).
    ladder = ladderFor({ venue: market.venue, quoteSlot: market.slot, trades: [], reserveSol, ageSeconds: age.seconds, amountSol, isMayhem: mayhemCurve });
    if (agentPool) warnings.push("mayhem-agent-trades");
  } else {
    const kChain = (Number(market.seenQuoteReserve) / 1e9) * (Number(market.seenBaseReserve) / pow10(market.decimals));
    const kOk = Number.isFinite(kChain) && kChain > 0;
    // pools: the fee model needs the chain's k and PumpSwap's FeeConfig (readMarket reads it with the pool's balances)
    const poolFees = market.venue === "pool" && market.poolFeeConfig ? { poolFees: { feeConfig: market.poolFeeConfig, canonical: true, mayhem: market.isMayhem } } : {};
    state = reconstruct(market.venue, rows, kOk ? { k: kChain, ...poolFees } : {});
    ladder = ladderFor({
      venue: market.venue,
      quoteSlot: market.slot,
      trades: state ? state.trades : [],
      reserveSol,
      ageSeconds: age.seconds,
      amountSol,
      prior: deps.prior,
      isMayhem: false,
    });
    if (ladder.kind === "fallback") warnings.push("thin-history");
  }
  if (ladder.warnings.includes("mayhem-curve")) warnings.unshift("mayhem-curve");

  // history age and the chain check
  let newest: number | null = null;
  let oldest: number | null = null;
  for (const d of rows) {
    const t = tsOf(d);
    if (newest === null || t > newest) newest = t;
    if (oldest === null || t < oldest) oldest = t;
  }
  if (newest !== null && nowUnix - newest > staleAfter) warnings.push("stale-data");
  let gapBps: number | null = null;
  if (state && state.method.startsWith("closed form")) {
    const last = state.rows.length - 1;
    const recon = state.S[last] / state.T[last];
    const chain = Number(market.seenQuoteReserve) / 1e9 / (Number(market.seenBaseReserve) / pow10(market.decimals));
    if (recon > 0 && chain > 0) gapBps = Math.round(Math.abs(chain / recon - 1) * 1e4);
    if (gapBps !== null && gapBps > gapWarn) warnings.push("history-behind-chain");
  }

  // the cap (the buyer's, or the suggested one) and basis points
  const suggested = suggestedCapBps(ladder.kind, ladder.rungs[2]);
  const capBps = namedCapBps ?? suggested;
  const capped = capLadder(ladder.rungs, capBps / 1e4);
  const bps = capped.rungs.map((x) => Math.min(capBps, Math.max(1, Math.round(x * 1e4)))) as [number, number, number];
  const perRung = [0, 1, 2].map((j) => {
    const r = ladder.perRung[j];
    const d: RungDetail = {
      rung: (j + 1) as 1 | 2 | 3,
      horizonSlots: DEFAULT_HORIZON_SLOTS[j],
      percentile: RUNG_PERCENTILES[j],
      analogs: mayhemCurve || agentPool ? 0 : r.analogs,
      effectiveSample: mayhemCurve || agentPool ? 0 : r.effectiveSample,
      rawMeasured: r.raw === undefined || Number.isNaN(r.raw) ? null : r.raw,
      ruleRung: ladder.rungs[j],
      bps: bps[j],
      cappedByUser: capped.changed[j],
      source: mayhemCurve ? `${r.source}; mayhem curve: CoinGecko rows not used` : agentPool ? `${r.source}; mayhem agent trades in the history: rows not used` : r.source,
    };
    return d;
  }) as [RungDetail, RungDetail, RungDetail];

  const noticeLine = (market.seenQuoteReserve * BigInt(Math.round(SPLIT_RESERVE_SHARE * 1e6))) / 1_000_000n;
  // basis points with two decimals: amount / reserve x 10,000
  const share = market.seenQuoteReserve > 0n ? Number((amountLamports * 1_000_000n) / market.seenQuoteReserve) / 100 : null;

  return {
    mint,
    venue: market.venue,
    amountLamports: amountLamports.toString(),
    rungsBps: bps,
    capBps,
    suggestedCapBps: suggested,
    kind: KIND[ladder.kind],
    perRung,
    warnings: [...new Set(warnings)],
    impact: { shareOfReserveBps: share, aboveNoticeLine: amountLamports > noticeLine, noticeLineLamports: noticeLine.toString() },
    quote: {
      slot: market.slot,
      expectedTokens: market.quote ? market.quote.expectedTokens.toString() : null,
      rawTokens: market.quote ? market.quote.rawTokens.toString() : null,
      seenQuoteReserve: market.seenQuoteReserve.toString(),
      seenBaseReserve: market.seenBaseReserve.toString(),
    },
    data: {
      source: "CoinGecko onchain API",
      venueAddress: market.venueAddress,
      tradesUsed: state ? state.rows.length : 0,
      rowsReceived: fetched.length,
      newestTradeUnix: newest,
      oldestTradeUnix: oldest,
      newestTradeAgeSeconds: newest === null ? null : Math.round(nowUnix - newest),
      method: state ? state.method : mayhemCurve || agentPool ? "not used (mayhem)" : null,
      chainPriceGapBps: gapBps,
      ...(state ? { slotOrdering: state.slotOrdering, approximate: state.approximate } : {}),
      ...(fetchError ? { error: fetchError } : {}),
    },
    age: { seconds: age.seconds === undefined ? null : Math.round(age.seconds), source: age.source },
  };
}
