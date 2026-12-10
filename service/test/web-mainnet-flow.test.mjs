// The browser client's mainnet flow (@rung/client/web) against the backend in mainnet mode (prepareServer +
// handle, through an in-process fetch) whose RPC and Jito are fakes behind one fetch; the chain is a fake too.
// Asserts the buy goes ONLY as a Jito bundle and never through an RPC send. No network, nothing is sent anywhere.
// Ported from the direct-screen prototype's mainnet-flow test. Not ported: its check of the prototype's
// e2e-mainnet.mjs command-line script, which is not part of the backend.
import { test, before } from "node:test";
import assert from "node:assert/strict";

import { JITO_TIP_FLOOR_URL, Keypair, TOKEN_PROGRAM_ID, Transaction, base64Decode, base58Encode, rawQuote } from "@rung/client";
import { checkMainnetInputs, explorerTx, formatResult, httpRelayer, mainnetBuyWith, mainnetTransport, parseInputs, signOnlyWith, toBundleRequest } from "@rung/client/web";
import { keypairSigner, memoryState } from "../src/index.ts";
import { prepareServer } from "../src/node.ts";
import { MAINNET_GENESIS_HASH } from "../src/rpc.ts";
import { BASE, serviceFetch } from "./helpers/env.mjs";

const RPC_URL = "https://rpc.mainnet.example/?api-key=MARKERFLOW12345";
const relayerKey = Keypair.generate();
const user = Keypair.generate();
const mint = Keypair.generate().publicKey;
const tipAccount = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();
const raw = (tx) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));

const quoteReserve = 30_000_000_000n;
const baseReserve = 1_073_000_000_000_000n;
const amount = 10_000_000n;
const market = {
  venue: "Curve",
  tokenProgram: TOKEN_PROGRAM_ID,
  buybackRecipient: Keypair.generate().publicKey,
  seen: { expectedTokens: (rawQuote(amount, { virtualQuoteReserves: quoteReserve, virtualTokenReserves: baseReserve }) * 99n) / 100n, quoteReserve, baseReserve },
};
const inputs = parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100", venue: "auto" });

const world = { rpcSends: [], jito: [], state: null };

function fakeChain(state) {
  state.slot ??= 1000n;
  return {
    getSlot: async () => state.slot,
    getBlockHeight: async () => 500n,
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 650n }),
    waitForSlotAfter: async (s) => {
      await new Promise((r) => setTimeout(r, 25));
      state.slot = (s >= state.slot ? s : state.slot) + 1n;
      return state.slot;
    },
    readReserves: async () => ({ quoteReserve, baseReserve }),
    readReference: async () => state.record ?? null,
    getSignatureStatus: async () => (state.landed ? { slot: state.landed, err: null } : null),
    getTransactionLogs: async () => null,
  };
}

async function fakeFetch(url, init = {}) {
  const u = String(url);
  const body = init.body ? JSON.parse(init.body) : null;
  const ok = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? 1, result }));
  if (u === RPC_URL) {
    if (body.method === "getGenesisHash") return ok(MAINNET_GENESIS_HASH);
    if (body.method === "getBalance") return ok({ context: { slot: 1 }, value: 50_000_000 });
    if (body.method === "getMinimumBalanceForRentExemption") return ok(1_635_600);
    if (body.method === "sendTransaction") {
      world.rpcSends.push(body.params[0]);
      const tx = Transaction.from(base64Decode(body.params[0]));
      // The record landing: what the fake chain then reads.
      if (world.state) world.state.record = { mint, venue: "Curve", quoteReserve, baseReserve, slot: world.state.slot, level: 0, levelSlot: world.state.slot, payer: relayerKey.publicKey, bump: 255 };
      return ok(base58Encode(Uint8Array.from(tx.signature)));
    }
    return ok(null);
  }
  if (u === JITO_TIP_FLOOR_URL) return new Response("[]");
  if (u.includes(".mainnet.block-engine.jito.wtf/")) {
    world.jito.push({ url: u, body });
    if (body.method === "getTipAccounts") return ok([tipAccount.toBase58()]);
    // Only the user's buy lands the buy; a relayed bundle (the relayer's record) is not the buy.
    const isUsersBuy = body.method === "sendBundle" && Transaction.from(base64Decode(body.params[0][0])).feePayer.equals(user.publicKey);
    if (isUsersBuy && world.state) world.state.landed = world.state.slot;
    return ok("bundle-id");
  }
  throw new Error(`unexpected fetch ${u}`);
}

const base = BASE;
let fetch; // the backend, in process (shadows the global on purpose: nothing here may reach a network)
before(async () => {
  let t = 0;
  const prepared = await prepareServer({
    vars: { NETWORK: "mainnet", RPC_URL, MAX_AMOUNT_LAMPORTS: "10000000" },
    deps: { state: memoryState(), fetch: fakeFetch, log: () => {}, now: () => (t += 1500) }, // every Jito request finds its region free
    loadRelayer: () => ({ signer: keypairSigner(relayerKey), ephemeral: false, source: "test" }),
  });
  fetch = serviceFetch(prepared.env);
});

/** A wallet whose returned object is NOT a Transaction of our web3.js copy (like an injected wallet's). */
const foreignWallet = (kp) => ({
  signTransaction: async (tx) => {
    const t = Transaction.from(raw(tx));
    t.partialSign(kp);
    return { serialize: (o) => t.serialize(o) };
  },
});

test("toBundleRequest: the library's lone bundleOnly sendTransaction becomes a sendBundle of one; nothing else is rewritten", () => {
  const lone = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: ["AAAA", { encoding: "base64" }] });
  assert.deepEqual(JSON.parse(toBundleRequest("http://x/api/jito/api/v1/transactions?bundleOnly=true", lone)), {
    jsonrpc: "2.0",
    id: 1,
    method: "sendBundle",
    params: [["AAAA"], { encoding: "base64" }],
  });
  assert.throws(() => toBundleRequest("http://x/api/jito/api/v1/transactions", lone), /bundleOnly/);
  const pair = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [["A", "B"], { encoding: "base64" }] });
  assert.equal(toBundleRequest("http://x/api/jito/api/v1/bundles", pair), pair);
});

test("mainnetTransport is the library's bundleTransport", () => {
  assert.equal(mainnetTransport(base, fakeFetch).name, "bundle");
  assert.equal(mainnetTransport(base, fakeFetch).atomicPair, false, "Jito takes no pair");
});

test("checkMainnetInputs: the relayer's tip field, default 1,000, at most min(server cap, 5,000)", () => {
  const config = { maxAmountLamports: "10000000", maxTipLamports: "100000", minTipLamports: "1000", relayerTipMaxLamports: "5000", relayerTipDefaultLamports: "1000" };
  assert.equal(checkMainnetInputs(inputs, config, "10000", "1000").relayerTipLamports, 1_000n);
  assert.equal(checkMainnetInputs(inputs, config, "10000", "").relayerTipLamports, 1_000n);
  assert.equal(checkMainnetInputs(inputs, config, "10000").relayerTipLamports, 1_000n);
  assert.equal(checkMainnetInputs(inputs, config, "10000", "5000").relayerTipLamports, 5_000n);
  assert.throws(() => checkMainnetInputs(inputs, config, "10000", "5001"), /Relayer tip/);
  assert.throws(() => checkMainnetInputs(inputs, config, "10000", "999"), /Relayer tip/);
  assert.throws(() => checkMainnetInputs(inputs, { ...config, relayerTipMaxLamports: "2000" }, "10000", "3000"), /1000\.\.2000/);
});

test("mainnetBuyWith requires the relayer's tip (the relayed road goes to Jito as bundles of one)", () => {
  assert.throws(() => mainnetBuyWith({ serverBase: base, tip: { account: tipAccount, lamports: 10_000n } }), /relayer's tip/);
});

test("formatResult: when the record was sent, confirmed and written, and which reference the fill used", () => {
  const common = { outcome: "filled", reason: "filled at rung 0", highestLevelReleased: 0, signSlot: 1000n, validUntilSlot: 1100n, refKey: Keypair.generate(), buySignature: "sig" };
  const after = formatResult({ ...common, mode: "fallback", record: { sentSlot: 1001n, writtenSlot: 1012n }, fill: { rungIndex: 0, tokensBought: 1n, lamportsSpent: 1n, minTokensOut: 1n, referenceSlot: 0n, slot: 1006n } }, "mainnet");
  assert.match(after, /record: sent in slot 1001; not seen by the sender/);
  assert.match(after, /record landed in slot 1012 \(after the buy\)/);
  assert.match(after, /the fill used: the fallback \(rung 0 against the seen price\)/);
  const inFlight = formatResult({ ...common, mode: "fallback", record: { sentSlot: 1001n }, fill: { rungIndex: 0, tokensBought: 1n, lamportsSpent: 1n, minTokensOut: 1n, referenceSlot: 0n, slot: 1006n } }, "mainnet");
  assert.match(inFlight, /record not on chain when the fill was read/);
  const used = formatResult({ ...common, mode: "record", record: { sentSlot: 1001n, confirmedSlot: 1004n, writtenSlot: 1003n }, fill: { rungIndex: 1, tokensBought: 1n, lamportsSpent: 1n, minTokensOut: 1n, referenceSlot: 1003n, slot: 1009n } }, "mainnet");
  assert.match(used, /record: sent in slot 1001; confirmed \(seen\) in slot 1004; written in slot 1003/);
  assert.match(used, /the fill used: the record of slot 1003/);
  const none = formatResult({ ...common, mode: "no-record", record: {}, fill: undefined, outcome: "not-bought" }, "mainnet");
  assert.match(none, /record: never sent/);
});

test("checkMainnetInputs: the page refuses an amount above the server's cap and a tip outside 1000..100000", () => {
  const config = { maxAmountLamports: "10000000", maxTipLamports: "100000", minTipLamports: "1000" };
  assert.equal(checkMainnetInputs(inputs, config, "10000").tipLamports, 10_000n);
  const big = parseInputs({ mint: mint.toBase58(), amountSol: "0.011", rungs: "1,3,6", cap: "50", lifetime: "100" });
  assert.throws(() => checkMainnetInputs(big, config, "10000"), /at most 10000000 lamports/);
  assert.throws(() => checkMainnetInputs(inputs, config, "100001"), /100000/);
  assert.throws(() => checkMainnetInputs(inputs, config, "500"), /1000/);
  assert.throws(() => checkMainnetInputs(inputs, { ...config, maxAmountLamports: undefined }, "10000"), /config/);
});

test("mainnet buy: the buy goes only to Jito as a bundle; the RPC sends only the relayed record; filled", async () => {
  const state = {};
  world.state = state;
  world.rpcSends.length = 0;
  world.jito.length = 0;
  const relayer = await httpRelayer(base, fetch);
  const lines = [];
  const result = await mainnetBuyWith({
    provider: foreignWallet(user),
    publicKey: user.publicKey,
    chain: fakeChain(state),
    market,
    inputs,
    mint,
    tokenAccountRent: 2_039_280n,
    relayer,
    serverBase: base,
    fetchFn: fetch,
    tip: { account: tipAccount, lamports: 10_000n },
    relayedTip: { account: tipAccount, lamports: 1_000n },
    onLog: (e) => lines.push(e.action),
  });
  world.state = null;
  assert.equal(result.outcome, "filled", `${result.reason}\n${lines.join(" ")}`);
  assert.ok(result.buySignature);
  const bundles = world.jito.filter((j) => j.body.method === "sendBundle");
  assert.ok(bundles.length >= 1, "the buy went to Jito");
  for (const b of bundles) assert.equal(b.body.params[0].length, 1, "every bundle holds one transaction");
  const buyBundles = bundles.filter((b) => Transaction.from(base64Decode(b.body.params[0][0])).feePayer.equals(user.publicKey));
  assert.ok(buyBundles.length >= 1);
  const sentBuy = Transaction.from(base64Decode(buyBundles[0].body.params[0][0]));
  assert.equal(base58Encode(Uint8Array.from(sentBuy.signature)), result.buySignature);
  // The tip is the buy's last instruction.
  const last = sentBuy.instructions.at(-1);
  assert.ok(last.keys[1].pubkey.equals(tipAccount));
  assert.equal(last.data.readBigUInt64LE(4), 10_000n);
  // Nothing reached the RPC's send but the relayed record (fee payer: the relayer).
  for (const b64 of world.rpcSends) {
    const tx = Transaction.from(base64Decode(b64));
    assert.ok(tx.feePayer.equals(relayerKey.publicKey), "only relayed transactions go through the RPC");
    assert.notEqual(base58Encode(Uint8Array.from(tx.signature)), result.buySignature);
  }
  assert.ok(world.jito.every((j) => j.body.method !== "sendTransaction"), "Jito never receives a plain sendTransaction");
  assert.match(formatResult(result, "mainnet"), /solscan\.io\/tx\//);
  assert.doesNotMatch(formatResult(result, "mainnet"), /cluster=devnet/);
});

test("sign only with a tip: the tip is the last instruction; neither the relayer, the transport nor any fetch is touched", async () => {
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...a) => {
    fetched++;
    return realFetch(...a);
  };
  try {
    const out = await signOnlyWith({ provider: foreignWallet(user), publicKey: user.publicKey, chain: fakeChain({}), market, inputs, mint, tokenAccountRent: 2_039_280n, tip: { account: tipAccount, lamports: 10_000n } });
    assert.ok(out.report);
    assert.deepEqual(out.report.instructions.map((i) => i.name), ["SetComputeUnitLimit(200000)", "SetComputeUnitPrice(5000 micro-lamports)", "Rung buyDirect", "System transfer(10000 lamports)"]);
    assert.equal(out.report.verdict.accepted, true);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(fetched, 0);
});

test("explorer links: devnet unchanged, mainnet without a cluster", () => {
  assert.equal(explorerTx("abc"), "https://explorer.solana.com/tx/abc?cluster=devnet");
  assert.equal(explorerTx("abc", "mainnet"), "https://explorer.solana.com/tx/abc");
});
