// CoinGecko onchain trades over REST, with a per-venue cache and hard call limits, for `getLadder`'s
// `fetchTrades` dependency.
//
// Endpoint: GET {base}/networks/solana/pools/{address}/trades/range?from=<unix>&to=<unix>&per_page=300&include_anomalous=true
// [&cursor=...] (https://docs.coingecko.com/reference/pool-trades-contract-address-range).
// Rows come newest first, 300 per page, `meta.next_cursor` until null. A pump.fun curve is listed under its bonding-curve
// account, a PumpSwap pool under its pool account.
//
// The key: given by the caller (`apiKey`, from the service's environment), read at call time; sent ONLY in the
// `x-cg-pro-api-key` header; never in a URL, never logged (this module logs nothing), never in an error message or a
// thrown object (every text that leaves the module passes through `redact`). Only CoinGecko's host gets it; a local mock
// (127.0.0.1 / localhost) only gets a key that starts with "mock-".
//
// Budget (defaults; all are options):
//   minIntervalSeconds 15  -> at most one call per venue per 15 s; requests in between are served from the cache. CoinGecko
//                             asks not to poll trade lists more often than every 10 s, and its REST list runs ~11 s (median)
//                             behind the chain, so polling faster buys almost nothing.
//   maxCallsPerMinute  30  -> across all venues; 6% of the Analyst plan's 500/min.
//   maxCallsTotal  20,000  -> hard stop for one state (one process with the in-memory state): ~15% of the ~135,000
//                             credits left for the hackathon.
//   maxPagesPerFetch    2  -> at most 600 rows per refresh; the rule needs the latest ~130 buys.
//   lateArrivalSeconds 180 -> each refresh re-asks the last 180 s, because rows reach the list up to ~181 s late;
//                             duplicates are dropped by swap id.
// The replay's wider windows (`wider: true`) are the one exception to the per-venue interval: a window the cache does not
// reach back to may be read at once, one page, and only while the cache holds less than a page; the per-minute cap,
// the total budget and the 429 cool-down apply to it as to every call.
// `activeToken` (the replay's suggestion when a token had no buy in the last hour) makes one call to
// GET {base}/pools/megafilter (https://docs.coingecko.com/reference/pools-megafilter) under the same key, budget and
// cool-down, and keeps its answer 60 s, so many empty replays cost one call.
// The cache and the counters live in the service's `state` (keys `cg:*`). With the in-memory state every serverless
// instance has its own; a shared store makes them one (README.md, "What persists").

import { type ServiceState, exclusive, memoryState } from "../state.ts";
import { rowKey } from "./reconstruct.ts";
import type { CgTradeRow, FetchTradesOptions } from "./types.ts";

export const PRO_BASE = "https://pro-api.coingecko.com/api/v3/onchain";

export interface CoinGeckoTradesOptions {
  /** The key, or a function giving it at call time. */
  apiKey?: string | (() => string | undefined);
  /** Where the cache and the counters live (default: a private in-memory state). */
  state?: ServiceState;
  /** Injected fetch (tests); default globalThis.fetch. */
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Milliseconds since the epoch; default Date.now. */
  now?: () => number;
  minIntervalSeconds?: number;
  maxCallsPerMinute?: number;
  maxCallsTotal?: number;
  maxPagesPerFetch?: number;
  perPage?: number;
  lateArrivalSeconds?: number;
  /** Rows older than this are dropped from the cache (seconds; default 1,800); also the cache entry's lifetime. */
  keepSeconds?: number;
  /** After a 429, no call for this long (seconds; default 60). */
  cooldownAfter429Seconds?: number;
  timeoutMs?: number;
  /** Wait before the one second try after a network error (no HTTP answer at all). Default 300 ms. */
  networkRetryDelayMs?: number;
}

export const CG_DEFAULTS = {
  minIntervalSeconds: 15,
  maxCallsPerMinute: 30,
  maxCallsTotal: 20_000,
  maxPagesPerFetch: 2,
  perPage: 300,
  lateArrivalSeconds: 180,
  keepSeconds: 1800,
  cooldownAfter429Seconds: 60,
  // Below a serverless function's lowest limit (10 s, Vercel Hobby without Fluid compute) with room for the route's other calls.
  timeoutMs: 4_000,
  networkRetryDelayMs: 300,
} as const;

/** Thrown by the adapter. Its message never holds the key. */
export class CoinGeckoError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "CoinGeckoError";
    this.status = status;
  }
}

export interface CoinGeckoStats {
  /** HTTP calls started (each one costs a credit, possibly more on trade endpoints). */
  calls: number;
  byStatus: Record<string, number>;
  rowsReceived: number;
  cacheHits: number;
  /** Requests answered from the cache because a limit (rate, total, cooldown) held the call back. */
  heldBack: number;
  callsLeft: number;
  stopped: string | null;
}

/** One venue's cache entry, as stored in the state (plain JSON). */
interface Entry {
  rows: CgTradeRow[];
  /** Oldest block time the cache is complete from (unix s); null: nothing cached yet. */
  coveredSince: number | null;
  /** Newest row's block time (unix s); null: none. */
  newestTs: number | null;
  /** When the last refresh started (ms); 0: never. */
  lastFetchMs: number;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const tsOf = (d: CgTradeRow) => Date.parse(d.attributes.block_timestamp) / 1000;
const K = {
  calls: "cg:calls",
  minute: "cg:minute",
  cooldown: "cg:cooldownUntil",
  stopped: "cg:stopped",
  rows: "cg:rowsReceived",
  hits: "cg:cacheHits",
  held: "cg:heldBack",
  statuses: "cg:statuses",
  status: (s: string | number) => `cg:status:${s}`,
  venue: (a: string) => `cg:venue:${a}`,
  active: "cg:activeToken",
};

/** A token trading now on a venue Rung supports (the replay's suggestion when a token had no buys). */
export interface ActiveToken {
  mint: string;
  symbol?: string;
  name?: string;
}

const WSOL = "So11111111111111111111111111111111111111112";
/** pools megafilter (https://docs.coingecko.com/reference/pools-megafilter), the call shape of measure/coingecko/live-lag.mjs. */
const ACTIVE_PATH = "/pools/megafilter?networks=solana&dexes=pump-fun,pumpswap&tx_count_min=5&tx_count_duration=5m&sort=m5_trending&include=base_token&page=1";
const ACTIVE_KEEP_MS = 60_000;

const idAddress = (rel: any) => String(rel?.data?.id ?? "").replace(/^solana_/, "");
const plainText = (v: unknown) => (typeof v === "string" && v.trim() !== "" && v.length <= 64 ? v.trim() : undefined);

/** A venue is steady when its price moved at most this much in the last 5 and 15 minutes and it holds this much liquidity. */
export const STEADY = { m5Pct: 5, m15Pct: 15, reserveUsd: 50_000 };
function isSteady(a: any): boolean {
  const pct = (v: unknown) => (v === undefined || v === null || v === "" ? NaN : Math.abs(Number(v)));
  const m5 = pct(a?.price_change_percentage?.m5);
  const m15 = pct(a?.price_change_percentage?.m15);
  return m5 <= STEADY.m5Pct && m15 <= STEADY.m15Pct && Number(a?.reserve_in_usd) >= STEADY.reserveUsd;
}

/**
 * The venue to suggest from one megafilter page (see `activeToken`), or null: of the venues Rung can buy on, the
 * busiest steady one (`STEADY`: a token going vertical is a poor first token to try, since its buys often do not fill);
 * when none is steady, the busiest.
 */
export function pickActive(body: any): ActiveToken | null {
  const pools: any[] = Array.isArray(body?.data) ? body.data : [];
  const included: any[] = Array.isArray(body?.included) ? body.included : [];
  let best: { mint: string; tx: number; pool: any; steady: boolean } | null = null;
  for (const p of pools) {
    const dex = p?.relationships?.dex?.data?.id;
    if (dex !== "pump-fun" && dex !== "pumpswap") continue;
    const mint = idAddress(p.relationships.base_token);
    if (idAddress(p.relationships.quote_token) !== WSOL || !BASE58.test(mint) || !mint.endsWith("pump")) continue;
    if (dex === "pump-fun" && p.attributes?.launchpad_details?.completed === true) continue;
    const m5 = p.attributes?.transactions?.m5 ?? {};
    const tx = (Number(m5.buys) || 0) + (Number(m5.sells) || 0);
    const steady = isSteady(p.attributes);
    if (!best || (steady && !best.steady) || (steady === best.steady && tx > best.tx)) best = { mint, tx, pool: p, steady };
  }
  if (!best) return null;
  const mint = best.mint;
  const t = included.find((x) => x?.type === "token" && (x.attributes?.address === mint || idAddress({ data: x }) === mint))?.attributes;
  const symbol = plainText(t?.symbol) ?? plainText(/^(.+?) \/ SOL\b/.exec(String(best.pool.attributes?.name ?? ""))?.[1]);
  const name = plainText(t?.name);
  return { mint, ...(symbol ? { symbol } : {}), ...(name ? { name } : {}) };
}

export interface CoinGeckoTrades {
  /** One token trading now on a venue Rung supports, or null; never throws (see the function's comment). */
  activeToken(): Promise<ActiveToken | null>;
  fetchTrades(venueAddress: string, opt: FetchTradesOptions): Promise<CgTradeRow[]>;
  stats(): Promise<CoinGeckoStats>;
  /** Number of HTTP calls made so far through this adapter object. */
  readonly calls: number;
}

export function makeCoinGeckoTrades(options: CoinGeckoTradesOptions = {}): CoinGeckoTrades {
  const defined = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined));
  const o = { ...CG_DEFAULTS, ...defined } as typeof CG_DEFAULTS & CoinGeckoTradesOptions;
  const doFetch = options.fetch ?? globalThis.fetch;
  const baseUrl = (options.baseUrl ?? PRO_BASE).replace(/\/+$/, "");
  const now = options.now ?? Date.now;
  const state = options.state ?? memoryState({ now });
  const keyNow = () => (typeof options.apiKey === "function" ? options.apiKey() : options.apiKey) ?? "";
  let localCalls = 0;

  const redact = (s: string) => {
    const key = keyNow();
    return key && key.length >= 4 ? s.split(key).join("[REDACTED]") : s;
  };

  function keyOrThrow(): string {
    const key = keyNow();
    if (key.length < 8) throw new CoinGeckoError("COINGECKO_API_KEY is not set in the environment");
    const host = new URL(baseUrl).hostname;
    if (host === "pro-api.coingecko.com") return key;
    if ((host === "127.0.0.1" || host === "localhost") && key.startsWith("mock-")) return key;
    throw new CoinGeckoError(`refusing to send the key to ${host} (only CoinGecko; a local mock needs a key starting with "mock-")`);
  }

  /** Why a call cannot start now, or null. */
  async function blocked(t: number): Promise<string | null> {
    const stopped = await state.get<string>(K.stopped);
    if (stopped) return stopped;
    if (((await state.get<number>(K.calls)) ?? 0) >= o.maxCallsTotal) return `call budget of ${o.maxCallsTotal} reached`;
    if (t < ((await state.get<number>(K.cooldown)) ?? 0)) return "cooling down after HTTP 429";
    const recent = await state.hits(K.minute, t - 60_000);
    if (recent.length >= o.maxCallsPerMinute) return `more than ${o.maxCallsPerMinute} calls in the last minute`;
    return null;
  }

  const countStatus = async (s: string | number) => {
    await state.incr(K.status(s));
    const seen = (await state.get<string[]>(K.statuses)) ?? [];
    if (!seen.includes(String(s))) await state.set(K.statuses, [...seen, String(s)]);
  };

  async function call(path: string): Promise<{ data: CgTradeRow[]; next: string | null }> {
    const body = await callJson(path);
    const data = Array.isArray(body?.data) ? (body.data as CgTradeRow[]) : [];
    await state.incr(K.rows, data.length);
    return { data, next: body?.meta?.next_cursor || null };
  }

  /** One GET under the key, the budget and the 429 cool-down; the parsed JSON body of an HTTP 200. */
  async function callJson(path: string): Promise<any> {
    const key = keyOrThrow();
    const t = now();
    await exclusive(state, "cg:budget", async () => {
      const why = await blocked(t);
      if (why) throw new CoinGeckoError(`CoinGecko call held back: ${why}`);
      await state.incr(K.calls);
      await state.addHit(K.minute, t, 60_000);
    });
    localCalls++;
    // A network error (no HTTP answer at all) is tried once more: a single dropped connection should not
    // leave a buyer with a ladder built without the token's history. An HTTP answer is never retried here.
    const send = () => doFetch(baseUrl + path, { headers: { accept: "application/json", "x-cg-pro-api-key": key }, signal: AbortSignal.timeout(o.timeoutMs) });
    let res: Response;
    try {
      res = await send();
    } catch {
      await countStatus("error");
      await new Promise((r) => setTimeout(r, o.networkRetryDelayMs));
      try {
        res = await send();
      } catch (e) {
        await countStatus("error");
        throw new CoinGeckoError(redact(`CoinGecko request failed: ${e instanceof Error ? e.message : String(e)}`));
      }
    }
    await countStatus(res.status);
    const text = redact(await res.text().catch(() => ""));
    if (res.status === 401 || res.status === 403) {
      const stopped = `HTTP ${res.status} from CoinGecko (key refused or plan without this endpoint); no further calls`;
      await state.set(K.stopped, stopped);
      throw new CoinGeckoError(stopped, res.status);
    }
    if (res.status === 429) {
      await state.set(K.cooldown, now() + o.cooldownAfter429Seconds * 1000);
      throw new CoinGeckoError("HTTP 429 from CoinGecko (rate limit)", 429);
    }
    if (res.status !== 200) throw new CoinGeckoError(`HTTP ${res.status} from CoinGecko: ${text.slice(0, 200)}`, res.status);
    try {
      return JSON.parse(text);
    } catch {
      throw new CoinGeckoError("CoinGecko answered with something that is not JSON", res.status);
    }
  }

  /**
   * One token trading right now on a venue Rung buys on, or null (no key, a limit, a failed call, no candidate). Never
   * throws. One megafilter call (page 1: pump.fun curves and PumpSwap pools with at least 5 transactions in the last 5
   * minutes, CoinGecko's 5-minute trending order); of those, a SOL-quoted venue `resolveVenue` would pick (an open curve,
   * or a pool with the token as base and wrapped SOL as quote) of a pump.fun mint: the steady one (`STEADY`) with the most
   * transactions in the last 5 minutes, or the busiest when none is steady. The answer, also "none", is kept in the state for 60 s.
   */
  async function activeToken(): Promise<ActiveToken | null> {
    try {
      const kept = await state.get<{ token: ActiveToken | null }>(K.active);
      if (kept) return kept.token;
      if (keyNow().length < 8) return null;
      return await exclusive(state, K.active, async () => {
        const again = await state.get<{ token: ActiveToken | null }>(K.active);
        if (again) return again.token;
        let token: ActiveToken | null = null;
        try {
          token = pickActive(await callJson(ACTIVE_PATH));
        } catch {
          token = null;
        }
        await state.set(K.active, { token }, ACTIVE_KEEP_MS);
        return token;
      });
    } catch {
      return null;
    }
  }

  const rowsSince = (e: Entry, sinceUnix: number) => e.rows.filter((d) => tsOf(d) >= sinceUnix);
  const emptyEntry = (): Entry => ({ rows: [], coveredSince: null, newestTs: null, lastFetchMs: 0 });
  const readEntry = async (address: string) => (await state.get<Entry>(K.venue(address))) ?? emptyEntry();
  const writeEntry = (address: string, e: Entry) => state.set(K.venue(address), e, o.keepSeconds * 1000);

  async function refresh(address: string, e: Entry, sinceUnix: number, maxPages: number): Promise<Entry> {
    const t = now();
    const toUnix = Math.floor(t / 1000);
    const incremental = e.rows.length > 0 && e.coveredSince !== null && e.coveredSince <= sinceUnix;
    const fromUnix = incremental && e.newestTs !== null ? Math.max(sinceUnix, Math.floor(e.newestTs - o.lateArrivalSeconds)) : sinceUnix;
    const got: CgTradeRow[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `/networks/solana/pools/${address}/trades/range?from=${fromUnix}&to=${toUnix}&per_page=${o.perPage}&include_anomalous=true` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const r = await call(q);
      got.push(...r.data);
      cursor = r.next;
      pages++;
    } while (cursor && pages < maxPages);
    const truncated = cursor !== null;
    let oldestGot = Infinity;
    for (const d of got) oldestGot = Math.min(oldestGot, tsOf(d));
    const rows = new Map<string, CgTradeRow>();
    let coveredSince = e.coveredSince;
    if (truncated) {
      // the page cap cut the range: rows between fromUnix and the oldest row received are missing, so keep only what is
      // continuous (this call's rows) and say from when the cache is complete
      coveredSince = Math.ceil(oldestGot);
    } else if (!incremental) {
      coveredSince = fromUnix;
    } else {
      for (const d of e.rows) rows.set(rowKey(d), d);
    }
    for (const d of got) rows.set(rowKey(d), d);
    let newestTs = e.newestTs;
    for (const d of got) newestTs = newestTs === null ? tsOf(d) : Math.max(newestTs, tsOf(d));
    // prune old rows (a wider window asked for older ones: those are kept until the next refresh)
    const keepFrom = Math.min(toUnix - o.keepSeconds, sinceUnix);
    for (const [k, d] of rows) if (tsOf(d) < keepFrom) rows.delete(k);
    const next: Entry = { rows: [...rows.values()], coveredSince: Math.max(coveredSince ?? keepFrom, keepFrom), newestTs, lastFetchMs: t };
    await writeEntry(address, next);
    return next;
  }

  async function fetchTrades(venueAddress: string, opt: FetchTradesOptions): Promise<CgTradeRow[]> {
    const address = String(venueAddress ?? "");
    if (!BASE58.test(address)) throw new CoinGeckoError("venue address is not a base58 address");
    const sinceUnix = Math.floor(Number(opt?.sinceUnix));
    if (!Number.isFinite(sinceUnix)) throw new CoinGeckoError("sinceUnix must be a number");
    // One venue at a time in this process: concurrent requests wait for the refresh in progress and then find the
    // cache fresh, so they share one call.
    // The rows of an entry from sinceUnix, and from when they are complete (told to the caller when it asks).
    const answer = (e: Entry) => {
      opt?.onCovered?.(Math.max(sinceUnix, e.coveredSince ?? sinceUnix));
      return rowsSince(e, sinceUnix);
    };
    return exclusive(state, K.venue(address), async () => {
      const t = now();
      const e = await readEntry(address);
      // A wider window than the cache holds is worth one more page only while the cache holds less than a page: a page
      // of the wider window is its newest rows, so it could not reach further back than the cache already does.
      const widen = opt?.wider === true && !(e.coveredSince !== null && e.coveredSince <= sinceUnix);
      const fresh = e.lastFetchMs > 0 && t - e.lastFetchMs < o.minIntervalSeconds * 1000;
      if ((fresh && !widen) || (widen && e.rows.length >= o.perPage)) {
        await state.incr(K.hits);
        return answer(e);
      }
      const why = await blocked(t);
      if (why && e.rows.length > 0) {
        await state.incr(K.held);
        return answer(e);
      }
      try {
        return answer(await refresh(address, e, sinceUnix, widen ? 1 : o.maxPagesPerFetch));
      } catch (err) {
        if (err instanceof CoinGeckoError) {
          if (e.rows.length > 0 && err.status !== 401 && err.status !== 403) {
            await state.incr(K.held);
            return answer(e);
          }
          throw err;
        }
        throw new CoinGeckoError(redact(`CoinGecko trades could not be read: ${err instanceof Error ? err.message : String(err)}`));
      }
    });
  }

  return {
    activeToken,
    fetchTrades,
    async stats() {
      const calls = (await state.get<number>(K.calls)) ?? 0;
      const byStatus: Record<string, number> = {};
      for (const s of (await state.get<string[]>(K.statuses)) ?? []) byStatus[s] = (await state.get<number>(K.status(s))) ?? 0;
      return {
        calls,
        byStatus,
        rowsReceived: (await state.get<number>(K.rows)) ?? 0,
        cacheHits: (await state.get<number>(K.hits)) ?? 0,
        heldBack: (await state.get<number>(K.held)) ?? 0,
        callsLeft: Math.max(0, o.maxCallsTotal - calls),
        stopped: (await state.get<string>(K.stopped)) ?? null,
      };
    },
    get calls() {
      return localCalls;
    },
  };
}
