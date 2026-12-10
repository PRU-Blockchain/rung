// How a website's buy reaches the chain, every call through its own backend (/api/...).
//
//  - mainnet: the library's `bundleTransport`. The buy goes ALONE as a Jito bundle of one through
//    /api/jito. The record and a raise's set_level, which carry the relayer's own tip, go ONLY as
//    bundles of one through /api/jito: seen before it lands, a record can be front-run. A cancel
//    goes as a bundle of one AND through /api/relay (the backend sends it over its RPC). The buy
//    never goes through an RPC send and is never paired.
//  - devnet: `preflightTransport` over the backend's RPC proxy (/api/rpc): simulate, then send.

import type { Connection } from "@solana/web3.js";

import { base64Encode } from "../bytes";
import { type Transport, bundleTransport, connectionPreflight, preflightTransport } from "../directSender";
import { type FetchLike, runtimeFetch } from "../jito";

const trim = (base: string) => base.replace(/\/+$/, "");

/**
 * The library's `bundleTransport` sends a lone buy as `sendTransaction` to
 * `/api/v1/transactions?bundleOnly=true` (a bundle of one). The backend forwards only
 * sendBundle, getBundleStatuses, getInflightBundleStatuses and getTipAccounts, so the lone buy is
 * sent as what it is: a `sendBundle` of one transaction (it too lands whole or not at all). A
 * sendTransaction WITHOUT bundleOnly would be an ordinary send: refused here.
 */
export function toBundleRequest(url: string, bodyText: string): string {
  const body = JSON.parse(bodyText) as { method?: unknown; id?: unknown; params?: unknown[] };
  if (body?.method !== "sendTransaction") return bodyText;
  if (!/[?&]bundleOnly=true(&|$)/.test(String(url))) throw new Error("refused: a sendTransaction without bundleOnly=true would be an ordinary send");
  const [tx, options] = (body.params ?? []) as [unknown, { encoding?: unknown } | undefined];
  if (typeof tx !== "string" || options?.encoding !== "base64") throw new Error("refused: the lone buy must be one base64 transaction");
  return JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, method: "sendBundle", params: [[tx], { encoding: "base64" }] });
}

/** A FetchLike for `bundleTransport`: every block-engine call goes to the backend's /api/jito. */
export function jitoFetch(base: string, fetchFn: FetchLike = runtimeFetch()): FetchLike {
  const target = `${trim(base)}/api/jito`;
  return (url, init = {}) => fetchFn(target, { method: "POST", headers: { "content-type": "application/json" }, body: toBundleRequest(url, init.body ?? "{}") });
}

/** `sendRelayed` for `bundleTransport`: a co-signed record or cancel, through the backend's /api/relay. */
export function httpSendRelayed(base: string, fetchFn: FetchLike = runtimeFetch()) {
  const target = `${trim(base)}/api/relay`;
  return async (raw: Uint8Array): Promise<string> => {
    const r = await fetchFn(target, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: base64Encode(raw) }) });
    let answer: { signature?: unknown; error?: unknown } = {};
    try {
      answer = (await r.json()) as typeof answer;
    } catch {
      answer = {};
    }
    if (!r.ok) throw new Error(`relay refused (HTTP ${r.status}): ${String(answer.error ?? "no reason")}`);
    return String(answer.signature ?? "");
  };
}

/** Mainnet: the library's Jito transport, every call through the backend. */
export function mainnetTransport(base: string, fetchFn: FetchLike = runtimeFetch()): Transport {
  return bundleTransport({ url: `${trim(base)}/api/jito`, fetch: jitoFetch(base, fetchFn), sendRelayed: httpSendRelayed(base, fetchFn) });
}

/** Devnet: simulate, then send, through the backend's RPC proxy (the `connection` points at /api/rpc). */
export function devnetTransport(connection: Connection): Transport {
  return preflightTransport(connectionPreflight(connection));
}
