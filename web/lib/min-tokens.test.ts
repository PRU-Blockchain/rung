// "At least N tokens" on the buy card: the page's helper against the client library's own
// functions (client/src/quote.ts), the ones the signed buy uses (direct.ts `directMinTokensOut`
// -> `minTokensForRung`, whose cap floor is `minTokensAt(expectedTokensSeen, capBps)`).

import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { test } from "node:test";

import { atLeastTokens } from "./min-tokens.ts";

// The client's sources import their siblings without an extension ("./constants"); let node find the .ts file.
// (registerHooks is in node 24; the project's @types/node is older, hence the type here.)
type Resolve = (specifier: string, context: unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks: (hooks: { resolve: (specifier: string, context: unknown, nextResolve: Resolve) => unknown }) => void };
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
      throw e;
    }
  },
});

type Quote = {
  minTokensAt: (expectedTokens: bigint, slippageBps: number) => bigint;
  minTokensForRung: (seen: bigint, start: bigint, rungBps: number, capBps: number) => bigint;
};
const client = (await import("../../client/src/quote.ts")) as unknown as Quote;

const SEEN = [1n, 9_999n, 10_000n, 33_744_740_598n, 2_798_996_657_422n, 123_456_789_012_345n, (1n << 64n) - 1n];
const CAPS = [1, 50, 100, 1234, 1500, 2400, 3000, 5000, 10_000];

test("at least N tokens: the same number as the client's cap floor (minTokensAt)", () => {
  for (const seen of SEEN) for (const cap of CAPS) assert.equal(atLeastTokens(seen, cap), client.minTokensAt(seen, cap), `${seen} @ ${cap}`);
  // One worked by hand: 1,000,000,000 seen at 15% -> ceil(1e9 * 10000 / 11500) = 869,565,218.
  assert.equal(atLeastTokens(1_000_000_000n, 1500), 869_565_218n);
});

test("at least N tokens: no level of the signed buy can go below it (minTokensForRung)", () => {
  const seen = 2_798_996_657_422n;
  for (const cap of [1500, 3000, 5000]) {
    const floor = atLeastTokens(seen, cap);
    // The price at the reference may have moved either way; the level may be any of the three.
    for (const start of [seen / 2n, (seen * 9n) / 10n, seen, (seen * 11n) / 10n]) {
      for (const rung of [50, 100, 300, 750, cap]) {
        const limit = client.minTokensForRung(seen, start, rung, cap);
        assert.ok(limit >= floor, `rung ${rung}, start ${start}, cap ${cap}`);
      }
    }
    // When the level allows more room than the max slippage, the limit is exactly the floor.
    assert.equal(client.minTokensForRung(seen, seen / 2n, cap, cap), floor);
  }
});
