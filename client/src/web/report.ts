// What the wallet did to the built buy, in words: the instructions as built and as returned,
// the decoded fee settings before and after, and the verdict of the sender's own
// `checkWalletSignedBuy` (the very check `runDirectBuy` applies before sending anything).

import { PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";

import { priorityFeeLamports } from "../budget";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  DIRECT_IX,
  PUMP_PROGRAM_ID,
  PUMP_SWAP_PROGRAM_ID,
  RUNG_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "../constants";
import { decodeBuyDirectData } from "../direct";
import { type ComputeBudgetSettings, checkWalletSignedBuy, readComputeBudget } from "../directSender";
import { LIGHTHOUSE, type WalletGuardSummary, summarizeWalletGuards } from "../lighthouse";
import { minTokensAt } from "../quote";

export const LIGHTHOUSE_PROGRAM_ID = LIGHTHOUSE.programId.toBase58();

const shortvecLen = (n: number) => (n < 0x80 ? 1 : n < 0x4000 ? 2 : 3);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const startsWith = (data: Uint8Array, prefix: readonly number[]) => data.length >= prefix.length && prefix.every((x, i) => data[i] === x);
const u32 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] * 2 ** 24);
const u64 = (d: Uint8Array, o: number) => {
  let n = 0n;
  for (let i = 7; i >= 0; i--) n = (n << 8n) | BigInt(d[o + i] ?? 0);
  return n;
};

const PROGRAM_NAMES = new Map<string, string>([
  [COMPUTE_BUDGET_PROGRAM_ID.toBase58(), "ComputeBudget"],
  [SYSTEM_PROGRAM_ID.toBase58(), "System"],
  [TOKEN_PROGRAM_ID.toBase58(), "SPL Token"],
  [TOKEN_2022_PROGRAM_ID.toBase58(), "Token-2022"],
  [ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), "Associated Token"],
  [RUNG_PROGRAM_ID.toBase58(), "Rung"],
  [PUMP_PROGRAM_ID.toBase58(), "pump"],
  [PUMP_SWAP_PROGRAM_ID.toBase58(), "PumpSwap"],
  [LIGHTHOUSE_PROGRAM_ID, "Lighthouse (wallet guard)"],
]);

/** A short human name of one instruction. */
export function nameInstruction(programId: PublicKey, data: Uint8Array): string {
  const p = programId.toBase58();
  if (p === COMPUTE_BUDGET_PROGRAM_ID.toBase58()) {
    if (data[0] === 2) return `SetComputeUnitLimit(${u32(data, 1)})`;
    if (data[0] === 3) return `SetComputeUnitPrice(${u64(data, 1)} micro-lamports)`;
    if (data[0] === 1) return `RequestHeapFrame(${u32(data, 1)})`;
    if (data[0] === 4) return `SetLoadedAccountsDataSizeLimit(${u32(data, 1)})`;
    return `ComputeBudget tag ${data[0]}`;
  }
  if (p === SYSTEM_PROGRAM_ID.toBase58()) {
    const tag = data.length >= 4 ? u32(data, 0) : -1;
    if (tag === 2) return `System transfer(${u64(data, 4)} lamports)`;
    if (tag === 3) return "System createAccountWithSeed";
    if (tag === 0) return "System createAccount";
    return `System tag ${tag}`;
  }
  if (p === TOKEN_PROGRAM_ID.toBase58() || p === TOKEN_2022_PROGRAM_ID.toBase58()) {
    const names: Record<number, string> = { 3: "Transfer", 4: "Approve", 6: "SetAuthority", 9: "CloseAccount", 12: "TransferChecked", 13: "ApproveChecked", 17: "SyncNative", 18: "InitializeAccount3" };
    return `${PROGRAM_NAMES.get(p)} ${names[data[0]] ?? `tag ${data[0]}`}`;
  }
  if (p === RUNG_PROGRAM_ID.toBase58()) {
    for (const [name, disc] of Object.entries(DIRECT_IX)) if (startsWith(data, disc as readonly number[])) return `Rung ${name}`;
    return "Rung (unknown instruction)";
  }
  if (p === LIGHTHOUSE_PROGRAM_ID) return `Lighthouse (wallet guard) ${LIGHTHOUSE.instructions[data[0]] ?? `discriminator ${data[0]}`}`;
  return PROGRAM_NAMES.get(p) ?? "unknown program";
}

export interface DescribedInstruction {
  index: number;
  programId: string;
  name: string;
  accounts: number;
  dataLength: number;
  /** Program, data and accounts: equal keys mean equal instructions. */
  key: string;
}

export interface DescribedMessage {
  version: "legacy" | number;
  signers: number;
  accountKeys: number;
  addressTableLookups: number;
  feePayer: string | undefined;
  instructions: DescribedInstruction[];
}

/** The instructions of a serialized message (legacy or v0), by program id. */
export function describeMessage(message: Uint8Array): DescribedMessage {
  const m = Uint8Array.from(message);
  const versioned = (m[0] & 0x80) !== 0;
  const sigs = versioned ? m[1] : m[0];
  const wire = new Uint8Array(1 + 64 * sigs + m.length);
  wire[0] = sigs; // fewer than 128 signers: one byte
  wire.set(m, 1 + 64 * sigs);
  const vt = VersionedTransaction.deserialize(wire);
  const keys = vt.message.staticAccountKeys;
  const lookups = vt.message.addressTableLookups ?? [];
  return {
    version: vt.version,
    signers: sigs,
    accountKeys: keys.length,
    addressTableLookups: lookups.length,
    feePayer: keys[0]?.toBase58(),
    instructions: vt.message.compiledInstructions.map((ix, index) => {
      const programId = keys[ix.programIdIndex];
      const data = Uint8Array.from(ix.data);
      return {
        index,
        programId: programId ? programId.toBase58() : `(lookup index ${ix.programIdIndex})`,
        name: programId ? nameInstruction(programId, data) : "(program from a lookup table)",
        accounts: ix.accountKeyIndexes.length,
        dataLength: data.length,
        key: `${programId?.toBase58()}|${hex(data)}|${ix.accountKeyIndexes.map((a) => keys[a]?.toBase58() ?? `#${a}`).join(",")}`,
      };
    }),
  };
}

/** Instructions present in `after` and not in `before` (added), and the reverse (removed); multiset by content. */
export function diffInstructions(before: DescribedInstruction[], after: DescribedInstruction[]) {
  const left = [...after];
  const removed: DescribedInstruction[] = [];
  for (const b of before) {
    const i = left.findIndex((a) => a.key === b.key);
    if (i >= 0) left.splice(i, 1);
    else removed.push(b);
  }
  return { added: left, removed };
}

/** A Transaction of this library's web3.js holding a serialized legacy message, with empty signatures (for reading its instructions). */
function transactionOfMessage(message: Uint8Array): Transaction {
  const m = Uint8Array.from(message);
  const sigs = m[0]; // fewer than 128 signers: one byte
  const wire = new Uint8Array(1 + 64 * sigs + m.length);
  wire[0] = sigs;
  wire.set(m, 1 + 64 * sigs);
  return Transaction.from(wire);
}

type Budget = ComputeBudgetSettings & { problem?: string };

/** The priority fee of a budget (an unset limit: the runtime's 1.4M ceiling), or undefined when it cannot be read. */
const feeOfBudget = (b: Budget) => (b.problem ? undefined : priorityFeeLamports(b.unitLimit ?? 1_400_000, b.unitPriceMicroLamports ?? 0n));

export type SignVerdict =
  | { accepted: false; reason: string }
  | { accepted: true; changed: false }
  | { accepted: true; changed: true; priorityFeeLamportsBefore: bigint; priorityFeeLamportsAfter: bigint; guards?: SignGuards };

/** The wallet's own guards in an accepted transaction, with the buy's own floor to compare the token floor with. */
export type SignGuards = WalletGuardSummary & {
  /** The fewest tokens the buy itself accepts at the max slippage (`minTokensAt(expected_tokens_seen, cap_bps)`). */
  capFloorTokens?: bigint;
  /** The user's balance of the token before the buy (the guard's floor is the balance after it); undefined: not known. */
  balanceBeforeTokens?: bigint;
};

export interface SignReport {
  /** The message came back byte for byte as built. */
  unchanged: boolean;
  /** The user's signature verifies and the user is signer 0. */
  verifies: boolean;
  sizeBefore: number;
  sizeAfter: number;
  instructions: DescribedInstruction[];
  feePayer: string | undefined;
  budgetBefore: Budget;
  budgetAfter: Budget;
  verdict: SignVerdict;
  /** Only when the message changed: the wallet's version and what it added or removed. */
  after?: DescribedMessage;
  diff?: { added: DescribedInstruction[]; removed: DescribedInstruction[] };
  /** Filled by sign-only once the run stopped. */
  walletReturnedSlot?: bigint;
  approvalSlots?: bigint;
  slotsLeft?: bigint;
  validUntilSlot?: bigint;
}

/** The report on what the wallet returned for the built buy. */
export function signReport(input: {
  builtMessage: Uint8Array;
  builtSignerCount: number;
  signed: Transaction;
  user: PublicKey;
  maxPriorityFeeLamports?: bigint;
  /** The user's token account for the mint: a wallet guard's token floor is read from it. */
  userTokenAccount?: PublicKey;
  /** Its balance before the buy (raw units); undefined: not known. */
  userTokenBalance?: bigint;
}): SignReport {
  const { builtMessage, builtSignerCount, signed, user, maxPriorityFeeLamports } = input;
  const signedMessage = Uint8Array.from(signed.serializeMessage());
  const unchanged = signedMessage.length === builtMessage.length && signedMessage.every((x, i) => x === builtMessage[i]);
  let verifies = false;
  try {
    verifies = signed.verifySignatures(true) && Boolean(signed.signatures[0]?.publicKey.equals(user));
  } catch {
    verifies = false;
  }
  const sizeBefore = shortvecLen(builtSignerCount) + 64 * builtSignerCount + builtMessage.length;
  const sizeAfter = Uint8Array.from(signed.serialize({ requireAllSignatures: false, verifySignatures: false })).length;
  const before = describeMessage(builtMessage);
  const budgetBefore = readComputeBudget(transactionOfMessage(builtMessage).instructions);
  const budgetAfter = readComputeBudget(signed.instructions);
  const v = checkWalletSignedBuy({ builtMessage, returned: signed, user, maxPriorityFeeLamports });
  let verdict: SignVerdict = { accepted: true, changed: false };
  if (!v.accepted) verdict = { accepted: false, reason: v.reason };
  else if (v.changed) {
    verdict = { accepted: true, changed: true, priorityFeeLamportsBefore: v.change.priorityFeeLamportsBefore, priorityFeeLamportsAfter: v.change.priorityFeeLamportsAfter };
    if (v.guards.length > 0) {
      const guards: SignGuards = summarizeWalletGuards(v.guards, { wallet: user, tokenAccount: input.userTokenAccount });
      const args = transactionOfMessage(builtMessage)
        .instructions.map((i) => (i.programId.equals(RUNG_PROGRAM_ID) ? decodeBuyDirectData(Uint8Array.from(i.data)) : null))
        .find((x) => x !== null);
      if (args) guards.capFloorTokens = minTokensAt(args.expectedTokensSeen, args.capBps);
      if (input.userTokenBalance !== undefined) guards.balanceBeforeTokens = input.userTokenBalance;
      verdict.guards = guards;
    }
  }
  const report: SignReport = { unchanged, verifies, sizeBefore, sizeAfter, instructions: before.instructions, feePayer: before.feePayer, budgetBefore, budgetAfter, verdict };
  if (!unchanged) {
    const after = describeMessage(signedMessage);
    report.after = after;
    report.diff = diffInstructions(before.instructions, after.instructions);
  }
  return report;
}

const formatBudget = (b: Budget) => {
  const fee = feeOfBudget(b);
  const parts = [
    `limit ${b.unitLimit ?? "not set"}`,
    `price ${b.unitPriceMicroLamports === undefined ? "not set" : `${b.unitPriceMicroLamports} micro-lamports`}`,
    fee === undefined ? "priority fee unknown" : `priority fee ${fee} lamports`,
  ];
  return `${parts.join(", ")}${b.problem ? `; ${b.problem}` : ""}`;
};

export function formatReport(r: SignReport): string {
  const lines: string[] = [];
  if (r.walletReturnedSlot !== undefined) {
    lines.push(`the wallet returned at slot ${r.walletReturnedSlot} after ${r.approvalSlots} slots of approval; ${r.slotsLeft} slots left until valid_until_slot ${r.validUntilSlot}`);
  }
  lines.push(`message returned byte-for-byte unchanged: ${r.unchanged ? "YES" : "NO"}`);
  lines.push(`signature verifies (user is signer 0): ${r.verifies ? "YES" : "NO"}`);
  lines.push(`transaction size: ${r.sizeBefore} bytes as built, ${r.sizeAfter} bytes as returned (limit 1232)`);
  lines.push(`fee payer: ${r.feePayer}`);
  lines.push(`instructions as built (${r.instructions.length}):`);
  for (const i of r.instructions) lines.push(`  ${i.index}. ${i.name}  [${i.programId}]  ${i.accounts} accounts, ${i.dataLength} data bytes`);
  if (!r.unchanged && r.diff && r.after) {
    lines.push(`the wallet's version: ${r.after.version}, ${r.after.instructions.length} instructions, ${r.after.addressTableLookups} lookup tables`);
    if (r.diff.added.length === 0 && r.diff.removed.length === 0) lines.push("  same instructions; the header, account order or blockhash differs");
    for (const i of r.diff.added) lines.push(`  ADDED   ${i.name}  [${i.programId}]`);
    for (const i of r.diff.removed) lines.push(`  REMOVED ${i.name}  [${i.programId}]`);
  }
  if (r.budgetBefore) lines.push(`compute budget as built:    ${formatBudget(r.budgetBefore)}`);
  if (r.budgetAfter) lines.push(`compute budget as returned: ${formatBudget(r.budgetAfter)}`);
  const v = r.verdict;
  lines.push(
    `library verdict, checkWalletSignedBuy: ${
      !v.accepted
        ? `REFUSED: ${v.reason}`
        : v.changed
          ? v.guards
            ? `ACCEPTED (the wallet added ${v.guards.count} guard instructions of its own${v.guards.minTokens !== undefined ? `, token floor ${v.guards.minTokens}` : ""}; the wallet's transaction is the one that would be sent, priority fee ${v.priorityFeeLamportsBefore} -> ${v.priorityFeeLamportsAfter} lamports)`
            : `ACCEPTED (only the fee settings changed; the wallet's transaction is the one that would be sent, priority fee ${v.priorityFeeLamportsBefore} -> ${v.priorityFeeLamportsAfter} lamports)`
          : "ACCEPTED (byte-for-byte as built)"
    }`,
  );
  return lines.join("\n");
}
