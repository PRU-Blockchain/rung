// The website's own backend (service/, served under /api/), seen from the browser: the shapes
// of its answers and small typed callers. Every error the backend gives is JSON `{ error }`.

import { PublicKey, Transaction } from "@solana/web3.js";

import { base64Decode, base64Encode } from "../bytes";
import { type Relayer, RelayerRefusal } from "../directSender";
import { type FetchLike, runtimeFetch } from "../jito";

/** GET /api/config. Amounts are decimal strings of lamports. */
export interface ServiceConfig {
  network: "devnet" | "mainnet";
  programId: string;
  /** The relayer's address: the fee payer of the record, set_level and cancel transactions. */
  relayer: string;
  /** The most one buy may spend. Enforced by the server on mainnet (/api/jito); on devnet the page checks it. */
  maxAmountLamports: string;
  /** The user's Jito tip on the buy: min..max lamports. */
  minTipLamports: string;
  maxTipLamports: string;
  defaultTipLamports: string;
  /** Jito's tip accounts (mainnet; empty on devnet or when they could not be read). */
  tipAccounts: string[];
  /** False on mainnet when the relayer is ephemeral or Jito's tip accounts are unknown: only sign-only works. */
  buyEnabled: boolean;
  /** The relayer's own Jito tip on each relayed transaction (mainnet): at most this, by default that. */
  relayerTipMaxLamports: string;
  relayerTipDefaultLamports: string;
  dataSource: "CoinGecko onchain API";
}

/** POST /api/close-records. */
export interface CloseRecordsResult {
  slot: string;
  closed: { reference: string; signature: string }[];
  failed: { reference: string; error: string }[];
  waiting: { reference: string; closableAtSlot: string }[];
  /** Closable records left for the next call. */
  more: number;
}

const trim = (base: string) => base.replace(/\/+$/, "");
const errorOf = (answer: unknown) => String((answer as { error?: unknown } | null)?.error ?? "no reason");
const jsonOrEmpty = async (r: { json(): Promise<unknown> }) => {
  try {
    return await r.json();
  } catch {
    return {};
  }
};
const noVerify = { requireAllSignatures: false, verifySignatures: false };

/** GET /api/config. */
export async function fetchConfig(base: string, fetchFn: FetchLike = runtimeFetch()): Promise<ServiceConfig> {
  const r = await fetchFn(`${trim(base)}/api/config`);
  const answer = await jsonOrEmpty(r);
  if (!r.ok) throw new Error(`config: HTTP ${r.status}: ${errorOf(answer)}`);
  return answer as ServiceConfig;
}

/** A `Relayer` over the backend: GET /api/relayer once, then POST /api/cosign per transaction. */
export async function httpRelayer(base: string, fetchFn: FetchLike = runtimeFetch()): Promise<Relayer> {
  const b = trim(base);
  const res = await fetchFn(`${b}/api/relayer`);
  if (!res.ok) throw new Error(`relayer key: HTTP ${res.status}`);
  const { publicKey } = (await res.json()) as { publicKey: string };
  return {
    publicKey: new PublicKey(publicKey),
    async cosign(tx: Transaction) {
      const body = JSON.stringify({ transaction: base64Encode(Uint8Array.from(tx.serialize(noVerify))) });
      const r = await fetchFn(`${b}/api/cosign`, { method: "POST", headers: { "content-type": "application/json" }, body });
      const answer = (await jsonOrEmpty(r)) as { transaction?: unknown };
      // A 4xx (other than 408 and 429) is the co-sign rules' answer: the same bytes get it again. Anything else (a 5xx, a
      // 429, no answer) is the road's, and the sender may ask again.
      const why = `relayer refused (HTTP ${r.status}): ${errorOf(answer)}`;
      if (!r.ok) throw r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 ? new RelayerRefusal(why) : new Error(why);
      return Transaction.from(base64Decode(String(answer.transaction ?? "")));
    },
  };
}

/** POST /api/close-records: closes the relayer's expired reference records (rent back to the relayer). */
export async function closeRecords(base: string, fetchFn: FetchLike = runtimeFetch()): Promise<CloseRecordsResult> {
  const r = await fetchFn(`${trim(base)}/api/close-records`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const answer = await jsonOrEmpty(r);
  if (!r.ok) throw new Error(`close refused (HTTP ${r.status}): ${errorOf(answer)}`);
  return answer as CloseRecordsResult;
}

/** GET /api/ladder: the Auto ladder for one buy (see service/README.md for the payload). */
export async function fetchLadder(base: string, q: { mint: string; amountLamports: bigint | string; capBps?: number }, fetchFn: FetchLike = runtimeFetch()): Promise<unknown> {
  const params = [`mint=${encodeURIComponent(q.mint)}`, `amount=${encodeURIComponent(String(q.amountLamports))}`];
  if (q.capBps !== undefined) params.push(`cap=${q.capBps}`);
  const r = await fetchFn(`${trim(base)}/api/ladder?${params.join("&")}`);
  const answer = await jsonOrEmpty(r);
  if (!r.ok) throw new Error(`ladder: HTTP ${r.status}: ${errorOf(answer)}`);
  return answer;
}

/** GET /api/replay: the token's last real buys replayed under the Auto ladder and the market-cap table. */
export async function fetchReplay(base: string, q: { mint: string; buys?: number }, fetchFn: FetchLike = runtimeFetch()): Promise<unknown> {
  const params = [`mint=${encodeURIComponent(q.mint)}`];
  if (q.buys !== undefined) params.push(`buys=${q.buys}`);
  const r = await fetchFn(`${trim(base)}/api/replay?${params.join("&")}`);
  const answer = await jsonOrEmpty(r);
  if (!r.ok) throw new Error(`replay: HTTP ${r.status}: ${errorOf(answer)}`);
  return answer;
}
