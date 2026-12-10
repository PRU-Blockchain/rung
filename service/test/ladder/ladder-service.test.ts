import assert from "node:assert/strict";
import { test } from "node:test";

import { ladderFor } from "../../src/rule/index.ts";
import { getLadder } from "../../src/ladder/ladder-service.ts";
import { reconstruct } from "../../src/ladder/reconstruct.ts";
import type { CgTradeRow, LadderDeps, Market } from "../../src/ladder/types.ts";
import { fixture, lastRowAtOrBefore, loadPrior, marketAfter, slotOf, tsOf } from "./helpers.ts";

const PRIOR = loadPrior("W1");
const AMOUNT = 10_000_000n; // 0.01 SOL

function deps(rows: CgTradeRow[], market: Market, nowUnix: number, extra: Partial<LadderDeps> = {}) {
  const seen: { address: string; sinceUnix: number }[] = [];
  const d: LadderDeps = {
    fetchTrades: async (address, opt) => {
      seen.push({ address, sinceUnix: opt.sinceUnix });
      return rows;
    },
    readMarket: async () => market,
    now: () => nowUnix * 1000,
    prior: PRIOR,
    ...extra,
  };
  return { d, seen };
}

const newestTs = (rows: CgTradeRow[]) => Math.max(...rows.map(tsOf));

test("young curve: the fixed 15 / 40 / 75 ladder, clipped to the default 50% cap", async () => {
  const v = fixture("young-curve");
  const t = v.created! + 300;
  const m = marketAfter(v, t);
  const { d } = deps(v.rows, m, t + 1);
  const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, d);
  assert.equal(r.kind, "young-curve");
  assert.deepEqual(r.rungsBps, [1500, 4000, 5000]);
  assert.equal(r.capBps, 5000);
  assert.equal(r.suggestedCapBps, 5000, "a young curve is suggested 50%");
  assert.deepEqual(r.perRung.map((x) => x.cappedByUser), [false, false, true]);
  assert.equal(r.perRung[2].ruleRung, 0.75);
  assert.equal(r.age.seconds, 301);
  // rows newer than the chain's slot are not used
  assert.ok(r.data.tradesUsed < v.rows.length);
  assert.ok(r.data.newestTradeUnix! <= t);
  const r2 = await getLadder({ mint: v.mint, amountLamports: AMOUNT, capBps: 10_000 }, d);
  assert.deepEqual(r2.rungsBps, [1500, 4000, 7500]);
});

test("measured: a busy PumpSwap pool gets its own percentiles, equal to the rule library on the same history", async () => {
  const v = fixture("pool");
  const m = marketAfter(v);
  const now = newestTs(v.rows) + 5;
  const { d, seen } = deps(v.rows, m, now);
  const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT, capBps: 10_000 }, d);
  assert.equal(r.kind, "measured");
  assert.deepEqual(r.warnings, []);
  assert.equal(seen[0].address, v.address);
  assert.equal(seen[0].sinceUnix, Math.floor(now - 900));
  // oracle: the rule library on the reconstruction with the chain's k
  const st = reconstruct("pool", v.rows.filter((x) => slotOf(x) <= m.slot), { k: (Number(m.seenQuoteReserve) / 1e9) * (Number(m.seenBaseReserve) / 1e6) })!;
  const ref = ladderFor({ venue: "pool", quoteSlot: m.slot, trades: st.trades, reserveSol: Number(m.realQuoteReserve) / 1e9, amountSol: 0.01, prior: PRIOR });
  assert.deepEqual(r.rungsBps, ref.rungs.map((x) => Math.round(x * 1e4)));
  for (let j = 0; j < 3; j++) {
    assert.equal(r.perRung[j].horizonSlots, [3, 7, 11][j]);
    assert.equal(r.perRung[j].percentile, [0.85, 0.95, 0.995][j]);
    assert.equal(r.perRung[j].effectiveSample, ref.perRung[j].effectiveSample);
    assert.ok(r.perRung[j].effectiveSample >= 8);
    assert.equal(r.perRung[j].rawMeasured, ref.perRung[j].raw);
  }
  assert.ok(r.rungsBps[0] <= r.rungsBps[1] && r.rungsBps[1] <= r.rungsBps[2]);
  assert.equal(r.data.method, "closed form, chain k");
  assert.equal(r.data.source, "CoinGecko onchain API");
  assert.equal(r.data.chainPriceGapBps, 0);
});

test("measured+prior: a venue with a few buys mixes in the prior; without a prior it falls back (thin-history)", async () => {
  const v = fixture("thin");
  const m = marketAfter(v, Infinity, {}, 30);
  const now = newestTs(v.rows) + 10;
  const withPrior = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, now).d);
  assert.equal(withPrior.kind, "measured+prior");
  assert.ok(!withPrior.warnings.includes("thin-history"));
  assert.ok(withPrior.perRung.every((x) => x.effectiveSample < 8));
  const without = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, now, { prior: undefined }).d);
  assert.equal(without.kind, "fallback");
  // the fallback ladder is 10 / 20 / 45%; with no cap named, the suggested cap (30% off a young curve) holds its last level
  assert.deepEqual(without.rungsBps, [1000, 2000, 3000]);
  assert.equal(without.capBps, 3000);
  assert.equal(without.suggestedCapBps, 3000);
  assert.deepEqual(without.warnings, ["thin-history"]);
});

test("fallback with thin-history when no row is left, and history-unavailable when CoinGecko fails", async () => {
  const v = fixture("older-curve");
  const m = marketAfter(v);
  const now = newestTs(v.rows) + 5;
  const empty = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps([], m, now, { prior: undefined }).d);
  assert.equal(empty.kind, "fallback");
  assert.ok(empty.warnings.includes("thin-history"));
  assert.equal(empty.data.tradesUsed, 0);
  assert.equal(empty.data.newestTradeUnix, null);
  const failing = await getLadder(
    { mint: v.mint, amountLamports: AMOUNT },
    deps([], m, now, { prior: undefined, fetchTrades: async () => Promise.reject(new Error("CoinGecko call held back: budget")) }).d,
  );
  assert.equal(failing.kind, "fallback");
  assert.ok(failing.warnings.includes("history-unavailable"));
  assert.equal(failing.data.error, "CoinGecko call held back: budget");
});

test("mayhem curve: rows are not used; the rule without history gives the fallback ladder and the mayhem-curve warning", async () => {
  const v = fixture("mayhem-curve");
  const m = marketAfter(v, Infinity, { isMayhem: true, createdUnix: v.created! - 3600 });
  const now = newestTs(v.rows) + 5;
  const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, now).d);
  assert.equal(r.kind, "fallback");
  assert.deepEqual(r.rungsBps, [1000, 2000, 3000]);
  assert.equal(r.capBps, 3000);
  assert.equal(r.warnings[0], "mayhem-curve");
  assert.ok(!r.warnings.includes("thin-history"));
  assert.equal(r.data.tradesUsed, 0);
  assert.equal(r.data.method, "not used (mayhem)");
  assert.ok(r.data.rowsReceived > 0);
  assert.ok(r.perRung.every((x) => x.analogs === 0 && x.rawMeasured === null));
  // the agent's rows alone are enough to treat the curve as mayhem, even if the flag read false
  const r2 = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, { ...m, isMayhem: false }, now).d);
  assert.equal(r2.kind, "fallback");
  assert.equal(r2.warnings[0], "mayhem-curve");
  // a young mayhem curve: the rule library's young-curve ladder (it does not use history either)
  const young = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, { ...m, createdUnix: now - 120 }, now).d);
  assert.equal(young.kind, "young-curve");
  assert.deepEqual(young.rungsBps, [1500, 4000, 5000]);
  assert.equal(young.warnings[0], "mayhem-curve");
});

test("stale-data when the newest row is more than 180 s old, not before", async () => {
  const v = fixture("pool");
  const m = marketAfter(v);
  const newest = newestTs(v.rows);
  const fresh = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, newest + 180).d);
  assert.ok(!fresh.warnings.includes("stale-data"));
  assert.equal(fresh.data.newestTradeAgeSeconds, 180);
  const stale = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, newest + 181).d);
  assert.ok(stale.warnings.includes("stale-data"));
  const custom = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, newest + 61).d, { staleAfterSeconds: 60 });
  assert.ok(custom.warnings.includes("stale-data"));
});

test("history-behind-chain when the chain's price has moved away from the newest listed trade", async () => {
  const v = fixture("older-curve");
  const m = marketAfter(v);
  const now = newestTs(v.rows) + 5;
  const ok = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, now).d);
  assert.ok(ok.data.chainPriceGapBps! <= 1);
  assert.ok(!ok.warnings.includes("history-behind-chain"));
  // two SOL more on the curve than the rows explain (trades CoinGecko has not listed yet)
  const q = m.seenQuoteReserve + 2_000_000_000n;
  const moved = { ...m, seenQuoteReserve: q, seenBaseReserve: (m.seenQuoteReserve * m.seenBaseReserve) / q };
  const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, moved, now).d);
  assert.ok(r.data.chainPriceGapBps! > 300);
  assert.ok(r.warnings.includes("history-behind-chain"));
});

test("notice line: 1.25% of the venue's quote-side reserve, information only", async () => {
  const v = fixture("pool");
  const m = marketAfter(v);
  const now = newestTs(v.rows) + 5;
  const line = (m.seenQuoteReserve * 125n) / 10_000n;
  const at = await getLadder({ mint: v.mint, amountLamports: line }, deps(v.rows, m, now).d);
  assert.equal(at.impact.noticeLineLamports, line.toString());
  assert.equal(at.impact.aboveNoticeLine, false);
  assert.ok(Math.abs(at.impact.shareOfReserveBps! - 125) < 0.02, String(at.impact.shareOfReserveBps));
  const above = await getLadder({ mint: v.mint, amountLamports: line + 1n }, deps(v.rows, m, now).d);
  assert.equal(above.impact.aboveNoticeLine, true);
  // never a block: the ladder is still returned, and equal to the one below the line
  assert.deepEqual(above.rungsBps, at.rungsBps);
  assert.ok(!above.warnings.some((w) => /split/.test(w)));
});

test("cap: every rung within the cap and the result non-decreasing; bad caps and amounts are refused", async () => {
  const v = fixture("young-curve");
  const t = v.created! + 300;
  const m = marketAfter(v, t);
  const { d } = deps(v.rows, m, t + 1);
  for (const capBps of [1, 50, 1000, 2000, 3999, 5000, 7500, 10_000]) {
    const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT, capBps }, d);
    assert.ok(r.rungsBps.every((x) => Number.isInteger(x) && x >= 1 && x <= capBps), String(capBps));
    assert.ok(r.rungsBps[0] <= r.rungsBps[1] && r.rungsBps[1] <= r.rungsBps[2]);
  }
  const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT, capBps: 2000 }, d);
  assert.deepEqual(r.rungsBps, [1500, 2000, 2000]);
  assert.deepEqual(r.perRung.map((x) => x.cappedByUser), [false, true, true]);
  for (const capBps of [0, 10_001, 12.5, -5, NaN]) await assert.rejects(getLadder({ mint: v.mint, amountLamports: AMOUNT, capBps }, d), RangeError);
  for (const amountLamports of [0, -1, "1.5", "abc", 1.5]) await assert.rejects(getLadder({ mint: v.mint, amountLamports }, d), RangeError);
  await assert.rejects(getLadder({ mint: "not-a-mint", amountLamports: AMOUNT }, d), RangeError);
});

test("the order's reserves and quote come from readMarket, never from the rows", async () => {
  const v = fixture("pool");
  const m = marketAfter(v);
  const now = newestTs(v.rows) + 5;
  const r = await getLadder({ mint: v.mint, amountLamports: "10000000" }, deps(v.rows, m, now).d);
  assert.equal(r.quote.seenQuoteReserve, m.seenQuoteReserve.toString());
  assert.equal(r.quote.seenBaseReserve, m.seenBaseReserve.toString());
  assert.equal(r.quote.expectedTokens, m.quote!.expectedTokens.toString());
  assert.equal(r.quote.slot, m.slot);
  assert.equal(r.amountLamports, "10000000");
});

test("the result is plain JSON", async () => {
  const v = fixture("pool");
  const m = marketAfter(v);
  const now = newestTs(v.rows) + 5;
  const r = await getLadder({ mint: v.mint, amountLamports: AMOUNT }, deps(v.rows, m, now).d);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  assert.equal(r.data.oldestTradeUnix! <= r.data.newestTradeUnix!, true);
  assert.equal(r.data.newestTradeUnix, tsOf(lastRowAtOrBefore(v.rows)));
});
