// The cap the service suggests when the buyer names none.
//
// The levels are measured from the reference price, recorded right after the buyer signs. The cap is
// measured from the price the buyer SAW, so it also has to cover what the price does while the wallet
// is open. It is the only limit that still holds if someone moves the price before the reference is
// recorded (docs/ATTACKS.md, scenarios 4 and 5), so it should not be wider than the token needs.
//
//   young curve (the fixed 15 / 40 / 75% ladder)   50%
//   every other token                             twice its last level, at least 15%, at most 30%
//
// Measured on 125,609 real buys (three windows, 20-22 Nov 2026), against a flat 50%: the fill rate is
// 0.05 percentage points lower with no approval delay and 0.15 lower after a 20-slot approval; the cap
// is 15% on 61.5% of the buys. The buyer can still type any cap up to 100%.
import type { LadderKind } from "../rule/index.ts";

export const SUGGESTED_CAP = { youngBps: 5000, floorBps: 1500, ceilingBps: 3000, timesLastLevel: 2 } as const;

/** `lastLevel`: the ladder's third level as a fraction (0.06 = 6%), before any cap. */
export function suggestedCapBps(kind: LadderKind, lastLevel: number): number {
  if (kind === "young-fixed") return SUGGESTED_CAP.youngBps;
  const twice = Math.round(SUGGESTED_CAP.timesLastLevel * lastLevel * 1e4);
  if (!Number.isFinite(twice)) return SUGGESTED_CAP.floorBps;
  return Math.min(SUGGESTED_CAP.ceilingBps, Math.max(SUGGESTED_CAP.floorBps, twice));
}
