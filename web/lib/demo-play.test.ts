import assert from "node:assert/strict";
import { test } from "node:test";

import { DEMO_BUY, DEMO_STEPS } from "./demo-buy.ts";
import { DEMO_AT_LEAST, DEMO_FIELDS, demoEnded, isDemoPath, solFieldText, typedOverDemo } from "./demo-play.ts";
import { atLeastTokens } from "./min-tokens.ts";

test("demo play: /demo starts the replay, other pages do not", () => {
  assert.equal(isDemoPath("/demo"), true);
  assert.equal(isDemoPath("/demo/"), true);
  assert.equal(isDemoPath("/"), false);
  assert.equal(isDemoPath("/buy"), false);
  assert.equal(isDemoPath("/demos"), false);
});

test("demo play: the fields show the real buy's token and amount", () => {
  assert.equal(DEMO_FIELDS.mint, DEMO_BUY.mint);
  assert.equal(DEMO_FIELDS.amount, "0.01");
  assert.equal(solFieldText(10_000_000n), "0.01");
  assert.equal(solFieldText(1_000_000_000n), "1");
  assert.equal(solFieldText(1_500_000_001n), "1.500000001");
  assert.equal(DEMO_AT_LEAST, atLeastTokens(DEMO_BUY.expectedTokensSeen, DEMO_BUY.capBps));
});

test("demo play: the next-step choices come with the receipt, not before", () => {
  assert.deepEqual(
    DEMO_STEPS.map((s) => demoEnded(s.step)),
    [false, false, false, false, false, true],
  );
});

test("demo play: a key over the replay's value keeps only what the user added", () => {
  const m = DEMO_BUY.mint;
  assert.equal(typedOverDemo(`${m}x`, m), "x", "typed after the value");
  assert.equal(typedOverDemo("So11111111111111111111111111111111111111112", m), "So11111111111111111111111111111111111111112", "a paste over it");
  assert.equal(typedOverDemo(m.slice(0, -1), m), "", "a key that only deleted");
  assert.equal(typedOverDemo("7", m), "7", "the value selected and replaced");
  assert.equal(typedOverDemo("", m), "");
});
