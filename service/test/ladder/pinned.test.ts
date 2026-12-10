// Pinned results of the default (v2-corrected) method on the five D1 fixture venues, so later changes are visible.
// Ladder: a chain state consistent with the rows (helpers marketAfter; the pool with the D1 FeeConfig), 0.01 SOL, default
// cap, prior W1, 5 s after the newest row. Replay: prior W1, D = 0 and 20, the D1 window; the pool with the chain k of the
// existing tests (poolKOf) and the D1 FeeConfig. Values recorded on 10 Dec 2026 when the corrections were ported.
import assert from "node:assert/strict";
import { test } from "node:test";

import { getLadder } from "../../src/ladder/ladder-service.ts";
import { replayVenue } from "../../src/ladder/replay.ts";
import { WINDOW, d1FeeConfig, fixture, loadPrior, marketAfter, poolKOf, tsOf } from "./helpers.ts";

const PRIOR = loadPrior("W1");
type ReplayPin = [method: string, buys: number, fills: number, firstTry: number, ceilingSol: number, tableFills: number, tableCeilingSol: number];
interface Pin {
  kind: string;
  rungsBps: [number, number, number];
  method: string;
  tradesUsed: number;
  raw: (number | null)[];
  ordering: [multiRowSlots: number, fullChain: number, lastOnly: number, fallback: number] | null;
  replay: { D0: ReplayPin; D20: ReplayPin };
}

const PINS: Record<string, Pin> = {
  "older-curve": {
    kind: "measured",
    rungsBps: [50, 66, 136],
    method: "closed form, chain k",
    tradesUsed: 148,
    raw: [0, 0.0066408559042737255, 0.009074386061224645],
    ordering: [7, 7, 0, 0],
    replay: {
      D0: ["closed form, protocol k", 117, 117, 115, 3.323310881317325, 117, 29.020614386224725],
      D20: ["closed form, protocol k", 117, 117, 115, 2.2817708549249303, 117, 28.937350236778627],
    },
  },
  "young-curve": {
    kind: "young-curve",
    rungsBps: [1500, 4000, 5000],
    method: "closed form, chain k",
    tradesUsed: 332,
    raw: [null, null, null],
    ordering: [66, 64, 0, 2],
    replay: {
      D0: ["closed form, protocol k", 174, 174, 159, 7.37823380340976, 166, 12.653721175872974],
      D20: ["closed form, protocol k", 174, 172, 170, 7.152301722162783, 157, 11.766467663125681],
    },
  },
  pool: {
    kind: "measured",
    rungsBps: [50, 50, 75],
    method: "closed form, chain k + fee model",
    tradesUsed: 829,
    raw: [0, 0.000007849219966160748, 0.00006586768326139252],
    ordering: [214, 34, 0, 180],
    replay: {
      D0: ["closed form, chain k + fee model", 415, 415, 415, 0.0016332705807152379, 415, 0.09800578105652272],
      D20: ["closed form, chain k + fee model", 414, 414, 414, 0.0016300612423765775, 414, 0.09782792963612992],
    },
  },
  "mayhem-curve": {
    kind: "young-curve",
    rungsBps: [1500, 4000, 5000],
    method: "not used (mayhem)",
    tradesUsed: 0,
    raw: [null, null, null],
    ordering: null,
    replay: {
      D0: ["token tracking (mayhem)", 55, 48, 35, 0.8152593956653726, 48, 1.116375323418362],
      D20: ["token tracking (mayhem)", 55, 46, 39, 0.4280072950409402, 40, 1.0635185829641964],
    },
  },
  thin: {
    kind: "measured+prior",
    rungsBps: [578, 3000, 3000], // 578 / 3054 / 5000 before the suggested cap (30% here) held the last two levels
    method: "closed form, chain k",
    tradesUsed: 4,
    raw: [0.057838175817337294, 0.30542904069889476, 1.3961964295378082],
    ordering: [0, 0, 0, 0],
    replay: {
      D0: ["closed form, protocol k", 0, 0, 0, 0, 0, 0],
      D20: ["closed form, protocol k", 0, 0, 0, 0, 0, 0],
    },
  },
};

const near = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)));

for (const [role, pin] of Object.entries(PINS)) {
  test(`pinned default results on the D1 ${role} venue: ladder and replay`, async () => {
    const v = fixture(role);
    const pool = v.type === "pool";
    const m = marketAfter(v, Infinity, { ...(role === "mayhem-curve" ? { isMayhem: true } : {}), ...(pool ? { poolFeeConfig: d1FeeConfig() } : {}) }, role === "thin" ? 30 : 2);
    const now = Math.max(...v.rows.map(tsOf)) + 5;
    const L = await getLadder({ mint: v.mint, amountLamports: 10_000_000n }, { fetchTrades: async () => v.rows, readMarket: async () => m, now: () => now * 1000, prior: PRIOR });
    assert.equal(L.kind, pin.kind);
    assert.deepEqual(L.rungsBps, pin.rungsBps);
    assert.equal(L.data.method, pin.method);
    assert.equal(L.data.tradesUsed, pin.tradesUsed);
    L.perRung.forEach((x, j) => assert.ok(near(x.rawMeasured, pin.raw[j]), `raw ${j}: ${x.rawMeasured} vs ${pin.raw[j]}`));
    const so = L.data.slotOrdering;
    assert.deepEqual(so ? [so.multiRowSlots, so.fullChain, so.lastOnly, so.fallback] : null, pin.ordering);
    for (const D of [0, 20] as const) {
      const r = replayVenue(v.rows, { venue: v.type, createdUnix: v.created }, {
        prior: PRIOR,
        delaySlots: D,
        fromUnix: WINDOW.fromUnix,
        toUnix: WINDOW.toUnix,
        solUsd: WINDOW.solUsd,
        perBuy: false,
        ...(pool ? { k: poolKOf(v.address), poolFeeConfig: d1FeeConfig() } : {}),
      })!;
      const want = pin.replay[`D${D}`];
      const got: ReplayPin = [r.method, r.rungAuto.buys, r.rungAuto.fills, r.rungAuto.firstTryFills!, r.rungAuto.mostASandwichBotCouldHaveTakenSol, r.marketCapTable.fills, r.marketCapTable.mostASandwichBotCouldHaveTakenSol];
      assert.deepEqual(got.slice(0, 4), want.slice(0, 4), `D${D}`);
      assert.equal(got[5], want[5], `D${D} table fills`);
      assert.ok(near(got[4], want[4]) && near(got[6], want[6]), `D${D} ceilings ${got[4]} / ${got[6]}`);
    }
  });
}
