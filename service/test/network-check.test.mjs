// The network check (genesis hash) on a fresh server: a busy RPC (HTTP 429 or 5xx) is retried and is not
// remembered as a failure for long; a wrong network still is. In-process, fake fetch, no real waiting.
import { test } from "node:test";
import assert from "node:assert/strict";

import { Keypair } from "@rung/client";
import { handle, keypairSigner, memoryState } from "../src/index.ts";
import { prepareServer } from "../src/node.ts";
import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH } from "../src/rpc.ts";

const relayer = Keypair.generate();
const loadRelayer = () => ({ signer: keypairSigner(relayer), ephemeral: false, source: "test" });
const reply = (id, result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
const BASE = "http://localhost:8787";

/** A devnet server whose startup passed, then moved to a fresh state (as a new instance) with `genesis` answering. */
async function freshEnv(genesis) {
  const calls = { genesis: 0, slept: [] };
  let clock = 1_000_000;
  const fetchFn = async (url, init) => {
    const b = JSON.parse(init.body);
    if (b.method === "getGenesisHash") {
      calls.genesis += 1;
      return genesis(b.id, calls.genesis);
    }
    if (b.method === "getBalance") return reply(b.id, { context: { slot: 1 }, value: 5_000_000_000 });
    if (b.method === "getMinimumBalanceForRentExemption") return reply(b.id, 1_635_600);
    if (b.method === "getProgramAccounts") return reply(b.id, []);
    return reply(b.id, 7);
  };
  const startup = async (url, init) => {
    const b = JSON.parse(init.body);
    return b.method === "getGenesisHash" ? reply(b.id, DEVNET_GENESIS_HASH) : fetchFn(url, init);
  };
  const p = await prepareServer({ vars: {}, deps: { state: memoryState(), fetch: startup, log: () => {} }, loadRelayer });
  const env = {
    ...p.env,
    state: memoryState(),
    fetch: fetchFn,
    now: () => clock,
    sleep: async (ms) => {
      calls.slept.push(ms);
      clock += ms;
    },
  };
  calls.genesis = 0;
  const getSlot = () =>
    handle(new Request(`${BASE}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) }), env);
  return { env, calls, getSlot, advance: (ms) => (clock += ms) };
}

test("a busy RPC (HTTP 429) on the first network check is retried, and the request succeeds", async () => {
  const t = await freshEnv((id, n) => (n <= 2 ? new Response("slow down", { status: 429 }) : reply(id, DEVNET_GENESIS_HASH)));
  const res = await t.getSlot();
  assert.equal(res.status, 200);
  assert.equal(t.calls.genesis, 3);
  assert.equal(t.calls.slept.length, 2);
  // Verified now: no further check.
  assert.equal((await t.getSlot()).status, 200);
  assert.equal(t.calls.genesis, 3);
});

test("an RPC that stays busy answers 503, and the next request a few seconds later checks again", async () => {
  let busy = true;
  const t = await freshEnv((id) => (busy ? new Response("slow down", { status: 429 }) : reply(id, DEVNET_GENESIS_HASH)));
  const first = await t.getSlot();
  assert.equal(first.status, 503);
  assert.match((await first.json()).error, /could not be confirmed as devnet.*HTTP 429/);
  const tried = t.calls.genesis;
  assert.ok(tried >= 3);
  // Straight away: the failure is remembered, the RPC is left alone.
  assert.equal((await t.getSlot()).status, 503);
  assert.equal(t.calls.genesis, tried);
  // Three seconds later the RPC has recovered: checked again, not held back for 30 s.
  busy = false;
  t.advance(3_000);
  assert.equal((await t.getSlot()).status, 200);
});

test("requests arriving together on a fresh server share one network check", async () => {
  const t = await freshEnv(async (id) => {
    await new Promise((r) => setImmediate(r));
    return reply(id, DEVNET_GENESIS_HASH);
  });
  const all = await Promise.all([t.getSlot(), t.getSlot(), t.getSlot(), t.getSlot()]);
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200]);
  assert.equal(t.calls.genesis, 1);
});

test("a wrong network is not retried and stays refused for 30 s", async () => {
  const t = await freshEnv((id) => reply(id, MAINNET_GENESIS_HASH));
  assert.equal((await t.getSlot()).status, 503);
  assert.equal(t.calls.genesis, 1);
  assert.equal(t.calls.slept.length, 0);
  t.advance(10_000);
  assert.equal((await t.getSlot()).status, 503);
  assert.equal(t.calls.genesis, 1);
  t.advance(21_000);
  assert.equal((await t.getSlot()).status, 503);
  assert.equal(t.calls.genesis, 2);
});
