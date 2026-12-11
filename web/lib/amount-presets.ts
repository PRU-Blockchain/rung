// The amount field's quick picks (0.01 · 0.05 · 0.1 · 0.5 · 1 SOL): shown under the field while it has
// focus, one tap writes the amount. Pure (tests: lib/amount-presets.test.ts).

import { parseAmount } from "./app-logic.ts";

export const AMOUNT_PRESETS = ["0.01", "0.05", "0.1", "0.5", "1"] as const;

/** The picks the site accepts: none above its per-buy maximum. */
export function amountPresets(maxLamports: bigint): string[] {
  return AMOUNT_PRESETS.filter((p) => {
    const v = parseAmount(p, maxLamports);
    return v.kind === "ok";
  });
}

/** True when the field holds this pick's amount ("0.10", "0,1" and "0.1" alike). */
export function isPresetPicked(fieldText: string, preset: string): boolean {
  const a = parseAmount(fieldText);
  const b = parseAmount(preset);
  return a.kind === "ok" && b.kind === "ok" && a.value === b.value;
}
