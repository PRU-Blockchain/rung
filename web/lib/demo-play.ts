// How the buy card plays "Watch a real buy" (lib/demo-buy.ts holds the buy and its timeline): what the
// fields show, when the end choices appear, and what a key pressed over the replay leaves in a field.
// Pure (tests: lib/demo-play.test.ts).

import { DEMO_BUY, type DemoStep } from "./demo-buy.ts";
import { atLeastTokens } from "./min-tokens.ts";

/** rungbot.xyz/demo opens the home page and starts the replay. */
export const isDemoPath = (pathname: string) => pathname.replace(/\/+$/, "") === "/demo";

/** Lamports as the amount field writes them: "0.01", no unit. */
export function solFieldText(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** What the fields show while the replay plays: the real buy's token and amount. */
export const DEMO_FIELDS = { mint: DEMO_BUY.mint, amount: solFieldText(DEMO_BUY.amountLamports) } as const;

/** The fewest tokens the real buy accepted at any level: its own quote and max slippage. */
export const DEMO_AT_LEAST = atLeastTokens(DEMO_BUY.expectedTokensSeen, DEMO_BUY.capBps);

/** The receipt is on screen: the replay offers what to do next. */
export const demoEnded = (step: DemoStep) => step === "receipt";

/**
 * The user types into the token field while it shows the replay's token: the replay stops and the field keeps only what
 * the user added (a key typed after the token, a paste over it); a key that only deleted part of it leaves the field empty.
 * (The amount field keeps its text as typed: the replay's 0.01 SOL is a real amount to start from.)
 */
export function typedOverDemo(typed: string, shown: string): string {
  if (typed.startsWith(shown)) return typed.slice(shown.length);
  if (shown.startsWith(typed)) return "";
  return typed;
}
