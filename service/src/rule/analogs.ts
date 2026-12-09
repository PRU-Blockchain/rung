import { HALF_LIFE_SLOTS, MAX_ANALOGS, RUNG_HORIZON_SLOTS, VISIBILITY_LAG_SLOTS } from "./constants.ts";
import type { HorizonSlots, Trade } from "./types.ts";

/** Index of the last trade with slot <= s, or -1. Trades must be in non-decreasing slot order. */
export function lastTradeAtOrBefore(trades: readonly Trade[], s: number): number {
  let lo = 0;
  let hi = trades.length - 1;
  let r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (trades[m].slot <= s) {
      r = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return r;
}

/** Spot price at the end of slot s: priceAfter of the last trade with slot <= s (undefined when there is none). */
export function priceAtEndOfSlot(trades: readonly Trade[], s: number): number | undefined {
  const i = lastTradeAtOrBefore(trades, s);
  return i < 0 ? undefined : trades[i].priceAfter;
}

/** True when buy slot sb's outcome over rung j's horizon is already observed at a quote in quoteSlot. */
export function isOutcomeVisible(
  sb: number,
  quoteSlot: number,
  rung: 0 | 1 | 2,
  horizonSlots: HorizonSlots = RUNG_HORIZON_SLOTS,
): boolean {
  return sb + horizonSlots[rung] <= quoteSlot - VISIBILITY_LAG_SLOTS;
}

export interface AnalogSet {
  /** Realised moves, oldest first: price(end of s_b + h) / price(right after b) - 1. */
  moves: number[];
  /** Slots of the analog buys, oldest first. */
  slots: number[];
  /** Weights 2^(-(quoteSlot - s_b) / H), oldest first. */
  weights: number[];
}

/**
 * The analogs for rung j: the latest MAX_ANALOGS buys (by time) whose rung-j outcome is visible at the quote,
 * with their realised move over rung j's horizon and their weight.
 */
export function analogMoves(
  trades: readonly Trade[],
  quoteSlot: number,
  rung: 0 | 1 | 2,
  horizonSlots: HorizonSlots = RUNG_HORIZON_SLOTS,
): AnalogSet {
  const h = horizonSlots[rung];
  const lim = quoteSlot - VISIBILITY_LAG_SLOTS - h;
  const buys: number[] = [];
  for (let i = 0; i < trades.length; i++) if (trades[i].isBuy && trades[i].slot <= lim) buys.push(i);
  const use = buys.slice(Math.max(0, buys.length - MAX_ANALOGS));
  const moves: number[] = [];
  const slots: number[] = [];
  const weights: number[] = [];
  for (const p of use) {
    const t = trades[p];
    const e = trades[lastTradeAtOrBefore(trades, t.slot + h)];
    moves.push(e.priceAfter / t.priceAfter - 1);
    slots.push(t.slot);
    const age = quoteSlot - t.slot;
    weights.push(2 ** (-age / HALF_LIFE_SLOTS));
  }
  return { moves, slots, weights };
}
