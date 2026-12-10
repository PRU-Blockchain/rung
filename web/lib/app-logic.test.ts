// node --test lib/*.test.ts (node 24 runs TypeScript by stripping the types; no extra package).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { getJson } from "./app-api.ts";
import { APP } from "./app-copy.ts";
import { COPY } from "./copy.ts";
import {
  testRungsFrom,
  withTestRungs,
  IDLE,
  type Live,
  ageText,
  autoCell,
  barHeights,
  capFieldText,
  capNotes,
  capRequest,
  pctNumber,
  suggestionKey,
  describeApiError,
  explorerTxUrl,
  extractMint,
  kindSentence,
  nextLive,
  paidLine,
  parseAmount,
  parseCapPercent,
  parseMint,
  parseTip,
  pctText,
  percentileText,
  rateText,
  receipt,
  levelOpenedLine,
  rungSourceText,
  solFloatText,
  solText,
  splitWarnings,
  statusText,
  stepStates,
  tableCell,
  tipRanges,
  tokensText,
  vsSeenText,
} from "./app-logic.ts";

const MINT = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";

test("mint: plain, inside a pump.fun link, invalid, empty", () => {
  assert.equal(extractMint(` ${MINT} `), MINT);
  assert.equal(extractMint(`https://pump.fun/coin/${MINT}?ref=x`), MINT);
  assert.equal(extractMint(`https://explorer.solana.com/address/${MINT}`), MINT);
  assert.equal(extractMint("hello"), null);
  assert.deepEqual(parseMint(""), { kind: "empty" });
  assert.equal(parseMint("0OIl".repeat(10)).kind, "error"); // 0, O, I, l are not base58
  assert.equal(parseMint(MINT.slice(0, 31)).kind, "error"); // too short
  assert.deepEqual(parseMint(MINT), { kind: "ok", value: MINT });
});

test("amount: SOL to lamports, comma, limits", () => {
  assert.deepEqual(parseAmount("0.01"), { kind: "ok", value: 10_000_000n });
  assert.deepEqual(parseAmount("0,01"), { kind: "ok", value: 10_000_000n });
  assert.deepEqual(parseAmount(".5"), { kind: "ok", value: 500_000_000n });
  assert.deepEqual(parseAmount("1"), { kind: "ok", value: 1_000_000_000n });
  assert.deepEqual(parseAmount("0.000000001"), { kind: "ok", value: 1n });
  assert.deepEqual(parseAmount(""), { kind: "empty" });
  assert.equal(parseAmount("0").kind, "error");
  assert.equal(parseAmount("abc").kind, "error");
  assert.equal(parseAmount(".").kind, "error");
  assert.equal(parseAmount("-1").kind, "error");
  const tooFine = parseAmount("0.0000000001");
  assert.equal(tooFine.kind === "error" && tooFine.message, APP.buy.amountDecimals);
  const over = parseAmount("0.2", 100_000_000n);
  assert.equal(over.kind === "error" && over.message, APP.buy.amountMax("0.1 SOL"));
  assert.deepEqual(parseAmount("0.1", 100_000_000n), { kind: "ok", value: 100_000_000n });
});

test("cap: percent to bps, at most 100", () => {
  assert.deepEqual(parseCapPercent("50"), { kind: "ok", value: 5000 });
  assert.deepEqual(parseCapPercent("2,5"), { kind: "ok", value: 250 });
  assert.deepEqual(parseCapPercent("12.34%"), { kind: "ok", value: 1234 });
  assert.deepEqual(parseCapPercent("100"), { kind: "ok", value: 10_000 });
  assert.equal(parseCapPercent("100.01").kind, "error");
  assert.equal(parseCapPercent("0").kind, "error");
  assert.equal(parseCapPercent("1.234").kind, "error");
  assert.deepEqual(parseCapPercent(" "), { kind: "empty" });
});

test("tips: ranges from the config, whole lamports", () => {
  const r = tipRanges({ minTipLamports: "1000", maxTipLamports: "200000", relayerTipMaxLamports: "9000" });
  assert.deepEqual(r, { jito: { min: 1000n, max: 100_000n }, relayer: { min: 1000n, max: 5000n } });
  assert.deepEqual(parseTip("1000", 1000n, 100_000n), { kind: "ok", value: 1000n });
  assert.equal(parseTip("999", 1000n, 100_000n).kind, "error");
  assert.equal(parseTip("1.5", 1000n, 100_000n).kind, "error");
  assert.equal(parseTip("", 1000n, 100_000n).kind, "error");
});

test("formats", () => {
  assert.equal(solText(10_000_000n), "0.01 SOL");
  assert.equal(solText("1500000000"), "1.5 SOL");
  assert.equal(solText(1_234_000_000_000n), "1,234 SOL");
  assert.equal(solText(-5000n), "-0.000005 SOL");
  assert.equal(pctText(1500), "15%");
  assert.equal(pctText(250), "2.5%");
  assert.equal(pctText(1234), "12.34%");
  assert.equal(rateText(0.8667), "86.7%");
  assert.equal(rateText(1), "100%");
  assert.equal(rateText(null), null);
  assert.equal(tokensText("2798996657422"), "2,798,996.65");
  assert.equal(tokensText(123n), "0.000123");
  assert.equal(tokensText(5_000_000n), "5");
  assert.equal(ageText(42), "42 s");
  assert.equal(ageText(185), "3 min");
  assert.equal(ageText(3900), "1 h 5 min");
  assert.equal(percentileText(0.85), "85th");
  assert.equal(percentileText(0.975), "97.5th");
  assert.equal(percentileText(0.91), "91st");
  assert.equal(percentileText(0.92), "92nd");
  assert.equal(percentileText(0.11), "11th");
  assert.equal(solFloatText(0), "0 SOL");
  assert.equal(solFloatText(0.012345), "0.0123 SOL");
  assert.equal(solFloatText(2.5), "2.5 SOL");
  assert.equal(solFloatText(0.0000001), "< 0.000001 SOL");
  assert.equal(explorerTxUrl("sig", "mainnet"), "https://explorer.solana.com/tx/sig");
  assert.equal(explorerTxUrl("sig", "devnet"), "https://explorer.solana.com/tx/sig?cluster=devnet");
});

test("ladder card: kind sentence, warnings split, bars", () => {
  assert.equal(kindSentence("measured"), APP.buy.kind.measured);
  assert.equal(kindSentence("something-new"), APP.buy.kindUnknown);
  const w = splitWarnings(["thin-history", "mayhem-curve", "stale-data", "thin-history"]);
  assert.deepEqual(w.strong, [APP.buy.warnings["mayhem-curve"]]);
  assert.deepEqual(w.calm, [APP.buy.warnings["thin-history"], APP.buy.warnings["stale-data"]]);
  assert.deepEqual(barHeights([1000, 2500, 5000], 5000), [0.2, 0.5, 1]);
  assert.equal(barHeights([10, 20, 30], 5000)[0], 0.06);
});

const result = (over: Record<string, unknown> = {}) => ({ outcome: "filled", reason: "bought", log: [], ...over }) as never;

test("buy states: the page's live state and its words", () => {
  const rungs = [1000, 2500, 5000] as const;
  let l: Live = nextLive(IDLE, { state: "building" });
  assert.equal(statusText(l, rungs), APP.buy.state.building);
  assert.deepEqual(stepStates(l), ["pending", "pending", "pending"]);
  l = nextLive(l, { state: "waiting-for-wallet" });
  assert.equal(statusText(l, rungs), APP.buy.state.wallet);
  l = nextLive(l, { state: "sending" });
  assert.equal(statusText(l, rungs), APP.buy.state.sending("10%"));
  assert.deepEqual(stepStates(l), ["open", "pending", "pending"]);
  l = nextLive(l, { state: "level-opened", level: 1 });
  assert.equal(statusText(l, rungs), APP.buy.state.level(2));
  assert.equal(levelOpenedLine(l, rungs), "Level 2 opened: the buy may now fill up to 25% above the reference until it fills or expires.");
  assert.deepEqual(stepStates(l), ["open", "open", "pending"]);
  const filled = nextLive(l, { state: "filled", result: result({ fill: { rungIndex: 1 } }) });
  assert.equal(statusText(filled, rungs), APP.buy.state.filled(2));
  assert.equal(levelOpenedLine(filled, rungs), null);
  assert.equal(levelOpenedLine(nextLive(IDLE, { state: "sending" }), rungs), null);
  assert.deepEqual(stepStates(filled), ["tried", "filled", "unused"]);

  const refused = nextLive(nextLive(IDLE, { state: "building" }), { state: "not-bought", reason: "user rejected", refused: true });
  assert.equal(statusText(refused, rungs), APP.buy.state.refused);
  const error = nextLive(IDLE, { state: "not-bought", reason: "config: HTTP 503", error: true });
  assert.equal(statusText(error, rungs), APP.buy.state.error);
  const expired = nextLive(l, { state: "not-bought", reason: "expired", result: result({ outcome: "not-bought" }) });
  assert.equal(statusText(expired, rungs), APP.buy.state.notBought);
  assert.deepEqual(stepStates(expired), ["tried", "tried", "unused"]);
  assert.equal(paidLine(expired), APP.buy.nothingPaid);
  const landed = nextLive(l, { state: "not-bought", reason: "landed and failed", result: result({ outcome: "not-bought", log: [{ action: "landed-failed" }] }) });
  assert.equal(paidLine(landed), APP.buy.landedFailed);
  const cancelled = nextLive(l, { state: "cancelled", reason: "level 255" });
  assert.equal(statusText(cancelled, rungs), APP.buy.state.cancelled);
});

test("receipt: level, tokens, price against the seen quote, what was paid", () => {
  const fill = { rungIndex: 0, tokensBought: 990_000_000n, lamportsSpent: 10_000_000n, minTokensOut: 0n, referenceSlot: 1n, slot: 2n };
  const r = receipt({
    result: { fill, buySignature: "SIG" },
    amountLamports: 10_000_000n,
    seenExpectedTokens: 1_000_000_000n,
    rungsBps: [100, 200, 300],
    network: "mainnet",
    tipLamports: 2_000n,
    balanceBefore: 1_000_000_000n,
    balanceAfter: 987_950_000n,
  });
  assert.equal(r.level, APP.buy.rLevel(1, "1%"));
  assert.equal(r.tokens, "990");
  assert.equal(r.vsSeen, APP.buy.above("1.01%"));
  assert.equal(r.spent, "0.01 SOL");
  assert.equal(r.tip, "0.000002 SOL");
  assert.equal(r.total, "0.01205 SOL");
  assert.equal(r.rest, "0.002048 SOL");
  assert.equal(r.txUrl, "https://explorer.solana.com/tx/SIG");

  const devnet = receipt({ result: { fill, buySignature: "S" }, amountLamports: 10_000_000n, seenExpectedTokens: null, rungsBps: [100, 200, 300], network: "devnet", balanceBefore: null, balanceAfter: null });
  assert.equal(devnet.tip, null);
  assert.equal(devnet.total, null);
  assert.equal(devnet.vsSeen, null);
  assert.equal(devnet.txUrl, "https://explorer.solana.com/tx/S?cluster=devnet");

  assert.equal(vsSeenText(10n, 100n, 10n, 100n), APP.buy.same);
  assert.equal(vsSeenText(10n, 102n, 10n, 100n), APP.buy.below("1.96%"));
});

test("replay cells", () => {
  const b = {
    slot: 1,
    tx: "t",
    sol: 0.1,
    rungsBps: [300, 700, 1100],
    auto: { filled: true, tryNumber: 2, mostASandwichBotCouldHaveTakenSol: 0 },
    marketCapTable: { toleranceBps: 3000, marketCapUsd: 1, filled: false, mostASandwichBotCouldHaveTakenSol: 0 },
  } as never;
  assert.equal(autoCell(b), APP.replay.autoFilled(2, "7%"));
  assert.equal(tableCell(b), APP.replay.notFilledAt("30%"));
});

test("replay words: the ceiling label and no outcome words", () => {
  assert.equal(APP.replay.ceilingCol, "The most a sandwich bot could have taken");
  const all = JSON.stringify(APP.replay).toLowerCase();
  for (const word of ["saved", "stolen", "lost", "safer", "faster", "better than"]) assert.ok(!all.includes(word), word);
});

test("API errors in words", () => {
  assert.equal(describeApiError({ status: 0 }).title, APP.api.unreachable);
  assert.equal(describeApiError({ status: 0, timeout: true }).title, APP.api.timeout);
  assert.deepEqual(describeApiError({ status: 404, error: "no venue for this mint: x" }), { title: APP.api.noVenue, detail: "no venue for this mint: x" });
  assert.equal(describeApiError({ status: 400, error: "mint is not a base58 address" }).title, APP.tokenInvalid);
  assert.equal(describeApiError({ status: 503, error: "the trade history is unavailable (CoinGecko onchain API): no key" }).detail, "the trade history is unavailable (CoinGecko onchain API): no key");
  assert.equal(describeApiError({ status: 429 }).title, APP.api.tooMany);
  assert.equal(describeApiError({ status: -1 }).title, APP.api.notJson);
  assert.equal(describeApiError({ status: 500 }).detail, "HTTP 500");
});

test("getJson: answer, { error } body, no answer, not JSON", async () => {
  const answer = (status: number, body: string) => async () => new Response(body, { status, headers: { "content-type": "application/json" } });
  assert.deepEqual(await getJson("/x", { fetchFn: answer(200, '{"a":1}') }), { ok: true, data: { a: 1 } });
  assert.deepEqual(await getJson("/x", { fetchFn: answer(404, '{"error":"no venue for this mint: x"}') }), { ok: false, status: 404, error: "no venue for this mint: x" });
  assert.deepEqual(await getJson("/x", { fetchFn: answer(502, "<html>") }), { ok: false, status: 502, timeout: false });
  assert.deepEqual(await getJson("/x", { fetchFn: answer(200, "<html>") }), { ok: false, status: -1 });
  const down = async () => {
    throw new TypeError("fetch failed");
  };
  assert.deepEqual(await getJson("/x", { fetchFn: down }), { ok: false, status: 0, timeout: false });
});

test("ladder card: one sentence per level", () => {
  const src = "85th percentile of the last 25 buys' 3-slot move, mixed with the pump pool prior (band 0)";
  assert.equal(rungSourceText({ source: src, horizonSlots: 3, percentile: 0.85 }), src);
  assert.equal(rungSourceText({ source: "", horizonSlots: 7, percentile: 0.9 }), "90th percentile of the move within 7 slots");
});

test("headline block: the exact words", () => {
  assert.equal(APP.headline, "Close to GMGN's Auto fill rate, with at least 3 times less room for sandwich bots.");
  assert.equal(APP.lead, "Buy a pump.fun token with one signature, straight from your wallet. Three rising slippage levels measured from the token's own recent trades.");
  assert.equal(APP.fineprint, "Replayed on 125,609 real pump.fun buys across three windows, 20–22 Nov 2026. 'Room' is an upper limit: the most a bot could have taken, not money actually taken.");
  assert.equal(APP.buy.cancelNote, "Cancel stops new attempts; a buy already on its way can still fill until the cancel shows on chain.");
});

test("text scan of the two pages: banned words", () => {
  const files = ["lib/app-copy.ts", "app/buy/buy-app.tsx", "app/replay/replay-app.tsx", "app/app-shell.tsx", "app/app-parts.tsx"];
  for (const f of files) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), "utf8").toLowerCase();
    for (const bad of ["streams", "room left", "sol left open", "saved", "stolen", "lost", "level your device has opened"]) assert.ok(!text.includes(bad), `${f}: ${bad}`);
    assert.ok(!/(?<!percentage )points/.test(text), `${f}: points without "percentage"`);
  }
  assert.ok(APP.replay.ceilingCol.toLowerCase() === "the most a sandwich bot could have taken");
});

test("home counter: two flows, direct buys only", () => {
  assert.equal(COPY.counterSummary(12, 3, "mainnet"), "12 classic ladder orders · 3 direct buys on mainnet");
  assert.equal(COPY.counterSummary(24, 1, "mainnet"), "24 classic ladder orders · 1 direct buy on mainnet");
  assert.equal(COPY.directLine(1, 1), "1 direct buy: 1 from a PumpSwap pool, 0 from a bonding curve.");
  assert.equal(COPY.counterByTeam, "all by the team so far");
  assert.equal(COPY.directOnlyBuys, "Direct buys go out as Jito bundles: a buy that would not fill does not land, so only buys are counted.");
  assert.equal(COPY.directLine(5, 2), "5 direct buys: 2 from a PumpSwap pool, 3 from a bonding curve.");
  assert.ok(!JSON.stringify(COPY).includes("direct orders"));
});

test("cap: the suggestion, the calm note above it, the way back", () => {
  const above = "Above the suggested cap. The cap is the most your buy can fill above the price you saw, whatever happens in between: at 80% it can cost up to 80% more.";
  // The suggestion comes from the answer, whatever it is (15%..50%): never a fixed 50.
  assert.deepEqual(capNotes(true, 8000, 5000), { suggested: "suggested 50%", useSuggested: true, warning: above });
  assert.equal(capNotes(true, 2000, 1500).warning, APP.buy.capAbove("20"));
  assert.equal(capNotes(true, 2000, 1500).suggested, "suggested 15%");
  // At or below the suggestion: no note.
  assert.deepEqual(capNotes(true, 5000, 5000), { suggested: "suggested 50%", useSuggested: false, warning: null });
  assert.deepEqual(capNotes(true, 3000, 5000), { suggested: "suggested 50%", useSuggested: true, warning: null });
  // Following the suggestion, or not known yet: nothing to warn about.
  assert.deepEqual(capNotes(false, null, 5000), { suggested: "suggested 50%", useSuggested: false, warning: null });
  assert.deepEqual(capNotes(true, 9000, undefined), { suggested: null, useSuggested: false, warning: null });
  // An invalid own cap still offers the way back.
  assert.equal(capNotes(true, null, 5000).useSuggested, true);
  assert.equal(capNotes(true, 1250 + 5000, 5000).warning, APP.buy.capAbove("62.5"));
});

test("cap: which ladder request, what the field shows", () => {
  assert.deepEqual(capRequest(false, null, undefined), {}); // no cap parameter: learns the suggestion
  assert.deepEqual(capRequest(true, 8000, undefined), {}); // the suggestion first, then the user's cap
  assert.deepEqual(capRequest(true, 8000, 5000), { cap: 8000 });
  assert.deepEqual(capRequest(true, 5000, 5000), {});
  assert.deepEqual(capRequest(false, null, 3000), {}); // back to the suggestion
  assert.equal(capRequest(true, null, 5000), null); // an invalid own cap: no request
  assert.equal(capFieldText(false, "", 1500), "15");
  assert.equal(capFieldText(false, "", undefined), "");
  assert.equal(capFieldText(true, "80", 5000), "80");
  assert.equal(pctNumber(5000), "50");
  assert.equal(pctNumber(1250), "12.5");
  assert.equal(suggestionKey("M", 10n), "M|10");
});

test("test levels from the address bar: local development only, whole basis points, rising, within the cap", () => {
  assert.deepEqual(testRungsFrom("?rungs=1,300,600", true), [1, 300, 600]);
  assert.equal(testRungsFrom("?rungs=1,300,600", false), null, "never outside local development");
  assert.equal(testRungsFrom("", true), null);
  for (const bad of ["?rungs=1,300", "?rungs=0,300,600", "?rungs=300,100,600", "?rungs=1,300,10001", "?rungs=1.5,300,600", "?rungs=a,b,c"]) assert.equal(testRungsFrom(bad, true), null, bad);
  const l = { rungsBps: [50, 66, 136], capBps: 500, kind: "measured", perRung: [{ rung: 1, bps: 50, source: "a" }, { rung: 2, bps: 66, source: "b" }, { rung: 3, bps: 136, source: "c" }] };
  const t = withTestRungs(l as never, [1, 300, 600]) as unknown as typeof l & { testRungs?: boolean };
  assert.deepEqual(t.rungsBps, [1, 300, 500], "a level above the cap is the cap");
  assert.deepEqual(t.perRung.map((p) => p.bps), [1, 300, 500]);
  assert.ok(t.perRung.every((p) => p.source === APP.buy.testRungsSource));
  assert.equal(t.testRungs, true);
  assert.deepEqual(l.rungsBps, [50, 66, 136], "the answer itself is not changed");
});
