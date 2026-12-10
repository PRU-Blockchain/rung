// The browser client (@rung/client/web) against a fake chain and fake transport; the relayer is the real HTTP
// relayer talking to the backend's routes (`handle`, in-memory relayer key) through an in-process fetch. No
// network, nothing is sent anywhere. Ported from the direct-screen prototype's flow test (which used an HTTP
// server on 127.0.0.1; the routes are the same).
import { test } from "node:test";
import assert from "node:assert/strict";

import { COMPUTE_BUDGET_PROGRAM_ID, Keypair, Transaction, TOKEN_PROGRAM_ID, computeUnitLimitIx, computeUnitPriceIx, rawQuote, runDirectBuy } from "@rung/client";
import { describeMessage, diffInstructions, formatEntry, formatReport, formatResult, httpRelayer, parseInputs, signOnlyWith, toOurTransaction, walletSigner } from "@rung/client/web";
import { BASE, serviceFetch, testEnv } from "./helpers/env.mjs";

const user = Keypair.generate();
const relayerKey = Keypair.generate();
const mint = Keypair.generate().publicKey;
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

/** `state.awayBeforeRecord`: the price is 2% above the seen one until the record exists (rung 0 against the seen price refuses it). */
function fakeChain(state) {
  state.slot ??= 1000n;
  return {
    getSlot: async () => state.slot,
    getBlockHeight: async () => 500n,
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 650n }),
    waitForSlotAfter: async (s) => {
      await new Promise((r) => setTimeout(r, 25)); // a slot takes time (real: ~400 ms); the HTTP relayer must answer within recordTimeoutSlots
      state.slot = (s >= state.slot ? s : state.slot) + 1n;
      return state.slot;
    },
    readReserves: async () =>
      state.awayBeforeRecord && !state.record ? { quoteReserve: (quoteReserve * 102n) / 100n, baseReserve } : { quoteReserve, baseReserve },
    readReference: async () => state.record ?? null,
    getSignatureStatus: async () => (state.landed ? { slot: state.landed, err: null } : null),
    getTransactionLogs: async () => null,
  };
}

/** A wallet whose returned object is NOT a Transaction of our web3.js copy (like an injected wallet's). */
const foreignWallet = (kp) => ({
  signTransaction: async (tx) => {
    const t = Transaction.from(raw(tx));
    t.partialSign(kp);
    return { serialize: (o) => t.serialize(o) };
  },
});
/** A wallet that adds a priority-fee instruction and signs its own version. */
const meddlingWallet = (kp) => ({
  signTransaction: async (tx) => {
    const t = new Transaction({ feePayer: kp.publicKey, recentBlockhash: tx.recentBlockhash }).add(computeUnitPriceIx(123_456n), ...tx.instructions);
    t.sign(kp);
    return t;
  },
});
/**
 * A wallet like Solflare on devnet: re-sets the compute unit price (100,000 micro-lamports:
 * a 0.000025 SOL network fee), signs its own version and returns a foreign object.
 * `state.approvalSlots`: slots that pass while the user approves.
 */
const repricingWallet = (kp, state = {}) => ({
  signTransaction: async (tx) => {
    if (state.approvalSlots) state.slot += BigInt(state.approvalSlots);
    const t = new Transaction({ feePayer: kp.publicKey, recentBlockhash: tx.recentBlockhash }).add(
      computeUnitLimitIx(200_000),
      computeUnitPriceIx(100_000n),
      ...tx.instructions.filter((i) => !i.programId.equals(COMPUTE_BUDGET_PROGRAM_ID)),
    );
    t.sign(kp);
    return { serialize: (o) => t.serialize(o) };
  },
});

// The backend: devnet, in-memory relayer; its RPC answers HTTP 500 (the flow never needs it here).
const env = testEnv({ relayer: relayerKey, fetch: async () => new Response("{}", { status: 500 }) });
const base = BASE;
const fetchFn = serviceFetch(env);

test("parseInputs uses the CLI's parsers", () => {
  assert.deepEqual(inputs.rungsBps, [100, 300, 600]);
  assert.equal(inputs.capBps, 5000);
  assert.equal(inputs.amount, 10_000_000n);
  assert.equal(inputs.lifetimeSlots, 100n);
  assert.throws(() => parseInputs({ ...inputs, mint: "nope", amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100" }), /mint/);
  assert.throws(() => parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "3,1,6", cap: "50", lifetime: "100" }), /decrease/);
  assert.throws(() => parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "0" }), /lifetime/);
  assert.throws(() => parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100", venue: "x" }), /venue/);
  // The approval allowance: absent is 0 (the library's default); the page sends its field.
  assert.equal(inputs.approvalAllowanceSlots, 0n);
  const withApproval = parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100", approval: " 120 " });
  assert.equal(withApproval.approvalAllowanceSlots, 120n);
  assert.throws(() => parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100", approval: "-1" }), /approval/);
  assert.throws(() => parseInputs({ mint: mint.toBase58(), amountSol: "0.01", rungs: "1,3,6", cap: "50", lifetime: "100", approval: "x" }), /approval/);
});

test("toOurTransaction keeps the wallet's bytes whatever object it returns", async () => {
  const t = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(computeUnitPriceIx(1n));
  t.sign(user);
  const duck = { serialize: (o) => t.serialize(o) };
  assert.deepEqual(raw(toOurTransaction(duck)), raw(t));
  assert.deepEqual(raw(toOurTransaction(raw(t))), raw(t));
  assert.equal(toOurTransaction(t), t);
  assert.throws(() => toOurTransaction({ version: 0, serialize: () => new Uint8Array(1) }), /versioned/);
  assert.throws(() => toOurTransaction(42), /not a transaction/);
});

test("sign only: runs runDirectBuy up to the signature, reports an unchanged message, sends nothing", async () => {
  const state = {};
  const out = await signOnlyWith({ provider: foreignWallet(user), publicKey: user.publicKey, chain: fakeChain(state), market, inputs, mint, tokenAccountRent: 2_039_280n, relayerPublicKey: relayerKey.publicKey });
  assert.ok(out.report, "a report");
  assert.equal(out.report.unchanged, true);
  assert.equal(out.report.verifies, true);
  assert.equal(out.report.sizeBefore, out.report.sizeAfter);
  assert.deepEqual(out.report.instructions.map((i) => i.name), ["SetComputeUnitLimit(200000)", "SetComputeUnitPrice(5000 micro-lamports)", "Rung buyDirect"]);
  assert.equal(out.result.outcome, "refused");
  assert.equal(out.result.signSlot, 1000n);
  assert.equal(out.result.validUntilSlot, 1100n);
  assert.equal(out.walletError, null);
  assert.match(formatReport(out.report), /unchanged: YES/);
  // The decoded budget and the library's verdict.
  assert.deepEqual(out.report.budgetBefore, { unitLimit: 200_000, unitPriceMicroLamports: 5_000n });
  assert.deepEqual(out.report.budgetAfter, { unitLimit: 200_000, unitPriceMicroLamports: 5_000n });
  assert.deepEqual(out.report.verdict, { accepted: true, changed: false });
  assert.match(formatReport(out.report), /checkWalletSignedBuy: ACCEPTED \(byte-for-byte as built\)/);
});

test("sign only: a wallet that adds an instruction is reported as changed, with the added instruction and both sizes", async () => {
  const out = await signOnlyWith({ provider: meddlingWallet(user), publicKey: user.publicKey, chain: fakeChain({}), market, inputs, mint, tokenAccountRent: 2_039_280n });
  assert.equal(out.report.unchanged, false);
  assert.equal(out.report.verifies, true);
  assert.equal(out.report.diff.added.length, 1);
  assert.match(out.report.diff.added[0].name, /SetComputeUnitPrice\(123456/);
  assert.equal(out.report.diff.removed.length, 0);
  assert.ok(out.report.sizeAfter > out.report.sizeBefore);
  assert.match(formatReport(out.report), /ADDED/);
  // Two SetComputeUnitPrice: the library refuses it, and the report says why.
  assert.equal(out.report.verdict.accepted, false);
  assert.match(out.report.verdict.reason, /SetComputeUnitPrice more than once/);
  assert.match(out.report.budgetAfter.problem, /more than once/);
  assert.match(formatReport(out.report), /checkWalletSignedBuy: REFUSED: .*SetComputeUnitPrice more than once/);
});

test("sign only: a wallet that only re-prices the fee: decoded budget before and after, and the library accepts it", async () => {
  const state = { approvalSlots: 30 };
  const out = await signOnlyWith({
    provider: repricingWallet(user, state),
    publicKey: user.publicKey,
    chain: fakeChain(state),
    market,
    inputs: { ...inputs, approvalAllowanceSlots: 120n },
    mint,
    tokenAccountRent: 2_039_280n,
  });
  assert.equal(out.report.unchanged, false);
  assert.deepEqual(out.report.budgetBefore, { unitLimit: 200_000, unitPriceMicroLamports: 5_000n });
  assert.deepEqual(out.report.budgetAfter, { unitLimit: 200_000, unitPriceMicroLamports: 100_000n });
  assert.equal(out.report.verdict.accepted, true);
  assert.equal(out.report.verdict.changed, true);
  assert.equal(out.report.verdict.priorityFeeLamportsAfter, 20_000n);
  const text = formatReport(out.report);
  assert.match(text, /compute budget as built: +limit 200000, price 5000 micro-lamports, priority fee 1000 lamports/);
  assert.match(text, /compute budget as returned: +limit 200000, price 100000 micro-lamports, priority fee 20000 lamports/);
  assert.match(text, /checkWalletSignedBuy: ACCEPTED \(only the fee settings changed/);
  // The approval: 30 slots; lifetime 100 + allowance 120, clamped by the blockhash room (150).
  assert.equal(out.result.validUntilSlot, 1150n);
  assert.equal(out.report.walletReturnedSlot, 1030n);
  assert.equal(out.report.approvalSlots, 30n);
  assert.equal(out.report.slotsLeft, 120n);
  assert.match(text, /the wallet returned at slot 1030 after 30 slots of approval; 120 slots left until valid_until_slot 1150/);
});

test("sign only: a wallet that refuses gives no report and its message", async () => {
  const out = await signOnlyWith({
    provider: { signTransaction: async () => { throw new Error("User rejected the request."); } },
    publicKey: user.publicKey, chain: fakeChain({}), market, inputs, mint, tokenAccountRent: 2_039_280n,
  });
  assert.equal(out.report, null);
  assert.equal(out.walletError, "User rejected the request.");
});

test("describeMessage and diffInstructions", () => {
  const a = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(computeUnitPriceIx(1n));
  const b = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add(computeUnitPriceIx(2n));
  const da = describeMessage(a.serializeMessage());
  const db = describeMessage(b.serializeMessage());
  assert.equal(da.version, "legacy");
  assert.equal(da.signers, 1);
  const d = diffInstructions(da.instructions, db.instructions);
  assert.equal(d.added.length, 1);
  assert.equal(d.removed.length, 1);
});

test("buy: wallet Signer (foreign object) + HTTP relayer through the server's rules + fake chain: record, buy, filled", async () => {
  // The buy no longer waits for the record: with the seen price it would fill before the
  // relayer answers. 2% up until the record exists keeps this test about record + buy.
  const state = { relayed: [], buys: [], awayBeforeRecord: true };
  const relayer = await httpRelayer(base, fetchFn);
  assert.ok(relayer.publicKey.equals(relayerKey.publicKey));
  let report;
  const lines = [];
  const result = await runDirectBuy({
    user: walletSigner(foreignWallet(user), user.publicKey, { onSigned: (s) => (report = s) }),
    relayer,
    chain: fakeChain(state),
    transport: {
      name: "fake",
      submitRelayed: async (tx) => {
        state.relayed.push(tx);
        state.record = { mint, venue: "Curve", quoteReserve, baseReserve, slot: state.slot, level: 0, levelSlot: state.slot, payer: relayerKey.publicKey, bump: 255 };
        return { accepted: true };
      },
      submitBuy: async (txs) => {
        state.buys.push(txs);
        state.landed = state.slot;
        return { accepted: true };
      },
    },
    mint,
    tokenProgram: market.tokenProgram,
    venue: "Curve",
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent: 2_039_280n,
    amount: inputs.amount,
    seen: market.seen,
    ladder: { rungsBps: inputs.rungsBps, capBps: inputs.capBps },
    lifetimeSlots: inputs.lifetimeSlots,
    onLog: (e) => lines.push(formatEntry(e)),
  });
  assert.equal(result.outcome, "filled", result.reason + "\n" + lines.join("\n"));
  assert.equal(result.mode, "record");
  assert.ok(report);
  assert.equal(state.relayed.length, 1);
  const rec = state.relayed[0];
  assert.ok(rec.feePayer.equals(relayerKey.publicKey));
  assert.equal(rec.verifySignatures(true), true, "record co-signed by the relayer and signed by the ref_key");
  assert.equal(state.buys.length, 1);
  assert.equal(state.buys[0].length, 1);
  assert.equal(state.buys[0][0].verifySignatures(true), true);
  assert.match(formatResult(result), /RESULT: FILLED/);
  assert.match(formatResult(result), /explorer\.solana\.com\/tx\/.+\?cluster=devnet/);
});

test("buy: a wallet that only re-prices the fee is accepted by the library; the transport gets the wallet's own bytes", async () => {
  const state = { relayed: [], buys: [] };
  const lines = [];
  const relayer = await httpRelayer(base, fetchFn);
  const result = await runDirectBuy({
    user: walletSigner(repricingWallet(user, state), user.publicKey),
    relayer,
    chain: fakeChain(state),
    transport: {
      name: "fake",
      submitRelayed: async (tx) => {
        state.relayed.push(tx);
        state.record = { mint, venue: "Curve", quoteReserve, baseReserve, slot: state.slot, level: 0, levelSlot: state.slot, payer: relayerKey.publicKey, bump: 255 };
        return { accepted: true };
      },
      submitBuy: async (txs) => {
        state.buys.push(txs);
        state.landed = state.slot;
        return { accepted: true };
      },
    },
    mint,
    tokenProgram: market.tokenProgram,
    venue: "Curve",
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent: 2_039_280n,
    amount: inputs.amount,
    seen: market.seen,
    ladder: { rungsBps: inputs.rungsBps, capBps: inputs.capBps },
    lifetimeSlots: inputs.lifetimeSlots,
    onLog: (e) => lines.push(formatEntry(e)),
  });
  assert.equal(result.outcome, "filled", result.reason + "\n" + lines.join("\n"));
  assert.equal(state.buys.length, 1);
  const sent = state.buys[0][0];
  assert.ok(sent.verifySignatures(true));
  assert.equal(sent.instructions.find((i) => i.programId.equals(COMPUTE_BUDGET_PROGRAM_ID) && i.data[0] === 3).data.readBigUInt64LE(1), 100_000n, "the wallet's price is what was sent");
  assert.deepEqual(result.walletChange.after, { unitLimit: 200_000, unitPriceMicroLamports: 100_000n });
  assert.ok(lines.some((l) => /wallet-changed .*priority fee 1000 -> 20000 lamports/.test(l)), lines.join("\n"));
});

test("buy: a wallet that changes the transaction makes the sender refuse; nothing reaches the relayer or the transport", async () => {
  let touched = false;
  const result = await runDirectBuy({
    user: walletSigner(meddlingWallet(user), user.publicKey),
    relayer: { publicKey: relayerKey.publicKey, cosign: async () => { touched = true; throw new Error("x"); } },
    chain: fakeChain({}),
    transport: { name: "fake", submitRelayed: async () => { touched = true; return { accepted: false }; }, submitBuy: async () => { touched = true; return { accepted: false }; } },
    mint,
    tokenProgram: market.tokenProgram,
    venue: "Curve",
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent: 2_039_280n,
    amount: inputs.amount,
    seen: market.seen,
    ladder: { rungsBps: inputs.rungsBps, capBps: inputs.capBps },
  });
  assert.equal(result.outcome, "refused");
  assert.match(result.reason, /SetComputeUnitPrice more than once/, "the exact rule, not a generic sentence");
  assert.equal(touched, false);
});

test("without toOurTransaction, a foreign wallet object would be refused by the sender (why the wrapper converts)", async () => {
  const provider = foreignWallet(user);
  const result = await runDirectBuy({
    user: { publicKey: user.publicKey, signTransaction: (tx) => provider.signTransaction(tx) },
    relayer: { publicKey: relayerKey.publicKey, cosign: async () => { throw new Error("x"); } },
    chain: fakeChain({}),
    transport: { name: "fake", submitRelayed: async () => ({ accepted: false }), submitBuy: async () => ({ accepted: false }) },
    mint,
    tokenProgram: market.tokenProgram,
    venue: "Curve",
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent: 2_039_280n,
    amount: inputs.amount,
    seen: market.seen,
    ladder: { rungsBps: inputs.rungsBps, capBps: inputs.capBps },
  });
  assert.equal(result.outcome, "refused");
});
