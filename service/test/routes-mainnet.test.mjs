// Mainnet mode: the startup checks (prepareServer) and the routes (handle), driven in-process with an in-memory
// relayer, a fake RPC and a fake Jito behind one fake fetch. No network. The RPC URL carries a marker; no response
// body and no log line may contain it (or its key).
// Ported from the direct-screen prototype's mainnet-server test. Changes: one RPC_URL variable (was
// MAINNET_RPC_URL / DEVNET_RPC_URL); the proxy is /api/rpc; /api/config has two more fields (programId, dataSource)
// and exists on devnet too; /api/close-records exists on devnet too; the startup also prints the relayer's balance
// on devnet; the server's banner line moved to server.mjs; MAX_AMOUNT_LAMPORTS is set to the prototype's 0.01 SOL
// here so the cap assertions keep their numbers (the default is now 10 SOL).
import { test, before } from "node:test";
import assert from "node:assert/strict";

import {
  DIRECT_IX,
  JITO_TIP_FLOOR_URL,
  Keypair,
  REFERENCE_RECORD_DISCRIMINATOR,
  RUNG_PROGRAM_ID,
  SystemProgram,
  Transaction,
  base64Decode,
  base64Encode,
  buildRecordTransaction,
  computeUnitLimitIx,
  jitoTipIx,
  setLevelIx,
  toBuffer,
} from "@rung/client";
import { AUTO_CLOSE_INTERVAL_MS, closeRecordsNow, handle, keypairSigner, memoryState, startAutoClose } from "../src/index.ts";
import { prepareServer } from "../src/node.ts";
import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH } from "../src/rpc.ts";

const KEY = "MARKERKEYq8Zr2WvX7";
const RPC_URL = `https://rpc.mainnet.example/v1/?api-key=${KEY}`;
const relayer = Keypair.generate();
const user = Keypair.generate();
const tipAccount = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();
const raw = (tx) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
const TransactionInstruction = setLevelIx({ refKey: user.publicKey, payer: relayer.publicKey, newLevel: 1 }).constructor;
const loadRelayer = () => ({ signer: keypairSigner(relayer), ephemeral: false, source: "test" });

/** Everything the fake world saw, and every log line. */
const seen = { rpc: [], jito: [], logs: [], other: [] };
const chainState = { slot: 50_000, genesis: MAINNET_GENESIS_HASH, accounts: [] };

/** A ReferenceRecord account's data. */
function recordData({ slot, levelSlot = slot, payer = relayer.publicKey }) {
  const d = new Uint8Array(107);
  const v = new DataView(d.buffer);
  d.set(REFERENCE_RECORD_DISCRIMINATOR, 0);
  d.set(Keypair.generate().publicKey.toBytes(), 8);
  v.setBigUint64(57, BigInt(slot), true);
  v.setBigUint64(66, BigInt(levelSlot), true);
  d.set(payer.toBytes(), 74);
  return d;
}

const reply = (id, result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
/** The fake RPC echoes its own URL and key in errors, like some providers do. */
function fakeRpc(req) {
  seen.rpc.push(req);
  const { id, method, params } = req;
  switch (method) {
    case "getGenesisHash":
      return reply(id, chainState.genesis);
    case "getBalance":
      return reply(id, { context: { slot: chainState.slot }, value: 500_000 });
    case "getMinimumBalanceForRentExemption":
      return reply(id, 1_635_600);
    case "getSlot":
      return reply(id, chainState.slot);
    case "getLatestBlockhash":
      return reply(id, { context: { slot: chainState.slot }, value: { blockhash, lastValidBlockHeight: 900 } });
    case "getProgramAccounts":
      return reply(id, chainState.accounts.map((a) => ({ pubkey: a.pubkey.toBase58(), account: { data: [base64Encode(a.data), "base64"], owner: RUNG_PROGRAM_ID.toBase58(), lamports: 1_635_600, executable: false, rentEpoch: 0 } })));
    case "sendTransaction":
      return reply(id, `sig${seen.rpc.length}`);
    case "simulateTransaction":
      return reply(id, { context: { slot: 1 }, value: { err: null, logs: [] } });
    default:
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: `invalid api key ${KEY} for ${RPC_URL} (${params?.length})` } }), { status: 401 });
  }
}

async function fakeFetch(url, init = {}) {
  const u = String(url);
  if (u === RPC_URL) return fakeRpc(JSON.parse(init.body));
  if (u === JITO_TIP_FLOOR_URL) {
    seen.other.push(u);
    return new Response(JSON.stringify([{ landed_tips_50th_percentile: 0.000012 }]));
  }
  if (/^https:\/\/[a-z]+\.mainnet\.block-engine\.jito\.wtf\/api\/v1\//.test(u)) {
    const body = JSON.parse(init.body);
    seen.jito.push({ url: u, body });
    if (body.method === "getTipAccounts") return reply(body.id, [tipAccount.toBase58()]);
    return reply(body.id, "bundle-id-1");
  }
  seen.other.push(u);
  throw new Error(`unexpected fetch ${u}`);
}

const BASE = "http://127.0.0.1:5190";
let prepared;
let env;
let clock = 1_000_000;
/** Background work (the co-sign's record clean-up) is awaited before a request's answer is used. */
const pending = [];

before(async () => {
  prepared = await prepareServer({
    vars: { NETWORK: "mainnet", RPC_URL, JITO_REGION: "all", MAX_AMOUNT_LAMPORTS: "10000000" },
    deps: { state: memoryState(), fetch: fakeFetch, log: (line) => seen.logs.push(line), now: () => clock, waitUntil: (p) => pending.push(p) },
    loadRelayer,
  });
  env = prepared.env;
});

const settle = async (response) => {
  while (pending.length) await pending.shift();
  return response;
};
const post = async (p, body, headers = {}) =>
  settle(await handle(new Request(`${BASE}${p}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), env));
const get = async (p) => settle(await handle(new Request(`${BASE}${p}`), env));
const bodies = [];
/** Every response body read through here is kept for the marker check. */
async function read(res) {
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

function recordTx() {
  const refKey = Keypair.generate();
  const tx = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: blockhash });
  tx.partialSign(refKey);
  return { tx, refKey };
}
function fakeBuy(amount = 10_000_000n, tip = 10_000n) {
  const data = new Uint8Array(8 + 1 + 8 + 100);
  data.set(DIRECT_IX.buyDirect, 0);
  new DataView(data.buffer).setBigUint64(9, amount, true);
  const ix = new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: user.publicKey, isSigner: true, isWritable: true }], data: toBuffer(data) });
  const tx = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(computeUnitLimitIx(200_000), ix, jitoTipIx(user.publicKey, tipAccount, tip));
  tx.sign(user);
  return tx;
}

// --- startup -------------------------------------------------------------------------------------

test("startup (mainnet): genesis checked, relayer address and balance printed, low balance warned, Jito tip accounts and default tip read", () => {
  assert.equal(prepared.network, "mainnet");
  assert.ok(seen.rpc.some((r) => r.method === "getGenesisHash"));
  const text = seen.logs.join("\n");
  assert.match(text, /MAINNET confirmed/);
  assert.match(text, new RegExp(`relayer: ${relayer.publicKey.toBase58()}`));
  assert.match(text, /balance 500000 lamports/);
  assert.match(text, /WARNING: the relayer cannot pay for one record/);
  assert.match(text, /1 Jito tip accounts/);
  assert.match(text, /default tip 12000 lamports/, "the older flow's choice: the median landed tip (0.000012 SOL)");
});

test("startup refuses the other cluster in both modes, and refuses a mainnet RPC on this machine", async () => {
  const quiet = { state: memoryState(), log: () => {}, now: () => 0 };
  chainState.genesis = DEVNET_GENESIS_HASH;
  await assert.rejects(() => prepareServer({ vars: { NETWORK: "mainnet", RPC_URL }, deps: { ...quiet, fetch: fakeFetch }, loadRelayer }), (e) => /not mainnet/.test(e.message) && !e.message.includes(KEY));
  chainState.genesis = MAINNET_GENESIS_HASH;
  // Devnet mode, with a devnet-looking URL that answers mainnet's genesis hash.
  const devnetUrl = "https://devnet-rpc.example/";
  const asMainnet = async (url, init) => (String(url) === devnetUrl ? reply(JSON.parse(init.body).id, MAINNET_GENESIS_HASH) : fakeFetch(url, init));
  await assert.rejects(() => prepareServer({ vars: { RPC_URL: devnetUrl }, deps: { ...quiet, fetch: asMainnet }, loadRelayer }), /not devnet/);
  await assert.rejects(() => prepareServer({ vars: { NETWORK: "mainnet", RPC_URL: "https://127.0.0.1:8899" }, deps: { ...quiet, fetch: fakeFetch }, loadRelayer }), /this machine/);
  await assert.rejects(() => prepareServer({ vars: { NETWORK: "mainnet" }, deps: { ...quiet, fetch: fakeFetch }, loadRelayer }), /RPC_URL is not set/);
  await assert.rejects(() => prepareServer({ vars: { NETWORK: "main" }, deps: { ...quiet, fetch: fakeFetch }, loadRelayer }), /NETWORK/);
});

// --- routes --------------------------------------------------------------------------------------

test("GET /api/config: mainnet, the caps, the tip accounts; no URL", async () => {
  const r = await read(await get("/api/config"));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {
    network: "mainnet",
    programId: RUNG_PROGRAM_ID.toBase58(),
    maxAmountLamports: "10000000",
    minTipLamports: "1000",
    maxTipLamports: "100000",
    defaultTipLamports: "12000",
    tipAccounts: [tipAccount.toBase58()],
    buyEnabled: true,
    relayer: relayer.publicKey.toBase58(),
    relayerTipMaxLamports: "5000",
    relayerTipDefaultLamports: "1000",
    dataSource: "CoinGecko onchain API",
    rpcFallback: "none",
  });
});

function tippedRecord(lamports = 1_000n, to = tipAccount) {
  const refKey = Keypair.generate();
  const tx = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: blockhash, tip: { account: to, lamports } });
  tx.partialSign(refKey);
  return { tx, refKey };
}

test("the relayer's tip (mainnet): /api/cosign and /api/relay accept it to a known Jito tip account within the cap; refuse it above the cap or elsewhere", async () => {
  clock += 61_000;
  const { tx, refKey } = tippedRecord();
  const co = await read(await post("/api/cosign", { transaction: base64Encode(raw(tx)) }));
  assert.equal(co.status, 200, co.text);
  assert.ok(seen.logs.some((l) => l.includes(`record_reference ref ${refKey.publicKey.toBase58()}; tip 1000`)));
  const n = seen.rpc.length;
  const sent = await read(await post("/api/relay", { transaction: co.json.transaction }));
  assert.equal(sent.status, 200, sent.text);
  assert.equal(seen.rpc[n].method, "sendTransaction");
  const over = await read(await post("/api/cosign", { transaction: base64Encode(raw(tippedRecord(5_001n).tx)) }));
  assert.equal(over.status, 400);
  assert.match(over.json.error, /above the relayer tip cap of 5000/);
  const elsewhere = await read(await post("/api/cosign", { transaction: base64Encode(raw(tippedRecord(1_000n, user.publicKey).tx)) }));
  assert.equal(elsewhere.status, 400);
  assert.match(elsewhere.json.error, /not one of Jito's tip accounts/);
});

test("POST /api/jito: a relayed transaction with the relayer's tip goes as a bundle of one (logged as relayed); a pair [set_level, buy] is refused unforwarded", async () => {
  clock += 61_000;
  const { tx, refKey } = tippedRecord();
  const co = await read(await post("/api/cosign", { transaction: base64Encode(raw(tx)) }));
  assert.equal(co.status, 200, co.text);
  const n = seen.jito.length;
  const before = seen.logs.length;
  clock += 2_000;
  const ok = await read(await post("/api/jito", { jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[co.json.transaction], { encoding: "base64" }] }));
  assert.equal(ok.status, 200, ok.text);
  assert.equal(seen.jito.length - n, 1);
  const line = seen.logs.slice(before).find((l) => /jito sendBundle/.test(l));
  assert.match(line, new RegExp(`relayed record_reference ref ${refKey.publicKey.toBase58()}; tip 1000`));
  // The old raise pair: Jito would refuse it (the buy's jitodontfront is not at index 0); never forwarded.
  const level = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1 }));
  level.partialSign(refKey);
  level.partialSign(relayer);
  clock += 2_000;
  const pair = await read(await post("/api/jito", { jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[base64Encode(raw(level)), base64Encode(raw(fakeBuy()))], { encoding: "base64" }] }));
  assert.equal(pair.status, 400);
  assert.match(pair.json.error.message, /one transaction/);
  assert.equal(seen.jito.length - n, 1);
});

test("startup (mainnet): RELAYER_TIP_MAX_LAMPORTS sets the relayer tip cap (default 5,000) and is logged", async () => {
  assert.match(seen.logs.join("\n"), /relayer tip at most 5000 lamports/);
  const logs = [];
  const p = await prepareServer({ vars: { NETWORK: "mainnet", RPC_URL, RELAYER_TIP_MAX_LAMPORTS: "3000" }, deps: { state: memoryState(), fetch: fakeFetch, log: (l) => logs.push(l), now: () => 0 }, loadRelayer });
  assert.match(logs.join("\n"), /relayer tip at most 3000 lamports/);
  assert.equal(p.env.limits.relayerTipMaxLamports, 3000n);
  await assert.rejects(() => prepareServer({ vars: { NETWORK: "mainnet", RPC_URL, RELAYER_TIP_MAX_LAMPORTS: "abc" }, deps: { state: memoryState(), fetch: fakeFetch, log: () => {}, now: () => 0 }, loadRelayer }), /RELAYER_TIP_MAX_LAMPORTS/);
});

test("auto-close (mainnet): every 2 minutes the server closes the relayer's expired records by itself, one log line per closed record; the button still works", async () => {
  const old = { pubkey: Keypair.generate().publicKey, data: recordData({ slot: chainState.slot - 400 }) };
  const old2 = { pubkey: Keypair.generate().publicKey, data: recordData({ slot: chainState.slot - 500 }) };
  chainState.accounts = [old, old2];
  let tick;
  let every;
  const logs = [];
  const stop = startAutoClose({
    closeExpired: (how) => closeRecordsNow(env, how),
    log: (l) => logs.push(l),
    setIntervalFn: (fn, ms) => {
      tick = fn;
      every = ms;
      return { unref() {} };
    },
    clearIntervalFn: () => {},
  });
  assert.equal(every, 120_000);
  assert.equal(AUTO_CLOSE_INTERVAL_MS, 120_000);
  const n = seen.rpc.length;
  const before = seen.logs.length;
  await tick();
  const sends = seen.rpc.slice(n).filter((q) => q.method === "sendTransaction");
  assert.equal(sends.length, 1, "both in one close transaction");
  const lines = seen.logs.slice(before).filter((l) => /close: reference/.test(l));
  assert.equal(lines.length, 2, "one line per closed record");
  assert.ok(lines.some((l) => l.includes(old.pubkey.toBase58()) && /\(auto\)/.test(l)));
  assert.ok(lines.some((l) => l.includes(old2.pubkey.toBase58())));
  // Nothing to close: silent. A failure: one line.
  chainState.accounts = [];
  const quiet = seen.logs.length;
  await tick();
  assert.equal(seen.logs.length, quiet);
  const failing = startAutoClose({
    closeExpired: async () => {
      throw new Error("rpc down");
    },
    log: (l) => logs.push(l),
    setIntervalFn: (fn) => ((tick = fn), { unref() {} }),
    clearIntervalFn: () => {},
  });
  await tick();
  assert.match(logs.at(-1), /auto-close failed: rpc down/);
  stop();
  failing();
  // The manual button is still there.
  clock += 61_000;
  assert.equal((await read(await post("/api/close-records", {}))).status, 200);
});

test("auto-close (devnet): the devnet backend closes its relayer's expired records too", async () => {
  const devnetUrl = "https://api.devnet.solana.com/";
  const methods = [];
  const old = { pubkey: Keypair.generate().publicKey, data: recordData({ slot: 10_000 - 400 }) };
  const devFetch = async (url, init) => {
    const b = JSON.parse(init.body);
    methods.push(b.method);
    if (b.method === "getGenesisHash") return reply(b.id, DEVNET_GENESIS_HASH);
    if (b.method === "getSlot") return reply(b.id, 10_000);
    if (b.method === "getBalance") return reply(b.id, { context: { slot: 1 }, value: 5_000_000_000 });
    if (b.method === "getMinimumBalanceForRentExemption") return reply(b.id, 1_635_600);
    if (b.method === "getLatestBlockhash") return reply(b.id, { context: { slot: 1 }, value: { blockhash, lastValidBlockHeight: 900 } });
    if (b.method === "getProgramAccounts") return reply(b.id, [{ pubkey: old.pubkey.toBase58(), account: { data: [base64Encode(old.data), "base64"], owner: RUNG_PROGRAM_ID.toBase58(), lamports: 1, executable: false, rentEpoch: 0 } }]);
    return reply(b.id, "devsig");
  };
  const logs = [];
  const p = await prepareServer({ vars: { RPC_URL: devnetUrl }, deps: { state: memoryState(), fetch: devFetch, log: (l) => logs.push(l) }, loadRelayer });
  let tick;
  const stop = startAutoClose({ closeExpired: (how) => closeRecordsNow(p.env, how), log: (l) => logs.push(l), setIntervalFn: (fn) => ((tick = fn), { unref() {} }), clearIntervalFn: () => {} });
  await tick();
  stop();
  assert.ok(methods.includes("sendTransaction"));
  assert.ok(logs.some((l) => /close: reference/.test(l) && l.includes(old.pubkey.toBase58())));
});

test("POST /api/rpc (mainnet): reads and simulations are forwarded; sendTransaction and others are refused unforwarded", async () => {
  const n = seen.rpc.length;
  assert.equal((await read(await post("/api/rpc", { jsonrpc: "2.0", id: 1, method: "getSlot" }))).status, 200);
  assert.equal((await read(await post("/api/rpc", { jsonrpc: "2.0", id: 2, method: "simulateTransaction", params: ["AA", { encoding: "base64", sigVerify: false }] }))).status, 200);
  for (const method of ["sendTransaction", "requestAirdrop", "getProgramAccounts"]) {
    const r = await read(await post("/api/rpc", { jsonrpc: "2.0", id: 3, method, params: [] }));
    assert.equal(r.status, 400, method);
  }
  const batch = await read(await post("/api/rpc", [{ jsonrpc: "2.0", id: 1, method: "getSlot" }, { jsonrpc: "2.0", id: 2, method: "sendTransaction", params: [] }]));
  assert.equal(batch.status, 400);
  assert.equal(seen.rpc.length - n, 2);
});

test("POST /api/cosign (mainnet): co-signs, logs time + instruction + ref key, and rate-limits at 6 per minute", async () => {
  clock += 61_000;
  const before = seen.logs.length;
  const first = recordTx();
  const ok = await read(await post("/api/cosign", { transaction: base64Encode(raw(first.tx)) }));
  assert.equal(ok.status, 200);
  const line = seen.logs.slice(before).find((l) => /cosign ok/.test(l));
  assert.match(line, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z cosign ok: record_reference ref /);
  assert.ok(line.includes(first.refKey.publicKey.toBase58()));
  for (let i = 0; i < 5; i++) assert.equal((await read(await post("/api/cosign", { transaction: base64Encode(raw(recordTx().tx)) }))).status, 200);
  const limited = await read(await post("/api/cosign", { transaction: base64Encode(raw(recordTx().tx)) }));
  assert.equal(limited.status, 429);
  assert.match(limited.json.error, /6 per 60 s/);
  // A refused transaction is still refused by the rules (and not counted).
  clock += 61_000;
  const transfer = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: user.publicKey, lamports: 5 }));
  assert.equal((await read(await post("/api/cosign", { transaction: base64Encode(raw(transfer)) }))).status, 400);
  assert.equal((await read(await post("/api/cosign", { transaction: base64Encode(raw(recordTx().tx)) }))).status, 200);
});

test("POST /api/relay: sends only fully signed transactions that pass the cosign rules; never an arbitrary one", async () => {
  clock += 61_000;
  const { tx } = recordTx();
  const co = await read(await post("/api/cosign", { transaction: base64Encode(raw(tx)) }));
  const n = seen.rpc.length;
  const sent = await read(await post("/api/relay", { transaction: co.json.transaction }));
  assert.equal(sent.status, 200, sent.text);
  assert.match(sent.json.signature, /^sig/);
  const req = seen.rpc[n];
  assert.equal(req.method, "sendTransaction");
  assert.equal(req.params[0], co.json.transaction);
  assert.equal(req.params[1].encoding, "base64");
  // Not co-signed yet (the relayer's signature is missing): refused.
  const unsigned = recordTx();
  assert.equal((await read(await post("/api/relay", { transaction: base64Encode(raw(unsigned.tx)) }))).status, 400);
  // A transfer fully signed by the relayer itself: refused by the rules, not sent.
  const transfer = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: user.publicKey, lamports: 5 }));
  transfer.sign(relayer);
  const refused = await read(await post("/api/relay", { transaction: base64Encode(raw(transfer)) }));
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /not allowed/);
  // The user's buy cannot go through the relay path either.
  assert.equal((await read(await post("/api/relay", { transaction: base64Encode(raw(fakeBuy())) }))).status, 400);
  assert.equal(seen.rpc.length - n, 1, "only the co-signed record reached the RPC");
});

test("POST /api/jito: forwards allowed methods to Jito only; checks the bundle's caps before forwarding", async () => {
  const n = seen.jito.length;
  clock += 2_000;
  const ok = await read(await post("/api/jito", { jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[base64Encode(raw(fakeBuy()))], { encoding: "base64" }] }));
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.result, "bundle-id-1");
  assert.equal(seen.jito[n].body.method, "sendBundle");
  assert.match(seen.jito[n].url, /^https:\/\/(frankfurt|amsterdam|london|dublin)\.mainnet\.block-engine\.jito\.wtf\/api\/v1\/bundles$/);
  clock += 2_000;
  const big = await read(await post("/api/jito", { jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[base64Encode(raw(fakeBuy(10_000_001n)))], { encoding: "base64" }] }));
  assert.equal(big.status, 400);
  assert.match(big.json.error.message, /above the cap/);
  const tip = await read(await post("/api/jito", { jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[base64Encode(raw(fakeBuy(1_000_000n, 100_001n)))], { encoding: "base64" }] }));
  assert.equal(tip.status, 400);
  const st = await read(await post("/api/jito", { jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [base64Encode(raw(fakeBuy())), { encoding: "base64" }] }));
  assert.equal(st.status, 400);
  assert.match(st.json.error.message, /not forwarded/);
  assert.equal(seen.jito.length - n, 1, "only the one good bundle reached Jito");
  clock += 2_000;
  assert.equal((await read(await post("/api/jito", { jsonrpc: "2.0", id: 2, method: "getBundleStatuses", params: [["bundle-id-1"]] }))).status, 200);
  assert.equal((await read(await post("/api/jito", { jsonrpc: "2.0", id: 2, method: "getBundleStatuses", params: [["x"]] }, { origin: "https://evil.example" }))).status, 403);
});

test("POST /api/close-records: closes only the relayer's expired records, through the cosign rules, and reports the rest", async () => {
  clock += 61_000;
  const old = { pubkey: Keypair.generate().publicKey, data: recordData({ slot: chainState.slot - 400 }) };
  const young = { pubkey: Keypair.generate().publicKey, data: recordData({ slot: chainState.slot - 100 }) };
  const foreign = { pubkey: Keypair.generate().publicKey, data: recordData({ slot: chainState.slot - 400, payer: user.publicKey }) };
  chainState.accounts = [old, young, foreign];
  const n = seen.rpc.length;
  const r = await read(await post("/api/close-records", {}));
  assert.equal(r.status, 200, r.text);
  const gpa = seen.rpc.slice(n).find((q) => q.method === "getProgramAccounts");
  assert.equal(gpa.params[0], RUNG_PROGRAM_ID.toBase58());
  assert.ok(gpa.params[1].filters.some((f) => f.memcmp?.offset === 74 && f.memcmp.bytes === relayer.publicKey.toBase58()), "asks only for the relayer's records");
  const sends = seen.rpc.slice(n).filter((q) => q.method === "sendTransaction");
  assert.equal(sends.length, 1);
  const tx = Transaction.from(base64Decode(sends[0].params[0]));
  assert.equal(tx.verifySignatures(true), true);
  assert.ok(tx.feePayer.equals(relayer.publicKey));
  assert.equal(tx.instructions.length, 1);
  assert.deepEqual([...tx.instructions[0].data], [...DIRECT_IX.closeReference]);
  assert.ok(tx.instructions[0].keys[0].pubkey.equals(old.pubkey));
  assert.deepEqual(r.json.closed.map((c) => c.reference), [old.pubkey.toBase58()]);
  assert.deepEqual(r.json.waiting.map((c) => c.reference), [young.pubkey.toBase58()]);
  assert.equal(r.json.waiting[0].closableAtSlot, String(chainState.slot - 100 + 332));
  chainState.accounts = [];
});

test("GET /api/relayer still answers in mainnet mode", async () => {
  const r = await read(await get("/api/relayer"));
  assert.equal(r.json.publicKey, relayer.publicKey.toBase58());
});

test("a devnet backend has no Jito and no relay route, still forwards sendTransaction, and has config and close-records", async () => {
  const devnetUrl = "https://api.devnet.solana.com/";
  const forwarded = [];
  const devFetch = async (url, init) => {
    const b = JSON.parse(init.body);
    forwarded.push(b.method);
    if (b.method === "getBalance") return reply(b.id, { context: { slot: 1 }, value: 5_000_000_000 });
    if (b.method === "getMinimumBalanceForRentExemption") return reply(b.id, 1_635_600);
    if (b.method === "getSlot") return reply(b.id, 7);
    if (b.method === "getProgramAccounts") return reply(b.id, []);
    return reply(b.id, b.method === "getGenesisHash" ? DEVNET_GENESIS_HASH : "sig");
  };
  const p = await prepareServer({ vars: {}, deps: { state: memoryState(), fetch: devFetch, log: () => {} }, loadRelayer });
  assert.equal(p.network, "devnet");
  const at = (x) => `${BASE}${x}`;
  const postTo = (x, body) => handle(new Request(at(x), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), p.env);
  const startup = forwarded.length;
  assert.equal(forwarded[0], "getGenesisHash");
  const config = await (await handle(new Request(at("/api/config")), p.env)).json();
  assert.equal(config.network, "devnet");
  assert.equal((await postTo("/api/jito", { jsonrpc: "2.0", id: 1, method: "getTipAccounts", params: [] })).status, 404);
  assert.equal((await postTo("/api/relay", { transaction: "AAAA" })).status, 404);
  assert.equal((await postTo("/api/rpc", { jsonrpc: "2.0", id: 1, method: "sendTransaction", params: ["AA"] })).status, 200);
  assert.deepEqual(forwarded.slice(startup), ["sendTransaction"]);
  const closed = await postTo("/api/close-records", {});
  assert.equal(closed.status, 200);
  assert.deepEqual((await closed.json()).closed, []);
});

test("the RPC URL and its key appear in no response body and no log line", async () => {
  // Make the RPC fail with an echo of its URL through the proxy, too.
  bodies.push((await read(await post("/api/rpc", { jsonrpc: "2.0", id: 9, method: "getAccountInfo", params: ["x"] }))).text);
  assert.ok(bodies.length > 10);
  for (const b of bodies) {
    assert.ok(!b.includes(KEY), `a response carries the key: ${b}`);
    assert.ok(!b.includes("rpc.mainnet.example/v1"), `a response carries the URL: ${b}`);
  }
  for (const l of seen.logs) {
    assert.ok(!l.includes(KEY) && !l.includes("rpc.mainnet.example"), `a log line carries the URL: ${l}`);
  }
});
