// The Solana RPC behind the backend: which network it must be, which JSON-RPC methods a browser
// may send through /api/rpc, and the forwarder whose answers and errors never carry the RPC URL
// (it may hold a key).

import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH, hideRpc } from "../../scripts/network.ts";

export { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH, hideRpc };

export type Network = "devnet" | "mainnet";

/** JSON-RPC methods the page and the sender use (web3.js Connection calls of client/src and client/src/web). */
export const RPC_METHODS: ReadonlySet<string> = new Set([
  "getGenesisHash",
  "getSlot",
  "getBlockHeight",
  // Read-only: the confirmed block height with its own slot, in one answer (the buy loop's expiry bound).
  "getEpochInfo",
  "getLatestBlockhash",
  "getAccountInfo",
  "getMultipleAccounts",
  "getBalance",
  "getMinimumBalanceForRentExemption",
  "getSignatureStatuses",
  "getTransaction",
  "simulateTransaction",
  "sendTransaction",
]);

/**
 * Mainnet: the same reads and simulations, and NO send. The buy goes to Jito through /api/jito;
 * relayed transactions go through /api/relay, which sends only what the co-sign rules accept.
 */
export const MAINNET_RPC_METHODS: ReadonlySet<string> = new Set([...RPC_METHODS].filter((m) => m !== "sendTransaction"));

export const MAX_BATCH = 20;

/** A JSON-RPC request (single or batch) whose every method is allowed. */
export function checkRpcRequest(body: unknown, methods: ReadonlySet<string> = RPC_METHODS): { ok: true } | { ok: false; reason: string } {
  const list = Array.isArray(body) ? body : [body];
  if (list.length === 0 || list.length > MAX_BATCH) return { ok: false, reason: `batch must hold 1..${MAX_BATCH} requests` };
  for (const r of list) {
    if (!r || typeof r !== "object" || r.jsonrpc !== "2.0" || typeof r.method !== "string") return { ok: false, reason: "not a JSON-RPC 2.0 request" };
    if (!methods.has(r.method)) return { ok: false, reason: `method ${r.method} is not forwarded by this server` };
  }
  return { ok: true };
}

export function networkOf(value: string | undefined): Network {
  if (value === undefined || value === "" || value === "devnet") return "devnet";
  if (value === "mainnet") return "mainnet";
  throw new Error('NETWORK must be "devnet" (the default) or "mainnet"');
}

export function checkGenesis(network: Network, genesis: string): void {
  if (network === "devnet" && genesis !== DEVNET_GENESIS_HASH) throw new Error(`the RPC is not devnet (genesis ${genesis}); refusing to start`);
  if (network === "mainnet" && genesis !== MAINNET_GENESIS_HASH) throw new Error(`the RPC is not mainnet (genesis ${genesis}); refusing to start`);
}

export const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";

/** A devnet RPC URL: refused, before any request, when it names mainnet. The genesis hash decides the rest. Never echoes the URL. */
export function checkRpcUrl(text: string, name = "RPC_URL"): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${name} must be http(s)`);
  if (url.hostname.toLowerCase().includes("mainnet")) throw new Error(`${name} names mainnet; refused before any request`);
  return url;
}

/** A mainnet RPC URL: required, https, not on this machine (a fork reports mainnet's genesis hash), not devnet. Never echoed. */
export function checkMainnetRpcUrl(text: string | undefined, name = "RPC_URL"): URL {
  if (!text) throw new Error(`${name} is not set (mainnet mode has no default RPC)`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  if (url.protocol !== "https:") throw new Error(`${name} must be https`);
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" || host.endsWith(".localhost")) {
    throw new Error(`${name} is on this machine: a fork reports mainnet's genesis hash but is not mainnet; refused`);
  }
  if (/devnet|testnet/.test(host)) throw new Error(`${name} names devnet or testnet; refused`);
  return url;
}

export interface Forwarded {
  status: number;
  body: string;
}
export type Forwarder = (bodyText: string) => Promise<Forwarded>;
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Forwards a JSON-RPC body to `url`. Errors never carry the URL: the answer loses the URL and
 * every piece of it that can be a key (query values, long path segments).
 */
export function makeForwarder(url: string | URL, fetchFn: FetchFn = fetch, label = "RPC"): Forwarder {
  const target = String(url);
  return async (bodyText) => {
    let res: Response;
    try {
      res = await fetchFn(target, { method: "POST", headers: { "content-type": "application/json" }, body: bodyText });
    } catch {
      return { status: 502, body: JSON.stringify({ error: `the ${label} could not be reached` }) };
    }
    const text = await res.text().catch(() => "");
    return { status: res.status, body: hideRpc(text.split(target).join("(rpc)"), target) };
  };
}

/** The RPC was busy or unreachable (HTTP 429 or 5xx): worth asking again, and says nothing about its network. */
export class RpcBusyError extends Error {}

export async function genesisHashVia(forward: Forwarder): Promise<string> {
  const r = await forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }));
  if (r.status === 429 || r.status >= 500) throw new RpcBusyError(`the RPC answered HTTP ${r.status} to getGenesisHash`);
  if (r.status !== 200) throw new Error(`the RPC answered HTTP ${r.status} to getGenesisHash`);
  let answer: { result?: unknown };
  try {
    answer = JSON.parse(r.body);
  } catch {
    throw new Error("the RPC's answer to getGenesisHash is not JSON");
  }
  if (typeof answer.result !== "string") throw new Error("the RPC gave no genesis hash");
  return answer.result;
}

/** One JSON-RPC call through a forwarder (whose answers never carry the URL). */
export async function rpcCall<T = any>(forward: Forwarder, method: string, params?: unknown[]): Promise<T> {
  const out = await forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  let answer: { result?: T; error?: { message?: string } };
  try {
    answer = JSON.parse(out.body);
  } catch {
    throw new Error(`the RPC answered HTTP ${out.status} to ${method}, not JSON`);
  }
  if (answer?.error) throw new Error(`the RPC refused ${method}: ${answer.error.message ?? JSON.stringify(answer.error)}`);
  if (out.status !== 200) throw new Error(`the RPC answered HTTP ${out.status} to ${method}`);
  return answer.result as T;
}
