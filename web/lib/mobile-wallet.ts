// Phone browsers have no wallet extension. The wallet apps have their own browser with the wallet in it,
// so on a phone the card offers to open this same page there, with the token and amount typed so far.

import { parseAmount, parseMint } from "./app-logic.ts";
import type { WalletName } from "./wallet.ts";

/** A phone or tablet browser (an iPad that reports a Mac is told apart by its touch points). */
export function isMobileBrowser(userAgent: string, maxTouchPoints: number): boolean {
  if (/Android|iPhone|iPad|iPod|Mobi/i.test(userAgent)) return true;
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/** The wallet's universal link that opens `pageUrl` in its in-app browser (docs.phantom.com, docs.solflare.com). */
export function walletBrowseUrl(name: WalletName, pageUrl: string, origin: string): string {
  const base = name === "phantom" ? "https://phantom.com/ul/browse/" : "https://solflare.com/ul/v1/browse/";
  return `${base}${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(origin)}`;
}

/** Lamports as plain SOL text, for a field or a link ("0.05", "2"). */
function plainSol(lamports: bigint): string {
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${lamports / 1_000_000_000n}${frac ? `.${frac}` : ""}`;
}

/** This page with `?mint=&amount=` for what the user typed (only values that parse). */
export function buyPageUrl(origin: string, path: string, mintText: string, amountText: string): string {
  const q = new URLSearchParams();
  const mint = parseMint(mintText);
  if (mint.kind === "ok") q.set("mint", mint.value);
  const amount = parseAmount(amountText);
  if (amount.kind === "ok") q.set("amount", plainSol(amount.value));
  const s = q.toString();
  return `${origin}${path}${s ? `?${s}` : ""}`;
}

/** The buy form's starting token and amount from the page's query. An amount above the maximum becomes the maximum. */
export function buyQueryInputs(search: string, maxLamports: bigint): { mint?: string; amount?: string } {
  const q = new URLSearchParams(search);
  const out: { mint?: string; amount?: string } = {};
  const mint = parseMint(q.get("mint") ?? "");
  if (mint.kind === "ok") out.mint = mint.value;
  const amount = parseAmount(q.get("amount") ?? "");
  if (amount.kind === "ok") out.amount = plainSol(amount.value > maxLamports ? maxLamports : amount.value);
  return out;
}
