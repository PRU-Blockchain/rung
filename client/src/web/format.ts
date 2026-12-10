// One-line texts of a buy's log, result and market, as scripts/direct.ts prints them. Pure.

import type { DirectLogEntry, DirectRunResult } from "../directSender";
import type { CloseRecordsResult } from "./api";
import type { Market } from "./market";

export type NetworkName = "devnet" | "mainnet";

export const explorerTx = (signature: string, network: NetworkName = "devnet") =>
  network === "mainnet" ? `https://explorer.solana.com/tx/${signature}` : `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
export const solscanTx = (signature: string) => `https://solscan.io/tx/${signature}`;

/** One log entry. */
export function formatEntry(e: DirectLogEntry): string {
  const parts = [`slot ${e.slot}`, e.action.padEnd(17)];
  if (e.level !== undefined) parts.push(`level ${e.level}`);
  parts.push(`released ${e.released}`);
  if (e.reference) parts.push(`ref ${e.reference}`);
  if (e.tokensNow !== undefined) parts.push(`tokens now ${e.tokensNow}`);
  if (e.limit !== undefined) parts.push(`limit ${e.limit}`);
  return `${parts.join("  ")}  ${e.reason}`;
}

type ResultLike = Pick<DirectRunResult, "outcome" | "reason" | "mode" | "highestLevelReleased" | "signSlot" | "validUntilSlot" | "refKey" | "buySignature" | "fill" | "record">;

/** When the record was sent, confirmed (seen by the sender) and written, and which reference the fill used. */
export function recordLines(r: Pick<DirectRunResult, "record" | "fill">): string[] {
  const rec = r.record ?? {};
  const lines: string[] = [];
  if (rec.sentSlot === undefined && rec.writtenSlot === undefined) lines.push("record: never sent (the relayer failed or had not answered)");
  else {
    const parts = [rec.sentSlot === undefined ? "not sent by this page" : `sent in slot ${rec.sentSlot}`];
    parts.push(rec.confirmedSlot === undefined ? "not seen by the sender" : `confirmed (seen) in slot ${rec.confirmedSlot}`);
    if (rec.writtenSlot !== undefined) parts.push(`written in slot ${rec.writtenSlot}`);
    lines.push(`record: ${parts.join("; ")}`);
  }
  if (r.fill) {
    if (r.fill.referenceSlot > 0n) lines.push(`the fill used: the record of slot ${r.fill.referenceSlot} (rung ${r.fill.rungIndex})`);
    else {
      let when = "";
      if (rec.writtenSlot !== undefined && rec.writtenSlot >= r.fill.slot) when = `; record landed in slot ${rec.writtenSlot} (after the buy)`;
      else if (rec.writtenSlot === undefined && rec.sentSlot !== undefined) when = "; record not on chain when the fill was read";
      lines.push(`the fill used: the fallback (rung 0 against the seen price)${when}`);
    }
  }
  return lines;
}

export function formatResult(r: ResultLike, network: NetworkName = "devnet"): string {
  const lines = [`RESULT: ${r.outcome.toUpperCase()} (${r.reason})`];
  lines.push(`mode ${r.mode}; highest level released ${r.highestLevelReleased}; sign_slot ${r.signSlot}; valid_until_slot ${r.validUntilSlot}`);
  lines.push(`ref_key ${r.refKey.publicKey.toBase58()}`);
  if (r.buySignature) lines.push(network === "mainnet" ? `buy ${solscanTx(r.buySignature)}  (also ${explorerTx(r.buySignature, network)})` : `buy ${explorerTx(r.buySignature)}`);
  if (r.fill) lines.push(`fill: rung ${r.fill.rungIndex}, ${r.fill.tokensBought} tokens for ${r.fill.lamportsSpent} lamports, min ${r.fill.minTokensOut}, reference slot ${r.fill.referenceSlot}, slot ${r.fill.slot}`);
  else lines.push("fill: none");
  lines.push(...recordLines(r));
  return lines.join("\n");
}

/** What the user paid: the wallet's balance before the buy minus after (fees, tip and a new token account's rent included). */
export function formatPaid(before: bigint | number, after: bigint | number, result?: Pick<DirectRunResult, "fill">): string {
  const paid = BigInt(before) - BigInt(after);
  const lines = [`balance before ${before} lamports, after ${after}: paid in total ${paid} lamports (${(Number(paid) / 1e9).toFixed(9)} SOL)`];
  if (result?.fill) {
    lines.push(`  of which spent on the token: ${result.fill.lamportsSpent} lamports; the rest is network and priority fees, the Jito tip and, if your token account was new, its rent (kept in that account)`);
  }
  return lines.join("\n");
}

export function formatMarket(m: Market): string {
  return `venue ${m.venue}; seen ${m.seen.expectedTokens} tokens from quote ${m.seen.quoteReserve} / base ${m.seen.baseReserve}; buyback ${m.buybackRecipient.toBase58()}`;
}

export function formatClose(a: CloseRecordsResult, network: NetworkName = "mainnet"): string {
  const lines = [`[close] slot ${a.slot}: ${a.closed.length} closed, ${a.failed.length} failed, ${a.waiting.length} still within their lifetime${a.more ? `, ${a.more} more next time` : ""}`];
  for (const c of a.closed) lines.push(`  closed ${c.reference}  ${explorerTx(c.signature, network)}`);
  for (const f of a.failed) lines.push(`  FAILED ${f.reference}: ${f.error}`);
  for (const w of a.waiting) lines.push(`  waiting ${w.reference}: closable from slot ${w.closableAtSlot}`);
  return lines.join("\n");
}
