// The in-memory state, the record clean-up's "at most once per 2 minutes", a signer that misbehaves, the env built
// from variables, and the scrubbing of secrets from errors. No network.
import { test } from "node:test";
import assert from "node:assert/strict";

import { Keypair, Transaction, base64Decode, base64Encode, buildRecordTransaction } from "@rung/client";
import { PRIORS, closeIfDue, cosignBytes, exclusive, keypairSigner, memoryState, scrub, serviceEnvFromVars } from "../src/index.ts";
import { checkPrior } from "../src/rule/prior.ts";
import { DEVNET_GENESIS_HASH } from "../src/rpc.ts";
import { postTo, reply, testEnv } from "./helpers/env.mjs";

test("memoryState: values are copies, expire after their ttl, the least recently used go first; incr and hits", async () => {
  let t = 0;
  const s = memoryState({ now: () => t, maxKeys: 3 });
  const v = { a: [1, 2] };
  await s.set("x", v, 1000);
  v.a.push(3);
  assert.deepEqual(await s.get("x"), { a: [1, 2] }, "stored by value");
  const got = await s.get("x");
  got.a.push(9);
  assert.deepEqual(await s.get("x"), { a: [1, 2] }, "read by value");
  t = 1000;
  assert.equal(await s.get("x"), undefined, "expired");
  await s.set("a", 1);
  await s.set("b", 2);
  await s.set("c", 3);
  await s.get("a");
  await s.set("d", 4);
  assert.equal(await s.get("b"), undefined, "least recently used dropped");
  assert.equal(await s.get("a"), 1);
  assert.equal(await s.incr("n"), 1);
  assert.equal(await s.incr("n", 4), 5);
  await s.addHit("h", 10, 100);
  await s.addHit("h", 50, 100);
  await s.addHit("h", 200, 100);
  assert.deepEqual(await s.hits("h", 0), [200], "older than keepMs before the last hit: dropped");
});

test("exclusive: one at a time per state and key, in order; a failure does not block the next", async () => {
  const s = memoryState();
  const order = [];
  const slow = (name, ms, fail = false) => exclusive(s, "k", async () => {
    order.push(`${name}+`);
    await new Promise((r) => setTimeout(r, ms));
    order.push(`${name}-`);
    if (fail) throw new Error(name);
  });
  await Promise.allSettled([slow("a", 20, true), slow("b", 1), slow("c", 1)]);
  assert.deepEqual(order, ["a+", "a-", "b+", "b-", "c+", "c-"]);
});

test("closeIfDue: at most once per interval for one state, whatever the number of callers", async () => {
  const s = memoryState();
  let t = 0;
  let runs = 0;
  const due = () => closeIfDue({ state: s, now: () => t, log: () => {}, run: async () => runs++ });
  for (let i = 0; i < 5; i++) await (await due());
  assert.equal(runs, 1);
  t = 119_999;
  assert.equal(await due(), null);
  t = 120_000;
  await (await due());
  assert.equal(runs, 2);
  const logs = [];
  const failing = memoryState();
  await (await closeIfDue({ state: failing, now: () => 0, log: (l) => logs.push(l), run: async () => { throw new Error("rpc down"); } }));
  assert.match(logs[0], /auto-close failed: rpc down/);
});

test("POST /api/cosign starts the record clean-up at most once per 2 minutes (waitUntil keeps it alive on serverless)", async () => {
  const relayer = Keypair.generate();
  const methods = [];
  const kept = [];
  let t = 1_000_000;
  const env = testEnv({
    relayer,
    now: () => t,
    waitUntil: (p) => kept.push(p),
    fetch: async (url, init) => {
      const b = JSON.parse(init.body);
      methods.push(b.method);
      if (b.method === "getSlot") return reply(b.id, 5);
      if (b.method === "getProgramAccounts") return reply(b.id, []);
      return reply(b.id, DEVNET_GENESIS_HASH);
    },
  });
  const record = () => {
    const refKey = Keypair.generate();
    const tx = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: Keypair.generate().publicKey.toBase58() });
    tx.partialSign(refKey);
    return { transaction: base64Encode(Uint8Array.from(tx.serialize({ requireAllSignatures: false }))) };
  };
  for (let i = 0; i < 3; i++) assert.equal((await postTo(env, "/api/cosign", record())).status, 200);
  await Promise.all(kept);
  assert.equal(kept.length, 3, "every co-sign hands its (possibly empty) background work to waitUntil");
  assert.equal(methods.filter((m) => m === "getProgramAccounts").length, 1);
  t += 121_000;
  assert.equal((await postTo(env, "/api/cosign", record())).status, 200);
  await Promise.all(kept);
  assert.equal(methods.filter((m) => m === "getProgramAccounts").length, 2);
});

test("cosignBytes checks the signer's work: a signer that does not sign, or changes the message, is refused", async () => {
  const relayer = Keypair.generate();
  const refKey = Keypair.generate();
  const tx = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: Keypair.generate().publicKey.toBase58() });
  tx.partialSign(refKey);
  const bytes = Uint8Array.from(tx.serialize({ requireAllSignatures: false }));
  const lazy = { publicKey: relayer.publicKey, sign() {} };
  assert.match((await cosignBytes(bytes, lazy)).reason, /signature is missing or does not verify/);
  const meddling = { publicKey: relayer.publicKey, sign(t) { t.recentBlockhash = Keypair.generate().publicKey.toBase58(); } };
  assert.match((await cosignBytes(bytes, meddling)).reason, /message changed/);
  const good = await cosignBytes(bytes, keypairSigner(relayer));
  assert.equal(Transaction.from(good.transaction).verifySignatures(true), true);
  assert.deepEqual(base64Decode(base64Encode(good.transaction)), good.transaction);
});

test("serviceEnvFromVars: defaults, a prefix, and errors that never quote the RPC URL", () => {
  const deps = { relayer: keypairSigner(Keypair.generate()), state: memoryState() };
  const d = serviceEnvFromVars({}, deps);
  assert.equal(d.network, "devnet");
  assert.equal(d.rpcUrl, "https://api.devnet.solana.com/");
  assert.equal(d.limits.maxAmountLamports, 10_000_000_000n);
  assert.equal(d.coingeckoApiKey, undefined);
  // The default prior is the table built from CoinGecko trade rows; the three built from decoded blocks stay selectable.
  assert.equal(d.ladderPrior, "CG1");
  for (const name of ["CG1", "W1", "W2", "W3"]) {
    assert.equal(serviceEnvFromVars({ LADDER_PRIOR: name }, deps).ladderPrior, name);
    checkPrior(PRIORS[name], [3, 7, 11]);
  }
  assert.equal(Object.keys(PRIORS.CG1.entries).length, 26);
  assert.match(PRIORS.CG1.trainedOn, /CoinGecko/);
  const p = serviceEnvFromVars({ RUNG_NETWORK: "mainnet", RUNG_RPC_URL: "https://rpc.example/?k=SECRETKEY99", RUNG_COINGECKO_API_KEY: "cg-123456789", RUNG_COSIGN_RATE: "2/60", RUNG_ALLOWED_ORIGINS: "https://a.example, https://b.example", NETWORK: "devnet" }, { ...deps, prefix: "RUNG_" });
  assert.equal(p.network, "mainnet");
  assert.equal(p.coingeckoApiKey, "cg-123456789");
  assert.deepEqual(p.limits.cosign, [{ max: 2, windowMs: 60_000 }]);
  assert.deepEqual(p.allowedOrigins, ["https://a.example", "https://b.example"]);
  assert.throws(() => serviceEnvFromVars({ NETWORK: "mainnet", RPC_URL: "http://rpc.example/?k=SECRETKEY99" }, deps), (e) => /RPC_URL must be https/.test(e.message) && !e.message.includes("SECRETKEY99"));
  assert.throws(() => serviceEnvFromVars({ RPC_URL: "https://mainnet.example/?k=SECRETKEY99" }, deps), (e) => /names mainnet/.test(e.message) && !e.message.includes("SECRETKEY99"));
  assert.throws(() => serviceEnvFromVars({ LADDER_PRIOR: "W9" }, deps), /LADDER_PRIOR/);
  assert.throws(() => serviceEnvFromVars({ CG_MAX_CALLS_TOTAL: "-1" }, deps), /CG_MAX_CALLS_TOTAL/);
});

test("scrub removes the RPC URL, its key-like pieces and the CoinGecko key from any text", () => {
  const env = { rpcUrl: "https://rpc.example/v1/LONGPATHPIECE99?api-key=SECRETKEY99", coingeckoApiKey: "cg-key-ABCDEFG" };
  const out = scrub(`failed at https://rpc.example/v1/LONGPATHPIECE99?api-key=SECRETKEY99, piece LONGPATHPIECE99, key SECRETKEY99, cg cg-key-ABCDEFG`, env);
  for (const s of ["LONGPATHPIECE99", "SECRETKEY99", "cg-key-ABCDEFG"]) assert.ok(!out.includes(s), out);
});
