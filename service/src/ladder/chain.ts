// readMarket over an injected JSON-RPC `call(method, params)`, so a website can pass its own RPC proxy. The decoding and
// the quotes are the Rung client library's (~/rung-direct/client/src, imported by path, nothing copied): `resolveVenue`
// (which venue the mint trades on now: open curve, or the canonical PumpSwap pool once the curve is complete),
// `decodeTokenAccount`, `decodeFeeConfig`, `decodeMint`, `poolReserves` (vault SOL + virtual_quote_reserves), `quoteOrder`
// and `quotePoolOrder` (the quote the buy transaction carries). The pool reads mirror the client's `fetchPoolMarket` minus
// the buyback-wallet lookup, which a ladder does not need.
//
// Curve age: the bonding curve account does not store its creation time. With `curveAge: "signatures"` (default) one
// `getSignaturesForAddress(curve, { limit })` call is made: when fewer than `limit` signatures come back, the oldest one is
// the curve's creation; when the list is full and its oldest entry is more than 600 s old, the curve is at least that old
// (enough for the rule: not young); otherwise the age stays unknown and the rule uses its reserve test.

import {
  AMM_FEE_CONFIG,
  PublicKey,
  TOKEN_PROGRAM_ID,
  base64Decode,
  bondingCurvePda,
  decodeFeeConfig,
  decodeMint,
  decodeTokenAccount,
  poolReserves,
  pumpFeeConfigPda,
  quoteOrder,
  quotePoolOrder,
  resolveVenue,
} from "@rung/client";
import type { PoolFeeTable } from "./reconstruct.ts";
import type { Market } from "./types.ts";

export type RpcCall = (method: string, params: unknown[]) => Promise<any>;

export interface ChainReaderOptions {
  commitment?: "processed" | "confirmed" | "finalized";
  /** "signatures": find the curve's age with one getSignaturesForAddress call (default); "none": leave it unknown. */
  curveAge?: "signatures" | "none";
  signaturesLimit?: number;
  /** Milliseconds since the epoch (default Date.now). */
  now?: () => number;
}

interface RpcAccount {
  data: [string, string];
  owner: string;
  lamports: number;
  executable: boolean;
  rentEpoch?: number;
}

export function makeChainReader(call: RpcCall, options: ChainReaderOptions = {}) {
  const commitment = options.commitment ?? "confirmed";
  const ageMode = options.curveAge ?? "signatures";
  const limit = options.signaturesLimit ?? 1000;
  const now = options.now ?? Date.now;

  async function readMarket(mint: string, opt: { amountLamports: bigint }): Promise<Market> {
    let mintKey: InstanceType<typeof PublicKey>;
    try {
      mintKey = new PublicKey(mint);
    } catch {
      throw new RangeError("mint is not a valid address");
    }
    let slot = 0;
    // the `Connection.getMultipleAccountsInfo` the client functions need, over the injected call
    const conn = {
      async getMultipleAccountsInfo(keys: InstanceType<typeof PublicKey>[]) {
        const r = await call("getMultipleAccounts", [keys.map((k) => k.toBase58()), { encoding: "base64", commitment }]);
        if (!r || !Array.isArray(r.value)) throw new Error("getMultipleAccounts returned no account list");
        slot = Math.max(slot, Number(r.context?.slot ?? 0));
        return (r.value as (RpcAccount | null)[]).map((v) =>
          v ? { owner: new PublicKey(v.owner), data: base64Decode(v.data[0]), lamports: v.lamports, executable: v.executable, rentEpoch: v.rentEpoch ?? 0 } : null,
        );
      },
    };
    const r = await resolveVenue(conn as never, mintKey);
    if (!r.ok) throw new Error(`no venue for this mint: ${r.reason}`);
    const amount = opt.amountLamports;

    if (r.venue === "PumpSwap") {
      const { pool, poolAddress, tokenProgram } = r;
      const [baseInfo, quoteInfo, feeInfo, mintInfo] = await conn.getMultipleAccountsInfo([pool.poolBaseTokenAccount, pool.poolQuoteTokenAccount, AMM_FEE_CONFIG, mintKey]);
      if (!baseInfo || !baseInfo.owner.equals(tokenProgram)) throw new Error("pool base token account not found");
      if (!quoteInfo || !quoteInfo.owner.equals(TOKEN_PROGRAM_ID)) throw new Error("pool quote token account not found");
      if (!feeInfo) throw new Error("PumpSwap fee_config not found");
      if (!mintInfo) throw new Error("mint not found");
      const baseBalance = decodeTokenAccount(baseInfo.data).amount;
      const quoteBalance = decodeTokenAccount(quoteInfo.data).amount;
      const reserves = poolReserves(pool, baseBalance, quoteBalance);
      const { supply, decimals } = decodeMint(mintInfo.data);
      const feeConfig = decodeFeeConfig(feeInfo.data);
      const q = quotePoolOrder(amount, reserves, feeConfig, supply);
      return {
        venue: "pool",
        venueAddress: poolAddress.toBase58(),
        mint: mintKey.toBase58(),
        tokenProgram: tokenProgram.toBase58(),
        slot,
        decimals,
        seenQuoteReserve: reserves.virtualQuoteReserves,
        seenBaseReserve: reserves.virtualTokenReserves,
        realQuoteReserve: quoteBalance,
        poolVirtualQuoteReserve: pool.virtualQuoteReserves,
        isMayhem: pool.isMayhemMode,
        // the same account the quote uses, read in the same batch: the history's fee model costs no extra RPC call
        poolFeeConfig: { flatFees: feeConfig.flatFees, feeTiers: feeConfig.feeTiers },
        quote: { amountLamports: amount, expectedTokens: q.expectedTokensSeen, rawTokens: q.rawTokensSeen },
      };
    }

    const curve = r.curve;
    const curveAddress = bondingCurvePda(mintKey);
    const [mintInfo, feeInfo] = await conn.getMultipleAccountsInfo([mintKey, pumpFeeConfigPda()]);
    if (!mintInfo || !feeInfo) throw new Error("mint or pump fee_config not found");
    const { supply, decimals } = decodeMint(mintInfo.data);
    const q = quoteOrder(amount, curve, decodeFeeConfig(feeInfo.data), supply);
    const market: Market = {
      venue: "curve",
      venueAddress: curveAddress.toBase58(),
      mint: mintKey.toBase58(),
      tokenProgram: r.tokenProgram.toBase58(),
      slot,
      decimals,
      seenQuoteReserve: curve.virtualQuoteReserves,
      seenBaseReserve: curve.virtualTokenReserves,
      realQuoteReserve: curve.realQuoteReserves,
      isMayhem: curve.isMayhemMode,
      quote: { amountLamports: amount, expectedTokens: q.expectedTokensSeen, rawTokens: q.rawTokensSeen },
    };
    if (ageMode === "signatures") {
      const sigs = await call("getSignaturesForAddress", [curveAddress.toBase58(), { limit, commitment }]);
      if (Array.isArray(sigs) && sigs.length > 0) {
        let oldest: number | null = null;
        for (const s of sigs) if (typeof s?.blockTime === "number" && (oldest === null || s.blockTime < oldest)) oldest = s.blockTime;
        if (oldest !== null) {
          if (sigs.length < limit) {
            market.createdUnix = oldest;
            market.ageSource = "oldest signature of the curve account (getSignaturesForAddress)";
          } else if (now() / 1000 - oldest > 600) {
            market.minAgeSeconds = now() / 1000 - oldest;
            market.ageSource = `at least this old: the ${limit}th newest signature of the curve account is older than 600 s`;
          } else {
            market.ageSource = `unknown: more than ${limit} signatures in the last 600 s`;
          }
        }
      }
    }
    return market;
  }

  /**
   * For the replay: which venue the mint trades on and, for a PumpSwap pool, the constant product the chain reports now
   * (effective SOL reserve x base reserve, UI units), PumpSwap's FeeConfig (same account batch) and the pool's mayhem flag.
   * The venue read can throw (no venue: "no venue for this mint"); the pool's constant product cannot: when its accounts
   * cannot be read, `k` is null and `kError` says why. A missing FeeConfig only leaves `poolFeeConfig` out (k alone).
   */
  async function readVenue(mint: string): Promise<{
    venue: "curve" | "pool";
    venueAddress: string;
    slot: number;
    k: number | null;
    kError?: string;
    poolFeeConfig?: PoolFeeTable;
    isMayhem?: boolean;
  }> {
    let mintKey: InstanceType<typeof PublicKey>;
    try {
      mintKey = new PublicKey(mint);
    } catch {
      throw new RangeError("mint is not a valid address");
    }
    let slot = 0;
    const conn = {
      async getMultipleAccountsInfo(keys: InstanceType<typeof PublicKey>[]) {
        const r = await call("getMultipleAccounts", [keys.map((k) => k.toBase58()), { encoding: "base64", commitment }]);
        if (!r || !Array.isArray(r.value)) throw new Error("getMultipleAccounts returned no account list");
        slot = Math.max(slot, Number(r.context?.slot ?? 0));
        return (r.value as (RpcAccount | null)[]).map((v) =>
          v ? { owner: new PublicKey(v.owner), data: base64Decode(v.data[0]), lamports: v.lamports, executable: v.executable, rentEpoch: v.rentEpoch ?? 0 } : null,
        );
      },
    };
    const r = await resolveVenue(conn as never, mintKey);
    if (!r.ok) throw new Error(`no venue for this mint: ${r.reason}`);
    if (r.venue === "Curve") return { venue: "curve", venueAddress: bondingCurvePda(mintKey).toBase58(), slot, k: null };
    const venueAddress = r.poolAddress.toBase58();
    const isMayhem = r.pool.isMayhemMode;
    try {
      const [baseInfo, quoteInfo, mintInfo, feeInfo] = await conn.getMultipleAccountsInfo([r.pool.poolBaseTokenAccount, r.pool.poolQuoteTokenAccount, mintKey, AMM_FEE_CONFIG]);
      if (!baseInfo || !baseInfo.owner.equals(r.tokenProgram)) throw new Error("pool base token account not found");
      if (!quoteInfo || !quoteInfo.owner.equals(TOKEN_PROGRAM_ID)) throw new Error("pool quote token account not found");
      if (!mintInfo) throw new Error("mint not found");
      const reserves = poolReserves(r.pool, decodeTokenAccount(baseInfo.data).amount, decodeTokenAccount(quoteInfo.data).amount);
      const { decimals } = decodeMint(mintInfo.data);
      const k = (Number(reserves.virtualQuoteReserves) / 1e9) * (Number(reserves.virtualTokenReserves) / 10 ** decimals);
      if (!Number.isFinite(k) || k <= 0) throw new Error(`the pool's reserves (${reserves.virtualQuoteReserves} / ${reserves.virtualTokenReserves}) give no constant product`);
      let poolFeeConfig: PoolFeeTable | undefined;
      try {
        if (feeInfo) {
          const c = decodeFeeConfig(feeInfo.data);
          poolFeeConfig = { flatFees: c.flatFees, feeTiers: c.feeTiers };
        }
      } catch {
        poolFeeConfig = undefined;
      }
      return { venue: "pool", venueAddress, slot, k, isMayhem, ...(poolFeeConfig ? { poolFeeConfig } : {}) };
    } catch (e) {
      return { venue: "pool", venueAddress, slot, k: null, kError: e instanceof Error ? e.message : String(e), isMayhem };
    }
  }

  return { readMarket, readVenue };
}
