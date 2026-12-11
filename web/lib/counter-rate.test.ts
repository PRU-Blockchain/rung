import assert from "node:assert/strict";
import { test } from "node:test";

import * as rate from "./counter-rate.ts";
import { PUBLIC_RATE, counterRpc, makePacer } from "./counter-rate.ts";

test("the counter always reads the public endpoint at its own pace, never the site's RPC", () => {
  const prev = process.env.RPC_URL;
  process.env.RPC_URL = "https://own-rpc.example/?api-key=MARKER";
  try {
    const c = counterRpc("https://api.mainnet-beta.solana.com");
    assert.equal(c.url, "https://api.mainnet-beta.solana.com");
    assert.equal(c.rate, PUBLIC_RATE);
    assert.ok(!("OWN_RPC_RATE" in rate), "no faster pace for an own RPC");
  } finally {
    if (prev === undefined) delete process.env.RPC_URL;
    else process.env.RPC_URL = prev;
  }
});

test("pacer: lets `calls` through per window, then says how long to wait", () => {
  const p = makePacer({ calls: 4, perMs: 1_000 });
  for (let i = 0; i < 4; i++) assert.equal(p.next(100 + i), 0);
  assert.equal(p.next(104), 996);
  assert.equal(p.next(1_099), 1);
  assert.equal(p.next(1_100), 0);
  // 200 calls take about 50 s at this rate, not a burst.
  let now = 2_000;
  let sent = 0;
  const q = makePacer({ calls: 4, perMs: 1_000 });
  while (sent < 200) {
    const wait = q.next(now);
    if (wait === 0) sent += 1;
    else now += wait;
  }
  assert.ok(now - 2_000 >= 49_000);
});

test("pacer: a 429 blocks every call until its time has passed", () => {
  const p = makePacer({ calls: 10, perMs: 10_500 });
  assert.equal(p.next(0), 0);
  p.block(5_000);
  assert.equal(p.next(1_000), 4_000);
  assert.equal(p.next(5_000), 0);
});
