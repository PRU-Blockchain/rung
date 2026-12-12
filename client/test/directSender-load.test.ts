// How many upstream RPC requests one direct buy makes, and how fast it reacts, measured through
// the real `connectionChain` over a fake `Connection` on a fake clock. Every request is counted
// by its JSON-RPC method name (what the site's /api/rpc proxy forwards and the provider bills).
//
// The latency model (stated, deterministic):
// - a slot lasts 214 ms (this project's mainnet measurement);
// - every RPC request takes 160 to 200 ms (a fixed pseudo-random sequence by request number):
//   12 sequential getSlot calls through the live site's /api/rpc took 163 to 196 ms (median 172)
//   on 11 Dec 2026. The node reads its state at the request's midpoint and the answer arrives at
//   its end. (Also run by hand at 30-60, 80-150 and 200-300 ms: see `latencyMs`);
// - "confirmed" lags "processed" by one slot; every slot has a block (block height +1 per slot);
// - the transport (block engine) and the relayer's co-sign take 100 ms and 150 ms; they are not
//   RPC proxy requests and are reported apart;
// - the sender's own sleeps (`waitForSlotAfter` polls) run on the same fake clock.
// A transaction sent in slot s lands in slot s + 1 if the program accepts it there. Until
// `acceptFromSlot` the block engine drops every buy (lost auctions): the level stays open.

import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";

import {
  BONDING_CURVE_DISCRIMINATOR,
  DIRECT_IX,
  LEVEL_CANCELLED,
  PASS_PAUSE_STOP_SLOTS,
  PASS_PROBE_AFTER_SUBMIT_MS,
  PASS_LAG_WAIT_MS,
  READ_ATTEMPT_TIMEOUT_MS,
  READ_RETRIES,
  REFERENCE_RECORD_DISCRIMINATOR,
  RUNG_EVENT,
  RUNG_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VENUES,
  Reader,
  base58Encode,
  base64Encode,
  bondingCurvePda,
  concat,
  connectionChain,
  directMinTokensOut,
  keypairRelayer,
  rawQuote,
  referencePda,
  runDirectBuy,
  toHex,
  u16,
  u64,
  u8,
  type DirectBuyArgs,
  type DirectLogEntry,
  type DirectRunResult,
  type Relayer,
  type Signer,
  type Transport,
} from "../src/index";

// --- the fake clock -----------------------------------------------------------------------------

const SLOT_MS = 214;
/**
 * Latency of the n-th RPC request: 160 to 200 ms, as measured through the site's proxy. The other
 * models checked by hand: 30 + ((n * 37) % 31), 80 + ((n * 37) % 71), 200 + ((n * 37) % 101).
 */
const latencyMs = (n: number) => 160 + ((n * 37) % 41);
const S0 = 5_000n;
const H0 = 4_000n;

class Sim {
  now = 0;
  private q: { at: number; seq: number; fn: () => void }[] = [];
  private seq = 0;
  at(ms: number, fn: () => void) {
    this.q.push({ at: ms, seq: this.seq++, fn });
  }
  delay(ms: number): Promise<void> {
    return new Promise((resolve) => this.at(this.now + ms, resolve));
  }
  slot(t = this.now): bigint {
    return S0 + BigInt(Math.floor(t / SLOT_MS));
  }
  /** Runs `start` with `setTimeout` on this clock until it settles. */
  async run<T>(start: () => Promise<T>, limitMs = 120_000): Promise<T> {
    const realSetTimeout = globalThis.setTimeout;
    (globalThis as { setTimeout: unknown }).setTimeout = (cb: () => void, ms?: number) => this.at(this.now + (ms ?? 0), cb);
    try {
      let done = false;
      let value: T | undefined;
      let error: unknown;
      let failed = false;
      start().then(
        (v) => {
          done = true;
          value = v;
        },
        (e) => {
          done = true;
          failed = true;
          error = e;
        },
      );
      for (;;) {
        await new Promise((r) => setImmediate(r));
        if (done) break;
        if (this.q.length === 0) throw new Error("the run stalled: nothing scheduled");
        this.q.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const e = this.q.shift()!;
        this.now = e.at;
        if (this.now > limitMs) throw new Error("the run did not end in time");
        e.fn();
      }
      if (failed) throw error;
      return value as T;
    } finally {
      (globalThis as { setTimeout: unknown }).setTimeout = realSetTimeout;
    }
  }
}

// --- the market (as directSender.test.ts) -------------------------------------------------------

const SEEN_Q = 30_000_000_000n;
const SEEN_B = 1_073_000_000_000_000n;
const AMOUNT = 100_000_000n;
const SEEN = { virtualQuoteReserves: SEEN_Q, virtualTokenReserves: SEEN_B };
const EXPECTED = (rawQuote(AMOUNT, SEEN) * 99n) / 100n;
const RUNGS: [number, number, number] = [100, 300, 600];
type Res = { quoteReserve: bigint; baseReserve: bigint };
const up = (bps: number): Res => ({ quoteReserve: (SEEN_Q * BigInt(10_000 + bps)) / 10_000n, baseReserve: SEEN_B });
const venueTokens = (r: Res) =>
  (EXPECTED * rawQuote(AMOUNT, { virtualQuoteReserves: r.quoteReserve, virtualTokenReserves: r.baseReserve })) / rawQuote(AMOUNT, SEEN);

const USER = Keypair.generate();
const RELAYER = Keypair.generate();
const MINT = Keypair.generate().publicKey;
const BUYBACK = Keypair.generate().publicKey;
const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(9)).toBase58();

const isIx = (i: TransactionInstruction, disc: readonly number[]) =>
  i.programId.equals(RUNG_PROGRAM_ID) && toHex(i.data.subarray(0, 8)) === toHex(Uint8Array.from(disc));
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

// --- the fake chain behind a fake Connection ----------------------------------------------------

interface Script {
  /** Price (reserves) at a slot. */
  price: (slot: bigint) => Res;
  /** Buys sent before this slot are dropped by the block engine (the level stays open). */
  acceptFromSlot: bigint;
  /** Fake ms the wallet takes to approve. */
  approvalMs: number;
  /** Fake ms after the wallet returns at which the user presses cancel. */
  cancelAfterMs?: number;
  /** The block engine's answer time (ms; default 100). */
  transportMs?: number;
  /** From this slot on the node answering the price read is stuck there (its slot and its state). */
  priceStuckAt?: bigint;
  /** The n-th price read (1-based) fails, and the `priceFailsFor - 1` after it (default 1). */
  priceFailsAt?: number;
  priceFailsFor?: number;
  /** The status read made in a pause after a submission (the probe) fails. */
  probeFails?: boolean;
  /** The user presses cancel while the first probe read is in flight. */
  cancelOnProbe?: boolean;
  /** The first probe read never answers (the RPC accepted it and hangs). */
  probeHangs?: boolean;
  /** The latency of the n-th request instead of `latencyMs` (a slow RPC). */
  latencyMs?: (n: number) => number;
}

interface Call {
  t: number;
  method: string;
  /** The status read in a pause after a buy submission (no other read since that submission). */
  probe?: boolean;
}

class FakeNet {
  calls: Call[] = [];
  transportCalls: { t: number; kind: string; level?: number }[] = [];
  private n = 0;
  record: { slot: bigint; reserves: Res; levels: { slot: bigint; level: number }[] } | null = null;
  refKey?: PublicKey;
  buy?: { sig: string; slot: bigint; logs: string[] };
  walletReturnedAt?: number;
  cancelPressedAt?: number;
  readonly cancel = { aborted: false };
  log: { t: number; e: DirectLogEntry }[] = [];
  private priceReads = 0;
  /** The sender's own sleeps on the clock (the pause between passes, the wait for a lagging node). */
  sleeps: { from: number; to: number }[] = [];

  constructor(
    public sim: Sim,
    public s: Script,
  ) {}

  latency(): number {
    // 80..150 ms, a fixed sequence by request number.
    this.n++;
    return this.s.latencyMs?.(this.n) ?? latencyMs(this.n);
  }

  private probesHung = 0;
  private rpc<T>(method: string, compute: () => T, probe = false): Promise<T> {
    const lat = this.latency();
    this.calls.push({ t: this.sim.now, method, probe: probe || undefined });
    if (probe && this.s.probeHangs && this.probesHung++ === 0) return new Promise<T>(() => undefined);
    return new Promise((resolve, reject) =>
      this.sim.at(this.sim.now + lat / 2, () => {
        let v: T;
        try {
          v = compute();
        } catch (e) {
          this.sim.at(this.sim.now + lat / 2, () => reject(e));
          return;
        }
        this.sim.at(this.sim.now + lat / 2, () => resolve(v));
      }),
    );
  }

  processed() {
    return this.sim.slot();
  }
  confirmed() {
    return this.sim.slot() - 1n;
  }
  height(slot: bigint) {
    return H0 + (slot - S0);
  }
  levelAt(slot: bigint): number | null {
    if (!this.record || this.record.slot > slot) return null;
    let level = 0;
    for (const l of this.record.levels) if (l.slot <= slot && l.level > level) level = l.level;
    return level;
  }

  private account(pk: PublicKey, commitment: string) {
    return this.accountAt(pk, commitment === "processed" ? this.processed() : this.confirmed());
  }

  private accountAt(pk: PublicKey, at: bigint) {
    if (pk.equals(bondingCurvePda(MINT))) {
      const p = this.s.price(at);
      return { owner: Keypair.generate().publicKey, data: Buffer.from(concat(Uint8Array.from(BONDING_CURVE_DISCRIMINATOR), u64(p.baseReserve), u64(p.quoteReserve))), lamports: 1, executable: false };
    }
    if (this.refKey && pk.equals(referencePda(this.refKey))) {
      const level = this.levelAt(at);
      if (level === null || !this.record) return null;
      let levelSlot = this.record.slot;
      for (const l of this.record.levels) if (l.slot <= at && l.level === level) levelSlot = l.slot;
      const data = concat(
        Uint8Array.from(REFERENCE_RECORD_DISCRIMINATOR),
        MINT.toBytes(),
        u8(VENUES.indexOf("Curve")),
        u64(this.record.reserves.quoteReserve),
        u64(this.record.reserves.baseReserve),
        u64(this.record.slot),
        u8(level),
        u64(levelSlot),
        RELAYER.publicKey.toBytes(),
        u8(255),
      );
      return { owner: RUNG_PROGRAM_ID, data: Buffer.from(data), lamports: 1, executable: false };
    }
    return null;
  }

  private status(sig: string) {
    if (!this.buy || this.buy.sig !== sig || this.buy.slot > this.processed()) return null;
    const confirmed = this.buy.slot <= this.confirmed();
    return { slot: Number(this.buy.slot), confirmations: 0, err: null, confirmationStatus: confirmed ? "confirmed" : "processed" };
  }

  connection() {
    const c = {
      getSlot: (_c?: unknown) => this.rpc("getSlot", () => Number(this.processed())),
      getBlockHeight: (_c?: unknown) => this.rpc("getBlockHeight", () => Number(this.height(this.confirmed()))),
      getEpochInfo: (commitment?: unknown) =>
        this.rpc("getEpochInfo", () => {
          const s = commitment === "processed" ? this.processed() : this.confirmed();
          return { absoluteSlot: Number(s), blockHeight: Number(this.height(s)), epoch: 0, slotIndex: 0, slotsInEpoch: 432_000, transactionCount: 0 };
        }),
      getLatestBlockhash: (_c?: unknown) =>
        this.rpc("getLatestBlockhash", () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: Number(this.height(this.confirmed()) + 150n) })),
      getAccountInfo: (pk: PublicKey, commitment: string) => this.rpc("getAccountInfo", () => this.account(pk, commitment)),
      getMultipleAccountsInfo: (pks: PublicKey[], commitment: string) => this.rpc("getMultipleAccounts", () => pks.map((pk) => this.account(pk, commitment))),
      // The same JSON-RPC methods; the answer carries the slot the node read at.
      getAccountInfoAndContext: (pk: PublicKey, commitment: string) => {
        const n = ++this.priceReads;
        return this.rpc("getAccountInfo", () => {
          const from = this.s.priceFailsAt;
          if (from !== undefined && n >= from && n < from + (this.s.priceFailsFor ?? 1)) throw new Error("price node error");
          const stuck = this.s.priceStuckAt !== undefined && this.processed() >= this.s.priceStuckAt;
          const at = stuck ? this.s.priceStuckAt! : commitment === "processed" ? this.processed() : this.confirmed();
          return { context: { slot: Number(at) }, value: stuck ? this.accountAt(pk, at) : this.account(pk, commitment) };
        });
      },
      getMultipleAccountsInfoAndContext: (pks: PublicKey[], commitment: string) =>
        this.rpc("getMultipleAccounts", () => ({
          context: { slot: Number(commitment === "processed" ? this.processed() : this.confirmed()) },
          value: pks.map((pk) => this.account(pk, commitment)),
        })),
      getSignatureStatuses: (sigs: string[]) => {
        const lastBuy = this.transportCalls.filter((c) => c.kind === "buy").at(-1);
        const lastRead = this.calls.at(-1);
        const probe = lastBuy !== undefined && (lastRead === undefined || lastRead.t < lastBuy.t);
        if (probe && this.s.cancelOnProbe && this.cancelPressedAt === undefined) {
          this.cancel.aborted = true;
          this.cancelPressedAt = this.sim.now;
        }
        return this.rpc(
          "getSignatureStatuses",
          () => {
            if (probe && this.s.probeFails) throw new Error("status node error");
            return { context: { slot: 0 }, value: sigs.map((s) => this.status(s)) };
          },
          probe,
        );
      },
      getTransaction: (sig: string) =>
        this.rpc("getTransaction", () => (this.buy && this.buy.sig === sig && this.buy.slot <= this.confirmed() ? { meta: { logMessages: this.buy.logs } } : null)),
    };
    return c as unknown as Parameters<typeof connectionChain>[0];
  }

  /** `buy_direct` landing in `slot`, as the program decides it. */
  private tryBuy(buy: Transaction, slot: bigint): boolean {
    if (this.buy) return false;
    const ix = buy.instructions.find((i) => isIx(i, DIRECT_IX.buyDirect));
    if (!ix) throw new Error("no buy_direct");
    const a = decodeArgs(ix);
    if (slot > a.validUntilSlot || slot < a.signSlot) return false;
    const level = this.levelAt(slot - 1n);
    if (level === LEVEL_CANCELLED) return false;
    const usable = this.record !== null && level !== null && level <= 2 && this.record.slot >= a.signSlot && this.record.slot < slot;
    const ref = usable ? this.record!.reserves : { quoteReserve: a.seenQuoteReserve, baseReserve: a.seenBaseReserve };
    const rung = usable ? (level as number) : 0;
    const minOut = directMinTokensOut(a, ref, rung);
    const tokens = venueTokens(this.s.price(slot));
    if (tokens < minOut) return false;
    this.buy = { sig: sigOf(buy), slot, logs: fillLogs(a, tokens, rung, minOut, usable ? this.record!.slot : 0n, slot) };
    return true;
  }

  transport(): Transport {
    const after = (kind: string, effect: () => void, level?: number) => {
      this.transportCalls.push({ t: this.sim.now, kind, level });
      return new Promise<{ accepted: boolean }>((resolve) =>
        this.sim.at(this.sim.now + (this.s.transportMs ?? 100) / 2, () => {
          effect();
          this.sim.at(this.sim.now + (this.s.transportMs ?? 100) / 2, () => resolve({ accepted: true }));
        }),
      );
    };
    return {
      name: "fake-jito",
      atomicPair: false,
      submitBuy: (txs) => {
        assert.equal(txs.length, 1);
        return after("buy", () => {
          const s = this.sim.slot();
          if (s >= this.s.acceptFromSlot) this.tryBuy(txs[0], s + 1n);
        });
      },
      submitRelayed: (tx) => {
        const ix = tx.instructions[0];
        if (isIx(ix, DIRECT_IX.recordReference)) {
          const level = ix.data[9];
          return after(
            "record",
            () => {
              const s = this.sim.slot() + 1n;
              if (!this.record) this.record = { slot: s, reserves: this.s.price(s), levels: [{ slot: s, level }] };
            },
            level,
          );
        }
        if (isIx(ix, DIRECT_IX.setLevel)) {
          const level = ix.data[8];
          return after(
            level === LEVEL_CANCELLED ? "cancel" : "set-level",
            () => {
              if (this.record) this.record.levels.push({ slot: this.sim.slot() + 1n, level });
            },
            level,
          );
        }
        throw new Error("unexpected relayed transaction");
      },
    };
  }

  relayer(): Relayer {
    const inner = keypairRelayer(RELAYER);
    return {
      publicKey: RELAYER.publicKey,
      cosign: async (tx) => {
        await this.sim.delay(150);
        return inner.cosign(tx);
      },
    };
  }

  signer(): Signer {
    return {
      publicKey: USER.publicKey,
      signTransaction: async (tx) => {
        await this.sim.delay(this.s.approvalMs);
        tx.partialSign(USER);
        this.walletReturnedAt = this.sim.now;
        if (this.s.cancelAfterMs !== undefined) {
          this.sim.at(this.sim.now + this.s.cancelAfterMs, () => {
            this.cancel.aborted = true;
            this.cancelPressedAt = this.sim.now;
          });
        }
        return tx;
      },
    };
  }
}

interface Measured {
  result: DirectRunResult;
  net: FakeNet;
  sim: Sim;
  /** Per method: before the wallet returned, while the order was open, after the buy landed. */
  phases: Record<"beforeWallet" | "open" | "afterLanding", Record<string, number>>;
  openMs: number;
  openRequests: number;
  requestsPerSecond: number;
  peakPerSecond: number;
}

/** `passMs`: the sender's pause between passes (undefined: its default), on the fake clock. */
async function measure(s: Script, passMs?: number, seeNet?: (net: FakeNet) => void): Promise<Measured> {
  const sim = new Sim();
  const net = new FakeNet(sim, s);
  seeNet?.(net);
  const result = await sim.run(() =>
    runDirectBuy({
      user: net.signer(),
      relayer: net.relayer(),
      chain: connectionChain(net.connection()),
      transport: net.transport(),
      mint: MINT,
      tokenProgram: TOKEN_PROGRAM_ID,
      venue: "Curve",
      buybackRecipient: BUYBACK,
      tokenAccountRent: 2_039_280n,
      amount: AMOUNT,
      seen: { expectedTokens: EXPECTED, quoteReserve: SEEN_Q, baseReserve: SEEN_B },
      ladder: { rungsBps: RUNGS, capBps: 5_000 },
      lifetimeSlots: 100n,
      cancel: net.cancel,
      onRefKey: (k) => (net.refKey = k.publicKey),
      onLog: (e) => net.log.push({ t: sim.now, e }),
      // The time limits of reads and sends (READ_ATTEMPT_TIMEOUT_MS, SEND_TIMEOUT_MS) on the same fake clock; not pauses.
      clock: { now: () => sim.now, sleep: (ms) => (net.sleeps.push({ from: sim.now, to: sim.now + ms }), sim.delay(ms)), timer: (ms) => sim.delay(ms) },
      minPassIntervalMs: passMs,
    }),
  );
  const returned = net.walletReturnedAt!;
  const landedAt = net.buy ? Number(net.buy.slot - S0) * SLOT_MS : Infinity;
  const end = sim.now;
  const phases: Measured["phases"] = { beforeWallet: {}, open: {}, afterLanding: {} };
  for (const c of net.calls) {
    const ph = c.t < returned ? "beforeWallet" : c.t < landedAt ? "open" : "afterLanding";
    phases[ph][c.method] = (phases[ph][c.method] ?? 0) + 1;
  }
  const openEnd = Math.min(landedAt, end);
  const open = net.calls.filter((c) => c.t >= returned && c.t < openEnd);
  let peak = 0;
  for (const c of open) peak = Math.max(peak, open.filter((d) => d.t >= c.t && d.t < c.t + 1_000).length);
  const openMs = openEnd - returned;
  return { result, net, sim, phases, openMs, openRequests: open.length, requestsPerSecond: (open.length * 1_000) / openMs, peakPerSecond: peak, };
}

const fmt = (m: Measured) =>
  JSON.stringify({
    outcome: m.result.outcome,
    phases: m.phases,
    openMs: m.openMs,
    openRequests: m.openRequests,
    requestsPerSecond: Number(m.requestsPerSecond.toFixed(2)),
    peakPerSecond: m.peakPerSecond,
    buySubmissions: m.net.transportCalls.filter((c) => c.kind === "buy").length,
  });

const slotOf = (t: number) => S0 + BigInt(Math.floor(t / SLOT_MS));

/**
 * The same scenarios on the sender as it was before the requests were cut (commit cd65955), with
 * this same model: requests while the order was open, per second, and the reactions in slots.
 * The sender now must not exceed any of them.
 */
const BASELINE = {
  A: { openRequests: 25, requestsPerSecond: 5.02, filledSlots: 2, filledMs: 540 },
  B: { openRequests: 36, requestsPerSecond: 5.06, raiseSlots: 13, raiseMs: 2940, filledSlots: 6, filledMs: 1325 },
  C: { openRequests: 23, requestsPerSecond: 5.17, cancelSlots: 7, cancelMs: 1605 },
};
/**
 * With the pause between passes (DEFAULT_MIN_PASS_INTERVAL_MS) the requests per second while the
 * order is open (measured 3.92, 4.22 and 4.80; C includes the cancel's own rounds, not paused).
 */
const PACED_MAX_PER_SECOND = { A: 4.0, B: 4.3, C: 4.9 };
const noMoreThan = (m: Measured, b: { openRequests: number; requestsPerSecond: number }, paced: number) => {
  assert.ok(m.openRequests <= b.openRequests, `${m.openRequests} requests while open (baseline ${b.openRequests})`);
  assert.ok(m.requestsPerSecond <= paced, `${m.requestsPerSecond.toFixed(2)} requests/s (at most ${paced}; baseline ${b.requestsPerSecond})`);
};
const noSlower = (r: { slots: number; ms: number }, slots: number, ms: number, what: string) =>
  assert.ok(r.slots <= slots && r.ms <= ms, `${what}: ${r.slots} slots / ${r.ms} ms (baseline ${slots} / ${ms})`);

// --- scenario A: the level stays open for 20 slots, then the buy fills at level 0 ----------------

const OPEN_SLOTS = 20n;
const APPROVAL_MS = 3_000;
const returnSlot = slotOf(APPROVAL_MS);

test("load A: level 0 open for 20 slots, then the buy fills", async (t) => {
  const m = await measure({ price: () => up(0), acceptFromSlot: returnSlot + OPEN_SLOTS, approvalMs: APPROVAL_MS });
  assert.equal(m.result.outcome, "filled");
  const filledAt = m.net.log.find((x) => x.e.action === "filled")!.t;
  const landing = m.net.buy!.slot;
  const reactB = { slots: Number(slotOf(filledAt) - landing), ms: filledAt - Number(landing - S0) * SLOT_MS };
  console.log(`LOAD-A ${fmt(m)} reactFilled=${JSON.stringify(reactB)}`);
  t.diagnostic(`A: ${m.openRequests} requests while open (${m.requestsPerSecond.toFixed(2)}/s), filled reported ${reactB.slots} slots after landing`);
  noMoreThan(m, BASELINE.A, PACED_MAX_PER_SECOND.A);
  noSlower(reactB, BASELINE.A.filledSlots, BASELINE.A.filledMs, "landing to fill reported");
  // While the level is open: no separate slot or block-height read, no second status read.
  assert.equal(m.phases.open.getBlockHeight ?? 0, 0);
  assert.equal(m.phases.open.getEpochInfo ?? 0, 0);
  assert.ok((m.phases.open.getSlot ?? 0) <= 1);
});

// --- scenario B: the price passes level 1 at slot X: a raise, then a fill at level 1 -------------

test("load B: the price passes level 1; the raise is sent, then the buy fills at level 1", async (t) => {
  const X = returnSlot + OPEN_SLOTS;
  const m = await measure({ price: (s) => (s < X ? up(0) : up(200)), acceptFromSlot: X, approvalMs: APPROVAL_MS });
  assert.equal(m.result.outcome, "filled");
  assert.equal(m.result.fill?.rungIndex, 1);
  const raise = m.net.transportCalls.find((c) => c.kind === "set-level")!;
  const reactA = { slots: Number(slotOf(raise.t) - X), ms: raise.t - Number(X - S0) * SLOT_MS };
  const filledAt = m.net.log.find((x) => x.e.action === "filled")!.t;
  const landing = m.net.buy!.slot;
  const reactB = { slots: Number(slotOf(filledAt) - landing), ms: filledAt - Number(landing - S0) * SLOT_MS };
  console.log(`LOAD-B ${fmt(m)} reactRaise=${JSON.stringify(reactA)} reactFilled=${JSON.stringify(reactB)}`);
  t.diagnostic(`B: raise sent ${reactA.slots} slots after the price passed level 1`);
  noMoreThan(m, BASELINE.B, PACED_MAX_PER_SECOND.B);
  noSlower(reactA, BASELINE.B.raiseSlots, BASELINE.B.raiseMs, "price past level 1 to raise sent");
  noSlower(reactB, BASELINE.B.filledSlots, BASELINE.B.filledMs, "landing to fill reported");
});

// --- scenario C: cancel pressed while the level is open ------------------------------------------

test("load C: cancel pressed while the level is open; the cancel is sent and confirmed", async (t) => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, cancelAfterMs: 2_000 });
  assert.equal(m.result.outcome, "cancelled");
  const pressed = m.net.cancelPressedAt!;
  const sent = m.net.transportCalls.find((c) => c.kind === "cancel")!;
  const reactC = { slots: Number(slotOf(sent.t) - slotOf(pressed)), ms: sent.t - pressed };
  console.log(`LOAD-C ${fmt(m)} reactCancel=${JSON.stringify(reactC)}`);
  t.diagnostic(`C: cancel sent ${reactC.slots} slots after it was pressed`);
  noMoreThan(m, BASELINE.C, PACED_MAX_PER_SECOND.C);
  noSlower(reactC, BASELINE.C.cancelSlots, BASELINE.C.cancelMs, "cancel pressed to cancel sent");
});

// --- the pause between passes: never where something is due ---------------------------------------

const LONG_PAUSE_MS = 5_000;

test("pause: a cancel pressed during a long pause ends it at once (no RPC while waiting but the one status read after a submission)", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, cancelAfterMs: 2_000 }, LONG_PAUSE_MS);
  assert.equal(m.result.outcome, "cancelled");
  const pressed = m.net.cancelPressedAt!;
  // set_level(255), or a record written at 255 if none was on chain yet.
  const sent = m.net.transportCalls.find((c) => c.level === LEVEL_CANCELLED)!;
  noSlower({ slots: Number(slotOf(sent.t) - slotOf(pressed)), ms: sent.t - pressed }, BASELINE.C.cancelSlots, BASELINE.C.cancelMs, "cancel pressed to cancel sent");
  // During the pause before the cancel (the first passes end within 1 s) only the buy's status
  // was read, once, PASS_PROBE_AFTER_SUBMIT_MS after the last submission.
  const returned = m.net.walletReturnedAt!;
  const lastBuy = m.net.transportCalls.filter((c) => c.kind === "buy" && c.t < pressed).at(-1)!;
  const during = m.net.calls.filter((c) => c.t >= returned + 1_000 && c.t < pressed);
  assert.ok(
    during.length <= 1 && during.every((c) => c.method === "getSignatureStatuses" && c.t >= lastBuy.t + PASS_PROBE_AFTER_SUBMIT_MS),
    `reads while paused: ${during.map((c) => `${c.t - returned}:${c.method}`).join(" ")}`,
  );
});

test("pause: none once a raise is decided, until the buy fills at the raised level", async () => {
  const X = returnSlot + OPEN_SLOTS;
  const m = await measure({ price: (s) => (s < X ? up(0) : up(200)), acceptFromSlot: X, approvalMs: APPROVAL_MS }, LONG_PAUSE_MS);
  assert.equal(m.result.outcome, "filled");
  assert.equal(m.result.fill?.rungIndex, 1);
  const raise = m.net.transportCalls.find((c) => c.kind === "set-level")!;
  const filledAt = m.net.log.find((x) => x.e.action === "filled")!.t;
  assert.ok(filledAt - raise.t < 2_000, `filled ${filledAt - raise.t} ms after the raise was sent: no pause in between`);
});

test("pause: none in the last slots before valid_until_slot", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS }, LONG_PAUSE_MS);
  assert.equal(m.result.outcome, "not-bought");
  const valid = m.result.validUntilSlot;
  const buys = m.net.transportCalls.filter((c) => c.kind === "buy").map((c) => slotOf(c.t));
  assert.ok(buys.every((s) => s <= valid + 1n));
  // Unpaused there: a submission every pass (about 3 slots a pass at 160 to 200 ms per read).
  const last = buys.filter((s) => s > valid - PASS_PAUSE_STOP_SLOTS);
  assert.ok(last.length >= 2, `${last.length} submissions in the last ${PASS_PAUSE_STOP_SLOTS} slots`);
  for (let i = 1; i < last.length; i++) assert.ok(last[i] - last[i - 1] <= 4n, `not paused: ${last.join(",")}`);
  const early = buys.filter((s) => s <= valid - PASS_PAUSE_STOP_SLOTS - 30n);
  // (The first passes, until the record is sent, are not paused.)
  for (let i = 3; i < early.length; i++) assert.ok(early[i] - early[i - 1] >= 20n, `paused (about 23 slots) before that: ${early.join(",")}`);
});

// --- a node behind, a failing read, the pause's edge ----------------------------------------------

test("a price node stuck behind the slot read: the buy's status is still read, the fill is reported, and the reads stay spaced", async () => {
  const X = returnSlot + OPEN_SLOTS;
  // No pause, so the fill is not caught by the pause's own status read.
  const m = await measure({ price: () => up(0), acceptFromSlot: X, approvalMs: APPROVAL_MS, priceStuckAt: X }, 0);
  assert.equal(m.result.outcome, "filled");
  const landingMs = Number(m.net.buy!.slot - S0) * SLOT_MS;
  const filledAt = m.net.log.find((x) => x.e.action === "filled")!.t;
  assert.ok(filledAt - landingMs <= 1_500, `filled reported ${filledAt - landingMs} ms after the landing, while the price node stays at slot ${X}`);
  const stuck = m.net.calls.filter((c) => c.t >= landingMs && c.t < filledAt);
  const perSecond = (stuck.length * 1_000) / Math.max(1, filledAt - landingMs);
  assert.ok(perSecond <= 10, `${perSecond.toFixed(1)} requests/s while the price node is behind`);
  // Each read of the stuck node past the first is followed by a status read and PASS_LAG_WAIT_MS.
  const stuckPriceReads = stuck.filter((c) => c.method === "getAccountInfo").length;
  assert.ok(stuckPriceReads <= Math.ceil((filledAt - landingMs) / PASS_LAG_WAIT_MS) + 1, `${stuckPriceReads} price reads while behind`);
});

test("the pause ends before the last slots even when the pass before it took long (400 ms submissions)", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, transportMs: 400 }, LONG_PAUSE_MS);
  assert.equal(m.result.outcome, "not-bought");
  const stopStartsMs = Number(m.result.validUntilSlot - PASS_PAUSE_STOP_SLOTS + 1n - S0) * SLOT_MS;
  const late = m.net.sleeps.filter((s) => s.to > stopStartsMs && s.from < stopStartsMs + 3 * SLOT_MS);
  assert.deepEqual(late, [], "no pause runs into the last slots");
});

// Second review, 11 Dec 2026: the price read is tried again too, so here it fails for longer than its retries.
test("a price read that fails in price-slot mode: the pass reads a fresh slot, and the loop still ends at valid_until_slot", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, priceFailsAt: 8, priceFailsFor: READ_RETRIES + 1 });
  assert.equal(m.result.outcome, "not-bought");
  assert.match(m.result.reason, /valid_until_slot/);
  const failed = m.net.log.find((x) => /price could not be read/.test(x.e.reason))!;
  const before = m.net.log.filter((x) => x.t < failed.t && x.e.action !== "signed");
  assert.ok(failed.e.slot > before.at(-1)!.e.slot, `the failed pass used slot ${failed.e.slot}, after ${before.at(-1)!.e.slot}`);
  assert.ok(failed.e.slot >= slotOf(failed.t) - 1n, "a fresh slot, not the last pass's");
  const slotReads = m.net.calls.filter((c) => c.method === "getSlot" && c.t > m.net.walletReturnedAt!);
  assert.ok(slotReads.some((c) => c.t < failed.t && c.t > failed.t - 500), "read right after the failed price read");
});

// Changed 11 Dec 2026 (QA): a failed read is read again (READ_RETRIES) instead of ending a run whose buy is already
// out; before, the run rejected here and the card said the buy "could not start".
test("the pause's status read failing: it is read again after a short wait, and the run goes on to its end", async () => {
  let net: FakeNet | undefined;
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, probeFails: true }, undefined, (n) => (net = n));
  assert.ok(net!.calls.some((c) => c.probe), "it was the pause's status read");
  assert.equal(m.result.outcome, "not-bought");
  assert.match(m.result.reason, /valid_until_slot/);
  assert.ok(m.result.log.some((e) => /a chain read failed \(getSignatureState\): status node error/.test(e.reason)));
});

test("a cancel pressed while the pause's status read is in flight goes out right after it", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, cancelOnProbe: true });
  assert.equal(m.result.outcome, "cancelled");
  const pressed = m.net.cancelPressedAt!;
  const sent = m.net.transportCalls.find((c) => c.level === LEVEL_CANCELLED)!;
  noSlower({ slots: Number(slotOf(sent.t) - slotOf(pressed)), ms: sent.t - pressed }, BASELINE.C.cancelSlots, BASELINE.C.cancelMs, "cancel pressed to cancel sent");
  assert.ok(m.net.transportCalls.every((c) => c.kind !== "buy" || c.t < pressed), "no buy submission after the cancel");
  assert.ok(!m.net.sleeps.some((s) => s.from > pressed && s.from < sent.t && s.to - s.from > 0 && s.from - pressed > 200), "the pause did not go on");
});

// --- 12 Dec 2026: reads that never answer, or answer past their time limit ------------------------------

test("the pause's status read never answers: past its time limit it is read again, and the run goes on to its end at the same pace", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, probeHangs: true });
  assert.ok(m.net.calls.some((c) => c.probe));
  assert.equal(m.result.outcome, "not-bought");
  assert.match(m.result.reason, /valid_until_slot/);
  assert.ok(m.result.log.some((e) => new RegExp(`getSignatureState did not answer within ${READ_ATTEMPT_TIMEOUT_MS} ms`).test(e.reason)));
  // The hung request and its retry add one request to a run without a raise: within the paced bound of one with a raise.
  assert.ok(m.requestsPerSecond <= PACED_MAX_PER_SECOND.B, `${m.requestsPerSecond.toFixed(2)} requests/s`);
});

test("a cancel pressed while the pause's status read hangs goes out as soon as after an answered one", async () => {
  const m = await measure({ price: () => up(0), acceptFromSlot: 1n << 60n, approvalMs: APPROVAL_MS, cancelOnProbe: true, probeHangs: true });
  assert.equal(m.result.outcome, "cancelled");
  const pressed = m.net.cancelPressedAt!;
  const sent = m.net.transportCalls.find((c) => c.level === LEVEL_CANCELLED)!;
  noSlower({ slots: Number(slotOf(sent.t) - slotOf(pressed)), ms: sent.t - pressed }, BASELINE.C.cancelSlots, BASELINE.C.cancelMs, "cancel pressed to cancel sent");
});

test("a slow RPC (every third request takes 2.7 s, past the read limit): each such try is read again, and the requests per second stay below the measured pace", async () => {
  const slow = (n: number) => (n % 3 === 0 ? 2_700 : latencyMs(n));
  const m = await measure({ price: () => up(0), acceptFromSlot: returnSlot + OPEN_SLOTS, approvalMs: APPROVAL_MS, latencyMs: slow });
  assert.equal(m.result.outcome, "filled", m.result.reason);
  assert.ok(m.result.log.some((e) => /did not answer within/.test(e.reason)), "some tries reached their limit");
  console.log(`LOAD-SLOW ${fmt(m)}`);
  assert.ok(m.requestsPerSecond <= PACED_MAX_PER_SECOND.A, `${m.requestsPerSecond.toFixed(2)} requests/s (at most ${PACED_MAX_PER_SECOND.A})`);
  assert.ok(m.peakPerSecond <= 6, `peak ${m.peakPerSecond} requests in one second`);
});
