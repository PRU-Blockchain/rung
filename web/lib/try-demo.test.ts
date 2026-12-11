import assert from "node:assert/strict";
import { test } from "node:test";

import { atLeastTokens } from "./min-tokens.ts";
import { levelsOpened, referenceStage, referenceTokens, tryHeadline, tryOutcome, tryReceipt } from "./try-demo.ts";

const q = (expected: bigint | null, raw: bigint | null = expected) => ({
  expectedTokens: expected === null ? null : expected.toString(),
  rawTokens: raw === null ? null : raw.toString(),
});
// levels 1%, 3%, 6%, max slippage 15%; 0.01 SOL
const base = { amountLamports: 10_000_000n, rungsBps: [100, 300, 600] as const, capBps: 1500 };
const SEEN = 1_000_000_000n;

test("try demo: an unmoved price fills on level 1", () => {
  const o = tryOutcome({ ...base, seen: q(SEEN), reference: q(SEEN), fill: q(SEEN) });
  assert.equal(o.kind, "filled");
  if (o.kind !== "filled") return;
  assert.equal(o.level, 1);
  assert.equal(o.tokens, SEEN);
  assert.equal(o.minTokens, atLeastTokens(SEEN, 100));
  assert.equal(levelsOpened(o), 1);
  assert.equal(tryHeadline(o), "Demo: would have filled on level 1.");
  const r = tryReceipt(o, base.amountLamports, base.rungsBps);
  assert.deepEqual(r, { level: "level 1 (up to 1%)", tokens: "1,000", vsSeen: "the same price", spent: "0.01 SOL" });
});

test("try demo: a price 2% worse at landing steps up to level 2", () => {
  // the landing read buys 2% fewer tokens than the reference: past level 1 (1%), within level 2 (3%)
  const fill = (SEEN * 100n) / 102n;
  const o = tryOutcome({ ...base, seen: q(SEEN), reference: q(SEEN), fill: q(fill) });
  assert.equal(o.kind, "filled");
  if (o.kind !== "filled") return;
  assert.equal(o.level, 2);
  assert.equal(levelsOpened(o), 2);
  const r = tryReceipt(o, base.amountLamports, base.rungsBps);
  assert.equal(r?.level, "level 2 (up to 3%)");
  assert.equal(r?.vsSeen, "2% above");
});

test("try demo: the reference follows the program's seen x raw now / raw seen", () => {
  // the fee-free quote fell 4%: the reference is the seen quote scaled the same way, not the read's own number
  const seen = q(SEEN, 1_010_000_000n);
  const ref = q(123n, 969_600_000n);
  assert.equal(referenceTokens(seen, ref), (SEEN * 969_600_000n) / 1_010_000_000n);
  // without raw quotes, the reference read's own expected tokens
  assert.equal(referenceTokens(q(SEEN, null), q(950_000_000n, null)), 950_000_000n);
});

test("try demo: a reference past the max slippage is not bought, before any landing read", () => {
  const ref = (SEEN * 100n) / 120n; // 20% worse: past 15%
  const early = referenceStage({ ...base, seen: q(SEEN), reference: q(ref) });
  assert.equal(early?.kind, "not-bought");
  const o = tryOutcome({ ...base, seen: q(SEEN), reference: q(ref), fill: q(SEEN) });
  assert.equal(o.kind, "not-bought");
  if (o.kind !== "not-bought") return;
  assert.equal(o.stage, "reference");
  assert.equal(o.why, "cap");
  assert.equal(tryHeadline(o), "Not bought: the price moved past your max slippage. Nothing would have been paid.");
  assert.equal(tryReceipt(o, base.amountLamports, base.rungsBps), null);
  assert.equal(levelsOpened(o), 1);
});

test("try demo: a landing price past every level, or past the max slippage, is not bought", () => {
  // 8% worse than the reference: past level 3 (6%), still inside the 15% max slippage
  const levels = tryOutcome({ ...base, seen: q(SEEN), reference: q(SEEN), fill: q((SEEN * 100n) / 108n) });
  assert.equal(levels.kind === "not-bought" && levels.why, "levels");
  assert.equal(levelsOpened(levels), 3);
  assert.equal(tryHeadline(levels), "Not bought: the price moved past level 3. Nothing would have been paid.");
  // 20% worse than seen at landing: the max slippage floor holds even with a wide level
  const cap = tryOutcome({ ...base, rungsBps: [100, 300, 3000], seen: q(SEEN), reference: q(SEEN), fill: q((SEEN * 100n) / 120n) });
  assert.equal(cap.kind === "not-bought" && cap.why, "cap");
});

test("try demo: the max slippage floor stops a level the reference alone would allow", () => {
  // the reference moved 14% (inside the 15% max): level 1 from it would accept far below the seen price, the floor does not
  const ref = (SEEN * 100n) / 114n;
  const fill = (ref * 100n) / 102n; // 2% under the reference, about 16% under seen
  const o = tryOutcome({ ...base, seen: q(SEEN), reference: q(ref), fill: q(fill) });
  assert.equal(o.kind, "not-bought");
});

test("try demo: a failed or empty read gives no result", () => {
  assert.deepEqual(tryOutcome({ ...base, seen: null, reference: q(SEEN), fill: q(SEEN) }), { kind: "error", stage: "seen" });
  assert.deepEqual(tryOutcome({ ...base, seen: q(SEEN), reference: null, fill: q(SEEN) }), { kind: "error", stage: "reference" });
  assert.deepEqual(tryOutcome({ ...base, seen: q(SEEN), reference: q(SEEN), fill: null }), { kind: "error", stage: "fill" });
  assert.deepEqual(tryOutcome({ ...base, seen: q(null), reference: q(SEEN), fill: q(SEEN) }), { kind: "error", stage: "seen" });
  const e = tryOutcome({ ...base, seen: q(SEEN), reference: q(SEEN), fill: q(0n) });
  assert.equal(tryHeadline(e), "Could not read the live price. Try again.");
  assert.equal(tryReceipt(e, base.amountLamports, base.rungsBps), null);
});
