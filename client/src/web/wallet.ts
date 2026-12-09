// The user's browser wallet as the sender's `Signer`.
//
// Injected wallets (Phantom, Solflare) build the object they return with THEIR OWN bundled
// web3.js, so `out instanceof Transaction` is false and the sender would refuse it as "not the
// one built". `toOurTransaction` goes through the wire bytes, which keeps every byte the wallet
// produced (Transaction.from keeps the parsed message as it is). The sender's own
// `checkWalletSignedBuy` then decides: byte-for-byte as built, or only the fee settings changed.

import { PublicKey, Transaction } from "@solana/web3.js";

import type { Signer } from "../directSender";

/** What a browser wallet provider offers (the part this module uses). */
export interface WalletProvider {
  signTransaction(tx: Transaction): Promise<unknown>;
}

/** What `walletSigner` hands its hooks once the wallet returned. */
export interface WalletSigned {
  /** The message as built, serialized BEFORE the wallet saw the object (a wallet may change it in place). */
  builtMessage: Uint8Array;
  builtSignerCount: number;
  builtInstructionCount: number;
  signed: Transaction;
}

export interface WalletHooks {
  /** Called right before the wallet is asked (the page shows "waiting for the wallet"). */
  onAsk?: (a: { builtMessage: Uint8Array }) => void;
  /** Sees what came back; if it throws, signing fails (sign-only uses that). */
  onSigned?: (s: WalletSigned) => void | Promise<void>;
}

const noVerify = { requireAllSignatures: false, verifySignatures: false };

/** What a wallet returned -> a Transaction of this library's web3.js copy, byte for byte. */
export function toOurTransaction(out: unknown): Transaction {
  if (out instanceof Transaction) return out;
  if (out instanceof Uint8Array) return Transaction.from(out);
  const o = out as { serialize?: (opts?: unknown) => Uint8Array; version?: unknown } | null;
  if (o && typeof o.serialize === "function") {
    if (o.version !== undefined && o.version !== "legacy") throw new Error(`the wallet returned a versioned (v${String(o.version)}) transaction instead of the legacy one it was given`);
    const bytes = o.version !== undefined ? o.serialize() : o.serialize(noVerify);
    return Transaction.from(Uint8Array.from(bytes));
  }
  throw new Error("the wallet returned something that is not a transaction");
}

/** A `Signer` over an injected wallet provider. */
export function walletSigner(provider: WalletProvider, publicKey: PublicKey, hooks: WalletHooks = {}): Signer {
  return {
    publicKey,
    async signTransaction(tx: Transaction) {
      const builtMessage = Uint8Array.from(tx.serializeMessage());
      const builtSignerCount = builtMessage[0];
      const builtInstructionCount = tx.instructions.length;
      hooks.onAsk?.({ builtMessage });
      const out = await provider.signTransaction(tx);
      const signed = toOurTransaction(out);
      if (hooks.onSigned) await hooks.onSigned({ builtMessage, builtSignerCount, builtInstructionCount, signed });
      return signed;
    },
  };
}
