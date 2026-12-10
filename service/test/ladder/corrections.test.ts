// The two corrections of the final v2 replay (cg-replay-v2.md, 10 Dec 2026), ported into reconstruct.ts:
//   1. the PumpSwap fee model (a pool row's SOL is net x (1 + LP) for a buy, gross x (1 - total fee) for a sell; tier by the
//      pre-trade market cap from Pump's FeeConfig), research code cgk2-lib.mjs / cgk3-lib.mjs `poolStateV2`;
//   2. intra-slot ordering by chaining one row's post-trade state to another's pre-trade state, cgk3-lib.mjs `orderSlots`.
// The parity tests run the research scripts (read-only, outside the repository: RUNG_RESEARCH_TOOLS, default ~/.rung-tools).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { getLadder } from "../../src/ladder/ladder-service.ts";
import { isSolQuoted, orderSlots, poolStateV2, reconstruct } from "../../src/ladder/reconstruct.ts";
import type { Row } from "../../src/ladder/reconstruct.ts";
import { replayVenue } from "../../src/ladder/replay.ts";
import type { CgTradeRow } from "../../src/ladder/types.ts";
import { RESEARCH_TOOLS } from "../../tools/ladder/compare-cg-replay.mjs";
import { D1_FEE_CONFIG_RAW, WINDOW, d1FeeConfig, fixture, loadPrior, marketAfter, poolKOf, tsOf } from "./helpers.ts";

const CGK3 = `${RESEARCH_TOOLS}/cgk3-lib.mjs`;
const haveCgk3 = fs.existsSync(CGK3);
const ROLES = ["older-curve", "young-curve", "pool", "mayhem-curve", "thin"];
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);

// --- 2. ordering: the product test case of cg-replay-v2.md section 9 ----------------------------------------------------

test("ordering: on the young D1 curve, slot 478963799 ends with the row 52hEStEinD (published order: cUuduFSY5J)", () => {
  const v = fixture("young-curve");
  assert.equal(v.address, "FQpcQfTLAgTRssRZa6rBaxuJAupUDsfJfWcTgbbYTNuf");
  const SLOT = 478963799;
  const ordered = reconstruct("curve", v.rows)!;
  const legacy = reconstruct("curve", v.rows, { legacy: true })!;
  const lastIn = (st: NonNullable<ReturnType<typeof reconstruct>>) => {
    let i = -1;
    st.rows.forEach((r, j) => r.slot === SLOT && (i = j));
    return i;
  };
  const io = lastIn(ordered);
  const il = lastIn(legacy);
  assert.equal(ordered.rows.filter((r) => r.slot === SLOT).length, 3);
  assert.ok(ordered.rows[io].sig.startsWith("52hEStEinD"), ordered.rows[io].sig);
  assert.ok(legacy.rows[il].sig.startsWith("cUuduFSY5J"), legacy.rows[il].sig);
  // the last row's post-trade SOL is no other row's pre-trade SOL in that slot (nothing follows it)
  const pre = (r: Row, S: number) => (r.buy ? S - r.sol : S + r.sol);
  for (let j = 0; j < ordered.rows.length; j++) {
    if (j === io || ordered.rows[j].slot !== SLOT) continue;
    assert.ok(rel(ordered.S[io], pre(ordered.rows[j], ordered.S[j])) > 1e-6, `row ${j} follows the last row`);
  }
  // the slot-end price the rule measures against moves by about 11.76 %
  const change = ordered.S[io] / ordered.T[io] / (legacy.S[il] / legacy.T[il]) - 1;
  assert.ok(Math.abs(Math.abs(change) - 0.1176) < 0.0005, String(change));
  // states per row do not depend on the order: the same multiset of (sig, S)
  const key = (st: typeof ordered) => st.rows.map((r, i) => `${r.sig}_${r.sub}_${st.S[i]}`).sort();
  assert.deepEqual(key(ordered), key(legacy));
  assert.ok(ordered.slotOrdering && ordered.slotOrdering.multiRowSlots > 0);
  assert.equal(legacy.slotOrdering, null);
});

test("ordering: counts on the young D1 curve inside the research window (66 multi-row slots, 64 fully chained)", () => {
  const st = reconstruct("curve", fixture("young-curve").rows, { a: 478963050, b: 478966685 })!;
  assert.equal(st.slotOrdering!.multiRowSlots, 66);
  assert.equal(st.slotOrdering!.fullChain, 64);
  assert.equal(st.slotOrdering!.fullChain + st.slotOrdering!.lastOnly + st.slotOrdering!.fallback, 66);
});

test("ordering is not applied on a mayhem curve, on the average-price path, on a pool without the fee model, nor in legacy mode", () => {
  const m = reconstruct("curve", fixture("mayhem-curve").rows)!;
  assert.equal(m.method, "token tracking (mayhem)");
  assert.equal(m.slotOrdering, null);
  assert.equal(m.approximate, true);
  const p = fixture("pool");
  assert.equal(reconstruct("pool", p.rows, { k: poolKOf(p.address) })!.slotOrdering, null);
  assert.equal(reconstruct("pool", p.rows)!.slotOrdering, null);
  assert.equal(reconstruct("curve", fixture("older-curve").rows, { legacy: true })!.slotOrdering, null);
});

test("orderSlots: unique links make a full chain; two candidates or a missing link fall back to the published order", () => {
  const rows = (slots: number[], sigs: string[]) => slots.map((slot, k) => ({ k, slot, ts: 0, sig: sigs[k], buy: true, agent: false, sol: 1, tok: 1, sub: 0 }));
  // published 0,1,2; chain is 2 -> 0 -> 1 (post of 2 = pre of 0, post of 0 = pre of 1)
  const R = rows([5, 5, 5], ["a", "b", "c"]);
  const full = orderSlots(R, Float64Array.of(20, 30, 10), Float64Array.of(30, 40, 20), 1e-6);
  assert.deepEqual(full.perm, [2, 0, 1]);
  assert.deepEqual([full.stats.multiRowSlots, full.stats.fullChain, full.stats.lastOnly, full.stats.fallback], [1, 1, 0, 0]);
  // rows 1 and 2 link to each other (a cycle), row 0 has no successor: only the end is known -> row 0 moved last
  const lastOnly = orderSlots(R, Float64Array.of(50, 10, 20), Float64Array.of(99, 20, 10), 1e-6);
  assert.deepEqual(lastOnly.perm, [1, 2, 0]);
  assert.equal(lastOnly.stats.lastOnly, 1);
  // two rows start where row 0 ends -> fallback, published order kept
  const amb = orderSlots(R, Float64Array.of(10, 20, 20), Float64Array.of(20, 30, 31), 1e-6);
  assert.deepEqual(amb.perm, [0, 1, 2]);
  assert.equal(amb.stats.fallback, 1);
  assert.equal(amb.stats.fallbackWhy["two candidates for one link"], 1);
  // rows of one transaction only: not a multi-row slot
  const one = orderSlots(rows([5, 5], ["a", "a"]), Float64Array.of(20, 10), Float64Array.of(30, 20), 1e-6);
  assert.deepEqual(one.perm, [0, 1]);
  assert.equal(one.stats.multiRowSlots, 0);
});

test("orderSlots parity with cgk3-lib.mjs on all five D1 venues (row order, states, counts)", { skip: !haveCgk3 && "cgk3-lib.mjs not found" }, async () => {
  const { cgVenue } = await import(CGK3);
  const cfg = D1_FEE_CONFIG_RAW;
  let ordered = 0;
  for (const role of ROLES) {
    const v = fixture(role);
    const rows = v.rows.filter(isSolQuoted);
    const W = { a: -Infinity, b: Infinity, fromUnix: WINDOW.fromUnix, solUsd: WINDOW.solUsd };
    const k = v.type === "pool" ? poolKOf(v.address) : undefined;
    const ref = cgVenue({ type: v.type }, rows, v.created, W, { order: true, ...(k ? { feeModel: { k, cfg, canonical: true } } : {}) });
    const mine = reconstruct(v.type, rows, k ? { k, poolFees: { feeConfig: d1FeeConfig(), canonical: true } } : {})!;
    assert.ok(ref && mine, role);
    assert.deepEqual(mine.rows.map((r) => `${r.sig}_${r.sub}`), ref.rows.map((r: Row) => `${r.sig}_${r.sub}`), `${role} order`);
    for (let i = 0; i < ref.S.length; i++) {
      assert.ok(rel(mine.S[i], ref.S[i]) <= 1e-9, `${role} S[${i}]`);
      assert.ok(rel(mine.T[i], ref.T[i]) <= 1e-9, `${role} T[${i}]`);
    }
    if (!ref.orderStats) {
      assert.equal(mine.slotOrdering, null, role);
      continue;
    }
    ordered++;
    const o = ref.orderStats;
    assert.deepEqual(mine.slotOrdering, { multiRowSlots: o.multiSlots, fullChain: o.full, lastOnly: o.lastOnly, fallback: o.fallback, fallbackWhy: o.fallbackWhy }, role);
  }
  assert.ok(ordered >= 3, `ordering applied on ${ordered} venues`);
});

// --- 1. the PumpSwap fee model -----------------------------------------------------------------------------------------

test("poolStateV2 parity with the research code on the D1 pool rows (relative 1e-9, row by row)", { skip: !haveCgk3 && "cgk3-lib.mjs not found" }, async () => {
  const research = await import(CGK3);
  const v = fixture("pool");
  const st = reconstruct("pool", v.rows, { legacy: true })!; // published order, the rows research gets
  const k = poolKOf(v.address);
  for (const canonical of [true, false]) {
    const ref = research.poolStateV2(st.rows, { k, cfg: D1_FEE_CONFIG_RAW, canonical });
    const mine = poolStateV2(st.rows, { k, feeConfig: d1FeeConfig(), canonical });
    assert.equal(mine.S.length, ref.S.length);
    for (let i = 0; i < ref.S.length; i++) {
      assert.ok(rel(mine.S[i], ref.S[i]) <= 1e-9, `S[${i}] ${mine.S[i]} vs ${ref.S[i]}`);
      assert.ok(rel(mine.T[i], ref.T[i]) <= 1e-9, `T[${i}]`);
      assert.ok(rel(mine.P0[i], ref.P0[i]) <= 1e-9, `P0[${i}]`);
    }
  }
});

/** A buy of `q` SOL net into a constant-product pool (S0, T0), then a sell of the same tokens, as CoinGecko lists them. */
function roundTrip(S0: number, T0: number, q: number, lp: number, total: number, slot: number): CgTradeRow[] {
  const k = S0 * T0;
  const tok = T0 - k / (S0 + q);
  const row = (kind: "buy" | "sell", sol: number, i: number): CgTradeRow => ({
    id: `solana_${slot + i}_sig${i}_0_1796727000`,
    attributes: {
      block_number: slot + i,
      block_timestamp: new Date((1796726800 + i) * 1000).toISOString(),
      tx_hash: `sig${i}`,
      tx_from_address: "someone",
      kind,
      from_token_address: kind === "buy" ? "So11111111111111111111111111111111111111112" : "mint",
      to_token_address: kind === "buy" ? "mint" : "So11111111111111111111111111111111111111112",
      from_token_amount: String(kind === "buy" ? sol : tok),
      to_token_amount: String(kind === "buy" ? tok : sol),
    },
  });
  // buy row: SOL into the vault = net x (1 + lp); sell row: SOL the seller got = gross x (1 - total), gross = q (same k)
  return [row("buy", q * (1 + lp), 0), row("sell", q * (1 - total), 1)];
}

test("fee model: a buy and a sell of the same tokens bring the mid price back (within the LP fee); k only does not", async () => {
  const v = fixture("pool");
  const k = poolKOf(v.address);
  const S0 = 300;
  const T0 = k / S0;
  const mcapSol = (S0 / T0) * 1e9; // fee tier of this market cap
  const tier = d1FeeConfig().feeTiers.filter((t) => Number(t.marketCapLamportsThreshold) / 1e9 <= mcapSol).at(-1)!.fees;
  const lp = Number(tier.lpFeeBps) / 1e4;
  const total = Number(tier.lpFeeBps + tier.protocolFeeBps + tier.creatorFeeBps) / 1e4;
  const q = 3;
  const rows = roundTrip(S0, T0, q, lp, total, 479000000);
  const st = reconstruct("pool", rows, { k, poolFees: { feeConfig: d1FeeConfig(), canonical: true } })!;
  assert.equal(st.method, "closed form, chain k + fee model");
  const midBefore = S0 / T0;
  const midAfterBuy = st.S[0] / st.T[0];
  const midAfterSell = st.S[1] / st.T[1];
  // after the buy: S0 + net x (1 + lp) over T0 - tokens
  assert.ok(rel(midAfterBuy, (S0 + q * (1 + lp)) / (T0 - (T0 - k / (S0 + q)))) < 1e-9);
  // after the sell: back to S0 + q x lp (the LP fee stays in the pool) over T0
  assert.ok(rel(midAfterSell, (S0 + q * lp) / T0) < 1e-9, `${midAfterSell} vs ${(S0 + q * lp) / T0}`);
  assert.ok(rel(midAfterSell, midBefore) <= lp * (q / S0) * 1.001);
  // "k only" reads the sell's SOL as the gross amount: off by about the whole fee
  const konly = reconstruct("pool", rows, { k })!;
  assert.ok(rel(konly.S[1] / konly.T[1], midBefore) > 5 * rel(midAfterSell, midBefore));
  if (haveCgk3) {
    const research = await import(CGK3);
    const ref = research.poolStateV2(st.rows, { k, cfg: D1_FEE_CONFIG_RAW, canonical: true });
    for (let i = 0; i < 2; i++) assert.ok(rel(st.S[i] / st.T[i], ref.S[i] / ref.T[i]) <= 1e-9);
  }
});

test("fee model: a non-canonical pool uses the flat fees; a mayhem pool is rebuilt but marked approximate and not ordered", () => {
  const v = fixture("pool");
  const k = poolKOf(v.address);
  const canon = reconstruct("pool", v.rows, { k, poolFees: { feeConfig: d1FeeConfig(), canonical: true } })!;
  const flat = reconstruct("pool", v.rows, { k, poolFees: { feeConfig: d1FeeConfig(), canonical: false } })!;
  assert.notDeepEqual(Array.from(flat.S), Array.from(canon.S));
  assert.equal(canon.approximate, false);
  const may = reconstruct("pool", v.rows, { k, poolFees: { feeConfig: d1FeeConfig(), canonical: true, mayhem: true } })!;
  assert.equal(may.method, "closed form, chain k + fee model");
  assert.equal(may.approximate, true);
  assert.equal(may.slotOrdering, null);
  // legacy ignores the fee model
  assert.equal(reconstruct("pool", v.rows, { k, poolFees: { feeConfig: d1FeeConfig(), canonical: true }, legacy: true })!.method, "closed form, chain k");
});

// --- pass-through to the ladder and the replay -------------------------------------------------------------------------

test("getLadder: a pool with the chain's FeeConfig uses the fee model and reports the ordering counts in data", async () => {
  const v = fixture("pool");
  const m = marketAfter(v, Infinity, { poolFeeConfig: d1FeeConfig() });
  const now = Math.max(...v.rows.map(tsOf)) + 5;
  const r = await getLadder({ mint: v.mint, amountLamports: 10_000_000n }, { fetchTrades: async () => v.rows, readMarket: async () => m, now: () => now * 1000, prior: loadPrior("W1") });
  assert.equal(r.data.method, "closed form, chain k + fee model");
  assert.ok(r.data.slotOrdering && r.data.slotOrdering.multiRowSlots > 0);
  assert.equal(r.data.approximate, false);
  assert.ok(r.data.chainPriceGapBps! <= 1, String(r.data.chainPriceGapBps));
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  // a curve: ordered too
  const c = fixture("older-curve");
  const cm = marketAfter(c);
  const cnow = Math.max(...c.rows.map(tsOf)) + 5;
  const rc = await getLadder({ mint: c.mint, amountLamports: 10_000_000n }, { fetchTrades: async () => c.rows, readMarket: async () => cm, now: () => cnow * 1000, prior: loadPrior("W1") });
  assert.ok(rc.data.slotOrdering && rc.data.slotOrdering.multiRowSlots > 0);
});

test("replayVenue: ordering on by default (counts in the result), legacy keeps the published order", () => {
  const v = fixture("young-curve");
  const opts = { prior: loadPrior("W1"), fromUnix: WINDOW.fromUnix, toUnix: WINDOW.toUnix, solUsd: WINDOW.solUsd, perBuy: false };
  const now = replayVenue(v.rows, { venue: "curve", createdUnix: v.created }, opts)!;
  const old = replayVenue(v.rows, { venue: "curve", createdUnix: v.created }, { ...opts, legacy: true })!;
  assert.ok(now.slotOrdering && now.slotOrdering.multiRowSlots > 0);
  assert.equal(old.slotOrdering, null);
  const p = fixture("pool");
  const pr = replayVenue(p.rows, { venue: "pool" }, { ...opts, k: poolKOf(p.address), poolFeeConfig: d1FeeConfig() })!;
  assert.equal(pr.method, "closed form, chain k + fee model");
  assert.equal(pr.approximate, false);
  const pm = replayVenue(p.rows, { venue: "pool", isMayhem: true }, { ...opts, k: poolKOf(p.address), poolFeeConfig: d1FeeConfig() })!;
  assert.equal(pm.approximate, true);
});
