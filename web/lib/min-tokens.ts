// "At least N tokens" on the buy card. The fewest tokens the signed buy accepts at any level is its
// max-slippage floor: the client library's `minTokensAt(expectedTokensSeen, capBps)` (client/src/quote.ts,
// the program's `min_tokens_at`), which `minTokensForRung` never goes below. The client module also
// loads @solana/web3.js, so the page keeps this one line of arithmetic here instead of pulling the
// whole library into the first screen; lib/min-tokens.test.ts checks it against the client's function.

const BPS = 10_000n;
const U64_MAX = (1n << 64n) - 1n;

/** ceil(expectedTokensSeen x 10,000 / (10,000 + capBps)): the same rounding as the program. */
export function atLeastTokens(expectedTokensSeen: bigint, capBps: number): bigint {
  const denominator = BPS + BigInt(capBps);
  const v = (expectedTokensSeen * BPS + denominator - 1n) / denominator;
  if (v < 0n || v > U64_MAX) throw new RangeError("min tokens overflows u64");
  return v;
}
