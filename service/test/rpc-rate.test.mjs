// The RPC proxy is public: without a limit anyone could spend the provider's quota through it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@rung/client";

import { defaultLimits } from "../src/index.ts";
import { postTo, reply, testEnv } from "./helpers/env.mjs";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

function envWith(limits, clock) {
  let forwarded = 0;
  const env = testEnv({
    relayer: Keypair.generate(),
    limits,
    now: () => clock.t,
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === "getGenesisHash") return reply(body.id, DEVNET_GENESIS);
      forwarded++;
      return reply(body.id, 123);
    },
  });
  return { env, forwarded: () => forwarded };
}

test("POST /api/rpc has a rate limit of its own; beyond it nothing is forwarded and the answer is a JSON-RPC error with HTTP 429", async () => {
  const clock = { t: 1_000_000 };
  const { env, forwarded } = envWith({ rpc: [{ windowMs: 60_000, max: 3 }] }, clock);
  const call = (id) => postTo(env, "/api/rpc", { jsonrpc: "2.0", id, method: "getSlot" });
  for (const id of [1, 2, 3]) assert.equal((await call(id)).status, 200);
  assert.equal(forwarded(), 3);
  const over = await call(4);
  assert.equal(over.status, 429);
  const body = await over.json();
  assert.equal(body.id, 4);
  assert.equal(body.jsonrpc, "2.0");
  assert.match(body.error.message, /rate limit/);
  assert.equal(forwarded(), 3, "the refused call did not reach the RPC");
  // A refused method does not use up the allowance.
  clock.t += 61_000;
  assert.equal((await postTo(env, "/api/rpc", { jsonrpc: "2.0", id: 5, method: "requestAirdrop", params: [] })).status, 400);
  for (const id of [6, 7, 8]) assert.equal((await call(id)).status, 200);
  assert.equal((await call(9)).status, 429);
});

test("the default RPC limit is generous enough for a buy's polling (ten reads a second for a minute)", () => {
  const perMinute = defaultLimits().rpc.find((w) => w.windowMs === 60_000);
  assert.ok(perMinute && perMinute.max >= 1_200, "at least two buyers polling at once");
});
