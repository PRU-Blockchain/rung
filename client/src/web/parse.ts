// Text -> numbers for the buy's inputs, shared by the devnet CLI (scripts/direct-rules.ts re-exports them) and
// the website (inputs.ts). Pure.

/** "1.5" (percent) -> 150 basis points; at most two decimals, 0 < x <= 100. */
export function percentToBps(text: string, what: string): number {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new Error(`${what} must be a percent with at most two decimals, e.g. 1.5`);
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bps < 1 || bps > 10_000) throw new Error(`${what} must be above 0% and at most 100%`);
  return bps;
}

/** "--rungs 1,3,6" -> [100, 300, 600]; three, non-decreasing. */
export function parseRungs(text: string): [number, number, number] {
  const parts = text.split(",");
  if (parts.length !== 3) throw new Error("--rungs takes three percents, e.g. 1,3,6");
  const bps = parts.map((p, i) => percentToBps(p, `rung ${i}`)) as [number, number, number];
  if (bps[0] > bps[1] || bps[1] > bps[2]) throw new Error("--rungs must not decrease");
  return bps;
}

/** "0.01" -> 10_000_000 lamports, exactly. */
export function parseSol(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,9}))?$/.exec(text);
  if (!m) throw new Error(`not a SOL amount with at most 9 decimals: ${text}`);
  return BigInt(m[1]) * 1_000_000_000n + BigInt((m[2] ?? "").padEnd(9, "0"));
}
