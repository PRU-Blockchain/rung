export type Venue = "curve" | "pool";

/** One trade on the venue, in chronological order. */
export interface Trade {
  /** Slot the trade landed in. */
  slot: number;
  /** True for a buy (SOL in, tokens out) with a positive SOL amount. */
  isBuy: boolean;
  /** Spot price right after the trade (SOL reserve / token reserve; any consistent unit works, only ratios are used). */
  priceAfter: number;
}

/** Slots from the quote to the end of the slot in which each of the three tries lands (strictly increasing). */
export type HorizonSlots = readonly [number, number, number];

/**
 * Pooled pump-only prior: per venue type and reserve band, 100 equally spaced percentile points of each rung's move,
 * built from the buys on pump.fun venues of a training window for one set of horizons.
 */
export interface PriorTable {
  version: 2;
  /** Which buys the table was built from; the rule accepts only "pump". */
  population: "pump";
  /** The horizons the moves were measured over; must equal the ladder's horizonSlots. */
  horizonSlots: [number, number, number];
  /** Free text: which data the table was trained on. */
  trainedOn: string;
  /** Number of points per rung (always 100). */
  points: number;
  /**
   * Key "curve:<band>" or "pool:<band>"; value = one entry per rung (index 0, 1, 2),
   * each an ascending array of `points` numbers, or null when that rung had too few observations.
   */
  entries: Record<string, [number[] | null, number[] | null, number[] | null]>;
}

/**
 * What happens to the third rung of every ladder except the fixed young-curve one, after floor, cap and the
 * non-decreasing step (which are then applied again):
 * - `scale`: multiplied by `factor` (the default is 1.5),
 * - `atLeast`: raised to at least `min` (e.g. 0.10 when the user picks a 10% last rung),
 * - `none`: left as measured.
 */
export type LastRungRule = { kind: "scale"; factor: number } | { kind: "atLeast"; min: number } | { kind: "none" };

export interface LadderInput {
  venue: Venue;
  /** Slot in which the quote is taken (mid-slot). */
  quoteSlot: number;
  /** The token's recent trades on this venue, in chronological order, up to the quote. */
  trades: readonly Trade[];
  /** SOL reserve at the quote, in SOL (virtual reserve for a curve). */
  reserveSol: number;
  /** Seconds since the curve was created; undefined when unknown. Ignored for pools. */
  ageSeconds?: number;
  /** Amount the user wants to spend, in SOL. */
  amountSol: number;
  /** Pooled pump-only prior table; when absent, thin history always falls back. */
  prior?: PriorTable;
  /** The curve account's mayhem-mode flag. Adds the "mayhem-curve" warning; does not change the numbers. */
  isMayhem?: boolean;
  /** Horizons of the three tries in slots (default 3 / 7 / 11). The prior must have been built for the same ones. */
  horizonSlots?: HorizonSlots;
  /** Last-rung rule (default: third rung x 1.5). */
  lastRung?: LastRungRule;
}

export type LadderKind = "young-fixed" | "measured" | "measured-with-prior" | "fallback";

/** "split-suggested": the buy is large for the reserve (details in `warning`); "mayhem-curve": isMayhem was set. */
export type LadderWarningCode = "split-suggested" | "mayhem-curve";

export interface RungInfo {
  /** Short human-readable explanation of where the rung came from. */
  source: string;
  /** Number of analog buys used for this rung (at most 100). */
  analogs: number;
  /** Sum of the analogs' weights. */
  effectiveSample: number;
  /** The measured percentile before floor, cap, the non-decreasing step and the last-rung rule (undefined for fixed ladders). */
  raw?: number;
}

export interface SplitWarning {
  /** Buys above this many SOL are flagged (1.25% of the reserve). */
  thresholdSol: number;
  /** Suggested number of equal buys: ceil(amount / threshold). */
  splitInto: number;
}

export interface LadderResult {
  /** Three slippage tolerances as fractions (0.15 = 15%), non-decreasing, at most 100%. The user's cap is not applied. */
  rungs: [number, number, number];
  kind: LadderKind;
  perRung: [RungInfo, RungInfo, RungInfo];
  /** Present when the buy is large for the reserve (also listed as "split-suggested" in `warnings`). */
  warning?: SplitWarning;
  /** Warning codes for the app to show, in this order: "split-suggested", "mayhem-curve". Empty when none. */
  warnings: LadderWarningCode[];
  /** The last-rung rule that was applied and the third rung before and after it (absent for the young-curve ladder). */
  lastRung?: { rule: LastRungRule; before: number; after: number };
}

/** A ladder clipped to the user's cap (capLadder). */
export interface CappedLadder {
  rungs: [number, number, number];
  cap: number;
  /** True for each rung the cap lowered. */
  changed: [boolean, boolean, boolean];
}
