// Lighthouse (github.com/Jac0xb/lighthouse): a program of assertions that a wallet can append to a transaction, so
// that the transaction fails unless the state after it is what the wallet simulated. Solflare appends two to buys of
// bonding-curve tokens (seen on mainnet, 11 Dec 2026): one on the user's wallet (its SOL balance) and one on the
// user's token account (the tokens it must hold after the buy).
//
// Rung accepts such "wallet guards" after its own instructions: `walletGuards` in directSender.ts (the wallet's
// signed buy) and `checkBuy` in service/src/mainnet.ts (what the backend forwards to Jito). This module holds the
// table both use, and reads the floors a guard sets.

import { PublicKey } from "@solana/web3.js";

/**
 * The Lighthouse program and its instructions by their one-byte discriminator (the index in `instructions`).
 * Source: the program's IDL, github.com/Jac0xb/lighthouse programs/lighthouse/lighthouse.json. The same program id
 * on mainnet and devnet. 0 and 1 write and close Lighthouse memory accounts (they need a paying signer); from
 * `firstAssert` on, each is an assertion: it reads its account (two for AssertAccountDelta, none for
 * AssertSysvarClock) and can only make the transaction fail.
 */
export const LIGHTHOUSE = {
  programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"),
  instructions: [
    "MemoryWrite",
    "MemoryClose",
    "AssertAccountData",
    "AssertAccountDataMulti",
    "AssertAccountDelta",
    "AssertAccountInfo",
    "AssertAccountInfoMulti",
    "AssertMintAccount",
    "AssertMintAccountMulti",
    "AssertTokenAccount",
    "AssertTokenAccountMulti",
    "AssertStakeAccount",
    "AssertStakeAccountMulti",
    "AssertUpgradeableLoaderAccount",
    "AssertUpgradeableLoaderAccountMulti",
    "AssertSysvarClock",
    "AssertMerkleTreeAccount",
    "AssertBubblegumTreeConfigAccount",
  ] as readonly string[],
  firstAssert: 2,
};

/** At most this many wallet guards are accepted on one buy. */
export const MAX_WALLET_GUARDS = 4;

/** Why an instruction is not an accepted wallet guard (not Lighthouse, or not an assertion), or null when it is one. */
export function guardInstructionProblem(programId: PublicKey, data: Uint8Array): string | null {
  if (!programId.equals(LIGHTHOUSE.programId)) return `program ${programId.toBase58()} is not Lighthouse`;
  if (data.length === 0) return "it has no data";
  const d = data[0];
  const name = LIGHTHOUSE.instructions[d];
  if (name === undefined) return `discriminator ${d} is not a Lighthouse instruction`;
  if (d < LIGHTHOUSE.firstAssert) return `${name} (${d}) is not an assertion`;
  return null;
}

/** A wallet guard the sender accepted. */
export interface WalletGuard {
  /** Its index among the returned message's instructions. */
  index: number;
  /** The Lighthouse instruction's name. */
  name: string;
  /** The accounts it reads (base58). */
  accounts: string[];
  /** Every assertion in it has a shape this module reads (floors from a guard not read whole may be missing). */
  decoded: boolean;
  /** Its token account must hold at least this many tokens (raw units) after the transaction: Amount >= or >. */
  minTokens?: bigint;
  /** Its account must hold at least this many lamports after the transaction: Lamports >= or >. */
  minLamports?: bigint;
}

/** IntegerOperator: GreaterThan 2, GreaterThanOrEqual 4. Any other operator sets no floor. */
const floorOf = (value: bigint, op: number): bigint | undefined => (op === 4 ? value : op === 2 ? value + 1n : undefined);
const higher = (a: bigint | undefined, b: bigint | undefined) => (a === undefined ? b : b === undefined ? a : a > b ? a : b);

/** Bytes each AccountInfoAssertion tag carries after its tag (value and operator); VerifyDatahash (8) is not read. */
const ACCOUNT_INFO_SIZES: Record<number, number> = { 0: 9, 1: 9, 2: 33, 3: 2, 4: 9, 5: 2, 6: 2, 7: 2 };

/**
 * The name of a Lighthouse instruction and the floors it sets, from its data. Reads AssertAccountInfo(Multi)
 * (Lamports) and AssertTokenAccount(Multi) (Amount); any other instruction, or an assertion shape it does not
 * know, is `decoded: false`, with the floors read before it.
 */
export function decodeWalletGuard(data: Uint8Array): { name: string; decoded: boolean; minTokens?: bigint; minLamports?: bigint } {
  const d = Uint8Array.from(data);
  const name = LIGHTHOUSE.instructions[d[0]] ?? `discriminator ${d[0]}`;
  const out: { name: string; decoded: boolean; minTokens?: bigint; minLamports?: bigint } = { name, decoded: false };
  const kind = d[0];
  if (kind !== 5 && kind !== 6 && kind !== 9 && kind !== 10) return out;
  let at = 2; // after the discriminator and the log level
  const need = (n: number) => at + n <= d.length;
  const u64 = (o: number) => {
    let n = 0n;
    for (let i = 7; i >= 0; i--) n = (n << 8n) | BigInt(d[o + i]);
    return n;
  };
  let count = 1;
  if (kind === 6 || kind === 10) {
    // A vector: its length in LEB128.
    count = 0;
    for (let shift = 0; ; shift += 7) {
      if (!need(1) || shift > 28) return out;
      const b = d[at++];
      count |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
    }
  }
  /** Reads one assertion; false when its shape is unknown or the data ends. */
  const accountInfo = (): boolean => {
    if (!need(1)) return false;
    const tag = d[at++];
    const size = ACCOUNT_INFO_SIZES[tag];
    if (size === undefined || !need(size)) return false;
    const floor = tag === 0 ? floorOf(u64(at), d[at + 8]) : undefined;
    if (floor !== undefined) out.minLamports = higher(out.minLamports, floor);
    at += size;
    return true;
  };
  const tokenAccount = (): boolean => {
    if (!need(1)) return false;
    const tag = d[at++];
    const option = (inner: number) => {
      if (!need(1) || d[at] > 1) return false;
      const size = 1 + (d[at] === 1 ? inner : 0) + 1;
      if (!need(size)) return false;
      at += size;
      return true;
    };
    switch (tag) {
      case 0: // Mint
      case 1: // Owner
        if (!need(33)) return false;
        at += 33;
        return true;
      case 2: // Amount
        if (!need(9)) return false;
        {
          const floor = floorOf(u64(at), d[at + 8]);
          if (floor !== undefined) out.minTokens = higher(out.minTokens, floor);
        }
        at += 9;
        return true;
      case 3: // Delegate: Option<pubkey>
      case 7: // CloseAuthority: Option<pubkey>
        return option(32);
      case 5: // IsNative: Option<u64>
        return option(8);
      case 4: // State: u8
        if (!need(2)) return false;
        at += 2;
        return true;
      case 6: // DelegatedAmount: u64
        if (!need(9)) return false;
        at += 9;
        return true;
      case 8: // TokenAccountOwnerIsDerived
        return true;
      default:
        return false;
    }
  };
  const one = kind === 5 || kind === 6 ? accountInfo : tokenAccount;
  for (let i = 0; i < count; i++) if (!one()) return out;
  out.decoded = at === d.length;
  return out;
}

/** What a wallet's guards say, for a log line and the card. */
export interface WalletGuardSummary {
  count: number;
  names: string[];
  /** Guards not read whole. */
  undecoded: number;
  /** The highest token floor on the user's token account. */
  minTokens?: bigint;
  /** The highest lamport floor on the user's wallet. */
  minLamports?: bigint;
}

/** The guards in short: floors count only on the user's wallet (lamports) and the user's token account (tokens). */
export function summarizeWalletGuards(guards: readonly WalletGuard[], on: { wallet: PublicKey; tokenAccount?: PublicKey }): WalletGuardSummary {
  const out: WalletGuardSummary = { count: guards.length, names: guards.map((g) => g.name), undecoded: guards.filter((g) => !g.decoded).length };
  const wallet = on.wallet.toBase58();
  const tokenAccount = on.tokenAccount?.toBase58();
  for (const g of guards) {
    const only = g.accounts.length === 1 ? g.accounts[0] : undefined;
    if (only === tokenAccount && g.minTokens !== undefined) out.minTokens = higher(out.minTokens, g.minTokens);
    if (only === wallet && g.minLamports !== undefined) out.minLamports = higher(out.minLamports, g.minLamports);
  }
  return out;
}
