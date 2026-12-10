// The rule library's pump-only prior tables, bundled with the code so a serverless host needs no
// file access. A prior is used only when a token has too few recent buys of its own.
//  - CG1 (the default): built from CoinGecko trade rows of the 22 Nov 2026 window. Curves from the
//    rows alone; pools from the rows, the pool's balances, one on-chain constant per pool and Pump's
//    public fee table; mayhem pools left out.
//  - W1, W2, W3: built from Solana blocks we decoded ourselves (22, 20 and 21 Nov 2026).
// On the 8 Dec 2026 window (out of sample) CG1 and W1 filled the same buys.
import CG1 from "./rule/prior/prior-pump-CG1.json" with { type: "json" };
import W1 from "./rule/prior/prior-pump-W1.json" with { type: "json" };
import W2 from "./rule/prior/prior-pump-W2.json" with { type: "json" };
import W3 from "./rule/prior/prior-pump-W3.json" with { type: "json" };
import type { PriorTable } from "./rule/index.ts";

export const PRIORS: Record<"CG1" | "W1" | "W2" | "W3", PriorTable> = {
  CG1: CG1 as unknown as PriorTable,
  W1: W1 as unknown as PriorTable,
  W2: W2 as unknown as PriorTable,
  W3: W3 as unknown as PriorTable,
};
