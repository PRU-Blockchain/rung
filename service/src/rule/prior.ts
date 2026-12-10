import { BAND_MAX, BAND_REFERENCE_SOL, PRIOR_POINTS, PRIOR_POPULATION } from "./constants.ts";
import type { HorizonSlots, PriorTable, Venue } from "./types.ts";

/** Reserve band: floor(2 * log2(reserveSol / 20)) clipped to [0, 20]; one band per factor sqrt(2) of reserve. */
export function reserveBand(reserveSol: number): number {
  return Math.min(BAND_MAX, Math.max(0, Math.floor(2 * Math.log2(reserveSol / BAND_REFERENCE_SOL))));
}

export function priorKey(venue: Venue, band: number): string {
  return `${venue}:${band}`;
}

/**
 * Throws unless the table is a version-2 pump-only prior built for exactly these horizons
 * (TypeError for the wrong kind of table, RangeError for other horizons).
 */
export function checkPrior(prior: PriorTable, horizonSlots: HorizonSlots): void {
  if (prior.version !== 2 || prior.population !== PRIOR_POPULATION) {
    throw new TypeError(`prior must be a version 2 "${PRIOR_POPULATION}" table (got version ${String(prior.version)}, population ${String(prior.population)})`);
  }
  const h = prior.horizonSlots;
  if (!Array.isArray(h) || h.length !== 3 || h.some((x, j) => x !== horizonSlots[j])) {
    throw new RangeError(`prior was built for horizons ${String(h)}, the ladder uses ${horizonSlots.join("/")}`);
  }
}

/** The prior's 100 points for (venue, band of reserveSol, rung), or undefined when the table has no such entry. */
export function priorPointsFor(
  prior: PriorTable | undefined,
  venue: Venue,
  reserveSol: number,
  rung: 0 | 1 | 2,
): number[] | undefined {
  if (!prior) return undefined;
  const e = prior.entries[priorKey(venue, reserveBand(reserveSol))];
  const pts = e ? e[rung] : null;
  if (!pts) return undefined;
  if (pts.length !== PRIOR_POINTS) throw new RangeError(`prior entry has ${pts.length} points, expected ${PRIOR_POINTS}`);
  return pts;
}
