import { YOUNG_CURVE_MAX_AGE_SECONDS, YOUNG_CURVE_PROXY_MAX_RESERVE_SOL } from "./constants.ts";
import type { Venue } from "./types.ts";

/**
 * A young curve is a pump.fun bonding curve between 0 and 600 s old (negative or NaN age: not young). When the age is unknown, a curve whose
 * (virtual) SOL reserve is below 40 SOL counts as young. Pools are never young.
 */
export function isYoungCurve(venue: Venue, reserveSol: number, ageSeconds?: number): boolean {
  if (venue !== "curve") return false;
  // A negative age (the quote precedes the recorded creation) means the creation record does not belong to this
  // curve's history; the reference then treats the curve as not young, and so does this port.
  if (ageSeconds !== undefined) return ageSeconds >= 0 && ageSeconds <= YOUNG_CURVE_MAX_AGE_SECONDS;
  return reserveSol < YOUNG_CURVE_PROXY_MAX_RESERVE_SOL;
}
