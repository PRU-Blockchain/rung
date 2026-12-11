// The routes on devnet, driven in-process through `handle` with an in-memory relayer and a fake RPC. No network.
// Ported from the direct-screen prototype's server-core test. Changes: the proxy is /api/rpc (was /rpc); the page's
// static files and the Host check of a local server moved to server.mjs (node-server.test.mjs covers them; here the
// Host check is the env's ALLOWED_HOSTS).
import { test } from "node:test";
import assert from "node:assert/strict";

import { Keypair, SystemProgram, Transaction, base64Decode, base64Encode, buildRecordTransaction } from "@rung/client";
import { DEVNET_GENESIS_HASH, MAINNET_RPC_METHODS, checkRpcRequest, checkRpcUrl, genesisHashVia, makeForwarder } from "../src/rpc.ts";
import { BASE, getFrom, postTo, reply, testEnv } from "./helpers/env.mjs";

const relayer = Keypair.generate();
const blockhash = Keypair.generate().publicKey.toBase58();
const raw = (tx) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));

const forwarded = [];
const env = testEnv({
  relayer,
  allowedHosts: ["127.0.0.1:5190", "localhost:5190"],
  fetch: async (url, init) => {
    const body = JSON.parse(init.body);
    forwarded.push(body);
    if (body.method === "getGenesisHash") return reply(body.id, DEVNET_GENESIS_HASH);
    // the auto-close scan of the first co-sign finds nothing
    if (body.method === "getSlot") return reply(body.id, 1000);
    if (body.method === "getProgramAccounts") return reply(body.id, []);
    return reply(body.id, DEVNET_GENESIS_HASH);
  },
});
const post = (p, body, headers) => postTo(env, p, body, headers);

// --- pure rules ------------------------------------------------------------------------------

test("checkRpcRequest allows the sender's methods, single and batch, and refuses others", () => {
  assert.equal(checkRpcRequest({ jsonrpc: "2.0", id: 1, method: "getSlot" }).ok, true);
  assert.equal(checkRpcRequest([{ jsonrpc: "2.0", id: 1, method: "getSlot" }, { jsonrpc: "2.0", id: 2, method: "sendTransaction", params: [] }]).ok, true);
  assert.match(checkRpcRequest({ jsonrpc: "2.0", id: 1, method: "requestAirdrop" }).reason, /not forwarded/);
  assert.match(checkRpcRequest({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts" }).reason, /not forwarded/);
  assert.equal(checkRpcRequest([]).ok, false);
  assert.equal(checkRpcRequest({ method: "getSlot" }).ok, false);
});

test("checkRpcRequest: getEpochInfo (read-only; the buy loop's block-height bound) passes on devnet and mainnet; sends stay off mainnet", () => {
  const epoch = { jsonrpc: "2.0", id: 1, method: "getEpochInfo", params: [{ commitment: "confirmed" }] };
  assert.equal(checkRpcRequest(epoch).ok, true);
  assert.equal(checkRpcRequest(epoch, MAINNET_RPC_METHODS).ok, true);
  assert.equal(checkRpcRequest([epoch, { jsonrpc: "2.0", id: 2, method: "getSignatureStatuses", params: [[]] }], MAINNET_RPC_METHODS).ok, true);
  assert.match(checkRpcRequest({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [] }, MAINNET_RPC_METHODS).reason, /not forwarded/);
});

test("host and origin checks", async () => {
  assert.equal((await getFrom(env, "/api/relayer", {}, "http://127.0.0.1:5190")).status, 200);
  assert.equal((await getFrom(env, "/api/relayer", {}, "http://localhost:5190")).status, 200);
  assert.equal((await getFrom(env, "/api/relayer", {}, "http://evil.example:5190")).status, 403);
  // no Origin (a non-browser client) and the site's own origin reach the rules; another origin does not
  assert.equal((await post("/api/cosign", { transaction: "AAAA" })).status, 400);
  assert.equal((await post("/api/cosign", { transaction: "AAAA" }, { origin: BASE })).status, 400);
  assert.equal((await post("/api/cosign", { transaction: "AAAA" }, { origin: "https://evil.example" })).status, 403);
  const listed = testEnv({ relayer, allowedOrigins: ["https://rung.example"] });
  assert.equal((await postTo(listed, "/api/cosign", { transaction: "AAAA" }, { origin: "https://rung.example" })).status, 400);
});

test("checkRpcUrl refuses mainnet before any request and never echoes the URL", () => {
  const secret = "SECRETKEY0123456789";
  assert.throws(() => checkRpcUrl(`https://mainnet.helius-rpc.com/?api-key=${secret}`), (e) => !e.message.includes(secret) && /mainnet/.test(e.message));
  assert.throws(() => checkRpcUrl(`ftp://devnet.example/${secret}`), (e) => !e.message.includes(secret));
  assert.throws(() => checkRpcUrl(`not a url ${secret}`), (e) => !e.message.includes(secret));
  assert.equal(checkRpcUrl("https://api.devnet.solana.com").hostname, "api.devnet.solana.com");
});

test("makeForwarder hides the URL in failures and in answers", async () => {
  const url = "https://devnet.example/rpc?api-key=SECRETKEY0123456789";
  const failing = makeForwarder(url, async () => {
    throw new Error(`connect ECONNREFUSED ${url}`);
  });
  const r1 = await failing("{}");
  assert.equal(r1.status, 502);
  assert.ok(!r1.body.includes("SECRETKEY"));
  const echoing = makeForwarder(url, async () => new Response(`{"error":"bad ${url}"}`, { status: 400 }));
  const r2 = await echoing("{}");
  assert.ok(!r2.body.includes("SECRETKEY"));
  const genesis = await genesisHashVia(makeForwarder(url, async () => new Response('{"jsonrpc":"2.0","id":1,"result":"abc"}')));
  assert.equal(genesis, "abc");
});

// --- routes -----------------------------------------------------------------------------------

test("GET /api/relayer and /api/config (devnet); unknown paths are 404, wrong methods 405", async () => {
  const r = await (await getFrom(env, "/api/relayer")).json();
  assert.equal(r.publicKey, relayer.publicKey.toBase58());
  const c = await (await getFrom(env, "/api/config")).json();
  assert.equal(c.network, "devnet");
  assert.equal(c.relayer, relayer.publicKey.toBase58());
  assert.deepEqual(c.tipAccounts, []);
  assert.equal(c.dataSource, "CoinGecko onchain API");
  assert.equal((await getFrom(env, "/server.mjs")).status, 404);
  assert.equal((await getFrom(env, "/api/../package.json")).status, 404);
  assert.equal((await getFrom(env, "/api/cosign")).status, 405);
});

test("POST /api/cosign rejects a System transfer with 400 and a reason", async () => {
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(
    SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5 }),
  );
  const r = await post("/api/cosign", { transaction: base64Encode(raw(tx)) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /not allowed/);
});

test("POST /api/cosign co-signs a correctly shaped record_reference", async () => {
  const refKey = Keypair.generate();
  const tx = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: blockhash });
  tx.partialSign(refKey);
  const msg = Uint8Array.from(tx.serializeMessage());
  const r = await post("/api/cosign", { transaction: base64Encode(raw(tx)) });
  assert.equal(r.status, 200);
  const back = Transaction.from(base64Decode((await r.json()).transaction));
  assert.deepEqual(Uint8Array.from(back.serializeMessage()), msg);
  assert.equal(back.verifySignatures(true), true);
});

test("POST /api/cosign refuses bad bodies, wrong content type and foreign origins", async () => {
  assert.equal((await post("/api/cosign", { transaction: "!!!" })).status, 400);
  assert.equal((await post("/api/cosign", "not json")).status, 400);
  assert.equal((await post("/api/cosign", {})).status, 400);
  assert.equal((await post("/api/cosign", { transaction: "AAAA" }, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post("/api/cosign", { transaction: "AAAA" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/cosign", { transaction: "A".repeat(20_000) })).status, 413);
});

test("POST /api/rpc forwards allowed methods and refuses others without forwarding", async () => {
  await post("/api/rpc", { jsonrpc: "2.0", id: 1, method: "getSlot" }); // the network check (genesis) happens once, before
  forwarded.length = 0;
  const ok = await post("/api/rpc", { jsonrpc: "2.0", id: 1, method: "getGenesisHash" });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).result, "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  const no = await post("/api/rpc", { jsonrpc: "2.0", id: 2, method: "requestAirdrop", params: [] });
  assert.equal(no.status, 400);
  assert.equal(forwarded.length, 1);
});

test("a request with a foreign Host header is refused (DNS rebinding)", async () => {
  const r = await getFrom(env, "/api/relayer", { host: "evil.example" }, "http://evil.example");
  assert.equal(r.status, 403);
});
