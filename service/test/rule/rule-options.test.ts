// Unit tests for the options added with the Ek 17 rule: the last-rung rule (x1.5 default, none, at least f),
// the horizon parameter, the pump-only prior header, the mayhem warning and the user-cap helper.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HORIZON_SLOTS,
  DEFAULT_LAST_RUNG,
  DEFAULT_USER_CAP,
  FALLBACK_LADDER,
  YOUNG_CURVE_LADDER,
  analogMoves,
  capLadder,
  clampLadder,
  isOutcomeVisible,
  ladderFor,
} from "../../src/rule/index.ts";
import type { LadderInput, PriorTable, Trade } from "../../src/rule/index.ts";

const Q = 10_000;
const near = (a: number, b: number, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

/** n buys at age 300 slots (weight exactly 0.5 each), then later trades at the given slot offsets / prices. */
function history(n: number, after: Array<[number, number]>, buyPrice = 1): Trade[] {
  const t: Trade[] = Array.from({ length: n }, () => ({ slot: Q - 300, isBuy: true, priceAfter: buyPrice }));
  for (const [d, p] of after) t.push({ slot: Q - 300 + d, isBuy: false, priceAfter: p });
  return t;
}
const pumpPrior = (pts: number[], horizonSlots: [number, number, number] = [3, 7, 11]): PriorTable => ({
  version: 2,
  population: "pump",
  horizonSlots,
  trainedOn: "test",
  points: 100,
  entries: { "pool:2": [pts, pts, pts] },
});
const RISING = Array.from({ length: 100 }, (_, i) => i / 100);
const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  venue: "pool",
  quoteSlot: Q,
  trades: history(16, [[1, 1.1]]),
  reserveSol: 45,
  amountSol: 0.1,
  ...over,
});
const M = 1.1 / 1 - 1; // every buy's move in base()

// ---------------------------------------------------------------- defaults
test("defaults: horizons 3/7/11, last rung x1.5, user cap 50%", () => {
  assert.deepEqual([...DEFAULT_HORIZON_SLOTS], [3, 7, 11]);
  assert.deepEqual(DEFAULT_LAST_RUNG, { kind: "scale", factor: 1.5 });
  assert.equal(DEFAULT_USER_CAP, 0.5);
});

// ---------------------------------------------------------------- last rung
test("last rung: default multiplies the measured third rung by 1.5", () => {
  const r = ladderFor(base());
  assert.equal(r.kind, "measured");
  assert.deepEqual(r.rungs, [M, M, M * 1.5]);
  assert.deepEqual(r.lastRung, { rule: { kind: "scale", factor: 1.5 }, before: M, after: M * 1.5 });
  assert.match(r.perRung[2].source, /^99\.5th percentile of the last 16 buys' 11-slot move, ×1\.5 by the last-rung rule$/);
  assert.equal(r.perRung[2].raw, M); // raw stays the measured percentile
});

test("last rung: 'none' keeps the measured ladder", () => {
  const r = ladderFor(base({ lastRung: { kind: "none" } }));
  assert.deepEqual(r.rungs, [M, M, M]);
  assert.deepEqual(r.lastRung, { rule: { kind: "none" }, before: M, after: M });
  assert.equal(r.perRung[2].source, "99.5th percentile of the last 16 buys' 11-slot move");
});

test("last rung: 'at least f' raises a low third rung and leaves a high one", () => {
  // moves of +3%: third rung 3% -> 10%
  const low = ladderFor(base({ trades: history(16, [[1, 1.03]]), lastRung: { kind: "atLeast", min: 0.1 } }));
  const m = 1.03 / 1 - 1;
  assert.deepEqual(low.rungs, [m, m, 0.1]);
  assert.match(low.perRung[2].source, /, raised to at least 10% by the last-rung rule$/);
  // moves of +20%: unchanged
  const high = ladderFor(base({ trades: history(16, [[1, 1.2]]), lastRung: { kind: "atLeast", min: 0.1 } }));
  const h = 1.2 / 1 - 1;
  assert.deepEqual(high.rungs, [h, h, h]);
  assert.doesNotMatch(high.perRung[2].source, /last-rung rule/);
});

test("last rung: x1.5 above 100% is capped at 100%", () => {
  // moves of +80% -> third 120% -> 100%
  const r = ladderFor(base({ trades: history(16, [[1, 1.8]]) }));
  const m = 1.8 / 1 - 1;
  assert.deepEqual(r.rungs, [m, m, 1]);
  assert.equal(r.lastRung!.before, m);
  assert.equal(r.lastRung!.after, 1);
  assert.match(r.perRung[2].source, /×1\.5 by the last-rung rule, capped at 100%$/);
});

test("last rung: applied after the non-decreasing step (measured third below the second)", () => {
  // the price rises to 1.5 within 7 slots, then falls back to 1.05 before 11 slots:
  // rung 0 (3 slots) 0% -> floor 0.5%, rung 1 (7 slots) +50%, rung 2 (11 slots) +5% -> raised to rung 1's 50%
  const trades = history(16, [[5, 1.5], [9, 1.05]]);
  const none = ladderFor(base({ trades, lastRung: { kind: "none" } }));
  assert.deepEqual(none.rungs, [0.005, 0.5, 0.5]);
  near(none.perRung[2].raw!, 0.05);
  const def = ladderFor(base({ trades }));
  assert.deepEqual(def.rungs, [0.005, 0.5, 0.75]);
  assert.equal(def.lastRung!.before, 0.5);
  const atl = ladderFor(base({ trades, lastRung: { kind: "atLeast", min: 0.1 } }));
  assert.deepEqual(atl.rungs, [0.005, 0.5, 0.5]);
  // the result is the backtest's order of steps: clamp, then the rule on the third rung, then clamp again
  assert.deepEqual(def.rungs, clampLadder([...none.rungs.slice(0, 2), none.rungs[2] * 1.5]));
});

test("last rung: applies to the fallback ladder too, never to the young-curve ladder", () => {
  const thin = history(15, [[1, 1.1]]);
  const fb = ladderFor(base({ trades: thin }));
  assert.equal(fb.kind, "fallback");
  assert.deepEqual(fb.rungs, [FALLBACK_LADDER[0], FALLBACK_LADDER[1], FALLBACK_LADDER[2] * 1.5]);
  assert.deepEqual(ladderFor(base({ trades: thin, lastRung: { kind: "none" } })).rungs, [...FALLBACK_LADDER]);
  assert.deepEqual(ladderFor(base({ trades: thin, lastRung: { kind: "atLeast", min: 0.1 } })).rungs, [...FALLBACK_LADDER]);
  for (const lastRung of [undefined, { kind: "none" } as const, { kind: "atLeast", min: 0.9 } as const, { kind: "scale", factor: 2 } as const]) {
    const y = ladderFor(base({ venue: "curve", ageSeconds: 60, reserveSol: 35, lastRung }));
    assert.equal(y.kind, "young-fixed");
    assert.deepEqual(y.rungs, [...YOUNG_CURVE_LADDER]);
    assert.equal(y.lastRung, undefined);
  }
});

test("last rung: invalid options are rejected", () => {
  assert.throws(() => ladderFor(base({ lastRung: { kind: "scale", factor: 0 } })), RangeError);
  assert.throws(() => ladderFor(base({ lastRung: { kind: "scale", factor: NaN } })), RangeError);
  assert.throws(() => ladderFor(base({ lastRung: { kind: "atLeast", min: -0.1 } })), RangeError);
  assert.throws(() => ladderFor(base({ lastRung: { kind: "atLeast", min: 1.5 } })), RangeError);
  assert.throws(() => ladderFor(base({ lastRung: { kind: "bogus" } as never })), TypeError);
});

// ---------------------------------------------------------------- prior
test("prior: exactly 8 effective samples uses own analogs only; just below mixes the prior in", () => {
  const at8 = ladderFor(base({ prior: pumpPrior(RISING), lastRung: { kind: "none" } }));
  assert.equal(at8.perRung[0].effectiveSample, 8);
  assert.equal(at8.kind, "measured");
  const below = ladderFor(base({ trades: history(15, [[1, 1.1]]), prior: pumpPrior(RISING), lastRung: { kind: "none" } }));
  assert.equal(below.perRung[0].effectiveSample, 7.5);
  assert.equal(below.kind, "measured-with-prior");
  assert.match(below.perRung[0].source, /mixed with the pump pool prior \(band 2\)/);
});

test("prior: empty history uses the prior's points alone; without a prior it falls back", () => {
  const r = ladderFor(base({ trades: [], prior: pumpPrior(RISING), lastRung: { kind: "none" } }));
  assert.equal(r.kind, "measured-with-prior");
  assert.deepEqual(r.perRung.map((x) => x.analogs), [0, 0, 0]);
  assert.deepEqual(r.perRung.map((x) => x.effectiveSample), [0, 0, 0]);
  // 100 equally weighted points i/100: plotting position of point k is (k + 0.5) / 100
  near(r.rungs[0], 0.845);
  near(r.rungs[1], 0.945);
  near(r.rungs[2], 0.99);
  const none = ladderFor(base({ trades: [] }));
  assert.equal(none.kind, "fallback");
  assert.deepEqual(none.rungs, [0.1, 0.2, FALLBACK_LADDER[2] * 1.5]);
});

test("prior: only a pump-only table for the same horizons is accepted", () => {
  const old = { version: 1, trainedOn: "all buys", points: 100, entries: {} } as unknown as PriorTable;
  assert.throws(() => ladderFor(base({ prior: old })), TypeError);
  const allBuys = { ...pumpPrior(RISING), population: "all" } as unknown as PriorTable;
  assert.throws(() => ladderFor(base({ prior: allBuys })), TypeError);
  assert.throws(() => ladderFor(base({ prior: pumpPrior(RISING, [10, 14, 18]) })), RangeError);
  assert.equal(ladderFor(base({ prior: pumpPrior(RISING, [10, 14, 18]), horizonSlots: [10, 14, 18] })).kind, "measured");
});

// ---------------------------------------------------------------- horizons
test("horizons: visibility and analog moves follow the horizon parameter", () => {
  const H: [number, number, number] = [10, 14, 18];
  assert.equal(isOutcomeVisible(89, 100, 0, H), true); // 89 + 10 <= 99
  assert.equal(isOutcomeVisible(90, 100, 0, H), false);
  assert.equal(isOutcomeVisible(81, 100, 2, H), true);
  assert.equal(isOutcomeVisible(82, 100, 2, H), false);
  assert.equal(isOutcomeVisible(96, 100, 0), true); // default 3/7/11 unchanged
  const trades: Trade[] = [
    { slot: 80, isBuy: true, priceAfter: 1 },
    { slot: 89, isBuy: false, priceAfter: 1.2 },
    { slot: 92, isBuy: false, priceAfter: 1.4 },
    { slot: 99, isBuy: true, priceAfter: 1.5 },
  ];
  const a = analogMoves(trades, 100, 0, H); // end of slot 90 -> price 1.2
  assert.deepEqual(a.slots, [80]);
  assert.equal(a.moves[0], 1.2 / 1 - 1);
  assert.equal(analogMoves(trades, 100, 1, H).moves[0], 1.4 / 1 - 1); // end of slot 94
  assert.equal(analogMoves(trades, 100, 0).moves[0], 1 / 1 - 1); // default: end of slot 83
});

test("horizons: ladderFor measures each rung over its own horizon and names it", () => {
  // price +10% at offset 9, +30% at offset 16: with 10/14/18 rungs 0 and 1 see +10%, rung 2 sees +30%
  const trades = history(16, [[9, 1.1], [16, 1.3]]);
  const r = ladderFor(base({ trades, horizonSlots: [10, 14, 18], lastRung: { kind: "none" } }));
  assert.deepEqual(r.rungs, [1.1 - 1, 1.1 - 1, 1.3 - 1]);
  assert.match(r.perRung[0].source, /10-slot move/);
  assert.match(r.perRung[2].source, /18-slot move/);
  // with the default horizons the same history gives 0% (floor) / 0% (floor) / +10%
  const d = ladderFor(base({ trades, lastRung: { kind: "none" } }));
  assert.deepEqual(d.rungs, [0.005, 0.005, 1.1 - 1]);
});

test("horizons: invalid values are rejected", () => {
  for (const h of [[3, 7], [0, 7, 11], [3, 3, 11], [3, 7, 6], [3.5, 7, 11], [3, 7, Infinity]]) {
    assert.throws(() => ladderFor(base({ horizonSlots: h as unknown as [number, number, number] })), RangeError, String(h));
  }
});

// ---------------------------------------------------------------- mayhem and warnings
test("mayhem: a warning code, the numbers do not change", () => {
  const plain = ladderFor(base());
  const may = ladderFor(base({ isMayhem: true }));
  assert.deepEqual(may.rungs, plain.rungs);
  assert.deepEqual(may.perRung, plain.perRung);
  assert.equal(may.kind, plain.kind);
  assert.deepEqual(may.warnings, ["mayhem-curve"]);
  assert.deepEqual(plain.warnings, []);
  assert.deepEqual(ladderFor(base({ isMayhem: false })).warnings, []);
  const young = ladderFor(base({ venue: "curve", ageSeconds: 30, reserveSol: 32, isMayhem: true }));
  assert.deepEqual(young.rungs, [...YOUNG_CURVE_LADDER]);
  assert.deepEqual(young.warnings, ["mayhem-curve"]);
  const fb = ladderFor(base({ trades: [], isMayhem: true }));
  assert.equal(fb.kind, "fallback");
  assert.deepEqual(fb.warnings, ["mayhem-curve"]);
});

test("warnings: split and mayhem together; the split details stay in `warning`", () => {
  const r = ladderFor(base({ amountSol: 2, isMayhem: true }));
  assert.deepEqual(r.warnings, ["split-suggested", "mayhem-curve"]);
  assert.equal(r.warning!.splitInto, Math.ceil(2 / (0.0125 * 45)));
});

// ---------------------------------------------------------------- user cap helper
test("capLadder: clips to the user's cap (default 50%) and reports which rungs changed", () => {
  assert.deepEqual(capLadder([0.15, 0.4, 0.75]), { rungs: [0.15, 0.4, 0.5], cap: 0.5, changed: [false, false, true] });
  assert.deepEqual(capLadder([0.15, 0.4, 0.75], 1), { rungs: [0.15, 0.4, 0.75], cap: 1, changed: [false, false, false] });
  assert.deepEqual(capLadder([0.15, 0.4, 0.75], 0.1), { rungs: [0.1, 0.1, 0.1], cap: 0.1, changed: [true, true, true] });
  assert.deepEqual(capLadder([0.2, 0.5, 0.5], 0.5).changed, [false, false, false]); // equal to the cap is not a change
  for (const c of [0, -0.1, 1.01, NaN, Infinity]) assert.throws(() => capLadder([0.1, 0.2, 0.3], c), RangeError, String(c));
});

test("capLadder: the rule itself does not apply the user's cap", () => {
  const r = ladderFor(base({ trades: history(16, [[1, 1.8]]) }));
  assert.ok(r.rungs[2] > 0.5);
  const c = capLadder(r.rungs);
  assert.deepEqual(c.rungs, [0.5, 0.5, 0.5]);
  assert.deepEqual(c.changed, [true, true, true]);
});
