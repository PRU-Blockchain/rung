import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { marketCapTolerance, replayVenue } from "../../src/ladder/replay.ts";
import { CG_REPLAY, compareVenue } from "../../tools/ladder/compare-cg-replay.mjs";
import { D1, WINDOW, fixture, loadPrior, poolKOf } from "./helpers.ts";

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));

test("replayVenue reproduces cg-replay.mjs on every fixture venue (priors W1/W2/W3, D = 0 and 20)", { skip: !fs.existsSync(CG_REPLAY) && "cg-replay.mjs not found", timeout: 600_000 }, () => {
  let compared = 0;
  let withBuys = 0;
  for (const v of WINDOW.venues) {
    for (const r of compareVenue(D1, v.address)) {
      for (const k of Object.keys(r.cgReplay) as (keyof typeof r.cgReplay)[]) {
        assert.ok(close(Number(r.cgReplay[k]), Number(r.replayVenue[k])), `${v.role} ${r.train} D${r.D} ${k}: cg-replay ${r.cgReplay[k]} vs replayVenue ${r.replayVenue[k]}`);
      }
      compared++;
      if (r.cgReplay.buys > 0) withBuys++;
    }
  }
  assert.equal(compared, WINDOW.venues.length * 6);
  assert.ok(withBuys >= 20, `only ${withBuys} comparisons with buys`);
});

test("lastBuys keeps the latest evaluable buys; totals add up; the ceiling is never negative for Rung Auto", () => {
  const v = fixture("pool");
  const prior = loadPrior("W1");
  const opts = { prior, fromUnix: WINDOW.fromUnix, toUnix: WINDOW.toUnix, solUsd: WINDOW.solUsd };
  const all = replayVenue(v.rows, { venue: "pool" }, opts)!;
  const last = replayVenue(v.rows, { venue: "pool" }, { ...opts, lastBuys: 25 })!;
  assert.equal(last.rungAuto.buys, 25);
  assert.deepEqual(last.buys, all.buys!.slice(-25));
  let fills = 0;
  let ceiling = 0;
  for (const b of all.buys!) {
    assert.ok(b.auto.mostASandwichBotCouldHaveTakenSol >= 0);
    if (b.auto.filled) {
      fills++;
      ceiling += b.auto.mostASandwichBotCouldHaveTakenSol;
    }
    assert.ok(b.rungsBps[0] <= b.rungsBps[1] && b.rungsBps[1] <= b.rungsBps[2]);
  }
  assert.equal(fills, all.rungAuto.fills);
  assert.ok(close(ceiling, all.rungAuto.mostASandwichBotCouldHaveTakenSol));
  assert.equal(all.rungAuto.fillRate, all.rungAuto.fills / all.rungAuto.buys);
  assert.equal(all.approximate, false);
});

test("a pool replayed with the chain's k uses the closed form with it (the pair estimate is far off on this bot-traded pool)", () => {
  const v = fixture("pool");
  const pairs = replayVenue(v.rows, { venue: "pool" }, { prior: loadPrior("W1") })!;
  const chain = replayVenue(v.rows, { venue: "pool" }, { prior: loadPrior("W1"), k: poolKOf(v.address) })!;
  assert.equal(pairs.method, "closed form, effective k from row pairs");
  assert.equal(chain.method, "closed form, chain k");
  assert.equal(chain.rungAuto.buys, pairs.rungAuto.buys);
});

test("a mayhem curve's replay is marked approximate", () => {
  const r = replayVenue(fixture("mayhem-curve").rows, { venue: "curve" }, { prior: loadPrior("W1") })!;
  assert.equal(r.method, "token tracking (mayhem)");
  assert.equal(r.approximate, true);
});

test("market-cap table tolerances", () => {
  assert.equal(marketCapTolerance(999_999), 0.3);
  assert.equal(marketCapTolerance(1e6), 0.095);
  assert.equal(marketCapTolerance(9_999_999), 0.095);
  assert.equal(marketCapTolerance(10e6), 0.055);
  assert.equal(marketCapTolerance(50e6), 0.025);
});

test("no rows: null", () => {
  assert.equal(replayVenue([], { venue: "pool" }), null);
});
