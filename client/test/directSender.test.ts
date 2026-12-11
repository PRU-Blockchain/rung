// The direct-ladder sender (client/src/directSender.ts), driven by a fake
// chain, transport, relayer and wallet. The fake transport plays the program:
// a buy "lands" only when `buy_direct` would succeed at that slot (the reference
// rule of direct.rs `read_reference`, the limit of `direct_min_tokens`, the slot
// and blockhash rules), and a bundle [set_level, buy] lands whole or not at all.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { ComputeBudgetProgram, Keypair, Message, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";

import {
  COMPUTE_BUDGET_PROGRAM_ID,
  DEFAULT_MAX_WALLET_PRIORITY_FEE_LAMPORTS,
  DEFAULT_RECORD_TIMEOUT_SLOTS,
  DEFAULT_SETTLE_SLOTS,
  DIRECT_IX,
  LEVEL_CANCELLED,
  MAX_DIRECT_LIFETIME_SLOTS,
  RUNG_EVENT,
  RUNG_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VENUES,
  Reader,
  base58Decode,
  base58Encode,
  base64Decode,
  base64Encode,
  buildDirectBuyTransaction,
  bundleTransport,
  checkWalletSignedBuy,
  chooseValidUntil,
  computeUnitLimitIx,
  computeUnitPriceIx,
  concat,
  decideLevel,
  directLimit,
  directMinTokensOut,
  estimateTokensNow,
  keypairRelayer,
  keypairSigner,
  minTokensAt,
  preflightTransport,
  programReference,
  rawQuote,
  readComputeBudget,
  relayedTipIx,
  runDirectBuy,
  toHex,
  connectionChain,
  DEFAULT_RELAYED_RESEND_SLOTS,
  JITO_DONT_FRONT,
  u16,
  u64,
  u8,
  type Chain,
  type DirectBuyArgs,
  type DirectRunParams,
  type DirectRunResult,
  type ProgramReference,
  type ReferenceRecord,
  type Relayer,
  type Signer,
  type Transport,
} from "../src/index";
import { CLIENT_DIR } from "./helpers";

// --- the market -------------------------------------------------------------------------------

const SEEN_Q = 30_000_000_000n;
const SEEN_B = 1_073_000_000_000_000n;
const AMOUNT = 100_000_000n;
const SEEN = { virtualQuoteReserves: SEEN_Q, virtualTokenReserves: SEEN_B };
/** What the user's quote showed: the fee-free quote less about 1% of venue fees. */
const EXPECTED = (rawQuote(AMOUNT, SEEN) * 99n) / 100n;
const RUNGS: [number, number, number] = [100, 300, 600];

type Res = { quoteReserve: bigint; baseReserve: bigint };
/** Reserves `bps` above the seen price (more SOL in the curve: fewer tokens for the same SOL). */
const up = (bps: number): Res => ({ quoteReserve: (SEEN_Q * BigInt(10_000 + bps)) / 10_000n, baseReserve: SEEN_B });
/** What the venue returns now: the seen quote scaled with the fee-free quote (the fake venue). */
const venueTokens = (r: Res) =>
  (EXPECTED * rawQuote(AMOUNT, { virtualQuoteReserves: r.quoteReserve, virtualTokenReserves: r.baseReserve })) / rawQuote(AMOUNT, SEEN);

/**
 * Seen price until the record exists, then `bps` up from its slot on. The record itself is
 * written at the seen price (it reads the price before it exists).
 */
const afterRecord = (bps: number) => (s: bigint, w: { record: { slot: bigint } | null }) => (w.record && s >= w.record.slot ? up(bps) : up(0));
/** `pre` bps above the seen price, then `bps` further up. */
const upFrom = (pre: number, bps: number): Res => ({ quoteReserve: (SEEN_Q * BigInt(10_000 + pre) * BigInt(10_000 + bps)) / 100_000_000n, baseReserve: SEEN_B });
/**
 * `pre` bps up until the record exists (the record is written at that price), then `bps`
 * further up from the record's slot on. With `pre` outside rung 0 nothing is bought against
 * the seen price before the record: the buy loop runs from the first slot, record or not.
 */
const afterRecordFrom = (pre: number, bps: number) => (s: bigint, w: { record: { slot: bigint } | null }) =>
  w.record && s >= w.record.slot ? upFrom(pre, bps) : up(pre);

const USER = Keypair.generate();
const RELAYER = Keypair.generate();
const MINT = Keypair.generate().publicKey;
const BUYBACK = Keypair.generate().publicKey;
const TIP_ACCOUNT = Keypair.generate().publicKey;
const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
const START = 1_000n;

const isIx = (i: TransactionInstruction, disc: readonly number[]) =>
  i.programId.equals(RUNG_PROGRAM_ID) && toHex(i.data.subarray(0, 8)) === toHex(Uint8Array.from(disc));
const buyIxOf = (tx: Transaction) => tx.instructions.find((i) => isIx(i, DIRECT_IX.buyDirect));
const sigOf = (tx: Transaction) => base58Encode(Uint8Array.from(tx.signature ?? new Uint8Array(64)));

function decodeArgs(ix: TransactionInstruction): DirectBuyArgs {
  const r = new Reader(ix.data, 8);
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

function fillLogs(a: DirectBuyArgs, tokens: bigint, rungIndex: number, minOut: bigint, referenceSlot: bigint, slot: bigint): string[] {
  const data = concat(
    Uint8Array.from(RUNG_EVENT.DirectFilled),
    USER.publicKey.toBytes(),
    MINT.toBytes(),
    u8(VENUES.indexOf(a.venue)),
    u64(a.amount),
    u64(tokens),
    u64(a.amount),
    u8(rungIndex),
    u16(a.rungsBps[rungIndex]),
    u64(minOut),
    u64(referenceSlot),
    u64(a.expectedTokensSeen),
    u16(a.capBps),
    u64(0n),
    u64(slot),
  );
  const id = RUNG_PROGRAM_ID.toBase58();
  return [`Program ${id} invoke [1]`, `Program data: ${base64Encode(data)}`, `Program ${id} success`];
}

// --- the fake world ---------------------------------------------------------------------------

interface WorldOpts {
  price?: (slot: bigint, w: World) => Res;
  relayer?: "ok" | "down" | "hang" | "down-first" | "withholds-later";
  /** Slots from sending a record until it is written (and confirmed). */
  recordDelay?: number;
  /** "never": submissions are accepted and never land. */
  land?: "program" | "never";
  /** The first N buy submissions do not land. */
  dropFirst?: number;
  /** Slots from landing until the status is visible. */
  fillVisibleDelay?: number;
  heightPerSlot?: bigint;
  blockhashAhead?: bigint;
  /** Slots from sending set_level(255) until it is written. */
  cancelDelay?: number;
  /** Slots from sending a relayed set_level(1 or 2) until it is written. Default 1. */
  levelDelay?: number;
  /**
   * false: the transport is not atomic for a pair (Jito: a buy carrying jitodontfront must be
   * at index 0), and the fake fails the test if it is ever handed one. Default true.
   */
  pair?: boolean;
  /** The chain reports a status of any commitment from the landing slot on (`getSignatureSeen`). */
  anyStatus?: boolean;
  /** A submission of a buy that already landed is refused (as a block engine refuses a duplicate). */
  refuseLanded?: boolean;
  /** The first N buy submissions are refused by the transport (and do not land). */
  refuseFirst?: number;
  onSlot?: (slot: bigint, w: World) => void;
  /**
   * The chain offers the one-read methods (`getSignatureState`, `getConfirmedHeight`) and the
   * price carries the slot it was read at, as `connectionChain` does.
   */
  oneRead?: boolean;
  /** With `oneRead`: confirmed lags the newest slot by this many slots (default 0). */
  confirmedLag?: bigint;
}

type FakeRecord = ReferenceRecord & { refKey: string };

class World {
  slot = START;
  height = 500n;
  lastValid?: bigint;
  record: FakeRecord | null = null;
  pending: { at: bigint; apply: () => void }[] = [];
  buySubmissions: { slot: bigint; txs: Transaction[] }[] = [];
  relayed: { slot: bigint; tx: Transaction; private?: boolean }[] = [];
  landed = new Map<string, { slot: bigint; visibleAt: bigint; logs: string[] }>();
  buySignatures = new Set<string>();
  signCalls = 0;
  relayerCalls = 0;
  /** Every transaction the relayer was asked to co-sign (as handed over, ref_key-signed). */
  cosigned: Transaction[] = [];
  dropped = 0;
  refused = 0;
  cancel = { aborted: false };
  /** Chain reads by method, with the slot each was made in. */
  reads: { method: string; slot: bigint }[] = [];
  constructor(public o: WorldOpts = {}) {}

  readSlots(method: string) {
    return this.reads.filter((r) => r.method === method).map((r) => r.slot);
  }

  priceAt(slot: bigint): Res {
    return (this.o.price ?? (() => up(0)))(slot, this);
  }

  step() {
    this.slot += 1n;
    this.height += this.o.heightPerSlot ?? 1n;
    if (this.slot > START + 2_000n) throw new Error("the sender never stopped");
    const due = this.pending.filter((p) => p.at <= this.slot);
    this.pending = this.pending.filter((p) => p.at > this.slot);
    due.forEach((p) => p.apply());
    this.o.onSlot?.(this.slot, this);
  }

  chain(): Chain {
    const seen = this.o.anyStatus
      ? {
          getSignatureSeen: async (signature: string) => {
            this.reads.push({ method: "getSignatureSeen", slot: this.slot });
            const l = this.landed.get(signature);
            return l !== undefined && l.slot <= this.slot;
          },
        }
      : {};
    const read = (method: string) => this.reads.push({ method, slot: this.slot });
    const lag = this.o.confirmedLag ?? 0n;
    const oneRead = this.o.oneRead
      ? {
          getSignatureState: async (signature: string) => {
            read("getSignatureState");
            const l = this.landed.get(signature);
            const landed = l && l.visibleAt <= this.slot ? { slot: l.slot, err: null } : null;
            const seen = landed !== null || (this.o.anyStatus === true && l !== undefined && l.slot <= this.slot);
            return { landed, seen };
          },
          getConfirmedHeight: async () => {
            read("getConfirmedHeight");
            return { slot: this.slot - lag, height: this.height - lag * (this.o.heightPerSlot ?? 1n) };
          },
        }
      : {};
    return {
      ...seen,
      ...oneRead,
      getSlot: async () => (read("getSlot"), this.slot),
      getBlockHeight: async () => (read("getBlockHeight"), this.height),
      getLatestBlockhash: async () => {
        const lastValidBlockHeight = this.height + (this.o.blockhashAhead ?? 150n);
        this.lastValid ??= lastValidBlockHeight;
        return { blockhash: BLOCKHASH, lastValidBlockHeight };
      },
      waitForSlotAfter: async (s: bigint) => {
        // A slot takes real time: whatever is in flight (a relayer answer) gets to run first.
        await new Promise((resolve) => setImmediate(resolve));
        while (this.slot <= s) this.step();
        return this.slot;
      },
      readReserves: async () => (read("readReserves"), this.o.oneRead ? { ...this.priceAt(this.slot), slot: this.slot } : this.priceAt(this.slot)),
      readReference: async (refKey: PublicKey) => (read("readReference"), this.record && this.record.refKey === refKey.toBase58() ? { ...this.record } : null),
      getSignatureStatus: async (signature: string) => {
        read("getSignatureStatus");
        const l = this.landed.get(signature);
        return l && l.visibleAt <= this.slot ? { slot: l.slot, err: null } : null;
      },
      getTransactionLogs: async (signature: string) => this.landed.get(signature)?.logs ?? null,
    };
  }

  /** `buy_direct` at the current slot, as the program decides it. */
  private runBuy(buy: Transaction, level: number | undefined): boolean {
    const ix = buyIxOf(buy);
    if (!ix) throw new Error("no buy_direct in the buy transaction");
    const a = decodeArgs(ix);
    if (this.slot > a.validUntilSlot || this.slot < a.signSlot) return false;
    if (this.lastValid !== undefined && this.height > this.lastValid) return false;
    const rec = this.record;
    const lvl = level ?? rec?.level;
    if (rec && lvl === LEVEL_CANCELLED) return false;
    const usable = rec !== null && lvl !== undefined && lvl <= 2 && rec.slot >= a.signSlot && rec.slot < this.slot && rec.mint.equals(MINT);
    const ref = usable ? { quoteReserve: rec.quoteReserve, baseReserve: rec.baseReserve } : { quoteReserve: a.seenQuoteReserve, baseReserve: a.seenBaseReserve };
    const rung = usable ? (lvl as number) : 0;
    const minOut = directMinTokensOut(a, ref, rung);
    const tokens = venueTokens(this.priceAt(this.slot));
    if (tokens < minOut) return false;
    if (level !== undefined && rec) rec.level = level;
    const logs = fillLogs(a, tokens, rung, minOut, usable ? rec.slot : 0n, this.slot);
    this.landed.set(sigOf(buy), { slot: this.slot, visibleAt: this.slot + BigInt(this.o.fillVisibleDelay ?? 0), logs });
    return true;
  }

  transport(): Transport {
    const pair = this.o.pair ?? true;
    return {
      name: "fake",
      atomicPair: pair,
      submitBuy: async (txs: Transaction[]) => {
        if (!pair) assert.equal(txs.length, 1, "a transport that is not atomic for a pair is never handed one");
        this.buySubmissions.push({ slot: this.slot, txs });
        const buy = txs[txs.length - 1];
        assert.ok(buy.verifySignatures(true), "the buy is fully signed");
        this.buySignatures.add(sigOf(buy));
        if (this.landed.has(sigOf(buy))) return this.o.refuseLanded ? { accepted: false, detail: "bundle already processed" } : { accepted: true };
        if (this.refused < (this.o.refuseFirst ?? 0)) {
          this.refused++;
          return { accepted: false, detail: "HTTP 429" };
        }
        if (this.o.land === "never") return { accepted: true };
        if (this.dropped < (this.o.dropFirst ?? 0)) {
          this.dropped++;
          return { accepted: true };
        }
        let level: number | undefined;
        if (txs.length === 2) {
          const setLevel = txs[0].instructions[0];
          assert.ok(isIx(setLevel, DIRECT_IX.setLevel));
          assert.ok(txs[0].verifySignatures(true), "set_level carries ref_key and relayer signatures");
          level = setLevel.data[8];
          if (!this.record || level <= this.record.level) return { accepted: true };
        }
        this.runBuy(buy, level);
        return { accepted: true };
      },
      submitRelayed: async (tx: Transaction, opts?: { private?: boolean }) => {
        this.relayed.push({ slot: this.slot, tx, private: opts?.private === true });
        assert.ok(tx.verifySignatures(true), "relayed transactions are fully signed");
        const ix = tx.instructions[0];
        const refKey = ix.keys[0].pubkey.toBase58();
        if (isIx(ix, DIRECT_IX.recordReference)) {
          const initialLevel = ix.data[9];
          const at = this.slot + BigInt(this.o.recordDelay ?? 1);
          this.pending.push({
            at,
            apply: () => {
              if (this.record) return; // init fails: one record per ref_key
              const p = this.priceAt(at);
              this.record = {
                refKey,
                mint: MINT,
                venue: "Curve",
                quoteReserve: p.quoteReserve,
                baseReserve: p.baseReserve,
                slot: at,
                level: initialLevel,
                levelSlot: at,
                payer: RELAYER.publicKey,
                bump: 255,
              };
            },
          });
        } else if (isIx(ix, DIRECT_IX.setLevel)) {
          const level = ix.data[8];
          this.pending.push({
            at: this.slot + BigInt(level === LEVEL_CANCELLED ? (this.o.cancelDelay ?? 1) : (this.o.levelDelay ?? 1)),
            apply: () => {
              if (this.record && level > this.record.level) this.record.level = level;
            },
          });
        } else throw new Error("unexpected relayed transaction");
        return { accepted: true };
      },
    };
  }

  relayer(): Relayer {
    const inner = keypairRelayer(RELAYER);
    return {
      publicKey: RELAYER.publicKey,
      cosign: async (tx: Transaction) => {
        this.relayerCalls++;
        this.cosigned.push(Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })));
        const mode = this.o.relayer ?? "ok";
        if (mode === "down" || (mode === "down-first" && this.relayerCalls === 1)) throw new Error("relayer down");
        if (mode === "withholds-later" && this.relayerCalls > 1) throw new Error("relayer withholds");
        if (mode === "hang") return new Promise<Transaction>(() => undefined);
        return inner.cosign(tx);
      },
    };
  }

  /**
   * "reprice": the wallet sets its own compute unit price (100,000 micro-lamports: Solflare's
   * 0.000025 SOL network fee) and signs its own version; "overprice": the same at 1,000,000
   * (200,000 lamports of priority fee). `approvalSlots`: slots that pass while the user approves.
   */
  signer(kind: "honest" | "alter" | "unsigned" | "reprice" | "overprice" = "honest", approvalSlots = 0, onReturn?: (tx: Transaction) => void): Signer {
    return {
      publicKey: USER.publicKey,
      signTransaction: async (tx: Transaction) => {
        this.signCalls++;
        for (let i = 0; i < approvalSlots; i++) this.step();
        if (kind === "reprice" || kind === "overprice") {
          const price = kind === "reprice" ? 100_000n : 1_000_000n;
          const other = new Transaction({ feePayer: USER.publicKey, recentBlockhash: tx.recentBlockhash }).add(
            computeUnitLimitIx(200_000),
            computeUnitPriceIx(price),
            ...tx.instructions.filter((i) => !i.programId.equals(COMPUTE_BUDGET_PROGRAM_ID)),
          );
          other.sign(USER);
          const out = Transaction.from(other.serialize());
          onReturn?.(out);
          return out;
        }
        if (kind === "alter") {
          const other = new Transaction({ feePayer: USER.publicKey, recentBlockhash: tx.recentBlockhash }).add(
            ...tx.instructions,
            SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }),
          );
          other.sign(USER);
          return other;
        }
        if (kind === "unsigned") return tx;
        tx.partialSign(USER);
        return tx;
      },
    };
  }

  buyOnlySubmissions() {
    return this.buySubmissions.filter((s) => s.txs.length === 1);
  }
  bundles() {
    return this.buySubmissions.filter((s) => s.txs.length === 2);
  }
}

function params(w: World, over: Partial<DirectRunParams> = {}): DirectRunParams {
  return {
    user: w.signer(),
    relayer: w.relayer(),
    chain: w.chain(),
    transport: w.transport(),
    mint: MINT,
    tokenProgram: TOKEN_PROGRAM_ID,
    venue: "Curve",
    buybackRecipient: BUYBACK,
    tokenAccountRent: 2_039_280n,
    amount: AMOUNT,
    seen: { expectedTokens: EXPECTED, quoteReserve: SEEN_Q, baseReserve: SEEN_B },
    ladder: { rungsBps: RUNGS, capBps: 5_000 },
    lifetimeSlots: 40n,
    cancel: w.cancel,
    // The pause between passes (oneRead worlds only) takes no real time: the world's slots move only in waitForSlotAfter.
    clock: { now: () => 0, sleep: () => new Promise<void>((r) => setImmediate(r)) },
    ...over,
  };
}

const actions = (r: DirectRunResult, action: string) => r.log.filter((e) => e.action === action);
const setLevelsSent = (w: World) =>
  [...w.relayed.map((x) => x.tx), ...w.bundles().map((b) => b.txs[0])].filter((tx) => isIx(tx.instructions[0], DIRECT_IX.setLevel));

// --- the pure parts ---------------------------------------------------------------------------

function baseArgs(over: Partial<DirectBuyArgs> = {}): DirectBuyArgs {
  return {
    venue: "Curve",
    amount: AMOUNT,
    expectedTokensSeen: EXPECTED,
    seenQuoteReserve: SEEN_Q,
    seenBaseReserve: SEEN_B,
    capBps: 5_000,
    rungsBps: RUNGS,
    signSlot: START,
    validUntilSlot: START + 100n,
    refKey: Keypair.generate().publicKey,
    feeBps: 0,
    ...over,
  };
}
const rec = (r: Res, level: number, slot = START + 2n): ProgramReference => ({ kind: "record", reserves: r, level, slot });

test("the limit equals the program's (vectors written by the Rust tests)", () => {
  const file = join(CLIENT_DIR, "test/vectors-direct.json");
  assert.ok(existsSync(file), "client/test/vectors-direct.json is missing");
  const v = JSON.parse(readFileSync(file, "utf8"));
  const a = v.limits.args;
  const args = baseArgs({
    amount: BigInt(a.amount),
    expectedTokensSeen: BigInt(a.expected_tokens_seen),
    seenQuoteReserve: BigInt(a.seen_quote_reserve),
    seenBaseReserve: BigInt(a.seen_base_reserve),
    capBps: a.cap_bps,
    rungsBps: a.rungs_bps,
    signSlot: BigInt(a.sign_slot),
    validUntilSlot: BigInt(a.valid_until_slot),
  });
  let checked = 0;
  for (const c of v.limits.cases) {
    const reference = rec({ quoteReserve: BigInt(c.reference_quote), baseReserve: BigInt(c.reference_base) }, c.rung_index);
    if (c.min_tokens_out === "error") assert.throws(() => directLimit(args, reference));
    else assert.equal(directLimit(args, reference).toString(), c.min_tokens_out);
    checked++;
  }
  assert.ok(checked >= 6);
  // Fallback: rung 0 against the seen reserves, whatever level a record would have had.
  assert.equal(directLimit(args, { kind: "fallback" }), directMinTokensOut(args, { quoteReserve: args.seenQuoteReserve, baseReserve: args.seenBaseReserve }, 0));
});

test("the reference the program uses: earlier-slot record, same-slot fallback, 255 cancels (direct.rs read_reference)", () => {
  const sign = 1_000n;
  const r = (over: Partial<ReferenceRecord> = {}): ReferenceRecord => ({
    mint: MINT,
    venue: "Curve",
    quoteReserve: 29_000_000_000n,
    baseReserve: SEEN_B,
    slot: 1_002n,
    level: 1,
    levelSlot: 1_002n,
    payer: RELAYER.publicKey,
    bump: 254,
    ...over,
  });
  const at = (record: ReferenceRecord | null, slot: bigint, venue: "Curve" | "PumpSwap" = "Curve", signSlot = sign) =>
    programReference(record, { mint: MINT, venue, signSlot }, slot);
  assert.deepEqual(at(r(), 1_003n), { kind: "record", reserves: { quoteReserve: 29_000_000_000n, baseReserve: SEEN_B }, level: 1, slot: 1_002n });
  assert.deepEqual(at(r(), 1_002n), { kind: "fallback" }, "same slot as the buy");
  assert.deepEqual(at(r({ slot: 1_000n }), 1_001n).kind, "record", "written exactly at sign_slot");
  assert.deepEqual(at(null, 1_003n), { kind: "fallback" });
  assert.deepEqual(at(r({ mint: Keypair.generate().publicKey }), 1_003n), { kind: "fallback" });
  assert.deepEqual(at(r(), 1_003n, "PumpSwap"), { kind: "fallback" });
  assert.deepEqual(at(r(), 1_004n, "Curve", 1_003n), { kind: "fallback" }, "older than sign_slot");
  assert.deepEqual(at(r({ level: 3 }), 1_003n), { kind: "fallback" });
  for (const [record, slot] of [[r({ level: LEVEL_CANCELLED }), 1_003n], [r({ level: LEVEL_CANCELLED, mint: BUYBACK }), 1_002n]] as const) {
    assert.deepEqual(at(record, slot), { kind: "cancelled" });
  }
});

test("the estimate of what the buy returns now scales the seen quote with the fee-free quote", () => {
  const args = baseArgs();
  assert.equal(estimateTokensNow(args, { quoteReserve: SEEN_Q, baseReserve: SEEN_B }), EXPECTED);
  assert.equal(estimateTokensNow(args, up(200)), venueTokens(up(200)));
  assert.ok(estimateTokensNow(args, up(200)) < EXPECTED);
});

test("the level decision: smallest admitting level, raise only when allowed, never lower, never past rung 2 or the cap", () => {
  const args = baseArgs();
  const r0 = rec(up(0), 0);
  const d = (reference: ProgramReference, priceBps: number, mayRaise = true) => decideLevel({ args, reference, tokensNow: venueTokens(up(priceBps)), mayRaise });

  assert.deepEqual(pick(d(r0, 50)), { action: "buy", level: 0 });
  assert.deepEqual(pick(d(r0, 200)), { action: "raise", level: 1 });
  assert.deepEqual(pick(d(r0, 500)), { action: "raise", level: 2 }, "straight to 2");
  assert.deepEqual(pick(d(r0, 200, false)), { action: "wait", reason: "beyond-open-level" });
  assert.deepEqual(pick(d(r0, 1_000)), { action: "wait", reason: "beyond-rung-2" });
  assert.deepEqual(pick(d(rec(up(0), 1), 50)), { action: "buy", level: 1 }, "an open level is never lowered");
  assert.deepEqual(pick(d(rec(up(0), 2), 1_000)), { action: "wait", reason: "beyond-rung-2" });
  // Fallback: rung 0 against the seen reserves, nothing else.
  assert.deepEqual(pick(d({ kind: "fallback" }, 50)), { action: "buy", level: 0 });
  assert.deepEqual(pick(d({ kind: "fallback" }, 200)), { action: "wait", reason: "beyond-open-level" });
  assert.deepEqual(pick(d({ kind: "cancelled" }, 0)), { action: "wait", reason: "cancelled" });
  // The cap, below rung 2: the price is inside rung 2 but past the cap.
  const capped = baseArgs({ capBps: 200 });
  const c = decideLevel({ args: capped, reference: r0, tokensNow: venueTokens(up(250)), mayRaise: true });
  assert.deepEqual(pick(c), { action: "wait", reason: "beyond-cap" });
  assert.ok(venueTokens(up(250)) < minTokensAt(EXPECTED, 200));

  // The boundary is the program's limit exactly.
  for (const level of [0, 1, 2]) {
    const reference = rec(up(0), level);
    const limit = directLimit(args, reference);
    assert.deepEqual(pick(decideLevel({ args, reference, tokensNow: limit, mayRaise: false })), { action: "buy", level });
    assert.equal(decideLevel({ args, reference, tokensNow: limit, mayRaise: false }).limit, limit);
    assert.equal(decideLevel({ args, reference, tokensNow: limit - 1n, mayRaise: false }).action, "wait");
  }
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pick = (x: any) => ({ action: x.action, ...(x.level !== undefined ? { level: x.level } : {}), ...(x.reason !== undefined ? { reason: x.reason } : {}) });

test("valid_until_slot: sign_slot + lifetime, never past the program maximum or what the blockhash allows", () => {
  assert.equal(chooseValidUntil({ signSlot: 1_000n, lifetimeSlots: 100n, blockHeight: 500n, lastValidBlockHeight: 650n }), 1_100n);
  assert.equal(chooseValidUntil({ signSlot: 1_000n, lifetimeSlots: 100n, blockHeight: 500n, lastValidBlockHeight: 540n }), 1_040n);
  assert.equal(chooseValidUntil({ signSlot: 1_000n, lifetimeSlots: 900n, blockHeight: 0n, lastValidBlockHeight: 10_000n }), 1_000n + MAX_DIRECT_LIFETIME_SLOTS);
  assert.throws(() => chooseValidUntil({ signSlot: 1_000n, lifetimeSlots: 100n, blockHeight: 500n, lastValidBlockHeight: 500n }), /blockhash/);
  assert.throws(() => chooseValidUntil({ signSlot: 1_000n, lifetimeSlots: 0n, blockHeight: 500n, lastValidBlockHeight: 600n }), /lifetime/);
});

// --- runs -------------------------------------------------------------------------------------

test("fills at level 0 when the price is within rung 0", async () => {
  const w = new World({ price: () => up(50) });
  let persisted: PublicKey | undefined;
  const r = await runDirectBuy(params(w, { onRefKey: (k) => (persisted = k.publicKey) }));
  assert.equal(r.outcome, "filled");
  // The buy goes out in the slot the wallet returns, before any record exists: the chain
  // used the seen price (reference slot 0). "fallback" once a record was sent (landed after
  // the fill or still in flight), "no-record" if the fill came before the relayer's answer
  // and no record was ever sent.
  assert.equal(r.fill?.referenceSlot, 0n);
  assert.equal(r.mode, actions(r, "record-sent").length > 0 || w.record ? "fallback" : "no-record");
  assert.equal(r.fill?.rungIndex, 0);
  assert.equal(r.fill?.tokensBought, venueTokens(up(50)));
  assert.equal(r.fill?.lamportsSpent, AMOUNT);
  assert.ok(persisted?.equals(r.refKey.publicKey), "the ref_key reached the caller before anything was sent");
  assert.equal(w.bundles().length, 0);
  assert.equal(setLevelsSent(w).length, 0);
  assert.equal(r.highestLevelReleased, 0);
  assert.equal(r.signSlot, START);
  assert.equal(r.validUntilSlot, START + 40n);
  for (const e of r.log) assert.equal(typeof e.reason, "string");
});

test("price above rung 0: raises to 1 in a bundle [set_level, buy] and fills at rung 1", async () => {
  // 2% up from the start (rung 0 against the seen price refuses it); the record is written at
  // that price, then the price goes 2% further up.
  const w = new World({ price: afterRecordFrom(200, 200) });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  assert.equal(r.fill?.rungIndex, 1);
  assert.ok(w.bundles().length >= 1);
  const b = w.bundles()[0];
  assert.ok(isIx(b.txs[0].instructions[0], DIRECT_IX.setLevel));
  assert.equal(b.txs[0].instructions[0].data[8], 1);
  assert.ok(buyIxOf(b.txs[1]));
  const raise = actions(r, "submit-bundle")[0];
  assert.equal(raise.level, 1);
  assert.equal(raise.reference, "record");
  assert.equal(raise.released, 1, "the log carries the highest level released");
  assert.equal(r.highestLevelReleased, 1);
});

test("a set_level handed to a transport stays open: highest level released is reported even when nothing landed", async () => {
  // 2% up after the record: a bundle with set_level(1) is released; nothing ever lands.
  const w = new World({ price: afterRecord(200), land: "never" });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 15n }));
  assert.equal(r.outcome, "not-bought");
  assert.equal(r.highestLevelReleased, 1);
  assert.equal(w.record?.level, 0, "the chain never saw it");
  // Released once, then re-sent as the same signed set_level (no new level is released).
  const levelSigs = new Set(w.bundles().map((b) => sigOf(b.txs[0])));
  assert.equal(levelSigs.size, 1);
  assert.equal(actions(r, "wait").length + actions(r, "submit-bundle").length + actions(r, "submit-buy").length > 0, true);
  for (const e of r.log.filter((x) => x.slot > w.bundles()[0].slot)) assert.equal(e.released, 1);
});

test("review 3: a set_level signed by the ref_key counts as released once it is handed to the relayer, whatever the relayer answers", async () => {
  for (const answer of ["declines", "never answers"] as const) {
    const captured: Transaction[] = [];
    const w = new World({ price: afterRecord(200), land: "never" });
    const base = w.relayer();
    const relayer: Relayer = {
      publicKey: RELAYER.publicKey,
      cosign: async (tx: Transaction) => {
        if (isIx(tx.instructions[0], DIRECT_IX.setLevel)) {
          captured.push(Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })));
          if (answer === "declines") throw new Error("relayer declines");
          return new Promise<Transaction>(() => undefined);
        }
        return base.cosign(tx);
      },
    };
    const r = await runDirectBuy(params(w, { relayer, lifetimeSlots: 15n }));
    assert.equal(r.outcome, "not-bought", answer);
    assert.ok(captured.length >= 1, answer);
    // What left the device: a set_level(1) that the relayer alone can complete and land.
    const copy = captured[0];
    assert.equal(copy.instructions[0].data[8], 1);
    copy.partialSign(RELAYER);
    assert.ok(copy.verifySignatures(true), "ref_key + relayer: a complete, landable set_level");
    assert.equal(r.highestLevelReleased, 1, `${answer}: the level handed to the relayer is released`);
    assert.equal(w.bundles().length, 0, `${answer}: no bundle was ever sent`);
    // From the slot it was handed over on, every log entry carries it.
    const handed = r.log.find((e) => e.level === 1 && (e.action === "wait" || e.action === "relayer-error"));
    assert.ok(handed, answer);
    assert.equal(handed.released, 1, answer);
    for (const e of r.log.filter((x) => x.slot > handed.slot)) assert.equal(e.released, 1, `${answer}: ${e.action} at ${e.slot}`);
    for (const e of r.log.filter((x) => x.slot < handed.slot)) assert.equal(e.released, 0, `${answer}: ${e.action} at ${e.slot}`);
  }
});

test("review 3: seen reserves that do not give the seen quote are refused before the wallet is asked", async () => {
  const w = new World({ price: () => up(50) });
  await assert.rejects(runDirectBuy(params(w, { seen: { expectedTokens: EXPECTED, quoteReserve: SEEN_Q, baseReserve: SEEN_B * 2n } })), RangeError);
  assert.equal(w.signCalls + w.relayerCalls + w.buySubmissions.length + w.relayed.length, 0);
  // The consistent quote is accepted and fills as before.
  assert.equal((await runDirectBuy(params(new World({ price: () => up(50) })))).outcome, "filled");
});

test("price within rung 0 but nothing lands for 30 slots: the level is never raised, not bought only after expiry", async () => {
  const w = new World({ price: () => up(50), land: "never" });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 30n }));
  assert.equal(r.outcome, "not-bought");
  assert.equal(w.bundles().length, 0);
  assert.equal(setLevelsSent(w).length, 0);
  assert.ok(w.buyOnlySubmissions().length >= 28, `${w.buyOnlySubmissions().length} submissions`);
  for (const e of actions(r, "submit-buy")) assert.ok(e.level === 0);
  const end = actions(r, "not-bought")[0];
  assert.ok(end.slot > r.validUntilSlot, "reported only after valid_until_slot");
});

test("price beyond rung 2: nothing is submitted", async () => {
  const w = new World({ price: afterRecordFrom(1_000, 1_000) });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 20n }));
  assert.equal(r.outcome, "not-bought");
  assert.equal(w.buySubmissions.length, 0);
  assert.ok(actions(r, "wait").some((e) => e.reason.includes("beyond-rung-2")));
});

test("price beyond the cap but within rung 2: nothing is submitted", async () => {
  const w = new World({ price: () => up(250) });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 20n, ladder: { rungsBps: RUNGS, capBps: 200 } }));
  assert.equal(r.outcome, "not-bought");
  assert.equal(w.buySubmissions.length, 0);
  assert.ok(actions(r, "wait").some((e) => e.reason.includes("beyond-cap")));
});

test("relayer down: no-record mode after the timeout, rung 0 against the seen price only, never a set_level", async () => {
  // 2% up for a while (rung 0 does not admit it), then back within rung 0.
  const w = new World({ relayer: "down", price: (s) => (s < START + 15n ? up(200) : up(50)) });
  const r = await runDirectBuy(params(w));
  assert.equal(r.mode, "no-record");
  assert.equal(r.outcome, "filled");
  assert.equal(r.fill?.rungIndex, 0);
  assert.equal(r.fill?.referenceSlot, 0n);
  assert.equal(setLevelsSent(w).length, 0);
  assert.equal(w.bundles().length, 0);
  for (const s of w.buyOnlySubmissions()) assert.ok(s.slot >= START + 15n, "no buy while the price was outside rung 0");
  assert.ok(actions(r, "no-record").length === 1);
});

test("relayer that never answers: buys against the seen price from the first slot; no-record once recordTimeoutSlots pass", async () => {
  const w = new World({ relayer: "hang", price: () => up(50) });
  const r = await runDirectBuy(params(w));
  assert.equal(r.mode, "no-record");
  assert.equal(r.outcome, "filled");
  assert.equal(r.fill?.referenceSlot, 0n);
  assert.equal(actions(r, "submit-buy")[0].slot, START, "no wait for the relayer");
  assert.equal(actions(r, "record-sent").length, 0);

  // Outside rung 0 throughout: the sender stops expecting the record after the timeout.
  for (const [timeout, expected] of [[undefined, BigInt(DEFAULT_RECORD_TIMEOUT_SLOTS)], [6, 6n]] as const) {
    const w2 = new World({ relayer: "hang", price: () => up(200) });
    const r2 = await runDirectBuy(params(w2, { lifetimeSlots: 60n, recordTimeoutSlots: timeout }));
    assert.equal(r2.outcome, "not-bought");
    assert.equal(r2.mode, "no-record");
    const ends = actions(r2, "no-record");
    assert.equal(ends.length, 1);
    assert.equal(ends[0].slot, START + expected, `no-record at ${ends[0].slot}`);
    assert.equal(setLevelsSent(w2).length, 0);
  }
  assert.equal(DEFAULT_RECORD_TIMEOUT_SLOTS, 40);
});

test("record written in the slot of an attempt: that attempt is computed as fallback, the next uses the record", async () => {
  const w = new World({ price: () => up(50), dropFirst: 3 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  const subs = actions(r, "submit-buy");
  assert.ok(subs.length >= 3);
  const record = w.record!;
  const i = subs.findIndex((e) => e.slot === record.slot);
  assert.ok(i >= 1, "an attempt in the record's own slot, after an earlier one");
  assert.equal(subs[i].reference, "fallback");
  const args = decodeArgs(buyIxOf(w.buySubmissions[0].txs[0])!);
  assert.equal(subs[i].limit, directMinTokensOut(args, { quoteReserve: SEEN_Q, baseReserve: SEEN_B }, 0));
  assert.equal(subs[i + 1].reference, "record");
  assert.equal(subs[i + 1].limit, directMinTokensOut(args, { quoteReserve: record.quoteReserve, baseReserve: record.baseReserve }, 0));
  assert.equal(r.fill?.referenceSlot, record.slot);
  assert.equal(r.mode, "record");
});

test("a wallet that alters the transaction, or does not sign it: nothing is sent", async () => {
  for (const kind of ["alter", "unsigned"] as const) {
    const w = new World({ price: () => up(50) });
    const r = await runDirectBuy(params(w, { user: w.signer(kind) }));
    assert.equal(r.outcome, "refused", kind);
    assert.equal(w.buySubmissions.length, 0);
    assert.equal(w.relayed.length, 0);
    assert.equal(w.relayerCalls, 0);
  }
});

test("cancel before a fill: set_level(255) through the relayer, cancelled only once it is confirmed", async () => {
  const w = new World({
    price: afterRecordFrom(1_000, 1_000),
    cancelDelay: 3,
    onSlot: (s, world) => {
      if (s === START + 8n) world.cancel.aborted = true;
    },
  });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "cancelled");
  const cancels = w.relayed.filter((x) => isIx(x.tx.instructions[0], DIRECT_IX.setLevel));
  assert.ok(cancels.length >= 1);
  assert.equal(cancels[0].tx.instructions[0].data[8], LEVEL_CANCELLED);
  const sent = actions(r, "cancel-sent")[0].slot;
  const done = actions(r, "cancelled")[0].slot;
  assert.equal(done, sent + 3n, "reported when the record says 255, not before");
  assert.equal(w.record?.level, LEVEL_CANCELLED);
});

test("a relayer that withholds the cancellation: never 'cancelled'; the sender watches for a fill until expiry", async () => {
  // The record goes through; every later relayer call fails. The buy copy sent at START+8 lands, seen at START+12.
  const w = new World({
    relayer: "withholds-later",
    price: (s, world) => (s === START + 8n ? up(50) : afterRecordFrom(1_000, 1_000)(s, world)),
    fillVisibleDelay: 4,
    onSlot: (s, world) => {
      if (s === START + 9n) world.cancel.aborted = true;
    },
  });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 20n }));
  assert.equal(r.outcome, "filled");
  assert.equal(actions(r, "cancelled").length, 0);

  const w2 = new World({
    relayer: "withholds-later",
    price: afterRecordFrom(1_000, 1_000),
    onSlot: (s, world) => {
      if (s === START + 9n) world.cancel.aborted = true;
    },
  });
  const r2 = await runDirectBuy(params(w2, { lifetimeSlots: 20n }));
  assert.equal(r2.outcome, "not-bought");
  assert.equal(actions(r2, "cancelled").length, 0);
  assert.ok(actions(r2, "not-bought")[0].slot > r2.validUntilSlot, "only expiry ends it");
  assert.equal(w2.buySubmissions.filter((s) => s.slot >= START + 9n).length, 0, "no buy is submitted after the cancel request");
});

test("cancel in no-record mode: a record written at level 255", async () => {
  const w = new World({
    relayer: "down-first",
    price: () => up(1_000),
    onSlot: (s, world) => {
      if (s === START + 10n) world.cancel.aborted = true;
    },
  });
  const r = await runDirectBuy(params(w));
  assert.equal(r.mode, "no-record");
  assert.equal(r.outcome, "cancelled");
  const records = w.relayed.filter((x) => isIx(x.tx.instructions[0], DIRECT_IX.recordReference));
  assert.equal(records.length, 1);
  assert.equal(records[0].tx.instructions[0].data[9], LEVEL_CANCELLED);
  assert.equal(setLevelsSent(w).length, 0);
});

test("a buy that lands while the cancel is on its way is reported as a fill", async () => {
  // Within rung 0 only at slot START+8; that copy lands but is seen 3 slots later; cancel at START+9.
  const w = new World({
    price: (s, world) => (s === START + 8n ? up(50) : afterRecordFrom(1_000, 1_000)(s, world)),
    fillVisibleDelay: 3,
    cancelDelay: 5,
    onSlot: (s, world) => {
      if (s === START + 9n) world.cancel.aborted = true;
    },
  });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
});

test("blockhash expires before valid_until_slot: not bought when the block height passes", async () => {
  // 150 blocks of blockhash life, 3 blocks per slot: gone after 50 slots; valid_until is 100 slots out.
  const w = new World({ price: afterRecordFrom(1_000, 1_000), heightPerSlot: 3n });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 100n }));
  assert.equal(r.outcome, "not-bought");
  assert.equal(r.validUntilSlot, START + 100n);
  const end = actions(r, "not-bought")[0];
  assert.ok(end.slot < r.validUntilSlot);
  assert.match(end.reason, /blockhash/);
});

test("a fill that becomes visible after expiry is still reported as a fill", async () => {
  // Within rung 0 only at the last valid slot; the landing is seen 3 slots later.
  const w = new World({ price: (s, world) => (s === START + 10n ? up(50) : afterRecordFrom(1_000, 1_000)(s, world)), fillVisibleDelay: 3 });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 10n }));
  assert.equal(r.outcome, "filled");
  assert.ok(actions(r, "expired").length === 1, "the sender saw the expiry first");
  assert.ok(actions(r, "not-bought").length === 0);
});

test("review 3: a landing whose status shows up 20 slots after expiry is a fill; 'not bought' only after the settle window and one last status check", async () => {
  assert.equal(DEFAULT_SETTLE_SLOTS, 32);
  // Within rung 0 only at the last valid slot (START + 10); the sender sees the expiry at START + 11.
  const price = (s: bigint, world: World) => (s === START + 10n ? up(50) : afterRecordFrom(1_000, 1_000)(s, world));
  const run = async (visibleAfterLanding: number | "never", over: Partial<DirectRunParams> = {}) => {
    const w = new World({ price, fillVisibleDelay: visibleAfterLanding === "never" ? undefined : visibleAfterLanding, land: visibleAfterLanding === "never" ? "never" : "program" });
    const inner = w.chain();
    const statusSlots: bigint[] = [];
    const chain: Chain = {
      ...inner,
      getSignatureStatus: async (sig: string) => {
        statusSlots.push(w.slot);
        return inner.getSignatureStatus(sig);
      },
    };
    const r = await runDirectBuy(params(w, { chain, lifetimeSlots: 10n, ...over }));
    return { r, w, statusSlots };
  };
  // Visible 21 slots after the landing: 20 slots after the expiry was seen.
  const late = await run(21);
  assert.equal(late.r.outcome, "filled");
  assert.equal(actions(late.r, "expired")[0].slot, START + 11n);
  assert.equal(late.r.fill?.slot, START + 10n);
  assert.equal(actions(late.r, "not-bought").length, 0);
  // The old 4-slot window would have said "not bought" for that very fill.
  const old = await run(21, { settleSlots: 4 });
  assert.equal(old.r.outcome, "not-bought");
  // Visible exactly at the last check (32 slots after the expiry was seen): still a fill.
  assert.equal((await run(1 + DEFAULT_SETTLE_SLOTS)).r.outcome, "filled");
  // One slot later, or never: not bought, decided by a status check at the end of the window.
  for (const visible of [2 + DEFAULT_SETTLE_SLOTS, "never"] as const) {
    const { r, statusSlots } = await run(visible);
    assert.equal(r.outcome, "not-bought", String(visible));
    const expired = actions(r, "expired")[0];
    const end = actions(r, "not-bought")[0];
    assert.equal(end.slot, expired.slot + BigInt(DEFAULT_SETTLE_SLOTS));
    assert.equal(statusSlots[statusSlots.length - 1], end.slot, "the last status check is made in the slot that ends the window");
  }
});

test("the Jito tip is inside the buy (last instruction) and nowhere else", async () => {
  const w = new World({ price: afterRecordFrom(200, 200) });
  const r = await runDirectBuy(params(w, { tip: { account: TIP_ACCOUNT, lamports: 5_000n } }));
  assert.equal(r.outcome, "filled");
  const isTip = (i: TransactionInstruction) => i.programId.equals(SystemProgram.programId) && i.keys.some((k) => k.pubkey.equals(TIP_ACCOUNT));
  for (const s of w.buySubmissions) {
    const buy = s.txs[s.txs.length - 1];
    assert.ok(isTip(buy.instructions[buy.instructions.length - 1]), "the tip is the buy's last instruction");
    if (s.txs.length === 2) assert.ok(!s.txs[0].instructions.some(isTip), "set_level pays no tip");
  }
  for (const x of w.relayed) assert.ok(!x.tx.instructions.some(isTip));
});

test("one run, one buy signature: the wallet signs once, every submission carries the same bytes", async () => {
  const w = new World({ price: (s) => (s < START + 10n ? up(50) : s < START + 20n ? up(200) : up(500)), dropFirst: 25 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  assert.equal(w.signCalls, 1);
  assert.equal(w.buySignatures.size, 1);
  assert.ok(w.buySubmissions.length > 20);
  assert.equal(r.fill?.rungIndex, 2);
  assert.equal(r.highestLevelReleased, 2);
  assert.ok(r.buySignature);
});

// --- the wallet's signed buy: only its fee settings may change (checkWalletSignedBuy) ------------

const isCb = (i: TransactionInstruction) => i.programId.equals(COMPUTE_BUDGET_PROGRAM_ID);
const LIGHTHOUSE = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");

/** The buy as `runDirectBuy` builds it (budget 200,000 CU at 5,000 micro-lamports, Jito tip last). */
function builtBuy(): Transaction {
  return buildDirectBuyTransaction({
    user: USER.publicKey,
    mint: MINT,
    tokenProgram: TOKEN_PROGRAM_ID,
    args: baseArgs(),
    buybackRecipient: BUYBACK,
    tokenAccountRent: 2_039_280n,
    computeUnitLimit: 200_000,
    computeUnitPriceMicroLamports: 5_000n,
    jitoTip: { account: TIP_ACCOUNT, lamports: 5_000n },
    recentBlockhash: BLOCKHASH,
  });
}

/** What a wallet returns when it rebuilds the buy with its own budget instructions and signs it. */
function rebuilt(
  built: Transaction,
  budget: TransactionInstruction[],
  o: { payer?: Keypair; signers?: Keypair[]; blockhash?: string; extra?: TransactionInstruction[]; map?: (i: TransactionInstruction) => TransactionInstruction } = {},
): Transaction {
  const payer = o.payer ?? USER;
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: o.blockhash ?? built.recentBlockhash }).add(
    ...budget,
    ...built.instructions.filter((i) => !isCb(i)).map(o.map ?? ((i) => i)),
    ...(o.extra ?? []),
  );
  tx.sign(payer, ...(o.signers ?? []));
  return Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
}

const verdictOf = (built: Transaction, returned: unknown, maxPriorityFeeLamports?: bigint) =>
  checkWalletSignedBuy({ builtMessage: Uint8Array.from(built.serializeMessage()), returned, user: USER.publicKey, maxPriorityFeeLamports });

test("wallet's buy: returned byte-for-byte as built and signed: accepted as it is, the same object", () => {
  const built = builtBuy();
  const builtMessage = Uint8Array.from(built.serializeMessage());
  built.partialSign(USER);
  const v = checkWalletSignedBuy({ builtMessage, returned: built, user: USER.publicKey });
  assert.ok(v.accepted && !v.changed, JSON.stringify(v));
  assert.equal(v.tx, built);
  // The same message without the user's signature: refused, and the reason says so.
  const unsigned = builtBuy();
  const u = verdictOf(unsigned, unsigned);
  assert.ok(!u.accepted);
  assert.match(u.reason, /signature/);
});

test("wallet's buy: only the compute unit price re-set (Solflare's 0.000025 SOL): accepted, with what changed", () => {
  const built = builtBuy();
  const returned = rebuilt(built, [computeUnitLimitIx(200_000), computeUnitPriceIx(100_000n)]);
  const v = verdictOf(built, returned);
  assert.ok(v.accepted && v.changed, JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}` : x)));
  assert.deepEqual(v.change.before, { unitLimit: 200_000, unitPriceMicroLamports: 5_000n });
  assert.deepEqual(v.change.after, { unitLimit: 200_000, unitPriceMicroLamports: 100_000n });
  assert.equal(v.change.priorityFeeLamportsBefore, 1_000n);
  assert.equal(v.change.priorityFeeLamportsAfter, 20_000n);
  assert.equal(5_000n + v.change.priorityFeeLamportsAfter, 25_000n, "the network fee Solflare showed");
  assert.equal(toHex(v.tx.serialize()), toHex(returned.serialize()), "the wallet's bytes, exactly");
  assert.ok(v.tx.verifySignatures(true));
  assert.equal(sigOf(v.tx), sigOf(returned));

  // Other fee-only changes: order of the budget instructions, a higher limit, no price at all.
  for (const budget of [
    [computeUnitPriceIx(50_000n), computeUnitLimitIx(250_000)],
    [computeUnitLimitIx(200_000)],
    [computeUnitLimitIx(300_000), computeUnitPriceIx(5_000n)],
  ]) {
    const x = verdictOf(built, rebuilt(built, budget));
    assert.ok(x.accepted && x.changed, x.accepted ? "" : x.reason);
  }
  // A cap of the caller's choosing.
  assert.equal(DEFAULT_MAX_WALLET_PRIORITY_FEE_LAMPORTS, 100_000n);
  const pricey = rebuilt(built, [computeUnitLimitIx(200_000), computeUnitPriceIx(1_000_000n)]);
  assert.equal(verdictOf(built, pricey).accepted, false);
  assert.equal(verdictOf(built, pricey, 200_000n).accepted, true);
});

test("wallet's buy: refused with the first failing rule, named with program ids and values", () => {
  const built = builtBuy();
  const limit = computeUnitLimitIx(200_000);
  const price = computeUnitPriceIx(5_000n);
  const other = Keypair.generate();
  const buyIx = built.instructions.find((i) => isIx(i, DIRECT_IX.buyDirect))!;
  const readonlyKey = buyIx.keys.find((k) => !k.isWritable && !k.isSigner)!.pubkey;
  const otherHash = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
  const guard = new TransactionInstruction({ programId: LIGHTHOUSE, keys: [], data: Buffer.from([9]) });
  const needsOther = new TransactionInstruction({ programId: LIGHTHOUSE, keys: [{ pubkey: other.publicKey, isSigner: true, isWritable: false }], data: Buffer.from([1]) });
  const onBuy = (f: (i: TransactionInstruction) => TransactionInstruction) => (i: TransactionInstruction) => (isIx(i, DIRECT_IX.buyDirect) ? f(i) : i);
  const versioned = new VersionedTransaction(rebuilt(built, [limit, price]).compileMessage());
  versioned.sign([USER]);
  const badSig = rebuilt(built, [limit, price]);
  badSig.signatures[0].signature = Buffer.alloc(64, 1);

  const cases: [string, unknown, RegExp][] = [
    ["a versioned transaction", versioned, /not a legacy transaction/],
    ["not a transaction", { serialize: () => new Uint8Array(0) }, /not a legacy transaction/],
    ["another fee payer", rebuilt(built, [limit, price], { payer: other }), new RegExp(`fee payer is ${other.publicKey.toBase58()}`)],
    ["an extra signer", rebuilt(built, [limit, price], { signers: [other], extra: [needsOther] }), new RegExp(`2 signatures.*${other.publicKey.toBase58()}`)],
    ["a bad signature", badSig, /signature does not verify/],
    ["another blockhash", rebuilt(built, [limit, price], { blockhash: otherHash }), new RegExp(`blockhash.*${otherHash}`)],
    ["a guard instruction added", rebuilt(built, [limit, price], { extra: [guard] }), new RegExp(`3 instructions besides ComputeBudget where 2 were built.*${LIGHTHOUSE.toBase58()}`)],
    [
      "the buy's data changed",
      rebuilt(built, [limit, price], { map: onBuy((i) => new TransactionInstruction({ programId: i.programId, keys: i.keys, data: Buffer.from(i.data.map((b, n) => (n === 9 ? b ^ 1 : b))) })) }),
      new RegExp(`instruction 2 \\(program ${RUNG_PROGRAM_ID.toBase58()}\\): its data differ`),
    ],
    [
      "an account made writable",
      rebuilt(built, [limit, price], { map: onBuy((i) => new TransactionInstruction({ programId: i.programId, keys: i.keys.map((k) => (k.pubkey.equals(readonlyKey) ? { ...k, isWritable: true } : k)), data: i.data })) }),
      new RegExp(`accounts differ.*${readonlyKey.toBase58()}`),
    ],
    ["a heap frame request", rebuilt(built, [limit, price, ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 })]), /RequestHeapFrame/],
    ["the price set twice", rebuilt(built, [limit, price, computeUnitPriceIx(6_000n)]), /SetComputeUnitPrice more than once/],
    ["the limit lowered", rebuilt(built, [computeUnitLimitIx(150_000), price]), /150000 is below the built 200000/],
    ["the limit removed", rebuilt(built, [price]), /SetComputeUnitLimit was removed/],
    ["a priority fee above the cap", rebuilt(built, [limit, computeUnitPriceIx(1_000_000n)]), /200000 lamports.*above the cap of 100000/],
  ];
  for (const [what, returned, reason] of cases) {
    const v = verdictOf(built, returned);
    assert.ok(!v.accepted, `${what}: accepted`);
    assert.match(v.reason, reason, what);
    assert.doesNotMatch(v.reason, /not the one built, or not validly signed/);
  }
});

test("wallet's buy: refused when the message lists an account no instruction uses, or no longer fits in 1232 bytes", () => {
  const built = builtBuy();
  // An unused account appended to the message (a legacy message signed as such).
  const m = rebuilt(built, [computeUnitLimitIx(200_000), computeUnitPriceIx(9_000n)]).compileMessage();
  const unused = Keypair.generate().publicKey;
  const padded = new Message({
    header: { ...m.header, numReadonlyUnsignedAccounts: m.header.numReadonlyUnsignedAccounts + 1 },
    accountKeys: [...m.accountKeys, unused],
    recentBlockhash: m.recentBlockhash,
    instructions: m.instructions,
  });
  const vt = new VersionedTransaction(padded);
  vt.sign([USER]);
  const v = verdictOf(built, Transaction.from(vt.serialize()));
  assert.ok(!v.accepted);
  assert.match(v.reason, new RegExp(`${unused.toBase58()}.*no instruction uses`));

  // Fits as built, not with the wallet's two budget instructions.
  const big = new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: USER.publicKey, isSigner: true, isWritable: true }], data: Buffer.alloc(1_050, 1) });
  const small = new Transaction({ feePayer: USER.publicKey, recentBlockhash: BLOCKHASH }).add(big);
  assert.ok(small.serialize({ requireAllSignatures: false, verifySignatures: false }).length <= 1_232);
  const grown = new Transaction({ feePayer: USER.publicKey, recentBlockhash: BLOCKHASH }).add(computeUnitLimitIx(200_000), computeUnitPriceIx(5_000n), big);
  grown.sign(USER);
  const g = verdictOf(small, grown);
  assert.ok(!g.accepted);
  assert.match(g.reason, /1232/);
});

test("readComputeBudget decodes the limit and the price and names what else it finds", () => {
  assert.deepEqual(readComputeBudget(builtBuy().instructions), { unitLimit: 200_000, unitPriceMicroLamports: 5_000n });
  assert.deepEqual(readComputeBudget([]), {});
  const heap = readComputeBudget([ComputeBudgetProgram.requestHeapFrame({ bytes: 32 * 1024 })]);
  assert.match(heap.problem ?? "", /RequestHeapFrame/);
});

// --- runs with a wallet that changes the fee settings --------------------------------------------

test("a wallet that only re-prices the fee: its own bytes are what every submission carries, Jito bundles included", async () => {
  const w = new World({ price: afterRecordFrom(200, 200), dropFirst: 2 });
  let returned: Transaction | undefined;
  const posted: string[][] = [];
  const jito = bundleTransport({
    url: "https://block-engine.example",
    fetch: async (_url, init) => {
      const body = JSON.parse(init?.body ?? "{}");
      posted.push(typeof body.params[0] === "string" ? [body.params[0]] : body.params[0]);
      return { ok: true, status: 200, json: async () => ({ result: "x" }) };
    },
    sendRelayed: async () => "sig",
  });
  const inner = w.transport();
  const transport: Transport = {
    name: "fake+jito",
    atomicPair: jito.atomicPair,
    submitBuy: async (txs) => {
      await jito.submitBuy(txs);
      return inner.submitBuy(txs);
    },
    submitRelayed: inner.submitRelayed,
  };
  const r = await runDirectBuy(params(w, { user: w.signer("reprice", 0, (t) => (returned = t)), transport }));
  assert.equal(r.outcome, "filled", r.reason);
  assert.ok(returned);
  const walletWire = toHex(returned.serialize());
  // Jito takes no pair: the raise went out as set_level alone on the relayed road.
  assert.equal(w.bundles().length, 0);
  assert.ok(setLevelsSent(w).length >= 1, "a level raise went out");
  assert.equal(r.fill?.rungIndex, 1);
  for (const p of posted) assert.equal(p.length, 1, "the block engine only ever gets the buy alone");
  for (const s of w.buySubmissions) assert.equal(toHex(s.txs[s.txs.length - 1].serialize()), walletWire);
  for (const p of posted) assert.equal(toHex(base64Decode(p[p.length - 1])), walletWire, "the block engine gets the wallet's buy");
  assert.equal(r.buySignature, sigOf(returned));
  assert.equal(w.buySignatures.size, 1);
  const changed = actions(r, "wallet-changed");
  assert.equal(changed.length, 1);
  assert.match(changed[0].reason, /unit limit 200000 -> 200000/);
  assert.match(changed[0].reason, /unit price 5000 -> 100000 micro-lamports/);
  assert.match(changed[0].reason, /priority fee 1000 -> 20000 lamports/);
  assert.deepEqual(r.walletChange?.after, { unitLimit: 200_000, unitPriceMicroLamports: 100_000n });

  // The byte-identical wallet: no such entry, nothing reported as changed.
  const w2 = new World({ price: () => up(50) });
  const r2 = await runDirectBuy(params(w2));
  assert.equal(actions(r2, "wallet-changed").length, 0);
  assert.equal(r2.walletChange, undefined);
});

test("a refused wallet transaction: the log and the reason say which rule failed, and nothing is sent", async () => {
  const cases: [Parameters<World["signer"]>[0], RegExp][] = [
    ["alter", new RegExp(SystemProgram.programId.toBase58())],
    ["unsigned", /signature does not verify/],
    ["overprice", /200000 lamports.*above the cap of 100000/],
  ];
  for (const [kind, why] of cases) {
    const w = new World({ price: () => up(50) });
    const r = await runDirectBuy(params(w, { user: w.signer(kind) }));
    assert.equal(r.outcome, "refused", kind);
    assert.match(r.reason, why, kind);
    assert.match(actions(r, "refused")[0].reason, why, kind);
    assert.doesNotMatch(r.reason, /differs from the one built; nothing was sent$/);
    assert.equal(w.buySubmissions.length + w.relayed.length + w.relayerCalls, 0);
  }
  // A higher cap of the caller's lets the same wallet through.
  const w = new World({ price: () => up(50) });
  const r = await runDirectBuy(params(w, { user: w.signer("overprice"), maxWalletPriorityFeeLamports: 200_000n }));
  assert.equal(r.outcome, "filled");
});

// --- runs: the buy does not wait for the record --------------------------------------------------

test("the first buy goes out in the slot the wallet returns, before the record is confirmed; the record is used once it is", async () => {
  const w = new World({ price: () => up(50), dropFirst: 4, recordDelay: 2 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  const subs = actions(r, "submit-buy");
  const confirmed = actions(r, "record-confirmed");
  assert.equal(confirmed.length, 1);
  assert.equal(subs[0].slot, START);
  assert.equal(subs[0].reference, "fallback");
  assert.ok(subs[0].slot < confirmed[0].slot, "a buy before the record");
  assert.ok(actions(r, "record-sent")[0].slot <= START + 1n, "the record goes out as soon as the relayer has co-signed it");
  assert.equal(subs[subs.length - 1].reference, "record");
  assert.equal(r.fill?.referenceSlot, w.record!.slot);
  assert.equal(r.mode, "record");
  assert.equal(actions(r, "no-record").length, 0);

  // The first buy lands against the fallback; the record is written while its landing is
  // not visible yet: the result says the chain used the fallback, not "no-record".
  const w2 = new World({ price: () => up(50), fillVisibleDelay: 4 });
  const r2 = await runDirectBuy(params(w2));
  assert.equal(r2.outcome, "filled");
  assert.ok(w2.record, "a record was written");
  assert.equal(r2.fill?.referenceSlot, 0n);
  assert.equal(r2.mode, "fallback");
});

test("a record that confirms after the sender stopped expecting it is still used as the program uses it, without level raises", async () => {
  // 2% up from the start: rung 0 against the seen price refuses it. The record arrives
  // 10 slots after it is sent; the sender stops expecting it after 3.
  const w = new World({ price: () => up(200), recordDelay: 10 });
  const r = await runDirectBuy(params(w, { recordTimeoutSlots: 3 }));
  assert.equal(r.outcome, "filled");
  const gaveUp = actions(r, "no-record")[0];
  assert.equal(gaveUp.slot, START + 3n);
  const late = actions(r, "record-confirmed")[0];
  assert.ok(late.slot >= w.record!.slot && late.slot > gaveUp.slot);
  assert.match(late.reason, /no level raises/);
  assert.equal(r.fill?.referenceSlot, w.record!.slot, "the late record was the program's reference");
  assert.equal(r.mode, "record");

  // The same late record, then the price moves 2% further: rung 1 would admit it, but no raise.
  const w2 = new World({ price: afterRecordFrom(200, 200), recordDelay: 10 });
  const r2 = await runDirectBuy(params(w2, { recordTimeoutSlots: 3, lifetimeSlots: 30n }));
  assert.equal(r2.outcome, "not-bought");
  assert.equal(setLevelsSent(w2).length, 0);
  assert.ok(actions(r2, "wait").some((e) => e.reference === "record" && e.reason === "beyond-open-level"));
  assert.equal(r2.mode, "record", "a record was written");
});

// --- runs: the time the wallet takes ------------------------------------------------------------

test("the wallet's approval: the slot it returned and the slots it took are logged; the lifetime left is counted from sign_slot", async () => {
  const w = new World({ price: () => up(50) });
  const r = await runDirectBuy(params(w, { user: w.signer("honest", 7) }));
  assert.equal(r.outcome, "filled");
  assert.equal(r.signSlot, START);
  assert.equal(r.walletReturnedSlot, START + 7n);
  const signed = actions(r, "signed")[0];
  assert.equal(signed.slot, START + 7n);
  assert.match(signed.reason, /returned at slot 1007 after 7 slots of approval; 33 slots left/);
  assert.equal(actions(r, "submit-buy")[0].slot, START + 7n);
});

test("a wallet that returns after valid_until_slot: not bought, nothing is sent", async () => {
  const w = new World({ price: () => up(50) });
  const r = await runDirectBuy(params(w, { user: w.signer("honest", 12), lifetimeSlots: 10n }));
  assert.equal(r.outcome, "not-bought");
  assert.match(r.reason, /the wallet returned at slot 1012, past valid_until_slot 1010/);
  assert.equal(w.buySubmissions.length + w.relayed.length + w.relayerCalls, 0);
  assert.equal(actions(r, "not-bought").length, 1);
});

test("approvalAllowanceSlots lengthens the lifetime, still within the program maximum and the blockhash", async () => {
  const run = async (o: Partial<DirectRunParams>, blockhashAhead = 150n) => {
    const w = new World({ price: () => up(50), blockhashAhead });
    return runDirectBuy(params(w, o));
  };
  assert.equal((await run({ lifetimeSlots: 40n })).validUntilSlot, START + 40n, "default: no allowance");
  assert.equal((await run({ lifetimeSlots: 40n, approvalAllowanceSlots: 50n })).validUntilSlot, START + 90n);
  assert.equal((await run({ lifetimeSlots: 100n, approvalAllowanceSlots: 120n })).validUntilSlot, START + 150n, "blockhash room");
  assert.equal((await run({ lifetimeSlots: 200n, approvalAllowanceSlots: 200n }, 1_000n)).validUntilSlot, START + MAX_DIRECT_LIFETIME_SLOTS);
});

// --- transports and the relayer ----------------------------------------------------------------

function signedPair(): [Transaction, Transaction] {
  const ref = Keypair.generate();
  const level = new Transaction({ feePayer: RELAYER.publicKey, recentBlockhash: BLOCKHASH }).add(
    new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: ref.publicKey, isSigner: true, isWritable: false }], data: Buffer.from([1]) }),
  );
  level.sign(RELAYER, ref);
  const buy = new Transaction({ feePayer: USER.publicKey, recentBlockhash: BLOCKHASH }).add(
    SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: TIP_ACCOUNT, lamports: 1_000 }),
  );
  buy.sign(USER);
  return [level, buy];
}

test("bundleTransport: the buy goes alone as a bundle-only transaction; it never takes a pair; a tipped relayed transaction goes as a bundle of one AND through the RPC", async () => {
  const calls: { url: string; body: { method: string; params: unknown[] } }[] = [];
  const relayedRaw: Uint8Array[] = [];
  const t = bundleTransport({
    url: "https://block-engine.example",
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init?.body ?? "{}") });
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "x" }) };
    },
    sendRelayed: async (raw) => {
      relayedRaw.push(raw);
      return "sig";
    },
  });
  assert.equal(t.atomicPair, false, "Jito refuses a bundle whose jitodontfront buy is not at index 0");
  const [level, buy] = signedPair();
  assert.equal((await t.submitBuy([buy])).accepted, true);
  assert.equal(calls[0].url, "https://block-engine.example/api/v1/transactions?bundleOnly=true");
  assert.equal(calls[0].body.method, "sendTransaction");
  assert.deepEqual(base64Decode(calls[0].body.params[0] as string), Uint8Array.from(buy.serialize()));
  // A pair is refused here, before any request: the buy may only ever be alone (index 0).
  const pair = await t.submitBuy([level, buy]);
  assert.equal(pair.accepted, false);
  assert.match(pair.detail ?? "", /alone/);
  assert.equal(calls.length, 1);
  // Without a tip, a relayed transaction cannot be a bundle (Jito's minimum): the RPC only.
  assert.equal((await t.submitRelayed(level)).accepted, true);
  assert.equal(calls.length, 1, "an untipped relayed transaction never goes to the block engine");
  assert.equal(relayedRaw.length, 1);
  // With the relayer's tip: a bundle of one AND the RPC, the same bytes on both roads.
  const ref = Keypair.generate();
  const tipped = new Transaction({ feePayer: RELAYER.publicKey, recentBlockhash: BLOCKHASH }).add(
    new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: ref.publicKey, isSigner: true, isWritable: false }], data: Buffer.from([1]) }),
    relayedTipIx(RELAYER.publicKey, TIP_ACCOUNT, 1_000n),
  );
  tipped.sign(RELAYER, ref);
  assert.equal((await t.submitRelayed(tipped)).accepted, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://block-engine.example/api/v1/transactions?bundleOnly=true");
  assert.deepEqual(base64Decode(calls[1].body.params[0] as string), Uint8Array.from(tipped.serialize()));
  assert.equal(relayedRaw.length, 2);
  assert.deepEqual(relayedRaw[1], Uint8Array.from(tipped.serialize()));
  // Accepted when either road accepts; refused, with both reasons, when neither does.
  const half = bundleTransport({
    url: "https://block-engine.example",
    fetch: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    sendRelayed: async () => "sig",
  });
  assert.equal((await half.submitRelayed(tipped)).accepted, true);
  const none = bundleTransport({
    url: "https://block-engine.example",
    fetch: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    sendRelayed: async () => {
      throw new Error("rpc down");
    },
  });
  const both = await none.submitRelayed(tipped);
  assert.equal(both.accepted, false);
  assert.match(both.detail ?? "", /429/);
  assert.match(both.detail ?? "", /rpc down/);

  const refusing = bundleTransport({
    url: "https://block-engine.example",
    fetch: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    sendRelayed: async () => "sig",
  });
  const res = await refusing.submitBuy([buy]);
  assert.equal(res.accepted, false);
  assert.match(res.detail ?? "", /429/);
});

test("preflightTransport: sends only what simulates cleanly", async () => {
  const sent: string[] = [];
  const simulated: string[] = [];
  let failBuy = true;
  const t = preflightTransport({
    simulate: async (tx) => {
      simulated.push(toHex(tx.serialize()));
      const isBuy = tx.feePayer?.equals(USER.publicKey);
      return isBuy && failBuy ? { err: { InstructionError: [0, { Custom: 6042 }] }, logs: ["slippage"] } : { err: null, logs: [] };
    },
    send: async (raw) => {
      sent.push(toHex(raw));
      return "sig";
    },
    confirm: async () => true,
  });
  const [level, buy] = signedPair();
  assert.equal(t.atomicPair, false, "set_level then the buy is not atomic: the sender raises through submitRelayed here too");
  const refused = await t.submitBuy([buy]);
  assert.equal(refused.accepted, false);
  assert.equal(sent.length, 0, "a failing simulation sends nothing");
  failBuy = false;
  assert.equal((await t.submitBuy([buy])).accepted, true);
  assert.deepEqual(sent, [toHex(buy.serialize())]);
  // A pair: set_level first, then the buy, each only after a clean simulation.
  sent.length = 0;
  assert.equal((await t.submitBuy([level, buy])).accepted, true);
  assert.deepEqual(sent, [toHex(level.serialize()), toHex(buy.serialize())]);
  sent.length = 0;
  failBuy = true;
  await t.submitBuy([level, buy]);
  assert.deepEqual(sent, [toHex(level.serialize())], "devnet approximation: the level lands even if the buy then fails");
});

test("preflightTransport: a transaction the chain already processed is not a refusal and is not sent again", async () => {
  const sent: string[] = [];
  const processed = new Set<string>();
  const t = preflightTransport({
    simulate: async (tx) => (processed.has(toHex(tx.serialize())) ? { err: "AlreadyProcessed", logs: [] } : { err: null, logs: [] }),
    send: async (raw) => {
      sent.push(toHex(raw));
      return "sig";
    },
    confirm: async () => {
      throw new Error("an already processed set_level needs no confirmation");
    },
  });
  const [level, buy] = signedPair();
  // The buy landed in an earlier slot and is submitted again before its status is seen.
  processed.add(toHex(buy.serialize()));
  const again = await t.submitBuy([buy]);
  assert.equal(again.accepted, true);
  assert.match(again.detail ?? "", /already processed/);
  assert.equal(sent.length, 0);
  // A pair whose set_level already landed: the buy still goes out.
  processed.clear();
  processed.add(toHex(level.serialize()));
  const pair = await t.submitBuy([level, buy]);
  assert.equal(pair.accepted, true);
  assert.deepEqual(sent, [toHex(buy.serialize())]);
});

test("base58Encode writes signatures and keys as web3.js does", () => {
  for (let i = 0; i < 20; i++) {
    const k = Keypair.generate().publicKey;
    assert.equal(base58Encode(k.toBytes()), k.toBase58());
  }
  assert.equal(base58Encode(new Uint8Array(32)), PublicKey.default.toBase58());
  const tx = new Transaction({ feePayer: USER.publicKey, recentBlockhash: BLOCKHASH }).add(
    SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: TIP_ACCOUNT, lamports: 1 }),
  );
  tx.sign(USER);
  const sig = Uint8Array.from(tx.signature!);
  assert.deepEqual(base58Decode(base58Encode(sig)), sig, "64-byte signatures round-trip");
});

test("keypairRelayer co-signs as fee payer; keypairSigner signs as the user", async () => {
  const ref = Keypair.generate();
  const tx = new Transaction({ feePayer: RELAYER.publicKey, recentBlockhash: BLOCKHASH }).add(
    new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: ref.publicKey, isSigner: true, isWritable: false }], data: Buffer.from([1]) }),
  );
  tx.partialSign(ref);
  assert.equal(tx.verifySignatures(true), false);
  const out = await keypairRelayer(RELAYER).cosign(tx);
  assert.equal(out.verifySignatures(true), true);
  const buy = new Transaction({ feePayer: USER.publicKey, recentBlockhash: BLOCKHASH }).add(
    SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: TIP_ACCOUNT, lamports: 1 }),
  );
  assert.equal((await keypairSigner(USER).signTransaction(buy)).verifySignatures(true), true);
});

// --- Jito: no atomic pair, the relayer's own tip, honest mode, quiet duplicates -------------------

const isSetLevelTx = (tx: Transaction) => isIx(tx.instructions[0], DIRECT_IX.setLevel);
const levelOf = (tx: Transaction) => tx.instructions[0].data[8];
const relayedSetLevels = (w: World) => w.relayed.filter((x) => isSetLevelTx(x.tx));
const handedLevels = (w: World) => w.cosigned.filter(isSetLevelTx).map(levelOf);

test("Jito (no atomic pair): a raise goes as set_level alone on the relayed road; the buy goes alone every slot and fills at the raised level once the chain shows it", async () => {
  const w = new World({ price: afterRecordFrom(200, 200), pair: false, levelDelay: 3 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled", r.reason);
  assert.equal(r.fill?.rungIndex, 1);
  assert.equal(w.bundles().length, 0, "never a pair");
  assert.ok(w.buySubmissions.every((s) => s.txs.length === 1));
  const levels = relayedSetLevels(w);
  assert.ok(levels.length >= 1);
  assert.equal(new Set(levels.map((x) => sigOf(x.tx))).size, 1, "one set_level, re-sent as the same bytes");
  assert.equal(levelOf(levels[0].tx), 1);
  assert.deepEqual(handedLevels(w), [1], "handed to the relayer once");
  const sent = actions(r, "level-sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].level, 1);
  assert.equal(sent[0].released, 1);
  assert.equal(r.highestLevelReleased, 1);
  // The buy kept going out alone while the raise was in flight; it filled only once the level was written.
  const written = levels[0].slot + 3n;
  const during = actions(r, "submit-buy").filter((e) => e.slot >= sent[0].slot && e.slot < written);
  assert.ok(during.length >= 2, `${during.length} submissions while the raise was in flight`);
  for (const e of during) assert.match(e.reason, /set_level\(1\) in flight/);
  assert.ok(r.fill!.slot >= written, "filled at level 1 only once the chain showed it");
  assert.equal(w.record?.level, 1);
});

test("Jito: while a raise is in flight the same level is never handed again; level 2 only once the price needs it, and a price that needs 2 at once gets one set_level(2)", async () => {
  // (a) the price needs 1 and set_level(1) never lands: handed once, re-sent as the same bytes, spaced.
  const a = new World({ price: afterRecordFrom(200, 200), pair: false, levelDelay: 10_000 });
  const ra = await runDirectBuy(params(a, { lifetimeSlots: 30n }));
  assert.equal(ra.outcome, "not-bought");
  assert.deepEqual(handedLevels(a), [1]);
  const sends = relayedSetLevels(a);
  assert.ok(sends.length >= 3, `${sends.length} sends`);
  assert.equal(new Set(sends.map((x) => sigOf(x.tx))).size, 1);
  for (let i = 1; i < sends.length; i++) assert.equal(sends[i].slot - sends[i - 1].slot, BigInt(DEFAULT_RELAYED_RESEND_SLOTS));
  assert.equal(ra.highestLevelReleased, 1);

  // (b) the price needs 2 at once: one set_level(2), never a set_level(1).
  const b = new World({ price: afterRecordFrom(200, 500), pair: false, levelDelay: 2 });
  const rb = await runDirectBuy(params(b));
  assert.equal(rb.outcome, "filled", rb.reason);
  assert.equal(rb.fill?.rungIndex, 2);
  assert.deepEqual(handedLevels(b), [2]);
  assert.equal(rb.highestLevelReleased, 2);

  // (c) 1 first; set_level(1) is slow; the price then needs 2: set_level(2) is handed (once), and it fills at 2.
  const c = new World({
    pair: false,
    levelDelay: 8,
    price: (s, w) => (w.record && s >= w.record.slot ? (s < w.record.slot + 4n ? upFrom(200, 200) : upFrom(200, 500)) : up(200)),
  });
  const rc = await runDirectBuy(params(c));
  assert.equal(rc.outcome, "filled", rc.reason);
  assert.equal(rc.fill?.rungIndex, 2);
  assert.deepEqual(handedLevels(c), [1, 2]);
  assert.deepEqual(
    actions(rc, "level-sent").map((e) => e.level),
    [1, 2],
  );
});

test("relayedTip: the record, the set_level and the cancel carry the relayer's tip (last, a plain transfer, no jitodontfront); the buy keeps its own tip with jitodontfront", async () => {
  const RT = Keypair.generate().publicKey;
  const relayedTip = { account: RT, lamports: 1_000n };
  const isRelayerTip = (tx: Transaction) => {
    const last = tx.instructions[tx.instructions.length - 1];
    return (
      last.programId.equals(SystemProgram.programId) &&
      last.keys.length === 2 &&
      last.keys[0].pubkey.equals(RELAYER.publicKey) &&
      last.keys[1].pubkey.equals(RT) &&
      last.data.readBigUInt64LE(4) === 1_000n
    );
  };
  const noMarker = (tx: Transaction) => !tx.compileMessage().accountKeys.some((k) => k.toBase58().startsWith("jitodontfront"));
  const w = new World({ price: afterRecordFrom(200, 200), pair: false, levelDelay: 2 });
  const r = await runDirectBuy(params(w, { tip: { account: TIP_ACCOUNT, lamports: 5_000n }, relayedTip }));
  assert.equal(r.outcome, "filled", r.reason);
  assert.equal(r.fill?.rungIndex, 1);
  const kinds = new Set<string>();
  for (const x of w.relayed) {
    assert.ok(isRelayerTip(x.tx), "the relayer's tip is the last instruction");
    assert.ok(noMarker(x.tx), "no jitodontfront in a relayed transaction");
    kinds.add(isSetLevelTx(x.tx) ? "set_level" : "record");
  }
  assert.deepEqual([...kinds].sort(), ["record", "set_level"]);
  for (const s of w.buySubmissions) {
    const buy = s.txs[0];
    assert.ok(buy.instructions[buy.instructions.length - 1].keys.some((k) => k.pubkey.equals(JITO_DONT_FRONT)), "the buy keeps jitodontfront");
  }

  // The cancel too.
  const w2 = new World({
    price: afterRecordFrom(1_000, 1_000),
    pair: false,
    onSlot: (s, world) => {
      if (s === START + 8n) world.cancel.aborted = true;
    },
  });
  const r2 = await runDirectBuy(params(w2, { relayedTip }));
  assert.equal(r2.outcome, "cancelled");
  const cancels = w2.relayed.filter((x) => isSetLevelTx(x.tx) && levelOf(x.tx) === LEVEL_CANCELLED);
  assert.ok(cancels.length >= 1);
  for (const x of w2.relayed) assert.ok(isRelayerTip(x.tx) && noMarker(x.tx));

  // Without relayedTip: exactly the instruction, as before.
  const w3 = new World({ price: () => up(50) });
  await runDirectBuy(params(w3));
  for (const x of w3.relayed) assert.equal(x.tx.instructions.length, 1);
});

test("a relayed record not seen yet is re-sent as the same bytes every relayedResendSlots slots, and no more once the chain shows it", async () => {
  assert.equal(DEFAULT_RELAYED_RESEND_SLOTS, 5);
  const records = (w: World) => w.relayed.filter((x) => isIx(x.tx.instructions[0], DIRECT_IX.recordReference));
  const w = new World({ price: () => up(200), recordDelay: 12 });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 30n }));
  const sent = records(w);
  assert.equal(new Set(sent.map((x) => sigOf(x.tx))).size, 1);
  assert.equal(sent.length, 3, sent.map((x) => x.slot).join(","));
  for (let i = 1; i < sent.length; i++) assert.equal(sent[i].slot - sent[i - 1].slot, 5n);
  assert.ok(sent.every((x) => x.slot < w.record!.slot), "nothing after the record was written");
  assert.equal(actions(r, "record-sent").length, 1, "re-sends are not logged as new records");
  // 0: sent once, never again.
  const w2 = new World({ price: () => up(200), recordDelay: 12 });
  await runDirectBuy(params(w2, { lifetimeSlots: 30n, relayedResendSlots: 0 }));
  assert.equal(records(w2).length, 1);
});

test("mode: 'fallback' whenever the fill used the seen price although a record was sent (landed after the fill, or still in flight); the record's slots are reported", async () => {
  // The record is written 6 slots after it is sent; the buy lands before it and is seen at once.
  const w = new World({ price: () => up(50), recordDelay: 6, dropFirst: 1 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  assert.equal(r.fill?.referenceSlot, 0n);
  assert.equal(actions(r, "record-sent").length, 1);
  assert.equal(r.mode, "fallback", "a record was sent: the fill used the fallback, not 'no record'");
  assert.equal(r.record.sentSlot, actions(r, "record-sent")[0].slot);
  assert.equal(r.record.writtenSlot, undefined, "still in flight when the fill was read");
  assert.equal(r.record.confirmedSlot, undefined);

  // The landing becomes visible only after the record is written: still the fallback, and the
  // record's slot is known (after the fill's).
  const w2 = new World({ price: () => up(50), recordDelay: 3, fillVisibleDelay: 8, dropFirst: 1 });
  const r2 = await runDirectBuy(params(w2));
  assert.equal(r2.outcome, "filled");
  assert.equal(r2.fill?.referenceSlot, 0n);
  assert.equal(r2.mode, "fallback");
  assert.equal(r2.record.writtenSlot, w2.record!.slot);
  assert.ok(r2.record.writtenSlot! > r2.fill!.slot, "the record landed after the buy");
  assert.ok(r2.record.confirmedSlot !== undefined);

  // A fill that used the record says "record", with the record's slots.
  const w3 = new World({ price: () => up(50), dropFirst: 4, recordDelay: 2 });
  const r3 = await runDirectBuy(params(w3));
  assert.equal(r3.mode, "record");
  assert.equal(r3.record.writtenSlot, r3.fill?.referenceSlot);

  // The relayer failed: no record was sent: "no-record".
  const w4 = new World({ relayer: "down", price: () => up(50) });
  const r4 = await runDirectBuy(params(w4));
  assert.equal(r4.mode, "no-record");
  assert.equal(r4.record.sentSlot, undefined);
});

test("quiet duplicates: once the chain shows any status for the buy it is not submitted again (read before each submission)", async () => {
  // The landing shows as "processed" at once and as confirmed 4 slots later.
  const w = new World({ price: () => up(50), anyStatus: true, fillVisibleDelay: 4, dropFirst: 1 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  const landedAt = r.fill!.slot;
  assert.equal(w.buySubmissions.filter((s) => s.slot > landedAt).length, 0, "no submission after the landing");
  assert.ok(actions(r, "wait").some((e) => /already has a status/.test(e.reason)));
  // Without such a status (only confirmed ones), the same world re-submits until confirmed.
  const w2 = new World({ price: () => up(50), fillVisibleDelay: 4, dropFirst: 1 });
  const r2 = await runDirectBuy(params(w2));
  assert.ok(w2.buySubmissions.filter((s) => s.slot > r2.fill!.slot).length > 0);
});

test("quiet duplicates: a submission refused after the buy landed is not logged as transport-refused when the next status read shows the landing; refusals before it are", async () => {
  // Refused at START and START+1 (not landed), lands at START+2, a duplicate at START+3 is refused, confirmed at START+4.
  const w = new World({ price: () => up(50), refuseFirst: 2, refuseLanded: true, fillVisibleDelay: 2 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  assert.equal(r.fill?.slot, START + 2n);
  assert.ok(w.buySubmissions.some((s) => s.slot === START + 3n), "the duplicate was submitted and refused");
  const refused = actions(r, "transport-refused");
  assert.deepEqual(
    refused.map((e) => e.slot),
    [START, START + 1n],
  );
  for (const e of refused) assert.match(e.reason, /429/);
});

test("bundleTransport: a private relayed transaction goes ONLY to the block engine, never through the RPC; without a tip it is not sent at all", async () => {
  const calls: string[] = [];
  let rpcSends = 0;
  const t = bundleTransport({
    url: "https://block-engine.example",
    fetch: async (url) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "x" }) };
    },
    sendRelayed: async () => {
      rpcSends++;
      return "sig";
    },
  });
  const ref = Keypair.generate();
  const make = (tip: boolean) => {
    const tx = new Transaction({ feePayer: RELAYER.publicKey, recentBlockhash: BLOCKHASH }).add(
      new TransactionInstruction({ programId: RUNG_PROGRAM_ID, keys: [{ pubkey: ref.publicKey, isSigner: true, isWritable: false }], data: Buffer.from([1]) }),
    );
    if (tip) tx.add(relayedTipIx(RELAYER.publicKey, TIP_ACCOUNT, 1_000n));
    tx.sign(RELAYER, ref);
    return tx;
  };
  // Seen before it lands, a record can be front-run: the price is pushed first and the record
  // captures the pushed price (docs/ATTACKS.md, scenarios 4b' and 5b). The private road shows it
  // to the block engine only.
  assert.equal((await t.submitRelayed(make(true), { private: true })).accepted, true);
  assert.equal(calls.length, 1);
  assert.equal(rpcSends, 0, "a private relayed transaction never goes through the RPC");
  const untipped = await t.submitRelayed(make(false), { private: true });
  assert.equal(untipped.accepted, false);
  assert.match(untipped.detail ?? "", /tip/);
  assert.equal(calls.length, 1);
  assert.equal(rpcSends, 0);
  // Not private (a cancel): both roads, as before.
  assert.equal((await t.submitRelayed(make(true))).accepted, true);
  assert.equal(calls.length, 2);
  assert.equal(rpcSends, 1);
});

test("the record and a raise's set_level are submitted as private; a cancel is not", async () => {
  // Outside rung 0 before the record (so nothing fills on the fallback), the record captures that
  // price, then the price moves 2% more: the device raises to level 1.
  const w = new World({ pair: false, price: afterRecordFrom(1_000, 200) });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  const kinds = w.relayed.map((x) => ({ record: isIx(x.tx.instructions[0], DIRECT_IX.recordReference), private: x.private }));
  assert.ok(kinds.some((k) => k.record), "a record was sent");
  assert.ok(kinds.some((k) => !k.record), "a set_level was sent");
  assert.ok(kinds.every((k) => k.private === true), "the record and the set_level all went as private");
  // A cancel may be public: seeing it early harms nobody.
  const w2 = new World({
    pair: false,
    price: afterRecordFrom(1_000, 1_000), // beyond rung 2 after the record: nothing fills, nothing is raised
    onSlot: (s, world) => {
      if (s === START + 8n) world.cancel.aborted = true;
    },
  });
  const r2 = await runDirectBuy(params(w2));
  assert.equal(r2.outcome, "cancelled");
  const cancels = w2.relayed.filter((x) => isIx(x.tx.instructions[0], DIRECT_IX.setLevel) && x.tx.instructions[0].data[8] === LEVEL_CANCELLED);
  assert.ok(cancels.length > 0);
  assert.ok(cancels.every((x) => x.private !== true), "the cancel went on the public road too");
});

test("a buy the chain already shows moves the price itself: no level is handed while its status is not confirmed yet", async () => {
  // Inside level 0 until the buy lands; from then on the reserves carry the buy's own effect
  // (+2%: it would "need" level 1). The landing is confirmed 4 slots later. Seen on devnet,
  // 10 Dec 2026: the sender handed set_level(2) for a buy that had already filled at rung 0.
  const w = new World({ price: (_s, world) => (world.landed.size > 0 ? up(200) : up(50)), anyStatus: true, fillVisibleDelay: 4, dropFirst: 3 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled");
  assert.equal(r.fill?.rungIndex ?? 0, 0);
  assert.deepEqual(handedLevels(w), [], "no set_level left the device");
  assert.equal(r.highestLevelReleased, 0);
  assert.equal(actions(r, "level-sent").length, 0);
  assert.equal(w.buySubmissions.filter((s) => s.slot > r.fill!.slot).length, 0);
});

test("connectionChain.getSignatureSeen: any status of any commitment counts; none does not", async () => {
  const statuses: Record<string, unknown> = { a: { slot: 5, confirmationStatus: "processed", err: null }, b: null };
  const fake = { getSignatureStatuses: async (sigs: string[]) => ({ value: sigs.map((s) => statuses[s] ?? null) }) } as unknown as Parameters<typeof connectionChain>[0];
  const c = connectionChain(fake);
  assert.equal(await c.getSignatureSeen!("a"), true);
  assert.equal(await c.getSignatureSeen!("b"), false);
  assert.equal(await c.getSignatureStatus("a"), null, "processed is not yet a landing");
});

// --- fewer RPC reads per slot (one status read, the slot from the price read, the record and
// --- block height read only when they can have changed); directSender-load.test.ts counts them.

test("one read per slot (oneRead): the same guards — a buy the chain shows stops every decision; no submission after the landing; no level from a price the buy moved", async () => {
  // As "a buy the chain already shows moves the price itself", through getSignatureState; with the
  // pause between passes (and its status read after a submission) and without it.
  const run = async (minPassIntervalMs?: number) => {
    const w = new World({ price: (_s, world) => (world.landed.size > 0 ? up(200) : up(50)), anyStatus: true, fillVisibleDelay: 4, dropFirst: 3, oneRead: true });
    const r = await runDirectBuy(params(w, { minPassIntervalMs }));
    assert.equal(r.outcome, "filled");
    assert.equal(r.fill?.rungIndex ?? 0, 0);
    assert.deepEqual(handedLevels(w), [], "no set_level left the device");
    assert.equal(r.highestLevelReleased, 0);
    assert.equal(w.buySubmissions.filter((s) => s.slot > r.fill!.slot).length, 0, "no submission after the landing");
    return { w, r };
  };
  await run();
  const { w, r } = await run(0);
  assert.ok(actions(r, "wait").some((e) => /already has a status/.test(e.reason)));
  // Without the pause: one status read per slot at most, no separate slot, block height or "seen" read.
  const statusSlots = w.readSlots("getSignatureState");
  assert.equal(new Set(statusSlots).size, statusSlots.length, "at most one status read per slot");
  assert.deepEqual(w.readSlots("getSlot"), [START, START], "the slot is read only at signing and at the wallet's return");
  assert.equal(w.readSlots("getBlockHeight").length, 0);
  assert.equal(w.readSlots("getSignatureStatus").length, 0);
  // A second status read only where something was awaited between the slot's status read and
  // the buy submission (the record's send).
  const recordSends = new Set(w.relayed.filter((x) => isIx(x.tx.instructions[0], DIRECT_IX.recordReference)).map((x) => x.slot));
  assert.ok(w.readSlots("getSignatureSeen").every((s) => recordSends.has(s)));
});

test("one read per slot (oneRead): a raise on Jito, a cancel and an expiry end as before", async () => {
  const raise = new World({ price: afterRecordFrom(200, 200), pair: false, levelDelay: 3, oneRead: true });
  const rr = await runDirectBuy(params(raise));
  assert.equal(rr.outcome, "filled", rr.reason);
  assert.equal(rr.fill?.rungIndex, 1);
  assert.deepEqual(handedLevels(raise), [1]);
  assert.equal(actions(rr, "level-sent").length, 1);

  const cancel = new World({
    price: afterRecordFrom(1_000, 1_000),
    cancelDelay: 3,
    oneRead: true,
    onSlot: (s, world) => {
      if (s === START + 8n) world.cancel.aborted = true;
    },
  });
  const rc = await runDirectBuy(params(cancel));
  assert.equal(rc.outcome, "cancelled");
  assert.ok(actions(rc, "cancel-sent")[0].slot <= START + 9n, "the cancel goes out within a slot of the request");

  const never = new World({ price: () => up(50), land: "never", oneRead: true });
  const rn = await runDirectBuy(params(never));
  assert.equal(rn.outcome, "not-bought");
  assert.match(rn.reason, /valid_until_slot/);
  assert.ok(never.buySubmissions.every((s) => s.slot <= rn.validUntilSlot), "no submission past valid_until_slot");
  assert.equal(never.buySubmissions.length, Number(rn.validUntilSlot - START) + 1, "one submission per slot of the order's life");
});

test("the record is not read again once it shows every level handed out; a new raise reads it until the chain shows the level", async () => {
  // Inside level 0 (record at the seen price) until START+10, then 2% up: level 1. The level-0
  // buys are dropped until then; set_level(1) lands 3 slots after it is sent.
  const w = new World({ price: (s) => (s < START + 10n ? up(0) : up(200)), pair: false, dropFirst: 10, levelDelay: 3, oneRead: true });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "filled", r.reason);
  assert.equal(r.fill?.rungIndex, 1);
  const seen = r.record.confirmedSlot!;
  const raisedAt = actions(r, "submit-buy").find((e) => /needs level 1/.test(e.reason))!.slot;
  assert.ok(raisedAt > seen + 2n, "the record was seen several slots before the raise");
  const reads = w.readSlots("readReference");
  assert.ok(reads.some((s) => s <= seen), "read until it was seen");
  assert.deepEqual(reads.filter((s) => s > seen && s < raisedAt), [], "not read while it could not change");
  assert.ok(reads.some((s) => s > raisedAt && s < r.fill!.slot), "read again once set_level(1) was handed, until the chain showed it");
  assert.equal(w.record?.level, 1);
  // A level is raised only from a record the chain shows (the decision reads the chain's record).
  assert.ok(actions(r, "level-sent").every((e) => e.reference === "record"));
});

test("the block height is read only once the blockhash could have expired (a block per slot at most); expiry still ends the loop", async () => {
  // Confirmed = newest: the bound reaches lastValidBlockHeight exactly at valid_until_slot; no read in the loop.
  const w = new World({ price: () => up(50), land: "never", oneRead: true, blockhashAhead: 20n });
  const r = await runDirectBuy(params(w, { lifetimeSlots: 40n }));
  assert.equal(r.validUntilSlot, START + 20n, "the lifetime is cut to the blockhash's 20 blocks");
  assert.equal(r.outcome, "not-bought");
  assert.deepEqual(w.readSlots("getConfirmedHeight"), [START], "read once, at signing");
  assert.equal(w.readSlots("getBlockHeight").length, 0);
  // Confirmed 3 slots behind: the bound gives no proof for the last 3 slots, so each of them reads.
  const lag = new World({ price: () => up(50), land: "never", oneRead: true, blockhashAhead: 20n, confirmedLag: 3n });
  const rl = await runDirectBuy(params(lag, { lifetimeSlots: 40n }));
  assert.equal(rl.outcome, "not-bought");
  const reads = lag.readSlots("getConfirmedHeight");
  assert.equal(reads[0], START);
  const inLoop = reads.slice(1);
  assert.ok(inLoop.length >= 3, `${inLoop.length} reads near the end`);
  assert.ok(inLoop.every((s) => s >= START + 20n), `reads only once the bound reaches the limit: ${inLoop.join(",")}`);
  assert.ok(lag.buySubmissions.every((s) => s.slot <= rl.validUntilSlot));
});

test("connectionChain: one getSignatureStatuses answers landed and seen; getEpochInfo(confirmed) gives the height with its slot; the price carries its read's slot", async () => {
  const statuses: Record<string, unknown> = {
    p: { slot: 5, confirmationStatus: "processed", err: null },
    c: { slot: 6, confirmationStatus: "confirmed", err: null },
    f: { slot: 7, confirmationStatus: "finalized", err: { InstructionError: [0, "Custom"] } },
  };
  let statusCalls = 0;
  let epochCommitment: unknown;
  const data = concat(Uint8Array.from([23, 183, 248, 55, 96, 216, 172, 96]), u64(SEEN_B), u64(SEEN_Q));
  const fake = {
    getSignatureStatuses: async (sigs: string[]) => {
      statusCalls++;
      return { value: sigs.map((s) => statuses[s] ?? null) };
    },
    getEpochInfo: async (commitment: unknown) => {
      epochCommitment = commitment;
      return { absoluteSlot: 900, blockHeight: 800, epoch: 1, slotIndex: 0, slotsInEpoch: 432_000 };
    },
    getAccountInfoAndContext: async (_pk: PublicKey, commitment: unknown) => {
      assert.equal(commitment, "processed", "the price is read at processed, as before");
      return { context: { slot: 901 }, value: { data, owner: PublicKey.default, lamports: 1, executable: false } };
    },
  } as unknown as Parameters<typeof connectionChain>[0];
  const c = connectionChain(fake);
  assert.deepEqual(await c.getSignatureState!("p"), { landed: null, seen: true });
  assert.deepEqual(await c.getSignatureState!("c"), { landed: { slot: 6n, err: null }, seen: true });
  assert.deepEqual(await c.getSignatureState!("f"), { landed: { slot: 7n, err: { InstructionError: [0, "Custom"] } }, seen: true });
  assert.deepEqual(await c.getSignatureState!("none"), { landed: null, seen: false });
  assert.equal(statusCalls, 4, "one read each");
  assert.deepEqual(await c.getConfirmedHeight!(), { slot: 900n, height: 800n });
  assert.equal(epochCommitment, "confirmed", "the block height stays at confirmed");
  assert.deepEqual(await c.readReserves(MINT, "Curve"), { quoteReserve: SEEN_Q, baseReserve: SEEN_B, slot: 901n });
});
