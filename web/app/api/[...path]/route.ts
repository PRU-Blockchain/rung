// Every /api/* request of the site goes to the backend in ../service (`handle`), which answers with
// JSON. The backend's settings come from server-side environment variables prefixed RUNG_ (see
// .env.example); none of them is ever sent to the browser.
//
// One in-memory state per server instance (rate limits, the CoinGecko cache and budget, Jito's
// region spacing): on a serverless host each instance has its own (service/README.md, "What
// persists"). Route handlers run on the Node.js runtime by default; the backend needs it (it is
// never switched to the edge runtime, and with cacheComponents the `runtime` option is not set).

import { after } from "next/server";

import { type ServiceEnv, handle, memoryState, serviceEnvFromVars } from "@rung/service";
import { relayerFromVars } from "@rung/service/relayer";

const PREFIX = "RUNG_";
const state = memoryState();
let built: { env: ServiceEnv } | { error: string } | undefined;

/** The backend's environment, built once per instance at the first request (not at build time). */
function serviceEnv() {
  if (!built) {
    try {
      const relayer = relayerFromVars(process.env, PREFIX);
      const env = serviceEnvFromVars(process.env, {
        relayer: relayer.signer,
        relayerEphemeral: relayer.ephemeral,
        state,
        prefix: PREFIX,
        log: (line) => console.log(`[rung-api] ${line}`),
        waitUntil: (p) => after(p),
      });
      built = { env };
    } catch (e) {
      built = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return built;
}

async function dispatch(request: Request): Promise<Response> {
  const b = serviceEnv();
  if ("error" in b) {
    return Response.json({ error: `the API is not configured: ${b.error}` }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  return handle(request, b.env);
}

export const GET = dispatch;
export const POST = dispatch;

/**
 * The most seconds one /api call may run: 60, the highest Vercel allows on its Hobby plan without Fluid compute (whose
 * default is 10 s; with Fluid compute the limit is higher). Each upstream call is bounded on its own (RPC 2 s, Jito 2.5 s,
 * CoinGecko 4 s per try, service/src); a route that chains several (the ladder and the replay on a cold instance: the
 * network check, the market reads, two pages of trades) can pass 10 s in the worst case, never 60.
 */
export const maxDuration = 60;
