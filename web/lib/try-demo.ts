// "Try the demo": the visitor's own token and amount, no wallet, nothing sent. The card reads the live price three
// times (GET /api/ladder's `quote`) and this file does the program's own comparison on those reads:
//   1. seen       the price at the moment "Buy (demo)" is pressed: the quote a signed buy would carry
//   2. reference  about 2 s later: the moment the relayer would write the reference record
//   3. fill       about 1.5 s later: the moment the buy would land
// `quote.expectedTokens` is what the amount buys at that moment, fees included (the value a real buy sends as
// `expected_tokens_seen`); `quote.rawTokens` is the fee-free quote on the same reserves. The reference follows the
// program's `open_order`: seen x raw now / raw seen (client/src/quote.ts `expectedTokensStart`), or the reference
// read's own expected tokens when a raw quote is missing. Each level's floor is the program's `min_tokens_for_rung`:
// the stricter of the max slippage floor (from the seen quote) and the level's floor (from the reference).
// Pure (tests: lib/try-demo.test.ts).

import { APP } from "./app-copy.ts";
import { pctText, solText, tokensText, vsSeenText } from "./app-logic.ts";
import { atLeastTokens } from "./min-tokens.ts";

/** One read of GET /api/ladder's `quote` (decimal strings), or null when the read failed. */
export type QuoteRead = { expectedTokens: string | null; rawTokens: string | null } | null;

export interface TryInput {
  amountLamports: bigint;
  rungsBps: readonly [number, number, number];
  capBps: number;
  seen: QuoteRead;
  reference: QuoteRead;
  fill: QuoteRead;
}

export type TryOutcome =
  | { kind: "filled"; level: 1 | 2 | 3; tokens: bigint; seenTokens: bigint; referenceTokens: bigint; minTokens: bigint }
  /** stage "reference": the price passed the max slippage before the record; "fill": the landing price fit no level. */
  | { kind: "not-bought"; stage: "reference" | "fill"; why: "cap" | "levels"; seenTokens: bigint; referenceTokens: bigint; tokens: bigint | null }
  /** A read failed or carried no quote: no result is shown. */
  | { kind: "error"; stage: "seen" | "reference" | "fill" };

function tokensOf(r: QuoteRead): bigint | null {
  if (!r || r.expectedTokens === null || !/^\d+$/.test(r.expectedTokens)) return null;
  const v = BigInt(r.expectedTokens);
  return v > 0n ? v : null;
}

function rawOf(r: QuoteRead): bigint | null {
  if (!r || r.rawTokens === null || !/^\d+$/.test(r.rawTokens)) return null;
  const v = BigInt(r.rawTokens);
  return v > 0n ? v : null;
}

/** The reference expected tokens: the program's seen x raw now / raw seen, or the read's own quote without raw quotes. */
export function referenceTokens(seen: QuoteRead, reference: QuoteRead): bigint | null {
  const s = tokensOf(seen);
  const r = tokensOf(reference);
  if (s === null || r === null) return null;
  const rawSeen = rawOf(seen);
  const rawNow = rawOf(reference);
  return rawSeen !== null && rawNow !== null ? (s * rawNow) / rawSeen : r;
}

/** Only the first two reads: null while the buy may go on, else its end at the reference. */
export function referenceStage(i: Omit<TryInput, "fill">): TryOutcome | null {
  const seenTokens = tokensOf(i.seen);
  if (seenTokens === null) return { kind: "error", stage: "seen" };
  const ref = referenceTokens(i.seen, i.reference);
  if (ref === null) return { kind: "error", stage: "reference" };
  if (ref < atLeastTokens(seenTokens, i.capBps)) return { kind: "not-bought", stage: "reference", why: "cap", seenTokens, referenceTokens: ref, tokens: null };
  return null;
}

/** The three reads -> the level the buy would fill on, or why it would not. */
export function tryOutcome(i: TryInput): TryOutcome {
  const early = referenceStage(i);
  if (early) return early;
  const seenTokens = tokensOf(i.seen)!;
  const ref = referenceTokens(i.seen, i.reference)!;
  const tokens = tokensOf(i.fill);
  if (tokens === null) return { kind: "error", stage: "fill" };
  const capFloor = atLeastTokens(seenTokens, i.capBps);
  for (let n = 0; n < 3; n++) {
    const rungFloor = atLeastTokens(ref, i.rungsBps[n]);
    const min = capFloor > rungFloor ? capFloor : rungFloor;
    if (tokens >= min) return { kind: "filled", level: (n + 1) as 1 | 2 | 3, tokens, seenTokens, referenceTokens: ref, minTokens: min };
  }
  return { kind: "not-bought", stage: "fill", why: tokens < capFloor ? "cap" : "levels", seenTokens, referenceTokens: ref, tokens };
}

/** The demo receipt: only what the reads give. No network fee, rent, tip, total or transaction: none of them is known. */
export interface TryReceipt {
  level: string;
  tokens: string;
  vsSeen: string | null;
  spent: string;
}

export function tryReceipt(o: TryOutcome, amountLamports: bigint, rungsBps: readonly number[]): TryReceipt | null {
  if (o.kind !== "filled") return null;
  return {
    level: APP.buy.rLevel(o.level, pctText(rungsBps[o.level - 1] ?? 0)),
    tokens: tokensText(o.tokens),
    // a buy of an exact SOL amount spends all of it on the token
    vsSeen: vsSeenText(amountLamports, o.tokens, amountLamports, o.seenTokens),
    spent: solText(amountLamports),
  };
}

/** The status line at the end of a demo buy. */
export function tryHeadline(o: TryOutcome): string {
  const T = APP.buy.tryDemo;
  if (o.kind === "filled") return T.filled(o.level);
  if (o.kind === "error") return T.readFailed;
  return o.why === "cap" ? T.notBoughtCap : T.notBoughtLevels;
}

/** How many levels the card opens before the end: up to the filled one, all three when none fit, one otherwise. */
export function levelsOpened(o: TryOutcome): number {
  if (o.kind === "filled") return o.level;
  if (o.kind === "not-bought" && o.stage === "fill") return 3;
  return 1;
}
