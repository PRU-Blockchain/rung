// What the relayer agrees to co-sign. Pure: bytes in, a verdict out; no network, no files.
// `handle` answers HTTP 400 with `reason` for anything refused.
//
// A transaction is co-signed only if ALL of these hold:
//  - it is a legacy transaction (so no address lookup tables) that round-trips byte-for-byte;
//  - its fee payer (account 0) is the relayer, and no account key appears twice;
//  - it has 1..3 instructions, each owned by the Rung program or the ComputeBudget program,
//    and at least one is a Rung instruction;
//  - every Rung instruction is record_reference, set_level or close_reference (8-byte
//    discriminators from the client library's DIRECT_IX), with the exact data length and
//    account count the library builds, the relayer in the payer slot (account 1) and nowhere
//    else, and (record_reference, set_level) account 2 = the reference PDA of account 0;
//  - ComputeBudget instructions take no accounts and are only SetComputeUnitLimit or
//    SetComputeUnitPrice, the price at most MAX_CU_PRICE_MICROLAMPORTS (the only way a
//    ComputeBudget instruction can cost the relayer lamports is the priority fee);
//  - every signer other than the relayer has signed and every present signature verifies.
// Mainnet only (`tipRules` given): additionally at most ONE System-program transfer, the LAST
// instruction, whose source is the relayer, whose destination is one of the Jito tip accounts
// the server knows, which names exactly those two accounts (so no jitodontfront marker: that
// belongs to the user's buy only) and whose amount is at most `tipRules.maxTipLamports`
// (default 5,000 lamports): the relayer's own tip, so the transaction can go to Jito as a
// bundle of one. Without `tipRules` (devnet) any System instruction is refused.
// Since no other program may appear, nothing but those Rung instructions (rent of the record,
// paid by the relayer as payer), the fee and that capped tip can move the relayer's lamports.

import { COMPUTE_BUDGET_PROGRAM_ID, DIRECT_IX, type Keypair, type PublicKey, RUNG_PROGRAM_ID, SYSTEM_PROGRAM_ID, Transaction, VersionedTransaction, referencePda } from "@rung/client";
import { DEFAULT_RELAYER_TIP_MAX_LAMPORTS } from "@rung/client/web";

export { DEFAULT_RELAYER_TIP_MAX_LAMPORTS };

export const MAX_INSTRUCTIONS = 3;
/** Priority fee cap: 50,000 micro-lamports per CU (at 200,000 CU: 10,000 lamports). */
export const MAX_CU_PRICE_MICROLAMPORTS = 50_000n;

/**
 * The relayer's key, as the backend uses it: its address, and a way to add its signature to a
 * transaction. Tests and the ephemeral mode use an in-memory keypair (`keypairSigner`); a
 * deployment decides where the key lives (a file, an environment variable, a signing service).
 */
export interface RelayerSigner {
  publicKey: PublicKey;
  /** Adds the relayer's signature to `tx` (a Transaction of @rung/client's web3.js), changing nothing else. */
  sign(tx: Transaction): Promise<void> | void;
}

export const keypairSigner = (kp: Keypair): RelayerSigner => ({
  publicKey: kp.publicKey,
  sign(tx) {
    tx.partialSign(kp);
  },
});

export interface TipRules {
  tipAccounts: { toBase58(): string }[];
  maxTipLamports?: bigint;
}

/** Allowed Rung instructions: discriminator, exact data length, exact account count (as client/src/direct.ts builds them). */
const RUNG_ALLOWED = [
  { name: "record_reference", disc: DIRECT_IX.recordReference, dataLen: 10, accounts: [6, 8], refPda: true },
  { name: "set_level", disc: DIRECT_IX.setLevel, dataLen: 9, accounts: [3], refPda: true },
  { name: "close_reference", disc: DIRECT_IX.closeReference, dataLen: 8, accounts: [2], refPda: false },
];
const PAYER_SLOT = 1;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const startsWith = (data: Uint8Array, prefix: readonly number[]) => data.length >= prefix.length && prefix.every((x, i) => data[i] === x);
const no = (reason: string) => ({ ok: false as const, reason });

function readU64(data: Uint8Array, offset: number): bigint {
  let n = 0n;
  for (let i = 7; i >= 0; i--) n = (n << 8n) | BigInt(data[offset + i]);
  return n;
}

export type CosignVerdict = { ok: true; tx: Transaction; tipLamports?: bigint } | { ok: false; reason: string };

/**
 * The verdict on a transaction the relayer is asked to co-sign.
 * @param bytes the wire transaction (base64-decoded)
 * @param relayer the relayer's public key
 * @param tipRules mainnet only: the Jito tip accounts and the cap of the relayer's own tip. Absent: no System instruction at all.
 */
export function checkCosign(bytes: Uint8Array, relayer: { toBase58(): string }, tipRules: TipRules | null = null): CosignVerdict {
  let vt: VersionedTransaction;
  try {
    vt = VersionedTransaction.deserialize(Uint8Array.from(bytes));
  } catch {
    return no("not a transaction");
  }
  try {
    if (!sameBytes(Uint8Array.from(vt.serialize()), Uint8Array.from(bytes))) return no("not a transaction (does not round-trip byte-for-byte)");
  } catch {
    return no("not a transaction");
  }
  if (vt.version !== "legacy") return no("only legacy transactions are co-signed (no versioned messages, no address lookup tables)");
  const msg = vt.message;
  if ((msg.addressTableLookups ?? []).length > 0) return no("address lookup tables are not allowed");

  const keys = msg.staticAccountKeys;
  if (keys.length === 0 || keys[0].toBase58() !== relayer.toBase58()) return no("the fee payer is not the relayer");
  const seen = new Set<string>();
  for (const k of keys) {
    const s = k.toBase58();
    if (seen.has(s)) return no(`account ${s} appears twice in the message`);
    seen.add(s);
  }

  const ixs = msg.compiledInstructions;
  if (ixs.length === 0) return no("no instructions");
  if (ixs.length > MAX_INSTRUCTIONS) return no(`at most ${MAX_INSTRUCTIONS} instructions are co-signed, got ${ixs.length}`);

  let rungCount = 0;
  let tipLamports: bigint | undefined;
  for (const [i, ix] of ixs.entries()) {
    const program = keys[ix.programIdIndex];
    if (!program) return no(`instruction ${i}: program index out of range`);
    if (ix.programIdIndex === 0) return no(`instruction ${i}: the relayer is used as a program`);
    const data = Uint8Array.from(ix.data);
    const accts = ix.accountKeyIndexes;
    if (accts.some((a) => a >= keys.length)) return no(`instruction ${i}: account index out of range`);

    if (tipRules && program.equals(SYSTEM_PROGRAM_ID)) {
      const tag = data.length >= 4 ? data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24) : -1;
      if (tag !== 2 || data.length !== 12) return no(`instruction ${i}: System instruction tag ${tag} is not allowed (only the relayer's tip, a transfer)`);
      if (tipLamports !== undefined) return no(`instruction ${i}: only one System transfer (the relayer's tip) is allowed`);
      if (i !== ixs.length - 1) return no(`instruction ${i}: the relayer's tip must be the last instruction`);
      if (accts.length !== 2) return no(`instruction ${i}: the tip transfer must name exactly the relayer and the tip account (${accts.length} accounts; no jitodontfront)`);
      if (accts[0] !== 0) return no(`instruction ${i}: the tip must come from the relayer`);
      const to = keys[accts[1]];
      const tips = tipRules.tipAccounts ?? [];
      if (tips.length === 0) return no(`instruction ${i}: Jito's tip accounts are not known to this server`);
      if (!tips.some((t) => t.toBase58() === to.toBase58())) return no(`instruction ${i}: System transfer to ${to.toBase58()} is not allowed: not one of Jito's tip accounts`);
      const lamports = readU64(data, 4);
      const cap = tipRules.maxTipLamports ?? DEFAULT_RELAYER_TIP_MAX_LAMPORTS;
      if (lamports > cap) return no(`instruction ${i}: System transfer of ${lamports} lamports is above the relayer tip cap of ${cap}`);
      tipLamports = lamports;
      continue;
    }

    if (program.equals(COMPUTE_BUDGET_PROGRAM_ID)) {
      if (accts.length !== 0) return no(`instruction ${i}: a compute budget instruction with accounts is not allowed`);
      if (data[0] === 2 && data.length === 5) continue; // SetComputeUnitLimit(u32)
      if (data[0] === 3 && data.length === 9) {
        const price = readU64(data, 1);
        if (price > MAX_CU_PRICE_MICROLAMPORTS) return no(`instruction ${i}: compute unit price ${price} is above the cap ${MAX_CU_PRICE_MICROLAMPORTS}`);
        continue;
      }
      return no(`instruction ${i}: compute budget instruction (tag ${data[0]}) is not allowed`);
    }

    if (!program.equals(RUNG_PROGRAM_ID)) return no(`instruction ${i}: program ${program.toBase58()} is not allowed`);
    const kind = RUNG_ALLOWED.find((k) => startsWith(data, k.disc));
    if (!kind) return no(`instruction ${i}: this Rung instruction is not allowed (only record_reference, set_level, close_reference)`);
    if (data.length !== kind.dataLen) return no(`instruction ${i}: ${kind.name} data is ${data.length} bytes, expected ${kind.dataLen}`);
    if (!kind.accounts.includes(accts.length)) return no(`instruction ${i}: ${kind.name} has ${accts.length} accounts, expected ${kind.accounts.join(" or ")}`);
    for (const [slot, a] of accts.entries()) {
      if (a === 0 && slot !== PAYER_SLOT) return no(`instruction ${i}: the relayer may appear only as the payer (account ${PAYER_SLOT}), found in account ${slot}`);
    }
    if (accts[PAYER_SLOT] !== 0) return no(`instruction ${i}: the payer slot of ${kind.name} is not the relayer`);
    if (kind.refPda && !keys[accts[2]].equals(referencePda(keys[accts[0]]))) {
      return no(`instruction ${i}: the reference account is not the ref_key's record PDA`);
    }
    rungCount++;
  }
  if (rungCount === 0) return no("no Rung instruction: nothing to pay for");

  let tx: Transaction;
  try {
    tx = Transaction.from(Uint8Array.from(bytes));
  } catch {
    return no("not a legacy transaction");
  }
  for (const s of tx.signatures) {
    if (s.publicKey.toBase58() === relayer.toBase58()) continue;
    if (!s.signature) return no(`signer ${s.publicKey.toBase58()} has not signed`);
  }
  let valid = false;
  try {
    valid = tx.verifySignatures(false);
  } catch {
    valid = false;
  }
  if (!valid) return no("a signature in the transaction does not verify");
  if (!sameBytes(Uint8Array.from(tx.serializeMessage()), Uint8Array.from(vt.message.serialize()))) return no("message changed while parsing");
  return tipLamports === undefined ? { ok: true, tx } : { ok: true, tx, tipLamports };
}

/**
 * Checks (with the mainnet tip rules when given), then co-signs with the relayer's signer. The
 * signer's work is checked too: the message must not change and the relayer's signature must
 * verify, whatever the signer is.
 */
export async function cosignBytes(bytes: Uint8Array, signer: RelayerSigner, tipRules: TipRules | null = null): Promise<{ ok: true; transaction: Uint8Array; tx: Transaction } | { ok: false; reason: string }> {
  const verdict = checkCosign(bytes, signer.publicKey, tipRules);
  if (!verdict.ok) return verdict;
  const { tx } = verdict;
  const before = Uint8Array.from(tx.serializeMessage());
  await signer.sign(tx);
  if (!sameBytes(Uint8Array.from(tx.serializeMessage()), before)) return no("internal: the message changed while signing");
  let out: Uint8Array;
  try {
    out = Uint8Array.from(tx.serialize({ requireAllSignatures: true, verifySignatures: true }));
  } catch {
    return no("internal: the relayer's signature is missing or does not verify");
  }
  return { ok: true, transaction: out, tx };
}
