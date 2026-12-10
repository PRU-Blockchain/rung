import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FALLBACK_LADDER,
  MIN_EFFECTIVE_SAMPLE,
  SPLIT_RESERVE_SHARE,
  YOUNG_CURVE_LADDER,
  analogMoves,
  clampLadder,
  isOutcomeVisible,
  isYoungCurve,
  ladderFor,
  mixedWeightedPercentile,
  priceAtEndOfSlot,
  reserveBand,
  splitWarning,
  weightedPercentile,
  weightedPercentileSorted,
} from "../../src/rule/index.ts";
import type { PriorTable, Trade } from "../../src/rule/index.ts";

// Independent brute-force weighted percentile (explicit plotting positions, as in olcu-verify-a2w.mjs).
function brute(vals: number[], wts: number[], q: number): number {
  const o = vals.map((x, i) => [x, wts[i]] as const).sort((a, b) => a[0] - b[0]);
  const W = o.reduce((s, x) => s + x[1], 0);
  let c = 0;
  const pos = o.map(([, w]) => {
    c += w;
    return (c - w / 2) / W;
  });
  if (q <= pos[0]) return o[0][0];
  if (q >= pos[pos.length - 1]) return o[o.length - 1][0];
  const k = pos.findIndex((x) => x >= q);
  return o[k - 1][0] + ((o[k][0] - o[k - 1][0]) * (q - pos[k - 1])) / (pos[k] - pos[k - 1]);
}

const near = (a: number, b: number, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

// ---------------------------------------------------------------- weighted percentile
test("weighted percentile: equal weights interpolate between plotting positions", () => {
  // positions 0.125, 0.375, 0.625, 0.875
  near(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0.5), 2.5);
  near(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0.25), 1.5);
  near(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0.875), 4);
});

test("weighted percentile: clamped at both ends", () => {
  assert.equal(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0.1), 1);
  assert.equal(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0.125), 1);
  assert.equal(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0.95), 4);
  assert.equal(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 1), 4);
  assert.equal(weightedPercentileSorted([1, 2, 3, 4], [1, 1, 1, 1], 0), 1);
});

test("weighted percentile: a single value is returned for every q", () => {
  for (const q of [0, 0.3, 0.5, 0.85, 0.995, 1]) assert.equal(weightedPercentileSorted([0.07], [0.3], q), 0.07);
});

test("weighted percentile: ties", () => {
  // [1, 1, 2] equal weights: positions 1/6, 1/2, 5/6
  near(weightedPercentileSorted([1, 1, 2], [1, 1, 1], 0.4), 1);
  near(weightedPercentileSorted([1, 1, 2], [1, 1, 1], 0.75), 1.75);
  // the order of tied values moves their neighbours' positions: weights [1,3] vs [3,1] on the tie
  near(weightedPercentileSorted([1, 1, 2], [1, 3, 1], 0.8), 1.75);
  near(weightedPercentileSorted([1, 1, 2], [3, 1, 1], 0.8), 1.5);
  // the unsorted helper sorts stably: ties keep their input (time) order
  near(weightedPercentile([2, 1, 1], [1, 1, 3], 0.8), 1.75);
  near(weightedPercentile([1, 2, 1], [3, 1, 1], 0.8), 1.5);
});

test("weighted percentile: weights matter, scale does not", () => {
  near(weightedPercentileSorted([0, 1], [3, 1], 0.5), brute([0, 1], [3, 1], 0.5));
  near(weightedPercentileSorted([0, 1, 5], [2, 2, 2], 0.6), weightedPercentileSorted([0, 1, 5], [0.1, 0.1, 0.1], 0.6));
});

test("weighted percentile agrees with an independent brute force on random data", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
  for (let t = 0; t < 500; t++) {
    const n = 1 + Math.floor(rnd() * 40);
    const v = Array.from({ length: n }, () => Math.round(rnd() * 20) / 10 - 0.5); // many ties
    const w = Array.from({ length: n }, () => 2 ** (-rnd() * 5));
    const q = [0.85, 0.95, 0.995, rnd()][t % 4];
    near(weightedPercentile(v, w, q), brute(v, w, q), 1e-12);
  }
});

test("mixed percentile: own values first on ties, total weight own + n0", () => {
  const pts = Array.from({ length: 100 }, (_, i) => i / 100);
  const own = [0.05, 0.3];
  const ow = [1, 2];
  const got = mixedWeightedPercentile(own, ow, 3, pts, 10, 0.85);
  // brute force over the merged list; stable sort keeps own 0.05 before the prior's 0.05 (own listed first)
  const v = [...own, ...pts];
  const w = [...ow, ...pts.map(() => 0.1)];
  near(got, brute(v, w, 0.85), 1e-12);
});

// ---------------------------------------------------------------- visibility and analogs
test("visibility: s_b + 3 + 4j <= quoteSlot - 1", () => {
  const Q = 100;
  assert.equal(isOutcomeVisible(96, Q, 0), true);
  assert.equal(isOutcomeVisible(97, Q, 0), false);
  assert.equal(isOutcomeVisible(92, Q, 1), true);
  assert.equal(isOutcomeVisible(93, Q, 1), false);
  assert.equal(isOutcomeVisible(88, Q, 2), true);
  assert.equal(isOutcomeVisible(89, Q, 2), false);
});

test("analogs: visible buys per rung, move to the end of the horizon slot, weight by age", () => {
  const Q = 100;
  const slots = [88, 89, 92, 93, 96, 97, 99, 100];
  const trades: Trade[] = slots.map((s) => ({ slot: s, isBuy: s !== 99, priceAfter: s / 100 }));
  const a0 = analogMoves(trades, Q, 0);
  assert.deepEqual(a0.slots, [88, 89, 92, 93, 96]);
  assert.deepEqual(analogMoves(trades, Q, 1).slots, [88, 89, 92]);
  assert.deepEqual(analogMoves(trades, Q, 2).slots, [88]);
  // buy at 88, rung 0: end of slot 91 = last trade <= 91 = the buy at 89
  assert.equal(a0.moves[0], 0.89 / 0.88 - 1);
  // buy at 96, rung 0: end of slot 99 = the non-buy at 99
  assert.equal(a0.moves[4], 0.99 / 0.96 - 1);
  // buy at 88, rung 2: end of slot 99
  assert.equal(analogMoves(trades, Q, 2).moves[0], 0.99 / 0.88 - 1);
  assert.equal(a0.weights[0], 2 ** (-12 / 300));
  assert.equal(priceAtEndOfSlot(trades, 95), 0.93);
  assert.equal(priceAtEndOfSlot(trades, 87), undefined);
});

test("analogs: only the latest 100 visible buys", () => {
  const trades: Trade[] = Array.from({ length: 150 }, (_, i) => ({ slot: 1000 + i, isBuy: true, priceAfter: 1 + i }));
  const a = analogMoves(trades, 2000, 0);
  assert.equal(a.slots.length, 100);
  assert.equal(a.slots[0], 1050);
  assert.equal(a.slots[99], 1149);
});

// ---------------------------------------------------------------- ladder steps
test("floor, then cap, then non-decreasing", () => {
  assert.deepEqual(clampLadder([0.001, 2, 0.3]), [0.005, 1, 1]);
  assert.deepEqual(clampLadder([-0.2, -0.1, 0.002]), [0.005, 0.005, 0.005]);
  assert.deepEqual(clampLadder([0.2, 0.1, 0.15]), [0.2, 0.2, 0.2]);
  assert.deepEqual(clampLadder([0.03, 0.08, 0.5]), [0.03, 0.08, 0.5]);
  assert.deepEqual(clampLadder([1.5, 0.2, 3]), [1, 1, 1]);
});

test("young-curve test", () => {
  assert.equal(isYoungCurve("curve", 100, 0), true);
  assert.equal(isYoungCurve("curve", 100, 600), true);
  assert.equal(isYoungCurve("curve", 10, 601), false); // known age wins over the reserve proxy
  assert.equal(isYoungCurve("curve", 10, -1), false); // quote before the recorded creation
  assert.equal(isYoungCurve("curve", 39.999, undefined), true);
  assert.equal(isYoungCurve("curve", 40, undefined), false);
  assert.equal(isYoungCurve("pool", 10, undefined), false);
  assert.equal(isYoungCurve("pool", 10, 5), false);
});

test("reserve band", () => {
  assert.equal(reserveBand(20), 0);
  assert.equal(reserveBand(5), 0);
  assert.equal(reserveBand(0), 0);
  assert.equal(reserveBand(29), 1);
  assert.equal(reserveBand(40), 2);
  assert.equal(reserveBand(79.9), 3);
  assert.equal(reserveBand(20 * 2 ** 10), 20);
  assert.equal(reserveBand(1e9), 20);
});

test("split warning: strictly above 1.25% of the reserve; split into ceil(amount / threshold)", () => {
  assert.equal(splitWarning(SPLIT_RESERVE_SHARE * 100, 100), undefined);
  assert.equal(splitWarning(1, 100), undefined);
  const w = splitWarning(1.26, 100)!;
  near(w.thresholdSol, 1.25);
  assert.equal(w.splitInto, 2);
  assert.equal(splitWarning(10, 100)!.splitInto, 8);
  assert.equal(splitWarning(10.1, 100)!.splitInto, 9);
  assert.equal(splitWarning(5, 30)!.splitInto, Math.ceil(5 / (0.0125 * 30)));
});

// ---------------------------------------------------------------- ladderFor
const Q = 10_000;
/** n buys at age 300 slots (weight exactly 0.5 each), then a sell one slot later moving the price by +10%. */
function thinHistory(n: number): Trade[] {
  const t: Trade[] = Array.from({ length: n }, () => ({ slot: Q - 300, isBuy: true, priceAfter: 1 }));
  t.push({ slot: Q - 299, isBuy: false, priceAfter: 1.1 });
  return t;
}
const prior = (pts: number[]): PriorTable => ({
  version: 2,
  population: "pump",
  horizonSlots: [3, 7, 11],
  trainedOn: "test",
  points: 100,
  entries: { "pool:2": [pts, pts, pts] },
});
const RISING = Array.from({ length: 100 }, (_, i) => i / 100);

test("prior: not used at exactly n_eff = 8", () => {
  const r = ladderFor({ venue: "pool", quoteSlot: Q, trades: thinHistory(16), reserveSol: 45, amountSol: 0.1, prior: prior(RISING) });
  assert.equal(MIN_EFFECTIVE_SAMPLE, 8);
  assert.equal(r.perRung[0].effectiveSample, 8);
  assert.equal(r.kind, "measured");
  // default last-rung rule: third rung x 1.5
  assert.deepEqual(r.rungs, [1.1 / 1 - 1, 1.1 / 1 - 1, (1.1 / 1 - 1) * 1.5]);
  assert.equal(r.perRung[0].source, "85th percentile of the last 16 buys' 3-slot move");
  assert.equal(r.perRung[2].source, "99.5th percentile of the last 16 buys' 11-slot move, ×1.5 by the last-rung rule");
});

test("prior: mixed in just below n_eff = 8 (weight n0 = 10 over 100 points)", () => {
  const r = ladderFor({ venue: "pool", quoteSlot: Q, trades: thinHistory(15), reserveSol: 45, amountSol: 0.1, prior: prior(RISING), lastRung: { kind: "none" } });
  assert.equal(r.perRung[0].effectiveSample, 7.5);
  assert.equal(r.kind, "measured-with-prior");
  const v = [...Array(15).fill(1.1 - 1), ...RISING];
  const w = [...Array(15).fill(0.5), ...RISING.map(() => 0.1)];
  const expected = [0.85, 0.95, 0.995].map((q) => brute(v, w, q));
  for (let j = 0; j < 3; j++) near(r.rungs[j], expected[j], 1e-12);
  assert.match(r.perRung[0].source, /mixed with the pump pool prior \(band 2\)/);
});

test("fallback: thin history and no prior entry", () => {
  const noPrior = ladderFor({ venue: "pool", quoteSlot: Q, trades: thinHistory(15), reserveSol: 45, amountSol: 0.1 });
  assert.equal(noPrior.kind, "fallback");
  // default last-rung rule: the fallback's third rung x 1.5
  assert.deepEqual(noPrior.rungs, [FALLBACK_LADDER[0], FALLBACK_LADDER[1], FALLBACK_LADDER[2] * 1.5]);
  // the prior exists but not for this venue type / band
  const otherBand = ladderFor({ venue: "curve", quoteSlot: Q, trades: thinHistory(15), reserveSol: 45, ageSeconds: 3600, amountSol: 0.1, prior: prior(RISING), lastRung: { kind: "none" } });
  assert.equal(otherBand.kind, "fallback");
  assert.deepEqual(otherBand.rungs, [0.1, 0.2, 0.3]);
  // one rung missing in the table is enough to fall back
  const partial: PriorTable = { ...prior(RISING), entries: { "pool:2": [RISING, RISING, null] } };
  assert.equal(ladderFor({ venue: "pool", quoteSlot: Q, trades: thinHistory(15), reserveSol: 45, amountSol: 0.1, prior: partial }).kind, "fallback");
  // no trades at all, no prior
  assert.equal(ladderFor({ venue: "pool", quoteSlot: Q, trades: [], reserveSol: 45, amountSol: 0.1 }).kind, "fallback");
});

test("young curve: fixed ladder, with the split warning when the buy is large", () => {
  const r = ladderFor({ venue: "curve", quoteSlot: Q, trades: thinHistory(16), reserveSol: 32, ageSeconds: 120, amountSol: 1 });
  assert.equal(r.kind, "young-fixed");
  assert.deepEqual(r.rungs, [...YOUNG_CURVE_LADDER]);
  assert.equal(r.warning!.splitInto, Math.ceil(1 / (0.0125 * 32)));
  const proxy = ladderFor({ venue: "curve", quoteSlot: Q, trades: [], reserveSol: 32, amountSol: 0.01 });
  assert.equal(proxy.kind, "young-fixed");
  assert.equal(proxy.warning, undefined);
  const old = ladderFor({ venue: "curve", quoteSlot: Q, trades: thinHistory(16), reserveSol: 32, ageSeconds: 601, amountSol: 0.01 });
  assert.equal(old.kind, "measured");
});

test("measured ladder applies floor, cap and the non-decreasing step", () => {
  // all moves -50%: every rung at the floor
  const down: Trade[] = [...Array(20)].map(() => ({ slot: Q - 300, isBuy: true, priceAfter: 2 }));
  down.push({ slot: Q - 299, isBuy: false, priceAfter: 1 });
  const r = ladderFor({ venue: "pool", quoteSlot: Q, trades: down, reserveSol: 100, amountSol: 0.1, lastRung: { kind: "none" } });
  assert.deepEqual(r.rungs, [0.005, 0.005, 0.005]);
  // default last-rung rule: the floored third rung x 1.5
  assert.deepEqual(ladderFor({ venue: "pool", quoteSlot: Q, trades: down, reserveSol: 100, amountSol: 0.1 }).rungs, [0.005, 0.005, 0.005 * 1.5]);
  assert.match(r.perRung[0].source, /raised to the 0.5% floor/);
  // all moves +300%: every rung capped at 100%
  const up: Trade[] = [...Array(20)].map(() => ({ slot: Q - 300, isBuy: true, priceAfter: 1 }));
  up.push({ slot: Q - 299, isBuy: false, priceAfter: 4 });
  const c = ladderFor({ venue: "pool", quoteSlot: Q, trades: up, reserveSol: 100, amountSol: 0.1 });
  assert.deepEqual(c.rungs, [1, 1, 1]);
  assert.match(c.perRung[2].source, /capped at 100%/);
});

test("input validation", () => {
  assert.throws(() =>
    ladderFor({ venue: "pool", quoteSlot: Q, trades: [{ slot: 5, isBuy: true, priceAfter: 1 }, { slot: 4, isBuy: true, priceAfter: 1 }], reserveSol: 1, amountSol: 1 }),
  );
  assert.throws(() => ladderFor({ venue: "pool", quoteSlot: Q, trades: [], reserveSol: NaN, amountSol: 1 }));
});
