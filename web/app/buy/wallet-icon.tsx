"use client";

// Wallet icons on the card. First choice: the icon the wallet itself registers through the Wallet
// Standard (a data: URI, read by announcing "wallet-standard:app-ready" and collecting what the
// installed wallets register). Else the plain marks in public/wallets/. If an image fails, a letter.

import { useState } from "react";

import { type WalletName, WALLET_LABEL } from "@/lib/wallet";

export type WalletIcons = Partial<Record<WalletName, string>>;

interface StandardWallet {
  name?: unknown;
  icon?: unknown;
}

/** The icons the installed wallets register through the Wallet Standard; empty when none answers. */
export function standardWalletIcons(): WalletIcons {
  const out: WalletIcons = {};
  if (typeof window === "undefined") return out;
  const found: StandardWallet[] = [];
  try {
    const register = (...wallets: StandardWallet[]) => {
      found.push(...wallets);
      return () => undefined;
    };
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register } }));
  } catch {
    return out;
  }
  for (const w of found) {
    const name = typeof w.name === "string" ? w.name.toLowerCase() : "";
    const icon = typeof w.icon === "string" && /^data:image\/(svg\+xml|png|webp|jpeg|gif)[;,]/.test(w.icon) ? w.icon : null;
    if (!icon) continue;
    if (name.includes("phantom")) out.phantom ??= icon;
    else if (name.includes("solflare")) out.solflare ??= icon;
  }
  return out;
}

export function WalletIcon({ name, src, size = 20 }: { name: WalletName; src?: string; size?: number }) {
  const url = src ?? `/wallets/${name}.svg`;
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === url) {
    return (
      <span className="wallet-mark" style={{ width: size, height: size }} aria-hidden="true">
        {WALLET_LABEL[name].slice(0, 1)}
      </span>
    );
  }
  return <img className="wallet-icon" src={url} alt="" width={size} height={size} onError={() => setFailed(url)} />;
}
