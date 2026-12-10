// The venue a mint trades on now, its buyback account and the quote the user sees: the same
// steps as scripts/direct.ts `loadMarket`, over any web3.js connection (on a website: the
// backend's RPC proxy at /api/rpc).

import { type Connection, PublicKey } from "@solana/web3.js";

import { decodeFeeConfig, decodeMint, decodePumpGlobal } from "../accounts";
import { SPL_TOKEN_ACCOUNT_LEN, type Venue } from "../constants";
import { type Chain, connectionChain } from "../directSender";
import type { PoolAccounts } from "../instructions";
import { pumpFeeConfigPda, pumpGlobalPda } from "../pdas";
import { quoteOrder, quotePoolOrder } from "../quote";
import { fetchPoolMarket, resolveVenue } from "../venue";
import type { VenueChoice } from "./inputs";

export interface Market {
  venue: Venue;
  tokenProgram: PublicKey;
  buybackRecipient: PublicKey;
  /** PumpSwap only. */
  pool?: PoolAccounts;
  /** The quote the user sees now: tokens (fees included) and the reserves it comes from. */
  seen: { expectedTokens: bigint; quoteReserve: bigint; baseReserve: bigint };
}

const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** The venue, its buyback account and the quote the user sees now. Mirrors scripts/direct.ts. */
export async function loadMarket(connection: Connection, mint: PublicKey, amount: bigint, venueFlag: VenueChoice = "auto"): Promise<Market> {
  if (!["auto", "curve", "pool"].includes(venueFlag)) throw new Error("venue must be auto, curve or pool");
  const r = await resolveVenue(connection, mint);
  if (!r.ok) throw new Error(`no venue for this mint: ${r.reason}`);
  if (r.venue === "PumpSwap") {
    if (venueFlag === "curve") throw new Error("the bonding curve is complete: this token trades in its pool");
    const pm = await fetchPoolMarket(connection, mint, r);
    const q = quotePoolOrder(amount, pm.reserves, pm.feeConfig, pm.supply);
    return {
      venue: "PumpSwap",
      tokenProgram: pm.tokenProgram,
      buybackRecipient: pick(pm.buybackWsolAccounts),
      pool: pm.poolAccounts,
      seen: { expectedTokens: q.expectedTokensSeen, quoteReserve: pm.reserves.virtualQuoteReserves, baseReserve: pm.reserves.virtualTokenReserves },
    };
  }
  if (venueFlag === "pool") throw new Error("the bonding curve is still open: no canonical pool yet");
  const [mintInfo, feeInfo, globalInfo] = await connection.getMultipleAccountsInfo([mint, pumpFeeConfigPda(), pumpGlobalPda()]);
  if (!mintInfo || !feeInfo || !globalInfo) throw new Error("mint, pump fee_config or pump global not found on this cluster");
  const recipients = decodePumpGlobal(Uint8Array.from(globalInfo.data)).buybackFeeRecipients.filter((k) => !k.equals(PublicKey.default));
  if (recipients.length === 0) throw new Error("pump global lists no buyback fee recipients");
  const q = quoteOrder(amount, r.curve, decodeFeeConfig(Uint8Array.from(feeInfo.data)), decodeMint(Uint8Array.from(mintInfo.data)).supply);
  return {
    venue: "Curve",
    tokenProgram: r.tokenProgram,
    buybackRecipient: pick(recipients),
    seen: { expectedTokens: q.expectedTokensSeen, quoteReserve: r.curve.virtualQuoteReserves, baseReserve: r.curve.virtualTokenReserves },
  };
}

/** The rent-exempt minimum of a 165-byte token account on this cluster. */
export const tokenAccountRentOf = async (connection: Connection): Promise<bigint> => BigInt(await connection.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_LEN));

/** The library's `Chain` over a web3.js connection, with the pool's accounts when the venue is PumpSwap. */
export const connectionChainFor = (connection: Connection, market: Market): Chain => connectionChain(connection, { pool: market.pool });
