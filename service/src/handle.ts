// The backend as one function: `handle(request, env)` with the standard Fetch API Request and
// Response, so the same code runs in a long-lived Node server (server.mjs) and in a Next.js route
// handler (web/app/api/[...path]/route.ts).
//
// Routes (all under /api/; see README.md for inputs and outputs):
//   GET  /api/config         network, program id, relayer, limits, Jito tip accounts and default tip, data source
//   GET  /api/relayer        { publicKey }
//   GET  /api/ladder         ?mint=&amount=<lamports>&cap=<bps>: the Auto ladder (getLadder)
//   GET  /api/replay         ?mint=&buys=<n>: the token's last real buys replayed (replayVenue)
//   GET  /api/active         one token that is trading now (CoinGecko megafilter), or null
//   POST /api/rpc            JSON-RPC to the RPC, allow-listed methods only (mainnet: no sendTransaction)
//   POST /api/cosign         { transaction } -> { transaction } co-signed, if the co-sign rules accept it
//   POST /api/relay          mainnet: { transaction } fully signed and passing the co-sign rules -> sent over the RPC
//   POST /api/jito           mainnet: JSON-RPC to Jito's block engine (four methods; one-transaction bundles)
//   POST /api/close-records  closes the relayer's expired reference records
// Every error is JSON `{ error: string }`, except on the two JSON-RPC routes (/api/rpc, /api/jito),
// whose refusals are JSON-RPC error objects because their callers (web3.js, the library's Jito
// transport) read that shape. No answer carries the RPC URL, the CoinGecko key or key material.
// POSTs must be application/json and, when the browser sends an Origin, come from the site's own
// origin (or one listed in ALLOWED_ORIGINS): another website open in the same browser cannot use
// the relayer or the RPC.

import { JITO_TIP_FLOOR_URL, PublicKey, RUNG_PROGRAM_ID, base64Decode, base64Encode, chooseJitoTip } from "@rung/client";
import { RELAYER_TIP_DEFAULT_LAMPORTS, TIP_HARD_MAX_LAMPORTS, TIP_MIN_LAMPORTS } from "@rung/client/web";

import { type TipRules, checkCosign, cosignBytes } from "./cosign-rules.ts";
import type { ServiceEnv } from "./env.ts";
import { makeChainReader } from "./ladder/chain.ts";
import { CoinGeckoError, makeCoinGeckoTrades } from "./ladder/coingecko.ts";
import { getLadder } from "./ladder/ladder-service.ts";
import { replayVenue } from "./ladder/replay.ts";
import type { LadderDeps } from "./ladder/types.ts";
import { checkBundle, checkJitoRequest, describeCosigned, makeJitoForwarder, parseTipAccounts } from "./mainnet.ts";
import { PRIORS } from "./priors.ts";
import { closeExpired, closeIfDue } from "./records.ts";
import { MAINNET_RPC_METHODS, RPC_METHODS, RpcBusyError, TIMED_OUT, checkGenesis, checkRpcRequest, genesisHashVia, hideRpc, makeFailoverForwarder, makeForwarder, rpcCall, withDeadline } from "./rpc.ts";
import { exclusive, rateLimiter } from "./state.ts";

export const MAX_BODY = { rpc: 256 * 1024, cosign: 8 * 1024, relay: 8 * 1024, jito: 32 * 1024, close: 1024 } as const;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HEADERS = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
/** Replay: how many of the latest buys, by default and at most. */
export const REPLAY_DEFAULT_BUYS = 50;
export const REPLAY_MAX_BUYS = 200;
/**
 * How far back the replay asks CoinGecko for trades (seconds): the last 15 minutes, then, while fewer buys than asked were
 * found, the last hour (one page, at most one call more; ladder/coingecko.ts `wider`). Never further: a token with no buy
 * in the last hour gets an empty result and, when one can be found, a token that trades now (`suggestion`).
 */
export const REPLAY_WINDOWS_SECONDS = [900, 3600] as const;
const windowWords = (s: number) => (s < 3600 ? `${s / 60} minutes` : s === 3600 ? "hour" : `${s / 3600} hours`);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Removes from a text everything secret this env knows: the RPC URL and its key-like pieces, the CoinGecko key. */
export function scrub(text: string, env: Pick<ServiceEnv, "rpcUrl" | "coingeckoApiKey" | "rpcFallbackUrl">): string {
  let out = hideRpc(text.split(env.rpcUrl).join("(rpc)"), env.rpcUrl);
  if (env.rpcFallbackUrl) out = hideRpc(out.split(env.rpcFallbackUrl).join("(rpc)"), env.rpcFallbackUrl);
  const key = env.coingeckoApiKey;
  if (key && key.length >= 4) out = out.split(key).join("[REDACTED]");
  return out;
}

const respond = (status: number, body: string) => new Response(body, { status, headers: HEADERS });
const jsonOf = (status: number, obj: unknown) => respond(status, JSON.stringify(obj));

async function readBody(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, "body too large");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "body too large");
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return new TextDecoder().decode(all);
}

// --- per-env helpers -------------------------------------------------------------------------------

const rpcLabel = (env: ServiceEnv) => (env.network === "mainnet" ? "mainnet RPC" : "devnet RPC");
/** The primary RPC alone (its own network check). */
const primaryOf = (env: ServiceEnv) => makeForwarder(env.rpcUrl, env.fetch, rpcLabel(env), { timer: env.timer });
/**
 * Every upstream RPC call: the primary, and the fallback (RUNG_RPC_URL_FALLBACK) once when the primary is busy, after a
 * 429 the other first for a short cool-down. The fallback only once its genesis hash matched (`fallbackReady`).
 */
const forwarderOf = (env: ServiceEnv) =>
  makeFailoverForwarder({
    primary: primaryOf(env),
    fallback: env.rpcFallbackUrl ? makeForwarder(env.rpcFallbackUrl, env.fetch, rpcLabel(env), { timer: env.timer }) : undefined,
    fallbackUsable: () => fallbackReady(env),
    now: env.now,
    state: env.state,
  });
const jitoOf = (env: ServiceEnv) => makeJitoForwarder({ hosts: env.jitoHosts, fetchFn: env.fetch, now: env.now, state: env.state, timer: env.timer });
/** Jito's tip floor (a GET, for the default tip): at most this long, then the minimum tip. */
const TIP_FLOOR_TIMEOUT_MS = 2_000;
const stamp = (env: ServiceEnv) => new Date(env.now()).toISOString();

/**
 * The RPC's network, checked once per state and URL (genesis hash). A busy RPC (HTTP 429 or 5xx) is asked
 * again a few times and, if it stays busy, remembered for 2 s only; a wrong network is remembered for 30 s.
 * Requests that arrive together share one check.
 */
type NetworkCheck = { ok: true } | { ok: false; until: number; error: string } | { pending: Promise<void> };
const verified = new WeakMap<object, Map<string, NetworkCheck>>();
const GENESIS_RETRY_WAITS_MS = [250, 750, 1500];
const BUSY_HOLD_MS = 2_000;
const WRONG_NETWORK_HOLD_MS = 30_000;
export function markNetworkVerified(env: ServiceEnv): void {
  let m = verified.get(env.state);
  if (!m) verified.set(env.state, (m = new Map()));
  m.set(`${env.network}|${env.rpcUrl}`, { ok: true });
}
async function genesisWithRetries(env: ServiceEnv): Promise<string> {
  const sleep = env.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await genesisHashVia(primaryOf(env));
    } catch (e) {
      if (!(e instanceof RpcBusyError) || attempt >= GENESIS_RETRY_WAITS_MS.length) throw e;
      await sleep(GENESIS_RETRY_WAITS_MS[attempt]);
    }
  }
}
/**
 * The fallback RPC's network, checked like the primary's (one genesis read, shared by requests that arrive together),
 * at the first request together with the primary's check. A fallback that fails it is not used for
 * `WRONG_NETWORK_HOLD_MS` (30 s), then checked again in the background; meanwhile the server works on the primary alone.
 * Its errors are never shown.
 */
const fallbackKey = (env: ServiceEnv) => `fallback|${env.network}|${env.rpcFallbackUrl}`;
function checkFallback(env: ServiceEnv): Promise<void> {
  const url = env.rpcFallbackUrl;
  if (!url) return Promise.resolve();
  let m = verified.get(env.state);
  if (!m) verified.set(env.state, (m = new Map()));
  const table = m;
  const key = fallbackKey(env);
  const known = table.get(key);
  if (known && "pending" in known) return known.pending;
  if (known?.ok || (known && !known.ok && env.now() < known.until)) return Promise.resolve();
  const pending = (async () => {
    try {
      checkGenesis(env.network, await genesisHashVia(makeForwarder(url, env.fetch, rpcLabel(env), { timer: env.timer })));
      table.set(key, { ok: true });
    } catch (e) {
      table.set(key, { ok: false, until: env.now() + WRONG_NETWORK_HOLD_MS, error: "" });
      env.log(`fallback RPC ignored: ${scrub(errText(e), env)}`);
    }
  })();
  table.set(key, { pending });
  return pending;
}
/** True once the fallback's network matched. Never waits: a check that is due starts in the background. */
async function fallbackReady(env: ServiceEnv): Promise<boolean> {
  if (!env.rpcFallbackUrl) return false;
  const known = verified.get(env.state)?.get(fallbackKey(env));
  if (known && "ok" in known && known.ok) return true;
  void checkFallback(env);
  return false;
}
/**
 * For GET /api/config: "none" (not set), "ready" (its network matched) or "ignored" (set but failed its URL check, its
 * network check, or did not answer; the reason is in the server log). Waits for a check that is due, which is bounded
 * by the forwarder's own time limit (RPC_FORWARD_TIMEOUT_MS).
 */
export async function fallbackStatusOf(env: ServiceEnv): Promise<"none" | "ready" | "ignored"> {
  if (env.rpcFallbackRejected) return "ignored";
  if (!env.rpcFallbackUrl) return "none";
  await checkFallback(env);
  const known = verified.get(env.state)?.get(fallbackKey(env));
  return known && "ok" in known && known.ok ? "ready" : "ignored";
}

async function ensureNetwork(env: ServiceEnv): Promise<void> {
  let m = verified.get(env.state);
  if (!m) verified.set(env.state, (m = new Map()));
  const table = m;
  const key = `${env.network}|${env.rpcUrl}`;
  const known = table.get(key);
  if (known && "pending" in known) return known.pending;
  if (known?.ok) return;
  if (known && !known.ok && env.now() < known.until) throw new HttpError(503, known.error);
  const pending = (async () => {
    // The fallback is checked alongside, never failing this check.
    const fallback = checkFallback(env);
    try {
      checkGenesis(env.network, await genesisWithRetries(env));
      await fallback;
      table.set(key, { ok: true });
    } catch (e) {
      const error = `the RPC could not be confirmed as ${env.network}: ${scrub(errText(e), env)}`;
      const hold = e instanceof RpcBusyError ? BUSY_HOLD_MS : WRONG_NETWORK_HOLD_MS;
      table.set(key, { ok: false, until: env.now() + hold, error });
      throw new HttpError(503, error);
    }
  })();
  table.set(key, { pending });
  return pending;
}

/** Jito's tip accounts (mainnet), read through the forwarder and kept for an hour; [] when unknown. */
export async function tipAccountsOf(env: ServiceEnv): Promise<PublicKey[]> {
  if (env.network !== "mainnet") return [];
  const cached = await env.state.get<string[]>("jito:tipAccounts");
  if (cached) return cached.map((a) => new PublicKey(a));
  if (await env.state.get<boolean>("jito:tipAccounts:failed")) return [];
  return exclusive(env.state, "jito:tipAccounts", async () => {
    const again = await env.state.get<string[]>("jito:tipAccounts");
    if (again) return again.map((a) => new PublicKey(a));
    let accounts: PublicKey[] = [];
    try {
      const out = await jitoOf(env)("getTipAccounts", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTipAccounts", params: [] }));
      accounts = parseTipAccounts(JSON.parse(out.body)?.result);
    } catch {
      accounts = [];
    }
    if (accounts.length > 0) await env.state.set("jito:tipAccounts", accounts.map((a) => a.toBase58()), 3_600_000);
    else await env.state.set("jito:tipAccounts:failed", true, 60_000);
    return accounts;
  });
}

/** The default Jito tip (mainnet): the median landed tip from Jito's tip floor, 1,000..20,000 lamports, kept 5 minutes. */
export async function defaultTipOf(env: ServiceEnv): Promise<bigint> {
  if (env.network !== "mainnet") return TIP_MIN_LAMPORTS;
  const cached = await env.state.get<string>("jito:defaultTip");
  if (cached) return BigInt(cached);
  let tip = TIP_MIN_LAMPORTS;
  let ttl = 60_000;
  try {
    const floor = await withDeadline(
      async (signal) => {
        const res = await env.fetch(JITO_TIP_FLOOR_URL, { signal });
        return res.ok ? chooseJitoTip(await res.json()) : null;
      },
      TIP_FLOOR_TIMEOUT_MS,
      env.timer,
    );
    if (floor !== TIMED_OUT && floor !== null) {
      tip = floor;
      ttl = 300_000;
    }
  } catch {
    tip = TIP_MIN_LAMPORTS;
  }
  if (tip > TIP_HARD_MAX_LAMPORTS) tip = TIP_HARD_MAX_LAMPORTS;
  await env.state.set("jito:defaultTip", String(tip), ttl);
  return tip;
}

const tipRulesOf = async (env: ServiceEnv): Promise<TipRules | null> =>
  env.network === "mainnet" ? { tipAccounts: await tipAccountsOf(env), maxTipLamports: env.limits.relayerTipMaxLamports } : null;

/** GET /api/config. */
export async function configOf(env: ServiceEnv) {
  const [tipAccounts, rpcFallback] = await Promise.all([tipAccountsOf(env), fallbackStatusOf(env)]);
  return {
    network: env.network,
    programId: RUNG_PROGRAM_ID.toBase58(),
    relayer: env.relayer.publicKey.toBase58(),
    maxAmountLamports: String(env.limits.maxAmountLamports),
    minTipLamports: String(TIP_MIN_LAMPORTS),
    maxTipLamports: String(TIP_HARD_MAX_LAMPORTS),
    defaultTipLamports: String(await defaultTipOf(env)),
    tipAccounts: tipAccounts.map((k) => k.toBase58()),
    buyEnabled: env.network === "mainnet" ? !env.relayerEphemeral && tipAccounts.length > 0 : true,
    relayerTipMaxLamports: String(env.limits.relayerTipMaxLamports),
    relayerTipDefaultLamports: String(RELAYER_TIP_DEFAULT_LAMPORTS),
    dataSource: "CoinGecko onchain API" as const,
    /** Whether the second RPC (RUNG_RPC_URL_FALLBACK) is in use; never its URL. */
    rpcFallback,
  };
}

/** Closes the relayer's expired records now (POST /api/close-records, the server's timer). */
export function closeRecordsNow(env: ServiceEnv, how = "manual") {
  return closeExpired({ forward: forwarderOf(env), relayer: env.relayer, log: env.log, now: env.now }, how);
}

/** The ladder's and the replay's dependencies over this env (RPC through the forwarder, CoinGecko with the env's key and state). */
export function ladderDepsOf(env: ServiceEnv): LadderDeps {
  const forward = forwarderOf(env);
  const chain = makeChainReader((method, params) => rpcCall(forward, method, params), { now: env.now });
  return { readMarket: chain.readMarket, fetchTrades: coingeckoOf(env).fetchTrades, now: env.now, prior: PRIORS[env.ladderPrior] };
}

/** The CoinGecko adapter over this env: its key, its state (cache and budget), its fetch and clock. */
const coingeckoOf = (env: ServiceEnv) => makeCoinGeckoTrades({ apiKey: env.coingeckoApiKey, state: env.state, fetch: env.fetch as typeof fetch, now: env.now, ...env.limits.coingecko });

// --- routes ----------------------------------------------------------------------------------------

async function rpcRoute(env: ServiceEnv, body: any): Promise<Response> {
  const check = checkRpcRequest(body, env.network === "mainnet" ? MAINNET_RPC_METHODS : RPC_METHODS);
  if (!check.ok) return jsonOf(400, { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: check.reason } });
  // The proxy is public: its own limit keeps a stranger from spending the provider's quota.
  const lim = await rateLimiter(env.state, "rpc", env.limits.rpc, env.now).take();
  if (!lim.ok) {
    const id = Array.isArray(body) ? (body[0]?.id ?? null) : (body?.id ?? null);
    return jsonOf(429, { jsonrpc: "2.0", id, error: { code: -32005, message: `RPC proxy rate limit reached (${lim.limit} for the whole server); retry in ${Math.ceil(lim.retryAfterMs / 1000)} s` } });
  }
  await ensureNetwork(env);
  const out = await forwarderOf(env)(JSON.stringify(body));
  return respond(out.status, out.body);
}

async function cosignRoute(env: ServiceEnv, body: any): Promise<Response> {
  const limiter = rateLimiter(env.state, "cosign", env.limits.cosign, env.now);
  return exclusive(env.state, "rate:cosign", async () => {
    const lim = await limiter.check();
    if (!lim.ok) {
      env.log(`${stamp(env)} cosign refused: rate limit (${lim.limit})`);
      return tooMany("co-sign", lim);
    }
    // A serverless host has no timer: the relayer's expired records are closed from here, at most once per 2 minutes.
    const cleanup = closeIfDue({
      state: env.state,
      now: env.now,
      log: env.log,
      run: async () => {
        await ensureNetwork(env);
        return closeRecordsNow(env, "auto");
      },
    });
    const background = cleanup.then(
      (p) => p ?? undefined,
      (e) => env.log(`${stamp(env)} auto-close failed: ${scrub(errText(e), env)}`),
    );
    env.waitUntil?.(background);
    const b64 = typeof body?.transaction === "string" ? body.transaction.trim() : "";
    if (!b64 || !B64.test(b64)) return jsonOf(400, { error: 'body must be { "transaction": "<base64>" }' });
    const verdict = await cosignBytes(base64Decode(b64), env.relayer, await tipRulesOf(env));
    if (!verdict.ok) {
      env.log(`${stamp(env)} cosign refused: ${verdict.reason}`);
      return jsonOf(400, { error: verdict.reason });
    }
    await limiter.hit();
    env.log(`${stamp(env)} cosign ok: ${describeCosigned(verdict.tx)}`);
    return jsonOf(200, { transaction: base64Encode(verdict.transaction) });
  });
}

const tooMany = (what: string, lim: { limit: string; retryAfterMs: number }) =>
  jsonOf(429, { error: `${what} rate limit reached (${lim.limit} for the whole server); retry in ${Math.ceil(lim.retryAfterMs / 1000)} s` });

async function relayRoute(env: ServiceEnv, body: any): Promise<Response> {
  const lim = await rateLimiter(env.state, "relay", env.limits.relay, env.now).take();
  if (!lim.ok) return tooMany("relay", lim);
  const b64 = typeof body?.transaction === "string" ? body.transaction.trim() : "";
  if (!b64 || !B64.test(b64)) return jsonOf(400, { error: 'body must be { "transaction": "<base64>" }' });
  const bytes = base64Decode(b64);
  const verdict = checkCosign(bytes, env.relayer.publicKey, await tipRulesOf(env));
  if (!verdict.ok) return jsonOf(400, { error: verdict.reason });
  let complete = false;
  try {
    complete = verdict.tx.verifySignatures(true);
  } catch {
    complete = false;
  }
  if (!complete) return jsonOf(400, { error: "not fully signed: only a transaction co-signed by this relayer is relayed" });
  await ensureNetwork(env);
  try {
    const signature = await rpcCall<string>(forwarderOf(env), "sendTransaction", [base64Encode(bytes), { encoding: "base64", preflightCommitment: "processed" }]);
    env.log(`${stamp(env)} relay: ${describeCosigned(verdict.tx)}`);
    return jsonOf(200, { signature });
  } catch (e) {
    return jsonOf(502, { error: scrub(errText(e), env) });
  }
}

async function jitoRoute(env: ServiceEnv, body: any): Promise<Response> {
  const id = body?.id ?? null;
  const refuse = (message: string) => jsonOf(400, { jsonrpc: "2.0", id, error: { code: -32601, message } });
  const check = checkJitoRequest(body);
  if (!check.ok) return refuse(check.reason);
  let verdict: ReturnType<typeof checkBundle> | null = null;
  if (body.method === "sendBundle") {
    const tipAccounts = await tipAccountsOf(env);
    if (env.relayerEphemeral || tipAccounts.length === 0) return refuse("buying is disabled on this server (ephemeral relayer or no Jito tip accounts)");
    verdict = checkBundle(body.params[0], {
      relayer: env.relayer.publicKey,
      maxAmountLamports: env.limits.maxAmountLamports,
      maxTipLamports: TIP_HARD_MAX_LAMPORTS,
      tipAccounts,
      relayerTipMaxLamports: env.limits.relayerTipMaxLamports,
    });
    if (!verdict.ok) {
      env.log(`${stamp(env)} jito sendBundle refused: ${verdict.reason}`);
      return refuse(verdict.reason);
    }
  }
  const kind = verdict?.ok ? verdict.kind : undefined;
  const out = await jitoOf(env)(body.method, JSON.stringify({ jsonrpc: "2.0", id, method: body.method, params: body.params ?? [] }), { kind });
  if (verdict?.ok) env.log(`${stamp(env)} jito sendBundle (${verdict.describe}) -> ${out.host ? out.host.split(".")[0] : "not sent"}: HTTP ${out.status}`);
  return respond(out.status, out.body);
}

async function closeRoute(env: ServiceEnv): Promise<Response> {
  const lim = await rateLimiter(env.state, "close", env.limits.close, env.now).take();
  if (!lim.ok) return tooMany("close", lim);
  await ensureNetwork(env);
  try {
    return jsonOf(200, await closeRecordsNow(env, "manual"));
  } catch (e) {
    return jsonOf(502, { error: scrub(errText(e), env) });
  }
}

const mintOf = (url: URL) => {
  const mint = (url.searchParams.get("mint") ?? "").trim();
  if (!BASE58.test(mint)) throw new HttpError(400, "mint is not a base58 address");
  return mint;
};

/** A chain failure: 404 when the mint has no venue, 502 otherwise. */
const chainError = (e: unknown, env: ServiceEnv) => {
  if (e instanceof RangeError) return new HttpError(400, e.message);
  const text = scrub(errText(e), env);
  return new HttpError(/^no venue for this mint/.test(text) ? 404 : 502, text);
};

async function ladderRoute(env: ServiceEnv, url: URL): Promise<Response> {
  const mint = mintOf(url);
  const amount = url.searchParams.get("amount");
  if (amount === null || amount.trim() === "") throw new HttpError(400, "amount (lamports) is required");
  const capText = url.searchParams.get("cap");
  const capBps = capText === null || capText.trim() === "" ? undefined : Number(capText);
  await ensureNetwork(env);
  try {
    return jsonOf(200, await getLadder({ mint, amountLamports: amount.trim(), capBps }, ladderDepsOf(env)));
  } catch (e) {
    throw chainError(e, env);
  }
}

async function replayRoute(env: ServiceEnv, url: URL): Promise<Response> {
  const mint = mintOf(url);
  const buysText = url.searchParams.get("buys");
  const buys = buysText === null || buysText.trim() === "" ? REPLAY_DEFAULT_BUYS : Number(buysText);
  if (!Number.isInteger(buys) || buys < 1 || buys > REPLAY_MAX_BUYS) throw new HttpError(400, `buys must be a whole number in 1..${REPLAY_MAX_BUYS}`);
  await ensureNetwork(env);
  const deps = ladderDepsOf(env);
  const forward = forwarderOf(env);
  const chain = makeChainReader((method, params) => rpcCall(forward, method, params), { now: env.now });
  let venue: Awaited<ReturnType<typeof chain.readVenue>>;
  let createdUnix: number | null = null;
  try {
    venue = await chain.readVenue(mint);
    // a curve's age decides whether the rule treats it as young at each replayed buy
    if (venue.venue === "curve") createdUnix = (await chain.readMarket(mint, { amountLamports: 10_000_000n })).createdUnix ?? null;
  } catch (e) {
    throw chainError(e, env);
  }
  const reasons: string[] = [];
  // Pools are replayed with the constant product the chain reports now: the pair estimate from the rows alone can be far
  // off on pools whose rows are all tiny trades. Curves use the protocol constant (exact on standard curves).
  let k: number | undefined;
  let kSource: string;
  if (venue.venue === "pool") {
    if (venue.k !== null) {
      k = venue.k;
      kSource = `chain (pool reserves at slot ${venue.slot})`;
    } else {
      kSource = "row pairs (the chain's constant product could not be read)";
      reasons.push(`the pool's constant product could not be read from the chain (${scrub(venue.kError ?? "unknown reason", env)}); prices were rebuilt from pairs of rows`);
    }
  } else {
    kSource = "protocol constant (standard pump.fun curve)";
  }
  const market = { venue: venue.venue, venueAddress: venue.venueAddress };
  // pools with k: PumpSwap's fee model, FeeConfig read with the pool's balances (reconstruct.ts)
  const poolFeeConfig = venue.venue === "pool" && k !== undefined ? venue.poolFeeConfig : undefined;
  const isMayhemPool = venue.venue === "pool" && venue.isMayhem === true;
  // The last `buys` buys: the window widens step by step until that many are found. A window that could not be read
  // whole (a limit held the call back, or one page did not reach its start) is the last one tried.
  const nowUnix = Math.floor(env.now() / 1000);
  let rows: Awaited<ReturnType<typeof deps.fetchTrades>> = [];
  let result: ReturnType<typeof replayVenue> = null;
  let used: { sinceUnix: number; windowSeconds: number | null } = { sinceUnix: nowUnix - REPLAY_WINDOWS_SECONDS[0], windowSeconds: REPLAY_WINDOWS_SECONDS[0] };
  for (let i = 0; i < REPLAY_WINDOWS_SECONDS.length; i++) {
    const seconds = REPLAY_WINDOWS_SECONDS[i];
    const sinceUnix = nowUnix - seconds;
    let covered = sinceUnix;
    try {
      rows = await deps.fetchTrades(venue.venueAddress, { sinceUnix, wider: i > 0, onCovered: (s) => (covered = s) });
    } catch (e) {
      if (i > 0) break; // the wider window could not be read: the narrower one stands
      const why = e instanceof CoinGeckoError ? e.message : errText(e);
      throw new HttpError(503, `the trade history is unavailable (CoinGecko onchain API): ${scrub(why, env)}`);
    }
    used = covered > sinceUnix ? { sinceUnix: covered, windowSeconds: null } : { sinceUnix, windowSeconds: seconds };
    result = replayVenue(rows, { venue: market.venue, createdUnix, isMayhem: isMayhemPool }, { prior: deps.prior, lastBuys: buys, k, poolFeeConfig, perBuy: true });
    if ((result?.rungAuto.buys ?? 0) >= buys || covered > sinceUnix) break;
  }
  if (isMayhemPool && result?.method.endsWith("fee model")) reasons.push("mayhem pool: PumpSwap's fee model is not valid there, prices are approximate");
  if (result?.method.startsWith("token tracking")) reasons.push("mayhem curve: the agent's trades break constant product, prices were tracked from token amounts");
  if (result?.method.startsWith("average-price")) reasons.push("no usable pair of rows: prices are the trades' average prices");
  const found = result?.rungAuto.buys ?? 0;
  // No buy to replay: one token that trades now, from CoinGecko (kept 60 s in the state). Its failure leaves it out.
  const suggestion = found === 0 ? await coingeckoOf(env).activeToken().catch(() => null) : null;
  return jsonOf(200, {
    mint,
    venue: market.venue,
    venueAddress: market.venueAddress,
    requestedBuys: buys,
    buys: found,
    ...(suggestion && suggestion.mint !== mint ? { suggestion } : {}),
    k: { source: kSource, value: k ?? null },
    approximate: reasons.length > 0 || Boolean(result?.approximate),
    approximateReasons: reasons,
    result,
    ...(result ? {} : { reason: `no SOL-quoted trades of this venue ${used.windowSeconds === null ? `since ${new Date(used.sinceUnix * 1000).toISOString()}` : `in the last ${windowWords(used.windowSeconds)}`}` }),
    data: { source: "CoinGecko onchain API", rowsReceived: rows.length, sinceUnix: used.sinceUnix, windowSeconds: used.windowSeconds },
  });
}

const GETS: Record<string, (env: ServiceEnv, url: URL) => Promise<Response>> = {
  "/api/config": async (env) => jsonOf(200, await configOf(env)),
  "/api/relayer": async (env) => jsonOf(200, { publicKey: env.relayer.publicKey.toBase58() }),
  "/api/ladder": ladderRoute,
  "/api/replay": replayRoute,
  // One token trading now on a venue Rung buys on (CoinGecko megafilter, kept 60 s), or null. The demo's starting token.
  "/api/active": async (env) => jsonOf(200, { token: await coingeckoOf(env).activeToken().catch(() => null), source: "CoinGecko onchain API" }),
};

const POSTS: Record<string, { limit: number; mainnetOnly?: boolean; run: (env: ServiceEnv, body: any) => Promise<Response> }> = {
  "/api/rpc": { limit: MAX_BODY.rpc, run: rpcRoute },
  "/api/cosign": { limit: MAX_BODY.cosign, run: cosignRoute },
  "/api/relay": { limit: MAX_BODY.relay, mainnetOnly: true, run: relayRoute },
  "/api/jito": { limit: MAX_BODY.jito, mainnetOnly: true, run: jitoRoute },
  "/api/close-records": { limit: MAX_BODY.close, run: (env) => closeRoute(env) },
};

/** One request in, one response out. Never throws. */
export async function handle(request: Request, env: ServiceEnv): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (env.allowedHosts && !env.allowedHosts.includes(url.host)) return jsonOf(403, { error: "unexpected Host header" });
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const get = Object.hasOwn(GETS, path) ? GETS[path] : undefined;
    const post = Object.hasOwn(POSTS, path) ? POSTS[path] : undefined;
    if (request.method === "GET" && get) return await get(env, url);
    if (request.method === "POST" && post) {
      if (post.mainnetOnly && env.network !== "mainnet") return jsonOf(404, { error: `${path} exists on mainnet only` });
      const origin = request.headers.get("origin");
      if (origin !== null && origin !== url.origin && !(env.allowedOrigins ?? []).includes(origin)) return jsonOf(403, { error: "cross-origin request refused" });
      if (!String(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return jsonOf(415, { error: "content-type must be application/json" });
      const text = await readBody(request, post.limit);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return jsonOf(400, { error: "body is not JSON" });
      }
      return await post.run(env, body);
    }
    if (get || post) return jsonOf(405, { error: `method ${request.method} is not allowed on ${path}` });
    return jsonOf(404, { error: "not found" });
  } catch (e) {
    if (e instanceof HttpError) return jsonOf(e.status, { error: scrub(e.message, env) });
    try {
      env.log(`${stamp(env)} internal error: ${scrub(errText(e), env)}`);
    } catch {
      // the log itself failed: nothing more to do
    }
    return jsonOf(500, { error: "internal error" });
  }
}
