// The direct ladder (programs/rung/src/direct.rs): the user signs ONE buy
// transaction and is the buyer in it. It carries the whole ladder (three rungs
// and a cap); the rung that applies is the level of a fresh reference record
// that the app's one-time `ref_key` writes after the user signed (rung 0
// without one). The program holds no funds, no approvals and no state per
// order; the app sends the same signed transaction again until it lands or
// expires. A held copy cannot get a wider rung by waiting.
//
// The user's buy transaction, in this order:
//   curve: [CU limit, CU price, buy_direct, Jito tip]
//   pool:  [CU limit, CU price, createAccountWithSeed (temporary wrapped-SOL
//           account, owner SPL Token), InitializeAccount3 (native mint, owner =
//           user), buy_direct, CloseAccount (to the user, signed by the user),
//           Jito tip]
// The tip is the last instruction: if the buy fails, the whole transaction
// fails and no tip is paid. No SetAuthority and no Approve anywhere.
//
// The record transaction [record_reference] and the level transaction
// [set_level] are signed by the ref_key and paid by a payer (the relayer). They may carry the
// payer's own Jito tip as their last instruction (a plain transfer, no jitodontfront) so that
// each can go to the block engine as a bundle of one.
// Rents differ between clusters: the caller fetches them and passes them in.
//
// Not here: the sender that resubmits the buy (a later task).

import { AccountMeta, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

import { enumName } from "./accounts";
import { Reader, concat, startsWith, toBuffer, toHex, u16, u64, u8 } from "./bytes";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  DIRECT_FEE_BPS,
  DIRECT_IX,
  DIRECT_WSOL_SEED_KEY_BYTES,
  FEE_RECIPIENT,
  LEVEL_CANCELLED,
  MAX_DIRECT_BPS,
  MAX_DIRECT_LIFETIME_SLOTS,
  MAX_VENUE_FEE_BPS,
  MIN_ORDER_LAMPORTS,
  REFERENCE_RECORD_DISCRIMINATOR,
  REFERENCE_SEED,
  RUNG_PROGRAM_ID,
  SPL_TOKEN_ACCOUNT_LEN,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VENUES,
  WSOL_MINT,
  type Venue,
} from "./constants";
import {
  PoolAccounts,
  closeTokenAccountIx,
  computeUnitLimitIx,
  computeUnitPriceIx,
  pumpBuyAccounts,
  pumpSwapBuyAccounts,
} from "./instructions";
import { jitoTipIx, relayedTipIx } from "./jito";
import { associatedTokenAddress, bondingCurvePda, canonicalPoolPda } from "./pdas";
import { minTokensForRung, quotesAgree, rawQuote } from "./quote";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const ix = (programId: PublicKey, keys: AccountMeta[], data: Uint8Array) =>
  new TransactionInstruction({ programId, keys, data: toBuffer(data) });

// --- sha256 (FIPS 180-4), no Node APIs ---------------------------------------------------

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** sha256 of `data`. */
export function sha256(data: Uint8Array): Uint8Array {
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(data.length) * 8n, false);
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const wv = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < padded.length; block += 64) {
    for (let t = 0; t < 16; t++) wv[t] = view.getUint32(block + 4 * t, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(wv[t - 15], 7) ^ rotr(wv[t - 15], 18) ^ (wv[t - 15] >>> 3);
      const s1 = rotr(wv[t - 2], 17) ^ rotr(wv[t - 2], 19) ^ (wv[t - 2] >>> 10);
      wv[t] = (wv[t - 16] + s0 + wv[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + wv[t]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    const add = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i] + add[i]) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((x, i) => outView.setUint32(4 * i, x, false));
  return out;
}

// --- addresses ---------------------------------------------------------------------------------

/** Rung: `["ref", ref_key]`, the reference record of one buy. */
export const referencePda = (refKey: PublicKey) =>
  PublicKey.findProgramAddressSync([REFERENCE_SEED, refKey.toBytes()], RUNG_PROGRAM_ID)[0];

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/**
 * Seed of an order's temporary wrapped-SOL account (`direct.rs` `direct_wsol_seed`): the lowercase hex of the
 * ref_key's first 16 bytes, 32 ASCII characters. One address per order, so nobody can block a user's pool buys
 * by funding a fixed address in advance.
 */
export const directWsolSeed = (refKey: PublicKey) => toHex(refKey.toBytes().subarray(0, DIRECT_WSOL_SEED_KEY_BYTES));

/** The temporary wrapped-SOL account of a pool buy: `createWithSeed(user, directWsolSeed(refKey), SPL Token)`. */
export const directTempWsol = (user: PublicKey, refKey: PublicKey) =>
  new PublicKey(sha256(concat(user.toBytes(), ascii(directWsolSeed(refKey)), TOKEN_PROGRAM_ID.toBytes())));

// --- the limit ------------------------------------------------------------------------------------

/** The signed arguments of `buy_direct` (programs/rung/src/state.rs `DirectBuyArgs`). */
export interface DirectBuyArgs {
  venue: Venue;
  /** Lamports the buy spends. */
  amount: bigint;
  /** Tokens the user's quote showed for `amount`, fees included. */
  expectedTokensSeen: bigint;
  /** The reserves that quote was computed from (quote = lamports side, base = tokens). */
  seenQuoteReserve: bigint;
  seenBaseReserve: bigint;
  /** Most the buy may pay above the seen price, in basis points (1..=10,000). */
  capBps: number;
  /** Three rungs, 1..=10,000, non-decreasing. Rung `level` of the record applies; rung 0 without one. */
  rungsBps: [number, number, number] | number[];
  signSlot: bigint;
  /** At most `MAX_DIRECT_LIFETIME_SLOTS` (300) slots after `signSlot`. */
  validUntilSlot: bigint;
  /** The app's one-time key whose record gives the fresh price and the level. */
  refKey: PublicKey;
  /** Must equal `DIRECT_FEE_BPS`. */
  feeBps: number;
}

/** Refuses arguments the program would refuse (apart from the slot checks it makes when the buy lands). */
export function checkDirectArgs(a: DirectBuyArgs) {
  if (a.validUntilSlot < a.signSlot || a.validUntilSlot - a.signSlot > MAX_DIRECT_LIFETIME_SLOTS) {
    throw new RangeError(`valid_until_slot must be 0..=${MAX_DIRECT_LIFETIME_SLOTS} slots after sign_slot`);
  }
  const inRange = (bps: number) => Number.isInteger(bps) && bps >= 1 && bps <= MAX_DIRECT_BPS;
  if (a.rungsBps.length !== 3 || !inRange(a.capBps) || !a.rungsBps.every(inRange) || a.rungsBps[0] > a.rungsBps[1] || a.rungsBps[1] > a.rungsBps[2]) {
    throw new RangeError("cap and rungs must be 1..=10,000 bps, rungs non-decreasing");
  }
  if (a.feeBps !== DIRECT_FEE_BPS) throw new RangeError(`fee rate must be ${DIRECT_FEE_BPS} bps`);
  if (a.amount < MIN_ORDER_LAMPORTS) throw new RangeError("amount below the minimum");
  if (a.expectedTokensSeen <= 0n) throw new RangeError("expected tokens must be above zero");
  // `direct.rs` `check_seen_quote`: the seen quote must come from the seen reserves, within
  // `open_order`'s band (never above the fee-free quote, at most MAX_VENUE_FEE_BPS below it).
  let rawSeen: bigint;
  try {
    rawSeen = rawQuote(a.amount, { virtualQuoteReserves: a.seenQuoteReserve, virtualTokenReserves: a.seenBaseReserve });
  } catch {
    throw new RangeError("the seen reserves give no quote");
  }
  if (rawSeen === 0n) throw new RangeError("the seen reserves give no tokens");
  if (!quotesAgree(a.expectedTokensSeen, rawSeen)) {
    throw new RangeError(
      `the seen quote (${a.expectedTokensSeen}) is not within ${MAX_VENUE_FEE_BPS} bps below the fee-free quote of the seen reserves (${rawSeen})`,
    );
  }
}

/**
 * The fewest tokens the program will accept for rung `rungIndex` against the
 * reference reserves (`direct.rs` `direct_min_tokens`): the classic
 * two-reference rule, the seen quote scaled to the reference with the
 * fee-free quote. Never looser than the cap.
 */
export function directMinTokensOut(a: DirectBuyArgs, reference: { quoteReserve: bigint; baseReserve: bigint }, rungIndex: number): bigint {
  const rung = a.rungsBps[rungIndex];
  if (rung === undefined) throw new RangeError("rung index out of range");
  const rawSeen = rawQuote(a.amount, { virtualQuoteReserves: a.seenQuoteReserve, virtualTokenReserves: a.seenBaseReserve });
  if (rawSeen === 0n) throw new RangeError("the seen reserves give no tokens");
  let rawRef = 0n;
  try {
    rawRef = rawQuote(a.amount, { virtualQuoteReserves: reference.quoteReserve, virtualTokenReserves: reference.baseReserve });
  } catch {
    rawRef = 0n;
  }
  const atRef = (a.expectedTokensSeen * rawRef) / rawSeen;
  if (atRef > (1n << 64n) - 1n) throw new RangeError("overflow");
  return minTokensForRung(a.expectedTokensSeen, atRef, rung, a.capBps);
}

/** Borsh `DirectBuyArgs`, in the struct's field order. */
export function encodeDirectBuyArgs(a: DirectBuyArgs): Uint8Array {
  const venue = VENUES.indexOf(a.venue);
  if (venue < 0) throw new Error(`unknown venue ${a.venue}`);
  return concat(
    u8(venue),
    u64(a.amount),
    u64(a.expectedTokensSeen),
    u64(a.seenQuoteReserve),
    u64(a.seenBaseReserve),
    u16(a.capBps),
    u16(a.rungsBps[0]),
    u16(a.rungsBps[1]),
    u16(a.rungsBps[2]),
    u64(a.signSlot),
    u64(a.validUntilSlot),
    a.refKey.toBytes(),
    u16(a.feeBps),
  );
}

/**
 * The arguments inside a `buy_direct` instruction's data (discriminator included), the inverse of `encodeDirectBuyArgs`;
 * null when the data is not `buy_direct`. Used to read a landed buy back from the chain.
 */
export function decodeBuyDirectData(data: Uint8Array): DirectBuyArgs | null {
  if (!startsWith(data, DIRECT_IX.buyDirect)) return null;
  const rd = new Reader(data, 8);
  return {
    venue: enumName(VENUES, rd.u8(), "Venue"),
    amount: rd.u64(),
    expectedTokensSeen: rd.u64(),
    seenQuoteReserve: rd.u64(),
    seenBaseReserve: rd.u64(),
    capBps: rd.u16(),
    rungsBps: [rd.u16(), rd.u16(), rd.u16()],
    signSlot: rd.u64(),
    validUntilSlot: rd.u64(),
    refKey: rd.pubkey(),
    feeBps: rd.u16(),
  };
}

// --- buy_direct -----------------------------------------------------------------------------------

export interface DirectBuyParams {
  user: PublicKey;
  mint: PublicKey;
  /** Token program of the target mint. */
  tokenProgram: PublicKey;
  args: DirectBuyArgs;
  /** Curve: one of pump's buyback wallets; pool: the wrapped-SOL account of one of PumpSwap's. */
  buybackRecipient: PublicKey;
  /** Required when `args.venue` is `PumpSwap`. */
  pool?: PoolAccounts;
}

/** `buy_direct`; the venue's 17 buy accounts follow with the user as the buyer. */
export function buyDirectIx(p: DirectBuyParams): TransactionInstruction {
  checkDirectArgs(p.args);
  let buy: AccountMeta[];
  if (p.args.venue === "PumpSwap") {
    if (!p.pool) throw new Error("a PumpSwap buy needs the pool's accounts");
    if (!p.pool.address.equals(canonicalPoolPda(p.mint))) throw new Error("pool is not the canonical PumpSwap pool of this mint");
    buy = pumpSwapBuyAccounts({ buyer: p.user, mint: p.mint, tokenProgram: p.tokenProgram, pool: p.pool, buybackWsolAccount: p.buybackRecipient, buyerSigns: false });
    buy[6] = w(directTempWsol(p.user, p.args.refKey)); // the order's temporary wrapped-SOL account pays
  } else {
    buy = pumpBuyAccounts({ buyer: p.user, mint: p.mint, tokenProgram: p.tokenProgram, buybackRecipient: p.buybackRecipient, buyerSigns: false });
  }
  return ix(
    RUNG_PROGRAM_ID,
    [
      w(p.user, true),
      r(p.mint),
      w(associatedTokenAddress(p.user, p.mint, p.tokenProgram)),
      r(referencePda(p.args.refKey)),
      r(FEE_RECIPIENT),
      r(p.tokenProgram),
      r(ASSOCIATED_TOKEN_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
      ...buy,
    ],
    concat(Uint8Array.from(DIRECT_IX.buyDirect), encodeDirectBuyArgs(p.args)),
  );
}

/** SPL Token `InitializeAccount3` (tag 18). */
const initializeAccount3Ix = (account: PublicKey, mint: PublicKey, owner: PublicKey) =>
  ix(TOKEN_PROGRAM_ID, [w(account), r(mint)], concat(u8(18), owner.toBytes()));

export interface DirectBuyTxParams extends DirectBuyParams {
  /** Rent-exempt minimum of a 165-byte token account on the target cluster, fetched by the caller (pool path). */
  tokenAccountRent: bigint;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: bigint;
  /** Placed last, so it is paid only if the buy lands. */
  jitoTip?: { account: PublicKey; lamports: bigint };
}

/** All instructions of the user's one buy transaction. */
export function buildDirectBuyInstructions(p: DirectBuyTxParams): TransactionInstruction[] {
  if (p.tokenAccountRent <= 0n) throw new RangeError("token account rent must come from the cluster");
  const ixs: TransactionInstruction[] = [];
  if (p.computeUnitLimit !== undefined) ixs.push(computeUnitLimitIx(p.computeUnitLimit));
  if (p.computeUnitPriceMicroLamports !== undefined) ixs.push(computeUnitPriceIx(p.computeUnitPriceMicroLamports));
  const buy = buyDirectIx(p);
  if (p.args.venue === "PumpSwap") {
    const temp = directTempWsol(p.user, p.args.refKey);
    const lamports = p.args.amount + p.tokenAccountRent;
    if (lamports > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("amount too large for web3.js");
    ixs.push(
      SystemProgram.createAccountWithSeed({
        fromPubkey: p.user,
        newAccountPubkey: temp,
        basePubkey: p.user,
        seed: directWsolSeed(p.args.refKey),
        lamports: Number(lamports),
        space: SPL_TOKEN_ACCOUNT_LEN,
        programId: TOKEN_PROGRAM_ID,
      }),
      initializeAccount3Ix(temp, WSOL_MINT, p.user),
      buy,
      closeTokenAccountIx({ account: temp, destination: p.user, owner: p.user, tokenProgram: TOKEN_PROGRAM_ID }),
    );
  } else {
    ixs.push(buy);
  }
  if (p.jitoTip) ixs.push(jitoTipIx(p.user, p.jitoTip.account, p.jitoTip.lamports));
  return ixs;
}

/** The user's one buy transaction (legacy; fee payer and only signer: the user), unsigned. */
export function buildDirectBuyTransaction(p: DirectBuyTxParams & { recentBlockhash: string }): Transaction {
  return new Transaction({ feePayer: p.user, recentBlockhash: p.recentBlockhash }).add(...buildDirectBuyInstructions(p));
}

// --- record_reference, set_level, close_reference ------------------------------------------------

/** `record_reference(venue, initial_level)`: the price now, at level 0 (or 255: cancelled). */
export function recordReferenceIx(p: {
  refKey: PublicKey;
  payer: PublicKey;
  mint: PublicKey;
  venue: Venue;
  initialLevel: number;
  /** Required when `venue` is `PumpSwap`. */
  pool?: PoolAccounts;
}): TransactionInstruction {
  if (p.initialLevel !== 0 && p.initialLevel !== LEVEL_CANCELLED) throw new RangeError("initial level must be 0 or 255");
  const venue = VENUES.indexOf(p.venue);
  if (venue < 0) throw new Error(`unknown venue ${p.venue}`);
  const keys = [r(p.refKey, true), w(p.payer, true), w(referencePda(p.refKey)), r(p.mint)];
  if (p.venue === "PumpSwap") {
    if (!p.pool) throw new Error("a PumpSwap record needs the pool's accounts");
    keys.push(r(p.pool.address), r(SYSTEM_PROGRAM_ID), r(p.pool.baseTokenAccount), r(p.pool.quoteTokenAccount));
  } else {
    keys.push(r(bondingCurvePda(p.mint)), r(SYSTEM_PROGRAM_ID));
  }
  return ix(RUNG_PROGRAM_ID, keys, concat(Uint8Array.from(DIRECT_IX.recordReference), u8(venue), u8(p.initialLevel)));
}

/**
 * The payer's own Jito tip on a relayed transaction: one of Jito's tip accounts and the lamports.
 * Added as the LAST instruction, a plain transfer from the payer (`relayedTipIx`, no
 * jitodontfront), so the transaction can go to the block engine as a bundle of one.
 */
export interface RelayedTip {
  account: PublicKey;
  lamports: bigint;
}

const withTip = (tx: Transaction, payer: PublicKey, tip?: RelayedTip) => (tip ? tx.add(relayedTipIx(payer, tip.account, tip.lamports)) : tx);

/** The record transaction: two signers (ref_key authorises, payer pays fee and rent); optionally the payer's tip, last. */
export function buildRecordTransaction(p: Parameters<typeof recordReferenceIx>[0] & { recentBlockhash: string; tip?: RelayedTip }): Transaction {
  return withTip(new Transaction({ feePayer: p.payer, recentBlockhash: p.recentBlockhash }).add(recordReferenceIx(p)), p.payer, p.tip);
}

/** `set_level(new_level)`: 1, 2 or 255, above the current level. */
export function setLevelIx(p: { refKey: PublicKey; payer: PublicKey; newLevel: number }): TransactionInstruction {
  if (![1, 2, LEVEL_CANCELLED].includes(p.newLevel)) throw new RangeError("level must be 1, 2 or 255");
  return ix(RUNG_PROGRAM_ID, [r(p.refKey, true), r(p.payer, true), w(referencePda(p.refKey))], concat(Uint8Array.from(DIRECT_IX.setLevel), u8(p.newLevel)));
}

/** The level transaction [set_level] (ref_key and payer sign; the payer pays); optionally the payer's tip, last. */
export function buildSetLevelTransaction(p: { refKey: PublicKey; payer: PublicKey; newLevel: number; recentBlockhash: string; tip?: RelayedTip }): Transaction {
  return withTip(new Transaction({ feePayer: p.payer, recentBlockhash: p.recentBlockhash }).add(setLevelIx(p)), p.payer, p.tip);
}

/**
 * Anyone, `REFERENCE_LIFETIME_SLOTS` (332) slots after the record or its last level change (`levelSlot`),
 * whichever is later, when every buy it can affect has expired: rent back to the record's payer.
 */
export function closeReferenceIx(p: { reference: PublicKey; payer: PublicKey }): TransactionInstruction {
  return ix(RUNG_PROGRAM_ID, [w(p.reference), w(p.payer)], Uint8Array.from(DIRECT_IX.closeReference));
}

/** close_reference for each of `references` (all of the same payer, who pays the fee and gets the rent); optionally the payer's tip, last. */
export function buildCloseReferenceTransaction(p: { references: PublicKey[]; payer: PublicKey; recentBlockhash: string; tip?: RelayedTip }): Transaction {
  if (p.references.length === 0) throw new RangeError("close needs at least one reference");
  const tx = new Transaction({ feePayer: p.payer, recentBlockhash: p.recentBlockhash });
  for (const reference of p.references) tx.add(closeReferenceIx({ reference, payer: p.payer }));
  return withTip(tx, p.payer, p.tip);
}

/**
 * The two transactions of a Jito bundle: [set_level (ref_key + payer), the
 * user's signed buy]. The bundle lands both or neither, but it does not tie
 * them together: a party that sees the bundle can land `set_level` alone, so
 * once a device has sent this bundle, treat the level it opens as open whether
 * or not the buy lands.
 *
 * NOT for Jito: the buy carries jitodontfront (`jitoTipIx`), and Jito refuses a bundle in which
 * such a transaction is not at index 0 (and does not share a signer with the first). On Jito a
 * raise goes as `buildSetLevelTransaction` alone; the sender asks the transport (`atomicPair`).
 */
export function buildLevelAndBuyBundle(p: {
  refKey: PublicKey;
  payer: PublicKey;
  newLevel: number;
  recentBlockhash: string;
  buyTransaction: Transaction;
}): [Transaction, Transaction] {
  const level = new Transaction({ feePayer: p.payer, recentBlockhash: p.recentBlockhash }).add(
    setLevelIx({ refKey: p.refKey, payer: p.payer, newLevel: p.newLevel }),
  );
  return [level, p.buyTransaction];
}

// --- the account ---------------------------------------------------------------------------------

export interface ReferenceRecord {
  mint: PublicKey;
  venue: Venue;
  quoteReserve: bigint;
  baseReserve: bigint;
  slot: bigint;
  level: number;
  levelSlot: bigint;
  payer: PublicKey;
  bump: number;
}

export function decodeReferenceRecord(data: Uint8Array): ReferenceRecord {
  if (!startsWith(data, REFERENCE_RECORD_DISCRIMINATOR)) throw new Error("not a Rung ReferenceRecord account");
  const rd = new Reader(data, 8);
  return {
    mint: rd.pubkey(),
    venue: enumName(VENUES, rd.u8(), "Venue"),
    quoteReserve: rd.u64(),
    baseReserve: rd.u64(),
    slot: rd.u64(),
    level: rd.u8(),
    levelSlot: rd.u64(),
    payer: rd.pubkey(),
    bump: rd.u8(),
  };
}
