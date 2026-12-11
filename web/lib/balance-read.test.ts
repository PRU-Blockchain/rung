import assert from "node:assert/strict";
import { test } from "node:test";

import { BALANCE_READ, readBalance } from "./balance-read.ts";

/** A read that answers the given values in turn (the last one repeats), and a wait that only records. */
function fakes(values: (bigint | null)[]) {
  let i = 0;
  const waits: number[] = [];
  return {
    read: async () => values[Math.min(i++, values.length - 1)],
    wait: async (ms: number) => {
      waits.push(ms);
    },
    reads: () => i,
    waits,
  };
}

test("balance read: up to 3 tries about 400 ms apart; the first value read is kept", async () => {
  assert.equal(BALANCE_READ.tries, 3);
  assert.equal(BALANCE_READ.waitMs, 400);
  const ok = fakes([5n]);
  assert.equal(await readBalance(ok.read, { wait: ok.wait }), 5n);
  assert.equal(ok.reads(), 1);
  assert.deepEqual(ok.waits, [], "no wait before the first read");

  const late = fakes([null, null, 7n]);
  assert.equal(await readBalance(late.read, { wait: late.wait }), 7n);
  assert.equal(late.reads(), 3);
  assert.deepEqual(late.waits, [400, 400]);

  const never = fakes([null]);
  assert.equal(await readBalance(never.read, { wait: never.wait }), null);
  assert.equal(never.reads(), 3, "the budget is not exceeded");
});

test("balance read after a buy: a value equal to the one before the buy is read again within the same budget", async () => {
  const moved = fakes([100n, 100n, 88n]);
  assert.equal(await readBalance(moved.read, { wait: moved.wait, changedFrom: 100n }), 88n);
  assert.equal(moved.reads(), 3);
  assert.deepEqual(moved.waits, [400, 400]);

  const mixed = fakes([null, 100n, 90n]);
  assert.equal(await readBalance(mixed.read, { wait: mixed.wait, changedFrom: 100n }), 90n);

  // still the old balance after the budget: not shown as the balance after the buy
  const stuck = fakes([100n]);
  assert.equal(await readBalance(stuck.read, { wait: stuck.wait, changedFrom: 100n }), null);
  assert.equal(stuck.reads(), 3);

  // no balance before the buy: nothing to compare with, the first value read is kept
  const noBefore = fakes([100n]);
  assert.equal(await readBalance(noBefore.read, { wait: noBefore.wait, changedFrom: null }), 100n);
  assert.equal(noBefore.reads(), 1);
});

test("balance read: a read that throws counts as a failed try", async () => {
  let n = 0;
  const read = async () => {
    n++;
    if (n === 1) throw new Error("network");
    return 3n;
  };
  assert.equal(await readBalance(read, { wait: async () => {}, tries: 2 }), 3n);
});
