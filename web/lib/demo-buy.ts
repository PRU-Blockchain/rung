// "Watch a real buy": one real Rung Auto buy on mainnet, played on the buy card with no wallet.
// `DEMO_BUY` holds the values read from the chain; `demoFrameAt(ms)` gives the card's live state at
// a moment of the demo. Pure: no fetch, no timer (tests: lib/demo-buy.test.ts).
//
// Every value below was read from one transaction with measure/demo-buy.mjs (one read-only
// `getTransaction` to the public mainnet RPC, decoded with the client library's
// `decodeBuyDirectData` and `parseEvents`):
//   cd client && node --import tsx ../measure/demo-buy.mjs
// Nothing is made up. The token's symbol is not in the transaction, so it is left out. The demo
// runs in about 9 seconds; the real buy took longer (signed at slot 480208862, filled at slot
// 480208994): only the timing is shortened, the order of the states and every number are the buy's own.

import { type Live, type Receipt, receipt } from "./app-logic.ts";
import { atLeastTokens } from "./min-tokens.ts";

export const DEMO_BUY = {
  /** The buy transaction's signature. */
  signature: "SiPe8UqQ8CHmuYPkE6S8b9phuFKgtoirMuShUVKZrGKYqbawBW4af6881E8Je1NnLTZypexR5FhV4fCjoQQBy6i",
  /** getTransaction `slot`. */
  slot: 480_208_994,
  /** getTransaction `blockTime` (unix seconds): 11 Dec 2026, 12:52:06 UTC. */
  blockTime: 1_796_993_526,
  /** The signer and fee payer (account key 0): the buyer's wallet. */
  user: "D8CWeFJPF16jGUjJ7s7oZ27qXi1jc17w61vL64S5y9ng",
  /** DirectFilled event `mint`. */
  mint: "CSocnzcRpgSCr1naKcNTieWZUxb6rABe45j844m7pump",
  /** post token balance `decimals` of the buyer's token account. */
  decimals: 6,
  /** buy_direct `venue` = PumpSwap: a PumpSwap pool. */
  venue: "pool",
  /** buy_direct `amount` (lamports): 0.01 SOL. */
  amountLamports: 10_000_000n,
  /** buy_direct `expected_tokens_seen`: the quote the buyer saw (raw units, 6 decimals). */
  expectedTokensSeen: 687_500_893n,
  /** buy_direct `cap_bps`: max slippage 15%. */
  capBps: 1500,
  /** buy_direct `rungs_bps`: the three levels, 0.5%, 0.5%, 3.19%. */
  rungsBps: [50, 50, 319] as [number, number, number],
  /** buy_direct `sign_slot` and `valid_until_slot`. */
  signSlot: 480_208_862,
  validUntilSlot: 480_209_012,
  /** The DirectFilled event (Rung's log). */
  fill: {
    /** `rung_index` 0: filled on level 1. */
    rungIndex: 0,
    /** `tokens_bought` (raw units). */
    tokensBought: 687_500_893n,
    /** `lamports_spent`. */
    lamportsSpent: 10_000_000n,
    /** `min_tokens_out`: the fewest tokens level 1 accepted against the reference. */
    minTokensOut: 684_080_491n,
    /** `reference_slot`: the relayer's reference record, written at slot 480208990. */
    referenceSlot: 480_208_990n,
    /** `slot` of the fill. */
    slot: 480_208_994n,
  },
  /** getTransaction `meta.fee`. */
  networkFeeLamports: 6_300n,
  /** The last instruction: a System transfer from the buyer, in a transaction with the jitodontfront marker (the client's Jito tip). */
  jitoTipLamports: 6_937n,
  /** `meta.preBalances[0]` and `meta.postBalances[0]`: the buyer's SOL before and after this transaction. */
  balanceBeforeLamports: 20_489_527n,
  balanceAfterLamports: 9_708_940n,
} as const;

export type DemoStep = "ladder" | "wallet" | "sending" | "level-open" | "filled" | "receipt";

/** When each state starts (ms from the start of the demo). */
export const DEMO_STEPS: readonly { step: DemoStep; fromMs: number }[] = [
  { step: "ladder", fromMs: 0 },
  { step: "wallet", fromMs: 1_800 },
  { step: "sending", fromMs: 3_600 },
  { step: "level-open", fromMs: 5_000 },
  { step: "filled", fromMs: 6_600 },
  { step: "receipt", fromMs: 7_600 },
];
/** The demo's length; after it the last state stays. */
export const DEMO_DURATION_MS = 9_000;

/** The parts of the buy card's props (app/buy/buy-card.tsx `BuyCardProps`) that change while the buy runs. */
export interface DemoFrame {
  step: DemoStep;
  live: Live;
  liveRungs: [number, number, number] | null;
  signedAtLeast: bigint | null;
  receipt: Receipt | null;
  logs: string[];
  canBuy: boolean;
}

/** The receipt the buy page itself would show for this buy (lib/app-logic.ts `receipt`), from the real values. */
export function demoReceipt(): Receipt {
  const b = DEMO_BUY;
  return receipt({
    result: { fill: b.fill, buySignature: b.signature },
    amountLamports: b.amountLamports,
    seenExpectedTokens: b.expectedTokensSeen,
    rungsBps: b.rungsBps,
    network: "mainnet",
    tipLamports: b.jitoTipLamports,
    balanceBefore: b.balanceBeforeLamports,
    balanceAfter: b.balanceAfterLamports,
  });
}

// Log lines from the chain's own slots (the card's technical log).
const LOG_RECORD = `slot ${DEMO_BUY.fill.referenceSlot}: reference record written, level 1 open`;
const LOG_FILLED = `slot ${DEMO_BUY.fill.slot}: filled on level 1`;

/** The card's live state `elapsedMs` after the demo started (before 0: the first state; after the end: the last). */
export function demoFrameAt(elapsedMs: number): DemoFrame {
  const t = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  let step: DemoStep = "ladder";
  for (const s of DEMO_STEPS) if (t >= s.fromMs) step = s.step;
  const running = { liveRungs: DEMO_BUY.rungsBps, signedAtLeast: atLeastTokens(DEMO_BUY.expectedTokensSeen, DEMO_BUY.capBps), receipt: null, canBuy: false };
  switch (step) {
    case "ladder":
      return { step, live: { phase: "idle", open: 0 }, liveRungs: null, signedAtLeast: null, receipt: null, logs: [], canBuy: true };
    case "wallet":
      return { step, live: { phase: "wallet", open: 0 }, ...running, logs: [] };
    case "sending":
      return { step, live: { phase: "sending", open: 1 }, ...running, logs: [] };
    case "level-open":
      // the real buy filled on level 1: no higher level was opened, so the demo opens none
      return { step, live: { phase: "sending", open: 1 }, ...running, logs: [LOG_RECORD] };
    case "filled":
      return { step, live: { phase: "filled", open: 1, filledLevel: 1 }, ...running, logs: [LOG_RECORD, LOG_FILLED] };
    default:
      return { step, live: { phase: "filled", open: 1, filledLevel: 1 }, ...running, receipt: demoReceipt(), logs: [LOG_RECORD, LOG_FILLED], canBuy: true };
  }
}
