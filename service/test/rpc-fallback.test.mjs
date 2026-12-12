// A second RPC (RUNG_RPC_URL_FALLBACK, 12 Dec 2026): a call the primary answers busy (429, 5xx, no answer in time) is
// asked of the fallback once; after a 429 the other upstream is asked first for a short cool-down. The fallback is used
// only once its genesis hash matches the network. Fake fetch only, no network; no real timer where a call hangs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@rung/client";

import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH, RPC_COOL_DOWN_MS, serviceEnvFromVars, memoryState } from "../src/index.ts";
import { getFrom, postTo, testEnv } from "./helpers/env.mjs";

const KEY1 = "MARKERKEYprimary7Qx9";
const KEY2 = "MARKERKEYfallback3Zp";
const PRIMARY = `https://primary.example/?api-key=${KEY1}`;
const FALLBACK = `https://fallback.example/${KEY2}`;

const rpcAnswer = (id, result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" } });
const status = (code, text = "busy") => new Response(text, { status: code });

/**
 * A fake fetch for both upstreams. `answer[name](method, n)` returns a Response, "hang", or undefined (a normal answer).
 * Every call is counted per upstream and method; getGenesisHash answers `genesis[name]`.
 */
function upstreams({ answer = {}, genesis = { primary: DEVNET_GENESIS_HASH, fallback: DEVNET_GENESIS_HASH } } = {}) {
  const calls = { primary: [], fallback: [] };
  const fetch = async (url, init) => {
    const name = String(url).startsWith("https://primary.") ? "primary" : String(url).startsWith("https://fallback.") ? "fallback" : null;
    if (!name) throw new Error(`unexpected fetch ${url}`);
    const body = JSON.parse(init.body);
    calls[name].push(body.method);
    if (body.method === "getGenesisHash") return rpcAnswer(body.id, genesis[name]);
    const n = calls[name].filter((m) => m === body.method).length;
    const a = answer[name]?.(body.method, n);
    if (a === "hang") return new Promise(() => undefined);
    return a ?? rpcAnswer(body.id, `${name}:${body.method}`);
  };
  return { calls, fetch, sent: (name) => calls[name].filter((m) => m !== "getGenesisHash") };
}

function envOf(u, o = {}) {
  const logs = [];
  const env = testEnv({ relayer: Keypair.generate(), rpcUrl: PRIMARY, rpcFallbackUrl: FALLBACK, fetch: u.fetch, log: (l) => logs.push(l), state: memoryState(), ...o });
  return { env, logs };
}

const call = (env, method = "getSlot", params = []) => postTo(env, "/api/rpc", { jsonrpc: "2.0", id: 1, method, params });

test("primary 429: the fallback answers, the browser sees 200; one request is two upstream calls", async () => {
  const u = upstreams({ answer: { primary: (m) => (m === "getSlot" ? status(429) : undefined) } });
  const { env } = envOf(u);
  const res = await call(env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).result, "fallback:getSlot");
  assert.deepEqual(u.sent("primary"), ["getSlot"]);
  assert.deepEqual(u.sent("fallback"), ["getSlot"]);
});

test("a send fails over too (the same signed bytes)", async () => {
  const u = upstreams({ answer: { primary: (m) => (m === "sendTransaction" ? status(503) : undefined) } });
  const { env } = envOf(u);
  const res = await call(env, "sendTransaction", ["AQID", { encoding: "base64" }]);
  assert.equal(res.status, 200);
  assert.deepEqual(u.sent("fallback"), ["sendTransaction"]);
});

test("both 429: the browser sees 429, as without a fallback", async () => {
  const u = upstreams({ answer: { primary: () => status(429), fallback: () => status(429) } });
  const { env } = envOf(u);
  const res = await call(env);
  assert.equal(res.status, 429);
  assert.equal(u.sent("primary").length + u.sent("fallback").length, 2);
});

test("a JSON-RPC error inside HTTP 200 is an answer: the fallback is not asked", async () => {
  const u = upstreams({ answer: { primary: (m) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad params" } })) } });
  const { env } = envOf(u);
  const res = await call(env);
  assert.equal(res.status, 200);
  assert.equal(u.sent("fallback").length, 0);
});

test("the primary does not answer in time: the fallback answers", async () => {
  const held = [];
  const timer = () => new Promise((r) => held.push(r));
  const u = upstreams({ answer: { primary: (m) => (m === "getSlot" ? "hang" : undefined) } });
  const { env } = envOf(u, { timer });
  const p = call(env);
  let done = false;
  p.finally(() => (done = true));
  for (let i = 0; i < 100 && !done; i++) {
    await new Promise((r) => setImmediate(r));
    // Time passes: only the deadlines of calls still waiting matter.
    held.splice(0).forEach((r) => r());
  }
  const res = await p;
  assert.equal(res.status, 200);
  assert.equal((await res.json()).result, "fallback:getSlot");
});

test("after a 429 the other upstream is asked first for the cool-down, then the primary again", async () => {
  const clock = { t: 1_000_000 };
  const u = upstreams({ answer: { primary: (m, n) => (m === "getSlot" && n === 1 ? status(429) : undefined) } });
  const { env } = envOf(u, { now: () => clock.t });
  assert.equal((await (await call(env)).json()).result, "fallback:getSlot");
  clock.t += RPC_COOL_DOWN_MS - 500;
  assert.equal((await (await call(env)).json()).result, "fallback:getSlot", "within the cool-down: the fallback first");
  assert.deepEqual(u.sent("primary"), ["getSlot"], "the primary not asked meanwhile");
  clock.t += 1_000;
  assert.equal((await (await call(env)).json()).result, "primary:getSlot", "after it: the primary again");
});

test("a fallback on the wrong network is never used; the primary alone answers", async () => {
  const u = upstreams({ answer: { primary: () => status(429) }, genesis: { primary: DEVNET_GENESIS_HASH, fallback: MAINNET_GENESIS_HASH } });
  const { env } = envOf(u);
  const first = await call(env);
  assert.equal(first.status, 429);
  assert.equal((await call(env)).status, 429);
  assert.deepEqual(u.sent("fallback"), [], "no call but its genesis check");
});

test("no fallback configured: exactly as before (the primary's 429 reaches the browser, nothing else is called)", async () => {
  const u = upstreams({ answer: { primary: () => status(429) } });
  const { env } = envOf(u, { rpcFallbackUrl: undefined });
  assert.equal((await call(env)).status, 429);
  assert.deepEqual(u.calls.fallback, []);
});

test("neither URL nor its key appears in a response or a log line, whatever the upstreams answer", async () => {
  const leaky = (url) => status(503, `upstream ${url} failed`);
  const u = upstreams({ answer: { primary: () => leaky(PRIMARY), fallback: () => leaky(FALLBACK) } });
  const { env, logs } = envOf(u);
  const bodies = [];
  for (const path of ["/api/rpc", "/api/close-records"]) {
    const res = await postTo(env, path, path === "/api/rpc" ? { jsonrpc: "2.0", id: 1, method: "getSlot" } : {});
    bodies.push(await res.text());
  }
  for (const text of [...bodies, ...logs]) {
    for (const marker of [KEY1, KEY2, "primary.example", "fallback.example"]) assert.ok(!text.includes(marker), `${marker} in: ${text}`);
  }
});

test("RUNG_RPC_URL_FALLBACK is checked as RUNG_RPC_URL; a bad one is ignored (the server runs on the primary), never quoted", () => {
  const relayer = { publicKey: Keypair.generate().publicKey, sign() {} };
  const base = { RUNG_NETWORK: "mainnet", RUNG_RPC_URL: "https://main.example/?api-key=x" };
  for (const bad of ["http://other.example/?k=MARKERKEYbad1", "https://localhost/?k=MARKERKEYbad1", "https://devnet.example/?k=MARKERKEYbad1"]) {
    const logs = [];
    const env = serviceEnvFromVars({ ...base, RUNG_RPC_URL_FALLBACK: bad }, { relayer, state: memoryState(), prefix: "RUNG_", log: (l) => logs.push(l) });
    assert.equal(env.rpcFallbackUrl, undefined);
    assert.equal(env.rpcFallbackRejected, true);
    assert.ok(logs.some((l) => /RUNG_RPC_URL_FALLBACK/.test(l)), "the reason is logged");
    for (const l of logs) assert.ok(!l.includes("MARKERKEYbad1") && !l.includes("other.example") && !l.includes("devnet.example"), l);
  }
  const ok = serviceEnvFromVars({ ...base, RUNG_RPC_URL_FALLBACK: "https://second.example/?api-key=y" }, { relayer, state: memoryState(), prefix: "RUNG_" });
  assert.equal(ok.rpcFallbackUrl, "https://second.example/?api-key=y");
  const none = serviceEnvFromVars({ ...base, RUNG_RPC_URL_FALLBACK: "" }, { relayer, state: memoryState(), prefix: "RUNG_" });
  assert.equal(none.rpcFallbackUrl, undefined);
});

// GET /api/config says whether the fallback is in use, without a URL or a key: "none" | "ready" | "ignored".
const configOf = async (env) => {
  const res = await getFrom(env, "/api/config");
  assert.equal(res.status, 200);
  const text = await res.text();
  for (const marker of [KEY1, KEY2, "primary.example", "fallback.example"]) assert.ok(!text.includes(marker), `${marker} in /api/config`);
  return JSON.parse(text);
};

test("/api/config: no fallback configured is \"none\"", async () => {
  const { env } = envOf(upstreams(), { rpcFallbackUrl: undefined });
  assert.equal((await configOf(env)).rpcFallback, "none");
});

test("/api/config: a fallback on the right network is \"ready\" (checked at the first ask)", async () => {
  const u = upstreams();
  const { env } = envOf(u);
  assert.equal((await configOf(env)).rpcFallback, "ready");
  assert.deepEqual(u.calls.fallback, ["getGenesisHash"]);
  assert.equal((await configOf(env)).rpcFallback, "ready");
  assert.deepEqual(u.calls.fallback, ["getGenesisHash"], "checked once");
});

test("/api/config: a fallback on the wrong network, or one that does not answer, is \"ignored\"; the reason only in the log", async () => {
  for (const fallback of [MAINNET_GENESIS_HASH, "unreachable"]) {
    const u = upstreams({ genesis: { primary: DEVNET_GENESIS_HASH, fallback } });
    const fetch = fallback === "unreachable" ? async (url, init) => (String(url).startsWith("https://fallback.") ? status(503, `down ${FALLBACK}`) : u.fetch(url, init)) : u.fetch;
    const { env, logs } = envOf(u, { fetch });
    assert.equal((await configOf(env)).rpcFallback, "ignored");
    assert.ok(logs.some((l) => /fallback RPC ignored/.test(l)), `logged: ${logs.join(" | ")}`);
    for (const l of logs) for (const marker of [KEY1, KEY2, "fallback.example"]) assert.ok(!l.includes(marker), l);
  }
});

test("/api/config: a fallback URL that failed validation is \"ignored\"", async () => {
  const { env } = envOf(upstreams(), { rpcFallbackUrl: undefined, rpcFallbackRejected: true });
  assert.equal((await configOf(env)).rpcFallback, "ignored");
});
