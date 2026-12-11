// The browser wallets the /buy page talks to: the providers Phantom and Solflare inject into the
// page (no wallet-adapter package). The same lookup as the direct test screen.

export type WalletName = "phantom" | "solflare";

/** The part of an injected provider this site uses. */
export interface InjectedWallet {
  isPhantom?: boolean;
  isSolflare?: boolean;
  isConnected?: boolean;
  publicKey?: { toString(): string } | null;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<unknown>;
  disconnect?(): Promise<unknown>;
  signTransaction(tx: unknown): Promise<unknown>;
  on?(event: string, handler: (...args: unknown[]) => void): void;
  off?(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
}

type WalletWindow = Window & {
  phantom?: { solana?: InjectedWallet };
  solana?: InjectedWallet;
  solflare?: InjectedWallet;
};

export const WALLET_LABEL: Record<WalletName, string> = { phantom: "Phantom", solflare: "Solflare" };

export function findWallet(name: WalletName): InjectedWallet | null {
  if (typeof window === "undefined") return null;
  const w = window as WalletWindow;
  if (name === "phantom") return w.phantom?.solana ?? (w.solana?.isPhantom ? w.solana : null);
  return w.solflare?.isSolflare ? w.solflare : null;
}

export function installedWallets(): WalletName[] {
  return (["phantom", "solflare"] as const).filter((n) => findWallet(n) !== null);
}

/** Connects and returns the address (Phantom answers `{ publicKey }`, Solflare sets `publicKey`). */
export async function connectWallet(p: InjectedWallet): Promise<string> {
  const r = (await p.connect()) as { publicKey?: { toString(): string } } | boolean | undefined;
  const key = (typeof r === "object" && r?.publicKey) || p.publicKey;
  if (!key) throw new Error("the wallet returned no address");
  return key.toString();
}

export function offWallet(p: InjectedWallet, event: string, handler: (...args: unknown[]) => void) {
  if (p.off) p.off(event, handler);
  else p.removeListener?.(event, handler);
}

export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
