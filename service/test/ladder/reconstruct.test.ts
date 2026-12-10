import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { CURVE_K, isSolQuoted, reconstruct, rowKey } from "../../src/ladder/reconstruct.ts";
import { RESEARCH_TOOLS } from "../../tools/ladder/compare-cg-replay.mjs";
import { WINDOW, fixture } from "./helpers.ts";

// The research script this port is checked against lives outside the repository (RUNG_RESEARCH_TOOLS, default ~/.rung-tools).
const LIB = `${RESEARCH_TOOLS}/cg-state-lib.mjs`;
const haveLib = fs.existsSync(LIB);
const ROLES = ["older-curve", "young-curve", "pool", "mayhem-curve", "thin"];

// legacy: cg-state-lib.mjs is the method before the v2 corrections (published order inside a slot, no fee model)
test("the port matches cg-state-lib.mjs cgVenue on every fixture venue (method, states, trade list)", { skip: !haveLib && "cg-state-lib.mjs not found" }, async () => {
  const { cgVenue } = await import(LIB);
  for (const role of ROLES) {
    const v = fixture(role);
    const rows = v.rows.filter(isSolQuoted);
    for (const [a, b] of [[-Infinity, Infinity], [Number(rows.at(-1)!.attributes.block_number) + 100, Number(rows[0].attributes.block_number) - 100]]) {
      const ref = cgVenue({ type: v.type }, rows, v.created, { a, b, fromUnix: WINDOW.fromUnix, solUsd: WINDOW.solUsd });
      const mine = reconstruct(v.type, rows, { a, b, legacy: true });
      if (!ref) {
        assert.equal(mine, null, role);
        continue;
      }
      assert.ok(mine, role);
      assert.equal(mine.method, ref.method, role);
      assert.deepEqual(Array.from(mine.S), Array.from(ref.S), `${role} S`);
      assert.deepEqual(Array.from(mine.T), Array.from(ref.T), `${role} T`);
      assert.deepEqual(mine.trades, ref.trades, `${role} trades`);
      assert.deepEqual(mine.buyIdx, ref.buyIdx, `${role} buys`);
    }
  }
});

test("fixture venues cover the cases: standard curves, a pool from row pairs, a mayhem curve, a thin venue", () => {
  assert.equal(reconstruct("curve", fixture("older-curve").rows)!.method, "closed form, protocol k");
  assert.equal(reconstruct("curve", fixture("young-curve").rows)!.method, "closed form, protocol k");
  assert.equal(reconstruct("pool", fixture("pool").rows)!.method, "closed form, effective k from row pairs");
  const m = reconstruct("curve", fixture("mayhem-curve").rows)!;
  assert.equal(m.method, "token tracking (mayhem)");
  assert.equal(m.mayhem, true);
  assert.ok(fixture("thin").rows.length <= 4);
});

test("a chain k equal to the protocol constant gives the same states on a standard curve", () => {
  const rows = fixture("older-curve").rows;
  const a = reconstruct("curve", rows)!;
  const b = reconstruct("curve", rows, { k: CURVE_K })!;
  assert.equal(b.method, "closed form, chain k");
  assert.deepEqual(Array.from(b.S), Array.from(a.S));
});

test("a chain k is never used on a mayhem curve", () => {
  const m = reconstruct("curve", fixture("mayhem-curve").rows, { k: CURVE_K })!;
  assert.equal(m.method, "token tracking (mayhem)");
});

test("a pool with a chain k is solved by the closed form with that k", () => {
  const rows = fixture("pool").rows;
  const pairs = reconstruct("pool", rows)!;
  const n = pairs.rows.length - 1;
  const k = pairs.S[n] * pairs.T[n];
  const chain = reconstruct("pool", rows, { k })!;
  assert.equal(chain.method, "closed form, chain k");
  for (let i = 0; i < chain.rows.length; i++) assert.ok(Math.abs(chain.S[i] * chain.T[i] - k) / k < 1e-9);
});

test("rowKey drops the indexing time, so the same swap from two responses is one row", () => {
  const d = fixture("thin").rows[0];
  const again = { ...d, id: d.id.split("_").slice(0, 4).join("_") + "_1999999999" };
  assert.equal(rowKey(d), rowKey(again));
  assert.notEqual(d.id, again.id);
});
