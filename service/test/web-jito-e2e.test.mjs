// End to end on a fake chain: the browser client's mainnet flow (@rung/client/web) -> the backend in mainnet mode
// (/api/cosign, /api/relay, /api/jito, through `handle` in process) -> a fake RPC and a fake Jito block engine that
// ENFORCES Jito's bundle rules (at most 5 transactions; a tip of at least 1,000 lamports to a tip account; a
// transaction naming a jitodontfront account only at index 0) and plays the program for the buy (the reference
// rule and the limit, computed with the library's own functions). The backend's clock follows the fake slots
// (210 ms each), so its one-request-per-second-per-region spacing is real. Nothing leaves this process.
// Ported from the direct-screen prototype. Change: the backend now also scans for the relayer's expired records
// at the first co-sign (at most once per 2 minutes); assertion 5 counts that scan separately.
import { test, before } from "node:test";
import assert from "node:assert/strict";

import {
  DIRECT_IX,
  JITO_TIP_FLOOR_URL,
  Keypair,
  RUNG_EVENT,
  RUNG_PROGRAM_ID,
  Reader,
  SystemProgram,
  TOKEN_PROGRAM_ID,
  Transaction,
  VENUES,
  base58Encode,
  base64Decode,
  base64Encode,
  concat,
  directLimit,
  estimateTokensNow,
  programReference,
  rawQuote,
  u16,
  u64,
  u8,
} from "@rung/client";
import { formatResult, httpRelayer, mainnetBuyWith, parseInputs } from "@rung/client/web";
import { keypairSigner, memoryState } from "../src/index.ts";
import { prepareServer } from "../src/node.ts";
import { MAINNET_GENESIS_HASH } from "../src/rpc.ts";
import { BASE, serviceFetch } from "./helpers/env.mjs";

const RPC_URL = "https://rpc.mainnet.example/?api-key=MARKERE2E";
const relayerKey = Keypair.generate();
const user = Keypair.generate();
const mint = Keypair.generate().publicKey;
const tipAccounts = [Keypair.generate().publicKey, Keypair.generate().publicKey];
const blockhash = Keypair.generate().publicKey.toBase58();
const SLOT_MS = 210;
const RPC_DELAY_SLOTS = 11n; // what today's mainnet run measured for the ordinary RPC road

const Q = 30_000_000_000n;
const B = 1_073_000_000_000_000n;
const amount = 10_000_000n;
const market = {
  venue: "Curve",
  tokenProgram: TOKEN_PROGRAM_ID,
  buybackRecipient: Keypair.generate().publicKey,
  seen: { expectedTokens: (rawQuote(amount, { virtualQuoteReserves: Q, virtualTokenReserves: B }) * 99n) / 100n, quoteReserve: Q, baseReserve: B },
};
// Rungs 1%, 3%, 6%; cap 50%.
const inputs = parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100", venue: "auto" });
/** `bps` above the seen price (more SOL in the curve). */
const up = (bps) => ({ quoteReserve: (Q * BigInt(10_000 + bps)) / 10_000n, baseReserve: B });

const W = {
  slot: 2_000n,
  /** The price: 2% up until the record exists; from the record's slot on, 2% further (only rung 1 admits it). */
  price() {
    if (this.record && this.slot >= this.record.slot) return { quoteReserve: (up(200).quoteReserve * 10_200n) / 10_000n, baseReserve: B };
    return up(200);
  },
  record: null,
  refKey: null,
  rpcPending: [],
  applied: new Set(),
  landed: null,
  fillLogs: null,
  /** Every sendBundle that reached the fake block engine (after the server). */
  bundles: [],
  jitoRefused: [],
  rpcMethods: [],
  jitoMethods: [],
  otherFetches: [],
  levelRoad: null,
  recordRoad: null,
};

const startsWith = (data, disc) => disc.every((x, i) => data[i] === x);
const rungIx = (tx, disc) => tx.instructions.find((i) => i.programId.equals(RUNG_PROGRAM_ID) && startsWith(Uint8Array.from(i.data), disc));
const sigOf = (tx) => base58Encode(Uint8Array.from(tx.signature));

/** A relayed transaction lands (once per signature): record_reference or set_level, as the program writes them. */
function applyRelayed(tx, road) {
  const sig = sigOf(tx);
  if (W.applied.has(sig)) return;
  W.applied.add(sig);
  const rec = rungIx(tx, DIRECT_IX.recordReference);
  const lvl = rungIx(tx, DIRECT_IX.setLevel);
  if (rec && !W.record) {
    const p = W.price();
    W.refKey = rec.keys[0].pubkey.toBase58();
    W.record = { mint, venue: "Curve", quoteReserve: p.quoteReserve, baseReserve: p.baseReserve, slot: W.slot, level: rec.data[9], levelSlot: W.slot, payer: relayerKey.publicKey, bump: 255 };
    W.recordRoad = road;
  } else if (lvl && W.record && lvl.data[8] > W.record.level) {
    W.record.level = lvl.data[8];
    W.record.levelSlot = W.slot;
    W.levelRoad = road;
  }
}

function decodeArgs(data) {
  const r = new Reader(data, 8);
  return {
    venue: VENUES[r.u8()],
    amount: r.u64(),
    expectedTokensSeen: r.u64(),
    seenQuoteReserve: r.u64(),
    seenBaseReserve: r.u64(),
    capBps: r.u16(),
    rungsBps: [r.u16(), r.u16(), r.u16()],
    signSlot: r.u64(),
    validUntilSlot: r.u64(),
    refKey: r.pubkey(),
    feeBps: r.u16(),
  };
}

/** buy_direct at the current slot, as the program decides it: lands only if it succeeds. */
function tryBuy(tx) {
  const ix = rungIx(tx, DIRECT_IX.buyDirect);
  const a = decodeArgs(Uint8Array.from(ix.data));
  if (W.landed || W.slot > a.validUntilSlot) return false;
  const ref = programReference(W.record && W.refKey === a.refKey.toBase58() ? W.record : null, { mint, venue: "Curve", signSlot: a.signSlot }, W.slot);
  if (ref.kind === "cancelled") return false;
  const limit = directLimit(a, ref);
  const tokens = estimateTokensNow(a, W.price());
  if (tokens < limit) return false;
  const rung = ref.kind === "record" ? ref.level : 0;
  const data = concat(
    Uint8Array.from(RUNG_EVENT.DirectFilled),
    user.publicKey.toBytes(),
    mint.toBytes(),
    u8(0),
    u64(a.amount),
    u64(tokens),
    u64(a.amount),
    u8(rung),
    u16(a.rungsBps[rung]),
    u64(limit),
    u64(ref.kind === "record" ? ref.slot : 0n),
    u64(a.expectedTokensSeen),
    u16(a.capBps),
    u64(0n),
    u64(W.slot),
  );
  const id = RUNG_PROGRAM_ID.toBase58();
  W.fillLogs = [`Program ${id} invoke [1]`, `Program data: ${base64Encode(data)}`, `Program ${id} success`];
  W.landed = { slot: W.slot, signature: sigOf(tx), rung };
  return true;
}

/** Jito's bundle rules (docs.jito.wtf/lowlatencytxnsend), checked before anything is applied. */
function jitoRules(txs) {
  if (txs.length < 1 || txs.length > 5) return "a bundle holds 1..5 transactions";
  for (const [i, tx] of txs.entries()) {
    const names = tx.compileMessage().accountKeys.some((k) => k.toBase58().startsWith("jitodontfront"));
    if (names && i !== 0) return `transaction ${i} names jitodontfront but is not at index 0`;
  }
  const tipped = txs.some((tx) =>
    tx.instructions.some(
      (ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 2 && tipAccounts.some((t) => t.equals(ix.keys[1].pubkey)) && ix.data.readBigUInt64LE(4) >= 1_000n,
    ),
  );
  if (!tipped) return "no tip of at least 1000 lamports to a tip account";
  return null;
}

const reply = (id, result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));

async function fakeFetch(url, init = {}) {
  const u = String(url);
  const body = init.body ? JSON.parse(init.body) : null;
  if (u === RPC_URL) {
    W.rpcMethods.push(body.method);
    if (body.method === "getGenesisHash") return reply(body.id, MAINNET_GENESIS_HASH);
    if (body.method === "getBalance") return reply(body.id, { context: { slot: 1 }, value: 50_000_000 });
    if (body.method === "getMinimumBalanceForRentExemption") return reply(body.id, 1_635_600);
    if (body.method === "sendTransaction") {
      const tx = Transaction.from(base64Decode(body.params[0]));
      W.rpcPending.push({ at: W.slot + RPC_DELAY_SLOTS, tx });
      return reply(body.id, sigOf(tx));
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "not in this fake" } }), { status: 400 });
  }
  if (u === JITO_TIP_FLOOR_URL) {
    W.otherFetches.push(u);
    return new Response("[]");
  }
  const m = /^https:\/\/([a-z]+)\.mainnet\.block-engine\.jito\.wtf\/api\/v1\//.exec(u);
  if (m) {
    W.jitoMethods.push(body.method);
    if (body.method === "getTipAccounts") return reply(body.id, tipAccounts.map((k) => k.toBase58()));
    if (body.method === "sendBundle") {
      const txs = body.params[0].map((b) => Transaction.from(base64Decode(b)));
      const broken = jitoRules(txs);
      if (broken) {
        W.jitoRefused.push(broken);
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: broken } }), { status: 400 });
      }
      const kind = rungIx(txs[0], DIRECT_IX.buyDirect) ? "buy" : rungIx(txs[0], DIRECT_IX.setLevel) ? "set_level" : rungIx(txs[0], DIRECT_IX.recordReference) ? "record" : "other";
      const entry = { slot: W.slot, region: m[1], kind, txs, landed: false };
      W.bundles.push(entry);
      if (kind === "buy") entry.landed = tryBuy(txs[0]);
      else {
        applyRelayed(txs[0], "jito");
        entry.landed = true;
      }
      return reply(body.id, `bundle-${W.bundles.length}`);
    }
    return reply(body.id, null);
  }
  W.otherFetches.push(u);
  throw new Error(`unexpected fetch ${u}`);
}

const fakeChain = {
  getSlot: async () => W.slot,
  getBlockHeight: async () => 500n + (W.slot - 2_000n),
  getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 800n }),
  waitForSlotAfter: async (s) => {
    await new Promise((r) => setTimeout(r, 3));
    W.slot = (s >= W.slot ? s : W.slot) + 1n;
    for (const p of W.rpcPending.filter((x) => x.at <= W.slot)) applyRelayed(p.tx, "rpc");
    W.rpcPending = W.rpcPending.filter((x) => x.at > W.slot);
    return W.slot;
  },
  readReserves: async () => W.price(),
  readReference: async (refKey) => (W.record && W.refKey === refKey.toBase58() ? { ...W.record } : null),
  getSignatureStatus: async (sig) => (W.landed && W.landed.signature === sig ? { slot: W.landed.slot, err: null } : null),
  getTransactionLogs: async (sig) => (W.landed && W.landed.signature === sig ? W.fillLogs : null),
};

const wallet = {
  signTransaction: async (tx) => {
    const t = Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
    t.partialSign(user);
    return { serialize: (o) => t.serialize(o) };
  },
};

const base = BASE;
let fetch; // the backend, in process (shadows the global on purpose: nothing here may reach a network)
const serverLogs = [];
before(async () => {
  const prepared = await prepareServer({
    vars: { NETWORK: "mainnet", RPC_URL, JITO_REGION: "all", MAX_AMOUNT_LAMPORTS: "10000000" },
    deps: { state: memoryState(), fetch: fakeFetch, log: (l) => serverLogs.push(l), now: () => Number(W.slot) * SLOT_MS },
    loadRelayer: () => ({ signer: keypairSigner(relayerKey), ephemeral: false, source: "test" }),
  });
  fetch = serviceFetch(prepared.env);
});

test("mainnet transport e2e: the buy is always alone at index 0; a raise is a separate set_level bundle and the buy then fills at the raised level; the relayer's record bundle carries its tip and no jitodontfront; only allowed methods", async () => {
  // The startup asked Jito for its tip accounts: from here on, only what the run does.
  W.rpcMethods.length = 0;
  W.jitoMethods.length = 0;
  W.otherFetches.length = 0;
  const relayer = await httpRelayer(base, fetch);
  const entries = [];
  const result = await mainnetBuyWith({
    provider: wallet,
    publicKey: user.publicKey,
    chain: fakeChain,
    market,
    inputs,
    mint,
    tokenAccountRent: 2_039_280n,
    relayer,
    serverBase: base,
    fetchFn: fetch,
    tip: { account: tipAccounts[0], lamports: 10_000n },
    relayedTip: { account: tipAccounts[1], lamports: 1_000n },
    onLog: (e) => entries.push(e),
  });
  const trace = entries.map((e) => `${e.slot} ${e.action} ${e.reason}`).join("\n");
  assert.equal(result.outcome, "filled", `${result.reason}\n${trace}`);
  assert.deepEqual(W.jitoRefused, [], "nothing Jito would refuse ever reached it");

  // 1. Every bundle holds one transaction; the buy is always alone, so at index 0.
  assert.ok(W.bundles.length >= 3);
  for (const b of W.bundles) assert.equal(b.txs.length, 1, `${b.kind} at slot ${b.slot}`);
  const buys = W.bundles.filter((b) => b.kind === "buy");
  assert.ok(buys.length >= 1);
  for (const b of buys) {
    assert.ok(b.txs[0].feePayer.equals(user.publicKey));
    assert.ok(b.txs[0].compileMessage().accountKeys.some((k) => k.toBase58().startsWith("jitodontfront")), "the buy keeps jitodontfront");
  }

  // 2. The raise: a separate set_level bundle, landed through Jito (not the 11-slot RPC road), then the buy fills at rung 1.
  const levels = W.bundles.filter((b) => b.kind === "set_level");
  assert.ok(levels.length >= 1, "a set_level bundle went to Jito");
  assert.equal(levels[0].txs[0].instructions.find((i) => i.programId.equals(RUNG_PROGRAM_ID)).data[8], 1);
  assert.equal(W.levelRoad, "jito");
  const fill = buys.find((b) => b.landed);
  assert.ok(fill.slot >= levels[0].slot, "the buy filled after the set_level bundle");
  assert.equal(result.fill.rungIndex, 1);
  assert.equal(result.highestLevelReleased, 1);
  assert.equal(result.mode, "record");
  assert.ok(entries.some((e) => e.action === "level-sent" && e.level === 1));

  // 3. The record bundle: the relayer's tip last (a plain transfer from the relayer), no jitodontfront; it landed through Jito.
  const records = W.bundles.filter((b) => b.kind === "record");
  assert.ok(records.length >= 1);
  for (const b of [...records, ...levels]) {
    const tx = b.txs[0];
    assert.ok(tx.feePayer.equals(relayerKey.publicKey));
    const last = tx.instructions.at(-1);
    assert.ok(last.programId.equals(SystemProgram.programId));
    assert.equal(last.keys.length, 2);
    assert.ok(last.keys[0].pubkey.equals(relayerKey.publicKey));
    assert.ok(last.keys[1].pubkey.equals(tipAccounts[1]));
    assert.equal(last.data.readBigUInt64LE(4), 1_000n);
    assert.ok(!tx.compileMessage().accountKeys.some((k) => k.toBase58().startsWith("jitodontfront")));
  }
  assert.equal(W.recordRoad, "jito");
  assert.ok(result.record.sentSlot !== undefined && result.record.confirmedSlot !== undefined);

  // 4. A relayed bundle and a buy bundle forwarded in the same slot went to different regions.
  for (const r of W.bundles.filter((b) => b.kind !== "buy")) {
    for (const b of buys.filter((x) => x.slot === r.slot)) assert.notEqual(b.region, r.region, `slot ${r.slot}`);
  }

  // 5. Only the allowed methods: Jito sendBundle (no plain sendTransaction, no pair). The record and the raise are
  //    private (seen before landing, a record can be front-run: docs/ATTACKS.md 4b' and 5b), so in a run without a
  //    cancel NOTHING is relayed through the RPC.
  assert.deepEqual([...new Set(W.jitoMethods)], ["sendBundle"]);
  // The record clean-up scan of the first co-sign (getSlot, then getProgramAccounts when the slot reads) runs once.
  const scan = ["getSlot", "getProgramAccounts"];
  assert.ok(W.rpcMethods.filter((m) => m === "getSlot").length <= 1, "the clean-up scan runs at most once per 2 minutes");
  assert.deepEqual([...new Set(W.rpcMethods.filter((m) => !scan.includes(m)))], [], "the chain reads are the fake's; the record and the raise never go through the RPC");
  assert.deepEqual(W.otherFetches, []);
  assert.ok(serverLogs.some((l) => /jito sendBundle .*relayed record_reference ref/.test(l)));
  assert.match(formatResult(result, "mainnet"), /the fill used: the record of slot \d+/);
});
