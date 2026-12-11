// Reads one real Rung buy from the chain and prints the values the site's wallet-less demo plays
// (web/lib/demo-buy.ts `DEMO_BUY`), each with where it came from. Read-only: one `getTransaction`
// call to a public RPC (no key), at most 3 tries when the RPC is busy. Nothing is signed or sent.
//
// The decoding is the client library's own: `decodeBuyDirectData` for the signed `buy_direct`
// arguments, `parseEvents` for the program's `DirectFilled` event.
//
// Usage (from the client folder, so tsx and @solana/web3.js resolve):
//   cd client && node --import tsx ../measure/demo-buy.mjs [signature] [--rpc URL] [--file saved-getTransaction.json]
// Default signature: the PumpSwap buy of 11 Dec 2026 the demo replays. --file reads a saved answer instead of the RPC.
import fs from "node:fs";

import { JITO_DONT_FRONT, PublicKey, RUNG_PROGRAM_ID, base58Decode, decodeBuyDirectData, parseEvents } from "../client/src/index.ts";

const SIGNATURE = "SiPe8UqQ8CHmuYPkE6S8b9phuFKgtoirMuShUVKZrGKYqbawBW4af6881E8Je1NnLTZypexR5FhV4fCjoQQBy6i";
const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const signature = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : SIGNATURE;
const rpc = arg("--rpc") ?? "https://api.mainnet-beta.solana.com";
const file = arg("--file");

async function getTransaction() {
  if (file) return JSON.parse(fs.readFileSync(file, "utf8"));
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }] });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body });
    if (res.status === 429 || res.status >= 500) {
      if (attempt === 3) throw new Error(`the RPC answered HTTP ${res.status} three times; stopped`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    return res.json();
  }
}

const answer = await getTransaction();
const tx = answer?.result;
if (!tx) throw new Error(`no transaction: ${JSON.stringify(answer?.error ?? answer).slice(0, 300)}`);
if (tx.meta?.err) throw new Error(`the transaction failed on chain: ${JSON.stringify(tx.meta.err)}`);

const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey));
const user = keys[0];
const ixs = tx.transaction.message.instructions;
const buyIx = ixs.find((ix) => ix.programId === RUNG_PROGRAM_ID.toBase58() && decodeBuyDirectData(base58Decode(ix.data)));
if (!buyIx) throw new Error("no buy_direct instruction in this transaction");
const args = decodeBuyDirectData(base58Decode(buyIx.data));
const fill = parseEvents(tx.meta.logMessages ?? []).find((e) => e.name === "DirectFilled");
if (!fill) throw new Error("no DirectFilled event in the logs");
const mint = fill.mint.toBase58();

// Jito tip: the last instruction, a System transfer from the user, in a transaction that carries the jitodontfront marker
// (the client's `jitoTipIx` shape). Left out when the transaction has no such transfer.
const last = ixs.at(-1);
const marker = keys.includes(JITO_DONT_FRONT.toBase58());
const tip = marker && last?.program === "system" && last.parsed?.type === "transfer" && last.parsed.info.source === user ? BigInt(last.parsed.info.lamports) : null;

const tokenOf = (list) => list.find((b) => b.mint === mint && b.owner === user);
const post = tokenOf(tx.meta.postTokenBalances ?? []);
const pre = tokenOf(tx.meta.preTokenBalances ?? []);
const tokensReceived = BigInt(post?.uiTokenAmount.amount ?? 0) - BigInt(pre?.uiTokenAmount.amount ?? 0);

const out = {
  signature,
  slot: tx.slot,
  blockTime: tx.blockTime,
  user,
  mint,
  decimals: post?.uiTokenAmount.decimals ?? null,
  venue: args.venue,
  amountLamports: String(args.amount),
  expectedTokensSeen: String(args.expectedTokensSeen),
  seenQuoteReserve: String(args.seenQuoteReserve),
  seenBaseReserve: String(args.seenBaseReserve),
  capBps: args.capBps,
  rungsBps: args.rungsBps,
  signSlot: String(args.signSlot),
  validUntilSlot: String(args.validUntilSlot),
  refKey: new PublicKey(args.refKey).toBase58(),
  feeBps: args.feeBps,
  filled: {
    rungIndex: fill.rungIndex,
    rungBps: fill.rungBps,
    tokensBought: String(fill.tokensBought),
    lamportsSpent: String(fill.lamportsSpent),
    minTokensOut: String(fill.minTokensOut),
    referenceSlot: String(fill.referenceSlot),
    eventSlot: String(fill.slot),
    feeLamports: String(fill.feeLamports),
  },
  tokensReceived: String(tokensReceived),
  networkFeeLamports: String(tx.meta.fee),
  jitoTipLamports: tip === null ? null : String(tip),
  balanceBeforeLamports: String(tx.meta.preBalances[0]),
  balanceAfterLamports: String(tx.meta.postBalances[0]),
  computeUnits: tx.meta.computeUnitsConsumed ?? null,
};
console.log(JSON.stringify(out, null, 2));
