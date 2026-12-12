// Test helpers: a ServiceEnv built by hand (in-memory relayer, in-memory state, fake fetch) and a `fetch` that goes
// straight into `handle`, so the browser client can be driven against the real routes without a socket.
import { JITO_HOSTS } from "@rung/client";

import { defaultLimits, handle, keypairSigner, memoryState } from "../../src/index.ts";

export const BASE = "http://127.0.0.1:5190";

export function testEnv(o = {}) {
  return {
    network: o.network ?? "devnet",
    rpcUrl: o.rpcUrl ?? "https://api.devnet.solana.com/",
    rpcFallbackUrl: o.rpcFallbackUrl,
    rpcFallbackRejected: o.rpcFallbackRejected,
    relayer: o.signer ?? keypairSigner(o.relayer),
    relayerEphemeral: o.ephemeral ?? false,
    coingeckoApiKey: o.coingeckoApiKey,
    limits: { ...defaultLimits(), ...(o.limits ?? {}) },
    jitoHosts: o.jitoHosts ?? [...JITO_HOSTS],
    ladderPrior: o.ladderPrior ?? "W1",
    allowedHosts: o.allowedHosts,
    allowedOrigins: o.allowedOrigins ?? [],
    now: o.now ?? Date.now,
    fetch: o.fetch ?? (async (url) => { throw new Error(`unexpected fetch ${url}`); }),
    state: o.state ?? memoryState(),
    log: o.log ?? (() => {}),
    waitUntil: o.waitUntil,
    timer: o.timer,
  };
}

/** A fetch whose every request is answered by `handle(request, env)`. */
export const serviceFetch = (env, base = BASE) => (input, init) => handle(new Request(new URL(String(input), base), init), env);

/** POST a JSON body (or a raw string) to the service. */
export const postTo = (env, path, body, headers = {}, base = BASE) =>
  handle(new Request(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), env);

export const getFrom = (env, path, headers = {}, base = BASE) => handle(new Request(`${base}${path}`, { headers }), env);

export const reply = (id, result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
