import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { countDirectBuys } from "./counter-direct.ts";
import { STATUS } from "./status.ts";

const snap = JSON.parse(readFileSync(new URL("./counter-snapshot.json", import.meta.url), "utf8"));

test("the counter's snapshot: newest first, no repeats, and it holds the mainnet buys the README lists", () => {
  const txs = snap.transactions as { signature: string; slot: number; isBuyDirect: boolean; failed: boolean; logs: string[] }[];
  assert.ok(txs.length > 100);
  assert.equal(new Set(txs.map((t) => t.signature)).size, txs.length);
  for (let i = 1; i < txs.length; i++) assert.ok(txs[i - 1].slot >= txs[i].slot);
  const direct = countDirectBuys(txs as never, STATUS.programId);
  assert.ok(direct.buys >= 23, `direct buys ${direct.buys}`);
});
