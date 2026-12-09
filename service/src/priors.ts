// The rule library's pump-only prior tables (one per measurement window), bundled with the code so
// a serverless host needs no file access.
import W1 from "./rule/prior/prior-pump-W1.json" with { type: "json" };
import W2 from "./rule/prior/prior-pump-W2.json" with { type: "json" };
import W3 from "./rule/prior/prior-pump-W3.json" with { type: "json" };
import type { PriorTable } from "./rule/index.ts";

export const PRIORS: Record<"W1" | "W2" | "W3", PriorTable> = {
  W1: W1 as unknown as PriorTable,
  W2: W2 as unknown as PriorTable,
  W3: W3 as unknown as PriorTable,
};
