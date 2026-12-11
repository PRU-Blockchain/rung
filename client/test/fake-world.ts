// The fake world of the direct-ladder sender's tests: a chain, transport, relayer and wallet
// played by one object, with the program's own rules for a landing (moved here from
// directSender.test.ts so the card scenarios in web-scenarios.test.ts drive the same fakes).

import assert from "node:assert/strict";

import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

import {
  COMPUTE_BUDGET_PROGRAM_ID,
  DIRECT_IX,
  LEVEL_CANCELLED,
  RUNG_EVENT,
  RUNG_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VENUES,
  Reader,
  associatedTokenAddress,
  base58Encode,
  base64Encode,
  computeUnitLimitIx,
  computeUnitPriceIx,
  concat,
  directMinTokensOut,
  keypairRelayer,
  RelayerRefusal,
  rawQuote,
  toHex,
  u16,
  u64,
  u8,
  type Chain,
  type DirectBuyArgs,
  type DirectRunParams,
  type DirectRunResult,
  type ReferenceRecord,
  type Relayer,
  type Signer,
  type Transport,
} from "../src/index";

// --- the market -------------------------------------------------------------------------------

export const SEEN_Q = 30_000_000_000n;
export const SEEN_B = 1_073_000_000_000_000n;
export const AMOUNT = 100_000_000n;
export const SEEN = { virtualQuoteReserves: SEEN_Q, virtualTokenReserves: SEEN_B };
/** What the user's quote showed: the fee-free quote less about 1% of venue fees. */
export const EXPECTED = (rawQuote(AMOUNT, SEEN) * 99n) / 100n;
export const RUNGS: [number, number, number] = [100, 300, 600];

export type Res = { quoteReserve: bigint; baseReserve: bigint };
/** Reserves `bps` above the seen price (more SOL in the curve: fewer tokens for the same SOL). */
export const up = (bps: number): Res => ({ quoteReserve: (SEEN_Q * BigInt(10_000 + bps)) / 10_000n, baseReserve: SEEN_B });
/** What the venue returns now: the seen quote scaled with the fee-free quote (the fake venue). */
export const venueTokens = (r: Res) =>
  (EXPECTED * rawQuote(AMOUNT, { virtualQuoteReserves: r.quoteReserve, virtualTokenReserves: r.baseReserve })) / rawQuote(AMOUNT, SEEN);

/**
 * Seen price until the record exists, then `bps` up from its slot on. The record itself is
 * written at the seen price (it reads the price before it exists).
 */
export const afterRecord = (bps: number) => (s: bigint, w: { record: { slot: bigint } | null }) => (w.record && s >= w.record.slot ? up(bps) : up(0));
/** `pre` bps above the seen price, then `bps` further up. */
export const upFrom = (pre: number, bps: number): Res => ({ quoteReserve: (SEEN_Q * BigInt(10_000 + pre) * BigInt(10_000 + bps)) / 100_000_000n, baseReserve: SEEN_B });
/**
 * `pre` bps up until the record exists (the record is written at that price), then `bps`
 * further up from the record's slot on. With `pre` outside rung 0 nothing is bought against
 * the seen price before the record: the buy loop runs from the first slot, record or not.
 */
export const afterRecordFrom = (pre: number, bps: number) => (s: bigint, w: { record: { slot: bigint } | null }) =>
  w.record && s >= w.record.slot ? upFrom(pre, bps) : up(pre);

export const USER = Keypair.generate();
export const RELAYER = Keypair.generate();
export const MINT = Keypair.generate().publicKey;
export const BUYBACK = Keypair.generate().publicKey;
export const TIP_ACCOUNT = Keypair.generate().publicKey;
export const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
export const START = 1_000n;
/** The Lighthouse program: the guard instructions a wallet (Solflare) can append to a transaction. */
export const LIGHTHOUSE_PROGRAM = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
/** The user's token account for the mint: what Solflare's token guard reads. */
export const USER_ATA = associatedTokenAddress(USER.publicKey, MINT, TOKEN_PROGRAM_ID);

/**
 * The data of Solflare's two Lighthouse guards, copied from a refused mainnet transaction (11 Dec 2026). A:
 * AssertAccountInfoMulti on the user's wallet (Lamports >= 6297083, KnownOwner == System, DataLength == 0). B:
 * AssertTokenAccountMulti on the user's token account (TokenAccountOwnerIsDerived, Amount >= 259031006482 (75% of the 345374675309 the buy expected, rounded up),
 * Delegate == None, DelegatedAmount == 0, Owner == <32 bytes>, CloseAuthority == None).
 */
export const REAL_GUARD_A = [6, 5, 3, 0, 251, 21, 96, 0, 0, 0, 0, 0, 4, 3, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
export const realGuardB = (owner: PublicKey) => [10, 5, 6, 8, 2, 18, 125, 115, 79, 60, 0, 0, 0, 4, 3, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, ...owner.toBytes(), 0, 7, 0, 0];

/** Solflare's two guards in the layout of `REAL_GUARD_A` and `realGuardB`, with the floors given. Each reads one account, read-only. */
export function solflareGuards(o: { wallet?: PublicKey; tokenAccount?: PublicKey; owner?: PublicKey; minLamports?: bigint; minTokens: bigint }): TransactionInstruction[] {
  const wallet = o.wallet ?? USER.publicKey;
  const a = concat(u8(6), u8(5), u8(3), u8(0), u64(o.minLamports ?? 6_297_083n), u8(4), u8(3), u8(0), u8(0), u8(1), u64(0n), u8(0));
  const b = concat(u8(10), u8(5), u8(6), u8(8), u8(2), u64(o.minTokens), u8(4), u8(3), u8(0), u8(0), u8(6), u64(0n), u8(0), u8(1), (o.owner ?? wallet).toBytes(), u8(0), u8(7), u8(0), u8(0));
  return [guardIx(a, wallet), guardIx(b, o.tokenAccount ?? USER_ATA)];
}
/** One Lighthouse instruction reading `account` (read-only, not a signer). */
export const guardIx = (data: Uint8Array | number[], account?: PublicKey, flags: { isSigner?: boolean; isWritable?: boolean } = {}) =>
  new TransactionInstruction({
    programId: LIGHTHOUSE_PROGRAM,
    keys: account ? [{ pubkey: account, isSigner: flags.isSigner ?? false, isWritable: flags.isWritable ?? false }] : [],
    data: Buffer.from(Uint8Array.from(data)),
  });
/** The Amount floor of a token guard (AssertTokenAccountMulti, the layout above), or undefined: what the fake chain enforces. */
function tokenFloorOf(ix: TransactionInstruction): bigint | undefined {
  const d = Uint8Array.from(ix.data);
  if (!ix.programId.equals(LIGHTHOUSE_PROGRAM) || d[0] !== 10 || d[3] !== 8 || d[4] !== 2 || d[13] !== 4) return undefined;
  let n = 0n;
  for (let i = 12; i >= 5; i--) n = (n << 8n) | BigInt(d[i]);
  return n;
}

export const isIx = (i: TransactionInstruction, disc: readonly number[]) =>
  i.programId.equals(RUNG_PROGRAM_ID) && toHex(i.data.subarray(0, 8)) === toHex(Uint8Array.from(disc));
export const buyIxOf = (tx: Transaction) => tx.instructions.find((i) => isIx(i, DIRECT_IX.buyDirect));
export const sigOf = (tx: Transaction) => base58Encode(Uint8Array.from(tx.signature ?? new Uint8Array(64)));

export function decodeArgs(ix: TransactionInstruction): DirectBuyArgs {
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

export function fillLogs(a: DirectBuyArgs, tokens: bigint, rungIndex: number, minOut: bigint, referenceSlot: bigint, slot: bigint): string[] {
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

export interface WorldOpts {
  price?: (slot: bigint, w: World) => Res;
  /**
   * "down": every co-sign fails (the road: no answer, a 5xx); "down-first": only the first; "fails-twice": the first two
   * (HTTP 503); "refuses-first": the first is refused by the co-sign rules (`RelayerRefusal`); "hang": no answer ever;
   * "hang-first": the first never answers.
   */
  relayer?: "ok" | "down" | "hang" | "hang-first" | "down-first" | "fails-twice" | "refuses-first" | "withholds-later" | "refuses-levels";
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
  /** The transport's answer to those refusals (default "HTTP 429"). */
  refuseDetail?: string;
  /** Mainnet's road (`bundleOnly=true`): a buy that would fail (a wallet guard short of its floor) is dropped, not landed. */
  bundleOnly?: boolean;
  onSlot?: (slot: bigint, w: World) => void;
  /**
   * A chain read that fails: return an error to throw it (an RPC answering 429 or 500, a node
   * down). Called with the method name, the slot and the read's number for that method (1-based).
   */
  readFails?: (method: string, slot: bigint, n: number) => Error | null;
  /** The buy lands with an error (the program or the runtime refused it; its network fee is paid). */
  landFails?: boolean;
  /** The first landing shows at "processed" for this many slots, never confirms, and is dropped (a fork). */
  forkDropAfter?: number;
  /** set_level(1 or 2) is sent but never written on chain (the raise does not land). */
  levelNeverLands?: boolean;
  /** The relay road answers every relayed transaction with HTTP 503 (nothing is written). */
  relayDown?: boolean;
  /** With `oneRead`: from this slot on, the node answering the price read is stuck there (its slot and its price). */
  priceStuckFrom?: bigint;
  /**
   * The chain offers the one-read methods (`getSignatureState`, `getConfirmedHeight`) and the
   * price carries the slot it was read at, as `connectionChain` does.
   */
  oneRead?: boolean;
  /** With `oneRead`: confirmed lags the newest slot by this many slots (default 0). */
  confirmedLag?: bigint;
}

export type FakeRecord = ReferenceRecord & { refKey: string };
export type WalletKind = "honest" | "alter" | "unsigned" | "reprice" | "overprice" | "lighthouse" | "lighthouse-tight" | "lighthouse-memory";

export class World {
  slot = START;
  height = 500n;
  lastValid?: bigint;
  record: FakeRecord | null = null;
  pending: { at: bigint; apply: () => void }[] = [];
  buySubmissions: { slot: bigint; txs: Transaction[] }[] = [];
  relayed: { slot: bigint; tx: Transaction; private?: boolean }[] = [];
  landed = new Map<string, { slot: bigint; visibleAt: bigint; logs: string[]; err?: unknown }>();
  forked = false;
  private readCounts = new Map<string, number>();
  /** Throws when `readFails` says this read fails. */
  failRead(method: string) {
    const n = (this.readCounts.get(method) ?? 0) + 1;
    this.readCounts.set(method, n);
    const e = this.o.readFails?.(method, this.slot, n);
    if (e) throw e;
  }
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

  /** The price read with its slot (`oneRead`), from a node stuck at `priceStuckFrom` once the chain is past it. */
  priceRead() {
    const stuck = this.o.priceStuckFrom;
    const at = stuck !== undefined && this.slot >= stuck ? stuck : this.slot;
    return { ...this.priceAt(at), slot: at };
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
            this.failRead("getSignatureState");
            const l = this.landed.get(signature);
            const landed = l && l.visibleAt <= this.slot ? { slot: l.slot, err: l.err ?? null } : null;
            const seen = landed !== null || (this.o.anyStatus === true && l !== undefined && l.slot <= this.slot);
            return { landed, seen };
          },
          getConfirmedHeight: async () => {
            read("getConfirmedHeight");
            this.failRead("getConfirmedHeight");
            return { slot: this.slot - lag, height: this.height - lag * (this.o.heightPerSlot ?? 1n) };
          },
        }
      : {};
    return {
      ...seen,
      ...oneRead,
      getSlot: async () => (read("getSlot"), this.failRead("getSlot"), this.slot),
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
      readReserves: async () => (read("readReserves"), this.failRead("readReserves"), this.o.oneRead ? this.priceRead() : this.priceAt(this.slot)),
      readReference: async (refKey: PublicKey) => (read("readReference"), this.failRead("readReference"), this.record && this.record.refKey === refKey.toBase58() ? { ...this.record } : null),
      getSignatureStatus: async (signature: string) => {
        read("getSignatureStatus");
        this.failRead("getSignatureStatus");
        const l = this.landed.get(signature);
        return l && l.visibleAt <= this.slot ? { slot: l.slot, err: l.err ?? null } : null;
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
    // A wallet's token guard (Lighthouse, after buy_direct): the user's token account starts empty here, so it must
    // receive at least the floor or the whole transaction fails. The error code is not Lighthouse's real one; the
    // sender reads only which program failed.
    const guardAt = buy.instructions.findIndex((i) => (tokenFloorOf(i) ?? 0n) > tokens);
    if (guardAt >= 0 && this.o.bundleOnly) return false;
    if (guardAt >= 0) {
      const l = LIGHTHOUSE_PROGRAM.toBase58();
      const id = RUNG_PROGRAM_ID.toBase58();
      const logs = [`Program ${id} invoke [1]`, `Program ${id} success`, `Program ${l} invoke [1]`, "Program log: assertion failed", `Program ${l} failed: custom program error: 0x1771`];
      this.landed.set(sigOf(buy), { slot: this.slot, visibleAt: this.slot + BigInt(this.o.fillVisibleDelay ?? 0), logs, err: { InstructionError: [guardAt, { Custom: 6001 }] } });
      return true;
    }
    if (level !== undefined && rec) rec.level = level;
    const logs = fillLogs(a, tokens, rung, minOut, usable ? rec.slot : 0n, this.slot);
    if (this.o.forkDropAfter !== undefined && !this.forked) {
      // Seen at "processed" only, then its block is dropped: the same bytes can land later.
      this.forked = true;
      const sig = sigOf(buy);
      this.landed.set(sig, { slot: this.slot, visibleAt: 1n << 62n, logs });
      this.pending.push({ at: this.slot + BigInt(this.o.forkDropAfter), apply: () => this.landed.delete(sig) });
      return true;
    }
    if (this.o.landFails) {
      this.landed.set(sigOf(buy), { slot: this.slot, visibleAt: this.slot + BigInt(this.o.fillVisibleDelay ?? 0), logs: [], err: { InstructionError: [2, { Custom: 1 }] } });
      return true;
    }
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
          return { accepted: false, detail: this.o.refuseDetail ?? "HTTP 429" };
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
        if (this.o.relayDown) return { accepted: false, detail: "HTTP 503" };
        const ix = tx.instructions[0];
        const refKey = ix.keys[0].pubkey.toBase58();
        if (isIx(ix, DIRECT_IX.recordReference)) {
          const initialLevel = ix.data[9];
          const at = this.slot + BigInt(this.o.recordDelay ?? 1);
          this.pending.push({
            at,
            apply: () => {
              if (this.record && this.record.refKey === refKey) return; // init fails: one record per ref_key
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
          if (this.o.levelNeverLands && level <= 2) return { accepted: true };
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
        if (mode === "hang" || (mode === "hang-first" && this.relayerCalls === 1)) return new Promise<Transaction>(() => undefined);
        if (mode === "fails-twice" && this.relayerCalls <= 2) throw new Error("relayer refused (HTTP 503): service unavailable");
        if (mode === "refuses-first" && this.relayerCalls === 1) throw new RelayerRefusal("relayer refused (HTTP 400): refused by the co-sign rules");
        if (mode === "refuses-levels" && isIx(tx.instructions[0], DIRECT_IX.setLevel) && tx.instructions[0].data[8] <= 2) throw new Error("relayer refused (HTTP 403): set_level refused by the cosign rules");
        return inner.cosign(tx);
      },
    };
  }

  /**
   * "reprice": the wallet sets its own compute unit price (100,000 micro-lamports: Solflare's
   * 0.000025 SOL network fee) and signs its own version; "overprice": the same at 1,000,000
   * (200,000 lamports of priority fee). `approvalSlots`: slots that pass while the user approves.
   */
  signer(kind: WalletKind = "honest", approvalSlots = 0, onReturn?: (tx: Transaction) => void): Signer {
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
        if (kind === "alter" || kind === "lighthouse" || kind === "lighthouse-tight" || kind === "lighthouse-memory") {
          // "lighthouse": Solflare's own guards, two Lighthouse assertions appended after ours (seen on mainnet, 11 Dec
          // 2026), its token floor 75% of what the buy returns at the price when it signs (as Solflare simulates it).
          // "lighthouse-tight": the same with a floor of 99.9%. "lighthouse-memory": a Lighthouse MemoryWrite instead.
          const quote = venueTokens(this.priceAt(this.slot));
          const extra =
            kind === "alter"
              ? [SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })]
              : kind === "lighthouse-memory"
                ? [guardIx([0, 0, 0, 0], USER.publicKey)]
                : solflareGuards({ minTokens: kind === "lighthouse" ? (quote * 75n) / 100n : (quote * 999n) / 1_000n });
          const other = new Transaction({ feePayer: USER.publicKey, recentBlockhash: tx.recentBlockhash }).add(...tx.instructions, ...extra);
          other.sign(USER);
          onReturn?.(other);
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

export function params(w: World, over: Partial<DirectRunParams> = {}): DirectRunParams {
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

export const actions = (r: DirectRunResult, action: string) => r.log.filter((e) => e.action === action);
export const setLevelsSent = (w: World) =>
  [...w.relayed.map((x) => x.tx), ...w.bundles().map((b) => b.txs[0])].filter((tx) => isIx(tx.instructions[0], DIRECT_IX.setLevel));

/**
 * A clock with a timer for the time limits of reads and sends (`PassClock.timer`). No real time: `sleep` is one turn
 * of the event loop, as in `params`; each timer call is one turn too and moves `now` on by `TIMER_JUMP_MS`, so a call
 * that never answers reaches its limit within a few turns while every other read answers in its first one.
 */
export const TIMER_JUMP_MS = 1_000;
export function timedClock() {
  const c = {
    t: 0,
    timers: 0,
    now: () => c.t,
    sleep: (_ms: number) => new Promise<void>((r) => setImmediate(r)),
    timer: (_ms: number) => {
      c.timers++;
      c.t += TIMER_JUMP_MS;
      return new Promise<void>((r) => setImmediate(r));
    },
  };
  return c;
}

/** A promise that never settles: an RPC or a relay that accepted the request and never answers. */
export const never = <T>() => new Promise<T>(() => undefined);

/** `chain` whose `method` never answers whenever `when(n)` is true (`n`: that method's call number, 1-based). */
export function hangs(chain: Chain, method: keyof Chain, when: (n: number) => boolean): Chain {
  let n = 0;
  const inner = chain[method] as ((...a: unknown[]) => Promise<unknown>) | undefined;
  if (!inner) throw new Error(`the chain has no ${String(method)}`);
  return { ...chain, [method]: (...a: unknown[]) => (when(++n) ? never() : inner(...a)) } as Chain;
}
