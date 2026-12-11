import assert from "node:assert/strict";
import { test } from "node:test";

import { receipt } from "./app-logic.ts";
import { DEMO_BUY, DEMO_DURATION_MS, DEMO_STEPS, demoFrameAt, demoReceipt } from "./demo-buy.ts";
import { atLeastTokens } from "./min-tokens.ts";

test("demo buy: the real values read from the chain (measure/demo-buy.mjs)", () => {
  assert.equal(DEMO_BUY.signature, "SiPe8UqQ8CHmuYPkE6S8b9phuFKgtoirMuShUVKZrGKYqbawBW4af6881E8Je1NnLTZypexR5FhV4fCjoQQBy6i");
  assert.equal(DEMO_BUY.slot, 480_208_994);
  assert.equal(DEMO_BUY.mint, "CSocnzcRpgSCr1naKcNTieWZUxb6rABe45j844m7pump");
  assert.equal(DEMO_BUY.venue, "pool");
  assert.equal(DEMO_BUY.amountLamports, 10_000_000n);
  assert.deepEqual(DEMO_BUY.rungsBps, [50, 50, 319]);
  assert.equal(DEMO_BUY.capBps, 1500);
  assert.equal(DEMO_BUY.fill.rungIndex, 0);
  assert.equal(DEMO_BUY.fill.referenceSlot, 480_208_990n, "the relayer's reference record");
  assert.equal(DEMO_BUY.fill.tokensBought, 687_500_893n);
  assert.equal(DEMO_BUY.fill.lamportsSpent, 10_000_000n);
  assert.equal(DEMO_BUY.networkFeeLamports, 6_300n);
  assert.equal(DEMO_BUY.jitoTipLamports, 6_937n);
  assert.equal(DEMO_BUY.balanceBeforeLamports - DEMO_BUY.balanceAfterLamports, 10_780_587n);
  assert.equal("symbol" in DEMO_BUY, false, "no symbol: the transaction does not carry one");
});

test("demo buy: the states play in the buy card's order, about 9 s in all, and hold the last one", () => {
  assert.ok(DEMO_DURATION_MS >= 8_000 && DEMO_DURATION_MS <= 10_000);
  const seen: string[] = [];
  for (let t = 0; t <= DEMO_DURATION_MS + 2_000; t += 50) {
    const s = demoFrameAt(t).step;
    if (seen.at(-1) !== s) seen.push(s);
  }
  assert.deepEqual(seen, ["ladder", "wallet", "sending", "level-open", "filled", "receipt"]);
  assert.deepEqual(seen, DEMO_STEPS.map((s) => s.step));
  assert.equal(demoFrameAt(-5).step, "ladder");
  assert.equal(demoFrameAt(Number.NaN).step, "ladder");
  assert.equal(demoFrameAt(DEMO_DURATION_MS * 10).step, "receipt");
});

test("demo buy: each frame is a state the buy card knows, with the real levels and the real fill", () => {
  const at = (step: string) => demoFrameAt(DEMO_STEPS.find((s) => s.step === step)!.fromMs);
  assert.deepEqual(at("ladder").live, { phase: "idle", open: 0 });
  assert.equal(at("ladder").liveRungs, null);
  assert.equal(at("ladder").canBuy, true);
  assert.deepEqual(at("wallet").live, { phase: "wallet", open: 0 });
  assert.deepEqual(at("sending").live, { phase: "sending", open: 1 });
  // the real buy filled at level 1: no higher level was ever opened, so none is shown
  assert.deepEqual(at("level-open").live, { phase: "sending", open: 1 });
  for (const s of ["wallet", "sending", "level-open", "filled", "receipt"]) {
    assert.deepEqual(at(s).liveRungs, [50, 50, 319]);
    assert.equal(at(s).signedAtLeast, atLeastTokens(DEMO_BUY.expectedTokensSeen, DEMO_BUY.capBps));
  }
  assert.deepEqual(at("filled").live, { phase: "filled", open: 1, filledLevel: 1 });
  assert.equal(at("filled").receipt, null);
  assert.ok(at("level-open").logs.some((l) => l.includes("480208990")));
  for (const t of [0, 2_000, 4_000, 6_000]) assert.equal(demoFrameAt(t).receipt, null);
});

test("demo buy: the receipt is the page's own receipt of the real buy, with the real explorer link", () => {
  const r = demoFrameAt(DEMO_DURATION_MS).receipt;
  assert.ok(r);
  assert.deepEqual(r, demoReceipt());
  assert.deepEqual(
    r,
    receipt({
      result: { fill: DEMO_BUY.fill, buySignature: DEMO_BUY.signature },
      amountLamports: DEMO_BUY.amountLamports,
      seenExpectedTokens: DEMO_BUY.expectedTokensSeen,
      rungsBps: DEMO_BUY.rungsBps,
      network: "mainnet",
      tipLamports: DEMO_BUY.jitoTipLamports,
      balanceBefore: DEMO_BUY.balanceBeforeLamports,
      balanceAfter: DEMO_BUY.balanceAfterLamports,
    }),
  );
  assert.equal(r.txUrl, `https://explorer.solana.com/tx/${DEMO_BUY.signature}`);
  assert.equal(r.level, "level 1 (up to 0.5%)");
  assert.equal(r.tokens, "687.5");
  assert.equal(r.spent, "0.01 SOL");
  assert.equal(r.tip, "0.000006937 SOL");
  assert.equal(r.total, "0.010780587 SOL");
  assert.equal(r.vsSeen, receipt({ result: { fill: DEMO_BUY.fill, buySignature: "x" }, amountLamports: 10_000_000n, seenExpectedTokens: 687_500_893n, rungsBps: [50, 50, 319], network: "mainnet" }).vsSeen);
});
