// GET /api/ladder and GET /api/replay through `handle`: a fake RPC serving the fixture venues' chain accounts
// (test/ladder/helpers.ts) and a fake CoinGecko serving their saved trade rows. No network.
import { test } from "node:test";
import assert from "node:assert/strict";

import { PublicKey } from "@rung/client";
import { CURVE_K, reconstruct } from "../src/ladder/reconstruct.ts";
import { defaultLimits, memoryState } from "../src/index.ts";
import { DEVNET_GENESIS_HASH } from "../src/rpc.ts";
import { curveAccounts, fakePoolFeeConfig, fakeRpc, fixture, poolAccounts, poolKOf, tsOf } from "./ladder/helpers.ts";
import { getFrom, reply, testEnv } from "./helpers/env.mjs";

const CG_KEY = "cg-key-SECRET-98765-never-print";
const RPC_URL = "https://devnet-rpc.example/v1/SECRETPATHPIECE123?api-key=SECRETKEY123";

/** One fetch for the RPC (fixture accounts) and CoinGecko (fixture rows, newest first, cursor = offset). */
function world({ accounts, slot, signatures, rows, cgStatus, rpcDown, megafilter }) {
  const rpc = fakeRpc(accounts, { slot, signatures });
  const seen = { cg: [], rpc: [], megafilter: 0 };
  const fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://pro-api.coingecko.com/")) {
      seen.cg.push({ url: u, headers: { ...init.headers } });
      if (cgStatus) return new Response(`{"error":"bad key ${init.headers?.["x-cg-pro-api-key"]}"}`, { status: cgStatus });
      if (new URL(u).pathname.endsWith("/pools/megafilter")) {
        seen.megafilter++;
        if (megafilter instanceof Error) throw megafilter;
        return typeof megafilter === "number" ? new Response("{}", { status: megafilter }) : new Response(JSON.stringify(megafilter ?? { data: [] }));
      }
      const q = new URL(u).searchParams;
      const inRange = rows.filter((d) => tsOf(d) >= Number(q.get("from")) && tsOf(d) <= Number(q.get("to")));
      const off = Number(q.get("cursor") ?? 0);
      const per = Number(q.get("per_page"));
      return new Response(JSON.stringify({ data: inRange.slice(off, off + per), meta: { next_cursor: off + per < inRange.length ? String(off + per) : null } }));
    }
    if (u !== RPC_URL) throw new Error(`unexpected fetch ${u}`);
    const b = JSON.parse(init.body);
    seen.rpc.push(b.method);
    if (b.method === "getGenesisHash") return reply(b.id, DEVNET_GENESIS_HASH);
    if (rpcDown) return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, error: { code: -32000, message: `node behind ${RPC_URL}` } }));
    try {
      return reply(b.id, await rpc.call(b.method, b.params));
    } catch (e) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, error: { code: -32601, message: e.message } }));
    }
  };
  return { fetch, seen };
}

/** A standard curve's chain state right after the fixture's newest row. */
function olderCurve() {
  const v = fixture("older-curve");
  const st = reconstruct("curve", v.rows);
  const S = st.S[st.rows.length - 1];
  const mint = new PublicKey(v.mint);
  const newest = Math.max(...v.rows.map(tsOf));
  return {
    v,
    newest,
    accounts: curveAccounts(mint, { vQuote: BigInt(Math.round(S * 1e9)), vTok: BigInt(Math.round((CURVE_K / S) * 1e6)) }),
    slot: st.rows.at(-1).slot + 2,
    signatures: [{ signature: "x", blockTime: v.created }],
  };
}

/**
 * The fixture pool's chain state, consistent with its rows (k from the saved pool entry), rebuilt with the fee model and
 * the FeeConfig the fake chain serves, as the service rebuilds it.
 */
function pool() {
  const p = fixture("pool");
  const st = reconstruct("pool", p.rows, { k: poolKOf(p.address), poolFees: { feeConfig: fakePoolFeeConfig(), canonical: true } });
  const n = st.rows.length - 1;
  const base = BigInt(Math.round(st.T[n] * 1e6));
  const eff = BigInt(Math.round(st.S[n] * 1e9));
  const { accounts } = poolAccounts(new PublicKey(p.mint), { base, vaultQuote: eff - 17_500_000_000n, virtualQuote: 17_500_000_000n });
  return { v: p, accounts, slot: st.rows[n].slot + 2, newest: Math.max(...p.rows.map(tsOf)) };
}

const envOf = (w, now, extra = {}) => testEnv({ relayer: undefined, signer: { publicKey: PublicKey.default, sign() {} }, rpcUrl: RPC_URL, fetch: w.fetch, now: () => now * 1000, ...extra });
const json = async (r) => ({ status: r.status, text: await r.clone().text(), body: await r.json() });

test("GET /api/ladder without a CoinGecko key: a ladder from the chain alone, with history-unavailable (not an error)", async () => {
  const c = olderCurve();
  const w = world({ ...c, rows: c.v.rows });
  const r = await json(await getFrom(envOf(w, c.newest + 5), `/api/ladder?mint=${c.v.mint}&amount=10000000`));
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.warnings.includes("history-unavailable"));
  assert.match(r.body.data.error, /COINGECKO_API_KEY is not set/);
  assert.equal(r.body.data.source, "CoinGecko onchain API");
  assert.equal(r.body.rungsBps.length, 3);
  assert.ok(r.body.rungsBps[0] <= r.body.rungsBps[1] && r.body.rungsBps[1] <= r.body.rungsBps[2]);
  assert.equal(r.body.quote.slot, c.slot);
  assert.equal(w.seen.cg.length, 0, "no call to CoinGecko without a key");
});

test("GET /api/ladder with a key: a busy pool gets its measured ladder; the key goes only into the header", async () => {
  const p = pool();
  const w = world({ ...p, rows: p.v.rows });
  const r = await json(await getFrom(envOf(w, p.newest + 5, { coingeckoApiKey: CG_KEY }), `/api/ladder?mint=${p.v.mint}&amount=10000000&cap=10000`));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.kind, "measured");
  assert.equal(r.body.venue, "pool");
  assert.equal(r.body.capBps, 10_000);
  assert.ok(r.body.data.chainPriceGapBps <= 1);
  assert.ok(w.seen.cg.length >= 1);
  for (const s of w.seen.cg) {
    assert.equal(s.headers["x-cg-pro-api-key"], CG_KEY);
    assert.ok(!s.url.includes(CG_KEY));
  }
  assert.ok(!r.text.includes(CG_KEY));
});

test("GET /api/ladder: CoinGecko refusing the key degrades to history-unavailable, and the key is not in the answer", async () => {
  const p = pool();
  const w = world({ ...p, rows: p.v.rows, cgStatus: 401 });
  const r = await json(await getFrom(envOf(w, p.newest + 5, { coingeckoApiKey: CG_KEY }), `/api/ladder?mint=${p.v.mint}&amount=10000000`));
  assert.equal(r.status, 200);
  assert.ok(r.body.warnings.includes("history-unavailable"));
  assert.ok(!r.text.includes(CG_KEY));
});

test("GET /api/ladder refuses bad input with 400, a mint without a venue with 404, and hides the RPC URL in a 502", async () => {
  const c = olderCurve();
  const env = envOf(world({ ...c, rows: [] }), c.newest + 5);
  for (const q of ["mint=nope&amount=1", `mint=${c.v.mint}`, `mint=${c.v.mint}&amount=1.5`, `mint=${c.v.mint}&amount=0`, `mint=${c.v.mint}&amount=1&cap=0`, `mint=${c.v.mint}&amount=1&cap=10001`]) {
    const r = await json(await getFrom(env, `/api/ladder?${q}`));
    assert.equal(r.status, 400, `${q}: ${r.text}`);
    assert.equal(typeof r.body.error, "string");
  }
  const none = await json(await getFrom(env, "/api/ladder?mint=So11111111111111111111111111111111111111112&amount=1"));
  assert.equal(none.status, 404);
  assert.match(none.body.error, /no venue for this mint/);
  const down = await json(await getFrom(envOf(world({ ...c, rows: [], rpcDown: true }), c.newest + 5), `/api/ladder?mint=${c.v.mint}&amount=1`));
  assert.equal(down.status, 502);
  for (const secret of ["SECRETKEY123", "SECRETPATHPIECE123", "devnet-rpc.example/v1"]) assert.ok(!down.text.includes(secret), down.text);
});

test("GET /api/replay: a pool is replayed with the chain's constant product; buys defaults to 50 and is bounded", async () => {
  const p = pool();
  const w = world({ ...p, rows: p.v.rows });
  const env = envOf(w, p.newest + 5, { coingeckoApiKey: CG_KEY });
  const r = await json(await getFrom(env, `/api/replay?mint=${p.v.mint}`));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.requestedBuys, 50);
  assert.equal(r.body.result.method, "closed form, chain k + fee model");
  assert.match(r.body.k.source, /^chain/);
  assert.ok(Math.abs(r.body.k.value - poolKOf(p.v.address)) / poolKOf(p.v.address) < 1e-6);
  assert.equal(r.body.approximate, false);
  assert.deepEqual(r.body.approximateReasons, []);
  assert.ok(r.body.result.rungAuto.buys > 0 && r.body.result.rungAuto.buys <= 50);
  assert.equal(r.body.result.buys.length, r.body.result.rungAuto.buys);
  assert.equal(r.body.data.source, "CoinGecko onchain API");
  // 50 buys inside the first window: no wider window is read. The page cap cut it, so it says from when the rows are whole.
  assert.equal(w.seen.cg.length, 2);
  assert.equal(r.body.data.windowSeconds, null);
  assert.ok(r.body.data.sinceUnix > p.newest + 5 - 900 && r.body.data.sinceUnix <= p.newest);
  const few = await json(await getFrom(env, `/api/replay?mint=${p.v.mint}&buys=5`));
  assert.equal(few.body.result.rungAuto.buys, 5);
  assert.deepEqual(few.body.result.buys, r.body.result.buys.slice(-5), "the latest buys, from the cache (no new CoinGecko call)");
  for (const b of ["0", "201", "x", "2.5"]) assert.equal((await getFrom(env, `/api/replay?mint=${p.v.mint}&buys=${b}`)).status, 400, b);
});

test("GET /api/replay: when the pool's constant product cannot be read, the result is marked approximate and says why", async () => {
  const p = pool();
  // the pool's quote vault is missing on this chain: the venue resolves, its reserves do not
  const vault = [...p.accounts.entries()].find(([, a]) => a.data.length === 165 && new PublicKey(a.data.slice(0, 32)).toBase58() === "So11111111111111111111111111111111111111112");
  p.accounts.delete(vault[0]);
  const w = world({ ...p, rows: p.v.rows });
  const r = await json(await getFrom(envOf(w, p.newest + 5, { coingeckoApiKey: CG_KEY }), `/api/replay?mint=${p.v.mint}&buys=20`));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.approximate, true);
  assert.match(r.body.approximateReasons[0], /constant product could not be read from the chain \(pool quote token account not found\)/);
  assert.equal(r.body.k.value, null);
  assert.equal(r.body.result.method, "closed form, effective k from row pairs");
});

test("GET /api/replay: a curve uses the protocol constant; without a key the history is unavailable (503, JSON error)", async () => {
  const c = olderCurve();
  const ok = await json(await getFrom(envOf(world({ ...c, rows: c.v.rows }), c.newest + 5, { coingeckoApiKey: CG_KEY }), `/api/replay?mint=${c.v.mint}&buys=10`));
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.body.k.source, /protocol constant/);
  assert.equal(ok.body.result.method, "closed form, protocol k");
  assert.equal(ok.body.data.windowSeconds, 900);
  assert.equal(ok.body.data.sinceUnix, Math.floor(c.newest + 5) - 900);
  const r = await json(await getFrom(envOf(world({ ...c, rows: c.v.rows }), c.newest + 5), `/api/replay?mint=${c.v.mint}`));
  assert.equal(r.status, 503);
  assert.match(r.body.error, /trade history is unavailable \(CoinGecko onchain API\)/);
});

const WSOL = "So11111111111111111111111111111111111111112";
const LIVE_MINT = "LiveLiveccccddddeeeeffffgggghhhhiiiipump";
const LIVE_POOL = "LivePoolccccddddeeeeffffgggghhhhiiiijjjj";
/** A megafilter page with one PumpSwap pool of LIVE_MINT trading now, and its token. */
const LIVE_PAGE = {
  data: [
    {
      id: `solana_${LIVE_POOL}`,
      type: "pool",
      attributes: { address: LIVE_POOL, name: "LIVE / SOL", transactions: { m5: { buys: 30, sells: 12 } } },
      relationships: { base_token: { data: { id: `solana_${LIVE_MINT}` } }, quote_token: { data: { id: `solana_${WSOL}` } }, dex: { data: { id: "pumpswap" } } },
    },
  ],
  included: [{ id: `solana_${LIVE_MINT}`, type: "token", attributes: { address: LIVE_MINT, symbol: "LIVE", name: "Live Token" } }],
};

test("GET /api/replay: a quiet token's window widens 15 min -> 1 h, never further, and says which window", async () => {
  const c = olderCurve();
  const replayAt = async (nowUnix, extra = {}, worldExtra = {}) => {
    const w = world({ ...c, rows: c.v.rows, megafilter: LIVE_PAGE, ...worldExtra });
    const r = await json(await getFrom(envOf(w, nowUnix, { coingeckoApiKey: CG_KEY, ...extra }), `/api/replay?mint=${c.v.mint}`));
    assert.equal(r.status, 200, r.text);
    return { ...r.body, cgCalls: w.seen.cg.length, megafilter: w.seen.megafilter, now: Math.floor(nowUnix) };
  };
  // a few buys in the last 15 minutes (fewer than 50): the last hour is read
  const some = await replayAt(c.newest + 840);
  assert.equal(some.data.windowSeconds, 3600);
  assert.equal(some.data.sinceUnix, some.now - 3600);
  assert.equal(some.data.rowsReceived, c.v.rows.length);
  assert.equal(some.result.rungAuto.buys, 50);
  assert.equal(some.buys, 50);
  assert.equal(some.cgCalls, 2);
  assert.equal(some.suggestion, undefined, "buys were found: no suggestion, no megafilter call");
  assert.equal(some.megafilter, 0);
  // nothing in the last 15 minutes, everything within the hour
  const hour = await replayAt(c.newest + 1200);
  assert.equal(hour.data.windowSeconds, 3600);
  assert.equal(hour.result.rungAuto.buys, 50);
  assert.equal(hour.cgCalls, 2);
  // nothing in the last hour: the 24 hours are not read; an explicit empty result with a token that trades now
  const none = await replayAt(c.newest + 7200);
  assert.equal(none.result, null);
  assert.equal(none.buys, 0);
  assert.equal(none.data.windowSeconds, 3600);
  assert.equal(none.data.sinceUnix, none.now - 3600);
  assert.equal(none.data.rowsReceived, 0);
  assert.match(none.reason, /in the last hour/);
  assert.deepEqual(none.suggestion, { mint: LIVE_MINT, symbol: "LIVE", name: "Live Token" });
  assert.equal(none.cgCalls, 3, "15 minutes, 1 hour, one megafilter call");
  assert.equal(none.megafilter, 1);
  // the budget holds: with 2 calls a minute the megafilter call is held back; the empty result stands without a suggestion
  const held = await replayAt(c.newest + 7200, { limits: { coingecko: { ...defaultLimits().coingecko, maxCallsPerMinute: 2 } } });
  assert.equal(held.cgCalls, 2);
  assert.equal(held.result, null);
  assert.equal(held.buys, 0);
  assert.equal(held.data.windowSeconds, 3600);
  assert.equal("suggestion" in held, false);
  // a failed megafilter call (HTTP 500, or no answer at all) never fails the replay
  for (const megafilter of [500, new Error("socket hang up")]) {
    const failed = await replayAt(c.newest + 7200, { limits: { coingecko: { ...defaultLimits().coingecko, networkRetryDelayMs: 0 } } }, { megafilter });
    assert.equal(failed.buys, 0);
    assert.equal("suggestion" in failed, false);
  }
  // no candidate on the page: no suggestion
  const empty = await replayAt(c.newest + 7200, {}, { megafilter: { data: [] } });
  assert.equal("suggestion" in empty, false);
});

test("GET /api/replay: many empty replays within a minute share one megafilter call (the suggestion is kept in the state)", async () => {
  const c = olderCurve();
  const w = world({ ...c, rows: c.v.rows, megafilter: LIVE_PAGE });
  let now = (c.newest + 7200) * 1000;
  const env = envOf(w, 0, { coingeckoApiKey: CG_KEY, now: () => now, state: memoryState({ now: () => now }) });
  for (let i = 0; i < 4; i++) {
    const r = await json(await getFrom(env, `/api/replay?mint=${c.v.mint}`));
    assert.equal(r.body.suggestion.mint, LIVE_MINT);
    now += 10_000;
  }
  assert.equal(w.seen.megafilter, 1);
  now += 60_000;
  await getFrom(env, `/api/replay?mint=${c.v.mint}`);
  assert.equal(w.seen.megafilter, 2);
});

test("GET /api/active: one token that is trading now, from the same kept megafilter answer; null without a key", async () => {
  const c = olderCurve();
  const w = world({ ...c, rows: c.v.rows, megafilter: LIVE_PAGE });
  let now = (c.newest + 7200) * 1000;
  const env = envOf(w, 0, { coingeckoApiKey: CG_KEY, now: () => now, state: memoryState({ now: () => now }) });
  const first = await json(await getFrom(env, "/api/active"));
  assert.equal(first.status, 200);
  assert.equal(first.body.token.mint, LIVE_MINT);
  // An empty replay right after uses the kept answer: still one megafilter call.
  assert.equal((await json(await getFrom(env, `/api/replay?mint=${c.v.mint}`))).body.suggestion.mint, LIVE_MINT);
  await getFrom(env, "/api/active");
  assert.equal(w.seen.megafilter, 1);
  const noKey = await json(await getFrom(envOf(world({ ...c, rows: c.v.rows, megafilter: LIVE_PAGE }), 0, {}), "/api/active"));
  assert.equal(noKey.status, 200);
  assert.equal(noKey.body.token, null);
});
