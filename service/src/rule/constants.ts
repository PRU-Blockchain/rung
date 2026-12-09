// Every tunable number of the automatic ladder rule lives here.
// Values are the ones the round-two backtest selected (reference: olcu-backtest2.mjs, olcu-ek9.mjs rule "AutoM-75",
// olcu-ek15.mjs pump-only prior "Ek 13", olcu-ek20.mjs last-rung variants "Ek 17").
import type { LastRungRule } from "./types.ts";

/** Slots between the quote and the end of the slot in which try j lands: 3 + 4j. */
export const RUNG_HORIZON_SLOTS = [3, 7, 11] as const;

/** Default for the `horizonSlots` input (the same three numbers as RUNG_HORIZON_SLOTS). */
export const DEFAULT_HORIZON_SLOTS = RUNG_HORIZON_SLOTS;

/**
 * Default last-rung rule (Ek 17): every ladder except the young-curve one gets its third rung multiplied by 1.5,
 * then the rule cap and the non-decreasing step are applied again.
 */
export const DEFAULT_LAST_RUNG: LastRungRule = { kind: "scale", factor: 1.5 };

/** The user's own cap on every rung (applied by capLadder, not by the rule): default 50%, at most 100%. */
export const DEFAULT_USER_CAP = 0.5;
export const MAX_USER_CAP = 1.0;

/** The only prior population the rule accepts: moves of buys on pump.fun venues (curves and pump-mint pools). */
export const PRIOR_POPULATION = "pump";

/**
 * A buy's outcome over horizon h counts only once the end of slot (s_b + h) has been observed.
 * The quote is taken in the middle of quoteSlot, so the last fully observed slot is quoteSlot - 1:
 * visible iff s_b + h <= quoteSlot - VISIBILITY_LAG_SLOTS.
 */
export const VISIBILITY_LAG_SLOTS = 1;

/** Weighted percentile used for each rung. */
export const RUNG_PERCENTILES = [0.85, 0.95, 0.995] as const;

/** Half-life of an analog's weight, in slots: weight = 2^(-(quoteSlot - s_b) / H). */
export const HALF_LIFE_SLOTS = 300;

/** At most this many analogs (the latest visible buys) per rung. */
export const MAX_ANALOGS = 100;

/** Below this effective sample (sum of weights) the pooled prior is mixed in (own analogs plus prior points). */
export const MIN_EFFECTIVE_SAMPLE = 8;

/** Total weight n0 given to the prior's points when it is mixed in. */
export const PRIOR_WEIGHT = 10;

/** Number of equally spaced percentile points the prior stores per rung. */
export const PRIOR_POINTS = 100;

/** A prior cell is only kept when it was built from at least this many moves. */
export const PRIOR_MIN_OBSERVATIONS = 30;

/** Reserve band: floor(2 * log2(reserveSol / BAND_REFERENCE_SOL)), clipped to [0, BAND_MAX]. */
export const BAND_REFERENCE_SOL = 20;
export const BAND_MAX = 20;

/** Rung floor and cap (fractions); rungs are then made non-decreasing. */
export const RUNG_FLOOR = 0.005;
export const RUNG_CAP = 1.0;

/** Young curves get this fixed ladder. */
export const YOUNG_CURVE_LADDER = [0.15, 0.4, 0.75] as const;

/** A curve is young when it is at most this old (seconds since creation)... */
export const YOUNG_CURVE_MAX_AGE_SECONDS = 600;

/** ...or, when its age is unknown, when its (virtual) SOL reserve is below this. */
export const YOUNG_CURVE_PROXY_MAX_RESERVE_SOL = 40;

/** Used when the history is thin and the prior has no entry (its third rung then goes through the last-rung rule). */
export const FALLBACK_LADDER = [0.1, 0.2, 0.3] as const;

/** A buy larger than this share of the venue's SOL reserve is flagged and a split is suggested. */
export const SPLIT_RESERVE_SHARE = 0.0125;
