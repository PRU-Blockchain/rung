import assert from "node:assert/strict";
import { test } from "node:test";

import { AMM_FEE_CONFIG, DIRECT_FEE_BPS, PublicKey, bondingCurvePda, checkDirectArgs } from "@rung/client";
import { makeChainReader } from "../../src/ladder/chain.ts";
import { getLadder } from "../../src/ladder/ladder-service.ts";
import { CURVE_K, reconstruct } from "../../src/ladder/reconstruct.ts";
import { curveAccounts, fakePoolFeeConfig, fakeRpc, fixture, loadPrior, poolAccounts, poolKOf, tsOf } from "./helpers.ts";

const AMOUNT = 10_000_000n;

/** Chain state of a standard curve right after the fixture's newest row. */
function curveStateOf(role: string) {
  const v = fixture(role);
  const st = reconstruct("curve", v.rows)!;
  const S = st.S[st.rows.length - 1];
  return { v, vQuote: BigInt(Math.round(S * 1e9)), vTok: BigInt(Math.round((CURVE_K / S) * 1e6)), lastSlot: st.rows.at(-1)!.slot, newest: Math.max(...v.rows.map(tsOf)) };
}

test("readMarket on an open curve: reserves, quote and slot from the chain, age from the oldest signature", async () => {
  const { v, vQuote, vTok, lastSlot, newest } = curveStateOf("older-curve");
  const mint = new PublicKey(v.mint);
  const rpc = fakeRpc(curveAccounts(mint, { vTok, vQuote }), { slot: lastSlot + 3, signatures: [{ signature: "a", blockTime: newest }, { signature: "b", blockTime: v.created! }] });
  const m = await makeChainReader(rpc.call, { now: () => (newest + 5) * 1000 }).readMarket(v.mint, { amountLamports: AMOUNT });
  assert.equal(m.venue, "curve");
  assert.equal(m.venueAddress, bondingCurvePda(mint).toBase58());
  assert.equal(m.venueAddress, v.address, "CoinGecko lists a curve under its bonding-curve account");
  assert.equal(m.seenQuoteReserve, vQuote);
  assert.equal(m.seenBaseReserve, vTok);
  assert.equal(m.realQuoteReserve, vQuote - 30_000_000_000n);
  assert.equal(m.slot, lastSlot + 3);
  assert.equal(m.isMayhem, false);
  assert.equal(m.createdUnix, v.created);
  assert.ok(m.quote!.expectedTokens > 0n && m.quote!.expectedTokens < m.quote!.rawTokens);
  assert.deepEqual(rpc.calls.map((c) => c.method), ["getMultipleAccounts", "getMultipleAccounts", "getSignaturesForAddress"]);
});

test("readMarket: curve age is a lower bound when the signature list is full and old, unknown when full and young", async () => {
  const { v, vQuote, vTok, newest } = curveStateOf("older-curve");
  const mint = new PublicKey(v.mint);
  const now = newest + 5;
  const full = (oldest: number) => Array.from({ length: 5 }, (_, i) => ({ signature: String(i), blockTime: i === 4 ? oldest : now - 1 }));
  const old = await makeChainReader(fakeRpc(curveAccounts(mint, { vTok, vQuote }), { signatures: full(now - 900) }).call, { now: () => now * 1000, signaturesLimit: 5 }).readMarket(v.mint, { amountLamports: AMOUNT });
  assert.equal(old.createdUnix, undefined);
  assert.equal(old.minAgeSeconds, 900);
  const busy = await makeChainReader(fakeRpc(curveAccounts(mint, { vTok, vQuote }), { signatures: full(now - 100) }).call, { now: () => now * 1000, signaturesLimit: 5 }).readMarket(v.mint, { amountLamports: AMOUNT });
  assert.equal(busy.createdUnix, undefined);
  assert.equal(busy.minAgeSeconds, undefined);
  const none = await makeChainReader(fakeRpc(curveAccounts(mint, { vTok, vQuote })).call, { curveAge: "none" }).readMarket(v.mint, { amountLamports: AMOUNT });
  assert.equal(none.ageSource, undefined);
});

test("readMarket on a graduated mint: the canonical PumpSwap pool, effective reserves = vault + virtual_quote_reserves", async () => {
  const v = fixture("pool");
  const mint = new PublicKey(v.mint);
  const { accounts, pool } = poolAccounts(mint, { base: 300_000_000_000_000n, vaultQuote: 80_000_000_000n, virtualQuote: 17_500_000_000n });
  const rpc = fakeRpc(accounts, { slot: 5000 });
  const m = await makeChainReader(rpc.call).readMarket(v.mint, { amountLamports: AMOUNT });
  assert.equal(m.venue, "pool");
  assert.equal(m.venueAddress, pool.toBase58());
  assert.equal(m.venueAddress, v.address, "CoinGecko lists the canonical PumpSwap pool under the same address");
  assert.equal(m.seenQuoteReserve, 97_500_000_000n);
  assert.equal(m.realQuoteReserve, 80_000_000_000n);
  assert.equal(m.poolVirtualQuoteReserve, 17_500_000_000n);
  assert.equal(m.seenBaseReserve, 300_000_000_000_000n);
  assert.equal(m.createdUnix, undefined);
  assert.ok(!rpc.calls.some((c) => c.method === "getSignaturesForAddress"));
});

test("pool reads carry PumpSwap's FeeConfig for the fee model, in the same account batch (no extra RPC call)", async () => {
  const v = fixture("pool");
  const mint = new PublicKey(v.mint);
  const { accounts } = poolAccounts(mint, { base: 300_000_000_000_000n, vaultQuote: 80_000_000_000n, virtualQuote: 17_500_000_000n });
  const a = fakeRpc(accounts, { slot: 5000 });
  const m = await makeChainReader(a.call).readMarket(v.mint, { amountLamports: AMOUNT });
  assert.deepEqual(m.poolFeeConfig, fakePoolFeeConfig());
  const b = fakeRpc(accounts, { slot: 5000 });
  const r = await makeChainReader(b.call).readVenue(v.mint);
  assert.deepEqual(r.poolFeeConfig, fakePoolFeeConfig());
  assert.equal(r.isMayhem, false);
  assert.ok(r.k! > 0);
  // the same number of calls as readMarket (venue resolution + one batch of the pool's accounts)
  assert.equal(b.calls.length, a.calls.length);
  assert.ok((b.calls.at(-1)!.params[0] as string[]).includes(AMM_FEE_CONFIG.toBase58()));
});

test("readMarket refuses a mint that is not a pump.fun token", async () => {
  const rpc = fakeRpc(new Map());
  await assert.rejects(makeChainReader(rpc.call).readMarket("So11111111111111111111111111111111111111112", { amountLamports: AMOUNT }), /no venue for this mint/);
  await assert.rejects(makeChainReader(rpc.call).readMarket("nope", { amountLamports: AMOUNT }), RangeError);
});

/** The arguments the buy builder would sign, from a ladder result. */
function directArgs(r: Awaited<ReturnType<typeof getLadder>>, venue: "Curve" | "PumpSwap") {
  return {
    venue,
    amount: BigInt(r.amountLamports),
    expectedTokensSeen: BigInt(r.quote.expectedTokens!),
    seenQuoteReserve: BigInt(r.quote.seenQuoteReserve),
    seenBaseReserve: BigInt(r.quote.seenBaseReserve),
    capBps: r.capBps,
    rungsBps: r.rungsBps,
    signSlot: BigInt(r.quote.slot),
    validUntilSlot: BigInt(r.quote.slot + 150),
    refKey: new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => 200 - i)),
    feeBps: DIRECT_FEE_BPS,
  } as const;
}

test("end to end over a fake RPC: every kind's rungs pass the client's checkDirectArgs (curve and pool, several caps)", async () => {
  const prior = loadPrior("W1");
  // curve: measured / young / fallback (no prior) / mayhem
  const { v, vQuote, vTok, lastSlot, newest } = curveStateOf("older-curve");
  const mint = new PublicKey(v.mint);
  const cases = [
    { name: "old curve", mayhem: false, created: v.created!, prior },
    { name: "young curve", mayhem: false, created: newest - 60, prior },
    { name: "no prior", mayhem: false, created: v.created!, prior: undefined },
    { name: "mayhem", mayhem: true, created: v.created!, prior },
  ];
  const kinds = new Set<string>();
  for (const c of cases) {
    const rpc = fakeRpc(curveAccounts(mint, { vTok, vQuote, mayhem: c.mayhem }), { slot: lastSlot + 2, signatures: [{ signature: "x", blockTime: c.created }] });
    const reader = makeChainReader(rpc.call, { now: () => (newest + 5) * 1000 });
    for (const capBps of [1, 300, 5000, 10_000]) {
      const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT, capBps }, { readMarket: reader.readMarket, fetchTrades: async () => v.rows, now: () => (newest + 5) * 1000, prior: c.prior });
      kinds.add(r.kind);
      assert.doesNotThrow(() => checkDirectArgs(directArgs(r, "Curve")), `${c.name} cap ${capBps}`);
    }
  }
  assert.ok(kinds.has("young-curve") && kinds.has("fallback"), [...kinds].join(","));
  // pool
  const p = fixture("pool");
  // the chain state after the newest row, rebuilt with the fee model and the FeeConfig the fake chain serves
  const st = reconstruct("pool", p.rows, { k: poolKOf(p.address), poolFees: { feeConfig: fakePoolFeeConfig(), canonical: true } })!;
  const n = st.rows.length - 1;
  const base = BigInt(Math.round(st.T[n] * 1e6));
  const eff = BigInt(Math.round(st.S[n] * 1e9));
  const { accounts } = poolAccounts(new PublicKey(p.mint), { base, vaultQuote: eff - 17_500_000_000n, virtualQuote: 17_500_000_000n });
  const reader = makeChainReader(fakeRpc(accounts, { slot: st.rows[n].slot + 2 }).call);
  const pNewest = Math.max(...p.rows.map(tsOf));
  for (const capBps of [1, 300, 5000, 10_000]) {
    const r = await getLadder({ mint: p.mint, amountLamports: AMOUNT, capBps }, { readMarket: reader.readMarket, fetchTrades: async () => p.rows, now: () => (pNewest + 5) * 1000, prior });
    assert.equal(r.kind, "measured");
    assert.ok(r.data.chainPriceGapBps! <= 1);
    assert.doesNotThrow(() => checkDirectArgs(directArgs(r, "PumpSwap")), `pool cap ${capBps}`);
  }
});
