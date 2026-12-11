import type { PriorTable } from "../rule/index.ts";
import type { PoolFeeTable, SlotOrdering } from "./reconstruct.ts";

export type VenueType = "curve" | "pool";

/** One item of CoinGecko's onchain `/trades` or `/trades/range` `data[]`, in the API's own shape (fields Rung reads). */
export interface CgTradeRow {
  /** `solana_<block>_<tx hash>_<swap index>_<unix time CoinGecko indexed it>`. */
  id: string;
  type?: string;
  attributes: {
    block_number: number | string;
    /** ISO time of the block, whole seconds. */
    block_timestamp: string;
    tx_hash: string;
    tx_from_address?: string | null;
    kind: "buy" | "sell" | string;
    from_token_address: string;
    to_token_address: string;
    from_token_amount: string;
    to_token_amount: string;
    price_from_in_usd?: string | null;
    price_to_in_usd?: string | null;
    volume_in_usd?: string | null;
    is_anomalous?: boolean;
    [k: string]: unknown;
  };
}

/**
 * What the chain says now about the venue a mint trades on (chain adapter `readMarket`). Amounts in raw units: lamports
 * and token base units. This, never CoinGecko, is where the order's reserves and price come from.
 */
export interface Market {
  venue: VenueType;
  /** Bonding curve account (curve) or canonical PumpSwap pool (pool); CoinGecko lists both under this address. */
  venueAddress: string;
  mint: string;
  tokenProgram: string;
  /** Slot of the account reads (the quote slot the rule measures from). */
  slot: number;
  decimals: number;
  /** Reserves the buy transaction carries: curve virtual quote / token; pool quote balance + virtual_quote_reserves / base balance. */
  seenQuoteReserve: bigint;
  seenBaseReserve: bigint;
  /** Curve: real SOL in the curve. Pool: SOL in the pool's wrapped-SOL account (without virtual_quote_reserves). */
  realQuoteReserve: bigint;
  /** Pool only: virtual_quote_reserves (can be negative). */
  poolVirtualQuoteReserve?: bigint;
  /** The account's mayhem-mode flag (curve: BondingCurve.is_mayhem_mode; pool: Pool.is_mayhem_mode). */
  isMayhem: boolean;
  /**
   * Pool only: PumpSwap's FeeConfig (Pump Fees program), read in the same account batch as the pool's balances. With it the
   * history is rebuilt with the fee model (reconstruct.ts); without it, by the chain's k alone. The pool is the canonical one.
   */
  poolFeeConfig?: PoolFeeTable;
  /** Curve creation time (unix s) when known, and how it was found. */
  createdUnix?: number;
  /** When the creation time is not known but the curve is known to be at least this old (seconds). */
  minAgeSeconds?: number;
  ageSource?: string;
  /** The quote for the amount asked (fees included), as the buy builder computes it. */
  quote?: { amountLamports: bigint; expectedTokens: bigint; rawTokens: bigint };
}

export interface FetchTradesOptions {
  /** Oldest block time (unix s) the caller needs. */
  sinceUnix: number;
  /**
   * The replay's wider window (older than the last call asked): a cache that does not reach back to sinceUnix does not
   * hold the call back for the per-venue interval, and the call reads one page. The other limits still apply.
   */
  wider?: boolean;
  /** Told the block time (unix s) from which the returned rows are complete: sinceUnix, or later when a limit cut them. */
  onCovered?: (sinceUnix: number) => void;
}

export interface LadderDeps {
  fetchTrades(venueAddress: string, opt: FetchTradesOptions): Promise<CgTradeRow[]>;
  readMarket(mint: string, opt: { amountLamports: bigint }): Promise<Market>;
  /** Milliseconds since the epoch. */
  now(): number;
  /** Pump-only prior table of the rule library (prior/prior-pump-W*.json). Without it, thin history falls back. */
  prior?: PriorTable;
}

export interface LadderInputJson {
  mint: string;
  /** Lamports to spend (bigint, or a decimal string / safe integer). */
  amountLamports: bigint | string | number;
  /** The user's cap on every rung, basis points; default 5,000, at most 10,000. */
  capBps?: number;
}

export type LadderServiceKind = "young-curve" | "measured" | "measured+prior" | "fallback";

export type LadderServiceWarning =
  | "mayhem-curve"
  | "mayhem-agent-trades"
  | "thin-history"
  | "stale-data"
  | "history-behind-chain"
  | "history-unavailable";

export interface RungDetail {
  rung: 1 | 2 | 3;
  horizonSlots: number;
  /** Weighted percentile of the moves the rule takes for this rung. */
  percentile: number;
  analogs: number;
  effectiveSample: number;
  /** The measured percentile before floor, rule cap, non-decreasing step, x1.5 and the user cap (null when not measured). */
  rawMeasured: number | null;
  /** The rule's rung (fraction) before the user cap. */
  ruleRung: number;
  /** The rung sent to the buy, basis points, user cap applied. */
  bps: number;
  cappedByUser: boolean;
  source: string;
}

export interface LadderServiceResult {
  mint: string;
  venue: VenueType;
  amountLamports: string;
  rungsBps: [number, number, number];
  /** The cap the levels are held to: the request's `cap` when one was sent, else `suggestedCapBps`. */
  capBps: number;
  /** The cap the service suggests for this token (cap.ts): 50% on a young curve, else twice the last level within 15%..30%. */
  suggestedCapBps: number;
  kind: LadderServiceKind;
  perRung: [RungDetail, RungDetail, RungDetail];
  warnings: LadderServiceWarning[];
  /** Information line only: the buy is never blocked by it. */
  impact: { shareOfReserveBps: number | null; aboveNoticeLine: boolean; noticeLineLamports: string };
  /** From the chain (readMarket): what the buy transaction will carry. Decimal strings. */
  quote: { slot: number; expectedTokens: string | null; rawTokens: string | null; seenQuoteReserve: string; seenBaseReserve: string };
  data: {
    source: "CoinGecko onchain API";
    venueAddress: string;
    /** Rows that fed the rule's history (0 on a mayhem curve: the rows are fetched but not used). */
    tradesUsed: number;
    rowsReceived: number;
    newestTradeUnix: number | null;
    oldestTradeUnix: number | null;
    /** now - newest row's block time, seconds. */
    newestTradeAgeSeconds: number | null;
    method: string | null;
    /** |chain spot now / reconstructed spot after the newest row - 1|, bps (null when not computed). */
    chainPriceGapBps: number | null;
    /** Intra-slot ordering of the rows (slots with rows of several transactions): chained, last row only, or published order kept. */
    slotOrdering?: SlotOrdering | null;
    /** True when the history's prices are approximate (a mayhem pool on the fee model). */
    approximate?: boolean;
    error?: string;
  };
  age: { seconds: number | null; source: string };
}
