// The UI's entry point `buy(params, callbacks)` of @rung/client/web, against the backend's routes (in process) for
// /api/config, /api/relayer and /api/cosign, a fake chain and a fake transport. Checks the states a UI sees, the
// log callback, the wallet-change callback, cancel(), and the refusals before anything is signed. No network.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  COMPUTE_BUDGET_PROGRAM_ID,
  DIRECT_IX,
  Keypair,
  RUNG_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  Transaction,
  computeUnitLimitIx,
  computeUnitPriceIx,
  rawQuote,
} from "@rung/client";
import { buy } from "@rung/client/web";
import { BASE, serviceFetch, testEnv } from "./helpers/env.mjs";

const user = Keypair.generate();
const relayerKey = Keypair.generate();
const mint = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();
const raw = (tx) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
const Q = 30_000_000_000n;
const B = 1_073_000_000_000_000n;
const amount = 10_000_000n;
const market = {
  venue: "Curve",
  tokenProgram: TOKEN_PROGRAM_ID,
  buybackRecipient: Keypair.generate().publicKey,
  seen: { expectedTokens: (rawQuote(amount, { virtualQuoteReserves: Q, virtualTokenReserves: B }) * 99n) / 100n, quoteReserve: Q, baseReserve: B },
};
const up = (bps, q = Q) => (q * BigInt(10_000 + bps)) / 10_000n;

// Several buys in a row: the co-sign limit is raised for this file (the limiter has its own tests).
const env = testEnv({ relayer: relayerKey, fetch: async () => new Response("{}", { status: 500 }), limits: { cosign: [{ windowMs: 60_000, max: 1000 }] } });
const fetchFn = serviceFetch(env);

/**
 * A world where the price is 2% above the seen one until the record exists, then 2% above the record's price: rung 0
 * (1%) refuses it against either reference, rung 1 (3%) admits it once the record is there, so the sender has to open
 * level 1 (a set_level on the relayed road: this transport takes no pair).
 */
function world() {
  const w = { slot: 1000n, record: null, landed: null, relayed: [], buys: [] };
  w.chain = {
    getSlot: async () => w.slot,
    getBlockHeight: async () => 500n,
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 650n }),
    waitForSlotAfter: async (s) => {
      await new Promise((r) => setTimeout(r, 2));
      w.slot = (s >= w.slot ? s : w.slot) + 1n;
      return w.slot;
    },
    readReserves: async () => (w.record && w.slot > w.record.slot ? { quoteReserve: up(200, w.record.quoteReserve), baseReserve: B } : { quoteReserve: up(200), baseReserve: B }),
    readReference: async () => (w.record ? { ...w.record } : null),
    getSignatureStatus: async () => (w.landed ? { slot: w.landed, err: null } : null),
    getTransactionLogs: async () => null,
  };
  const startsWith = (d, disc) => disc.every((x, i) => d[i] === x);
  w.transport = {
    name: "fake",
    submitRelayed: async (tx) => {
      w.relayed.push(tx);
      for (const ix of tx.instructions) {
        if (!ix.programId.equals(RUNG_PROGRAM_ID)) continue;
        const d = Uint8Array.from(ix.data);
        if (startsWith(d, DIRECT_IX.recordReference) && !w.record) {
          w.record = { mint, venue: "Curve", quoteReserve: up(200), baseReserve: B, slot: w.slot, level: d[9], levelSlot: w.slot, payer: relayerKey.publicKey, bump: 255 };
        } else if (startsWith(d, DIRECT_IX.setLevel) && w.record && d[8] > w.record.level) {
          w.record.level = d[8];
          w.record.levelSlot = w.slot;
        }
      }
      return { accepted: true };
    },
    submitBuy: async (txs) => {
      w.buys.push(txs);
      if (w.record && w.record.level >= 1) w.landed = w.slot;
      return { accepted: true };
    },
  };
  return w;
}

const signingWallet = (kp, before = () => {}) => ({
  signTransaction: async (tx) => {
    before();
    const t = Transaction.from(raw(tx));
    t.partialSign(kp);
    return { serialize: (o) => t.serialize(o) };
  },
});
const repricingWallet = (kp) => ({
  signTransaction: async (tx) => {
    const t = new Transaction({ feePayer: kp.publicKey, recentBlockhash: tx.recentBlockhash }).add(
      computeUnitLimitIx(200_000),
      computeUnitPriceIx(100_000n),
      ...tx.instructions.filter((i) => !i.programId.equals(COMPUTE_BUDGET_PROGRAM_ID)),
    );
    t.sign(kp);
    return { serialize: (o) => t.serialize(o) };
  },
});

const params = (w, extra = {}) => ({
  baseUrl: BASE,
  wallet: { provider: signingWallet(user), publicKey: user.publicKey },
  mint,
  amountLamports: amount,
  rungsBps: [100, 300, 600],
  capBps: 5000,
  lifetimeSlots: 100n,
  approvalAllowanceSlots: 0n,
  fetch: fetchFn,
  chain: w.chain,
  transport: w.transport,
  market,
  tokenAccountRent: 2_039_280n,
  ...extra,
});

test("buy(): building -> waiting for the wallet -> sending -> level 1 opened -> filled; every log entry reaches onLog", async () => {
  const w = world();
  const states = [];
  const logs = [];
  const handle = buy(params(w), { onState: (s) => states.push(s.state === "level-opened" ? `level-opened ${s.level}` : s.state === "progress" ? `progress ${s.now}` : s.state), onLog: (e) => logs.push(e) });
  const result = await handle.result;
  assert.equal(result.outcome, "filled", `${result.reason}\n${logs.map((e) => `${e.slot} ${e.action} ${e.reason}`).join("\n")}`);
  // "progress" (11 Dec 2026): what the buy does now, from the sender's log, sent on a change only. Here the first
  // pass waits (the price is past level 1, the record not usable yet), then the buy goes out with the raise and fills.
  // "submitted" (review, 11 Dec 2026): the first time the buy itself is handed to the network.
  assert.deepEqual(states, ["building", "waiting-for-wallet", "sending", "progress above-open", "submitted", "level-opened 1", "progress trying", "filled"]);
  assert.deepEqual(logs, result.log, "onLog saw every entry of the sender's log, in order");
  assert.equal(result.highestLevelReleased, 1);
  assert.ok(w.relayed.length >= 2, "the record and the set_level went on the relayed road");
  for (const tx of w.relayed) {
    assert.ok(tx.feePayer.equals(relayerKey.publicKey));
    assert.equal(tx.verifySignatures(true), true, "co-signed by the backend's relayer");
  }
});

test("buy(): the wallet's fee change is reported through onWalletChange (and only then)", async () => {
  const changes = [];
  const w = world();
  await buy(params(w, { wallet: { provider: repricingWallet(user), publicKey: user.publicKey } }), { onWalletChange: (r) => changes.push(r) }).result;
  assert.equal(changes.length, 1);
  assert.equal(changes[0].verdict.accepted, true);
  assert.equal(changes[0].verdict.changed, true);
  assert.equal(changes[0].verdict.priorityFeeLamportsAfter, 20_000n);
  const none = [];
  await buy(params(world()), { onWalletChange: (r) => none.push(r) }).result;
  assert.equal(none.length, 0);
});

test("buy(): a wallet that refuses ends as not-bought (refused); nothing is sent", async () => {
  const w = world();
  const states = [];
  const result = await buy(params(w, { wallet: { provider: { signTransaction: async () => { throw new Error("User rejected the request."); } }, publicKey: user.publicKey } }), { onState: (s) => states.push(s) }).result;
  assert.equal(result.outcome, "refused");
  assert.equal(states.at(-1).state, "not-bought");
  assert.equal(states.at(-1).refused, true);
  assert.equal(w.relayed.length + w.buys.length, 0);
});

test("buy(): cancel() before the wallet is asked stops with nothing signed; cancel() after makes the sender cancel", async () => {
  const w = world();
  const states = [];
  const h = buy(params(w), { onState: (s) => states.push(s.state) });
  h.cancel();
  await assert.rejects(h.result, /cancelled before the wallet was asked/);
  assert.deepEqual(states, ["building", "cancelled"]);
  assert.equal(w.relayed.length + w.buys.length, 0);
  // After signing: the sender stops submitting the buy; "cancelled" needs the chain to show level 255.
  const w2 = world();
  w2.transport.submitBuy = async (txs) => (w2.buys.push(txs), { accepted: true }); // never lands
  const states2 = [];
  let handle;
  handle = buy(params(w2, { wallet: { provider: signingWallet(user, () => setTimeout(() => handle.cancel(), 0)), publicKey: user.publicKey } }), { onState: (s) => states2.push(s.state) });
  const r = await handle.result;
  assert.equal(r.outcome, "cancelled", r.reason);
  assert.equal(states2.at(-1), "cancelled");
  const cancels = (tx) =>
    tx.instructions.some((ix) => {
      const d = Uint8Array.from(ix.data);
      return ix.programId.equals(RUNG_PROGRAM_ID) && ((d.length === 9 && d[8] === 255) || (d.length === 10 && d[9] === 255));
    });
  assert.ok(w2.relayed.some(cancels), "the cancel (level 255) was co-signed and sent on the relayed road");
});

test("buy(): refusals before anything is signed: amount above the server's cap, mainnet without Jito tip accounts", async () => {
  const states = [];
  const tooMuch = buy(params(world(), { amountLamports: 10_000_000_001n }), { onState: (s) => states.push(s) });
  await assert.rejects(tooMuch.result, /at most 10000000000 lamports/);
  assert.equal(states.at(-1).state, "not-bought");
  assert.equal(states.at(-1).error, true);
  const config = { ...(await (await fetchFn(`${BASE}/api/config`)).json()), network: "mainnet", tipAccounts: [], buyEnabled: false };
  await assert.rejects(buy(params(world(), { config }), {}).result, /buying is disabled/);
});
