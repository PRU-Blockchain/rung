// Everything environment-specific `handle` needs, in one object, and how to build it from
// environment variables. Nothing here reads a file or the process environment by itself: the
// caller passes the variables (server.mjs: process.env; the Next.js route: process.env with a
// prefix) and the relayer signer (node.ts loads it).

import { JITO_HOSTS } from "@rung/client";

import type { RelayerSigner } from "./cosign-rules.ts";
import { DEFAULT_RELAYER_TIP_MAX_LAMPORTS } from "./cosign-rules.ts";
import { CG_DEFAULTS } from "./ladder/coingecko.ts";
import { CLOSE_LIMITS, COSIGN_LIMITS, DEFAULT_MAX_AMOUNT_LAMPORTS, RELAY_LIMITS, RPC_LIMITS, jitoHostsFor, maxAmountFrom, rateWindowsFrom, relayerTipMaxFrom } from "./mainnet.ts";
import { type Network, PUBLIC_DEVNET_RPC, checkMainnetRpcUrl, checkRpcUrl, networkOf } from "./rpc.ts";
import type { RateWindow, ServiceState } from "./state.ts";

export type PriorName = "CG1" | "W1" | "W2" | "W3";

export interface ServiceLimits {
  /** The most one buy may spend (lamports). Enforced on mainnet by /api/jito; advisory on devnet. */
  maxAmountLamports: bigint;
  /** The cap of the relayer's own Jito tip on a relayed transaction (lamports). */
  relayerTipMaxLamports: bigint;
  cosign: RateWindow[];
  relay: RateWindow[];
  close: RateWindow[];
  /** Requests through the public RPC proxy (RPC_RATE). */
  rpc: RateWindow[];
  /** CoinGecko budget controls (see ladder/coingecko.ts). */
  coingecko: { maxCallsPerMinute: number; maxCallsTotal: number; minIntervalSeconds: number; maxPagesPerFetch: number };
}

export interface ServiceEnv {
  network: Network;
  /** Never sent to the browser, never logged, never in an error. */
  rpcUrl: string;
  /**
   * A second RPC of the same network (optional): a call the primary answers with HTTP 429 or 5xx, or not in time, is
   * asked of it once. Used only once its genesis hash matches. Never sent, logged or quoted, like `rpcUrl`.
   */
  rpcFallbackUrl?: string;
  /** RPC_URL_FALLBACK was set but failed its check (not https, local, devnet on mainnet): the server runs on the primary. */
  rpcFallbackRejected?: boolean;
  relayer: RelayerSigner;
  /** A throwaway relayer with no SOL: co-signing works; mainnet buying is disabled. */
  relayerEphemeral: boolean;
  /** The CoinGecko key (sent only in a request header to CoinGecko). Absent: the ladder runs without history. */
  coingeckoApiKey?: string;
  limits: ServiceLimits;
  /** Jito block-engine hosts (mainnet). */
  jitoHosts: string[];
  /** The rule library's prior table for thin history. */
  ladderPrior: PriorName;
  /** If set, requests must carry one of these Host headers (DNS-rebinding guard for a local server). */
  allowedHosts?: string[];
  /** Extra origins allowed to POST (the request's own origin always is). */
  allowedOrigins?: string[];
  /** Milliseconds since the epoch. */
  now: () => number;
  /** Waits this many milliseconds (tests pass their own); a timer when absent. */
  sleep?: (ms: number) => Promise<void>;
  /** The time limit of calls to the RPC, Jito and its tip floor (tests pass their own); a cleared `setTimeout` when absent. */
  timer?: (ms: number) => Promise<void>;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  state: ServiceState;
  log: (line: string) => void;
  /** Keeps background work (the opportunistic record clean-up) alive after the response, where the host needs it. */
  waitUntil?: (p: Promise<unknown>) => void;
}

export type EnvVars = Record<string, string | undefined>;

export interface EnvDeps {
  relayer: RelayerSigner;
  relayerEphemeral?: boolean;
  state: ServiceState;
  fetch?: ServiceEnv["fetch"];
  now?: () => number;
  log?: (line: string) => void;
  waitUntil?: ServiceEnv["waitUntil"];
  /** Variable names are read as `${prefix}NAME` (the Next.js route uses "RUNG_"). */
  prefix?: string;
}

const list = (text: string | undefined) =>
  (text ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function positiveInt(text: string | undefined, fallback: number, name: string): number {
  if (text === undefined || text.trim() === "") return fallback;
  const t = text.trim();
  if (!/^\d+$/.test(t) || Number(t) < 1) throw new Error(`${name} must be a whole number above 0`);
  return Number(t);
}

/**
 * The variables (names below without the prefix):
 *   NETWORK                    devnet (default) or mainnet
 *   RPC_URL                    devnet: default the public devnet RPC; mainnet: required, https, not local
 *   RPC_URL_FALLBACK           optional: a second RPC, checked as RPC_URL; asked when RPC_URL is busy (429, 5xx, no answer)
 *   COINGECKO_API_KEY          optional; without it /api/ladder answers without history ("history-unavailable")
 *   MAX_AMOUNT_LAMPORTS        default 10000000000 (10 SOL), at most 10 SOL
 *   RELAYER_TIP_MAX_LAMPORTS   default 5000 (1000..100000)
 *   JITO_REGION                all (default) or frankfurt | amsterdam | london | dublin
 *   COSIGN_RATE / RELAY_RATE / CLOSE_RATE   "max/seconds" pairs, e.g. 6/60,60/3600 (defaults as listed in README.md)
 *   CG_MAX_CALLS_PER_MINUTE, CG_MAX_CALLS_TOTAL, CG_MIN_INTERVAL_SECONDS, CG_MAX_PAGES_PER_FETCH
 *   LADDER_PRIOR               CG1 (default: built from CoinGecko trade rows) | W1 | W2 | W3 (from decoded blocks)
 *   ALLOWED_HOSTS, ALLOWED_ORIGINS   comma-separated
 * Throws with a message that never quotes the RPC URL or a key.
 */
export function serviceEnvFromVars(vars: EnvVars, deps: EnvDeps): ServiceEnv {
  const p = deps.prefix ?? "";
  const v = (name: string) => {
    const x = vars[`${p}${name}`];
    return x === undefined ? undefined : x.trim();
  };
  const network = networkOf(v("NETWORK"));
  const rpcName = `${p}RPC_URL`;
  const rpcUrl = network === "mainnet" ? String(checkMainnetRpcUrl(v("RPC_URL"), rpcName)) : String(checkRpcUrl(v("RPC_URL") || PUBLIC_DEVNET_RPC, rpcName));
  const fallbackName = `${p}RPC_URL_FALLBACK`;
  const fallbackText = v("RPC_URL_FALLBACK");
  // A bad fallback does not stop the server: it is ignored (GET /api/config says "ignored"), the reason logged, unquoted.
  let rpcFallbackUrl: string | undefined;
  let rpcFallbackRejected = false;
  if (fallbackText) {
    try {
      rpcFallbackUrl = String(network === "mainnet" ? checkMainnetRpcUrl(fallbackText, fallbackName) : checkRpcUrl(fallbackText, fallbackName));
    } catch (e) {
      rpcFallbackRejected = true;
      deps.log?.(`${fallbackName} ignored: ${e instanceof Error ? e.message : "invalid"}`.split(fallbackText).join("(rpc)"));
    }
  }
  const prior = (v("LADDER_PRIOR") || "CG1") as PriorName;
  if (!["CG1", "W1", "W2", "W3"].includes(prior)) throw new Error(`${p}LADDER_PRIOR must be CG1, W1, W2 or W3`);
  const key = v("COINGECKO_API_KEY");
  return {
    network,
    rpcUrl,
    ...(rpcFallbackUrl ? { rpcFallbackUrl } : {}),
    ...(rpcFallbackRejected ? { rpcFallbackRejected: true } : {}),
    relayer: deps.relayer,
    relayerEphemeral: deps.relayerEphemeral ?? false,
    coingeckoApiKey: key ? key : undefined,
    limits: {
      maxAmountLamports: maxAmountFrom(v("MAX_AMOUNT_LAMPORTS"), `${p}MAX_AMOUNT_LAMPORTS`),
      relayerTipMaxLamports: relayerTipMaxFrom(v("RELAYER_TIP_MAX_LAMPORTS"), `${p}RELAYER_TIP_MAX_LAMPORTS`),
      cosign: rateWindowsFrom(v("COSIGN_RATE"), COSIGN_LIMITS, `${p}COSIGN_RATE`),
      relay: rateWindowsFrom(v("RELAY_RATE"), RELAY_LIMITS, `${p}RELAY_RATE`),
      close: rateWindowsFrom(v("CLOSE_RATE"), CLOSE_LIMITS, `${p}CLOSE_RATE`),
      rpc: rateWindowsFrom(v("RPC_RATE"), RPC_LIMITS, `${p}RPC_RATE`),
      coingecko: {
        maxCallsPerMinute: positiveInt(v("CG_MAX_CALLS_PER_MINUTE"), CG_DEFAULTS.maxCallsPerMinute, `${p}CG_MAX_CALLS_PER_MINUTE`),
        maxCallsTotal: positiveInt(v("CG_MAX_CALLS_TOTAL"), CG_DEFAULTS.maxCallsTotal, `${p}CG_MAX_CALLS_TOTAL`),
        minIntervalSeconds: positiveInt(v("CG_MIN_INTERVAL_SECONDS"), CG_DEFAULTS.minIntervalSeconds, `${p}CG_MIN_INTERVAL_SECONDS`),
        maxPagesPerFetch: positiveInt(v("CG_MAX_PAGES_PER_FETCH"), CG_DEFAULTS.maxPagesPerFetch, `${p}CG_MAX_PAGES_PER_FETCH`),
      },
    },
    jitoHosts: jitoHostsFor(v("JITO_REGION"), `${p}JITO_REGION`),
    ladderPrior: prior,
    allowedHosts: list(v("ALLOWED_HOSTS")).length ? list(v("ALLOWED_HOSTS")) : undefined,
    allowedOrigins: list(v("ALLOWED_ORIGINS")),
    now: deps.now ?? Date.now,
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    state: deps.state,
    log: deps.log ?? (() => {}),
    waitUntil: deps.waitUntil,
  };
}

/** Defaults, for tests and tools that build an env by hand. */
export function defaultLimits(): ServiceLimits {
  return {
    maxAmountLamports: DEFAULT_MAX_AMOUNT_LAMPORTS,
    relayerTipMaxLamports: DEFAULT_RELAYER_TIP_MAX_LAMPORTS,
    cosign: COSIGN_LIMITS,
    relay: RELAY_LIMITS,
    close: CLOSE_LIMITS,
    rpc: RPC_LIMITS,
    coingecko: {
      maxCallsPerMinute: CG_DEFAULTS.maxCallsPerMinute,
      maxCallsTotal: CG_DEFAULTS.maxCallsTotal,
      minIntervalSeconds: CG_DEFAULTS.minIntervalSeconds,
      maxPagesPerFetch: CG_DEFAULTS.maxPagesPerFetch,
    },
  };
}

export const ALL_JITO_HOSTS = [...JITO_HOSTS];
