// The sender of the direct ladder (programs/rung/src/direct.rs): the user signs
// ONE buy transaction once; this module keeps submitting those same bytes,
// once per slot, until they land, the order expires, or the caller cancels.
//
// What it does, in order (`runDirectBuy`):
//  (a) a one-time `ref_key`, handed to the caller at once (`onRefKey`) so the
//      app can keep it until the order is settled;
//  (b) the buy, with sign_slot = the current slot and valid_until_slot =
//      sign_slot + lifetime (+ `approvalAllowanceSlots`, default 0: the wallet's
//      approval is spent out of the lifetime; never past the program's maximum
//      or what the blockhash allows);
//  (c) the user's wallet signs it; `checkWalletSignedBuy` accepts the message
//      byte-for-byte as built, or the wallet's own version when ONLY its fee
//      settings (ComputeBudget limit and price, within a cap) changed and/or it
//      appended its own guards (Lighthouse assertions after the buy,
//      `walletGuards`); then the wallet's bytes are the ones sent and tracked.
//      Anything else: nothing is
//      sent at all. If the wallet returns after valid_until_slot, nothing is sent;
//  (d) the relayer is asked to write the reference record at level 0. The buy
//      does NOT wait for it: until the record is confirmed the loop decides
//      against the fallback (rung 0, seen price), exactly as the program does.
//      A relayer that fails, or a record not seen within `recordTimeoutSlots`
//      (default 40), means no set_level; a record that shows up later is
//      still used as the program uses it;
//  (e) once per slot: read the price, decide the level (`decideLevel`), submit
//      the buy alone or, for a raise, either the pair [set_level(level), buy]
//      (only on a transport that lands a pair whole or not at all:
//      `Transport.atomicPair`) or set_level ALONE on the relayed road with the
//      buy alone beside it (Jito: the buy carries jitodontfront and must be at
//      index 0 of its bundle); or wait. Before each buy submission the status
//      of the buy is read: once it has any status it is not submitted again;
//  (f) stop on a fill (read from the DirectFilled event), on expiry ("not
//      bought", only once valid_until_slot or the blockhash has passed and a
//      last look found no landing), or on cancel ("cancelled", only once the
//      chain shows level 255).
//
// The level rule (the whole point of the record): the level is raised only
// because the PRICE needs it, never because time passed or because a
// submission did not land while the price was inside the open level. A party
// that holds back our submissions therefore cannot make the order looser.
//
// No network code in the core: the chain, the transport, the relayer and the
// wallet are interfaces. Implementations: `keypairSigner`, `keypairRelayer`,
// `bundleTransport` (Jito-style block engine), `preflightTransport` (devnet and
// local), `connectionChain` and `connectionPreflight` (web3.js adapters).

import { Connection, Keypair, Message, PACKET_DATA_SIZE, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";

import { DEFAULT_CU_PRICE, cuLimitFor, priorityFeeLamports } from "./budget";
import { base64Encode, readU64 } from "./bytes";
import { COMPUTE_BUDGET_PROGRAM_ID, DIRECT_FEE_BPS, LEVEL_CANCELLED, MAX_DIRECT_LIFETIME_SLOTS, RUNG_PROGRAM_ID, type Venue } from "./constants";
import { decodeBondingCurve, decodePool, tokenAccountAmount } from "./accounts";
import {
  type DirectBuyArgs,
  type ReferenceRecord,
  buildDirectBuyTransaction,
  buildRecordTransaction,
  buildSetLevelTransaction,
  decodeReferenceRecord,
  directMinTokensOut,
  referencePda,
} from "./direct";
import { classifyFailure, describeFailure } from "./errors";
import { findEvent } from "./events";
import type { PoolAccounts } from "./instructions";
import type { FetchLike } from "./jito";
import { LIGHTHOUSE, MAX_WALLET_GUARDS, type WalletGuard, type WalletGuardSummary, decodeWalletGuard, guardInstructionProblem, summarizeWalletGuards } from "./lighthouse";
import { associatedTokenAddress, bondingCurvePda } from "./pdas";
import { minTokensAt, poolReserves, rawQuote } from "./quote";

// --- interfaces ---------------------------------------------------------------------------------

/** Reserves the price comes from: quote = lamports side, base = tokens. */
export interface PriceReserves {
  quoteReserve: bigint;
  baseReserve: bigint;
  /**
   * Optional: the (processed) slot the reserves were read at, from the read's own context. With
   * it the buy loop takes its slot from the price read instead of reading the slot separately.
   */
  slot?: bigint;
}

/**
 * The user's wallet. Gets the built buy transaction and returns it signed.
 * The sender checks the returned transaction with `checkWalletSignedBuy`
 * (byte-for-byte as built, or only the fee settings changed, signature
 * verified); otherwise it sends nothing.
 */
export interface Signer {
  publicKey: PublicKey;
  signTransaction(tx: Transaction): Promise<Transaction>;
}

/**
 * The fee payer of the record and level transactions. Gets a transaction
 * already signed by the ref_key, with the relayer as fee payer, and returns it
 * co-signed. Shaped so that an HTTP relayer can implement it (serialize,
 * POST, deserialize). The sender checks the returned message is unchanged.
 */
export interface Relayer {
  publicKey: PublicKey;
  cosign(tx: Transaction): Promise<Transaction>;
}

/** A landed transaction: its slot and its error (`null`: it succeeded). */
export interface LandedStatus {
  slot: bigint;
  err: unknown;
}

/** What the sender reads from the chain. */
export interface Chain {
  /** The newest slot (processed). */
  getSlot(): Promise<bigint>;
  getBlockHeight(): Promise<bigint>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** Resolves with the first slot above `slot`. */
  waitForSlotAfter(slot: bigint): Promise<bigint>;
  /** The venue's reserves now (curve: virtual reserves; pool: effective reserves). */
  readReserves(mint: PublicKey, venue: Venue): Promise<PriceReserves>;
  /** The ref_key's record (confirmed), or `null` when there is none. */
  readReference(refKey: PublicKey): Promise<ReferenceRecord | null>;
  /** `null` until the transaction has landed (confirmed). */
  getSignatureStatus(signature: string): Promise<LandedStatus | null>;
  /**
   * Optional: true once the chain shows ANY status for the signature (processed included). Read
   * right before each buy submission: a buy with a status is not submitted again (a duplicate
   * would only be refused by the block engine).
   */
  getSignatureSeen?(signature: string): Promise<boolean>;
  /**
   * Optional: `getSignatureStatus` and `getSignatureSeen` from ONE read (`landed`: confirmed or
   * finalized, as `getSignatureStatus`; `seen`: any status, as `getSignatureSeen`). Absent: the
   * sender reads the two separately.
   */
  getSignatureState?(signature: string): Promise<{ landed: LandedStatus | null; seen: boolean }>;
  /**
   * Optional: the confirmed block height together with the confirmed slot it belongs to (one
   * read, one bank). With it the sender reads the block height only once the blockhash could
   * have expired (see `runDirectBuy`); without it, `getBlockHeight` is read every slot.
   */
  getConfirmedHeight?(): Promise<{ slot: bigint; height: bigint }>;
  getTransactionLogs(signature: string): Promise<string[] | null>;
}

export interface SubmitResult {
  accepted: boolean;
  detail?: string;
}

/**
 * How transactions reach the chain.
 * - `submitBuy`: the user's buy alone ([buy]), or, only when `atomicPair` is true, with a
 *   level raise ([set_level, buy]). On mainnet this must be a road where a failing
 *   transaction is NOT included (a Jito bundle): a failing buy that lands burns the user's
 *   one signature. A pair must land whole or not at all.
 * - `submitRelayed`: a record, a set_level (a raise on a transport without `atomicPair`) or
 *   a cancel, paid by the relayer. Its failure costs only the relayer a fee, so any road will
 *   do; the faster the better.
 * - `atomicPair`: true only if `submitBuy([set_level, buy])` lands both or neither. Absent or
 *   false: the sender never hands it a pair. Jito is false: the buy carries jitodontfront, and a
 *   bundle in which it is not at index 0 is refused.
 */
export interface Transport {
  name: string;
  atomicPair?: boolean;
  submitBuy(txs: Transaction[]): Promise<SubmitResult>;
  /**
   * `private`: the transaction must not be visible before it lands. The sender asks this for the
   * record and for a raise's set_level: whoever sees a record on its way can push the price
   * first, so that the record captures the pushed price and the rungs are measured from it
   * (docs/ATTACKS.md, scenarios 4b' and 5b). A transport with a private road (a block engine)
   * then uses only that road; one without (devnet, local) sends as usual. A cancel is not private.
   */
  submitRelayed(tx: Transaction, options?: { private?: boolean }): Promise<SubmitResult>;
}

// --- the pure parts -----------------------------------------------------------------------------

/** What the program will use as the reference for a buy that lands at a given slot. */
export type ProgramReference =
  | { kind: "fallback" }
  | { kind: "record"; reserves: PriceReserves; level: number; slot: bigint }
  | { kind: "cancelled" };

/**
 * `direct.rs` `read_reference` for a record read from the ref_key's PDA (the
 * owner, address and bump checks are the chain adapter's): level 255 cancels;
 * a record of the same mint and venue, written at or after sign_slot and in a
 * slot EARLIER than `slot`, with level 0..=2, is used; anything else falls
 * back to rung 0 against the seen reserves.
 */
export function programReference(
  record: ReferenceRecord | null,
  order: { mint: PublicKey; venue: Venue; signSlot: bigint },
  slot: bigint,
): ProgramReference {
  if (!record) return { kind: "fallback" };
  if (record.level === LEVEL_CANCELLED) return { kind: "cancelled" };
  const usable =
    record.level <= 2 &&
    record.mint.equals(order.mint) &&
    record.venue === order.venue &&
    record.slot >= order.signSlot &&
    record.slot < slot;
  if (!usable) return { kind: "fallback" };
  return { kind: "record", reserves: { quoteReserve: record.quoteReserve, baseReserve: record.baseReserve }, level: record.level, slot: record.slot };
}

/**
 * The fewest tokens the program accepts with this reference, exactly as
 * `buy_direct` computes it (`direct_min_tokens`, the cap included): fallback
 * is rung 0 against the seen reserves; a record is rung `level` against the
 * record's reserves. Throws where the program fails.
 */
export function directLimit(args: DirectBuyArgs, reference: ProgramReference): bigint {
  if (reference.kind === "cancelled") throw new Error("the order is cancelled: no limit");
  if (reference.kind === "fallback") {
    return directMinTokensOut(args, { quoteReserve: args.seenQuoteReserve, baseReserve: args.seenBaseReserve }, 0);
  }
  return directMinTokensOut(args, reference.reserves, reference.level);
}

/**
 * What the buy returns at `now`: the user's seen quote (fees included) scaled
 * by the fee-free quote, as the program scales it to a reference. An estimate:
 * the venue's fee tier can change with the market cap.
 */
export function estimateTokensNow(args: DirectBuyArgs, now: PriceReserves): bigint {
  const rawSeen = rawQuote(args.amount, { virtualQuoteReserves: args.seenQuoteReserve, virtualTokenReserves: args.seenBaseReserve });
  if (rawSeen === 0n) return 0n;
  let rawNow = 0n;
  try {
    rawNow = rawQuote(args.amount, { virtualQuoteReserves: now.quoteReserve, virtualTokenReserves: now.baseReserve });
  } catch {
    rawNow = 0n;
  }
  return (args.expectedTokensSeen * rawNow) / rawSeen;
}

export type WaitReason = "beyond-cap" | "beyond-rung-2" | "beyond-open-level" | "cancelled";

export type LevelDecision =
  /** The open level admits the price: submit the buy alone. */
  | { action: "buy"; level: number; limit: bigint }
  /** A higher level (1 or 2) admits it and raising is allowed: submit [set_level(level), buy]. */
  | { action: "raise"; level: number; from: number; limit: bigint }
  /** Submit nothing this slot. */
  | { action: "wait"; reason: WaitReason; limit?: bigint };

const limitOrNull = (args: DirectBuyArgs, reference: ProgramReference): bigint | null => {
  try {
    return directLimit(args, reference);
  } catch {
    return null;
  }
};

/**
 * The level decision. The smallest level, from the open one up to 2, whose
 * limit (`directLimit`, exactly the program's) admits `tokensNow`:
 * - the open level admits it: buy alone;
 * - a higher one does and `mayRaise`: raise to it with the buy;
 * - a higher one does but raising is not allowed (no-record mode, or the
 *   record is not usable yet so the program would use rung 0 against the seen
 *   price): wait;
 * - none does: wait ("beyond-cap" when even the cap refuses it).
 * The level is never lowered. Nothing here looks at time or at earlier
 * submissions: only the price decides.
 */
export function decideLevel(input: { args: DirectBuyArgs; reference: ProgramReference; tokensNow: bigint; mayRaise: boolean }): LevelDecision {
  const { args, reference, tokensNow, mayRaise } = input;
  if (reference.kind === "cancelled") return { action: "wait", reason: "cancelled" };
  const capFloor = minTokensAt(args.expectedTokensSeen, args.capBps);
  if (tokensNow < capFloor) return { action: "wait", reason: "beyond-cap", limit: capFloor };
  if (reference.kind === "fallback") {
    const limit = limitOrNull(args, reference);
    if (limit !== null && tokensNow >= limit) return { action: "buy", level: 0, limit };
    return { action: "wait", reason: "beyond-open-level", limit: limit ?? undefined };
  }
  const open = reference.level;
  const openLimit = limitOrNull(args, reference);
  let last: bigint | null = openLimit;
  for (let level = open; level <= 2; level++) {
    const limit = limitOrNull(args, { ...reference, level });
    if (limit === null) continue;
    last = limit;
    if (tokensNow < limit) continue;
    if (level === open) return { action: "buy", level, limit };
    if (mayRaise) return { action: "raise", level, from: open, limit };
    return { action: "wait", reason: "beyond-open-level", limit: openLimit ?? undefined };
  }
  return { action: "wait", reason: "beyond-rung-2", limit: last ?? undefined };
}

/**
 * valid_until_slot: sign_slot + lifetime, never more than the program's
 * maximum (`MAX_DIRECT_LIFETIME_SLOTS`) and never more than the blocks the
 * blockhash has left (a slot passes at least as fast as a block, so the buy's
 * slot limit is then reached no later than its blockhash expires).
 */
export function chooseValidUntil(input: { signSlot: bigint; lifetimeSlots: bigint; blockHeight: bigint; lastValidBlockHeight: bigint }): bigint {
  const { signSlot, lifetimeSlots, blockHeight, lastValidBlockHeight } = input;
  if (lifetimeSlots <= 0n) throw new RangeError("lifetime must be at least one slot");
  const room = lastValidBlockHeight - blockHeight;
  if (room <= 0n) throw new RangeError("the blockhash has already expired");
  let lifetime = lifetimeSlots;
  if (lifetime > MAX_DIRECT_LIFETIME_SLOTS) lifetime = MAX_DIRECT_LIFETIME_SLOTS;
  if (lifetime > room) lifetime = room;
  return signSlot + lifetime;
}

// --- the run ------------------------------------------------------------------------------------

export type DirectAction =
  | "signed"
  | "refused"
  /** The wallet changed only the fee settings of the buy; its transaction is the one sent. */
  | "wallet-changed"
  | "record-sent"
  | "record-confirmed"
  | "no-record"
  | "relayer-error"
  | "submit-buy"
  | "submit-bundle"
  /** A co-signed set_level(1 or 2) went out alone on the relayed road (first time; re-sends are not logged). */
  | "level-sent"
  | "transport-refused"
  | "wait"
  | "expired"
  | "filled"
  | "landed-failed"
  | "not-bought"
  | "cancel-requested"
  | "cancel-sent"
  | "cancelled";

export interface DirectLogEntry {
  slot: bigint;
  action: DirectAction;
  /** The level the action is about (open level of a buy, target of a raise). */
  level?: number;
  /**
   * The highest level whose ref_key-signed set_level has left the device (0: none): counted
   * when it is handed to the relayer to co-sign, whatever the relayer answers, since the
   * relayer can complete and land it on its own. Treated as open from then on.
   */
  released: number;
  /** The reference the program would use if the buy landed in this slot. */
  reference?: ProgramReference["kind"];
  /** Estimated tokens the buy returns at the price read in this slot. */
  tokensNow?: bigint;
  /** The program's limit for that reference and level. */
  limit?: bigint;
  reason: string;
}

/**
 * Slots after the wallet returns past which the sender stops expecting the record. Generous
 * on purpose: on devnet over a public RPC, co-sign + send + confirmed read took tens of slots
 * where a local fork took 1 or 2. It does not delay the buy (submitted from the first slot
 * against the fallback); it only bounds how long a record may arrive and still allow level
 * raises. A record seen later is still used as the program uses it, without raises.
 */
export const DEFAULT_RECORD_TIMEOUT_SLOTS = 40;

/**
 * Slots the sender keeps looking for the buy's landing after the order expired, before one
 * last status check decides "not bought". A buy that lands in its last valid slots can show
 * its status late: through a load-balanced RPC we measured 3 to 13 slots between the landing
 * and a visible status, so 32 leaves room. The trade-off: a longer wait means a later "not
 * bought" (about 7 s at 214 ms per slot), against telling the user "not bought" for a buy that
 * did land, after which they might buy again.
 */
export const DEFAULT_SETTLE_SLOTS = 32;

/**
 * Slots between two sends of the same relayed record or set_level while the chain does not show
 * it yet (the same bytes: at most one can land). A bundle of one that loses its auction is gone,
 * so it is sent again; about once a second, which is what Jito gives one region without a key.
 * 0: sent once only.
 */
export const DEFAULT_RELAYED_RESEND_SLOTS = 5;

export interface DirectRunParams {
  /** The buyer and fee payer of the buy; signs once. */
  user: Signer;
  relayer: Relayer;
  chain: Chain;
  transport: Transport;
  mint: PublicKey;
  /** Token program of the mint. */
  tokenProgram: PublicKey;
  venue: Venue;
  /** Required for `PumpSwap`. */
  pool?: PoolAccounts;
  /** Curve: one of pump's buyback wallets; pool: a listed buyback wallet's wrapped-SOL account. */
  buybackRecipient: PublicKey;
  /** Rent-exempt minimum of a 165-byte token account on this cluster. */
  tokenAccountRent: bigint;
  /** Lamports to spend. */
  amount: bigint;
  /** The quote the user saw: tokens (fees included) and the reserves it came from. */
  seen: { expectedTokens: bigint; quoteReserve: bigint; baseReserve: bigint };
  /** Three rungs in bps (non-decreasing) and the cap against the seen price. */
  ladder: { rungsBps: [number, number, number]; capBps: number };
  /** Default 100. Clamped by `chooseValidUntil`. */
  lifetimeSlots?: bigint;
  /**
   * Slots added to the lifetime for the wallet's approval: sign_slot is read before the
   * wallet asks the user, so the approval is spent out of the order's lifetime. Default 0.
   * The sum is still clamped by `chooseValidUntil` (program maximum, blockhash room).
   */
  approvalAllowanceSlots?: bigint;
  /**
   * Slots after the wallet returns past which the sender stops expecting the record
   * (`DEFAULT_RECORD_TIMEOUT_SLOTS`, 40). Not a gate on buying: the buy is submitted from
   * the first slot against the fallback reference, exactly as the program decides it.
   */
  recordTimeoutSlots?: number;
  /**
   * The most priority fee (lamports) the wallet may set when it re-prices the buy
   * (`checkWalletSignedBuy`). Default `DEFAULT_MAX_WALLET_PRIORITY_FEE_LAMPORTS` (0.0001 SOL).
   */
  maxWalletPriorityFeeLamports?: bigint;
  /**
   * Slots to keep looking for a landing after expiry; "not bought" only if one last status
   * check after them finds none. Default `DEFAULT_SETTLE_SLOTS` (32).
   */
  settleSlots?: number;
  /** Jito tip, paid inside the buy (its last instruction): only a fill pays it. */
  tip?: { account: PublicKey; lamports: bigint };
  /**
   * The relayer's own Jito tip on each relayed transaction (record, set_level, cancel): the
   * last instruction, a plain transfer from the relayer (no jitodontfront), so the transport
   * can send it as a bundle of one. Paid by the relayer each time one of them lands. Absent:
   * relayed transactions carry no tip (as before).
   */
  relayedTip?: { account: PublicKey; lamports: bigint };
  /** Slots between sends of a relayed record or set_level not yet seen (`DEFAULT_RELAYED_RESEND_SLOTS`, 5; 0: once). */
  relayedResendSlots?: number;
  /** Defaults: the venue's compute-unit limit and `DEFAULT_CU_PRICE`. */
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: bigint;
  /** Use this ref_key instead of a fresh one (e.g. resuming). */
  refKey?: Keypair;
  /** Called with the ref_key before anything is signed or sent. */
  onRefKey?: (refKey: Keypair) => void;
  /**
   * Called right before each submission of the buy to the transport, whatever the transport then answers: from the
   * first call on, the signed buy may be out (a road can forward it and still answer with an error).
   */
  onBuySubmit?: () => void;
  /**
   * The user's balance of the token (raw units) before the buy, 0 for an account that does not exist; undefined: not
   * known. With it, a buy that ends not bought behind the wallet's own token floor says so (`walletGuardWouldFail`).
   */
  tokenBalanceBefore?: bigint;
  onLog?: (entry: DirectLogEntry) => void;
  /** Set `aborted` to cancel (an `AbortSignal` fits). */
  cancel?: { readonly aborted: boolean };
  /** Override the estimate of what the buy returns at `now` (e.g. an exact quote with the fee tier). */
  estimateTokens?: (now: PriceReserves) => bigint;
  /**
   * The least time (ms) from the start of one pass to the start of the next while nothing is due
   * (`DEFAULT_MIN_PASS_INTERVAL_MS`; 0: no pause). Applies only to chains whose price read
   * carries its slot (`PriceReserves.slot`, as `connectionChain`); others wait for the next slot.
   */
  minPassIntervalMs?: number;
  /** The clock of that pause. Default: `Date.now` and `setTimeout`. */
  clock?: PassClock;
}

/** Milliseconds now, and a pause; tests drive both with a fake clock. */
export interface PassClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  /**
   * A wait that is not a pause of the loop: it times the reads and sends (`READ_ATTEMPT_TIMEOUT_MS`,
   * `SEND_TIMEOUT_MS`, `COSIGN_TIMEOUT_MS`). The default clock has one (`setTimeout`). An injected clock
   * without it puts no time limit on any call.
   */
  timer?(ms: number): Promise<void>;
}

/**
 * The most time (ms) one try of a chain read may take; past it the try counts as failed and the read is
 * tried again (`READ_RETRIES`, `READ_RETRY_BUDGET_MS`). An RPC that accepts the connection and never
 * answers must not hold the loop: no retry, no expiry check, no cancel would run behind it. Chosen from
 * the proxy's measured 160 to 200 ms per call on the live site (about 70 ms locally): more than ten
 * times that, and short enough that one hung try plus one retry stay within the read budget.
 */
export const READ_ATTEMPT_TIMEOUT_MS = 2_500;
/** The least time a retry gets when the read budget is nearly spent. */
const READ_ATTEMPT_MIN_MS = 500;
/**
 * The most time (ms) a send may take (`submitBuy`, `submitRelayed`). Past it the send counts as "may have
 * been sent": the buy's submission was already recorded (`onBuySubmit`), the same bytes may go again,
 * and a raise stays counted once (`highestLevelReleased`).
 */
export const SEND_TIMEOUT_MS = 3_000;
/** The most time (ms) the relayer's co-sign may take. Past it the co-sign counts as failed: the record was not written by it. */
export const COSIGN_TIMEOUT_MS = 3_000;
/**
 * How many more times the record's co-sign is asked after a failure of the road (no answer, HTTP 5xx or 429, a time
 * limit), never after a rule refusal (`RelayerRefusal`), and only within `recordTimeoutSlots`. Each ask is for the same
 * bytes: the relayer signs one message, so it pays for at most one record whatever it answered.
 */
export const RECORD_COSIGN_RETRIES = 3;
/** Slots from a failed ask of the record to the next one (a 429's window is not hammered). */
const RECORD_COSIGN_GAPS_SLOTS = [2, 4, 8] as const;
/**
 * A call in flight when Cancel is pressed is left waiting only once it has run this long (ms): above the proxy's
 * measured 160 to 200 ms, so a call that answers in normal time is not asked again for nothing; one that hangs is left
 * within one step of the press (or of this mark).
 */
const STOP_GRACE_MS = 250;
/** A time limit is watched in steps of this many ms, so a cancel pressed while a call hangs is seen within one step. */
const BOUND_STEP_MS = 25;

/** A read or send did not answer within its time limit. */
export class CallTimeout extends Error {}
/** A read or send was left waiting because the caller cancelled (or the order's last slots began) while it hung. */
export class CallStopped extends Error {}
/**
 * The relayer refused a transaction under its rules (the backend's HTTP 4xx with a reason, other than 408 and
 * 429), or returned a different transaction: asking again with the same bytes gets the same answer.
 */
export class RelayerRefusal extends Error {}

/**
 * `call`, with a time limit on `clock.timer` (none when the clock has no timer). Throws `CallTimeout` past
 * `limitMs` and `CallStopped` once `stop()` is true; the call itself is left to finish on its own.
 */
function bounded<T>(call: () => Promise<T>, o: { clock: PassClock; limitMs: number; what: string; stop?: () => boolean }): Promise<T> {
  const timer = o.clock.timer?.bind(o.clock);
  let p: Promise<T>;
  try {
    p = call();
  } catch (e) {
    p = Promise.reject(e);
  }
  if (!timer) return p;
  let settled = false;
  p.then(
    () => (settled = true),
    () => (settled = true),
  );
  const startedAt = o.clock.now();
  const guard = (async (): Promise<T> => {
    let waited = 0;
    while (!settled) {
      const elapsed = Math.max(waited, o.clock.now() - startedAt);
      // A call that answers in normal time is let finish: only one that has run past STOP_GRACE_MS is left on a stop.
      if (elapsed >= STOP_GRACE_MS && o.stop?.()) throw new CallStopped(`${o.what}: left waiting (cancel pressed)`);
      if (elapsed >= o.limitMs) throw new CallTimeout(`${o.what} did not answer within ${o.limitMs} ms`);
      const step = Math.min(BOUND_STEP_MS, o.limitMs - waited);
      await timer(step);
      waited += step;
    }
    return p;
  })();
  return Promise.race([p, guard]);
}

/**
 * The least time between the starts of two passes while the level is open and nothing is due.
 * Each pass reads the upstream RPC 2 to 3 times; without a pause the loop runs as fast as those
 * reads answer (one request always in flight). Chosen for a measured 160 to 200 ms per call
 * through the site's /api/rpc proxy (11 Dec 2026), with directSender-load.test.ts over 0 to 1200
 * ms in steps of 100 and 8 phases of the landing: about 3.9 to 4.2 requests per second while a
 * level is open (5.0 before the reads were cut, commit cd65955); the raise and the cancel go
 * out sooner than before in every phase. The fill report (landing to "filled") is the binding
 * one: before, it came 540 ms after the landing in every phase, close to the least possible (a
 * confirmed status, then the transaction read); no pause, 0 included, keeps that in every phase
 * (0 ms: 582 to 784). At 900 ms, with `PASS_PROBE_AFTER_SUBMIT_MS`, it is 533 to 611 ms, the
 * same 2 slots; 1000 and 1100 ms gave up to 968 and 668 ms. (1200 ms met it in all 8 phases but
 * not at 1000 or 1100, so that was taken for chance, not a margin.)
 */
export const DEFAULT_MIN_PASS_INTERVAL_MS = 900;
/** No pause in the last slots before valid_until_slot: the buy's last chances are not spaced out. */
export const PASS_PAUSE_STOP_SLOTS = 8n;
/** The pause is slept in steps of this many ms, so a pressed cancel ends it within one step (no RPC read). */
const PASS_PAUSE_STEP_MS = 25;
/**
 * The measured slot length (mainnet, this project): the pause estimates the slot at its start from
 * the price read's slot and the time since (rounded up), and ends before the last
 * `PASS_PAUSE_STOP_SLOTS` slots begin.
 */
export const PASS_SLOT_MS = 214;
/**
 * When the price read keeps answering with a slot that already had its pass (that node is behind
 * the one the slot read reaches), the buy's status is read and the loop waits this long before
 * reading again: a landing is still seen, and the reads stay spaced.
 */
export const PASS_LAG_WAIT_MS = 214;
/**
 * In a pause after a buy submission, its status is read once this many ms after the submission
 * was accepted: about when a buy that landed in the next slot shows on chain. 250 did better than
 * 300 and 400 in the same sweep.
 */
export const PASS_PROBE_AFTER_SUBMIT_MS = 250;
/** While that read shows the buy at a lower commitment, it is read again every this many ms until the pause ends. */
const PASS_PROBE_SEEN_EVERY_MS = 200;

export type DirectOutcome =
  /** The buy landed and bought. */
  | "filled"
  /** valid_until_slot or the blockhash passed without a landing, or the buy landed and failed. */
  | "not-bought"
  /** The chain shows level 255 and the buy had not landed. */
  | "cancelled"
  /** The wallet did not sign, or returned a transaction `checkWalletSignedBuy` refuses: nothing was sent. */
  | "refused";

/**
 * The result of a run.
 *
 * Cancellation: "cancelled" is reported only once the chain shows the record
 * at level 255. A relayer can withhold the cancel (it pays for it); the only
 * guarantee that holds without the relayer is expiry at `validUntilSlot`. Until
 * either happens the signed buy can still land, and the sender keeps watching
 * for it.
 *
 * `highestLevelReleased`: once a ref_key-signed set_level(1 or 2) has been
 * handed to the relayer (and later to a transport), the relayer, or anyone who
 * saw it, can land it on its own, so that level must be treated as open for the
 * rest of the order whether or not the relayer answered or the bundle landed.
 */
export interface DirectRunResult {
  outcome: DirectOutcome;
  /** Keep it until the order is settled (the record's rent comes back with `close_reference`). */
  refKey: Keypair;
  /**
   * The reference. After a fill whose event was read, what the chain used: "record" (the
   * event's reference slot is a record's), "fallback" (rung 0 against the seen price although a
   * record was sent: it landed after the buy, or was still in flight), "no-record" (the seen
   * price, and no record was ever sent: the relayer failed or had not answered). Otherwise
   * "record" once a record was seen, "no-record" before.
   */
  mode: "record" | "fallback" | "no-record";
  /**
   * The level-0 record as the sender followed it (slots): `sentSlot` when it first went to the
   * transport, `confirmedSlot` when the sender first saw it on chain, `writtenSlot` the record's
   * own slot (from the chain; also read once at the fill, so a record that landed after the buy
   * shows here with a slot above `fill.slot`).
   */
  record: { sentSlot?: bigint; confirmedSlot?: bigint; writtenSlot?: bigint };
  /** The one signature of the buy (none when refused, or when the wallet returned too late). */
  buySignature?: string;
  /** The slot read when the wallet returned. */
  walletReturnedSlot?: bigint;
  /**
   * When the wallet's transaction was refused: the returned message (base64, no signature), so that what the wallet
   * changed can be read afterwards. Public data only.
   */
  refusedMessageBase64?: string;
  /** Set when the wallet changed the fee settings and/or added its guards, and its transaction was sent instead. */
  walletChange?: WalletFeeChange;
  /** Set when the wallet appended its own guards (Lighthouse assertions) and its transaction was sent: how many, and the floors read. */
  walletGuards?: WalletGuardSummary;
  /** The buy landed and failed in one of the wallet's own guards (the failing program is Lighthouse). */
  walletGuardFailed?: boolean;
  /**
   * Not bought, nothing landed, and the wallet's own guard would have cancelled the buy (a road that drops a failing
   * buy, as Jito's bundles): `simulation` when the road's refusal named Lighthouse; `price` when, at the last price
   * read, the balance before plus what the buy returns stays below the guard's floor (`requiredTokens`: what had to
   * arrive).
   */
  walletGuardWouldFail?: { source: "price" | "simulation"; requiredTokens?: bigint };
  signSlot: bigint;
  validUntilSlot: bigint;
  lastValidBlockHeight: bigint;
  args: DirectBuyArgs;
  highestLevelReleased: number;
  fill?: { rungIndex: number; tokensBought: bigint; lamportsSpent: bigint; minTokensOut: bigint; referenceSlot: bigint; slot: bigint };
  /** Why it ended, in words. */
  reason: string;
  log: DirectLogEntry[];
}

interface Tracked<T> {
  done: boolean;
  value?: T;
  error?: unknown;
}
/** Follows a promise without awaiting it, so a relayer that never answers cannot stall the slot loop. */
function track<T>(start: () => Promise<T>): Tracked<T> {
  const t: Tracked<T> = { done: false };
  Promise.resolve()
    .then(start)
    .then(
      (value) => {
        t.done = true;
        t.value = value;
      },
      (error) => {
        t.done = true;
        t.error = error;
      },
    );
  return t;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** True when `out` carries exactly `message` and every required signature verifies. */
function signedAsBuilt(out: unknown, message: Uint8Array): out is Transaction {
  if (!(out instanceof Transaction)) return false;
  try {
    return sameBytes(Uint8Array.from(out.serializeMessage()), message) && out.verifySignatures(true);
  } catch {
    return false;
  }
}

// --- the wallet's signed buy --------------------------------------------------------------------

/**
 * The most priority fee (lamports) a wallet may set on the user's buy when it re-prices it:
 * 0.0001 SOL. The buy as built pays 1,000 (200,000 CU at 5,000 micro-lamports); Solflare's
 * 100,000 micro-lamports on the same limit is 20,000.
 */
export const DEFAULT_MAX_WALLET_PRIORITY_FEE_LAMPORTS = 100_000n;
/** The runtime's ceiling on compute units: what a transaction without SetComputeUnitLimit can at most be charged for. */
const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;

/** The fee settings of a transaction (absent: not set). */
export interface ComputeBudgetSettings {
  unitLimit?: number;
  unitPriceMicroLamports?: bigint;
}

/**
 * The ComputeBudget instructions among `instructions`. `problem` names the first one that is
 * not a single SetComputeUnitLimit or SetComputeUnitPrice (another kind, one of them twice,
 * accounts or a malformed body); the values read before it are still returned.
 */
export function readComputeBudget(instructions: readonly TransactionInstruction[]): ComputeBudgetSettings & { problem?: string } {
  const out: ComputeBudgetSettings & { problem?: string } = {};
  const names: Record<number, string> = { 0: "RequestUnits (deprecated)", 1: "RequestHeapFrame", 2: "SetComputeUnitLimit", 3: "SetComputeUnitPrice", 4: "SetLoadedAccountsDataSizeLimit" };
  for (const ix of instructions) {
    if (!ix.programId.equals(COMPUTE_BUDGET_PROGRAM_ID)) continue;
    const d = Uint8Array.from(ix.data);
    const tag = d[0];
    const name = names[tag] ?? `tag ${tag}`;
    const fail = (why: string) => ({ ...out, problem: `ComputeBudget ${name}: ${why}` });
    if (ix.keys.length > 0) return fail(`it lists ${ix.keys.length} accounts (ComputeBudget instructions take none)`);
    if (tag === 2 && d.length === 5) {
      if (out.unitLimit !== undefined) return fail("the transaction sets SetComputeUnitLimit more than once");
      out.unitLimit = d[1] + d[2] * 2 ** 8 + d[3] * 2 ** 16 + d[4] * 2 ** 24;
    } else if (tag === 3 && d.length === 9) {
      if (out.unitPriceMicroLamports !== undefined) return fail("the transaction sets SetComputeUnitPrice more than once");
      out.unitPriceMicroLamports = readU64(d, 1);
    } else if (tag === 2 || tag === 3) {
      return fail(`${d.length} data bytes, malformed`);
    } else {
      return fail(`not allowed (only SetComputeUnitLimit and SetComputeUnitPrice may be set by the wallet)`);
    }
  }
  return out;
}

/** What a wallet changed in the user's buy when it changed only the fee settings. */
export interface WalletFeeChange {
  before: ComputeBudgetSettings;
  after: ComputeBudgetSettings;
  priorityFeeLamportsBefore: bigint;
  priorityFeeLamportsAfter: bigint;
}

export type WalletBuyVerdict =
  /** The message is byte-for-byte the one built and the user's signature verifies: `tx` is the wallet's object. */
  | { accepted: true; changed: false; tx: Transaction }
  /**
   * Only the fee settings changed and/or the wallet appended its own guards (`guards`, empty when none): `tx` holds
   * exactly the wallet's bytes; every submission must carry them.
   */
  | { accepted: true; changed: true; tx: Transaction; change: WalletFeeChange; guards: WalletGuard[] }
  | { accepted: false; reason: string };

const budgetText = (s: ComputeBudgetSettings) =>
  `limit ${s.unitLimit ?? "not set"}, price ${s.unitPriceMicroLamports === undefined ? "not set" : `${s.unitPriceMicroLamports} micro-lamports`}`;
const keysText = (keys: TransactionInstruction["keys"]) =>
  keys.map((k) => `${k.pubkey.toBase58()}${k.isSigner ? " signer" : ""}${k.isWritable ? " writable" : ""}`).join(", ");
const programsText = (ixs: readonly TransactionInstruction[]) => `[${ixs.map((i) => i.programId.toBase58()).join(", ")}]`;
const shortvecLength = (n: number) => (n < 0x80 ? 1 : n < 0x4000 ? 2 : 3);

export type WalletGuardsVerdict = { ok: true; guards: WalletGuard[] } | { ok: false; reason: string };

/**
 * The instructions of a wallet's returned buy besides ComputeBudget, against the built ones: the built ones
 * unchanged and in order, then at most the wallet's own guards. Accepted (`guards`, empty when none) only if ALL
 * of these hold; otherwise `reason` names the first that failed ("wallet guard: ..." when it is about a guard):
 *  1. every built instruction is there byte for byte (program, accounts with their signer and writable flags,
 *     data) in the same order, and every extra one comes after the last of them;
 *  2. every extra instruction is of the Lighthouse program (`LIGHTHOUSE`);
 *  3. every extra instruction is a Lighthouse assertion (`guardInstructionProblem`: not memory, not empty, known);
 *  4. every account an extra instruction reads is in the built message, and the signer set and the writable set
 *     of the returned message equal the built one's (so the only new key is the Lighthouse program, read-only);
 *  5. at most `MAX_WALLET_GUARDS` extra instructions.
 * A Lighthouse assertion only reads accounts and can only make the transaction fail: the buy itself, its
 * payer, its signers and every account it writes are those built. Pure.
 */
export function walletGuards(builtMessage: Message, returnedMessage: Message): WalletGuardsVerdict {
  const refuse = (reason: string): WalletGuardsVerdict => ({ ok: false, reason });
  const isBudget = (i: TransactionInstruction) => i.programId.equals(COMPUTE_BUDGET_PROGRAM_ID);
  const isLighthouse = (i: TransactionInstruction) => i.programId.equals(LIGHTHOUSE.programId);
  // Signer and writable flags come from the message header, for both sides alike.
  const a = Transaction.populate(builtMessage).instructions.filter((i) => !isBudget(i));
  const bIndexed = Transaction.populate(returnedMessage)
    .instructions.map((ix, index) => ({ ix, index }))
    .filter(({ ix }) => !isBudget(ix));
  const b = bIndexed.map(({ ix }) => ix);
  const label = (x: { ix: TransactionInstruction; index: number }) =>
    `instruction ${x.index} (Lighthouse ${LIGHTHOUSE.instructions[x.ix.data[0]] ?? `discriminator ${x.ix.data[0]}`})`;

  // Rule 2: anything but Lighthouse added (or an instruction missing) is refused as before.
  if (b.filter((i) => !isLighthouse(i)).length !== a.length) {
    return refuse(`the returned transaction has ${b.length} instructions besides ComputeBudget where ${a.length} were built: returned ${programsText(b)}, built ${programsText(a)}`);
  }
  const extra = bIndexed.slice(a.length);
  if (extra.length > 0) {
    // Rule 1: nothing inserted before or between ours.
    const early = bIndexed.slice(0, a.length).find(({ ix }) => isLighthouse(ix));
    if (early) return refuse(`wallet guard: ${label(early)} comes before or between the instructions built; a guard is accepted only after them`);
    // Rule 5.
    if (extra.length > MAX_WALLET_GUARDS) return refuse(`wallet guard: ${extra.length} Lighthouse instructions; at most ${MAX_WALLET_GUARDS} are accepted`);
    // Rule 3.
    for (const x of extra) {
      const problem = guardInstructionProblem(x.ix.programId, Uint8Array.from(x.ix.data));
      if (problem) return refuse(`wallet guard: instruction ${x.index}: ${problem}; only Lighthouse assertions are accepted`);
    }
  }
  // Rule 1: ours, unchanged and in order.
  for (let i = 0; i < a.length; i++) {
    const where = `instruction ${bIndexed[i].index} (program ${b[i].programId.toBase58()})`;
    if (!a[i].programId.equals(b[i].programId)) return refuse(`${where}: the built one at that place is program ${a[i].programId.toBase58()}`);
    const sameKeys =
      a[i].keys.length === b[i].keys.length &&
      a[i].keys.every((k, n) => k.pubkey.equals(b[i].keys[n].pubkey) && k.isSigner === b[i].keys[n].isSigner && k.isWritable === b[i].keys[n].isWritable);
    if (!sameKeys) return refuse(`${where}: its accounts differ from the built ones: returned [${keysText(b[i].keys)}], built [${keysText(a[i].keys)}]`);
    if (!sameBytes(Uint8Array.from(a[i].data), Uint8Array.from(b[i].data))) return refuse(`${where}: its data differ from the built one's`);
  }
  // Rule 4.
  const builtKeys = new Set(builtMessage.accountKeys.map((k) => k.toBase58()));
  for (const x of extra) {
    const foreign = x.ix.keys.find((k) => !builtKeys.has(k.pubkey.toBase58()));
    if (foreign) return refuse(`wallet guard: ${label(x)} reads ${foreign.pubkey.toBase58()}, an account the built transaction does not have`);
  }
  const prefix = extra.length > 0 ? "wallet guard: " : "";
  const setOf = (m: Message, keep: (i: number) => boolean) => new Set(m.accountKeys.filter((_, i) => keep(i)).map((k) => k.toBase58()));
  for (const [what, of] of [
    ["signer", (m: Message) => setOf(m, (i) => m.isAccountSigner(i))],
    ["writable", (m: Message) => setOf(m, (i) => m.isAccountWritable(i))],
  ] as const) {
    const before = of(builtMessage);
    const after = of(returnedMessage);
    const added = [...after].filter((k) => !before.has(k));
    const removed = [...before].filter((k) => !after.has(k));
    if (added.length || removed.length) return refuse(`${prefix}the ${what} accounts differ from the built ones: added [${added.join(", ")}], removed [${removed.join(", ")}]`);
  }
  return {
    ok: true,
    guards: extra.map(({ ix, index }) => ({ index, accounts: ix.keys.map((k) => k.pubkey.toBase58()), ...decodeWalletGuard(Uint8Array.from(ix.data)) })),
  };
}

/**
 * Whether the transaction a wallet returned for the user's buy may be sent instead of the
 * one built. Accepted when it is byte-for-byte the built message with a valid user
 * signature (as before), or when ONLY its fee settings changed and/or the wallet appended
 * its own guards (Lighthouse assertions after the buy, `walletGuards`). Precisely, all of:
 *  1. a legacy transaction whose fee payer is the user, requiring the same signers as the
 *     built one (only the user) and whose user signature verifies;
 *  2. the same recent blockhash;
 *  3. without the ComputeBudget instructions, the same instructions in the same order:
 *     program id, accounts (keys, signer and writable flags) and data bytes, then at most
 *     the wallet's guards (`walletGuards`); and no account in the message that no
 *     instruction uses;
 *  4. ComputeBudget: only SetComputeUnitLimit and SetComputeUnitPrice, each at most once;
 *     the limit not below the built one (nor removed); the priority fee
 *     ceil(limit x price / 1e6) at most `maxPriorityFeeLamports` (default 100,000);
 *  5. at most 1,232 bytes on the wire.
 * The program checks only `buy_direct` (its arguments carry the order) and ignores the
 * budget instructions, so such a transaction buys exactly what the built one buys; it only
 * pays a different fee, and the wallet's guards can only make it fail. Refused: `reason`
 * names the first rule that failed. Pure.
 */
export function checkWalletSignedBuy(input: {
  /** The built buy's message, serialized BEFORE the wallet saw the object (a wallet may change it in place). */
  builtMessage: Uint8Array;
  returned: unknown;
  user: PublicKey;
  maxPriorityFeeLamports?: bigint;
}): WalletBuyVerdict {
  const { builtMessage, returned, user } = input;
  const cap = input.maxPriorityFeeLamports ?? DEFAULT_MAX_WALLET_PRIORITY_FEE_LAMPORTS;
  const refuse = (reason: string): WalletBuyVerdict => ({ accepted: false, reason });
  const verifies = (tx: Transaction) => {
    try {
      return tx.verifySignatures(true);
    } catch {
      return false;
    }
  };

  // 1. A legacy transaction.
  if (!(returned instanceof Transaction)) {
    const kind = returned instanceof VersionedTransaction ? `a versioned (${returned.version}) transaction` : "an object of another kind";
    return refuse(`the wallet returned ${kind}, not a legacy transaction of this library's web3.js`);
  }
  let returnedMessage: Uint8Array;
  let message: Message;
  try {
    returnedMessage = Uint8Array.from(returned.serializeMessage());
    message = Message.from(returnedMessage);
  } catch (e) {
    return refuse(`the returned transaction has no readable message: ${describeErr(e)}`);
  }

  // Byte-for-byte as built: exactly the check of before.
  if (sameBytes(returnedMessage, builtMessage)) {
    if (!verifies(returned) || !returned.signatures[0]?.publicKey.equals(user)) {
      return refuse("the message is the one built but the user's signature does not verify");
    }
    return { accepted: true, changed: false, tx: returned };
  }

  const builtMsg = Message.from(builtMessage);
  const built = Transaction.populate(builtMsg);
  const payer = message.accountKeys[0];
  if (!payer?.equals(user)) return refuse(`the fee payer is ${payer?.toBase58() ?? "missing"}, not the user ${user.toBase58()}`);
  const signersOf = (m: Message) => m.accountKeys.slice(0, m.header.numRequiredSignatures).map((k) => k.toBase58());
  const signers = signersOf(message);
  const builtSigners = signersOf(builtMsg);
  if (signers.join() !== builtSigners.join()) {
    return refuse(`the returned transaction requires ${signers.length} signatures (${signers.join(", ")}) where the built one requires ${builtSigners.length} (${builtSigners.join(", ")})`);
  }
  if (!verifies(returned)) return refuse("the user's signature does not verify over the returned message");

  // 2. The blockhash.
  if (message.recentBlockhash !== builtMsg.recentBlockhash) {
    return refuse(`the recent blockhash changed from ${builtMsg.recentBlockhash} to ${message.recentBlockhash}`);
  }

  // 3. Everything but the budget unchanged, plus at most the wallet's own guards after it.
  const used = new Set<number>([0]);
  for (const ix of message.instructions) {
    used.add(ix.programIdIndex);
    ix.accounts.forEach((a) => used.add(a));
  }
  const unused = message.accountKeys.filter((_, i) => !used.has(i));
  if (unused.length > 0) return refuse(`the returned message lists ${unused.map((k) => k.toBase58()).join(", ")}, which no instruction uses`);
  const ours = Transaction.populate(message).instructions;
  const guarded = walletGuards(builtMsg, message);
  if (!guarded.ok) return refuse(guarded.reason);

  // 4. The budget.
  const before = readComputeBudget(built.instructions);
  const after = readComputeBudget(ours);
  if (after.problem) return refuse(after.problem);
  if (before.unitLimit !== undefined) {
    if (after.unitLimit === undefined) return refuse(`SetComputeUnitLimit was removed (built: ${before.unitLimit})`);
    if (after.unitLimit < before.unitLimit) return refuse(`the compute unit limit ${after.unitLimit} is below the built ${before.unitLimit}`);
  }
  const feeOf = (s: ComputeBudgetSettings) => priorityFeeLamports(s.unitLimit ?? MAX_COMPUTE_UNIT_LIMIT, s.unitPriceMicroLamports ?? 0n);
  const feeAfter = feeOf(after);
  if (feeAfter > cap) {
    return refuse(`the priority fee would be ${feeAfter} lamports (${budgetText(after)}), above the cap of ${cap} lamports`);
  }

  // 5. The size, then the wallet's exact bytes as the one transaction to send.
  const size = shortvecLength(message.header.numRequiredSignatures) + 64 * message.header.numRequiredSignatures + returnedMessage.length;
  if (size > PACKET_DATA_SIZE) return refuse(`the returned transaction is ${size} bytes, more than the ${PACKET_DATA_SIZE}-byte limit`);
  let tx: Transaction;
  try {
    tx = Transaction.from(Uint8Array.from(returned.serialize()));
  } catch (e) {
    return refuse(`the returned transaction cannot be serialized: ${describeErr(e)}`);
  }
  if (!sameBytes(Uint8Array.from(tx.serializeMessage()), returnedMessage)) return refuse("the returned transaction does not serialize back to the message checked");
  const settings = (s: ComputeBudgetSettings): ComputeBudgetSettings => ({
    ...(s.unitLimit !== undefined ? { unitLimit: s.unitLimit } : {}),
    ...(s.unitPriceMicroLamports !== undefined ? { unitPriceMicroLamports: s.unitPriceMicroLamports } : {}),
  });
  return {
    accepted: true,
    changed: true,
    tx,
    change: { before: settings(before), after: settings(after), priorityFeeLamportsBefore: feeOf(before), priorityFeeLamportsAfter: feeAfter },
    guards: guarded.guards,
  };
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Base58, as signatures are written. */
export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

const describeErr = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Tries more of a chain read that failed (an RPC answering 500 or 502, a dropped connection), each after
 * `PASS_LAG_WAIT_MS`: about 3.5 s in all. A signed buy is out from the first pass on, so one failed read must not end the
 * run (the user would be told it stopped while the buy can still land). Past them the error ends the run as before.
 */
export const READ_RETRIES = 16;
/**
 * The most time (ms, on the run's clock) one read is tried for, whatever each try costs: past it the read's error ends
 * the run. A browser's web3.js Connection is built without its own 429 back-off (`disableRetryOnRateLimit`, web/buy.ts),
 * so this is the only retry: under a continuous 429 one read is tried at most once per `PASS_LAG_WAIT_MS` (under 5
 * requests a second) for about 3.5 s.
 */
export const READ_RETRY_BUDGET_MS = 3_500;

/** One try's time limit: `READ_ATTEMPT_TIMEOUT_MS`, cut to what is left of the read budget (at least `READ_ATTEMPT_MIN_MS`). */
const attemptLimit = (elapsed: number) => Math.max(READ_ATTEMPT_MIN_MS, Math.min(READ_ATTEMPT_TIMEOUT_MS, READ_RETRY_BUDGET_MS - elapsed));

/**
 * The chain with its reads tried again (`READ_RETRIES`, `READ_RETRY_BUDGET_MS`). The price read too; past the budget a
 * pass goes on without it ("price could not be read").
 */
function steadyChain(
  chain: Chain,
  clock: PassClock,
  o: {
    onFail: (method: string, error: unknown, attempt: number) => void;
    /** True when a retry must stop now (a cancel pressed since it began, the pause's read at the order's last slots). */
    stop: (cancelledAtStart: boolean) => boolean;
    cancelled: () => boolean;
    /** Counts every failed try that is tried again. */
    tries: { count: number };
  },
): Chain {
  const steady =
    <A extends unknown[], T>(method: string, read: (...a: A) => Promise<T>) =>
    async (...a: A): Promise<T> => {
      const startedAt = clock.now();
      const cancelledAtStart = o.cancelled();
      for (let attempt = 1; ; attempt++) {
        try {
          // Each try has its time limit (a hung RPC counts as a failed try); a cancel pressed meanwhile leaves it at once.
          return await bounded(() => read(...a), { clock, limitMs: attemptLimit(clock.now() - startedAt), what: method, stop: () => o.stop(cancelledAtStart) });
        } catch (e) {
          // Not tried again past READ_RETRIES, past the time budget (whatever one try cost), or once it must stop.
          if (e instanceof CallStopped || attempt > READ_RETRIES || clock.now() - startedAt + PASS_LAG_WAIT_MS > READ_RETRY_BUDGET_MS || o.stop(cancelledAtStart)) throw e;
          o.onFail(method, e, attempt);
          o.tries.count++;
          await clock.sleep(PASS_LAG_WAIT_MS);
          if (o.stop(cancelledAtStart)) throw e;
        }
      }
    };
  const c = chain;
  return {
    getSlot: steady("getSlot", () => c.getSlot()),
    getBlockHeight: steady("getBlockHeight", () => c.getBlockHeight()),
    getLatestBlockhash: steady("getLatestBlockhash", () => c.getLatestBlockhash()),
    waitForSlotAfter: steady("waitForSlotAfter", (s: bigint) => c.waitForSlotAfter(s)),
    // The price too (second review, 11 Dec 2026): one 429 must not cost the turn. Past the budget its error reaches the
    // loop, which goes on without a price that turn as before.
    readReserves: steady("readReserves", (mint: PublicKey, venue: Venue) => c.readReserves(mint, venue)),
    readReference: steady("readReference", (k: PublicKey) => c.readReference(k)),
    getSignatureStatus: steady("getSignatureStatus", (s: string) => c.getSignatureStatus(s)),
    getTransactionLogs: steady("getTransactionLogs", (s: string) => c.getTransactionLogs(s)),
    ...(c.getSignatureSeen ? { getSignatureSeen: steady("getSignatureSeen", (s: string) => c.getSignatureSeen!(s)) } : {}),
    ...(c.getSignatureState ? { getSignatureState: steady("getSignatureState", (s: string) => c.getSignatureState!(s)) } : {}),
    ...(c.getConfirmedHeight ? { getConfirmedHeight: steady("getConfirmedHeight", () => c.getConfirmedHeight!()) } : {}),
  };
}

/**
 * One read tried again as the run's chain reads are (`steadyChain`): every `PASS_LAG_WAIT_MS`, at most `READ_RETRIES`
 * more times and within `READ_RETRY_BUDGET_MS` of `clock`, stopping at the next try once `cancel` is pressed. For the
 * reads before a run (the market, the rent, the token balance). Past them the read's error is thrown.
 */
export async function readWithRetry<T>(read: () => Promise<T>, o: { clock?: PassClock; cancel?: { readonly aborted: boolean }; limitMs?: number } = {}): Promise<T> {
  const clock = o.clock ?? defaultClock();
  const startedAt = clock.now();
  const cancelledAtStart = Boolean(o.cancel?.aborted);
  const stop = () => !cancelledAtStart && Boolean(o.cancel?.aborted);
  for (let attempt = 1; ; attempt++) {
    try {
      return await bounded(read, { clock, limitMs: o.limitMs ?? attemptLimit(clock.now() - startedAt), what: "a read before the buy", stop });
    } catch (e) {
      if (e instanceof CallStopped || attempt > READ_RETRIES || clock.now() - startedAt + PASS_LAG_WAIT_MS > READ_RETRY_BUDGET_MS || stop()) throw e;
      await clock.sleep(PASS_LAG_WAIT_MS);
      if (stop()) throw e;
    }
  }
}

/** Runs one direct buy from signing to a fill, expiry or a confirmed cancel. See the module notes. */
export async function runDirectBuy(p: DirectRunParams): Promise<DirectRunResult> {
  const { transport, relayer } = p;
  const log: DirectLogEntry[] = [];
  let released = 0;
  const note = (e: Omit<DirectLogEntry, "released">) => {
    const full: DirectLogEntry = { ...e, released };
    log.push(full);
    p.onLog?.(full);
  };
  const clock: PassClock = p.clock ?? defaultClock();
  /** The newest slot known, for the log line of a failed read. */
  let logSlot = 0n;
  /** When (`clock` ms) `logSlot` was last set: a retry estimates the slot now from the two. */
  let logSlotAt = clock.now();
  /** valid_until_slot once it is known: the pause's status read is not retried into the order's last `PASS_PAUSE_STOP_SLOTS` slots. */
  let retryUntil: bigint | undefined;
  /** The pause's status read is in flight (`pause`). */
  let probing = false;
  /** The slot now, estimated from the newest slot known and the time since it was read. */
  const slotEstimate = () => logSlot + BigInt(Math.floor(Math.max(0, clock.now() - logSlotAt) / PASS_SLOT_MS));
  /** The order's last slots, where the loop makes its last tries without a pause. */
  const inLastSlots = () => retryUntil !== undefined && slotEstimate() >= retryUntil - PASS_PAUSE_STOP_SLOTS;
  /**
   * A Cancel pressed while a read hangs leaves that read (the next pass starts with the cancel). Off once the run only
   * reports (a landing's details, the last looks after expiry): those reads go on, a cancel changes nothing there.
   */
  let cancelStops = true;
  /** Failed reads tried again so far (a status read that needed more than one try is followed by a fresh price read). */
  const readTries = { count: 0 };
  const chain = steadyChain(p.chain, clock, {
    onFail: (method, e, attempt) =>
      note({ slot: logSlot, action: "wait", reason: `a chain read failed (${method}): ${describeErr(e)}; reading again (${attempt} of ${READ_RETRIES})` }),
    cancelled: () => Boolean(p.cancel?.aborted),
    tries: readTries,
    // A Cancel pressed while the read is being retried: stop at the next try. The pause's status read also stops
    // once the order's last slots begin (the pause then ends, and the loop makes its last tries).
    stop: (cancelledAtStart) => (cancelStops && !cancelledAtStart && Boolean(p.cancel?.aborted)) || (probing && inLastSlots()),
  });

  // (a) the one-time key, to the caller before anything else.
  const refKey = p.refKey ?? Keypair.generate();
  p.onRefKey?.(refKey);

  // (b) the buy.
  const signSlot = await chain.getSlot();
  logSlot = signSlot;
  logSlotAt = clock.now();
  /** The confirmed block height and its slot, as last read (chains with `getConfirmedHeight`). */
  let heightRead = chain.getConfirmedHeight ? await chain.getConfirmedHeight() : undefined;
  const blockHeight = heightRead ? heightRead.height : await chain.getBlockHeight();
  const { blockhash, lastValidBlockHeight } = await chain.getLatestBlockhash();
  const validUntilSlot = chooseValidUntil({
    signSlot,
    lifetimeSlots: (p.lifetimeSlots ?? 100n) + (p.approvalAllowanceSlots ?? 0n),
    blockHeight,
    lastValidBlockHeight,
  });
  retryUntil = validUntilSlot;
  const args: DirectBuyArgs = {
    venue: p.venue,
    amount: p.amount,
    expectedTokensSeen: p.seen.expectedTokens,
    seenQuoteReserve: p.seen.quoteReserve,
    seenBaseReserve: p.seen.baseReserve,
    capBps: p.ladder.capBps,
    rungsBps: [...p.ladder.rungsBps],
    signSlot,
    validUntilSlot,
    refKey: refKey.publicKey,
    feeBps: DIRECT_FEE_BPS,
  };
  const built = buildDirectBuyTransaction({
    user: p.user.publicKey,
    mint: p.mint,
    tokenProgram: p.tokenProgram,
    args,
    buybackRecipient: p.buybackRecipient,
    pool: p.pool,
    tokenAccountRent: p.tokenAccountRent,
    computeUnitLimit: p.computeUnitLimit ?? cuLimitFor(p.venue),
    computeUnitPriceMicroLamports: p.computeUnitPriceMicroLamports ?? DEFAULT_CU_PRICE,
    jitoTip: p.tip,
    recentBlockhash: blockhash,
  });
  const message = Uint8Array.from(built.serializeMessage());
  const result: DirectRunResult = {
    outcome: "refused",
    refKey,
    mode: "no-record",
    record: {},
    signSlot,
    validUntilSlot,
    lastValidBlockHeight,
    args,
    highestLevelReleased: 0,
    reason: "",
    log,
  };
  const finish = (outcome: DirectOutcome, reason: string): DirectRunResult => {
    result.outcome = outcome;
    result.reason = reason;
    result.highestLevelReleased = released;
    return result;
  };

  /** `height` null: the blockhash cannot have expired yet (`heightFor`). */
  const expiry = (slot: bigint, height: bigint | null): string | null => {
    if (slot > validUntilSlot) return `slot ${slot} is past valid_until_slot ${validUntilSlot}`;
    if (height !== null && height > lastValidBlockHeight) return `the blockhash expired (block height ${height} > ${lastValidBlockHeight})`;
    return null;
  };

  /**
   * The confirmed block height for an expiry check at (processed) `slot`, or null when it cannot
   * have passed lastValidBlockHeight yet. A slot holds at most one block, so the confirmed height
   * grows by at most one per slot: now it is at most the last read height plus the slots since
   * that read's own (confirmed) slot, and `slot` is at least the confirmed slot now. While that
   * bound is within lastValidBlockHeight nothing is read; from then on it is read every time.
   * The commitment is unchanged (confirmed). Without `getConfirmedHeight`: read every time.
   */
  const heightFor = async (slot: bigint): Promise<bigint | null> => {
    if (!chain.getConfirmedHeight) return chain.getBlockHeight();
    if (heightRead) {
      const since = slot > heightRead.slot ? slot - heightRead.slot : 0n;
      if (heightRead.height + since <= lastValidBlockHeight) return null;
    }
    heightRead = await chain.getConfirmedHeight();
    return heightRead.height;
  };

  // (c) one signature, checked: the built message, or the wallet's with only its fee settings changed.
  let signed: unknown;
  try {
    signed = await p.user.signTransaction(built);
  } catch (e) {
    const slot = await chain.getSlot();
    result.walletReturnedSlot = slot;
    note({ slot, action: "refused", reason: `the wallet did not sign: ${describeErr(e)}` });
    return finish("refused", "the wallet did not sign; nothing was sent");
  }
  const returnedSlot = await chain.getSlot();
  result.walletReturnedSlot = returnedSlot;
  logSlot = returnedSlot;
  logSlotAt = clock.now();
  const verdict = checkWalletSignedBuy({
    builtMessage: message,
    returned: signed,
    user: p.user.publicKey,
    maxPriorityFeeLamports: p.maxWalletPriorityFeeLamports,
  });
  if (!verdict.accepted) {
    try {
      if (signed instanceof Transaction) result.refusedMessageBase64 = base64Encode(Uint8Array.from(signed.serializeMessage()));
    } catch {
      // Not readable: the reason already says so.
    }
    note({ slot: returnedSlot, action: "refused", reason: `the wallet's transaction is refused: ${verdict.reason}` });
    return finish("refused", `the wallet's transaction is refused (${verdict.reason}); nothing was sent`);
  }
  const buy = verdict.tx;
  const approvalSlots = returnedSlot - signSlot;
  note({
    slot: returnedSlot,
    action: "signed",
    reason:
      `buy signed; the wallet returned at slot ${returnedSlot} after ${approvalSlots} slots of approval; ` +
      `${validUntilSlot - returnedSlot} slots left until valid_until_slot ${validUntilSlot} (block height limit ${lastValidBlockHeight})`,
  });
  if (verdict.changed) {
    const c = verdict.change;
    result.walletChange = c;
    const feeSame = c.before.unitLimit === c.after.unitLimit && c.before.unitPriceMicroLamports === c.after.unitPriceMicroLamports;
    if (verdict.guards.length === 0 || !feeSame) {
      note({
        slot: returnedSlot,
        action: "wallet-changed",
        reason:
          `the wallet changed ${verdict.guards.length === 0 ? "only " : ""}the fee settings: unit limit ${c.before.unitLimit ?? "not set"} -> ${c.after.unitLimit ?? "not set"}, ` +
          `unit price ${c.before.unitPriceMicroLamports ?? "not set"} -> ${c.after.unitPriceMicroLamports ?? "not set"} micro-lamports, ` +
          `priority fee ${c.priorityFeeLamportsBefore} -> ${c.priorityFeeLamportsAfter} lamports; the wallet's transaction is the one sent`,
      });
    }
    if (verdict.guards.length > 0) {
      const g = summarizeWalletGuards(verdict.guards, { wallet: p.user.publicKey, tokenAccount: associatedTokenAddress(p.user.publicKey, p.mint, p.tokenProgram) });
      result.walletGuards = g;
      const floors = [
        ...(g.minTokens !== undefined ? [`the user's token account must hold at least ${g.minTokens} tokens (raw units) after the buy`] : []),
        ...(g.minLamports !== undefined ? [`the user's wallet at least ${g.minLamports} lamports`] : []),
        ...(g.undecoded > 0 ? [`${g.undecoded} not read`] : []),
      ];
      note({
        slot: returnedSlot,
        action: "wallet-changed",
        reason:
          `the wallet added ${g.count} guard instruction${g.count === 1 ? "" : "s"} of its own (Lighthouse ${g.names.join(", ")}) after the buy` +
          `${floors.length ? `: ${floors.join("; ")}` : ""}; they can only make the buy fail; the wallet's transaction is the one sent`,
      });
    }
  }
  // The approval took the order's whole lifetime: the program would refuse the buy.
  const lateBy = expiry(returnedSlot, await heightFor(returnedSlot));
  if (lateBy) {
    const why = `the wallet returned at slot ${returnedSlot}, past valid_until_slot ${validUntilSlot}, after ${approvalSlots} slots of approval`;
    const reason = returnedSlot > validUntilSlot ? why : `the wallet returned at slot ${returnedSlot}: ${lateBy}`;
    note({ slot: returnedSlot, action: "not-bought", reason: `${reason}; nothing was sent` });
    return finish("not-bought", `${reason}; nothing was sent`);
  }
  const buySignature = base58Encode(Uint8Array.from(buy.signature!));
  result.buySignature = buySignature;

  /**
   * The record at level 0, as the sender follows it. "waiting": sent through the relayer and
   * not seen yet; "confirmed": seen on chain within `recordTimeoutSlots` (level raises
   * possible from then on); "failed": the relayer failed (never a level raise); "given-up":
   * not seen within `recordTimeoutSlots` (still used if it shows up, as the program uses it,
   * but no level raises).
   */
  let recordState: "waiting" | "confirmed" | "failed" | "given-up" = "waiting";
  /** A record (level 0..2) has been seen on chain at some point. */
  let recordSeen = false;

  /** A relayed transaction: signed by the ref_key here, co-signed by the relayer. */
  const relayed = (tx: Transaction) => {
    tx.partialSign(refKey);
    const msg = Uint8Array.from(tx.serializeMessage());
    return track(async () => {
      const out = await bounded(() => relayer.cosign(tx), { clock, limitMs: COSIGN_TIMEOUT_MS, what: "the relayer's co-sign" });
      if (!signedAsBuilt(out, msg)) throw new RelayerRefusal("the relayer returned a different or unsigned transaction");
      return out;
    });
  };
  /**
   * A send with its time limit (`SEND_TIMEOUT_MS`). Past it, or once a cancel is pressed while it hangs, it
   * counts as refused with "may have been sent": the caller treats it as possibly out, as any refusal.
   */
  const send = (what: string, call: () => Promise<SubmitResult>): Promise<SubmitResult> => {
    if (!clock.timer) return call();
    const cancelledAtStart = Boolean(p.cancel?.aborted);
    return bounded(call, { clock, limitMs: SEND_TIMEOUT_MS, what, stop: () => !cancelledAtStart && Boolean(p.cancel?.aborted) }).catch((e: unknown): SubmitResult => {
      if (e instanceof CallTimeout || e instanceof CallStopped) return { accepted: false, detail: `${describeErr(e)}; it may have been sent` };
      throw e;
    });
  };

  /**
   * A buy submission the transport refused, held for one status read: if the very next read
   * shows the buy landed, the refusal was of a duplicate (the block engine refuses the same
   * bytes again) and is dropped; otherwise it is logged then, with its own slot.
   */
  let heldRefusal: DirectLogEntry | null = null;
  const flushRefusal = (landedNow: boolean) => {
    if (heldRefusal && !landedNow) {
      log.push(heldRefusal);
      p.onLog?.(heldRefusal);
    }
    heldRefusal = null;
  };

  /** The record's slot on chain, read once more when the run ends without having seen it. */
  const readWrittenSlot = async () => {
    if (result.record.writtenSlot !== undefined) return;
    const rec = await chain.readReference(refKey.publicKey);
    if (rec && rec.level !== LEVEL_CANCELLED) result.record.writtenSlot = rec.slot;
  };

  // Ends a run on a landing.
  const landed = async (status: LandedStatus, slot: bigint): Promise<DirectRunResult> => {
    cancelStops = false;
    flushRefusal(true);
    if (status.err) {
      const failure = classifyFailure(status.err, (await chain.getTransactionLogs(buySignature)) ?? []);
      // The wallet's own guard (Lighthouse, after the buy) found the state after the buy short of its floor.
      const guard = failure.programId?.equals(LIGHTHOUSE.programId) ?? false;
      if (guard) result.walletGuardFailed = true;
      const why = `${guard ? "the wallet's own guard (Lighthouse) failed: " : ""}${describeFailure(failure)}`;
      note({ slot, action: "landed-failed", reason: `the buy landed in slot ${status.slot} and failed: ${why}` });
      return finish("not-bought", `the buy landed and failed: ${why}`);
    }
    let logs = await chain.getTransactionLogs(buySignature);
    for (let i = 0; i < 3 && !logs; i++) {
      slot = await chain.waitForSlotAfter(slot);
      logs = await chain.getTransactionLogs(buySignature);
    }
    const event = logs ? findEvent(logs, "DirectFilled") : undefined;
    if (event) {
      // What the chain used: a record's slot, or 0 for rung 0 against the seen price. The
      // seen price although a record was sent (landed after the buy, or still in flight) is
      // "fallback"; "no-record" only when none was ever sent and none is on chain.
      await readWrittenSlot();
      if (event.referenceSlot > 0n) result.mode = "record";
      else result.mode = result.record.sentSlot !== undefined || recordSeen || result.record.writtenSlot !== undefined ? "fallback" : "no-record";
      result.fill = {
        rungIndex: event.rungIndex,
        tokensBought: event.tokensBought,
        lamportsSpent: event.lamportsSpent,
        minTokensOut: event.minTokensOut,
        referenceSlot: event.referenceSlot,
        slot: event.slot,
      };
    }
    note({
      slot,
      action: "filled",
      level: event?.rungIndex,
      reason: event
        ? `bought ${event.tokensBought} tokens for ${event.lamportsSpent} lamports at rung ${event.rungIndex} in slot ${event.slot}`
        : `the buy landed in slot ${status.slot} (its event could not be read)`,
    });
    return finish("filled", event ? `filled at rung ${event.rungIndex}` : "filled");
  };

  /** What the buy returns at the last price read (`estimate`). */
  let lastTokensNow: bigint | undefined;
  /** A road refused the buy with an error that names Lighthouse (a simulation that failed in the wallet's guard). */
  let guardRefused = false;
  const noteGuardRefusal = (detail?: string) => {
    if (detail && (detail.includes("Lighthouse") || detail.includes(LIGHTHOUSE.programId.toBase58()))) guardRefused = true;
  };
  /**
   * At a "not bought" without a landing, with the wallet's guards accepted: whether they would have cancelled the buy
   * (`walletGuardWouldFail`), in words for the reason; null when that cannot be told.
   */
  const guardWouldFail = (): string | null => {
    const g = result.walletGuards;
    if (!g) return null;
    if (guardRefused) {
      result.walletGuardWouldFail = { source: "simulation" };
      return "the wallet's own guard (Lighthouse) would have cancelled the buy: the road's simulation failed in it";
    }
    if (g.minTokens === undefined || p.tokenBalanceBefore === undefined || lastTokensNow === undefined) return null;
    const need = g.minTokens - p.tokenBalanceBefore;
    if (need <= 0n || lastTokensNow >= need) return null;
    result.walletGuardWouldFail = { source: "price", requiredTokens: need };
    return `the wallet's own guard (Lighthouse) would have cancelled the buy: at the last price it returns about ${lastTokensNow} tokens, ${need} must arrive`;
  };

  /**
   * After expiry: a landing from the last valid slots can still show up. Looks once per slot
   * for `settleSlots` slots, then makes one last status check; only that decides "not bought".
   */
  const settle = async (slot: bigint, why: string): Promise<DirectRunResult> => {
    cancelStops = false;
    flushRefusal(false);
    note({ slot, action: "expired", reason: why });
    const settleSlots = p.settleSlots ?? DEFAULT_SETTLE_SLOTS;
    for (let i = 0; i < settleSlots; i++) {
      const status = await chain.getSignatureStatus(buySignature);
      if (status) return landed(status, slot);
      slot = await chain.waitForSlotAfter(slot);
    }
    const last = await chain.getSignatureStatus(buySignature);
    if (last) return landed(last, slot);
    const guard = guardWouldFail();
    const reason = guard ? `${why}; ${guard}` : why;
    note({ slot, action: "not-bought", reason });
    return finish("not-bought", reason);
  };

  /** Cancel: level 255 through the relayer; "cancelled" only once the chain shows it; a fill still counts. */
  // `statusRead`: the caller has just read the buy's status (none), so the first round skips it.
  const cancelPhase = async (slot: bigint, statusRead = false): Promise<DirectRunResult> => {
    flushRefusal(false);
    note({ slot, action: "cancel-requested", reason: "the caller cancelled; no more buy submissions" });
    let pending: { kind: "set-level" | "record"; t: Tracked<Transaction>; sent: boolean } | undefined;
    let skipStatus = statusRead;
    for (;;) {
      const status = skipStatus ? null : await chain.getSignatureStatus(buySignature);
      skipStatus = false;
      if (status) return landed(status, slot);
      const record = await chain.readReference(refKey.publicKey);
      if (record?.level === LEVEL_CANCELLED) {
        const last = await chain.getSignatureStatus(buySignature);
        if (last) return landed(last, slot);
        note({ slot, action: "cancelled", reason: `the record shows level 255 (written in slot ${record.levelSlot})` });
        return finish("cancelled", "cancelled: the record is at level 255");
      }
      const why = expiry(slot, await heightFor(slot));
      if (why) return settle(slot, `${why}; the cancel was not confirmed before that`);
      const kind = record ? "set-level" : "record";
      if (!pending || pending.kind !== kind || (pending.t.done && pending.t.error)) {
        if (pending?.t.error) note({ slot, action: "relayer-error", reason: `cancel: ${describeErr(pending.t.error)}` });
        const { blockhash: fresh } = await chain.getLatestBlockhash();
        const tx =
          kind === "set-level"
            ? buildSetLevelTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: LEVEL_CANCELLED, recentBlockhash: fresh, tip: p.relayedTip })
            : buildRecordTransaction({
                refKey: refKey.publicKey,
                payer: relayer.publicKey,
                mint: p.mint,
                venue: p.venue,
                initialLevel: LEVEL_CANCELLED,
                pool: p.pool,
                recentBlockhash: fresh,
                tip: p.relayedTip,
              });
        pending = { kind, t: relayed(tx), sent: false };
      }
      if (pending.t.done && pending.t.value) {
        const tx = pending.t.value;
        const r = await send("the cancel's send", () => transport.submitRelayed(tx));
        if (!pending.sent) {
          note({
            slot,
            action: "cancel-sent",
            level: LEVEL_CANCELLED,
            reason: `${kind === "set-level" ? "set_level(255)" : "record_reference at level 255"}${r.accepted ? "" : ` (refused: ${r.detail ?? "no detail"})`}`,
          });
        }
        pending.sent = true;
      }
      slot = await chain.waitForSlotAfter(slot);
    }
  };

  // (d) the record, at level 0: handed to the relayer now; the buy does not wait for it.
  let slot = returnedSlot;
  const recordTimeout = p.recordTimeoutSlots ?? DEFAULT_RECORD_TIMEOUT_SLOTS;
  const recordDeadline = slot + BigInt(recordTimeout);
  // Built once: a co-sign asked again is for these same bytes, so at most one record can land (one signature, and the
  // program's record account for the ref_key exists once).
  const recordTx = buildRecordTransaction({
    refKey: refKey.publicKey,
    payer: relayer.publicKey,
    mint: p.mint,
    venue: p.venue,
    initialLevel: 0,
    pool: p.pool,
    recentBlockhash: blockhash,
    tip: p.relayedTip,
  });
  let recordCosign = relayed(recordTx);
  /** Co-signs of the record asked so far, and the slot from which the next may be asked after a failure. */
  let recordAsks = 1;
  let recordAskAt: bigint | undefined;
  /** The slot of the last send of the co-signed record (undefined: never sent). */
  let recordLastSent: bigint | undefined;
  const resendEvery = BigInt(Math.max(0, Math.floor(p.relayedResendSlots ?? DEFAULT_RELAYED_RESEND_SLOTS)));
  const resendDue = (last: bigint | undefined, now: bigint) => last === undefined || (resendEvery > 0n && now - last >= resendEvery);

  // (e) once per slot until landed, expired or cancelled. Until the record is confirmed the
  // decision is made against the fallback (rung 0, seen price), exactly as the program
  // decides a buy that lands before a usable record.
  const estimate = p.estimateTokens ?? ((now: PriceReserves) => estimateTokensNow(args, now));
  /**
   * One co-signed set_level per level, built once: re-sent as the same bytes. `sentSlot`: its
   * last send on the relayed road (transports without `atomicPair` only).
   */
  const levelTxs = new Map<number, { t: Tracked<Transaction>; sentSlot?: bigint }>();
  /** Hands set_level(level) to the relayer. From this moment the level counts as open (released). */
  const handLevel = (level: number) => {
    const entry: { t: Tracked<Transaction>; sentSlot?: bigint } = { t: relayed(buildSetLevelTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: level, recentBlockhash: blockhash, tip: p.relayedTip })) };
    levelTxs.set(level, entry);
    // The ref_key-signed set_level has left the device: the relayer alone can now complete
    // and land it, whatever it answers. From now on this level counts as open.
    if (level > released) released = level;
    return entry;
  };
  const passInterval = Math.max(0, p.minPassIntervalMs ?? DEFAULT_MIN_PASS_INTERVAL_MS);
  /** When this pass's buy submission was accepted (`clock` ms), for the pause's one status read. */
  let submittedAt: number | undefined;
  /**
   * The buy alone. Its status is read first: a buy the chain already shows (any commitment) is
   * not submitted again. `statusFresh`: the slot's own status read (which showed none) is the
   * last thing awaited before this call, so it is that read. A refusal is held for the next
   * status read (`flushRefusal`).
   */
  const submitBuyAlone = async (e: Omit<DirectLogEntry, "released" | "action">, statusFresh: boolean) => {
    if (!statusFresh && chain.getSignatureSeen && (await chain.getSignatureSeen(buySignature))) {
      note({ ...e, action: "wait", reason: "the buy already has a status on chain (not yet confirmed): not submitted again" });
      return;
    }
    p.onBuySubmit?.();
    const r = await send("the buy's send", () => transport.submitBuy([buy]));
    if (!r.accepted) noteGuardRefusal(r.detail);
    if (r.accepted) {
      note({ ...e, action: "submit-buy" });
      submittedAt = clock.now();
    } else heldRefusal = { ...e, action: "transport-refused", released, reason: `buy refused: ${r.detail ?? "no detail"}` };
  };
  /** The buy's status from one read: `landed` (confirmed) and `seen` (any commitment). */
  const signatureState = async (): Promise<{ landed: LandedStatus | null; seen: boolean }> => {
    if (chain.getSignatureState) return chain.getSignatureState(buySignature);
    const status = await chain.getSignatureStatus(buySignature);
    if (status) return { landed: status, seen: true };
    return { landed: null, seen: chain.getSignatureSeen ? await chain.getSignatureSeen(buySignature) : false };
  };
  /** Marks a rejection as handled when the promise is awaited later (or never, after an earlier throw). */
  const later = <T>(promise: Promise<T>): Promise<T> => {
    promise.catch(() => undefined);
    return promise;
  };
  /**
   * The record as last read (confirmed). Once it shows a level at or above every level handed
   * out (`released`), it cannot change while the buy is valid: only the ref_key, which never
   * leaves this run, signs a set_level; the level only rises; every set_level it signed is at
   * most `released`; a cancel is written by this run's own `cancelPhase`, which reads the chain
   * itself; and the program lets nobody close a record before a buy it counts for has expired.
   * It is then not read again until a new level is handed.
   */
  let lastRecord: ReferenceRecord | null = null;
  let seenNoted = false;
  /** The last slot a pass was made for. */
  let passed = slot - 1n;
  /** This pass took its slot from the price read's own context (`PriceReserves.slot`). */
  let slotFromPrice = false;
  /**
   * Ends a pass. With the slot from the price read nothing is read here: the next pass's price
   * read tells the slot, and a pass whose price shows no new slot waits for one. Otherwise the
   * slot is read until it moves on (`waitForSlotAfter`).
   */
  const nextSlot = async () => {
    passed = slot;
    if (!slotFromPrice) slot = await chain.waitForSlotAfter(slot);
  };
  let passStart = clock.now();
  /** When (`clock` ms) the read that gave `slot` answered. */
  let slotReadAt = clock.now();
  /** The price reads have carried their slot (`PriceReserves.slot`). */
  let priceSlotMode = false;
  /** Price reads in a row whose slot already had its pass. */
  let staleSlotReads = 0;
  /**
   * Waits out the rest of `passInterval` from the start of this pass, and never into the last
   * `PASS_PAUSE_STOP_SLOTS` slots (the slot now is estimated from the price read's slot and the
   * time since, at `PASS_SLOT_MS`, rounded up). Slept in short steps: a pressed cancel ends the
   * pause at the next step, and the next pass starts with it. If this pass submitted the buy,
   * its status is read `PASS_PROBE_AFTER_SUBMIT_MS` after the submission: a landing ends the run
   * at once (returned); a buy the chain shows at a lower commitment gets its status read again
   * every `PASS_PROBE_SEEN_EVERY_MS` until it lands or the pause ends; no status, no more reads.
   * A failing status read throws, as in a pass. Nothing else is read.
   */
  const pause = async (): Promise<LandedStatus | null> => {
    const sinceRead = Math.max(0, clock.now() - slotReadAt);
    const slotNow = slot + BigInt(Math.ceil(sinceRead / PASS_SLOT_MS));
    const untilStop = Number(validUntilSlot - PASS_PAUSE_STOP_SLOTS - slotNow) * PASS_SLOT_MS;
    let left = Math.min(passInterval - (clock.now() - passStart), untilStop);
    // Time into the pause, counted by the steps slept (a clock that does not move still ends it).
    let at = clock.now();
    let probeAt = submittedAt === undefined ? Infinity : submittedAt + PASS_PROBE_AFTER_SUBMIT_MS;
    while (left > 0 && !p.cancel?.aborted) {
      if (at >= probeAt) {
        probeAt = Infinity;
        let st: { landed: LandedStatus | null; seen: boolean };
        probing = true;
        try {
          st = await signatureState();
        } catch (e) {
          // Retried into the order's last slots: the pause ends without it; the next pass reads the status again.
          if (inLastSlots() && !p.cancel?.aborted) return null;
          throw e;
        } finally {
          probing = false;
        }
        if (st.landed) return st.landed;
        at = clock.now() > at ? clock.now() : at;
        // Seen but not yet confirmed: read the status again shortly (only the status).
        if (st.seen) probeAt = at + PASS_PROBE_SEEN_EVERY_MS;
        left = Math.min(left, passInterval - (clock.now() - passStart));
        continue;
      }
      const step = Math.min(left, PASS_PAUSE_STEP_MS, Math.max(1, probeAt - at));
      await clock.sleep(step);
      left -= step;
      at += step;
    }
    return null;
  };
  // One pass per slot. The record, the price and (near expiry only) the block height are read
  // together; the slot is the price read's own (or, for a chain without it, the last slot read);
  // the buy's status is read once, AFTER the price, and serves every check of the slot: a
  // landing ends the run, and a buy the chain already shows at any commitment stops every
  // decision (the price would carry its own effect) and every submission.
  for (;;) {
    try {
      passStart = clock.now();
      submittedAt = undefined;
      logSlot = slot;
      logSlotAt = clock.now();
      if (p.cancel?.aborted) {
        const st = await signatureState();
        if (st.landed) return landed(st.landed, slot);
        flushRefusal(false);
        return cancelPhase(slot, true);
      }
      if (slot > validUntilSlot) {
        // A landing ends the run as a fill, not as an expiry.
        const st = await signatureState();
        if (st.landed) return landed(st.landed, slot);
        return settle(slot, expiry(slot, null)!);
      }
      const known: ReferenceRecord | null = lastRecord;
      const frozen = known !== null && known.level !== LEVEL_CANCELLED && known.level >= released;
      const recordRead: Promise<ReferenceRecord | null> = later(frozen ? Promise.resolve(known) : chain.readReference(refKey.publicKey));
      const heightRead = later(heightFor(slot));
      const priceRead = chain.readReserves(p.mint, p.venue).then(
        (reserves) => ({ reserves, error: undefined as unknown }),
        (error: unknown) => ({ reserves: undefined, error }),
      );
      const record: ReferenceRecord | null = await recordRead;
      let height = await heightRead;
      const price = await priceRead;
      slotFromPrice = price.reserves?.slot !== undefined;
      if (slotFromPrice) {
        priceSlotMode = true;
        const at = price.reserves!.slot!;
        if (at <= passed) {
          // This slot already had its pass: wait for the next one and read again. Twice in a row
          // means the node answering the price read is behind the one the slot read reaches: read
          // the buy's status (a landing is not missed while it catches up) and space the reads.
          if (++staleSlotReads > 1) {
            const st = await signatureState();
            if (st.landed) return landed(st.landed, slot);
            await clock.sleep(PASS_LAG_WAIT_MS);
          }
          slot = await chain.waitForSlotAfter(passed);
          continue;
        }
        staleSlotReads = 0;
        slot = at;
        slotReadAt = clock.now();
        logSlot = slot;
        logSlotAt = slotReadAt;
        // The bound above was for the slot before the reads; check it for this one.
        if (height === null) height = await heightFor(slot);
      } else if (priceSlotMode && !price.reserves) {
        // The price read failed, and with it the slot this pass would take from it: read the slot,
        // so the expiry, the record's deadline and the resend spacing use a fresh one.
        slot = await chain.getSlot();
        slotReadAt = clock.now();
        logSlot = slot;
        logSlotAt = slotReadAt;
        if (height === null) height = await heightFor(slot);
      }

      // The status, read after the price: a landing ends the run, and a refusal held from the
      // last slot is dropped if it was only a duplicate of the landed buy.
      const triesBefore = readTries.count;
      const st = await signatureState();
      if (st.landed) return landed(st.landed, slot);
      // The status needed more than one try: time passed since the price read, so the price is read again (next pass).
      if (readTries.count > triesBefore) {
        await nextSlot();
        continue;
      }
      flushRefusal(false);
      const why = expiry(slot, height);
      if (why) return settle(slot, why);

      // A buy the chain already shows (any commitment) has run: the reserves now carry its own
      // effect, so the price read above would be the price AFTER our buy and could look like it
      // needs a wider level. Nothing is decided, handed or sent until its status confirms; if the
      // status disappears again (a dropped block), the loop goes on as before.
      if (st.seen) {
        if (!seenNoted) note({ slot, action: "wait", reason: "the buy already has a status on chain (not yet confirmed): nothing is decided or sent until it confirms" });
        seenNoted = true;
        await nextSlot();
        continue;
      }
      seenNoted = false;
      lastRecord = record;

      // The record's progress; it never holds the buy back. Re-sent (same bytes) until seen.
      /** Something was awaited since the status read: a buy submission reads the status again. */
      let awaitedSinceStatus = false;
      if (recordState === "waiting" && recordCosign.done && recordCosign.error && record === null) {
        // The co-sign failed and the chain (read this pass) shows no record. A rule refusal is final. A failure of the
        // road (no answer, 5xx, 429, a time limit) is asked again for the same bytes, spaced, a bounded number of times,
        // within the record's deadline. (A record the chain does show is taken below, never asked for again.)
        const error = recordCosign.error;
        const again = !(error instanceof RelayerRefusal) && recordAsks <= RECORD_COSIGN_RETRIES && slot < recordDeadline;
        if (again && recordAskAt === undefined) {
          recordAskAt = slot + BigInt(RECORD_COSIGN_GAPS_SLOTS[recordAsks - 1]);
          note({ slot, action: "relayer-error", reason: `record: ${describeErr(error)}; asked again from slot ${recordAskAt} (${recordAsks} of ${RECORD_COSIGN_RETRIES})` });
        }
        if (again && slot >= recordAskAt!) {
          recordCosign = relayed(recordTx);
          recordAsks++;
          recordAskAt = undefined;
        } else if (!again) {
          recordState = "failed";
          const refused = error instanceof RelayerRefusal;
          note({ slot, action: "relayer-error", reason: `record: ${describeErr(error)}${refused ? " (refused by the relayer's rules: not asked again)" : ""}` });
          note({ slot, action: "no-record", reason: `the relayer ${refused ? "refused the record" : "failed"}: rung 0 against the seen price, no level raises` });
        }
      } else if (recordCosign.done && recordCosign.value && !recordSeen && (recordLastSent !== undefined || recordState === "waiting") && resendDue(recordLastSent, slot)) {
        const tx = recordCosign.value;
        const r = await send("the record's send", () => transport.submitRelayed(tx, { private: true }));
        awaitedSinceStatus = true;
        if (recordLastSent === undefined) {
          note({ slot, action: "record-sent", level: 0, reason: r.accepted ? "record_reference at level 0" : `record refused: ${r.detail ?? "no detail"}` });
          result.record.sentSlot = slot;
        }
        recordLastSent = slot;
      }
      if (record && record.level !== LEVEL_CANCELLED && !recordSeen) {
        recordSeen = true;
        result.record.confirmedSlot = slot;
        result.record.writtenSlot = record.slot;
        if (recordState === "waiting") {
          recordState = "confirmed";
          result.mode = "record";
          note({ slot, action: "record-confirmed", level: record.level, reason: `record written in slot ${record.slot}; level raises possible from now on` });
        } else {
          result.mode = "record";
          note({
            slot,
            action: "record-confirmed",
            level: record.level,
            reason: `record written in slot ${record.slot}, after the sender stopped expecting it (${recordState === "failed" ? "the relayer failed" : `no record within ${recordTimeout} slots`}): used as the program uses it, no level raises`,
          });
        }
      }
      if (recordState === "waiting" && slot >= recordDeadline) {
        recordState = "given-up";
        note({ slot, action: "no-record", reason: `no record within ${recordTimeout} slots: rung 0 against the seen price unless it still shows up, no level raises` });
      }
      const reference = programReference(record, { mint: p.mint, venue: p.venue, signSlot }, slot);
      if (reference.kind === "cancelled") return cancelPhase(slot);
      let tokensNow: bigint;
      try {
        if (!price.reserves) throw price.error;
        tokensNow = estimate(price.reserves);
        lastTokensNow = tokensNow;
      } catch (e) {
        note({ slot, action: "wait", reference: reference.kind, reason: `price could not be read: ${describeErr(e)}` });
        await nextSlot();
        continue;
      }
      // The status above was read AFTER the price: a buy that landed before the reserve read was
      // seen there, so no level is raised from a price the buy moved itself.
      const d = decideLevel({ args, reference, tokensNow, mayRaise: recordState === "confirmed" && reference.kind === "record" });
      const base = { slot, reference: reference.kind, tokensNow, limit: d.limit };

      if (d.action === "buy") {
        await submitBuyAlone({ ...base, level: d.level, reason: `inside level ${d.level}` }, !awaitedSinceStatus);
      } else if (d.action === "raise" && !transport.atomicPair) {
        // No atomic pair (Jito): set_level goes ALONE on the relayed road; the buy goes alone,
        // every slot, and fills at the raised level only once the chain shows it (the decision
        // above reads the chain's record). While a raise is in flight:
        //  - a level already handed is never handed again (re-sent as the same bytes, spaced);
        //  - a set_level at or above the level the price needs is enough (the program takes any
        //    higher level): if 2 is in flight and the price needs 1, nothing new is handed;
        //  - a higher level is handed only when the price needs it; a price that needs 2 at once
        //    gets one set_level(2), never 1 first.
        let target = -1;
        for (const level of levelTxs.keys()) if (level >= d.level && level > target) target = level;
        const entry = target >= 0 ? levelTxs.get(target)! : handLevel(d.level);
        if (target < 0) target = d.level;
        let state = "relayer co-signing";
        if (entry.t.done && entry.t.value) {
          state = "in flight";
          if (resendDue(entry.sentSlot, slot)) {
            const tx = entry.t.value;
            const r = await send("the raise's send", () => transport.submitRelayed(tx, { private: true }));
            awaitedSinceStatus = true;
            if (entry.sentSlot === undefined) {
              note({
                ...base,
                action: "level-sent",
                level: target,
                reason: `set_level(${target}) alone on the relayed road: the price needs level ${d.level} (open: ${d.from})${r.accepted ? "" : `; refused: ${r.detail ?? "no detail"}`}`,
              });
            }
            entry.sentSlot = slot;
          }
        } else if (entry.t.done) {
          note({ ...base, action: "relayer-error", level: target, reason: `set_level(${target}): ${describeErr(entry.t.error)}` });
          levelTxs.delete(target);
          state = "refused by the relayer";
        }
        await submitBuyAlone({
          ...base,
          level: d.level,
          reason: `the price needs level ${d.level} (open: ${d.from}); set_level(${target}) ${state}: the buy fills at it only once the chain shows it`,
        }, !awaitedSinceStatus);
      } else if (d.action === "raise") {
        let entry = levelTxs.get(d.level);
        if (!entry) entry = handLevel(d.level);
        const t = entry.t;
        if (t.done && t.value) {
          p.onBuySubmit?.();
          const pair = [t.value, buy];
          const r = await send("the pair's send", () => transport.submitBuy(pair));
          if (!r.accepted) noteGuardRefusal(r.detail);
          note({
            ...base,
            action: r.accepted ? "submit-bundle" : "transport-refused",
            level: d.level,
            reason: r.accepted ? `the price needs level ${d.level} (open: ${d.from})` : `bundle refused: ${r.detail ?? "no detail"}`,
          });
        } else if (t.done) {
          note({ ...base, action: "relayer-error", level: d.level, reason: `set_level(${d.level}): ${describeErr(t.error)}` });
          levelTxs.delete(d.level);
        } else {
          note({ ...base, action: "wait", level: d.level, reason: `waiting for the relayer to co-sign set_level(${d.level})` });
        }
      } else {
        note({ ...base, action: "wait", reason: d.reason });
      }
      // Pause before the next pass only when nothing is due: never while a raise is decided or in
      // flight (released above the level the chain shows), nor before the record's first send, nor
      // in the last slots of the order. A
      // buy the chain shows and a cancel never get here (handled above, without a pause).
      const raiseDue = d.action === "raise" || released > (lastRecord?.level ?? 0);
      // The record goes out at the first pass after the relayer co-signs it: no pause before that.
      const recordDue = recordState === "waiting" && recordLastSent === undefined;
      if (slotFromPrice && !raiseDue && !recordDue && validUntilSlot - slot > PASS_PAUSE_STOP_SLOTS) {
        const fill = await pause();
        if (fill) return landed(fill, slot);
      }
      submittedAt = undefined;
      await nextSlot();
    } catch (e) {
      // A read or send left waiting because Cancel was pressed while it hung: the next pass starts with the cancel.
      if (e instanceof CallStopped && p.cancel?.aborted) continue;
      throw e;
    }
  }
}

// --- implementations ----------------------------------------------------------------------------

/** A wallet backed by a local keypair (tests, devnet scripts). */
export function keypairSigner(keypair: Keypair): Signer {
  return {
    publicKey: keypair.publicKey,
    signTransaction: async (tx: Transaction) => {
      tx.partialSign(keypair);
      return tx;
    },
  };
}

/** A relayer backed by a local keypair that pays the fees (tests, devnet). */
export function keypairRelayer(keypair: Keypair): Relayer {
  return {
    publicKey: keypair.publicKey,
    cosign: async (tx: Transaction) => {
      if (!tx.feePayer?.equals(keypair.publicKey)) throw new Error("the relayer is not this transaction's fee payer");
      tx.partialSign(keypair);
      return tx;
    },
  };
}

const serialize = (tx: Transaction) => Uint8Array.from(tx.serialize());

async function blockEngine(fetchFn: FetchLike, url: string, method: string, params: unknown[]): Promise<SubmitResult> {
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!response.ok) return { accepted: false, detail: `HTTP ${response.status}` };
    const answer = (await response.json()) as { error?: { message?: unknown } };
    if (answer.error) return { accepted: false, detail: String(answer.error.message ?? JSON.stringify(answer.error)) };
    return { accepted: true };
  } catch (e) {
    return { accepted: false, detail: describeErr(e) };
  }
}

/** True when the transaction's last instruction is a System transfer: the tip a bundle needs. */
function endsWithTransfer(tx: Transaction): boolean {
  const last = tx.instructions[tx.instructions.length - 1];
  if (!last || !last.programId.equals(SystemProgram.programId)) return false;
  const d = Uint8Array.from(last.data);
  return d.length === 12 && d[0] === 2 && d[1] === 0 && d[2] === 0 && d[3] === 0;
}

/**
 * Jito-style block engine (docs.jito.wtf, low-latency send).
 * - The buy goes ALONE as `sendTransaction` with `bundleOnly=true` (a bundle of one: if it
 *   would fail, it is not included). It carries the tip and jitodontfront, so it may only ever
 *   be at index 0 of a bundle: a pair is refused here (`atomicPair: false`), and the sender
 *   sends a raise's set_level through `submitRelayed` instead.
 * - A relayed transaction asked for as `private` (the record, a raise's set_level) goes ONLY to
 *   the block engine, as a bundle of one; it needs the relayer's own tip (`relayedTip`) for
 *   that, and without one it is not sent. Any other relayed transaction (a cancel) goes through
 *   `sendRelayed` (e.g. an RPC's sendRawTransaction) AND, when it ends with a tip, also to the
 *   block engine as a bundle of one: the same bytes on both roads, at most one can land;
 *   accepted when either road accepted it.
 * Written against an injected `fetch`; not exercised against the network here.
 */
export function bundleTransport(options: { url: string; fetch: FetchLike; sendRelayed: (raw: Uint8Array) => Promise<string> }): Transport {
  const base = options.url.replace(/\/+$/, "");
  const bundleOfOne = (raw: Uint8Array) =>
    blockEngine(options.fetch, `${base}/api/v1/transactions?bundleOnly=true`, "sendTransaction", [base64Encode(raw), { encoding: "base64" }]);
  return {
    name: "bundle",
    atomicPair: false,
    submitBuy: async (txs) => {
      if (txs.length !== 1) return { accepted: false, detail: "the buy goes alone: Jito refuses a bundle whose jitodontfront buy is not at index 0" };
      return bundleOfOne(serialize(txs[0]));
    },
    submitRelayed: async (tx, o) => {
      const raw = serialize(tx);
      if (o?.private) {
        // The block engine only: an RPC send would show the transaction before it lands.
        if (!endsWithTransfer(tx)) return { accepted: false, detail: "a private relayed transaction needs the relayer's tip to go as a bundle; not sent" };
        return bundleOfOne(raw);
      }
      const viaRpc = options.sendRelayed(raw).then(
        (): SubmitResult => ({ accepted: true }),
        (e): SubmitResult => ({ accepted: false, detail: describeErr(e) }),
      );
      if (!endsWithTransfer(tx)) return viaRpc;
      const [jito, rpc] = await Promise.all([bundleOfOne(raw), viaRpc]);
      if (jito.accepted || rpc.accepted) return { accepted: true };
      return { accepted: false, detail: `block engine: ${jito.detail ?? "refused"}; rpc: ${rpc.detail ?? "refused"}` };
    },
  };
}

/**
 * Devnet and local validators: simulate first, send only when the simulation
 * succeeds. This APPROXIMATES "a failing transaction does not land": the chain
 * can move between the simulation and the landing, so a buy can still land
 * and fail (burning its signature); and it is not private (the transaction is
 * public as soon as it is sent). A pair [set_level, buy] is NOT atomic here:
 * set_level is sent and confirmed first, then the buy is simulated, so the
 * level can rise without a fill. It therefore reports `atomicPair: false`, and
 * the sender raises through `submitRelayed` (set_level alone) as on Jito; a pair
 * handed to it directly is still handled as before. Never use it on mainnet.
 */
export function preflightTransport(deps: {
  simulate: (tx: Transaction) => Promise<{ err: unknown; logs: string[] }>;
  send: (raw: Uint8Array) => Promise<string>;
  confirm: (signature: string) => Promise<boolean>;
}): Transport {
  const checkedSend = async (tx: Transaction): Promise<SubmitResult & { signature?: string; already?: boolean }> => {
    try {
      const sim = await deps.simulate(tx);
      // The same bytes are submitted again each slot until their status is seen: a
      // transaction the chain already processed is on its way, not refused.
      if (sim.err === "AlreadyProcessed") return { accepted: true, detail: "already processed", already: true };
      if (sim.err) return { accepted: false, detail: `simulation failed: ${describeFailure(classifyFailure(sim.err, sim.logs))}` };
      return { accepted: true, signature: await deps.send(serialize(tx)) };
    } catch (e) {
      return { accepted: false, detail: describeErr(e) };
    }
  };
  return {
    name: "preflight",
    atomicPair: false,
    submitBuy: async (txs) => {
      if (txs.length === 1) return checkedSend(txs[0]);
      if (txs.length !== 2) return { accepted: false, detail: "a submission is [buy] or [set_level, buy]" };
      const level = await checkedSend(txs[0]);
      if (level.already) return checkedSend(txs[1]);
      if (!level.accepted || !level.signature) return level;
      if (!(await deps.confirm(level.signature))) return { accepted: false, detail: "set_level was not confirmed" };
      return checkedSend(txs[1]);
    },
    submitRelayed: (tx) => checkedSend(tx),
  };
}

// --- web3.js adapters ---------------------------------------------------------------------------

// Present in every JavaScript runtime this module targets.
declare function setTimeout(callback: () => void, ms: number): unknown;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** `Date.now` and `setTimeout`, with the timer that bounds the reads and sends. */
const defaultClock = (): PassClock => ({ now: () => Date.now(), sleep, timer: sleep });

/** A `Chain` over a web3.js connection. `pool` is needed to read a PumpSwap price. */
export function connectionChain(connection: Connection, options: { pool?: PoolAccounts; pollMs?: number } = {}): Chain {
  const pollMs = options.pollMs ?? 100;
  return {
    getSlot: async () => BigInt(await connection.getSlot("processed")),
    getBlockHeight: async () => BigInt(await connection.getBlockHeight("confirmed")),
    getLatestBlockhash: async () => {
      const b = await connection.getLatestBlockhash("confirmed");
      return { blockhash: b.blockhash, lastValidBlockHeight: BigInt(b.lastValidBlockHeight) };
    },
    waitForSlotAfter: async (after) => {
      // At most about READ_ATTEMPT_TIMEOUT_MS of polls: a wait the sender has left (its time limit) does not poll on.
      const polls = Math.max(1, Math.ceil(READ_ATTEMPT_TIMEOUT_MS / Math.max(pollMs, 100)));
      for (let i = 0; ; i++) {
        const s = BigInt(await connection.getSlot("processed"));
        if (s > after) return s;
        if (i + 1 >= polls) throw new Error(`the slot did not move past slot ${after} in ${polls} reads`);
        await sleep(pollMs);
      }
    },
    readReserves: async (mint, venue) => {
      // The same reads as before, with their context: its slot is the processed slot the
      // reserves are from (what `getSlot("processed")` would have answered), so the buy loop
      // needs no separate slot read.
      if (venue === "Curve") {
        const { context, value: info } = await connection.getAccountInfoAndContext(bondingCurvePda(mint), "processed");
        if (!info) throw new Error("bonding curve not found");
        const c = decodeBondingCurve(info.data);
        return { quoteReserve: c.virtualQuoteReserves, baseReserve: c.virtualTokenReserves, slot: BigInt(context.slot) };
      }
      const pool = options.pool;
      if (!pool) throw new Error("a PumpSwap price needs the pool's accounts");
      const { context, value } = await connection.getMultipleAccountsInfoAndContext([pool.address, pool.baseTokenAccount, pool.quoteTokenAccount], "processed");
      const [poolInfo, base, quote] = value;
      if (!poolInfo || !base || !quote) throw new Error("pool accounts not found");
      const r = poolReserves(decodePool(poolInfo.data), tokenAccountAmount(base.data), tokenAccountAmount(quote.data));
      return { quoteReserve: r.virtualQuoteReserves, baseReserve: r.virtualTokenReserves, slot: BigInt(context.slot) };
    },
    readReference: async (refKey) => {
      const info = await connection.getAccountInfo(referencePda(refKey), "confirmed");
      if (!info || !info.owner.equals(RUNG_PROGRAM_ID)) return null;
      try {
        return decodeReferenceRecord(info.data);
      } catch {
        return null;
      }
    },
    getSignatureStatus: async (signature) => {
      const s = (await connection.getSignatureStatuses([signature])).value[0];
      if (!s || (s.confirmationStatus !== "confirmed" && s.confirmationStatus !== "finalized")) return null;
      return { slot: BigInt(s.slot), err: s.err ?? null };
    },
    getSignatureSeen: async (signature) => Boolean((await connection.getSignatureStatuses([signature])).value[0]),
    getSignatureState: async (signature) => {
      const s = (await connection.getSignatureStatuses([signature])).value[0];
      const landed = s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") ? { slot: BigInt(s.slot), err: s.err ?? null } : null;
      return { landed, seen: Boolean(s) };
    },
    // getEpochInfo answers from one bank: its slot and its block height belong together.
    getConfirmedHeight: async () => {
      const e = await connection.getEpochInfo("confirmed");
      if (e.blockHeight === undefined || e.blockHeight === null) throw new Error("the RPC returned no block height");
      return { slot: BigInt(e.absoluteSlot), height: BigInt(e.blockHeight) };
    },
    getTransactionLogs: async (signature) => {
      const tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      return tx?.meta?.logMessages ?? null;
    },
  };
}

/** The dependencies of `preflightTransport` over a web3.js connection. */
export function connectionPreflight(connection: Connection, options: { confirmTries?: number; pollMs?: number } = {}) {
  return {
    simulate: async (tx: Transaction) => {
      const r = await connection.simulateTransaction(VersionedTransaction.deserialize(serialize(tx)), { sigVerify: true, commitment: "processed" });
      return { err: r.value.err, logs: r.value.logs ?? [] };
    },
    send: (raw: Uint8Array) => connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }),
    confirm: async (signature: string) => {
      for (let i = 0; i < (options.confirmTries ?? 40); i++) {
        const s = (await connection.getSignatureStatuses([signature])).value[0];
        if (s?.err) return false;
        if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return true;
        await sleep(options.pollMs ?? 250);
      }
      return false;
    },
  };
}
