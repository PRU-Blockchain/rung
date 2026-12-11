import assert from "node:assert/strict";
import { test } from "node:test";

import { AMOUNT_PRESETS, amountPresets, isPresetPicked } from "./amount-presets.ts";

test("amount picks: 0.01 · 0.05 · 0.1 · 0.5 · 1 SOL, none above the site's maximum", () => {
  assert.deepEqual([...AMOUNT_PRESETS], ["0.01", "0.05", "0.1", "0.5", "1"]);
  // the site's limit since 11 Dec 2026: 10 SOL, so all five
  assert.deepEqual(amountPresets(10_000_000_000n), ["0.01", "0.05", "0.1", "0.5", "1"]);
  assert.deepEqual(amountPresets(1_000_000_000n), ["0.01", "0.05", "0.1", "0.5", "1"], "1 SOL is allowed at a 1 SOL maximum");
  assert.deepEqual(amountPresets(100_000_000n), ["0.01", "0.05", "0.1"]);
  assert.deepEqual(amountPresets(5_000_000n), []);
});

test("amount picks: the pick that matches the field is marked, whatever the field's spelling", () => {
  assert.equal(isPresetPicked("0.01", "0.01"), true);
  assert.equal(isPresetPicked("0,1", "0.1"), true);
  assert.equal(isPresetPicked("0.10", "0.1"), true);
  assert.equal(isPresetPicked("1.0", "1"), true);
  assert.equal(isPresetPicked("0.011", "0.01"), false);
  assert.equal(isPresetPicked("", "0.01"), false);
  assert.equal(isPresetPicked("abc", "0.01"), false);
});
