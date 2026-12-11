// activeToken(): one token trading right now on a venue Rung buys on, from CoinGecko's pools megafilter, through the same
// key, budget and state as the trade lists. Fake fetch only, no network.
import assert from "node:assert/strict";
import { test } from "node:test";

import { makeCoinGeckoTrades } from "../../src/ladder/coingecko.ts";
import { memoryState } from "../../src/state.ts";

const KEY = "cg-key-active-1234567890";
const WSOL = "So11111111111111111111111111111111111111112";
const MINT_A = "AAAAbbbbccccddddeeeeffffgggghhhhiiiipump";
const MINT_B = "BBBBbbbbccccddddeeeeffffgggghhhhiiiipump";
const MINT_C = "CCCCbbbbccccddddeeeeffffgggghhhhiiiipump";
const NOT_PUMP = "DDDDbbbbccccddddeeeeffffgggghhhhiiiijjjj";
const ADDR = (n: number) => `Pool${String(n).padStart(4, "0")}ccccddddeeeeffffgggghhhhiiii`;

function pool(n: number, o: { dex?: string; base?: string; quote?: string; m5?: [number, number]; completed?: boolean; name?: string; chg?: [number, number]; liq?: number }) {
  return {
    id: `solana_${ADDR(n)}`,
    type: "pool",
    attributes: {
      address: ADDR(n),
      name: o.name ?? "TOK / SOL",
      transactions: { m5: { buys: o.m5?.[0] ?? 0, sells: o.m5?.[1] ?? 0 } },
      launchpad_details: o.completed === undefined ? null : { completed: o.completed },
      ...(o.chg ? { price_change_percentage: { m5: String(o.chg[0]), m15: String(o.chg[1]) } } : {}),
      ...(o.liq === undefined ? {} : { reserve_in_usd: String(o.liq) }),
    },
    relationships: {
      base_token: { data: { id: `solana_${o.base ?? MINT_A}`, type: "token" } },
      quote_token: { data: { id: `solana_${o.quote ?? WSOL}`, type: "token" } },
      dex: { data: { id: o.dex ?? "pumpswap", type: "dex" } },
    },
  };
}

const token = (mint: string, symbol: string, name: string) => ({ id: `solana_${mint}`, type: "token", attributes: { address: mint, symbol, name } });

function api(body: unknown, status = 200) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

test("activeToken: the busiest supported venue of the megafilter page, with its symbol and name; the key only in the header", async () => {
  const a = api({
    data: [
      pool(1, { base: MINT_A, m5: [10, 5] }),
      pool(2, { base: MINT_B, dex: "pump-fun", m5: [40, 2], completed: false }),
      pool(3, { base: MINT_C, dex: "raydium", m5: [900, 900] }),
      pool(4, { base: NOT_PUMP, m5: [500, 0] }),
      pool(5, { base: WSOL, quote: MINT_C, m5: [800, 0] }),
      pool(6, { base: MINT_C, dex: "pump-fun", m5: [700, 0], completed: true }),
    ],
    included: [token(MINT_A, "AAA", "Token A"), token(MINT_B, "BBB", "Token B")],
  });
  const cg = makeCoinGeckoTrades({ apiKey: KEY, fetch: a.fetch, now: () => 1_000_000_000 });
  assert.deepEqual(await cg.activeToken(), { mint: MINT_B, symbol: "BBB", name: "Token B" });
  assert.equal(a.seen.length, 1);
  const u = new URL(a.seen[0].url);
  assert.equal(u.origin + u.pathname, "https://pro-api.coingecko.com/api/v3/onchain/pools/megafilter");
  assert.equal(u.searchParams.get("networks"), "solana");
  assert.equal(u.searchParams.get("dexes"), "pump-fun,pumpswap");
  assert.equal(u.searchParams.get("tx_count_duration"), "5m");
  assert.equal(u.searchParams.get("include"), "base_token");
  assert.equal(a.seen[0].headers["x-cg-pro-api-key"], KEY);
  assert.ok(!a.seen[0].url.includes(KEY));
});

test("activeToken: kept about 60 s in the state, so many empty replays cost one call; a symbol from the pool name when no token is included", async () => {
  let t = 1_000_000_000;
  const state = memoryState({ now: () => t });
  const a = api({ data: [pool(1, { base: MINT_A, m5: [3, 0], name: "AAA / SOL" })] });
  const cg = makeCoinGeckoTrades({ apiKey: KEY, fetch: a.fetch, now: () => t, state });
  assert.deepEqual(await cg.activeToken(), { mint: MINT_A, symbol: "AAA" });
  t += 30_000;
  // another adapter over the same state (a new request) is served from the state
  const again = makeCoinGeckoTrades({ apiKey: KEY, fetch: a.fetch, now: () => t, state });
  assert.deepEqual(await again.activeToken(), { mint: MINT_A, symbol: "AAA" });
  assert.equal(a.seen.length, 1);
  t += 31_000;
  await cg.activeToken();
  assert.equal(a.seen.length, 2, "after about 60 s it is asked again");
});

test("activeToken: no key, an HTTP error, a body that is not JSON, no candidate, or a spent budget give null and never throw", async () => {
  const none = api({ data: [] });
  assert.equal(await makeCoinGeckoTrades({ fetch: none.fetch }).activeToken(), null);
  assert.equal(none.seen.length, 0, "no call without a key");
  assert.equal(await makeCoinGeckoTrades({ apiKey: KEY, fetch: none.fetch }).activeToken(), null);
  assert.equal(await makeCoinGeckoTrades({ apiKey: KEY, fetch: api("{}", 500).fetch }).activeToken(), null);
  assert.equal(await makeCoinGeckoTrades({ apiKey: KEY, fetch: api("not json").fetch }).activeToken(), null);
  const throwing = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  assert.equal(await makeCoinGeckoTrades({ apiKey: KEY, fetch: throwing, networkRetryDelayMs: 0 }).activeToken(), null);
  const spent = api({ data: [pool(1, { base: MINT_A, m5: [3, 0] })] });
  assert.equal(await makeCoinGeckoTrades({ apiKey: KEY, fetch: spent.fetch, maxCallsTotal: 0 }).activeToken(), null);
  assert.equal(spent.seen.length, 0, "the call budget holds it back");
});


test("activeToken: a steady venue is preferred to a busier one going vertical; with none steady, the busiest", async () => {
  const vertical = pool(1, { base: MINT_A, m5: [900, 700], chg: [33.9, -21.4], liq: 15_000 });
  const steady = pool(2, { base: MINT_B, m5: [400, 230], chg: [0.45, 4.2], liq: 151_000 });
  const thin = pool(3, { base: MINT_C, m5: [800, 100], chg: [1, 2], liq: 9_000 });
  const pick = async (data: unknown[]) => (await makeCoinGeckoTrades({ apiKey: KEY, fetch: api({ data, included: [] }).fetch, now: () => 1_000_000_000 }).activeToken())?.mint;
  assert.equal(await pick([vertical, steady, thin]), MINT_B);
  // Falling just as fast is not steady either; the 15-minute move counts too.
  assert.equal(await pick([pool(1, { base: MINT_A, m5: [900, 0], chg: [-25, -13], liq: 200_000 }), pool(4, { base: MINT_C, m5: [50, 0], chg: [3, 40], liq: 200_000 }), steady]), MINT_B);
  assert.equal(await pick([vertical, thin]), MINT_A);
});
