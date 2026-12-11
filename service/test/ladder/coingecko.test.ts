import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { inspect } from "node:util";

import { CoinGeckoError, makeCoinGeckoTrades } from "../../src/ladder/coingecko.ts";
import type { CgTradeRow } from "../../src/ladder/types.ts";
import { fixture, tsOf } from "./helpers.ts";

const MARKER = "MARKER-KEY-cg-7f3a9e21-never-print";
// The adapter no longer reads the process environment itself: the service passes the key in. These tests keep
// setting it in the environment (as before) and hand the adapter a getter, so every assertion below is unchanged.
const mk = (o: Parameters<typeof makeCoinGeckoTrades>[0]) => makeCoinGeckoTrades({ apiKey: () => process.env.COINGECKO_API_KEY, ...o });
const POOL = fixture("pool");
const ROWS = POOL.rows; // newest first, as the API sends them
const NEWEST = Math.max(...ROWS.map(tsOf));

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.COINGECKO_API_KEY;
  process.env.COINGECKO_API_KEY = MARKER;
});
afterEach(() => {
  if (saved === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = saved;
});

interface Seen {
  url: string;
  headers: Record<string, string>;
}

/** A fake fetch serving /trades/range from the fixture rows (newest first, `perPage` per page, cursor = offset). */
function fakeApi(rows: CgTradeRow[], opts: { status?: number; body?: string; throwWith?: string } = {}) {
  const seen: Seen[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    seen.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
    if (opts.throwWith) throw new Error(opts.throwWith);
    if (opts.status && opts.status !== 200) return new Response(opts.body ?? "{}", { status: opts.status });
    const from = Number(u.searchParams.get("from"));
    const to = Number(u.searchParams.get("to"));
    const per = Number(u.searchParams.get("per_page"));
    const off = Number(u.searchParams.get("cursor") ?? 0);
    const inRange = rows.filter((d) => tsOf(d) >= from && tsOf(d) <= to);
    const page = inRange.slice(off, off + per);
    const next = off + per < inRange.length ? String(off + per) : null;
    return new Response(JSON.stringify({ data: page, meta: { next_cursor: next } }), { status: 200 });
  };
  return { fetch: f as typeof fetch, seen };
}

function clock(startUnix: number) {
  let t = startUnix * 1000;
  return { now: () => t, advance: (s: number) => (t += s * 1000) };
}

const everything = (x: unknown) => JSON.stringify(x) + inspect(x, { depth: 10, showHidden: true }) + String(x);

test("the key goes only into the x-cg-pro-api-key header, never into a URL", async () => {
  const api = fakeApi(ROWS);
  const c = clock(NEWEST + 5);
  const cg = mk({ fetch: api.fetch, now: c.now, perPage: 300, maxPagesPerFetch: 5 });
  await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 });
  assert.ok(api.seen.length >= 1);
  for (const s of api.seen) {
    assert.equal(s.headers["x-cg-pro-api-key"], MARKER);
    assert.ok(!s.url.includes(MARKER));
    assert.ok(s.url.startsWith("https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/" + POOL.address + "/trades/range?"));
    assert.match(s.url, /per_page=300&include_anomalous=true/);
  }
  assert.ok(!everything(await cg.stats()).includes(MARKER));
});

test("the key never appears in an error, whatever the server or the network says", async () => {
  const cases = [
    fakeApi(ROWS, { status: 500, body: `{"error":"bad key ${MARKER}"}` }),
    fakeApi(ROWS, { status: 400, body: `x-cg-pro-api-key: ${MARKER}` }),
    fakeApi(ROWS, { throwWith: `connect failed for header ${MARKER}` }),
    fakeApi(ROWS, { status: 401, body: `{"status":{"error_message":"invalid key ${MARKER}"}}` }),
    fakeApi(ROWS, { status: 429, body: MARKER }),
  ];
  for (const api of cases) {
    const cg = mk({ fetch: api.fetch, now: clock(NEWEST).now });
    let err: unknown = null;
    try {
      await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 });
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof CoinGeckoError, "a CoinGeckoError is thrown");
    assert.ok(!everything(err).includes(MARKER), `leak in: ${String(err)}`);
    assert.ok(!everything(await cg.stats()).includes(MARKER));
  }
});

test("no key: a clear error and no request; a non-CoinGecko host never gets a real key", async () => {
  delete process.env.COINGECKO_API_KEY;
  const api = fakeApi(ROWS);
  const cg = mk({ fetch: api.fetch, now: clock(NEWEST).now });
  await assert.rejects(cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 }), /COINGECKO_API_KEY is not set/);
  assert.equal(api.seen.length, 0);
  process.env.COINGECKO_API_KEY = MARKER;
  for (const baseUrl of ["https://evil.example.com/api/v3/onchain", "http://127.0.0.1:9999/api/v3/onchain"]) {
    const other = mk({ fetch: api.fetch, now: clock(NEWEST).now, baseUrl });
    await assert.rejects(other.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 }), /refusing to send the key/);
  }
  assert.equal(api.seen.length, 0);
  process.env.COINGECKO_API_KEY = "mock-local-key";
  const mock = mk({ fetch: api.fetch, now: clock(NEWEST).now, baseUrl: "http://127.0.0.1:9999/api/v3/onchain" });
  await mock.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 });
  assert.ok(api.seen.length >= 1);
  assert.ok(api.seen.every((s) => s.url.startsWith("http://127.0.0.1:9999/") && s.headers["x-cg-pro-api-key"] === "mock-local-key"));
});

test("cache: within the per-venue floor no call is made; after it, only newer rows (minus the late-arrival overlap) are asked", async () => {
  const api = fakeApi(ROWS);
  const c = clock(NEWEST + 5);
  const cg = mk({ fetch: api.fetch, now: c.now, maxPagesPerFetch: 10 });
  const first = await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 });
  const pages = Math.ceil(ROWS.filter((d) => tsOf(d) >= NEWEST - 900).length / 300);
  assert.equal(cg.calls, pages);
  assert.equal(first.length, ROWS.filter((d) => tsOf(d) >= NEWEST - 900).length);
  c.advance(10);
  const again = await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 890 });
  assert.equal(cg.calls, pages, "no call within 15 s");
  assert.equal((await cg.stats()).cacheHits, 1);
  assert.equal(again.length, ROWS.filter((d) => tsOf(d) >= NEWEST - 890).length);
  c.advance(6);
  const third = await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 884 });
  assert.equal(cg.calls, pages + 1);
  const last = new URL(api.seen.at(-1)!.url);
  assert.equal(Number(last.searchParams.get("from")), Math.floor(NEWEST - 180));
  // the overlap returns rows already held: no duplicates
  const keys = third.map((d) => d.id.split("_").slice(0, 4).join("_"));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(third.length, ROWS.filter((d) => tsOf(d) >= NEWEST - 884).length);
});

test("page cap: at most maxPagesPerFetch calls per refresh, keeping only the continuous newest rows", async () => {
  const api = fakeApi(ROWS);
  const cg = mk({ fetch: api.fetch, now: clock(NEWEST + 5).now, perPage: 100, maxPagesPerFetch: 2 });
  const got = await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 });
  assert.equal(cg.calls, 2);
  assert.equal(got.length, 200);
  const newest200 = [...ROWS].sort((a, b) => tsOf(b) - tsOf(a)).slice(0, 200);
  assert.ok(Math.min(...got.map(tsOf)) >= Math.min(...newest200.map(tsOf)));
});

test("limits: per-minute cap, total budget, 429 cool-down and 401 stop; held-back requests are served from the cache", async () => {
  const addresses = Array.from({ length: 6 }, (_, i) => POOL.address.slice(0, -1) + "ABCDEF"[i]);
  const api = fakeApi(ROWS);
  const c = clock(NEWEST + 5);
  const cg = mk({ fetch: api.fetch, now: c.now, maxCallsPerMinute: 3, maxCallsTotal: 5, maxPagesPerFetch: 1 });
  for (let i = 0; i < 3; i++) await cg.fetchTrades(addresses[i], { sinceUnix: NEWEST - 60 });
  assert.equal(cg.calls, 3);
  await assert.rejects(cg.fetchTrades(addresses[3], { sinceUnix: NEWEST - 60 }), /more than 3 calls in the last minute/);
  c.advance(20);
  const held = await cg.fetchTrades(addresses[0], { sinceUnix: NEWEST - 60 });
  assert.ok(held.length > 0);
  assert.equal(cg.calls, 3);
  assert.equal((await cg.stats()).heldBack, 1);
  c.advance(61);
  await cg.fetchTrades(addresses[3], { sinceUnix: NEWEST - 60 });
  await cg.fetchTrades(addresses[4], { sinceUnix: NEWEST - 60 });
  assert.equal(cg.calls, 5);
  await assert.rejects(cg.fetchTrades(addresses[5], { sinceUnix: NEWEST - 60 }), /call budget of 5 reached/);
  assert.equal((await cg.stats()).callsLeft, 0);

  const api429 = fakeApi(ROWS, { status: 429 });
  const c2 = clock(NEWEST);
  const cg2 = mk({ fetch: api429.fetch, now: c2.now });
  await assert.rejects(cg2.fetchTrades(POOL.address, { sinceUnix: NEWEST - 60 }), (e: CoinGeckoError) => e.status === 429);
  c2.advance(30);
  await assert.rejects(cg2.fetchTrades(POOL.address, { sinceUnix: NEWEST - 60 }), /cooling down/);
  assert.equal(api429.seen.length, 1);

  const api401 = fakeApi(ROWS, { status: 401 });
  const c3 = clock(NEWEST);
  const cg3 = mk({ fetch: api401.fetch, now: c3.now });
  await assert.rejects(cg3.fetchTrades(POOL.address, { sinceUnix: NEWEST - 60 }), (e: CoinGeckoError) => e.status === 401);
  c3.advance(3600);
  await assert.rejects(cg3.fetchTrades(POOL.address, { sinceUnix: NEWEST - 60 }), /no further calls/);
  assert.equal(api401.seen.length, 1);
  assert.ok((await cg3.stats()).stopped);
});

test("a wider window (replay): one more page only when the cache does not reach back that far; its older rows are kept", async () => {
  const api = fakeApi(ROWS);
  const T = Math.floor(NEWEST) + 3600; // the fixture's rows are an hour old
  const cg = mk({ fetch: api.fetch, now: clock(T).now, perPage: 1000 });
  let covered: number | null = null;
  const onCovered = (s: number) => {
    covered = s;
  };
  const recent = await cg.fetchTrades(POOL.address, { sinceUnix: T - 900, onCovered });
  assert.equal(recent.length, 0);
  assert.equal(cg.calls, 1);
  assert.equal(covered, T - 900);
  // without `wider`, the per-venue floor serves the cache as before
  assert.equal((await cg.fetchTrades(POOL.address, { sinceUnix: T - 7200 })).length, 0);
  assert.equal(cg.calls, 1);
  // wider: one call from the new start, one page; rows older than the cache's usual 30 minutes are kept for it
  const twoHours = await cg.fetchTrades(POOL.address, { sinceUnix: T - 7200, wider: true, onCovered });
  assert.equal(cg.calls, 2);
  assert.equal(Number(new URL(api.seen.at(-1)!.url).searchParams.get("from")), T - 7200);
  assert.equal(twoHours.length, ROWS.length);
  assert.equal(covered, T - 7200);
  // the same wider window again: the cache covers it, no call
  assert.equal((await cg.fetchTrades(POOL.address, { sinceUnix: T - 7200, wider: true })).length, ROWS.length);
  assert.equal(cg.calls, 2);

  // the cache already holds a full page: one more page cannot reach further back, so no call; coverage says so
  const cg2 = mk({ fetch: fakeApi(ROWS).fetch, now: clock(NEWEST + 5).now, perPage: 100, maxPagesPerFetch: 1 });
  assert.equal((await cg2.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 })).length, 100);
  let cov2 = 0;
  const same = await cg2.fetchTrades(POOL.address, { sinceUnix: NEWEST - 3600, wider: true, onCovered: (s) => (cov2 = s) });
  assert.equal(cg2.calls, 1);
  assert.equal(same.length, 100);
  assert.ok(cov2 > NEWEST - 900, "the rows are complete only from the oldest row held");

  // the minute cap still holds a wider call back
  const cg3 = mk({ fetch: fakeApi(ROWS).fetch, now: clock(T).now, maxCallsPerMinute: 1 });
  await cg3.fetchTrades(POOL.address, { sinceUnix: T - 900 });
  await assert.rejects(cg3.fetchTrades(POOL.address, { sinceUnix: T - 7200, wider: true }), /more than 1 calls in the last minute/);
  assert.equal(cg3.calls, 1);
});

test("concurrent requests for one venue share one call", async () => {
  const api = fakeApi(ROWS);
  const cg = mk({ fetch: api.fetch, now: clock(NEWEST + 5).now, maxPagesPerFetch: 1 });
  await Promise.all([1, 2, 3, 4].map(() => cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 60 })));
  assert.equal(cg.calls, 1);
});

test("bad arguments are refused before any call", async () => {
  const api = fakeApi(ROWS);
  const cg = mk({ fetch: api.fetch, now: clock(NEWEST).now });
  await assert.rejects(cg.fetchTrades("../../etc?x=1", { sinceUnix: 0 }), /base58/);
  await assert.rejects(cg.fetchTrades(POOL.address, { sinceUnix: Number.NaN }), /sinceUnix/);
  assert.equal(api.seen.length, 0);
});

test("a network error is tried once more; an HTTP answer is not", async () => {
  const api = fakeApi(ROWS);
  let calls = 0;
  const flaky = (async (url: string | URL | Request, init?: RequestInit) => {
    calls++;
    if (calls === 1) throw new Error("fetch failed");
    return api.fetch(url, init);
  }) as typeof fetch;
  const cg = mk({ fetch: flaky, now: clock(NEWEST + 5).now, networkRetryDelayMs: 0 });
  const rows = await cg.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 });
  assert.ok(rows.length > 0, "the second try gave the rows");
  assert.ok(calls >= 2);
  // down for both tries: the error, after exactly two requests
  const down = fakeApi(ROWS, { throwWith: "fetch failed" });
  const cg2 = mk({ fetch: down.fetch, now: clock(NEWEST + 5).now, networkRetryDelayMs: 0 });
  await assert.rejects(cg2.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 }), /CoinGecko request failed: fetch failed/);
  assert.equal(down.seen.length, 2);
  // an HTTP refusal is an answer: no second request
  const refused = fakeApi(ROWS, { status: 500, body: "{}" });
  const cg3 = mk({ fetch: refused.fetch, now: clock(NEWEST + 5).now, networkRetryDelayMs: 0 });
  await assert.rejects(cg3.fetchTrades(POOL.address, { sinceUnix: NEWEST - 900 }));
  assert.equal(refused.seen.length, 1);
});
