// The buy's inputs and the caps a website checks before asking the wallet. Pure.
// The server checks the same caps again (service/: /api/jito and the co-sign rules); these are
// here so the page can refuse early and the two sides share one definition.

import { PublicKey } from "@solana/web3.js";

import { JITO_MIN_TIP_LAMPORTS } from "../jito";
import { parseRungs, parseSol, percentToBps } from "./parse";

export { parseRungs, parseSol, percentToBps };

/** The hard maximum of the user's Jito tip on the buy (the older flow's --jito-tip ceiling). */
export const TIP_HARD_MAX_LAMPORTS = 100_000n;
export const TIP_MIN_LAMPORTS = JITO_MIN_TIP_LAMPORTS;
/** The relayer's own Jito tip on a relayed transaction: at most this many lamports unless the server sets another cap. */
export const DEFAULT_RELAYER_TIP_MAX_LAMPORTS = 5_000n;
/** The page's default relayer tip: Jito's minimum. */
export const RELAYER_TIP_DEFAULT_LAMPORTS = JITO_MIN_TIP_LAMPORTS;
/** The page's relayer-tip field never goes above this, whatever the server's cap. */
export const RELAYER_TIP_PAGE_MAX_LAMPORTS = 5_000n;

export type VenueChoice = "auto" | "curve" | "pool";

export interface BuyInputs {
  mint: PublicKey;
  amount: bigint;
  rungsBps: [number, number, number];
  capBps: number;
  lifetimeSlots: bigint;
  approvalAllowanceSlots: bigint;
  venueFlag: VenueChoice;
  maxWalletPriorityFeeLamports?: bigint;
}

/** A form's text fields -> typed inputs, with the devnet CLI's parsers. Throws with a readable message. */
export function parseInputs(f: { mint?: unknown; amountSol?: unknown; rungs?: unknown; cap?: unknown; lifetime?: unknown; approval?: unknown; venue?: unknown }): BuyInputs {
  let mint: PublicKey;
  try {
    mint = new PublicKey(String(f.mint ?? "").trim());
  } catch {
    throw new Error("token mint is not a valid address");
  }
  const amount = parseSol(String(f.amountSol ?? "").trim());
  const rungsBps = parseRungs(String(f.rungs ?? "").replace(/\s+/g, ""));
  const capBps = percentToBps(String(f.cap ?? ""), "cap");
  const lifetimeText = String(f.lifetime ?? "").trim();
  if (!/^\d+$/.test(lifetimeText) || BigInt(lifetimeText) < 1n) throw new Error("lifetime must be a whole number of slots, at least 1");
  const venueFlag = String(f.venue ?? "auto");
  if (!["auto", "curve", "pool"].includes(venueFlag)) throw new Error("venue must be auto, curve or pool");
  // Slots added to the lifetime for the wallet's approval (sign_slot is read before the popup).
  // Absent: 0, the library's default.
  const approvalText = String(f.approval ?? "0").trim();
  if (!/^\d+$/.test(approvalText)) throw new Error("approval allowance must be a whole number of slots, 0 or more");
  return { mint, amount, rungsBps, capBps, lifetimeSlots: BigInt(lifetimeText), approvalAllowanceSlots: BigInt(approvalText), venueFlag: venueFlag as VenueChoice };
}

export function checkAmountLamports(amount: bigint, max: bigint): void {
  if (amount > max) throw new Error(`mainnet mode buys at most ${max} lamports (${Number(max) / 1e9} SOL); asked ${amount}`);
}

/** The tip field: whole lamports, Jito's minimum .. min(cap, 100,000). */
export function parseTip(text: unknown, cap: bigint = TIP_HARD_MAX_LAMPORTS): bigint {
  const t = String(text ?? "").trim();
  if (!/^\d+$/.test(t)) throw new Error("Jito tip must be a whole number of lamports");
  const max = cap < TIP_HARD_MAX_LAMPORTS ? cap : TIP_HARD_MAX_LAMPORTS;
  const tip = BigInt(t);
  if (tip < TIP_MIN_LAMPORTS || tip > max) throw new Error(`Jito tip must be ${TIP_MIN_LAMPORTS}..${max} lamports`);
  return tip;
}

/** The relayer-tip field: empty means the default (1,000); else 1,000..min(server cap, 5,000). */
export function parseRelayerTip(text: unknown, cap: bigint = DEFAULT_RELAYER_TIP_MAX_LAMPORTS): bigint {
  const t = String(text ?? "").trim();
  if (t === "") return RELAYER_TIP_DEFAULT_LAMPORTS;
  if (!/^\d+$/.test(t)) throw new Error("Relayer tip must be a whole number of lamports");
  const max = cap < RELAYER_TIP_PAGE_MAX_LAMPORTS ? cap : RELAYER_TIP_PAGE_MAX_LAMPORTS;
  const tip = BigInt(t);
  if (tip < JITO_MIN_TIP_LAMPORTS || tip > max) throw new Error(`Relayer tip must be ${JITO_MIN_TIP_LAMPORTS}..${max} lamports`);
  return tip;
}

/** The parts of GET /api/config the mainnet checks read (decimal strings). */
export interface MainnetCaps {
  maxAmountLamports?: string;
  maxTipLamports?: string;
  relayerTipMaxLamports?: string;
}

/**
 * Mainnet: the amount within the server's cap (GET /api/config), the Jito tip within
 * 1,000..min(server cap, 100,000) lamports, and the relayer's tip within 1,000..min(server's
 * relayer tip cap, 5,000), empty meaning 1,000. The server checks them again in /api/jito and in
 * the co-sign rules.
 */
export function checkMainnetInputs(inputs: { amount: bigint }, config: MainnetCaps | null | undefined, tipText: unknown, relayerTipText?: unknown) {
  if (!config || typeof config.maxAmountLamports !== "string" || typeof config.maxTipLamports !== "string") throw new Error("the server's mainnet config is missing");
  checkAmountLamports(inputs.amount, BigInt(config.maxAmountLamports));
  const relayerCap = typeof config.relayerTipMaxLamports === "string" ? BigInt(config.relayerTipMaxLamports) : undefined;
  return { tipLamports: parseTip(tipText, BigInt(config.maxTipLamports)), relayerTipLamports: parseRelayerTip(relayerTipText, relayerCap) };
}
