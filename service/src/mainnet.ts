// Mainnet's rules, and the shared ones for closing records. Pure apart from the Jito forwarder,
// which gets `fetch` and the state injected.
//
//  - caps: the amount (MAX_AMOUNT_LAMPORTS, default 10 SOL) and the Jito tip (1,000..100,000 lamports).
//  - rate limits: sliding windows (co-signs: 6 per minute and 60 per hour), kept in the state.
//  - the Jito route: four JSON-RPC methods only, each to its block-engine path on the configured
//    region(s) only, one request per second per region (Jito's limit without an API key), and a
//    buy bundle never takes the last free region (it is kept for a relayed bundle of the same
//    slot); `checkBundle` opens a sendBundle and refuses it unless it is ONE transaction: the
//    user's buy within the caps, or a relayed transaction (co-sign rules, fully signed) carrying
//    the relayer's own tip. Never a pair: Jito refuses a bundle whose jitodontfront buy is not at
//    index 0.
//  - the relayer's tip: RELAYER_TIP_MAX_LAMPORTS (default 5,000) caps it; the page's field takes
//    1,000 (default) .. min(that cap, 5,000).
//  - closing records: which of the relayer's records have outlived REFERENCE_LIFETIME_SLOTS, and
//    the close_reference transactions (the co-sign rules decide them like any other).

import {
  COMPUTE_BUDGET_PROGRAM_ID,
  DIRECT_IX,
  JITO_HOSTS,
  JITO_MIN_TIP_LAMPORTS,
  LIGHTHOUSE,
  MAX_WALLET_GUARDS,
  PublicKey,
  REFERENCE_LIFETIME_SLOTS,
  RUNG_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  Transaction,
  VersionedTransaction,
  base64Decode,
  buildCloseReferenceTransaction,
  decodeReferenceRecord,
  guardInstructionProblem,
} from "@rung/client";
import {
  RELAYER_TIP_DEFAULT_LAMPORTS,
  RELAYER_TIP_PAGE_MAX_LAMPORTS,
  TIP_HARD_MAX_LAMPORTS,
  TIP_MIN_LAMPORTS,
  checkAmountLamports,
  parseRelayerTip,
  parseTip,
} from "@rung/client/web";

import { DEFAULT_RELAYER_TIP_MAX_LAMPORTS, checkCosign } from "./cosign-rules.ts";
import { type FetchFn, type Forwarded, TIMED_OUT, type Timer, withDeadline } from "./rpc.ts";
import { type ServiceState, exclusive, memoryState } from "./state.ts";

export { RELAYER_TIP_DEFAULT_LAMPORTS, RELAYER_TIP_PAGE_MAX_LAMPORTS, TIP_HARD_MAX_LAMPORTS, TIP_MIN_LAMPORTS, checkAmountLamports, parseRelayerTip, parseTip };

/** 10 SOL: the most one buy may spend unless MAX_AMOUNT_LAMPORTS says otherwise (the owner's decision, 11 Dec 2026). */
export const DEFAULT_MAX_AMOUNT_LAMPORTS = 10_000_000_000n;
/** MAX_AMOUNT_LAMPORTS may not go above 10 SOL. */
const MAX_AMOUNT_CEILING = 10_000_000_000n;
/** Co-signs for the whole backend (one state). */
export const COSIGN_LIMITS = [
  { windowMs: 60_000, max: 6 },
  { windowMs: 3_600_000, max: 60 },
];
/** Relayed sends (record, cancel; the library re-sends a cancel once per slot until it shows). */
export const RELAY_LIMITS = [
  { windowMs: 1_000, max: 5 },
  { windowMs: 60_000, max: 120 },
];
export const CLOSE_LIMITS = [{ windowMs: 60_000, max: 3 }];
/**
 * Requests through the public RPC proxy, for the whole backend. One buy polls about ten reads a
 * second while it is being sent, so this leaves room for a few buyers at once and no more.
 */
export const RPC_LIMITS = [{ windowMs: 60_000, max: 3_000 }];
/** Fees the relayer needs on top of one record's rent: a few transactions with a priority fee. */
export const RELAYER_FEE_RESERVE_LAMPORTS = 50_000n;
/** At most this many records are closed per call (3 per transaction). */
export const MAX_CLOSE_PER_REQUEST = 9;

// --- caps -------------------------------------------------------------------------------------------

export function maxAmountFrom(text: string | undefined, name = "MAX_AMOUNT_LAMPORTS"): bigint {
  if (text === undefined || text === "") return DEFAULT_MAX_AMOUNT_LAMPORTS;
  const t = String(text).trim();
  if (!/^\d+$/.test(t)) throw new Error(`${name} must be a whole number of lamports`);
  const n = BigInt(t);
  if (n < 1n || n > MAX_AMOUNT_CEILING) throw new Error(`${name} must be 1..${MAX_AMOUNT_CEILING}`);
  return n;
}

/** RELAYER_TIP_MAX_LAMPORTS: the co-sign rules' cap on the relayer's tip. Default 5,000; 1,000..100,000. */
export function relayerTipMaxFrom(text: string | undefined, name = "RELAYER_TIP_MAX_LAMPORTS"): bigint {
  if (text === undefined || text === "") return DEFAULT_RELAYER_TIP_MAX_LAMPORTS;
  const t = String(text).trim();
  if (!/^\d+$/.test(t)) throw new Error(`${name} must be a whole number of lamports`);
  const n = BigInt(t);
  if (n < JITO_MIN_TIP_LAMPORTS || n > TIP_HARD_MAX_LAMPORTS) throw new Error(`${name} must be ${JITO_MIN_TIP_LAMPORTS}..${TIP_HARD_MAX_LAMPORTS}`);
  return n;
}

/** A rate-limit variable: "max/seconds" pairs separated by commas, e.g. "6/60,60/3600". */
export function rateWindowsFrom(text: string | undefined, fallback: { windowMs: number; max: number }[], name: string) {
  if (text === undefined || text.trim() === "") return fallback;
  return text.split(",").map((part) => {
    const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(part);
    if (!m || Number(m[1]) < 1 || Number(m[2]) < 1) throw new Error(`${name} must be "max/seconds" pairs separated by commas, e.g. 6/60,60/3600`);
    return { max: Number(m[1]), windowMs: Number(m[2]) * 1000 };
  });
}

// --- the Jito route ---------------------------------------------------------------------------------

/** The only methods forwarded to the block engine, each to its own path. */
export const JITO_METHODS = new Map([
  ["sendBundle", "/api/v1/bundles"],
  ["getBundleStatuses", "/api/v1/getBundleStatuses"],
  ["getInflightBundleStatuses", "/api/v1/getInflightBundleStatuses"],
  ["getTipAccounts", "/api/v1/getTipAccounts"],
]);
const MAX_BUNDLE = 5;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** JITO_REGION: unset or "all": the four regions in turn (as the older flow sends); or one of them. */
export function jitoHostsFor(region: string | undefined, name = "JITO_REGION"): string[] {
  if (region === undefined || region === "" || region === "all") return [...JITO_HOSTS];
  const host = JITO_HOSTS.find((h) => h === `${region}.mainnet.block-engine.jito.wtf`);
  if (!host) throw new Error(`${name} must be all or one of ${JITO_HOSTS.map((h) => h.split(".")[0]).join(", ")}`);
  return [host];
}

/** One JSON-RPC request (no batch) of an allowed method with the shape the library sends. */
export function checkJitoRequest(body: any): { ok: true } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!body || typeof body !== "object" || Array.isArray(body)) return no("one JSON-RPC 2.0 request, no batch");
  if (body.jsonrpc !== "2.0" || typeof body.method !== "string") return no("not a JSON-RPC 2.0 request");
  if (!JITO_METHODS.has(body.method)) return no(`method ${body.method} is not forwarded to Jito by this server`);
  const params = body.params ?? [];
  if (!Array.isArray(params)) return no("params must be an array");
  if (body.method === "getTipAccounts") return params.length === 0 ? { ok: true } : no("getTipAccounts takes no params");
  const list = params[0];
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_BUNDLE || !list.every((s) => typeof s === "string" && s.length > 0 && s.length < 4096)) {
    return no(`${body.method} takes a list of 1..${MAX_BUNDLE} strings`);
  }
  if (body.method === "sendBundle") {
    if (params[1]?.encoding !== "base64" || params.length !== 2) return no('sendBundle must say { "encoding": "base64" }');
    if (!list.every((s: string) => B64.test(s))) return no("sendBundle transactions must be base64");
  } else if (params.length !== 1) {
    return no(`${body.method} takes one list`);
  }
  return { ok: true };
}

export type JitoForwarder = (method: string, bodyText: string, opts?: { kind?: string }) => Promise<Forwarded & { host?: string }>;

/**
 * Forwards an allowed method to `https://<host><path of the method>`, the hosts in turn, each at
 * most once per `minGapMs` (Jito's one request per second per region without a key). When no
 * region is free the request is refused here (HTTP 429), not forwarded: the sender retries the
 * next slot. The URL is built here from the method; nothing the browser sends picks the host.
 *
 * `{ kind: "buy" }`: a buy bundle never takes the LAST free region (with more than one region):
 * it is kept for a relayed bundle (record, set_level, cancel), which the sender sends first in a
 * slot and only about once a second. Other requests take any free region.
 *
 * The region times live in `state` (keys `jito:last:<host>`, `jito:next`).
 */
/** The most time (ms) one call to Jito may take, answer included: below the page's limit per send (SEND_TIMEOUT_MS, 3 s). */
export const JITO_FORWARD_TIMEOUT_MS = 2_500;

export function makeJitoForwarder(o: { hosts: string[]; fetchFn?: FetchFn; now?: () => number; minGapMs?: number; state?: ServiceState; timeoutMs?: number; timer?: Timer }): JitoForwarder {
  const { hosts } = o;
  const fetchFn = o.fetchFn ?? fetch;
  const now = o.now ?? Date.now;
  const minGapMs = o.minGapMs ?? 1000;
  const state = o.state ?? memoryState({ now });
  const keep = hosts.length > 1 ? 1 : 0;
  return async (method, bodyText, { kind } = {}) => {
    const path = JITO_METHODS.get(method);
    if (!path) throw new Error(`method ${method} is not forwarded to Jito`);
    const picked = await exclusive(state, "jito", async () => {
      const t = now();
      const last = await Promise.all(hosts.map((h) => state.get<number>(`jito:last:${h}`)));
      const isFree = (i: number) => last[i] === undefined || t - (last[i] as number) >= minGapMs;
      const free = hosts.filter((_, i) => isFree(i)).length;
      const next = (await state.get<number>("jito:next")) ?? 0;
      if (kind === "buy" && free <= keep) return { host: undefined, free };
      for (let i = 0; i < hosts.length; i++) {
        const j = (next + i) % hosts.length;
        if (isFree(j)) {
          await state.set("jito:next", (next + i + 1) % hosts.length);
          await state.set(`jito:last:${hosts[j]}`, t, 60_000);
          return { host: hosts[j], free };
        }
      }
      return { host: undefined, free };
    });
    const host = picked.host;
    if (!host) {
      const why = picked.free > 0 ? "the last free region is kept for the relayer's bundle" : "Jito allows one request per second per region";
      return { status: 429, body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32097, message: `local spacing: ${why}; try again next slot` } }) };
    }
    const ms = o.timeoutMs ?? JITO_FORWARD_TIMEOUT_MS;
    let out: { status: number; text: string } | typeof TIMED_OUT;
    try {
      out = await withDeadline(
        async (signal) => {
          const res = await fetchFn(`https://${host}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: bodyText, signal });
          return { status: res.status, text: await res.text().catch(() => "") };
        },
        ms,
        o.timer,
      );
    } catch {
      return { status: 502, body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32098, message: `Jito (${host.split(".")[0]}) could not be reached` } }) };
    }
    // No answer in time: the sender counts the send as "may have been sent" and goes on.
    if (out === TIMED_OUT) return { status: 504, body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32099, message: `Jito (${host.split(".")[0]}) did not answer within ${ms} ms` } }), host };
    return { status: out.status, body: out.text, host };
  };
}

// --- the bundle's contents ------------------------------------------------------------------------

const startsWith = (data: Uint8Array, prefix: readonly number[]) => data.length >= prefix.length && prefix.every((x, i) => data[i] === x);
const u32 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] * 2 ** 24);
function u64(d: Uint8Array, o: number): bigint {
  let n = 0n;
  for (let i = 7; i >= 0; i--) n = (n << 8n) | BigInt(d[o + i] ?? 0);
  return n;
}
/** The pool path's temporary wrapped-SOL account holds the amount plus a token account's rent. */
const TEMP_ACCOUNT_RENT_ALLOWANCE = 3_000_000n;

function parseLegacy(b64: string) {
  if (!B64.test(b64)) throw new Error("not base64");
  const bytes = base64Decode(b64);
  const vt = VersionedTransaction.deserialize(bytes);
  if (vt.version !== "legacy") throw new Error("not a legacy transaction");
  return { bytes, tx: Transaction.from(bytes), message: vt.message };
}

const isBuy = (tx: Transaction) => tx.instructions.some((ix) => ix.programId.equals(RUNG_PROGRAM_ID) && startsWith(Uint8Array.from(ix.data), DIRECT_IX.buyDirect));

export interface BundleCaps {
  relayer: PublicKey;
  maxAmountLamports: bigint;
  maxTipLamports: bigint;
  tipAccounts: PublicKey[];
  relayerTipMaxLamports?: bigint;
}

/**
 * The user's buy, within the caps: what the server accepts to forward. Besides the buy's own instructions, the
 * wallet's own guards are accepted under the same rule as the client's `walletGuards` (client/src/directSender.ts),
 * as far as one transaction shows it: Lighthouse assertions only (`guardInstructionProblem`, the shared table), all
 * after the last of the buy's own non-ComputeBudget instructions, at most `MAX_WALLET_GUARDS`, each reading only
 * accounts the buy's own instructions use, and the Lighthouse program read-only and not a signer. They read
 * accounts and can only make the buy fail; the caps below are unchanged.
 */
function checkBuy(tx: Transaction, message: VersionedTransaction["message"], { maxAmountLamports, maxTipLamports, tipAccounts }: BundleCaps): string | null {
  const tipMax = maxTipLamports < TIP_HARD_MAX_LAMPORTS ? maxTipLamports : TIP_HARD_MAX_LAMPORTS;
  let verifies = false;
  try {
    verifies = tx.verifySignatures(true);
  } catch {
    verifies = false;
  }
  if (!verifies) return "the buy's signature does not verify";
  let buys = 0;
  let tips = 0;
  /** Indexes of the wallet's guards, and of the last of the buy's own instructions besides ComputeBudget. */
  const guards: number[] = [];
  let lastOwn = -1;
  for (const [i, ix] of tx.instructions.entries()) {
    const d = Uint8Array.from(ix.data);
    if (ix.programId.equals(COMPUTE_BUDGET_PROGRAM_ID)) continue;
    if (ix.programId.equals(LIGHTHOUSE.programId)) {
      const problem = guardInstructionProblem(ix.programId, d);
      if (problem) return `instruction ${i}: wallet guard: ${problem}; only Lighthouse assertions are accepted`;
      guards.push(i);
      continue;
    }
    lastOwn = i;
    if (ix.programId.equals(RUNG_PROGRAM_ID)) {
      if (!startsWith(d, DIRECT_IX.buyDirect)) return `instruction ${i}: a Rung instruction other than buy_direct`;
      const amount = u64(d, 9);
      if (amount > maxAmountLamports) return `instruction ${i}: buy amount ${amount} lamports is above the cap of ${maxAmountLamports}`;
      buys++;
      continue;
    }
    if (ix.programId.equals(SYSTEM_PROGRAM_ID)) {
      const tag = d.length >= 4 ? u32(d, 0) : -1;
      if (tag === 2 && d.length === 12) {
        const lamports = u64(d, 4);
        if (lamports > tipMax) return `instruction ${i}: System transfer of ${lamports} lamports is above the tip cap of ${tipMax}`;
        if (tipAccounts.length === 0) return "Jito's tip accounts are not known to this server";
        if (!tipAccounts.some((a) => ix.keys[1] && a.equals(ix.keys[1].pubkey))) return `instruction ${i}: System transfer to ${ix.keys[1]?.pubkey.toBase58()}, not one of Jito's tip accounts`;
        tips++;
        continue;
      }
      if (tag === 3) {
        const seedLen = Number(u64(d, 36));
        const lamports = u64(d, 44 + seedLen);
        if (lamports > maxAmountLamports + TEMP_ACCOUNT_RENT_ALLOWANCE) return `instruction ${i}: createAccountWithSeed of ${lamports} lamports is above the amount cap`;
        continue;
      }
      return `instruction ${i}: System instruction tag ${tag} is not allowed in the buy`;
    }
    if (ix.programId.equals(TOKEN_PROGRAM_ID) && (d[0] === 18 || d[0] === 9)) continue; // InitializeAccount3, CloseAccount (pool path)
    return `instruction ${i}: program ${ix.programId.toBase58()} is not allowed in the buy`;
  }
  if (buys !== 1) return "the buy must hold exactly one buy_direct";
  if (tips > 1) return "the buy holds more than one System transfer";
  if (guards.length > 0) {
    if (guards.length > MAX_WALLET_GUARDS) return `wallet guard: ${guards.length} Lighthouse instructions; at most ${MAX_WALLET_GUARDS} are accepted`;
    const early = guards.find((i) => i < lastOwn);
    if (early !== undefined) return `instruction ${early}: wallet guard: it comes before or between the buy's own instructions; a guard is accepted only after them`;
    const at = message.staticAccountKeys.findIndex((k) => k.equals(LIGHTHOUSE.programId));
    if (at < 0 || message.isAccountSigner(at) || message.isAccountWritable(at)) return "wallet guard: the Lighthouse program must be read-only and not a signer";
    const own = new Set<string>([tx.feePayer?.toBase58() ?? ""]);
    tx.instructions.forEach((ix, i) => {
      if (!guards.includes(i)) ix.keys.forEach((k) => own.add(k.pubkey.toBase58()));
    });
    for (const i of guards) {
      const foreign = tx.instructions[i].keys.find((k) => !own.has(k.pubkey.toBase58()));
      if (foreign) return `instruction ${i}: wallet guard: it reads ${foreign.pubkey.toBase58()}, an account the buy's own instructions do not use`;
    }
  }
  return null;
}

export type BundleVerdict = { ok: true; kind: "buy" | "relayed"; describe: string } | { ok: false; reason: string };

/**
 * A sendBundle's transactions: exactly ONE transaction, either
 *  - the user's buy (amount and tip within the caps, the tip to one of Jito's tip accounts):
 *    `kind: "buy"`; it is then at index 0, where its jitodontfront marker must be; or
 *  - a relayed transaction (record, set_level, cancel, close) that passes the co-sign rules with
 *    the mainnet tip rule, is fully signed and carries the relayer's own tip: `kind: "relayed"`.
 * A pair [set_level, buy] is refused: Jito refuses a bundle whose jitodontfront buy is not at
 * index 0, so it could never land.
 */
export function checkBundle(list: string[], caps: BundleCaps): BundleVerdict {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (list.length !== 1) return no(`a bundle here is one transaction (the buy alone, or one relayed transaction); got ${list.length}`);
  let parsed: ReturnType<typeof parseLegacy>;
  try {
    parsed = parseLegacy(list[0]);
  } catch (e) {
    return no(`transaction 0: ${e instanceof Error ? e.message : String(e)}`);
  }
  const { bytes, tx, message } = parsed;
  if (isBuy(tx)) {
    const reason = checkBuy(tx, message, caps);
    return reason ? no(reason) : { ok: true, kind: "buy", describe: "buy" };
  }
  const verdict = checkCosign(bytes, caps.relayer, { tipAccounts: caps.tipAccounts, maxTipLamports: caps.relayerTipMaxLamports ?? DEFAULT_RELAYER_TIP_MAX_LAMPORTS });
  if (!verdict.ok) return no(`transaction 0: ${verdict.reason}`);
  let signed = false;
  try {
    signed = tx.verifySignatures(true);
  } catch {
    signed = false;
  }
  if (!signed) return no("transaction 0: not every signature is present and valid");
  if (verdict.tipLamports === undefined) return no("transaction 0: a relayed bundle must carry the relayer's tip (Jito's minimum is 1000 lamports)");
  return { ok: true, kind: "relayed", describe: `relayed ${describeCosigned(tx)}` };
}

// --- closing records ------------------------------------------------------------------------------

export interface Closable {
  reference: PublicKey;
  record: ReturnType<typeof decodeReferenceRecord>;
  closableAt: bigint;
}

/**
 * Of `accounts` ({ pubkey, data }), the relayer's ReferenceRecords whose lifetime has passed at
 * `slot` (closable from max(slot, level_slot) + REFERENCE_LIFETIME_SLOTS), and those still waiting.
 */
export function selectClosable(accounts: { pubkey: PublicKey; data: Uint8Array }[], { relayer, slot }: { relayer: PublicKey; slot: bigint | number }) {
  const closable: Closable[] = [];
  const waiting: Closable[] = [];
  for (const a of accounts) {
    let record: ReturnType<typeof decodeReferenceRecord>;
    try {
      record = decodeReferenceRecord(Uint8Array.from(a.data));
    } catch {
      continue;
    }
    if (!record.payer.equals(relayer)) continue;
    const later = record.slot > record.levelSlot ? record.slot : record.levelSlot;
    const closableAt = later + REFERENCE_LIFETIME_SLOTS;
    const entry = { reference: a.pubkey, record, closableAt };
    if (BigInt(slot) >= closableAt) closable.push(entry);
    else waiting.push(entry);
  }
  return { closable, waiting };
}

/** close_reference transactions (3 per transaction), the relayer as fee payer and as the record's payer (rent back to it). */
export function buildCloseTransactions(list: { reference: PublicKey }[], relayer: PublicKey, recentBlockhash: string, perTx = 3): Transaction[] {
  const txs: Transaction[] = [];
  for (let i = 0; i < list.length; i += perTx) {
    txs.push(buildCloseReferenceTransaction({ references: list.slice(i, i + perTx).map((c) => c.reference), payer: relayer, recentBlockhash }));
  }
  return txs;
}

const RUNG_NAMES: [string, readonly number[]][] = [
  ["record_reference", DIRECT_IX.recordReference],
  ["set_level", DIRECT_IX.setLevel],
  ["close_reference", DIRECT_IX.closeReference],
];

/**
 * "record_reference ref <ref_key>" (or "close_reference reference <pda>") for the log, plus
 * "tip <lamports>" when the relayer's tip is there. No keys, no URLs.
 */
export function describeCosigned(tx: Transaction): string {
  const parts: string[] = [];
  for (const ix of tx.instructions) {
    if (ix.programId.equals(SYSTEM_PROGRAM_ID)) {
      const d = Uint8Array.from(ix.data);
      if (d.length === 12 && u32(d, 0) === 2) parts.push(`tip ${u64(d, 4)}`);
      continue;
    }
    if (!ix.programId.equals(RUNG_PROGRAM_ID)) continue;
    const d = Uint8Array.from(ix.data);
    const found = RUNG_NAMES.find(([, disc]) => startsWith(d, disc));
    if (!found) continue;
    const who = ix.keys[0]?.pubkey.toBase58() ?? "?";
    parts.push(found[0] === "close_reference" ? `close_reference reference ${who}` : `${found[0]} ref ${who}`);
  }
  return parts.join("; ");
}

/** The tip accounts the block engine answered, as public keys (invalid entries dropped). */
export function parseTipAccounts(result: unknown): PublicKey[] {
  if (!Array.isArray(result)) return [];
  const out: PublicKey[] = [];
  for (const a of result) {
    try {
      out.push(new PublicKey(String(a)));
    } catch {
      // skipped
    }
  }
  return out;
}
