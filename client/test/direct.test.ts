// The direct ladder: the user's buy transaction (curve and pool, both token
// programs, two rents), the record / level / close instructions, the
// reference PDA and the temporary wrapped-SOL account, the limit the program
// computes, account and event decoding, errors and transaction sizes, all
// against the vectors the Rust tests write (programs/rung/tests/client_vectors_direct.rs).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";

import {
  BPS_DENOMINATOR,
  MAX_VENUE_FEE_BPS,
  checkDirectArgs,
  rawQuote,
  DIRECT_FEE_BPS,
  DIRECT_IX,
  DIRECT_WSOL_SEED_KEY_BYTES,
  MAX_DIRECT_LIFETIME_SLOTS,
  REFERENCE_LIFETIME_SLOTS,
  FEE_RECIPIENT,
  LEVEL_CANCELLED,
  REFERENCE_RECORD_DISCRIMINATOR,
  REFERENCE_RECORD_LEN,
  RUNG_ERRORS,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
  associatedTokenAddress,
  buildDirectBuyInstructions,
  buildDirectBuyTransaction,
  buildCloseReferenceTransaction,
  buildLevelAndBuyBundle,
  buildRecordTransaction,
  buildSetLevelTransaction,
  canonicalPoolPda,
  JITO_DONT_FRONT,
  relayedTipIx,
  classifyFailure,
  closeReferenceIx,
  decodeReferenceRecord,
  decodeBuyDirectData,
  encodeDirectBuyArgs,
  directMinTokensOut,
  directTempWsol,
  directWsolSeed,
  parseEvents,
  recordReferenceIx,
  referencePda,
  setLevelIx,
  sha256,
  toHex,
  type DirectBuyArgs,
  type PoolAccounts,
  type RungEvent,
} from "../src/index";
import { CLIENT_DIR, idlFile, ixJson } from "./helpers";

const VECTORS = join(CLIENT_DIR, "test/vectors-direct.json");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function vectors(): any {
  if (!existsSync(VECTORS)) throw new Error("client/test/vectors-direct.json is missing: run `cargo test -p rung --test client_vectors_direct`");
  return JSON.parse(readFileSync(VECTORS, "utf8"));
}
const v = vectors();
const user = new PublicKey(v.inputs.user);
const refKey = new PublicKey(v.inputs.ref_key);
const payer = new PublicKey(v.inputs.payer);
const mint = new PublicKey(v.inputs.mint);
const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(9)).toBase58();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function argsOf(a: any): DirectBuyArgs {
  return {
    venue: a.venue,
    amount: BigInt(a.amount),
    expectedTokensSeen: BigInt(a.expected_tokens_seen),
    seenQuoteReserve: BigInt(a.seen_quote_reserve),
    seenBaseReserve: BigInt(a.seen_base_reserve),
    capBps: a.cap_bps,
    rungsBps: a.rungs_bps,
    signSlot: BigInt(a.sign_slot),
    validUntilSlot: BigInt(a.valid_until_slot),
    refKey: new PublicKey(a.ref_key),
    feeBps: a.fee_bps,
  };
}

function poolFor(tokenProgram: PublicKey): PoolAccounts {
  const address = canonicalPoolPda(mint);
  return {
    address,
    baseTokenAccount: associatedTokenAddress(address, mint, tokenProgram),
    quoteTokenAccount: associatedTokenAddress(address, WSOL_MINT, TOKEN_PROGRAM_ID),
  };
}

const size = (tx: Transaction) => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;

test("sha256 equals node:crypto", () => {
  for (const n of [0, 55, 56, 64, 119, 1000]) {
    const data = Uint8Array.from({ length: n }, (_, i) => (i * 7 + n) & 0xff);
    assert.equal(toHex(sha256(data)), createHash("sha256").update(data).digest("hex"));
  }
});

test("PDAs and the temporary wrapped-SOL account equal Rust's", async () => {
  assert.equal(referencePda(refKey).toBase58(), v.pdas.reference);
  assert.equal(directTempWsol(user, refKey).toBase58(), v.pdas.temp_wsol);
  assert.ok(directTempWsol(user, refKey).equals(await PublicKey.createWithSeed(user, directWsolSeed(refKey), TOKEN_PROGRAM_ID)));
  assert.equal(canonicalPoolPda(mint).toBase58(), v.pdas.canonical_pool);
});

test("the temporary wrapped-SOL seed and address equal the program's, one per order", async () => {
  assert.equal(DIRECT_WSOL_SEED_KEY_BYTES, v.constants.direct_wsol_seed_key_bytes);
  assert.ok(v.pdas.wsol_seeds.length >= 4);
  for (const c of v.pdas.wsol_seeds) {
    const [u, k] = [new PublicKey(c.user), new PublicKey(c.ref_key)];
    assert.equal(directWsolSeed(k), c.seed);
    assert.match(c.seed, /^[0-9a-f]{32}$/);
    assert.equal(directTempWsol(u, k).toBase58(), c.address);
    assert.ok((await PublicKey.createWithSeed(u, c.seed, TOKEN_PROGRAM_ID)).equals(directTempWsol(u, k)));
  }
  const other = Keypair.generate().publicKey;
  assert.notEqual(directTempWsol(user, other).toBase58(), directTempWsol(user, refKey).toBase58());
  // The old fixed address (one per user) is not used any more.
  assert.notEqual(directTempWsol(user, refKey).toBase58(), v.pdas.old_fixed_temp_wsol);
  // The pool transaction creates and pays from the order's address.
  const tx = buildDirectBuyInstructions({
    user,
    mint,
    tokenProgram: TOKEN_PROGRAM_ID,
    args: argsOf(v.buys.pool_spl.args),
    buybackRecipient: new PublicKey(v.inputs.buyback_wsol),
    pool: poolFor(TOKEN_PROGRAM_ID),
    tokenAccountRent: 2_039_280n,
  });
  const used = tx.flatMap((i) => i.keys.map((k) => k.pubkey.toBase58()));
  assert.ok(used.includes(directTempWsol(user, refKey).toBase58()));
  assert.ok(!used.includes(v.pdas.old_fixed_temp_wsol));
  assert.equal(tx.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 3).length, 1, "one createAccountWithSeed");
});

const markets = [
  ["curve_spl", TOKEN_PROGRAM_ID, undefined],
  ["curve_2022", TOKEN_2022_PROGRAM_ID, undefined],
  ["pool_spl", TOKEN_PROGRAM_ID, poolFor(TOKEN_PROGRAM_ID)],
  ["pool_2022", TOKEN_2022_PROGRAM_ID, poolFor(TOKEN_2022_PROGRAM_ID)],
] as const;

test("the user's buy transaction equals Rust's on four markets and two rents, and fits a legacy transaction", () => {
  for (const [name, tokenProgram, pool] of markets) {
    const c = v.buys[name];
    for (const r of c.by_rent) {
      const params = {
        user,
        mint,
        tokenProgram,
        args: argsOf(c.args),
        buybackRecipient: new PublicKey(pool ? v.inputs.buyback_wsol : v.inputs.buyback_recipient),
        pool,
        tokenAccountRent: BigInt(r.token_account_rent),
        computeUnitLimit: v.constants.cu_limit,
        computeUnitPriceMicroLamports: 1n,
        jitoTip: { account: new PublicKey(v.constants.jito_tip_account), lamports: 1_000n },
      };
      const ixs = buildDirectBuyInstructions(params);
      assert.deepEqual(ixs.map(ixJson), r.instructions, `${name} rent ${r.token_account_rent}`);
      const tx = buildDirectBuyTransaction({ ...params, recentBlockhash: BLOCKHASH });
      assert.equal(tx.compileMessage().header.numRequiredSignatures, 1, "one signature: the user's");
      assert.equal(size(tx), r.size);
      assert.ok(size(tx) <= 1232, `${name}: ${size(tx)} bytes`);
    }
  }
});

test("the Jito tip is the last instruction, so it is paid only if the buy lands", () => {
  for (const [name, tokenProgram, pool] of markets) {
    const ixs = buildDirectBuyInstructions({
      user,
      mint,
      tokenProgram,
      args: argsOf(v.buys[name].args),
      buybackRecipient: new PublicKey(pool ? v.inputs.buyback_wsol : v.inputs.buyback_recipient),
      pool,
      tokenAccountRent: 2_039_280n,
      jitoTip: { account: new PublicKey(v.constants.jito_tip_account), lamports: 1_000n },
    });
    const buyAt = ixs.findIndex((i) => toHex(i.data.subarray(0, 8)) === toHex(Uint8Array.from(DIRECT_IX.buyDirect)));
    assert.ok(buyAt >= 0);
    assert.equal(ixs[ixs.length - 1].programId.toBase58(), "11111111111111111111111111111111");
    // No SetAuthority (6) and no Approve (4) anywhere.
    for (const i of ixs) if (i.programId.equals(TOKEN_PROGRAM_ID)) assert.ok(![4, 6, 13].includes(i.data[0]));
  }
});

test("the buy builder refuses what the program would refuse", () => {
  const c = v.buys.curve_spl;
  const base = { user, mint, tokenProgram: TOKEN_PROGRAM_ID, buybackRecipient: new PublicKey(v.inputs.buyback_recipient), tokenAccountRent: 2_039_280n };
  const a = argsOf(c.args);
  for (const [what, args] of [
    ["unsorted rungs", { ...a, rungsBps: [300, 100, 500] }],
    ["rung 0", { ...a, rungsBps: [0, 100, 500] }],
    ["rung 10,001", { ...a, rungsBps: [100, 300, 10_001] }],
    ["cap 0", { ...a, capBps: 0 }],
    ["fee", { ...a, feeBps: 1 }],
    ["lifetime", { ...a, validUntilSlot: a.signSlot + MAX_DIRECT_LIFETIME_SLOTS + 1n }],
    ["lifetime 301", { ...a, validUntilSlot: a.signSlot + 301n }],
    ["amount", { ...a, amount: 999_999n }],
  ] as const) {
    assert.throws(() => buildDirectBuyInstructions({ ...base, args: args as DirectBuyArgs }), RangeError, what);
  }
  assert.throws(() => buildDirectBuyInstructions({ ...base, args: { ...a, venue: "PumpSwap" } }), /pool/);
  // The longest lifetime is accepted.
  buildDirectBuyInstructions({ ...base, args: { ...a, validUntilSlot: a.signSlot + MAX_DIRECT_LIFETIME_SLOTS } });
});

test("the seen quote must lie within the fee band of the seen reserves, as the program checks it (review 3)", () => {
  const c = v.buys.curve_spl;
  const base = { user, mint, tokenProgram: TOKEN_PROGRAM_ID, buybackRecipient: new PublicKey(v.inputs.buyback_recipient), tokenAccountRent: 2_039_280n };
  const a = argsOf(c.args);
  const raw = rawQuote(a.amount, { virtualQuoteReserves: a.seenQuoteReserve, virtualTokenReserves: a.seenBaseReserve });
  const lowest = (raw * (BPS_DENOMINATOR - MAX_VENUE_FEE_BPS) + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR;
  checkDirectArgs(a);
  for (const expected of [raw, lowest]) {
    checkDirectArgs({ ...a, expectedTokensSeen: expected });
    buildDirectBuyInstructions({ ...base, args: { ...a, expectedTokensSeen: expected } });
  }
  for (const [what, args] of [
    ["above the fee-free quote", { ...a, expectedTokensSeen: raw + 1n }],
    ["more than MAX_VENUE_FEE_BPS below it", { ...a, expectedTokensSeen: lowest - 1n }],
    ["reserves saying twice the tokens (PoC 2)", { ...a, seenBaseReserve: a.seenBaseReserve * 2n }],
    ["an absurd quote reserve", { ...a, seenQuoteReserve: (1n << 64n) - 1n }],
    ["no tokens at the seen reserves", { ...a, seenBaseReserve: 0n }],
  ] as const) {
    assert.throws(() => checkDirectArgs(args), RangeError, what);
    assert.throws(() => buildDirectBuyInstructions({ ...base, args }), RangeError, what);
  }
});

test("record, set_level and close equal Rust's", () => {
  const rec = recordReferenceIx({ refKey, payer, mint, venue: "Curve", initialLevel: 0 });
  assert.deepEqual(ixJson(rec), v.records.curve_level_0.instruction);
  const recPool = recordReferenceIx({ refKey, payer, mint, venue: "PumpSwap", initialLevel: LEVEL_CANCELLED, pool: poolFor(TOKEN_PROGRAM_ID) });
  assert.deepEqual(ixJson(recPool), v.records.pool_level_255.instruction);
  assert.deepEqual(ixJson(setLevelIx({ refKey, payer, newLevel: 2 })), v.records.set_level_2);
  assert.deepEqual(ixJson(closeReferenceIx({ reference: referencePda(refKey), payer })), v.records.close);
  assert.throws(() => recordReferenceIx({ refKey, payer, mint, venue: "Curve", initialLevel: 1 }), /level/);
  assert.throws(() => setLevelIx({ refKey, payer, newLevel: 0 }), /level/);
});

test("the record transaction has two signers and the payer pays", () => {
  const tx = buildRecordTransaction({ refKey, payer, mint, venue: "Curve", initialLevel: 0, recentBlockhash: BLOCKHASH });
  const m = tx.compileMessage();
  assert.equal(m.header.numRequiredSignatures, 2);
  assert.ok(m.accountKeys[0].equals(payer));
  assert.equal(size(tx), v.records.curve_level_0.size);
});

test("relayed transactions may carry the relayer's own Jito tip: a plain transfer from the payer, last, without jitodontfront", () => {
  const tipAccount = Keypair.generate().publicKey;
  const tip = { account: tipAccount, lamports: 1_000n };
  const isTip = (i: Transaction["instructions"][number]) => i.programId.equals(SystemProgram.programId);
  const check = (tx: Transaction, rungIxs: number) => {
    assert.equal(tx.instructions.length, rungIxs + 1);
    const last = tx.instructions[tx.instructions.length - 1];
    assert.ok(isTip(last), "the tip is the last instruction");
    assert.equal(tx.instructions.filter(isTip).length, 1);
    assert.deepEqual(
      last.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      [
        [payer.toBase58(), true, true],
        [tipAccount.toBase58(), false, true],
      ],
      "from the payer to the tip account, nothing else (no jitodontfront)",
    );
    assert.equal(last.data.readUInt32LE(0), 2);
    assert.equal(last.data.readBigUInt64LE(4), 1_000n);
    const m = tx.compileMessage();
    assert.ok(m.accountKeys[0].equals(payer), "the payer pays the fee");
    assert.ok(!m.accountKeys.some((k) => k.equals(JITO_DONT_FRONT)));
    assert.ok(!m.accountKeys.some((k) => k.toBase58().startsWith("jitodontfront")));
  };
  const rec = buildRecordTransaction({ refKey, payer, mint, venue: "Curve", initialLevel: 0, recentBlockhash: BLOCKHASH, tip });
  check(rec, 1);
  assert.equal(toHex(rec.instructions[0].data), toHex(recordReferenceIx({ refKey, payer, mint, venue: "Curve", initialLevel: 0 }).data), "the instruction itself is unchanged");
  const pool = buildRecordTransaction({ refKey, payer, mint, venue: "PumpSwap", initialLevel: 0, pool: poolFor(TOKEN_PROGRAM_ID), recentBlockhash: BLOCKHASH, tip });
  check(pool, 1);
  assert.ok(size(pool) <= 1232);
  const level = buildSetLevelTransaction({ refKey, payer, newLevel: 2, recentBlockhash: BLOCKHASH, tip });
  check(level, 1);
  assert.deepEqual(ixJson(level.instructions[0]), v.records.set_level_2, "set_level as Rust builds it");
  const close = buildCloseReferenceTransaction({ references: [referencePda(refKey), referencePda(user)], payer, recentBlockhash: BLOCKHASH, tip });
  check(close, 2);
  assert.deepEqual(ixJson(close.instructions[0]), v.records.close);

  // Without a tip: exactly the instruction(s), as before.
  assert.equal(buildRecordTransaction({ refKey, payer, mint, venue: "Curve", initialLevel: 0, recentBlockhash: BLOCKHASH }).instructions.length, 1);
  assert.equal(buildSetLevelTransaction({ refKey, payer, newLevel: 1, recentBlockhash: BLOCKHASH }).instructions.length, 1);
  assert.equal(buildCloseReferenceTransaction({ references: [referencePda(refKey)], payer, recentBlockhash: BLOCKHASH }).instructions.length, 1);
  assert.throws(() => buildCloseReferenceTransaction({ references: [], payer, recentBlockhash: BLOCKHASH }), /at least one/);
  assert.throws(() => buildSetLevelTransaction({ refKey, payer, newLevel: 3, recentBlockhash: BLOCKHASH }), /level/);
  assert.throws(() => buildRecordTransaction({ refKey, payer, mint, venue: "Curve", initialLevel: 0, recentBlockhash: BLOCKHASH, tip: { account: tipAccount, lamports: 0n } }), /tip/);
  // The helper: a plain transfer, never the buy's marker.
  const plain = relayedTipIx(payer, tipAccount, 1_000n);
  assert.equal(plain.keys.length, 2);
});

test("the level-and-buy bundle puts set_level first and the buy second", () => {
  const buyTx = buildDirectBuyTransaction({
    user,
    mint,
    tokenProgram: TOKEN_PROGRAM_ID,
    args: argsOf(v.buys.curve_spl.args),
    buybackRecipient: new PublicKey(v.inputs.buyback_recipient),
    tokenAccountRent: 2_039_280n,
    recentBlockhash: BLOCKHASH,
  });
  const bundle = buildLevelAndBuyBundle({ refKey, payer, newLevel: 1, recentBlockhash: BLOCKHASH, buyTransaction: buyTx });
  assert.equal(bundle.length, 2);
  assert.equal(toHex(bundle[0].instructions[0].data.subarray(0, 8)), toHex(Uint8Array.from(DIRECT_IX.setLevel)));
  assert.equal(bundle[1], buyTx);
  assert.throws(() => buildLevelAndBuyBundle({ refKey, payer, newLevel: 3, recentBlockhash: BLOCKHASH, buyTransaction: buyTx }), /level/);
});

test("the limit the client computes equals the program's", () => {
  const args = argsOf(v.limits.args);
  for (const c of v.limits.cases) {
    const ref = { quoteReserve: BigInt(c.reference_quote), baseReserve: BigInt(c.reference_base) };
    if (c.min_tokens_out === "error") assert.throws(() => directMinTokensOut(args, ref, c.rung_index));
    else assert.equal(directMinTokensOut(args, ref, c.rung_index).toString(), c.min_tokens_out);
  }
});

test("ReferenceRecord decodes", () => {
  const data = Uint8Array.from(v.account.data.match(/../g).map((b: string) => parseInt(b, 16)));
  assert.equal(data.length, REFERENCE_RECORD_LEN);
  assert.equal(REFERENCE_RECORD_LEN, v.constants.reference_record_len);
  const r = decodeReferenceRecord(data);
  const d = v.account.decoded;
  assert.deepEqual(
    [r.mint.toBase58(), r.venue, r.quoteReserve.toString(), r.baseReserve.toString(), r.slot.toString(), r.level, r.levelSlot.toString(), r.payer.toBase58(), r.bump],
    [d.mint, d.venue, d.quoteReserve, d.baseReserve, d.slot, d.level, d.levelSlot, d.payer, d.bump],
  );
  const wrong = data.slice();
  wrong[0] ^= 1;
  assert.throws(() => decodeReferenceRecord(wrong));
});

function plain(e: RungEvent): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(e).map(([k, x]) => [k, typeof x === "bigint" ? x.toString() : typeof x === "object" && x && "toBase58" in x ? x.toBase58() : x]),
  );
}

for (const c of v.logs) {
  test(`DirectFilled in the ${c.name} logs`, () => {
    assert.equal(c.events.length, 1);
    assert.deepEqual(parseEvents(c.logs).map(plain), c.events);
  });
}

for (const c of v.errors) {
  test(`classifies the direct ${c.name} failure`, () => {
    const f = classifyFailure(c.err, c.logs, c.program_ids.map((k: string) => new PublicKey(k)));
    assert.equal(f.kind, c.expected.kind);
    assert.equal(f.code, c.expected.code);
    assert.equal(f.programId?.toBase58(), c.expected.program);
  });
}

test("direct constants equal the program's and the IDL's", () => {
  assert.equal(FEE_RECIPIENT.toBase58(), v.constants.fee_recipient);
  assert.equal(DIRECT_FEE_BPS, v.constants.direct_fee_bps);
  assert.equal(MAX_DIRECT_LIFETIME_SLOTS.toString(), v.constants.max_direct_lifetime_slots);
  assert.equal(REFERENCE_LIFETIME_SLOTS.toString(), v.constants.reference_lifetime_slots);
  assert.ok(REFERENCE_LIFETIME_SLOTS > MAX_DIRECT_LIFETIME_SLOTS, "a record outlives every buy it can affect");
  assert.equal(RUNG_ERRORS[6028], "DirectLifetimeTooLong");
  assert.equal(RUNG_ERRORS[6030], "OrderCancelled");
  const idl = JSON.parse(idlFile());
  const ix = Object.fromEntries(idl.instructions.map((i: { name: string; discriminator: number[] }) => [i.name, i.discriminator]));
  assert.deepEqual(
    [ix.record_reference, ix.set_level, ix.close_reference, ix.buy_direct],
    [DIRECT_IX.recordReference, DIRECT_IX.setLevel, DIRECT_IX.closeReference, DIRECT_IX.buyDirect],
  );
  assert.deepEqual(idl.accounts.find((a: { name: string }) => a.name === "ReferenceRecord").discriminator, REFERENCE_RECORD_DISCRIMINATOR);
});

test("a fresh one-time key works as ref_key (it holds no SOL)", () => {
  const k = Keypair.generate().publicKey;
  assert.ok(PublicKey.isOnCurve(k.toBytes()));
  assert.ok(!PublicKey.isOnCurve(referencePda(k).toBytes()));
});

test("buy_direct data decodes back to the signed arguments (the encoder's inverse)", () => {
  const args: DirectBuyArgs = {
    venue: "PumpSwap",
    amount: 10_000_000n,
    expectedTokensSeen: 687_000_000n,
    seenQuoteReserve: 709_000_000_000n,
    seenBaseReserve: 50_469_052_855_248n,
    capBps: 1500,
    rungsBps: [50, 66, 263],
    signSlot: 480_208_980n,
    validUntilSlot: 480_209_130n,
    refKey: Keypair.generate().publicKey,
    feeBps: DIRECT_FEE_BPS,
  };
  const data = Uint8Array.from([...DIRECT_IX.buyDirect, ...encodeDirectBuyArgs(args)]);
  const back = decodeBuyDirectData(data);
  assert.ok(back);
  assert.equal(back.refKey.toBase58(), args.refKey.toBase58());
  assert.deepEqual({ ...back, refKey: null }, { ...args, refKey: null });
  assert.equal(decodeBuyDirectData(Uint8Array.from([...DIRECT_IX.setLevel, 1])), null, "another instruction");
  assert.throws(() => decodeBuyDirectData(data.slice(0, 40)), /too short/);
});
