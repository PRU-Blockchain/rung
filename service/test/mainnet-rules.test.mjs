// Mainnet mode's rules (src/mainnet.ts, src/rpc.ts, the rate limiter of src/state.ts). Keys in memory, no network.
// Ported from the direct-screen prototype. Changes: the rate limiter keeps its hits in the service's state and is
// async; the default amount cap is 10 SOL (the owner's decision of 11 Dec 2026; the prototype's 0.01 SOL was for testing); the prototype's fixed
// mainnet port (5181) is gone (server.mjs takes PORT, default 5190).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DIRECT_IX,
  JITO_HOSTS,
  LIGHTHOUSE,
  Keypair,
  PublicKey,
  REFERENCE_LIFETIME_SLOTS,
  REFERENCE_RECORD_DISCRIMINATOR,
  RUNG_PROGRAM_ID,
  SystemProgram,
  Transaction,
  base64Encode,
  buildRecordTransaction,
  buildSetLevelTransaction,
  computeUnitLimitIx,
  computeUnitPriceIx,
  jitoTipIx,
  setLevelIx,
  toBuffer,
} from "@rung/client";
import {
  COSIGN_LIMITS,
  DEFAULT_MAX_AMOUNT_LAMPORTS,
  JITO_METHODS,
  TIP_HARD_MAX_LAMPORTS,
  buildCloseTransactions,
  checkAmountLamports,
  checkBundle,
  checkJitoRequest,
  describeCosigned,
  jitoHostsFor,
  makeJitoForwarder,
  maxAmountFrom,
  parseRelayerTip,
  parseTip,
  RELAYER_TIP_DEFAULT_LAMPORTS,
  rateWindowsFrom,
  relayerTipMaxFrom,
  selectClosable,
} from "../src/mainnet.ts";
import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH, checkGenesis, checkMainnetRpcUrl, networkOf } from "../src/rpc.ts";
import { memoryState, rateLimiter } from "../src/state.ts";

/** The prototype's limiter shape over the service's state. */
const makeRateLimiter = (windows, now) => rateLimiter(memoryState(), "test", windows, now);
import { DEFAULT_RELAYER_TIP_MAX_LAMPORTS, checkCosign } from "../src/cosign-rules.ts";

const relayer = Keypair.generate();
const user = Keypair.generate();
const blockhash = Keypair.generate().publicKey.toBase58();
const tipAccount = Keypair.generate().publicKey;
const raw = (tx) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
const b64 = (tx) => base64Encode(raw(tx));
// web3.js's TransactionInstruction of the library's copy (index.ts does not re-export the class).
const TransactionInstruction = setLevelIx({ refKey: user.publicKey, payer: relayer.publicKey, newLevel: 1 }).constructor;

// --- network and genesis --------------------------------------------------------------------------

test("networkOf: devnet by default, mainnet only when asked, anything else refused", () => {
  assert.equal(networkOf(undefined), "devnet");
  assert.equal(networkOf(""), "devnet");
  assert.equal(networkOf("devnet"), "devnet");
  assert.equal(networkOf("mainnet"), "mainnet");
  assert.throws(() => networkOf("mainnet-beta"), /NETWORK/);
  assert.throws(() => networkOf("testnet"), /NETWORK/);
});

test("checkGenesis: each mode accepts only its own cluster", () => {
  assert.doesNotThrow(() => checkGenesis("devnet", DEVNET_GENESIS_HASH));
  assert.doesNotThrow(() => checkGenesis("mainnet", MAINNET_GENESIS_HASH));
  assert.throws(() => checkGenesis("devnet", MAINNET_GENESIS_HASH), /not devnet/);
  assert.throws(() => checkGenesis("mainnet", DEVNET_GENESIS_HASH), /not mainnet/);
  assert.throws(() => checkGenesis("mainnet", "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY"), /not mainnet/);
  assert.equal(MAINNET_GENESIS_HASH, "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
});

test("checkMainnetRpcUrl: required, https, not this machine (a fork), not devnet; never echoes the URL", () => {
  const secret = "MARKERKEY0123456789";
  assert.throws(() => checkMainnetRpcUrl(undefined), /RPC_URL is not set/, "the variable is RPC_URL now (one name for both networks)");
  for (const bad of [`http://rpc.example/?api-key=${secret}`, `https://127.0.0.1:8899/${secret}`, `https://localhost/${secret}`, `https://api.devnet.solana.com/?k=${secret}`, `nonsense ${secret}`]) {
    assert.throws(() => checkMainnetRpcUrl(bad), (e) => !e.message.includes(secret));
  }
  assert.equal(checkMainnetRpcUrl(`https://mainnet.helius-rpc.com/?api-key=${secret}`).hostname, "mainnet.helius-rpc.com");
});

// --- amount and tip caps ---------------------------------------------------------------------------

test("maxAmountFrom: default 10 SOL, whole lamports, bounded at 10 SOL", () => {
  assert.equal(DEFAULT_MAX_AMOUNT_LAMPORTS, 10_000_000_000n);
  assert.equal(maxAmountFrom(undefined), 10_000_000_000n);
  assert.equal(maxAmountFrom(""), 10_000_000_000n);
  assert.equal(maxAmountFrom("10000000000"), 10_000_000_000n, "the ceiling itself");
  assert.equal(maxAmountFrom("100000000"), 100_000_000n, "a lower cap (0.1 SOL) is one variable away");
  assert.equal(maxAmountFrom("10000000"), 10_000_000n, "the prototype's 0.01 SOL is still one variable away");
  assert.equal(maxAmountFrom("5000000"), 5_000_000n);
  assert.throws(() => maxAmountFrom("0"), /MAX_AMOUNT_LAMPORTS/);
  assert.throws(() => maxAmountFrom("0.01"), /MAX_AMOUNT_LAMPORTS/);
  assert.throws(() => maxAmountFrom("10000000001"), /MAX_AMOUNT_LAMPORTS/);
});

test("checkAmountLamports refuses more than the cap", () => {
  assert.doesNotThrow(() => checkAmountLamports(10_000_000n, 10_000_000n));
  assert.throws(() => checkAmountLamports(10_000_001n, 10_000_000n), /at most 10000000 lamports/);
});

test("parseTip: whole lamports between Jito's minimum and the page's hard maximum (100,000)", () => {
  assert.equal(TIP_HARD_MAX_LAMPORTS, 100_000n);
  assert.equal(parseTip("10000", 100_000n), 10_000n);
  assert.equal(parseTip(" 1000 ", 100_000n), 1_000n);
  assert.throws(() => parseTip("999", 100_000n), /1000/);
  assert.throws(() => parseTip("100001", 100_000n), /100000/);
  assert.throws(() => parseTip("100001", 500_000n), /100000/, "a configured cap above the hard maximum does not widen it");
  assert.throws(() => parseTip("1e4", 100_000n), /whole/);
  assert.throws(() => parseTip("", 100_000n), /whole/);
});

// --- rate limiter -------------------------------------------------------------------------------------

test("rate limiter: 6 per minute and 60 per hour, sliding", async () => {
  let t = 0;
  const lim = makeRateLimiter(COSIGN_LIMITS, () => t);
  for (let i = 0; i < 6; i++) assert.equal((await lim.take()).ok, true, `take ${i}`);
  const no = await lim.take();
  assert.equal(no.ok, false);
  assert.ok(no.retryAfterMs > 0 && no.retryAfterMs <= 60_000);
  t += 60_001;
  assert.equal((await lim.take()).ok, true, "a minute later the minute window has room again");
  // Fill the hour: 6 per minute for 10 minutes = 60.
  let taken = 7;
  for (let m = 0; m < 12 && taken < 60; m++) {
    t += 60_001;
    for (let i = 0; i < 6 && taken < 60; i++) if ((await lim.take()).ok) taken++;
  }
  assert.equal(taken, 60);
  t += 60_001;
  const hour = await lim.take();
  assert.equal(hour.ok, false, "61st within the hour refused");
  assert.match(hour.limit, /60 per 3600 s/);
  t += 3_600_000;
  assert.equal((await lim.take()).ok, true);
});

test("rate limiter: check does not count, hit does", async () => {
  let t = 0;
  const lim = makeRateLimiter([{ windowMs: 1000, max: 1 }], () => t);
  assert.equal((await lim.check()).ok, true);
  assert.equal((await lim.check()).ok, true);
  await lim.hit();
  assert.equal((await lim.check()).ok, false);
});

test("rate limiter: concurrent takes in one process never pass the limit; two limiters on one state share the count", async () => {
  const state = memoryState();
  const a = rateLimiter(state, "shared", [{ windowMs: 60_000, max: 6 }], () => 0);
  const b = rateLimiter(state, "shared", [{ windowMs: 60_000, max: 6 }], () => 0);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).take()));
  assert.equal(results.filter((r) => r.ok).length, 6);
});

test("rateWindowsFrom: the rate-limit variables, max/seconds pairs", () => {
  assert.deepEqual(rateWindowsFrom(undefined, COSIGN_LIMITS, "COSIGN_RATE"), COSIGN_LIMITS);
  assert.deepEqual(rateWindowsFrom("6/60, 60/3600", [], "COSIGN_RATE"), [
    { max: 6, windowMs: 60_000 },
    { max: 60, windowMs: 3_600_000 },
  ]);
  assert.throws(() => rateWindowsFrom("6 per minute", [], "COSIGN_RATE"), /COSIGN_RATE/);
  assert.throws(() => rateWindowsFrom("0/60", [], "COSIGN_RATE"), /COSIGN_RATE/);
});

// --- the Jito route -----------------------------------------------------------------------------------

test("checkJitoRequest: only sendBundle, getBundleStatuses, getInflightBundleStatuses, getTipAccounts; no batch", () => {
  assert.deepEqual([...JITO_METHODS.keys()].sort(), ["getBundleStatuses", "getInflightBundleStatuses", "getTipAccounts", "sendBundle"]);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "getTipAccounts", params: [] }).ok, true);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "getBundleStatuses", params: [["abc"]] }).ok, true);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "getInflightBundleStatuses", params: [["abc"]] }).ok, true);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [["AAAA"], { encoding: "base64" }] }).ok, true);
  for (const method of ["sendTransaction", "simulateBundle", "getBalance", "requestAirdrop"]) {
    assert.match(checkJitoRequest({ jsonrpc: "2.0", id: 1, method, params: [] }).reason, /not forwarded/);
  }
  assert.equal(checkJitoRequest([{ jsonrpc: "2.0", id: 1, method: "getTipAccounts", params: [] }]).ok, false, "no batches");
  assert.equal(checkJitoRequest({ method: "getTipAccounts" }).ok, false);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [["AAAA"]] }).ok, false, "encoding must be base64");
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[], { encoding: "base64" }] }).ok, false);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [Array(6).fill("AAAA"), { encoding: "base64" }] }).ok, false);
  assert.equal(checkJitoRequest({ jsonrpc: "2.0", id: 1, method: "getBundleStatuses", params: [Array(6).fill("a")] }).ok, false);
});

test("jitoHostsFor: default all four regions in turn (as the older flow), one region on request, nothing else", () => {
  assert.deepEqual(jitoHostsFor(undefined), JITO_HOSTS);
  assert.deepEqual(jitoHostsFor("all"), JITO_HOSTS);
  assert.deepEqual(jitoHostsFor("frankfurt"), ["frankfurt.mainnet.block-engine.jito.wtf"]);
  assert.throws(() => jitoHostsFor("evil.example"), /JITO_REGION/);
  assert.throws(() => jitoHostsFor("https://evil.example"), /JITO_REGION/);
});

test("makeJitoForwarder: forwards only to the configured hosts, the path chosen by the method; spaces requests per region", async () => {
  const urls = [];
  let t = 0;
  const fetchFn = async (url, init) => {
    urls.push(url);
    assert.equal(init.method, "POST");
    return new Response('{"jsonrpc":"2.0","id":1,"result":"ok"}');
  };
  const hosts = jitoHostsFor("amsterdam");
  const fwd = makeJitoForwarder({ hosts, fetchFn, now: () => t });
  const body = (method, params) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  assert.equal((await fwd("sendBundle", body("sendBundle", [["AAAA"], { encoding: "base64" }]))).status, 200);
  const spaced = await fwd("getTipAccounts", body("getTipAccounts", []));
  assert.equal(spaced.status, 429, "one request per second per region: refused locally, not forwarded");
  t += 1000;
  await fwd("getTipAccounts", body("getTipAccounts", []));
  t += 1000;
  await fwd("getBundleStatuses", body("getBundleStatuses", [["x"]]));
  t += 1000;
  await fwd("getInflightBundleStatuses", body("getInflightBundleStatuses", [["x"]]));
  assert.deepEqual(urls, [
    "https://amsterdam.mainnet.block-engine.jito.wtf/api/v1/bundles",
    "https://amsterdam.mainnet.block-engine.jito.wtf/api/v1/getTipAccounts",
    "https://amsterdam.mainnet.block-engine.jito.wtf/api/v1/getBundleStatuses",
    "https://amsterdam.mainnet.block-engine.jito.wtf/api/v1/getInflightBundleStatuses",
  ]);
  await assert.rejects(() => fwd("sendTransaction", body("sendTransaction", [])), /not forwarded/);
});

test("makeJitoForwarder: with all regions, takes them in turn", async () => {
  const urls = [];
  const fwd = makeJitoForwarder({ hosts: JITO_HOSTS, fetchFn: async (url) => (urls.push(url), new Response("{}")), now: () => 0 });
  for (let i = 0; i < 5; i++) await fwd("getTipAccounts", "{}");
  assert.equal(urls.length, 4, "four regions, each once per second; the fifth is refused locally");
  assert.deepEqual(urls.map((u) => new URL(u).hostname), JITO_HOSTS);
});

test("makeJitoForwarder: a buy bundle never takes the last free region (kept for a relayed bundle); a relayed and a buy bundle in the same slot go to different regions", async () => {
  const urls = [];
  let t = 0;
  const fwd = makeJitoForwarder({ hosts: JITO_HOSTS, fetchFn: async (url) => (urls.push(new URL(url).hostname), new Response("{}")), now: () => t });
  const buys = [];
  for (let i = 0; i < 4; i++) buys.push((await fwd("sendBundle", "{}", { kind: "buy" })).status);
  assert.deepEqual(buys, [200, 200, 200, 429], "three regions for buys; the fourth is kept free");
  assert.equal((await fwd("sendBundle", "{}", { kind: "relayed" })).status, 200, "the relayed bundle finds the kept region");
  assert.equal(new Set(urls).size, 4, "four different regions");
  assert.equal((await fwd("sendBundle", "{}", { kind: "relayed" })).status, 429, "one per second per region still holds");
  // Slot by slot (210 ms) as the sender does it: the buy every slot, a relayed bundle every 5
  // slots, sent before the buy. The relayed one is never dropped; when both go out in a slot,
  // they go to different regions.
  urls.length = 0;
  t = 10_000;
  let both = 0;
  for (let slot = 0; slot < 60; slot++) {
    t += 210;
    const r = slot % 5 === 0 ? await fwd("sendBundle", "{}", { kind: "relayed" }) : null;
    if (r) assert.equal(r.status, 200, `slot ${slot}: the relayed bundle is not dropped`);
    const before = urls.length;
    const b = await fwd("sendBundle", "{}", { kind: "buy" });
    if (r && b.status === 200) {
      both++;
      assert.notEqual(urls[before - 1], urls[before]);
    }
  }
  assert.ok(both > 0, "some slots carried both");
  // One region only: nothing to keep free; the buy may use it.
  const one = makeJitoForwarder({ hosts: jitoHostsFor("london"), fetchFn: async () => new Response("{}"), now: () => 0 });
  assert.equal((await one("sendBundle", "{}", { kind: "buy" })).status, 200);
});

test("relayerTipMaxFrom and parseRelayerTip: the relayer's tip, default cap 5,000, page default 1,000, page max 5,000", () => {
  assert.equal(DEFAULT_RELAYER_TIP_MAX_LAMPORTS, 5_000n);
  assert.equal(RELAYER_TIP_DEFAULT_LAMPORTS, 1_000n);
  assert.equal(relayerTipMaxFrom(undefined), 5_000n);
  assert.equal(relayerTipMaxFrom(""), 5_000n);
  assert.equal(relayerTipMaxFrom("3000"), 3_000n);
  assert.equal(relayerTipMaxFrom("20000"), 20_000n);
  assert.throws(() => relayerTipMaxFrom("999"), /RELAYER_TIP_MAX_LAMPORTS/);
  assert.throws(() => relayerTipMaxFrom("100001"), /RELAYER_TIP_MAX_LAMPORTS/);
  assert.throws(() => relayerTipMaxFrom("1e3"), /RELAYER_TIP_MAX_LAMPORTS/);
  assert.equal(parseRelayerTip("1000", 5_000n), 1_000n);
  assert.equal(parseRelayerTip(" 5000 ", 5_000n), 5_000n);
  assert.equal(parseRelayerTip(undefined, 5_000n), 1_000n, "empty: the default");
  assert.equal(parseRelayerTip("", 5_000n), 1_000n);
  assert.throws(() => parseRelayerTip("999", 5_000n), /1000\.\.5000/);
  assert.throws(() => parseRelayerTip("5001", 5_000n), /1000\.\.5000/);
  assert.throws(() => parseRelayerTip("6000", 20_000n), /1000\.\.5000/, "a server cap above 5,000 does not widen the page's maximum");
  assert.throws(() => parseRelayerTip("3000", 2_000n), /1000\.\.2000/);
  assert.throws(() => parseRelayerTip("abc", 5_000n), /whole/);
});

// --- the bundle's contents --------------------------------------------------------------------------

/** A curve-shaped buy: [CU limit, CU price, buy_direct(amount), tip]. Only the fields the server reads are real. */
function fakeBuy({ amount = 10_000_000n, tip = 10_000n, to = tipAccount, extra = [] } = {}) {
  const data = new Uint8Array(8 + 1 + 8 + 100);
  data.set(DIRECT_IX.buyDirect, 0);
  new DataView(data.buffer).setBigUint64(9, amount, true);
  const buyIx = new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: user.publicKey, isSigner: true, isWritable: true }], data: toBuffer(data) });
  const tx = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(computeUnitLimitIx(200_000), computeUnitPriceIx(5_000n), buyIx, ...extra, jitoTipIx(user.publicKey, to, tip));
  tx.sign(user);
  return tx;
}
function setLevelTx(refKey = Keypair.generate()) {
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1 }));
  tx.partialSign(refKey);
  tx.partialSign(relayer);
  return tx;
}
const caps = { relayer: relayer.publicKey, maxAmountLamports: 10_000_000n, maxTipLamports: 100_000n, tipAccounts: [tipAccount], relayerTipMaxLamports: 5_000n };
/** A relayed transaction as the library builds it with the relayer's tip, fully signed. */
function tippedRelayed(kind = "set_level", lamports = 1_000n, { sign = true, marker = false } = {}) {
  const refKey = Keypair.generate();
  const tip = { account: tipAccount, lamports };
  const tx =
    kind === "record"
      ? buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: blockhash, tip })
      : buildSetLevelTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1, recentBlockhash: blockhash, tip: marker ? undefined : tip });
  if (marker) tx.add(jitoTipIx(relayer.publicKey, tipAccount, lamports));
  tx.partialSign(refKey);
  if (sign) tx.partialSign(relayer);
  return tx;
}

test("checkBundle: [buy] alone (kind buy) and a relayed transaction alone with the relayer's tip (kind relayed); never [set_level, buy]", () => {
  const buy = checkBundle([b64(fakeBuy())], caps);
  assert.equal(buy.ok, true, buy.reason);
  assert.equal(buy.kind, "buy");
  for (const kind of ["record", "set_level"]) {
    const r = checkBundle([b64(tippedRelayed(kind))], caps);
    assert.equal(r.ok, true, `${kind}: ${r.reason}`);
    assert.equal(r.kind, "relayed");
    assert.match(r.describe, kind === "record" ? /record_reference ref .*; tip 1000/ : /set_level ref .*; tip 1000/);
  }
  // Jito refuses a bundle whose jitodontfront buy is not at index 0: never forwarded.
  const pair = checkBundle([b64(setLevelTx()), b64(fakeBuy())], caps);
  assert.equal(pair.ok, false);
  assert.match(pair.reason, /one transaction/);
});

test("checkBundle refuses a relayed bundle without the relayer's tip, above the relayer tip cap, with jitodontfront, or not fully signed", () => {
  assert.match(checkBundle([b64(setLevelTx())], caps).reason, /tip/);
  assert.match(checkBundle([b64(tippedRelayed("record", 5_001n))], caps).reason, /5001 lamports .* above the relayer tip cap of 5000/);
  assert.equal(checkBundle([b64(tippedRelayed("record", 6_000n))], { ...caps, relayerTipMaxLamports: 6_000n }).ok, true);
  assert.match(checkBundle([b64(tippedRelayed("set_level", 1_000n, { marker: true }))], caps).reason, /exactly the relayer and the tip account/);
  assert.match(checkBundle([b64(tippedRelayed("set_level", 1_000n, { sign: false }))], caps).reason, /signature/);
});

test("checkBundle refuses an amount above the cap, a tip above the cap or to a non-tip account", () => {
  assert.match(checkBundle([b64(fakeBuy({ amount: 10_000_001n }))], caps).reason, /amount 10000001 .* above the cap/);
  assert.match(checkBundle([b64(fakeBuy({ tip: 100_001n }))], caps).reason, /100001 lamports .* above/);
  assert.match(checkBundle([b64(fakeBuy({ to: Keypair.generate().publicKey }))], caps).reason, /not one of Jito's tip accounts/);
  const steal = SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 50_000 });
  assert.match(checkBundle([b64(fakeBuy({ extra: [steal] }))], caps).reason, /System transfer/);
});

// --- the wallet's own guards (Lighthouse assertions after the buy) --------------------------------

/** Solflare's two guards with the data of a real mainnet transaction (11 Dec 2026): the user's wallet, then an account of the buy. */
const guardA = (account = user.publicKey, data = [6, 5, 3, 0, 251, 21, 96, 0, 0, 0, 0, 0, 4, 3, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0], flags = {}) =>
  new TransactionInstruction({ programId: LIGHTHOUSE.programId, keys: [{ pubkey: account, isSigner: false, isWritable: false, ...flags }], data: toBuffer(Uint8Array.from(data)) });
const guardB = (account = user.publicKey) =>
  guardA(account, [10, 5, 6, 8, 2, 18, 125, 115, 79, 60, 0, 0, 0, 4, 3, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, ...user.publicKey.toBytes(), 0, 7, 0, 0]);
/** The buy as fakeBuy builds it, then `after` appended (after the tip), or `before` inserted before the tip. */
function guardedBuy({ after = [], before = [] } = {}) {
  const tx = fakeBuy({ extra: before });
  const out = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(...tx.instructions, ...after);
  out.sign(user);
  return out;
}

test("checkBundle: a buy with the wallet's own Lighthouse assertions after it is forwarded; the caps still hold", () => {
  for (const after of [[guardA(), guardB()], [guardB()], [guardA(), guardB(), guardA(), guardB()]]) {
    const v = checkBundle([b64(guardedBuy({ after }))], caps);
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.kind, "buy");
  }
  // The amount and the tip caps are unchanged with guards.
  const big = fakeBuy({ amount: 10_000_001n });
  const bigGuarded = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(...big.instructions, guardA());
  bigGuarded.sign(user);
  assert.match(checkBundle([b64(bigGuarded)], caps).reason, /amount 10000001 .* above the cap/);
});

test("checkBundle refuses wallet guards that are not Lighthouse assertions after the buy, read a new account, are writable, or are more than four", () => {
  const cases = [
    ["a guard before the tip", guardedBuy({ before: [guardA()] }), /wallet guard: it comes before or between/],
    ["a MemoryWrite", guardedBuy({ after: [guardA(user.publicKey, [0, 0, 0, 0])] }), /wallet guard: MemoryWrite \(0\) is not an assertion/],
    ["a MemoryClose", guardedBuy({ after: [guardA(user.publicKey, [1, 0])] }), /wallet guard: MemoryClose \(1\) is not an assertion/],
    ["no data", guardedBuy({ after: [guardA(user.publicKey, [])] }), /wallet guard: it has no data/],
    ["an unknown discriminator", guardedBuy({ after: [guardA(user.publicKey, [18])] }), /wallet guard: discriminator 18/],
    ["a guard reading a new account", guardedBuy({ after: [guardA(Keypair.generate().publicKey)] }), /wallet guard: it reads \S+, an account the buy's own instructions do not use/],
    ["the Lighthouse program writable", guardedBuy({ after: [guardA(), guardA(LIGHTHOUSE.programId, [15], { isWritable: true })] }), /read-only and not a signer/],
    ["five guards", guardedBuy({ after: [guardA(), guardB(), guardA(), guardB(), guardA()] }), /5 Lighthouse instructions; at most 4/],
    ["another program after the buy", guardedBuy({ after: [new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: toBuffer(Uint8Array.of(2)) })] }), /is not allowed in the buy/],
  ];
  for (const [what, tx, reason] of cases) {
    const v = checkBundle([b64(tx)], caps);
    assert.equal(v.ok, false, what);
    assert.match(v.reason, reason, what);
  }
});

test("checkBundle refuses: no buy, two buys, the buy not last, an unsigned or foreign first transaction, unknown tip accounts", () => {
  assert.match(checkBundle([b64(setLevelTx())], caps).reason, /tip/);
  assert.match(checkBundle([b64(fakeBuy()), b64(fakeBuy())], caps).reason, /one transaction/);
  assert.match(checkBundle([b64(fakeBuy()), b64(setLevelTx())], caps).reason, /one transaction/);
  const unsignedLevel = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: Keypair.generate().publicKey, payer: relayer.publicKey, newLevel: 1 }));
  assert.equal(checkBundle([b64(unsignedLevel), b64(fakeBuy())], caps).ok, false);
  const transfer = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: tipAccount, lamports: 5 }));
  transfer.sign(user);
  assert.equal(checkBundle([b64(transfer), b64(fakeBuy())], caps).ok, false);
  assert.match(checkBundle([b64(fakeBuy())], { ...caps, tipAccounts: [] }).reason, /tip accounts/);
  assert.equal(checkBundle(["!!"], caps).ok, false);
  const unsignedBuy = fakeBuy();
  unsignedBuy.signatures[0].signature = Buffer.alloc(64);
  assert.match(checkBundle([b64(unsignedBuy)], caps).reason, /signature/);
});

// --- closing records ------------------------------------------------------------------------------

/** A ReferenceRecord account's data (107 bytes) as the program writes it. */
function recordData({ slot, levelSlot = slot, level = 0, payer = relayer.publicKey }) {
  const d = new Uint8Array(107);
  const v = new DataView(d.buffer);
  d.set(REFERENCE_RECORD_DISCRIMINATOR, 0);
  d.set(Keypair.generate().publicKey.toBytes(), 8);
  d[40] = 0;
  v.setBigUint64(41, 30_000_000_000n, true);
  v.setBigUint64(49, 1_073_000_000_000_000n, true);
  v.setBigUint64(57, slot, true);
  d[65] = level;
  v.setBigUint64(66, levelSlot, true);
  d.set(payer.toBytes(), 74);
  d[106] = 255;
  return d;
}

test("selectClosable: only the relayer's records, only once their lifetime (332 slots after the later of slot and level slot) has passed", () => {
  const now = 10_000n;
  const L = REFERENCE_LIFETIME_SLOTS;
  assert.equal(L, 332n);
  const acc = (name, data) => ({ pubkey: Keypair.generate().publicKey, name, data });
  const list = [
    acc("old", recordData({ slot: now - L })),
    acc("young", recordData({ slot: now - L + 1n })),
    acc("old slot, recent level change", recordData({ slot: now - 1000n, levelSlot: now - 10n, level: 255 })),
    acc("someone else's", recordData({ slot: now - 1000n, payer: Keypair.generate().publicKey })),
    acc("not a record", new Uint8Array(107)),
    acc("cancelled long ago", recordData({ slot: now - 2000n, levelSlot: now - 1000n, level: 255 })),
  ];
  const { closable, waiting } = selectClosable(list, { relayer: relayer.publicKey, slot: now });
  const names = (xs) => xs.map((x) => list.find((a) => a.pubkey.equals(x.reference)).name).sort();
  assert.deepEqual(names(closable), ["cancelled long ago", "old"]);
  assert.deepEqual(names(waiting), ["old slot, recent level change", "young"]);
  assert.equal(waiting.find((w) => list.find((a) => a.pubkey.equals(w.reference)).name === "young").closableAt, now + 1n);
});

test("buildCloseTransactions: only close_reference, relayer pays and gets the rent, and the cosign rules accept them", () => {
  const refs = Array.from({ length: 4 }, () => ({ reference: Keypair.generate().publicKey }));
  const txs = buildCloseTransactions(refs, relayer.publicKey, blockhash);
  assert.equal(txs.length, 2, "at most 3 per transaction");
  for (const tx of txs) {
    assert.ok(tx.feePayer.equals(relayer.publicKey));
    for (const ix of tx.instructions) {
      assert.ok(ix.programId.equals(RUNG_PROGRAM_ID));
      assert.deepEqual([...ix.data], [...DIRECT_IX.closeReference]);
      assert.ok(ix.keys[1].pubkey.equals(relayer.publicKey));
    }
    const r = checkCosign(raw(tx), relayer.publicKey);
    assert.equal(r.ok, true, r.reason);
  }
});

test("describeCosigned names the instructions and the ref key, nothing secret", () => {
  const refKey = Keypair.generate();
  const rec = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: blockhash });
  assert.equal(describeCosigned(rec), `record_reference ref ${refKey.publicKey.toBase58()}`);
  const lvl = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 255 }));
  assert.equal(describeCosigned(lvl), `set_level ref ${refKey.publicKey.toBase58()}`);
});

test("PublicKey sanity for the fixtures", () => {
  assert.ok(new PublicKey(tipAccount.toBase58()).equals(tipAccount));
});
