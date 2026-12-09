// Golden test: for every fixture exported from the reference backtest code (tools/export-golden.mjs, a verbatim copy
// of olcu-ek20.mjs's ladder path), the library must produce EXACTLY the same rungs (difference 0) for the last-rung
// variants "x1.5" (default), "none" and "at least 10%", the same rungs after the separate 50% user cap, the same
// kind, analog counts, effective samples and raw percentiles, and the split and mayhem warnings.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { capLadder, ladderFor } from "../../src/rule/index.ts";
import type { LadderInput, LastRungRule, PriorTable, Trade } from "../../src/rule/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
type Ladder = [number, number, number];
type VariantName = "none" | "x1_5" | "atLeast10";

interface Fixture {
  id: string;
  tags: string[];
  input: Omit<LadderInput, "trades" | "prior"> & {
    trades: { firstSlot: number | null; slotDeltas: number[]; buys: string; priceAfter: number[] };
  };
  expected: {
    kind: string;
    rungs: Record<VariantName, Ladder>;
    cap50: Record<VariantName, Ladder>;
    analogs: number[];
    effectiveSample: number[];
    raw?: number[];
    splitWarning: boolean;
    mayhemWarning: boolean;
  };
}

const VARIANTS: Array<[VariantName, LastRungRule | undefined]> = [
  ["x1_5", undefined], // the default
  ["none", { kind: "none" }],
  ["atLeast10", { kind: "atLeast", min: 0.1 }],
];

function decodeTrades(t: Fixture["input"]["trades"]): Trade[] {
  let s = t.firstSlot ?? 0;
  return t.priceAfter.map((priceAfter, i) => {
    s += t.slotDeltas[i];
    return { slot: s, isBuy: t.buys[i] === "1", priceAfter };
  });
}

const goldenDir = path.join(here, "golden");
const files = fs.readdirSync(goldenDir).filter((f) => f.endsWith(".json.gz")).sort();
const MIN_FIXTURES: Record<string, number> = { "W3-from-W1.json.gz": 600, "W2-from-W3.json.gz": 300 };

test("golden fixture files are present", () => {
  assert.deepEqual(files, Object.keys(MIN_FIXTURES).sort());
});

for (const file of files) {
  test(`golden fixtures ${file} match the reference exactly`, () => {
    const G = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(goldenDir, file))).toString("utf8")) as {
      meta: { train: string; fixtures: number; priorFile: string; tagsInWindow: Record<string, number>; tagsInFixtures: Record<string, number> };
      fixtures: Fixture[];
    };
    const prior = JSON.parse(fs.readFileSync(path.join(here, "../../src/rule", G.meta.priorFile), "utf8")) as PriorTable;
    assert.equal(prior.population, "pump");
    assert.ok(G.fixtures.length >= MIN_FIXTURES[file], `expected at least ${MIN_FIXTURES[file]} fixtures, got ${G.fixtures.length}`);
    assert.equal(G.fixtures.length, G.meta.fixtures);
    // every case that occurs in the window is covered by at least one fixture
    for (const t of Object.keys(G.meta.tagsInWindow)) assert.ok((G.meta.tagsInFixtures[t] ?? 0) > 0, `tag ${t} not covered`);
    for (const t of ["young-by-age", "measured:curve", "measured:pool", "mayhem-curve", "not-mayhem", "x1.5-hits-cap", "atLeast10-raises"]) {
      assert.ok((G.meta.tagsInFixtures[t] ?? 0) > 0, `tag ${t} missing from ${file}`);
    }
    let worst = 0;
    const failures: string[] = [];
    const kinds: Record<string, number> = {};
    for (const f of G.fixtures) {
      const input = { ...f.input, trades: decodeTrades(f.input.trades), prior };
      const e = f.expected;
      for (const [name, lastRung] of VARIANTS) {
        const res = ladderFor(lastRung ? { ...input, lastRung } : input);
        if (name === "x1_5") {
          kinds[res.kind] = (kinds[res.kind] ?? 0) + 1;
          if (res.kind !== e.kind) failures.push(`${f.id} kind ${res.kind} vs ${e.kind}`);
          for (let j = 0; j < 3; j++) {
            if (res.perRung[j].analogs !== e.analogs[j]) failures.push(`${f.id} analogs ${j}`);
            if (res.perRung[j].effectiveSample !== e.effectiveSample[j]) failures.push(`${f.id} effectiveSample ${j}`);
            if (e.raw && res.perRung[j].raw !== e.raw[j]) failures.push(`${f.id} raw ${j}`);
          }
          if (res.warnings.includes("split-suggested") !== e.splitWarning || !!res.warning !== e.splitWarning) failures.push(`${f.id} split warning`);
          if (res.warnings.includes("mayhem-curve") !== e.mayhemWarning) failures.push(`${f.id} mayhem warning`);
        }
        const capped = capLadder(res.rungs, 0.5).rungs;
        for (let j = 0; j < 3; j++) {
          const d = Math.abs(res.rungs[j] - e.rungs[name][j]);
          worst = Math.max(worst, d);
          if (d !== 0) failures.push(`${f.id} ${name} rung ${j}: ${res.rungs[j]} vs ${e.rungs[name][j]}`);
          if (capped[j] !== e.cap50[name][j]) failures.push(`${f.id} ${name} cap50 rung ${j}: ${capped[j]} vs ${e.cap50[name][j]}`);
        }
      }
    }
    console.log(`  ${file}: ${G.fixtures.length} fixtures, worst |rung diff| ${worst}, kinds ${JSON.stringify(kinds)}`);
    assert.deepEqual(failures.slice(0, 20), [], `${failures.length} mismatches`);
  });
}
