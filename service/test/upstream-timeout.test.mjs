// An upstream that accepts the request and never answers (12 Dec 2026): every call to the RPC, to Jito and to Jito's
// tip floor has an upper bound. The RPC proxy answers HTTP 504 with a JSON error, which the page treats as any failed
// read. The bounds are below the page's own limits per read and per send. No real timer: the tests hold the deadline
// and release it themselves.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, READ_ATTEMPT_TIMEOUT_MS, SEND_TIMEOUT_MS } from "@rung/client";
import { TIP_MIN_LAMPORTS } from "@rung/client/web";

import { JITO_FORWARD_TIMEOUT_MS, RPC_FORWARD_TIMEOUT_MS, defaultTipOf, makeForwarder, makeJitoForwarder } from "../src/index.ts";
import { postTo, reply, testEnv } from "./helpers/env.mjs";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** A timer the test releases by hand: `fire()` ends every deadline started so far. */
function heldTimer() {
  const held = [];
  return {
    held,
    timer: (ms) => new Promise((resolve) => held.push({ ms, resolve })),
    fire: () => held.splice(0).forEach((h) => h.resolve()),
  };
}

/** A fetch that never answers; records the abort signal of each request. */
function hangingFetch() {
  const signals = [];
  return { signals, fetch: (_url, init) => (signals.push(init?.signal), new Promise(() => undefined)) };
}

/** Settles `p`, firing the held timers between turns of the event loop (as time would pass). */
async function withTimeFlowing(p, t) {
  let done = false;
  p.finally(() => (done = true));
  for (let i = 0; i < 100 && !done; i++) {
    await new Promise((r) => setImmediate(r));
    t.fire();
  }
  return p;
}

test("the bounds fit the page's limits and a serverless function's lowest limit (10 s)", () => {
  assert.ok(RPC_FORWARD_TIMEOUT_MS < READ_ATTEMPT_TIMEOUT_MS, "the page sees the 504 before its own read limit");
  assert.ok(JITO_FORWARD_TIMEOUT_MS < SEND_TIMEOUT_MS, "the page sees Jito's 504 before its own send limit");
  assert.ok(RPC_FORWARD_TIMEOUT_MS * 3 < 10_000 && JITO_FORWARD_TIMEOUT_MS * 3 < 10_000);
});

test("the RPC forwarder: an upstream that never answers is a 504 with a JSON error after RPC_FORWARD_TIMEOUT_MS; the request is aborted", async () => {
  const t = heldTimer();
  const h = hangingFetch();
  const forward = makeForwarder("https://rpc.example/?api-key=secret123456", h.fetch, "devnet RPC", { timer: t.timer });
  const out = await withTimeFlowing(forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" })), t);
  assert.equal(out.status, 504);
  assert.deepEqual(JSON.parse(out.body), { error: `the devnet RPC did not answer within ${RPC_FORWARD_TIMEOUT_MS} ms` });
  assert.ok(!out.body.includes("secret"), "no URL or key in the answer");
  assert.equal(h.signals[0]?.aborted, true);
});

test("POST /api/rpc: the network check answers, the read hangs: the browser gets HTTP 504 JSON, not a wait", async () => {
  const t = heldTimer();
  const env = testEnv({
    relayer: Keypair.generate(),
    timer: t.timer,
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === "getGenesisHash") return reply(body.id, DEVNET_GENESIS);
      return new Promise(() => undefined);
    },
  });
  const res = await withTimeFlowing(postTo(env, "/api/rpc", { jsonrpc: "2.0", id: 7, method: "getSignatureStatuses", params: [["x"]] }), t);
  assert.equal(res.status, 504);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.match((await res.json()).error, /did not answer within 2000 ms/);
});

test("Jito's forwarder: a block engine that never answers is a 504 JSON-RPC error after JITO_FORWARD_TIMEOUT_MS", async () => {
  const t = heldTimer();
  const h = hangingFetch();
  const forward = makeJitoForwarder({ hosts: ["ny.mainnet.block-engine.jito.wtf"], fetchFn: h.fetch, timer: t.timer });
  const out = await withTimeFlowing(forward("sendBundle", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[]] })), t);
  assert.equal(out.status, 504);
  assert.equal(JSON.parse(out.body).error.message, `Jito (ny) did not answer within ${JITO_FORWARD_TIMEOUT_MS} ms`);
  assert.equal(h.signals[0]?.aborted, true);
});

test("Jito's tip floor never answers: the default tip is the minimum, after the bound", async () => {
  const t = heldTimer();
  const h = hangingFetch();
  const env = testEnv({ network: "mainnet", relayer: Keypair.generate(), timer: t.timer, fetch: h.fetch });
  const tip = await withTimeFlowing(defaultTipOf(env), t);
  assert.equal(tip, TIP_MIN_LAMPORTS);
  assert.equal(h.signals[0]?.aborted, true);
});

test("an upstream that answers in time is untouched, and its deadline is dropped (no timer left behind)", async () => {
  const forward = makeForwarder("https://rpc.example/", async (_u, init) => reply(JSON.parse(init.body).id, 42));
  const out = await forward(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "getSlot" }));
  assert.equal(out.status, 200);
  assert.equal(JSON.parse(out.body).result, 42);
});
