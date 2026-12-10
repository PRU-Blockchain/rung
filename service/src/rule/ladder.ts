import { analogMoves } from "./analogs.ts";
import {
  DEFAULT_HORIZON_SLOTS,
  DEFAULT_LAST_RUNG,
  DEFAULT_USER_CAP,
  FALLBACK_LADDER,
  MAX_USER_CAP,
  MIN_EFFECTIVE_SAMPLE,
  PRIOR_WEIGHT,
  RUNG_CAP,
  RUNG_FLOOR,
  RUNG_PERCENTILES,
  SPLIT_RESERVE_SHARE,
  YOUNG_CURVE_LADDER,
  YOUNG_CURVE_PROXY_MAX_RESERVE_SOL,
} from "./constants.ts";
import { mixedWeightedPercentile, sortWithWeights, weightedPercentileSorted } from "./percentile.ts";
import { checkPrior, priorPointsFor, reserveBand } from "./prior.ts";
import type {
  CappedLadder,
  HorizonSlots,
  LadderInput,
  LadderResult,
  LadderWarningCode,
  LastRungRule,
  RungInfo,
  SplitWarning,
  Trade,
} from "./types.ts";
import { isYoungCurve } from "./young.ts";

const RUNGS = [0, 1, 2] as const;
type Ladder = [number, number, number];

/** Floor, then cap, then non-decreasing (each rung at least the previous one), in that order. */
export function clampLadder(raw: readonly number[], floor = RUNG_FLOOR, cap = RUNG_CAP): number[] {
  const out: number[] = [];
  let prev = 0;
  for (const x of raw) {
    let y = Math.min(cap, Math.max(floor, x));
    if (y < prev) y = prev;
    out.push(y);
    prev = y;
  }
  return out;
}

/** The last-rung rule applied to one (already clamped) third rung, before the final clamp. */
export function applyLastRung(thirdRung: number, rule: LastRungRule): number {
  switch (rule.kind) {
    case "scale":
      return thirdRung * rule.factor;
    case "atLeast":
      return Math.max(thirdRung, rule.min);
    case "none":
      return thirdRung;
  }
}

/**
 * Clips every rung to the user's cap (default 50%, at most 100%) and says which rungs it lowered. The rule itself
 * never applies this cap; a ladder from ladderFor stays non-decreasing after clipping.
 */
export function capLadder(rungs: readonly [number, number, number], cap: number = DEFAULT_USER_CAP): CappedLadder {
  if (!(Number.isFinite(cap) && cap > 0 && cap <= MAX_USER_CAP)) {
    throw new RangeError(`cap must be a number in (0, ${MAX_USER_CAP}], got ${cap}`);
  }
  return {
    rungs: rungs.map((x) => Math.min(cap, x)) as Ladder,
    cap,
    changed: rungs.map((x) => x > cap) as [boolean, boolean, boolean],
  };
}

/** Flag when amountSol > 1.25% of the reserve; suggest ceil(amount / threshold) equal buys. */
export function splitWarning(amountSol: number, reserveSol: number): SplitWarning | undefined {
  const thresholdSol = SPLIT_RESERVE_SHARE * reserveSol;
  if (!(amountSol > thresholdSol)) return undefined;
  return { thresholdSol, splitInto: Math.ceil(amountSol / thresholdSol) };
}

export interface MeasuredRung {
  /** Percentile before floor / cap / monotonic step; NaN when history is thin and there is no prior entry. */
  raw: number;
  analogs: number;
  effectiveSample: number;
  usedPrior: boolean;
}

/** Rung j from the trade list alone (own analogs, prior mixed in when the effective sample is below 8). */
export function measuredRung(
  trades: readonly Trade[],
  quoteSlot: number,
  rung: 0 | 1 | 2,
  priorPoints: readonly number[] | undefined,
  horizonSlots: HorizonSlots = DEFAULT_HORIZON_SLOTS,
): MeasuredRung {
  const a = analogMoves(trades, quoteSlot, rung, horizonSlots);
  const s = sortWithWeights(a.moves, a.weights);
  let neff = 0;
  for (const w of s.weights) neff += w; // summed in value order, as the reference does
  const q = RUNG_PERCENTILES[rung];
  const m = s.values.length;
  if (neff >= MIN_EFFECTIVE_SAMPLE) {
    return { raw: weightedPercentileSorted(s.values, s.weights, q, neff), analogs: m, effectiveSample: neff, usedPrior: false };
  }
  if (priorPoints) {
    return {
      raw: mixedWeightedPercentile(s.values, s.weights, neff, priorPoints, PRIOR_WEIGHT, q),
      analogs: m,
      effectiveSample: neff,
      usedPrior: true,
    };
  }
  return { raw: NaN, analogs: m, effectiveSample: neff, usedPrior: false };
}

function pctLabel(q: number): string {
  return `${Math.round(q * 1000) / 10}th percentile`;
}

function percentText(x: number): string {
  return `${Math.round(x * 1e6) / 1e4}%`;
}

function lastRungText(rule: LastRungRule): string {
  if (rule.kind === "scale") return `×${rule.factor} by the last-rung rule`;
  if (rule.kind === "atLeast") return `raised to at least ${percentText(rule.min)} by the last-rung rule`;
  return "";
}

function validateHorizons(h: HorizonSlots): void {
  if (!Array.isArray(h) || h.length !== 3) throw new RangeError("horizonSlots must hold three numbers");
  for (let j = 0; j < 3; j++) {
    if (!Number.isInteger(h[j]) || h[j] < 1) throw new RangeError(`horizonSlots[${j}] must be a positive whole number of slots`);
    if (j > 0 && !(h[j] > h[j - 1])) throw new RangeError("horizonSlots must be strictly increasing");
  }
}

function validateLastRung(rule: LastRungRule): void {
  switch (rule?.kind) {
    case "scale":
      if (!(Number.isFinite(rule.factor) && rule.factor > 0)) throw new RangeError(`lastRung.factor must be a positive number, got ${rule.factor}`);
      return;
    case "atLeast":
      if (!(Number.isFinite(rule.min) && rule.min >= 0 && rule.min <= RUNG_CAP)) {
        throw new RangeError(`lastRung.min must be a number in [0, ${RUNG_CAP}], got ${rule.min}`);
      }
      return;
    case "none":
      return;
    default:
      throw new TypeError(`lastRung.kind must be "scale", "atLeast" or "none"`);
  }
}

function validate(input: LadderInput, horizonSlots: HorizonSlots, lastRung: LastRungRule): void {
  if (input.venue !== "curve" && input.venue !== "pool") throw new TypeError(`venue must be "curve" or "pool"`);
  if (!Number.isFinite(input.quoteSlot)) throw new TypeError("quoteSlot must be a finite number");
  if (!Number.isFinite(input.reserveSol)) throw new TypeError("reserveSol must be a finite number");
  if (!Number.isFinite(input.amountSol)) throw new TypeError("amountSol must be a finite number");
  if (input.isMayhem !== undefined && typeof input.isMayhem !== "boolean") throw new TypeError("isMayhem must be a boolean");
  validateHorizons(horizonSlots);
  validateLastRung(lastRung);
  if (input.prior) checkPrior(input.prior, horizonSlots);
  const t = input.trades;
  for (let i = 0; i < t.length; i++) {
    if (!Number.isFinite(t[i].slot)) throw new TypeError(`trades[${i}].slot is not a finite number`);
    if (i > 0 && t[i].slot < t[i - 1].slot) throw new RangeError(`trades must be in chronological order (index ${i})`);
  }
}

/**
 * Applies the last-rung rule to a clamped ladder and clamps again (floor, rule cap, non-decreasing), the order
 * the backtest uses. Returns the final ladder and the extra text for the third rung's source.
 */
function withLastRung(base: Ladder, rule: LastRungRule): { rungs: Ladder; note: string } {
  const adjusted = applyLastRung(base[2], rule);
  const rungs = clampLadder([base[0], base[1], adjusted]) as Ladder;
  let note = adjusted !== base[2] ? `, ${lastRungText(rule)}` : "";
  if (adjusted > RUNG_CAP) note += `, capped at ${RUNG_CAP * 100}%`;
  else if (adjusted < RUNG_FLOOR) note += `, raised to the ${RUNG_FLOOR * 100}% floor`;
  else if (rungs[2] > adjusted) note += ", raised to rung 2";
  return { rungs, note };
}

/** The automatic ladder for one quote. */
export function ladderFor(input: LadderInput): LadderResult {
  const horizonSlots = input.horizonSlots ?? DEFAULT_HORIZON_SLOTS;
  const lastRung = input.lastRung ?? DEFAULT_LAST_RUNG;
  validate(input, horizonSlots, lastRung);
  const { venue, quoteSlot, trades, reserveSol, ageSeconds, amountSol, prior } = input;
  const warning = splitWarning(amountSol, reserveSol);
  const warnings: LadderWarningCode[] = [];
  if (warning) warnings.push("split-suggested");
  if (input.isMayhem) warnings.push("mayhem-curve");
  const finish = (r: Omit<LadderResult, "warnings" | "warning">): LadderResult =>
    warning ? { ...r, warning, warnings } : { ...r, warnings };
  const measured = RUNGS.map((j) =>
    measuredRung(trades, quoteSlot, j, priorPointsFor(prior, venue, reserveSol, j), horizonSlots),
  );

  if (isYoungCurve(venue, reserveSol, ageSeconds)) {
    const why =
      ageSeconds !== undefined
        ? `curve is ${Math.round(ageSeconds)} s old`
        : `curve age unknown, reserve ${reserveSol.toFixed(1)} SOL < ${YOUNG_CURVE_PROXY_MAX_RESERVE_SOL}`;
    const perRung = RUNGS.map((j) => ({
      source: `fixed young-curve rung (${why})`,
      analogs: measured[j].analogs,
      effectiveSample: measured[j].effectiveSample,
    })) as [RungInfo, RungInfo, RungInfo];
    return finish({ rungs: [...YOUNG_CURVE_LADDER], kind: "young-fixed", perRung });
  }

  const band = reserveBand(reserveSol);
  if (measured.some((r) => Number.isNaN(r.raw))) {
    const base = [...FALLBACK_LADDER] as Ladder;
    const { rungs, note } = withLastRung(base, lastRung);
    const perRung = RUNGS.map((j) => ({
      source: `fixed fallback rung (thin history, no pump ${venue} prior for band ${band})${j === 2 ? note : ""}`,
      analogs: measured[j].analogs,
      effectiveSample: measured[j].effectiveSample,
      raw: Number.isNaN(measured[j].raw) ? undefined : measured[j].raw,
    })) as [RungInfo, RungInfo, RungInfo];
    return finish({ rungs, kind: "fallback", perRung, lastRung: { rule: lastRung, before: base[2], after: rungs[2] } });
  }

  const raws = measured.map((r) => r.raw);
  const base = clampLadder(raws) as Ladder;
  const { rungs, note } = withLastRung(base, lastRung);
  const perRung = RUNGS.map((j) => {
    const r = measured[j];
    const what = `${pctLabel(RUNG_PERCENTILES[j])} of the last ${r.analogs} buys' ${horizonSlots[j]}-slot move`;
    let source = r.usedPrior ? `${what}, mixed with the pump ${venue} prior (band ${band})` : what;
    if (raws[j] < RUNG_FLOOR) source += `, raised to the ${RUNG_FLOOR * 100}% floor`;
    else if (raws[j] > RUNG_CAP) source += `, capped at ${RUNG_CAP * 100}%`;
    if (j > 0 && base[j] > Math.min(RUNG_CAP, Math.max(RUNG_FLOOR, raws[j]))) source += `, raised to rung ${j}`;
    if (j === 2) source += note;
    return { source, analogs: r.analogs, effectiveSample: r.effectiveSample, raw: r.raw };
  }) as [RungInfo, RungInfo, RungInfo];
  const kind = measured.some((r) => r.usedPrior) ? "measured-with-prior" : "measured";
  return finish({ rungs, kind, perRung, lastRung: { rule: lastRung, before: base[2], after: rungs[2] } });
}
