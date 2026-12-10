// Test helpers: the D1 fixture venues, markets that match their last row, and encoders for the chain accounts a fake
// JSON-RPC serves (layouts from ~/rung-direct/client/src/accounts.ts).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AMM_FEE_CONFIG,
  BONDING_CURVE_DISCRIMINATOR,
  FEE_CONFIG_DISCRIMINATOR,
  POOL_DISCRIMINATOR,
  PUMP_PROGRAM_ID,
  PUMP_SWAP_PROGRAM_ID,
  PublicKey,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
  base64Encode,
  bondingCurvePda,
  canonicalPoolPda,
  poolAuthorityPda,
  pumpFeeConfigPda,
  rawQuote,
} from "@rung/client";
import type { FeeConfig } from "@rung/client";
import { CURVE_K, reconstruct } from "../../src/ladder/reconstruct.ts";
import type { CgTradeRow, Market, VenueType } from "../../src/ladder/types.ts";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const D1 = path.join(HERE, "fixtures", "d1");
export const PRIOR_DIR = path.resolve(HERE, "../../src/rule/prior");
export const loadPrior = (w: "W1" | "W2" | "W3") => JSON.parse(fs.readFileSync(path.join(PRIOR_DIR, `prior-pump-${w}.json`), "utf8"));

export interface FixtureVenue {
  role: string;
  address: string;
  mint: string;
  type: VenueType;
  created: number | null;
  rows: CgTradeRow[];
}

export const WINDOW = JSON.parse(fs.readFileSync(path.join(D1, "window.json"), "utf8"));

/** PumpSwap's FeeConfig (Pump Fees program) as the research scripts hold it: { flatFees, feeTiers: [{ thresholdLamports, fees: { lp, protocol, creator } }] }. */
export const D1_FEE_CONFIG_RAW = JSON.parse(fs.readFileSync(path.join(D1, "amm-fee-config.json"), "utf8"));

/** The same FeeConfig in the client library's decoded shape (what `decodeFeeConfig` gives for the account). */
export function d1FeeConfig(): Pick<FeeConfig, "flatFees" | "feeTiers"> {
  const fees = (f: { lp: number; protocol: number; creator: number }) => ({ lpFeeBps: BigInt(f.lp), protocolFeeBps: BigInt(f.protocol), creatorFeeBps: BigInt(f.creator) });
  return {
    flatFees: fees(D1_FEE_CONFIG_RAW.flatFees),
    feeTiers: D1_FEE_CONFIG_RAW.feeTiers.map((t: { thresholdLamports: string; fees: { lp: number; protocol: number; creator: number } }) => ({ marketCapLamportsThreshold: BigInt(t.thresholdLamports), fees: fees(t.fees) })),
  };
}

export function venueRows(address: string, dir = D1): CgTradeRow[] {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`range_${address}_`))
    .sort((x, y) => Number(x.split("_").pop()!.split(".")[0]) - Number(y.split("_").pop()!.split(".")[0]));
  return files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).data ?? []);
}

export function fixture(role: string): FixtureVenue {
  const v = WINDOW.venues.find((x: { role: string }) => x.role === role);
  if (!v) throw new Error(`no fixture venue with role ${role}`);
  return { role, address: v.address, mint: v.mint, type: v.type, created: v.created ?? null, rows: venueRows(v.address) };
}

export const tsOf = (d: CgTradeRow) => Date.parse(d.attributes.block_timestamp) / 1000;
export const slotOf = (d: CgTradeRow) => Number(d.attributes.block_number);

/** The newest row at or before unix time t (by block time, then slot). */
export function lastRowAtOrBefore(rows: CgTradeRow[], t = Infinity): CgTradeRow {
  let best: CgTradeRow | null = null;
  for (const d of rows) if (tsOf(d) <= t && (!best || slotOf(d) > slotOf(best))) best = d;
  if (!best) throw new Error("no row before t");
  return best;
}

/**
 * A pool's effective constant product (SOL x tokens, UI units) from its saved CoinGecko pool entry, read right after the
 * window: price x base balance^2 (the price includes virtual_quote_reserves, the quote balance does not).
 */
export function poolKOf(address: string): number {
  const d = JSON.parse(fs.readFileSync(path.join(D1, "pools.json"), "utf8")).data.find((x: { attributes: { address: string } }) => x.attributes.address === address);
  const a = d.attributes;
  return Number(a.base_token_price_native_currency) * Number(a.base_token_balance) ** 2;
}

/**
 * A market whose reserves are the reconstructed state after the newest row at or before `atUnix` (so the chain and the
 * history agree), quoted `slotsAfter` slots later. Curve: standard k. Pool: k from the saved pool entry (poolKOf); vault =
 * effective - 17.5 SOL of virtual_quote_reserves; with `extra.poolFeeConfig` the state comes from the fee model, as the
 * ladder service will rebuild it.
 */
export function marketAfter(v: FixtureVenue, atUnix = Infinity, extra: Partial<Market> = {}, slotsAfter = 2, amountLamports = 10_000_000n): Market {
  const last = lastRowAtOrBefore(v.rows, atUnix);
  const rows = v.rows.filter((d) => slotOf(d) <= slotOf(last));
  const poolOpt = extra.poolFeeConfig ? { poolFees: { feeConfig: extra.poolFeeConfig, canonical: true } } : {};
  const st = reconstruct(v.type, rows, v.type === "pool" ? { k: poolKOf(v.address), ...poolOpt } : {})!;
  const n = st.rows.length - 1;
  const S = st.S[n];
  const T = v.type === "curve" && !st.mayhem ? CURVE_K / S : st.T[n];
  const seenQuoteReserve = BigInt(Math.round(S * 1e9));
  const seenBaseReserve = BigInt(Math.round(T * 1e6));
  const V = 17_500_000_000n;
  const raw = rawQuote(amountLamports, { virtualQuoteReserves: seenQuoteReserve, virtualTokenReserves: seenBaseReserve });
  return {
    venue: v.type,
    venueAddress: v.address,
    mint: v.mint,
    tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
    slot: slotOf(last) + slotsAfter,
    decimals: 6,
    seenQuoteReserve,
    seenBaseReserve,
    realQuoteReserve: v.type === "curve" ? seenQuoteReserve - 30_000_000_000n : seenQuoteReserve - V,
    ...(v.type === "pool" ? { poolVirtualQuoteReserve: V } : {}),
    isMayhem: false,
    createdUnix: v.created ?? undefined,
    ageSource: "fixture",
    quote: { amountLamports, expectedTokens: (raw * 98n) / 100n, rawTokens: raw },
    ...extra,
  };
}

// --- account encoders --------------------------------------------------------------------------

const u64 = (x: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, x, true);
  return b;
};
const u128 = (x: bigint) => {
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, x & ((1n << 64n) - 1n), true);
  v.setBigUint64(8, x >> 64n, true);
  return b;
};
const i128 = (x: bigint) => u128(x < 0n ? (1n << 128n) + x : x);
const u32 = (x: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, x, true);
  return b;
};
const cat = (...p: (Uint8Array | readonly number[])[]) => {
  const parts = p.map((x) => (x instanceof Uint8Array ? x : Uint8Array.from(x)));
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};
const bool = (x: boolean) => Uint8Array.of(x ? 1 : 0);
const key = (k: PublicKey) => k.toBytes();

export function encodeMint(supply: bigint, decimals: number): Uint8Array {
  const d = new Uint8Array(82);
  d.set(u64(supply), 36);
  d[44] = decimals;
  d[45] = 1;
  return d;
}
export function encodeCurve(c: { vTok: bigint; vQuote: bigint; rTok: bigint; rQuote: bigint; complete?: boolean; mayhem?: boolean; creator?: PublicKey }): Uint8Array {
  return cat(BONDING_CURVE_DISCRIMINATOR, u64(c.vTok), u64(c.vQuote), u64(c.rTok), u64(c.rQuote), u64(1_000_000_000_000_000n), bool(!!c.complete), key(c.creator ?? new PublicKey("11111111111111111111111111111112")), bool(!!c.mayhem), bool(false), key(PublicKey.default), u64(0n));
}
export function encodeFeeConfig(fees: { lp: bigint; protocol: bigint; creator: bigint }): Uint8Array {
  const f = cat(u64(fees.lp), u64(fees.protocol), u64(fees.creator));
  return cat(FEE_CONFIG_DISCRIMINATOR, [255], key(PublicKey.default), f, u32(1), u128(0n), f, u32(0), f);
}
export function encodePool(p: { mint: PublicKey; baseTa: PublicKey; quoteTa: PublicKey; virtualQuote: bigint; mayhem?: boolean }): Uint8Array {
  return cat(POOL_DISCRIMINATOR, [254], [0, 0], key(poolAuthorityPda(p.mint)), key(p.mint), key(WSOL_MINT), key(PublicKey.default), key(p.baseTa), key(p.quoteTa), u64(0n), key(PublicKey.default), bool(!!p.mayhem), bool(false), i128(p.virtualQuote));
}
export function encodeTokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint): Uint8Array {
  const d = new Uint8Array(165);
  d.set(key(mint), 0);
  d.set(key(owner), 32);
  d.set(u64(amount), 64);
  d[108] = 1;
  return d;
}

export interface FakeAccount {
  owner: PublicKey;
  data: Uint8Array;
}

/** A JSON-RPC `call` over a fixed set of accounts; records every call. */
export function fakeRpc(accounts: Map<string, FakeAccount>, opts: { slot?: number; signatures?: { signature: string; blockTime: number | null }[] } = {}) {
  const calls: { method: string; params: unknown[] }[] = [];
  const call = async (method: string, params: unknown[]) => {
    calls.push({ method, params });
    if (method === "getMultipleAccounts") {
      const keys = params[0] as string[];
      return {
        context: { slot: opts.slot ?? 1000 },
        value: keys.map((k) => {
          const a = accounts.get(k);
          return a ? { data: [base64Encode(a.data), "base64"], owner: a.owner.toBase58(), lamports: 1_000_000, executable: false, rentEpoch: 0 } : null;
        }),
      };
    }
    if (method === "getSignaturesForAddress") return opts.signatures ?? [];
    throw new Error(`unexpected RPC method ${method}`);
  };
  return { call, calls };
}

/** Chain accounts of an open curve for `mint`. */
export function curveAccounts(mint: PublicKey, c: { vTok: bigint; vQuote: bigint; mayhem?: boolean }) {
  const m = new Map<string, FakeAccount>();
  m.set(mint.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeMint(1_000_000_000_000_000n, 6) });
  m.set(bondingCurvePda(mint).toBase58(), { owner: PUMP_PROGRAM_ID, data: encodeCurve({ vTok: c.vTok, vQuote: c.vQuote, rTok: c.vTok > 279_900_000_000_000n ? c.vTok - 279_900_000_000_000n : 0n, rQuote: c.vQuote > 30_000_000_000n ? c.vQuote - 30_000_000_000n : 0n, mayhem: c.mayhem }) });
  m.set(pumpFeeConfigPda().toBase58(), { owner: PUMP_PROGRAM_ID, data: encodeFeeConfig({ lp: 0n, protocol: 95n, creator: 30n }) });
  return m;
}

/** The PumpSwap FeeConfig `poolAccounts` serves, decoded: flat 20 / 5 / 5 bps and one tier (from 0) with the same fees. */
export function fakePoolFeeConfig(): Pick<FeeConfig, "flatFees" | "feeTiers"> {
  const f = { lpFeeBps: 20n, protocolFeeBps: 5n, creatorFeeBps: 5n };
  return { flatFees: f, feeTiers: [{ marketCapLamportsThreshold: 0n, fees: f }] };
}

/** Chain accounts of a graduated mint trading in its canonical PumpSwap pool. */
export function poolAccounts(mint: PublicKey, p: { base: bigint; vaultQuote: bigint; virtualQuote: bigint }) {
  const m = new Map<string, FakeAccount>();
  const pool = canonicalPoolPda(mint);
  const baseTa = new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
  const quoteTa = new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 101));
  m.set(mint.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeMint(1_000_000_000_000_000n, 6) });
  m.set(bondingCurvePda(mint).toBase58(), { owner: PUMP_PROGRAM_ID, data: encodeCurve({ vTok: 0n, vQuote: 0n, rTok: 0n, rQuote: 0n, complete: true }) });
  m.set(pool.toBase58(), { owner: PUMP_SWAP_PROGRAM_ID, data: encodePool({ mint, baseTa, quoteTa, virtualQuote: p.virtualQuote }) });
  m.set(baseTa.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeTokenAccount(mint, pool, p.base) });
  m.set(quoteTa.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeTokenAccount(WSOL_MINT, pool, p.vaultQuote) });
  m.set(AMM_FEE_CONFIG.toBase58(), { owner: PUMP_SWAP_PROGRAM_ID, data: encodeFeeConfig({ lp: 20n, protocol: 5n, creator: 5n }) });
  return { accounts: m, pool };
}
