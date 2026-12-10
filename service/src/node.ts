// Node-only parts: loading the relayer key, the startup checks of a long-lived server, and the
// adapter from node:http to `handle`. server.mjs wires them; the Next.js route uses
// `relayerFromVars` only.

import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";

import { Keypair, REFERENCE_RECORD_LEN } from "@rung/client";

import { type EnvDeps, type EnvVars, type ServiceEnv, serviceEnvFromVars } from "./env.ts";
import { configOf, handle, markNetworkVerified } from "./handle.ts";
import { RELAYER_FEE_RESERVE_LAMPORTS, TIP_HARD_MAX_LAMPORTS, TIP_MIN_LAMPORTS } from "./mainnet.ts";
import { type LoadedRelayer, relayerFromVars } from "./relayer.ts";
import { checkGenesis, genesisHashVia, makeForwarder, rpcCall } from "./rpc.ts";

export { relayerFromVars };
export type { LoadedRelayer };

const sol = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, "");

/**
 * The checks of a long-lived server before it listens: the RPC's genesis hash must be the chosen
 * network's (otherwise this throws and the server must not start); then the relayer's address
 * and balance, a warning when it cannot pay for one record, and on mainnet Jito's tip accounts
 * and the default tip. Every line goes to `log`; none carries the RPC URL or a key.
 */
export async function prepareServer(o: { vars: EnvVars; deps: Omit<EnvDeps, "relayer" | "relayerEphemeral">; loadRelayer?: () => LoadedRelayer }) {
  const log = o.deps.log ?? (() => {});
  const env: ServiceEnv = serviceEnvFromVars(o.vars, { ...o.deps, relayer: { publicKey: Keypair.generate().publicKey, sign: () => undefined } });
  const forward = makeForwarder(env.rpcUrl, env.fetch, env.network === "mainnet" ? "mainnet RPC" : "devnet RPC");
  let genesis: string;
  try {
    genesis = await genesisHashVia(forward);
  } catch (e) {
    throw new Error(`genesis check failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  checkGenesis(env.network, genesis);
  log(env.network === "mainnet" ? `rpc: MAINNET confirmed (genesis ${genesis}); REAL SOL` : `rpc: devnet confirmed (genesis ${genesis})`);
  const relayer = (o.loadRelayer ?? (() => relayerFromVars(o.vars, o.deps.prefix ?? "")))();
  env.relayer = relayer.signer;
  env.relayerEphemeral = relayer.ephemeral;
  markNetworkVerified(env);

  const address = relayer.signer.publicKey.toBase58();
  try {
    const balance = BigInt((await rpcCall<{ value: number }>(forward, "getBalance", [address, { commitment: "confirmed" }])).value);
    const rent = BigInt(await rpcCall<number>(forward, "getMinimumBalanceForRentExemption", [REFERENCE_RECORD_LEN]));
    log(`relayer: ${address}; balance ${balance} lamports (${sol(balance)} SOL); key from ${relayer.source}${relayer.ephemeral && env.network === "mainnet" ? "; EPHEMERAL (buying disabled)" : ""}`);
    const need = rent + RELAYER_FEE_RESERVE_LAMPORTS;
    if (balance < need) {
      log(`WARNING: the relayer cannot pay for one record: it holds ${balance} lamports; one record needs ${rent} rent + about ${RELAYER_FEE_RESERVE_LAMPORTS} in fees (${need}). Without a record the buy is limited to rung 0.`);
    }
  } catch (e) {
    log(`relayer: ${address}; balance unknown (${e instanceof Error ? e.message : String(e)})`);
  }

  if (env.network === "mainnet") {
    const config = await configOf(env);
    if (config.tipAccounts.length === 0) log("WARNING: Jito's tip accounts could not be read: buying is disabled (sign-only still works)");
    log(`jito: ${env.jitoHosts.map((h) => h.split(".")[0]).join(", ")}; ${config.tipAccounts.length} Jito tip accounts; default tip ${config.defaultTipLamports} lamports`);
    log(
      `limits: amount at most ${env.limits.maxAmountLamports} lamports (${sol(env.limits.maxAmountLamports)} SOL); tip ${TIP_MIN_LAMPORTS}..${TIP_HARD_MAX_LAMPORTS} lamports; co-signs ${env.limits.cosign.map((l) => `${l.max} per ${l.windowMs / 1000} s`).join(", ")}`,
    );
    log(`relayed road: the record and a raise's set_level go to Jito only, as bundles of one (not visible before they land); a cancel goes to Jito AND through the RPC; relayer tip at most ${env.limits.relayerTipMaxLamports} lamports (RELAYER_TIP_MAX_LAMPORTS)`);
  } else {
    log(`limits: amount at most ${env.limits.maxAmountLamports} lamports (checked by the page on devnet); co-signs ${env.limits.cosign.map((l) => `${l.max} per ${l.windowMs / 1000} s`).join(", ")}`);
  }
  log(`ladder: history from the CoinGecko onchain API ${env.coingeckoApiKey ? "(key set)" : "(no key: ladders without history)"}; prior ${env.ladderPrior}`);
  return { env, network: env.network };
}

// --- node:http -------------------------------------------------------------------------------------

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

/** A file under `dir` for a GET path ("/" is index.html), or null: no dot-files, nothing outside `dir`. */
export function staticFile(dir: string, pathname: string): { body: Buffer; type: string } | null {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (rel.endsWith("/")) rel += "index.html";
  if (rel.split("/").some((part) => part.startsWith("."))) return null;
  const root = path.resolve(dir);
  const full = path.resolve(root, `.${rel}`);
  if (!full.startsWith(root + path.sep)) return null;
  try {
    if (!fs.statSync(full).isFile()) return null;
    return { body: fs.readFileSync(full), type: TYPES[path.extname(full).toLowerCase()] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

/** A node:http listener: /api/* goes to `handle`; other GETs to the static directory when one is given. */
export function nodeListener(env: ServiceEnv, options: { staticDir?: string } = {}) {
  const plain = (res: ServerResponse, status: number, obj: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify(obj));
  };
  return async (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host ?? "";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${host}`);
      if (!host || url.host !== host.toLowerCase()) throw new Error("host");
    } catch {
      return plain(res, 400, { error: "bad Host header or path" });
    }
    if (env.allowedHosts && !env.allowedHosts.includes(url.host)) return plain(res, 403, { error: "unexpected Host header" });
    if (!url.pathname.startsWith("/api/")) {
      if (req.method === "GET" && options.staticDir) {
        const f = staticFile(options.staticDir, url.pathname);
        if (f) {
          res.writeHead(200, { "content-type": f.type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
          return res.end(f.body);
        }
      }
      return plain(res, 404, { error: "not found" });
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(url, {
      method: req.method,
      headers,
      ...(hasBody ? { body: Readable.toWeb(req) as unknown as ReadableStream, duplex: "half" } : {}),
    } as RequestInit);
    const response = await handle(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  };
}
