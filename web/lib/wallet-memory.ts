// The wallet the site remembers between visits, and the silent reconnect after a reload.
// Only the wallet's name is kept ("phantom" or "solflare"): no address, no key.

import type { InjectedWallet, WalletName } from "./wallet.ts";

/** localStorage key for the remembered wallet name. */
export const WALLET_KEY = "rung-auto:wallet:v1";

/** How long the card waits for a silent reconnect before it shows "Connect wallet". */
export const SILENT_TIMEOUT_MS = 1500;

export const walletMemoryText = (name: WalletName): string => name;

/** The stored text back as a wallet name, or null for anything else. */
export function rememberedWallet(text: string | null): WalletName | null {
  return text === "phantom" || text === "solflare" ? text : null;
}

/** The wallet to reconnect silently on load, or null. The replay (/demo) never connects a wallet. */
export function silentTarget(remembered: WalletName | null, demoPath: boolean): WalletName | null {
  return demoPath ? null : remembered;
}

export type SilentResult = { kind: "ok"; address: string } | { kind: "refused" } | { kind: "timeout" };

/**
 * Reconnects without a wallet window. A wallet that is still connected answers with its key. Otherwise
 * connect({ onlyIfTrusted: true }) is asked: Phantom and recent Solflare answer at once for a trusted site
 * and refuse otherwise, with no window. The answer is time-boxed.
 */
export async function silentConnect(p: InjectedWallet, timeoutMs: number): Promise<SilentResult> {
  if (p.isConnected && p.publicKey) return { kind: "ok", address: p.publicKey.toString() };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SilentResult>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  const ask = (async (): Promise<SilentResult> => {
    try {
      const r = (await p.connect({ onlyIfTrusted: true })) as { publicKey?: { toString(): string } } | boolean | undefined;
      const key = (typeof r === "object" && r?.publicKey) || p.publicKey;
      return key ? { kind: "ok", address: key.toString() } : { kind: "refused" };
    } catch {
      return { kind: "refused" };
    }
  })();
  try {
    return await Promise.race([ask, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
