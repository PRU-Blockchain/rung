// The relayer's co-sign rules (src/cosign-rules.ts). Keys are generated in memory; nothing touches a network.
// Ported from the direct-screen prototype; the only change: cosignBytes takes the relayer's signer and is async.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  COMPUTE_BUDGET_PROGRAM_ID,
  DIRECT_IX,
  Keypair,
  PublicKey,
  RUNG_PROGRAM_ID,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  buildCloseReferenceTransaction,
  buildRecordTransaction,
  buildSetLevelTransaction,
  closeReferenceIx,
  computeUnitLimitIx,
  computeUnitPriceIx,
  jitoTipIx,
  referencePda,
  setLevelIx,
  toBuffer,
} from "@rung/client";
import { DEFAULT_RELAYER_TIP_MAX_LAMPORTS, MAX_CU_PRICE_MICROLAMPORTS, MAX_INSTRUCTIONS, checkCosign, cosignBytes, keypairSigner } from "../src/cosign-rules.ts";

const relayer = Keypair.generate();
const mint = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();
const raw = (tx) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));

function recordTx({ refKey = Keypair.generate(), payer = relayer.publicKey, venue = "Curve", level = 0, extra = [], before = [] } = {}) {
  const pool = { address: Keypair.generate().publicKey, baseTokenAccount: Keypair.generate().publicKey, quoteTokenAccount: Keypair.generate().publicKey };
  const base = buildRecordTransaction({ refKey: refKey.publicKey, payer, mint, venue, initialLevel: level, pool, recentBlockhash: blockhash });
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash });
  tx.add(...before, ...base.instructions, ...extra);
  tx.partialSign(refKey);
  return { tx, refKey };
}

function expectRejected(bytes, pattern) {
  const r = checkCosign(bytes, relayer.publicKey);
  assert.equal(r.ok, false, `expected a rejection matching ${pattern}`);
  assert.match(r.reason, pattern);
}

// --- accepted ------------------------------------------------------------------------------------

test("accepts record_reference (curve) signed by the ref_key with the relayer as fee payer", () => {
  const { tx } = recordTx();
  const r = checkCosign(raw(tx), relayer.publicKey);
  assert.equal(r.ok, true, r.reason);
});

test("accepts record_reference (pool) and record_reference at level 255 (cancel)", () => {
  assert.equal(checkCosign(raw(recordTx({ venue: "PumpSwap" }).tx), relayer.publicKey).ok, true);
  assert.equal(checkCosign(raw(recordTx({ level: 255 }).tx), relayer.publicKey).ok, true);
});

test("accepts set_level 1, 2 and 255", () => {
  for (const newLevel of [1, 2, 255]) {
    const refKey = Keypair.generate();
    const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel }));
    tx.partialSign(refKey);
    const r = checkCosign(raw(tx), relayer.publicKey);
    assert.equal(r.ok, true, `level ${newLevel}: ${r.reason}`);
  }
});

test("accepts close_reference with the relayer as payer (no other signer)", () => {
  const reference = referencePda(Keypair.generate().publicKey);
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(closeReferenceIx({ reference, payer: relayer.publicKey }));
  const r = checkCosign(raw(tx), relayer.publicKey);
  assert.equal(r.ok, true, r.reason);
});

test("accepts compute budget limit and price within the cap next to a Rung instruction", () => {
  const { tx } = recordTx({ before: [computeUnitLimitIx(50_000), computeUnitPriceIx(MAX_CU_PRICE_MICROLAMPORTS)] });
  const r = checkCosign(raw(tx), relayer.publicKey);
  assert.equal(r.ok, true, r.reason);
});

test("cosignBytes adds the relayer's signature and leaves the message byte-for-byte unchanged", async () => {
  const { tx } = recordTx();
  const before = Uint8Array.from(tx.serializeMessage());
  const out = await cosignBytes(raw(tx), keypairSigner(relayer));
  assert.equal(out.ok, true, out.reason);
  const back = Transaction.from(out.transaction);
  assert.deepEqual(Uint8Array.from(back.serializeMessage()), before);
  assert.equal(back.verifySignatures(true), true);
  assert.ok(back.signatures[0].publicKey.equals(relayer.publicKey));
});

// --- rejected ------------------------------------------------------------------------------------

test("rejects a System transfer from the relayer", () => {
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(
    SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 }),
  );
  expectRejected(raw(tx), /program .* is not allowed/);
});

test("rejects a System transfer appended to a valid record_reference", () => {
  const { tx } = recordTx({ extra: [SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })] });
  expectRejected(raw(tx), /program .* is not allowed/);
});

test("rejects when the fee payer is not the relayer", () => {
  const other = Keypair.generate().publicKey;
  const { tx } = recordTx({ payer: other });
  expectRejected(raw(tx), /fee payer is not the relayer/);
});

test("rejects buy_direct and unknown Rung instructions", () => {
  const refKey = Keypair.generate();
  const buyish = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add({
    programId: RUNG_PROGRAM_ID,
    keys: [{ pubkey: refKey.publicKey, isSigner: true, isWritable: false }],
    data: toBuffer(Uint8Array.from([...DIRECT_IX.buyDirect, 0])),
  });
  buyish.partialSign(refKey);
  expectRejected(raw(buyish), /Rung instruction .* not allowed/);
  const unknown = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add({ programId: RUNG_PROGRAM_ID, keys: [], data: toBuffer(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])) });
  expectRejected(raw(unknown), /Rung instruction .* not allowed/);
});

test("rejects more than three instructions", () => {
  const { tx } = recordTx({ before: [computeUnitLimitIx(50_000), computeUnitPriceIx(1n), computeUnitPriceIx(2n)] });
  assert.equal(tx.instructions.length, MAX_INSTRUCTIONS + 1);
  expectRejected(raw(tx), /at most 3 instructions/);
});

test("rejects a transaction with only compute budget instructions", () => {
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(computeUnitLimitIx(50_000));
  expectRejected(raw(tx), /no Rung instruction/);
});

test("rejects a compute unit price above the cap, and other compute budget instructions", () => {
  expectRejected(raw(recordTx({ before: [computeUnitPriceIx(MAX_CU_PRICE_MICROLAMPORTS + 1n)] }).tx), /compute unit price/);
  const heap = { programId: COMPUTE_BUDGET_PROGRAM_ID, keys: [], data: toBuffer(Uint8Array.from([1, 0, 0, 1, 0])) };
  expectRejected(raw(recordTx({ before: [heap] }).tx), /compute budget instruction .* not allowed/);
  const withAccount = { programId: COMPUTE_BUDGET_PROGRAM_ID, keys: [{ pubkey: relayer.publicKey, isSigner: false, isWritable: true }], data: computeUnitLimitIx(1000).data };
  expectRejected(raw(recordTx({ before: [withAccount] }).tx), /compute budget instruction .* accounts/);
});

test("rejects the relayer in any account slot other than the payer", () => {
  // relayer as the ref_key of set_level (signer slot 0)
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(
    setLevelIx({ refKey: relayer.publicKey, payer: relayer.publicKey, newLevel: 1 }),
  );
  expectRejected(raw(tx), /relayer .* only as the payer/);
  // relayer as the reference account of close_reference
  const close = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(closeReferenceIx({ reference: relayer.publicKey, payer: relayer.publicKey }));
  expectRejected(raw(close), /relayer .* only as the payer/);
});

test("rejects a Rung instruction whose payer slot is someone else (the relayer would pay only the fee, but the shape is wrong)", () => {
  const refKey = Keypair.generate();
  const other = Keypair.generate();
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: refKey.publicKey, payer: other.publicKey, newLevel: 1 }));
  tx.partialSign(refKey, other);
  expectRejected(raw(tx), /payer slot .* not the relayer/);
});

test("rejects a reference account that is not the ref_key's PDA", () => {
  const refKey = Keypair.generate();
  const ixx = setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1 });
  ixx.keys[2] = { ...ixx.keys[2], pubkey: Keypair.generate().publicKey };
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(ixx);
  tx.partialSign(refKey);
  expectRejected(raw(tx), /reference account/);
});

test("rejects wrong data lengths for the allowed Rung instructions", () => {
  const refKey = Keypair.generate();
  const ixx = setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1 });
  const long = { programId: ixx.programId, keys: ixx.keys, data: toBuffer(Uint8Array.from([...ixx.data, 0])) };
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(long);
  tx.partialSign(refKey);
  expectRejected(raw(tx), /data/);
});

test("rejects a missing or invalid ref_key signature", () => {
  const refKey = Keypair.generate();
  const unsigned = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1 }));
  expectRejected(raw(unsigned), /not signed/);
  const { tx } = recordTx();
  const bytes = raw(tx);
  // flip one byte of the ref_key's signature (second signature: 1 + 64 + 1 .. )
  bytes[1 + 64 + 5] ^= 0xff;
  expectRejected(bytes, /signature .* does not verify/);
});

test("rejects versioned transactions, with or without an address lookup table", () => {
  const refKey = Keypair.generate();
  const ixx = setLevelIx({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1 });
  const msg = new TransactionMessage({ payerKey: relayer.publicKey, recentBlockhash: blockhash, instructions: [ixx] }).compileToV0Message();
  const plain = new VersionedTransaction(msg);
  plain.sign([refKey]);
  expectRejected(plain.serialize(), /legacy/);
  msg.addressTableLookups.push({ accountKey: Keypair.generate().publicKey, writableIndexes: [0], readonlyIndexes: [] });
  const withAlt = new VersionedTransaction(msg);
  expectRejected(withAlt.serialize(), /legacy|lookup/);
});

test("rejects garbage and empty input", () => {
  expectRejected(Uint8Array.from([1, 2, 3]), /not a transaction/);
  expectRejected(new Uint8Array(0), /not a transaction/);
});

test("rejects duplicate account keys in a hand-made message", () => {
  // Build a valid record, then overwrite a non-payer account key with the relayer's key.
  const { tx } = recordTx();
  const bytes = raw(tx);
  const sigCount = bytes[0];
  const msgStart = 1 + 64 * sigCount;
  const keyCount = bytes[msgStart + 3];
  assert.ok(keyCount > 3);
  const lastKey = msgStart + 4 + 32 * (keyCount - 1);
  bytes.set(relayer.publicKey.toBytes(), lastKey);
  expectRejected(bytes, /twice|duplicate|signature/);
});

test("the relayer key never needs to be passed as a PublicKey of the same web3.js copy", () => {
  const { tx } = recordTx();
  const r = checkCosign(raw(tx), new PublicKey(relayer.publicKey.toBase58()));
  assert.equal(r.ok, true);
});

// --- mainnet: the relayer's own Jito tip --------------------------------------------------------

const tipAccount = Keypair.generate().publicKey;
const tipRules = { tipAccounts: [tipAccount], maxTipLamports: DEFAULT_RELAYER_TIP_MAX_LAMPORTS };
const tipIx = (lamports = 1_000, to = tipAccount, from = relayer.publicKey) => SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports });
const withTip = (bytes) => checkCosign(bytes, relayer.publicKey, tipRules);

test("mainnet tip rule: ONE System transfer from the relayer to a known Jito tip account, within the cap (default 5,000), placed last, next to an allowed Rung instruction", async () => {
  assert.equal(DEFAULT_RELAYER_TIP_MAX_LAMPORTS, 5_000n);
  for (const lamports of [1_000, 5_000]) {
    const r = withTip(raw(recordTx({ extra: [tipIx(lamports)] }).tx));
    assert.equal(r.ok, true, `${lamports}: ${r.reason}`);
  }
  assert.equal(withTip(raw(recordTx({ venue: "PumpSwap", extra: [tipIx()] }).tx)).ok, true);
  assert.equal(withTip(raw(recordTx({ before: [computeUnitPriceIx(1n)], extra: [tipIx()] }).tx)).ok, true);
  for (const newLevel of [1, 2, 255]) {
    const refKey = Keypair.generate();
    const tx = buildSetLevelTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel, recentBlockhash: blockhash, tip: { account: tipAccount, lamports: 1_000n } });
    tx.partialSign(refKey);
    const r = withTip(raw(tx));
    assert.equal(r.ok, true, `set_level ${newLevel}: ${r.reason}`);
  }
  const close = buildCloseReferenceTransaction({ references: [referencePda(Keypair.generate().publicKey)], payer: relayer.publicKey, recentBlockhash: blockhash, tip: { account: tipAccount, lamports: 1_000n } });
  assert.equal(withTip(raw(close)).ok, true);
  // The library's own record with a tip, co-signed.
  const refKey = Keypair.generate();
  const lib = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint, venue: "Curve", initialLevel: 0, recentBlockhash: blockhash, tip: { account: tipAccount, lamports: 1_000n } });
  lib.partialSign(refKey);
  const out = await cosignBytes(raw(lib), keypairSigner(relayer), tipRules);
  assert.equal(out.ok, true, out.reason);
  assert.equal(Transaction.from(out.transaction).verifySignatures(true), true);
  // The cap can be set lower or higher by the server.
  assert.equal(checkCosign(raw(recordTx({ extra: [tipIx(6_000)] }).tx), relayer.publicKey, { ...tipRules, maxTipLamports: 6_000n }).ok, true);
});

test("mainnet tip rule: refuses above the cap, to an unknown account, from another account, not last, two transfers, jitodontfront, a lone transfer, other System instructions; devnet refuses every System instruction", () => {
  const no = (bytes, pattern, rules = tipRules) => {
    const r = checkCosign(bytes, relayer.publicKey, rules);
    assert.equal(r.ok, false, `expected a rejection matching ${pattern}`);
    assert.match(r.reason, pattern);
  };
  no(raw(recordTx({ extra: [tipIx(5_001)] }).tx), /5001 lamports .* above the relayer tip cap of 5000/);
  no(raw(recordTx({ extra: [tipIx(1_000, Keypair.generate().publicKey)] }).tx), /not one of Jito's tip accounts/);
  const other = Keypair.generate();
  const fromOther = recordTx({ extra: [tipIx(1_000, tipAccount, other.publicKey)] }).tx;
  fromOther.partialSign(other);
  no(raw(fromOther), /from the relayer/);
  const { tx: notLast } = recordTx({ before: [tipIx()] });
  no(raw(notLast), /last instruction/);
  no(raw(recordTx({ extra: [tipIx(1_000), tipIx(2_000)] }).tx), /one System transfer|last instruction/);
  no(raw(recordTx({ extra: [jitoTipIx(relayer.publicKey, tipAccount, 1_000n)] }).tx), /exactly the relayer and the tip account/);
  const lone = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash }).add(tipIx());
  no(raw(lone), /no Rung instruction/);
  const create = SystemProgram.createAccount({ fromPubkey: relayer.publicKey, newAccountPubkey: Keypair.generate().publicKey, lamports: 1, space: 0, programId: RUNG_PROGRAM_ID });
  no(raw(recordTx({ extra: [create] }).tx), /System instruction tag 0 is not allowed|signer|signed/);
  no(raw(recordTx({ extra: [tipIx()] }).tx), /tip accounts are not known/, { ...tipRules, tipAccounts: [] });
  // Devnet (no tip rules): any System instruction, the tip included, is refused as before.
  const tipped = raw(recordTx({ extra: [tipIx()] }).tx);
  for (const devnet of [checkCosign(tipped, relayer.publicKey), checkCosign(tipped, relayer.publicKey, null), checkCosign(tipped, relayer.publicKey, undefined)]) {
    assert.equal(devnet.ok, false);
    assert.match(devnet.reason, /program .* is not allowed/);
  }
});
