// The cap the service suggests when the buyer names none. Run: node --import tsx --test test/ladder/cap.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { SUGGESTED_CAP, suggestedCapBps } from "../../src/ladder/cap.ts";

test("suggested cap: 50% on a young curve; otherwise twice the last level, at least 15% and at most 30%", () => {
  assert.equal(suggestedCapBps("young-fixed", 0.75), 5000);
  assert.equal(suggestedCapBps("young-fixed", 0.01), 5000, "a young curve keeps 50% whatever its levels");
  // a calm pool: 0.5 / 0.7 / 1.4% -> the floor
  assert.equal(suggestedCapBps("measured", 0.014), 1500);
  assert.equal(suggestedCapBps("measured-with-prior", 0.06), 1500, "6% x 2 = 12% is still under the floor");
  assert.equal(suggestedCapBps("measured", 0.09), 1800);
  assert.equal(suggestedCapBps("measured", 0.1234), 2468);
  // a volatile token: 20% x 2 would be 40% -> the ceiling
  assert.equal(suggestedCapBps("measured", 0.2), 3000);
  assert.equal(suggestedCapBps("fallback", 0.5), 3000);
  assert.equal(suggestedCapBps("measured", Number.NaN), 1500);
  assert.deepEqual(SUGGESTED_CAP, { youngBps: 5000, floorBps: 1500, ceilingBps: 3000, timesLastLevel: 2 });
});
