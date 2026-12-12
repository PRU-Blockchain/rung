import assert from "node:assert/strict";
import { test } from "node:test";

import { APP } from "./app-copy.ts";
import type { LadderResult } from "./app-logic.ts";
import {
  LEVEL_FLOOR_BPS,
  LEVEL_PRESETS,
  canEditLevels,
  checkLevels,
  isPresetOn,
  levelTexts,
  parseLevelPercent,
  presetLabel,
  previewLevels,
  reconcileLevels,
  withCustomRungs,
  youngWhy,
} from "./custom-levels.ts";

const L = APP.buy.levels;
const MINT = "Samp1eMint111111111111111111111111111pump";
const OTHER = "Other1Mint111111111111111111111111111pump";

test("levels: a percent with a comma or a dot, up to two decimals, becomes basis points", () => {
  assert.deepEqual(parseLevelPercent("15"), { kind: "ok", value: 1500 });
  assert.deepEqual(parseLevelPercent("2,5"), { kind: "ok", value: 250 });
  assert.deepEqual(parseLevelPercent(" 0.5 "), { kind: "ok", value: 50 });
  assert.deepEqual(parseLevelPercent("12.25%"), { kind: "ok", value: 1225 });
  assert.deepEqual(parseLevelPercent(""), { kind: "empty" });
  assert.equal(parseLevelPercent("abc").kind, "error");
  assert.equal(parseLevelPercent("1.234").kind, "error");
  assert.equal(parseLevelPercent("-5").kind, "error");
});

test("levels: a leading comma or dot reads as 0.x; an emptied field keeps its text and asks for a value", () => {
  assert.deepEqual(parseLevelPercent(",5"), { kind: "ok", value: 50 });
  assert.deepEqual(parseLevelPercent(".75"), { kind: "ok", value: 75 });
  assert.equal(parseLevelPercent(".").kind, "error");
  const c = checkLevels(["", "10", "20"], 3000);
  assert.equal(c.ok, false);
  assert.equal(c.message, APP.buy.levels.empty(1));
  // The steps keep drawing the fixed level for an emptied field; the text itself is not replaced.
  assert.deepEqual(previewLevels(["", "10", "20"], [500, 1000, 2000]), [500, 1000, 2000]);
});

test("levels: three valid, rising levels within the max slippage pass", () => {
  const c = checkLevels(["5", "10", "20"], 5000);
  assert.equal(c.ok, true);
  assert.deepEqual(c.ok && c.rungsBps, [500, 1000, 2000]);
  // equal levels are allowed (non-decreasing), and a level may equal the max slippage
  assert.equal(checkLevels(["10", "10", "50"], 5000).ok, true);
});

test("levels: the product's floor of 0.5% holds on every level", () => {
  assert.equal(LEVEL_FLOOR_BPS, 50);
  const c = checkLevels(["0.4", "10", "20"], 5000);
  assert.equal(c.ok, false);
  assert.deepEqual(c.errors, [L.belowFloor(1, "0.5%"), null, null]);
  assert.equal(c.message, L.belowFloor(1, "0.5%"));
  assert.equal(checkLevels(["0", "10", "20"], 5000).ok, false);
});

test("levels: no level above the max slippage in force; the message names the level and the max", () => {
  const c = checkLevels(["15", "40", "50"], 3000);
  assert.equal(c.ok, false);
  assert.deepEqual(c.errors, [null, L.aboveCap(2, "30%"), L.aboveCap(3, "30%")]);
  assert.equal(c.message, L.aboveCap(2, "30%"));
});

test("levels: they must not go down; the error sits on the later level", () => {
  const c = checkLevels(["20", "10", "30"], 5000);
  assert.equal(c.ok, false);
  assert.deepEqual(c.errors, [null, L.order(2, "20%"), null]);
  const d = checkLevels(["5", "30", "25"], 5000);
  assert.deepEqual(d.errors, [null, null, L.order(3, "30%")]);
});

test("levels: an empty or unreadable field says which one", () => {
  const c = checkLevels(["5", "", "x"], 5000);
  assert.equal(c.ok, false);
  assert.deepEqual(c.errors, [null, L.empty(2), L.invalid(3)]);
  assert.equal(c.message, L.empty(2));
});

test("levels: the editor starts from the suggested levels, written as the user would type them", () => {
  assert.deepEqual(levelTexts([1500, 4000, 5000]), ["15", "40", "50"]);
  assert.deepEqual(levelTexts([250, 1225, 3000]), ["2.5", "12.25", "30"]);
});

test("levels: the steps follow what is typed, the suggestion standing in for a field that does not read", () => {
  assert.deepEqual(previewLevels(["5", "", "20"], [1500, 4000, 5000]), [500, 4000, 2000]);
  assert.deepEqual(previewLevels(["a", "b", "c"], [1500, 4000, 5000]), [1500, 4000, 5000]);
});

test("levels: editable on a young curve only, never on a measured ladder or on test levels", () => {
  assert.equal(canEditLevels({ kind: "young-curve" }), true);
  for (const kind of ["measured", "measured+prior", "fallback"]) assert.equal(canEditLevels({ kind }), false, kind);
  assert.equal(canEditLevels({ kind: "young-curve", testRungs: true }), false);
  assert.equal(canEditLevels(undefined), false);
  assert.equal(canEditLevels(null), false);
});

test("levels: the young-curve line says why the levels are fixed", () => {
  assert.equal(youngWhy(120), L.whyAge);
  assert.equal(youngWhy(null), L.whyReserve);
});

test("levels: typed levels are dropped when the token changes", () => {
  const custom = { mint: MINT, texts: ["5", "10", "20"] as [string, string, string] };
  assert.deepEqual(reconcileLevels(custom, { mint: OTHER, kind: "young-curve" }), { custom: null, dropped: "token" });
  assert.deepEqual(reconcileLevels(custom, { mint: null, kind: undefined }), { custom: null, dropped: "token" });
});

test("levels: typed levels are dropped when a refreshed ladder is measured (the curve passed 10 minutes)", () => {
  const custom = { mint: MINT, texts: ["5", "10", "20"] as [string, string, string] };
  assert.deepEqual(reconcileLevels(custom, { mint: MINT, kind: "measured" }), { custom: null, dropped: "measured" });
  assert.deepEqual(reconcileLevels(custom, { mint: MINT, kind: "fallback" }), { custom: null, dropped: "measured" });
});

test("levels: typed levels stay while the curve is young, and while a new ladder loads (amount or max slippage changed)", () => {
  const custom = { mint: MINT, texts: ["5", "10", "20"] as [string, string, string] };
  assert.deepEqual(reconcileLevels(custom, { mint: MINT, kind: "young-curve" }), { custom, dropped: null });
  assert.deepEqual(reconcileLevels(custom, { mint: MINT, kind: undefined }), { custom, dropped: null });
  assert.deepEqual(reconcileLevels(null, { mint: OTHER, kind: "measured" }), { custom: null, dropped: null });
});

test("levels: one quick pick, written and marked by value", () => {
  assert.deepEqual(LEVEL_PRESETS, [["5", "10", "20"]]);
  assert.equal(presetLabel(["5", "10", "20"]), "5 / 10 / 20");
  assert.equal(isPresetOn(["5,0", "10", "20.00"], ["5", "10", "20"]), true);
  assert.equal(isPresetOn(["5", "10", "25"], ["5", "10", "20"]), false);
});

test("levels: the ladder the buy signs carries the typed levels, marked as typed", () => {
  const base = {
    rungsBps: [1500, 4000, 5000],
    capBps: 5000,
    kind: "young-curve",
    perRung: [1, 2, 3].map((rung) => ({ rung, bps: 0, source: "fixed", cappedByUser: true })),
  } as unknown as LadderResult;
  const l = withCustomRungs(base, [500, 1000, 2000]);
  assert.deepEqual(l.rungsBps, [500, 1000, 2000]);
  assert.deepEqual(l.suggestedRungsBps, [1500, 4000, 5000]);
  assert.equal(l.customRungs, true);
  assert.deepEqual(l.perRung.map((r) => [r.bps, r.source, r.cappedByUser]), [
    [500, L.source, false],
    [1000, L.source, false],
    [2000, L.source, false],
  ]);
  assert.equal(l.capBps, 5000);
});
