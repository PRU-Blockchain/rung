// node --test lib/*.test.ts (node 24 runs TypeScript by stripping the types; no extra package).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { getJson } from "./app-api.ts";
import { APP } from "./app-copy.ts";
import { COPY } from "./copy.ts";
import {
  askCancel,
  isRunning,
  startLive,
  fundsCheck,
  isWalletGuard,
  walletChangeText,
  slowApproval,
  testRungsFrom,
  withTestRungs,
  IDLE,
  type Live,
  ageText,
  autoCell,
  barHeights,
  capEdit,
  capFieldText,
  capNotes,
  capParsed,
  capRequest,
  pctNumber,
  suggestionKey,
  suggestionOf,
  describeApiError,
  explorerTxUrl,
  extractMint,
  kindSentence,
  nextLive,
  notBoughtWhy,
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
  dataLine,
  initialAmountText,
  mintFieldError,
  readBuyStore,
  buyStoreText,
  replayDataText,
  replayEmptyText,
  replayEmptyNotice,
  shortMint,
  replaySummaryText,
  isReplayEmpty,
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
  // the site's limit since 11 Dec 2026: 10 SOL per buy
  assert.deepEqual(parseAmount("10", 10_000_000_000n), { kind: "ok", value: 10_000_000_000n });
  const overTen = parseAmount("10.000000001", 10_000_000_000n);
  assert.equal(overTen.kind === "error" && overTen.message, "Up to 10 SOL per buy on this site.");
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
  assert.equal(levelOpenedLine(l, rungs), "Level 2 requested: once the network shows it, the buy may fill up to 25% above the reference.");
  // A level the price has passed does not look like the one being tried.
  assert.deepEqual(stepStates(l), ["tried", "open", "pending"]);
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
  // Why, in words: two levels tried -> it expired; all three tried -> the price stayed above level 3.
  assert.equal(notBoughtWhy(expired, rungs), APP.buy.notBoughtExpired);
  // (Since 11 Dec 2026 the "all three" sentence needs the log's last decision to be the price past level 3.)
  const allTried = nextLive(nextLive(l, { state: "level-opened", level: 2 }), {
    state: "not-bought",
    reason: "the blockhash expired",
    result: result({ outcome: "not-bought", log: [{ action: "submit-buy", reason: "inside level 2" }, { action: "wait", reason: "beyond-rung-2" }] }),
  });
  assert.equal(notBoughtWhy(allTried, [50, 69, 190]), APP.buy.notBoughtAllLevels("1.9%"));
  assert.equal(notBoughtWhy(refused, rungs), null);
  assert.equal(notBoughtWhy(error, rungs), APP.buy.errorNext);
  const landed = nextLive(l, { state: "not-bought", reason: "landed and failed", result: result({ outcome: "not-bought", log: [{ action: "landed-failed" }] }) });
  assert.equal(paidLine(landed), APP.buy.landedFailed);
  const cancelled = nextLive(l, { state: "cancelled", reason: "level 255" });
  assert.equal(statusText(cancelled, rungs), APP.buy.state.cancelled);
});

// QA of 11 Dec 2026 (client/test/web-scenarios.test.ts drives these through whole buys).
const S = APP.buy.state;
const wait = (reason: string) => ({ action: "wait", reason });
const sent = { action: "submit-buy", reason: "inside level 0" };

test("while a buy runs: passed levels read 'tried', and the headline says when the price is past a level, the levels or the max", () => {
  const rungs = [100, 300, 600] as const;
  let l: Live = nextLive(nextLive(IDLE, { state: "building" }), { state: "sending" });
  l = nextLive(nextLive(l, { state: "level-opened", level: 1 }), { state: "level-opened", level: 2 });
  assert.deepEqual(stepStates(l), ["tried", "tried", "open"]);
  assert.equal(statusText(l, rungs), S.level(3));
  assert.equal(statusText(nextLive(l, { state: "progress", now: "above-levels" }), rungs), S.aboveLevels("6%"));
  assert.equal(statusText(nextLive(l, { state: "progress", now: "above-cap" }), rungs), S.aboveCap);
  assert.equal(statusText(nextLive(l, { state: "progress", now: "landing" }), rungs), S.landing);
  const back = nextLive(nextLive(l, { state: "progress", now: "above-levels" }), { state: "progress", now: "trying" });
  assert.equal(statusText(back, rungs), S.level(3));
  // Level 1 only, the record not usable yet: the next level opens later; without a record, never.
  const one = nextLive(nextLive(IDLE, { state: "sending" }), { state: "progress", now: "above-open" });
  assert.equal(statusText(one, rungs), S.aboveOpen(1, "1%"));
  assert.equal(statusText(nextLive(one, { state: "no-raise" }), rungs), S.aboveOpenNoRaise(1, "1%"));
});

test("why a buy was not bought, from its log: past level 3, past the max, levels that could not open, refused by the network", () => {
  const rungs = [100, 300, 600] as const;
  const three = nextLive(nextLive(nextLive(IDLE, { state: "sending" }), { state: "level-opened", level: 1 }), { state: "level-opened", level: 2 });
  const end = (from: Live, log: object[], extra: Partial<Live> = {}) =>
    nextLive({ ...from, ...extra }, { state: "not-bought", reason: "the blockhash expired (block height 9 > 8)", result: result({ outcome: "not-bought", log }) });
  assert.equal(notBoughtWhy(end(three, [sent, wait("beyond-rung-2")]), rungs), APP.buy.notBoughtAllLevels("6%"));
  assert.equal(notBoughtWhy(end(three, [sent, wait("beyond-cap")]), rungs), APP.buy.notBoughtCap);
  const one = nextLive(IDLE, { state: "sending" });
  assert.equal(notBoughtWhy(end(one, [sent, wait("beyond-open-level")]), rungs), APP.buy.notBoughtNoRaise(1, "1%"));
  assert.equal(notBoughtWhy(end(one, [{ action: "transport-refused", reason: "buy refused: HTTP 429" }]), rungs), APP.buy.notBoughtNetwork);
  assert.equal(notBoughtWhy(end(one, [sent]), rungs), APP.buy.notBoughtExpired);
  // The price needed level 2, set_level(1) was handed out, and the chain never showed it (not landed, or refused).
  const two = nextLive(one, { state: "level-opened", level: 1 });
  const raising = { action: "submit-buy", reason: "the price needs level 1 (open: 0); set_level(1) in flight: the buy fills at it only once the chain shows it" };
  assert.equal(notBoughtWhy(end(two, [sent, raising]), rungs), APP.buy.notBoughtRaise(2));
  // A balance that may not cover the first buy's account rent is named.
  assert.equal(notBoughtWhy(end(one, [sent], { lowFunds: true }), rungs), `${APP.buy.notBoughtExpired} ${APP.buy.notBoughtLowFunds}`);
  // A landed failure says what to do next; its fee line stays.
  const failed = nextLive(one, { state: "not-bought", reason: "landed and failed", result: result({ outcome: "not-bought", log: [{ action: "landed-failed", reason: "x" }] }) });
  assert.equal(paidLine(failed), APP.buy.landedFailed);
  assert.equal(notBoughtWhy(failed, rungs), APP.buy.landedFailedNext);
  // A slow approval has its own line: no second "expired" sentence; no level shows as tried.
  const slow = nextLive(nextLive(IDLE, { state: "waiting-for-wallet" }), {
    state: "not-bought",
    reason: "the wallet returned late",
    result: result({ outcome: "not-bought", signSlot: 1n, walletReturnedSlot: 200n, validUntilSlot: 150n }),
  });
  assert.equal(slow.slowApproval, true);
  assert.equal(notBoughtWhy(slow, rungs), null);
  assert.deepEqual(stepStates(slow), ["unused", "unused", "unused"]);
});

test("an error after the buy was signed and sent: the card does not say 'nothing was sent'", () => {
  const rungs = [100, 300, 600] as const;
  const before = nextLive(nextLive(IDLE, { state: "waiting-for-wallet" }), { state: "not-bought", reason: "config: HTTP 503", error: true });
  assert.equal(statusText(before, rungs), S.error);
  assert.equal(notBoughtWhy(before, rungs), APP.buy.errorNext);
  const after = nextLive(nextLive(nextLive(IDLE, { state: "sending" }), { state: "submitted" }), { state: "not-bought", reason: "HTTP 500 Internal Server Error", error: true });
  assert.equal(after.lostTrack, true);
  assert.equal(statusText(after, rungs), S.noContact);
  assert.equal(paidLine(after), APP.buy.noContactPaid);
  assert.equal(notBoughtWhy(after, rungs), null);
});

test("review 11 Dec: 'may still fill' only once a buy was submitted; the wallet step never undoes 'sending'", () => {
  const rungs = [100, 300, 600] as const;
  // The loop ran (sending) but no buy was ever submitted (a cancel while the wallet was open, the price past the
  // levels): an error then means nothing is out.
  const notOut = nextLive(nextLive(IDLE, { state: "sending" }), { state: "not-bought", reason: "HTTP 502 Bad Gateway", error: true });
  assert.equal(notOut.lostTrack, false);
  assert.equal(statusText(notOut, rungs), S.error);
  // Submitted, then the wallet step arriving late does not take the card back to "approve in your wallet".
  const out = nextLive(nextLive(nextLive(IDLE, { state: "building" }), { state: "sending" }), { state: "submitted" });
  assert.equal(out.submitted, true);
  const late = nextLive(out, { state: "waiting-for-wallet" });
  assert.equal(late.phase, "sending");
  assert.equal(nextLive(late, { state: "not-bought", reason: "HTTP 429", error: true }).lostTrack, true);
  // A new buy starts clean.
  assert.equal(nextLive(out, { state: "building" }).submitted, undefined);
});

test("review 11 Dec: a level opening clears the price line of the level before; a devnet simulation refusal is not blamed on a block engine", () => {
  const rungs = [100, 300, 600] as const;
  const above = nextLive(nextLive(IDLE, { state: "sending" }), { state: "progress", now: "above-open" });
  assert.equal(statusText(above, rungs), S.aboveOpen(1, "1%"));
  const opened = nextLive(above, { state: "level-opened", level: 1 });
  assert.equal(opened.now, undefined);
  assert.equal(statusText(opened, rungs), S.level(2));
  const one = nextLive(IDLE, { state: "sending" });
  const sim = nextLive(one, {
    state: "not-bought",
    reason: "slot 1041 is past valid_until_slot 1040",
    result: result({ outcome: "not-bought", log: [{ action: "transport-refused", reason: "buy refused: simulation failed: pump: TooMuchSolRequired (6002)" }] }),
  });
  assert.equal(sim.endWhy, "simulation-refused");
  assert.equal(notBoughtWhy(sim, rungs), APP.buy.notBoughtSimulation);
});

test("the wallet's refusals: not signed, a changed transaction, and the wallet's own Lighthouse guard in plain words", () => {
  const rungs = [100, 300, 600] as const;
  const declined = nextLive(nextLive(IDLE, { state: "waiting-for-wallet" }), { state: "not-bought", reason: "the wallet did not sign; nothing was sent", refused: true });
  assert.equal(statusText(declined, rungs), S.refused);
  const changed = nextLive(IDLE, { state: "not-bought", refused: true, reason: "the wallet's transaction is refused (the message is the one built but the user's signature does not verify); nothing was sent" });
  assert.equal(statusText(changed, rungs), S.walletTxRefused);
  assert.equal(notBoughtWhy(changed, rungs), APP.buy.walletTxRefusedNext);
  const L2 = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
  const RUNG = "Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio";
  const TIP = "11111111111111111111111111111111";
  const guardReason = `the wallet's transaction is refused (the returned transaction has 4 instructions besides ComputeBudget where 2 were built: returned [${RUNG}, ${TIP}, ${L2}, ${L2}], built [${RUNG}, ${TIP}]); nothing was sent`;
  assert.equal(isWalletGuard(guardReason), true);
  assert.equal(isWalletGuard(guardReason.replace(`${L2}, ${L2}`, `${L2}, ${TIP}`)), false);
  const guard = nextLive(IDLE, { state: "not-bought", refused: true, reason: guardReason });
  assert.equal(statusText(guard, rungs), S.walletGuard);
  assert.equal(notBoughtWhy(guard, rungs), APP.buy.walletGuardNext);
  // The technical reason stays under Details (the log), not on the card twice.
  assert.equal(guard.reason, undefined);
  const verdict = (reason: string) => ({ verdict: { accepted: false as const, reason: reason.replace(/^the wallet's transaction is refused \(|\); nothing was sent$/g, "") } });
  assert.equal(walletChangeText(verdict(guardReason)), null);
  assert.equal(walletChangeText(verdict("the fee payer is X, not the user Y")), APP.buy.walletChangeRefused);
  assert.equal(walletChangeText({ verdict: { accepted: true, changed: true, priorityFeeLamportsBefore: 1_000n, priorityFeeLamportsAfter: 20_000n } }), APP.buy.walletChanged("0.000001 SOL", "0.00002 SOL"));
  assert.equal(walletChangeText({ verdict: { accepted: true, changed: false } }), null);
  // A guard rule's refusal (checkWalletSignedBuy, 11 Dec 2026) reads as the wallet's own checks too.
  const memory = "the wallet's transaction is refused (wallet guard: instruction 5: MemoryWrite (0) is not an assertion; only Lighthouse assertions are accepted); nothing was sent";
  assert.equal(isWalletGuard(memory), true);
  assert.equal(statusText(nextLive(IDLE, { state: "not-bought", refused: true, reason: memory }), rungs), S.walletGuard);
  assert.equal(walletChangeText(verdict(memory)), null);
});

test("the wallet's own checks accepted: one plain line with its token floor, tighter than the max slippage or not; a check that failed on chain says so", () => {
  const B = APP.buy;
  const fees = { accepted: true as const, changed: true as const, priorityFeeLamportsBefore: 1_000n, priorityFeeLamportsAfter: 1_000n };
  const floor = 259_030_974_482n;
  assert.equal(walletChangeText({ verdict: { ...fees, guards: { count: 2, minTokens: floor, capFloorTokens: 300_000_000_000n, balanceBeforeTokens: 0n } } }), B.walletGuardsAdded("259,030.97"));
  assert.equal(
    walletChangeText({ verdict: { ...fees, guards: { count: 2, minTokens: floor, capFloorTokens: 172_687_337_654n, balanceBeforeTokens: 0n } } }),
    `${B.walletGuardsAdded("259,030.97")} ${B.walletGuardsTight}`,
  );
  // Second review, 11 Dec 2026: the floor is the account's balance after the buy. "Tighter" compares what must arrive
  // (floor - balance before) with the buy's own floor, and is not said when the balance before is not known.
  assert.equal(walletChangeText({ verdict: { ...fees, guards: { count: 2, minTokens: floor, capFloorTokens: 172_687_337_654n } } }), B.walletGuardsAdded("259,030.97"));
  assert.equal(
    walletChangeText({ verdict: { ...fees, guards: { count: 2, minTokens: floor, capFloorTokens: 172_687_337_654n, balanceBeforeTokens: 200_000_000_000n } } }),
    B.walletGuardsAdded("259,030.97"),
  );
  assert.match(B.walletGuardsAdded("X"), /balance of this token would end below X/);
  assert.equal(walletChangeText({ verdict: { ...fees, guards: { count: 1 } } }), B.walletGuardsPlain);
  // The fee changed as well: both, in one line.
  assert.equal(
    walletChangeText({ verdict: { ...fees, priorityFeeLamportsAfter: 20_000n, guards: { count: 2, minTokens: floor } } }),
    `${B.walletGuardsAdded("259,030.97")} ${B.walletChanged("0.000001 SOL", "0.00002 SOL")}`,
  );
  assert.equal(walletChangeText({ verdict: { ...fees, guards: { count: 0 } } }), B.walletChanged("0.000001 SOL", "0.000001 SOL"));
  const rungs = [100, 300, 600] as const;
  const failed = nextLive(nextLive(IDLE, { state: "sending" }), {
    state: "not-bought",
    reason: "the buy landed and failed: the wallet's own guard (Lighthouse) failed: Lighthouse: error (6001)",
    result: result({ outcome: "not-bought", walletGuardFailed: true, log: [{ action: "landed-failed", reason: "x" }] }),
  });
  assert.equal(paidLine(failed), B.walletGuardFailed);
  assert.equal(notBoughtWhy(failed, rungs), B.landedFailedNext);
  const plain = nextLive(nextLive(IDLE, { state: "sending" }), { state: "not-bought", reason: "x", result: result({ outcome: "not-bought", log: [{ action: "landed-failed", reason: "x" }] }) });
  assert.equal(paidLine(plain), B.landedFailed);
  // Which check failed on chain is not known: the text does not say it was the token amount.
  assert.doesNotMatch(B.walletGuardFailed, /fewer tokens/);
  // Mainnet's road drops a failing buy: the check that would have cancelled it, from the price or the road's simulation.
  const would = (w: object) => nextLive(nextLive(IDLE, { state: "sending" }), { state: "not-bought", reason: "expired", result: result({ outcome: "not-bought", walletGuardWouldFail: w, log: [] }) });
  const byPrice = would({ source: "price", requiredTokens: floor });
  assert.equal(paidLine(byPrice), B.walletGuardWouldFail("259,030.97"));
  assert.match(paidLine(byPrice), /Nothing was paid\.$/);
  assert.equal(notBoughtWhy(byPrice, rungs), B.landedFailedNext);
  assert.equal(paidLine(would({ source: "simulation" })), B.walletGuardWouldFailPlain);
});

test("cancel: the headline says it is cancelling; a buy that filled anyway says so", () => {
  const rungs = [100, 300, 600] as const;
  const wallet = nextLive(nextLive(IDLE, { state: "building" }), { state: "waiting-for-wallet" });
  assert.equal(statusText(askCancel(wallet), rungs), S.cancelWallet);
  assert.equal(statusText(askCancel(nextLive(IDLE, { state: "building" })), rungs), S.cancelling);
  const running = askCancel(nextLive(wallet, { state: "sending" }));
  assert.equal(statusText(running, rungs), S.cancelling);
  assert.equal(askCancel(IDLE), IDLE);
  const filled = nextLive(running, { state: "filled", result: result({ fill: { rungIndex: 0 } }) });
  assert.equal(statusText(filled, rungs), S.filledAfterCancel(1));
  const cancelled = nextLive(running, { state: "cancelled", reason: "cancelled: the record is at level 255" });
  assert.equal(statusText(cancelled, rungs), S.cancelled);
  assert.equal(paidLine(cancelled), APP.buy.nothingPaid);
});

test("funds: a balance below the amount, tip and fee stops the buy before the wallet; one that may not cover a first buy's rent is flagged", () => {
  assert.equal(fundsCheck({ balance: null, amount: 10_000_000n }).kind, "ok");
  const short = fundsCheck({ balance: 9_000_000n, amount: 10_000_000n, tip: 1_000n });
  assert.equal(short.kind, "short");
  assert.equal(short.kind === "short" && short.message, APP.buy.notEnoughSol("0.009 SOL", "0.010011 SOL"));
  assert.equal(fundsCheck({ balance: 11_000_000n, amount: 10_000_000n, tip: 1_000n }).kind, "maybe-short");
  assert.equal(fundsCheck({ balance: 20_000_000n, amount: 10_000_000n, tip: 1_000n }).kind, "ok");
  // The card at Buy: short stops with the reason in words and no "try again" line; maybe-short is remembered.
  const stopped = startLive(short);
  assert.equal(statusText(stopped, [100, 300, 600]), APP.buy.state.error);
  assert.equal(stopped.reason, APP.buy.notEnoughSol("0.009 SOL", "0.010011 SOL"));
  assert.equal(notBoughtWhy(stopped, [100, 300, 600]), null);
  assert.equal(paidLine(stopped), APP.buy.nothingPaid);
  assert.equal(isRunning(stopped), false);
  const flagged = nextLive(startLive({ kind: "maybe-short" }), { state: "building" });
  assert.equal(flagged.lowFunds, true);
  assert.deepEqual(startLive({ kind: "ok" }), { phase: "building", open: 0, lowFunds: undefined });
});

test("amounts at the site limit: 10 SOL accepted, above it, 0 and not a number refused", () => {
  const max = 10_000_000_000n;
  assert.deepEqual(parseAmount("10", max), { kind: "ok", value: max });
  assert.deepEqual(parseAmount("10.000000001", max), { kind: "error", message: APP.buy.amountMax("10 SOL") });
  assert.deepEqual(parseAmount("0", max), { kind: "error", message: APP.buy.amountZero });
  assert.deepEqual(parseAmount("abc", max), { kind: "error", message: APP.buy.amountInvalid });
  assert.deepEqual(parseAmount("", max), { kind: "empty" });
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
  assert.equal(APP.headline, "Stop guessing slippage.");
  assert.equal(APP.subline, "Three slippage levels measured from each token's own trades. One signature, nothing deposited.");
  assert.equal(APP.lead, "Buy a pump.fun token with one signature, straight from your wallet. Three rising slippage levels measured from the token's own recent trades.");
  assert.equal(APP.proof, "Replayed on 125,609 real pump.fun buys: the fill rate of GMGN's Auto (99.02% against 99.04%), with about 6 times less room for sandwich bots.");
  assert.equal(APP.roomNote, "'Room' is an upper limit: the most a bot could have taken, not money actually taken.");
  assert.equal(APP.buy.cancelNote, "Cancel stops new attempts; a buy already on its way can still fill until the cancel shows on chain.");
});

test("text scan of the two pages: banned words", () => {
  const files = ["lib/app-copy.ts", "app/buy/buy-app.tsx", "app/buy/buy-card.tsx", "app/buy/ladder-steps.tsx", "app/how-it-works.tsx", "app/replay/replay-app.tsx", "app/app-shell.tsx", "app/app-parts.tsx"];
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

test("max slippage: the suggestion, its reason, the calm note above it, the way back", () => {
  const above = "Above the suggested max. Whatever happens while you approve, this buy can fill up to 80% above the price you see now.";
  const why = "for this token's ladder";
  // The suggestion comes from the answer, whatever it is (15%..50%): never a fixed 50.
  assert.deepEqual(capNotes(true, 8000, 5000), { suggested: "suggested 50%", why: null, useSuggested: true, warning: above });
  assert.equal(capNotes(true, 2000, 1500).warning, APP.buy.capAbove("20"));
  assert.equal(capNotes(true, 2000, 1500).suggested, "suggested 15%");
  // At or below the suggestion: no note.
  assert.deepEqual(capNotes(true, 5000, 5000), { suggested: "suggested 50%", why: null, useSuggested: false, warning: null });
  assert.deepEqual(capNotes(true, 3000, 5000), { suggested: "suggested 50%", why: null, useSuggested: true, warning: null });
  // Following the suggestion: its reason, nothing to warn about.
  assert.deepEqual(capNotes(false, null, 3000), { suggested: "suggested 30%", why, useSuggested: false, warning: null });
  assert.deepEqual(capNotes(true, 9000, undefined), { suggested: null, why: null, useSuggested: false, warning: null });
  // An invalid own value still offers the way back.
  assert.equal(capNotes(true, null, 5000).useSuggested, true);
  assert.equal(capNotes(true, 6250, 5000).warning, APP.buy.capAbove("62.5"));
});

test("max slippage: one request per change, the suggestion from any answer", () => {
  assert.deepEqual(capRequest(false, null), {}); // following the suggestion: no cap parameter
  assert.deepEqual(capRequest(true, 8000), { cap: 8000 }); // the user's own value, in the same single request
  assert.deepEqual(capRequest(true, 5000), { cap: 5000 });
  assert.equal(capRequest(true, null), null); // an invalid own value: no request
  // suggestedCapBps is on every answer, also when the request sent its own cap.
  assert.equal(suggestionOf({ capBps: 8000, suggestedCapBps: 2400 }, true), 2400);
  assert.equal(suggestionOf({ capBps: 2400, suggestedCapBps: 2400 }, false), 2400);
  // An older server without the field: only an answer to a request without cap tells it.
  assert.equal(suggestionOf({ capBps: 5000 }, false), 5000);
  assert.equal(suggestionOf({ capBps: 8000 }, true), undefined);
  assert.equal(capFieldText(false, "", 1500), "15");
  assert.equal(capFieldText(false, "", undefined), "");
  assert.equal(capFieldText(true, "80", 5000), "80");
  assert.equal(pctNumber(5000), "50");
  assert.equal(pctNumber(1250), "12.5");
  assert.equal(suggestionKey("M", 10n), "M|10");
});

test("max slippage field: deleting every character keeps it empty, no snap back to the suggestion", () => {
  // The owner's report: the field shows 15, delete "5" then "1"; it must stay empty, not show 15 again.
  let s = { own: false, text: "" };
  assert.equal(capFieldText(s.own, s.text, 1500), "15");
  s = capEdit("1");
  assert.equal(capFieldText(s.own, s.text, 1500), "1");
  s = capEdit("");
  assert.deepEqual(s, { own: true, text: "" });
  assert.equal(capFieldText(s.own, s.text, 1500), "");
  // Partial input is kept as typed.
  for (const t of ["0", "0.", ",5", "0,"]) assert.equal(capFieldText(capEdit(t).own, capEdit(t).text, 1500), t);
});

test("max slippage field: empty is not a value yet (no request, a short message)", () => {
  assert.deepEqual(capParsed(false, ""), { kind: "empty" }); // following the suggestion
  assert.deepEqual(capParsed(true, ""), { kind: "error", message: APP.buy.capEmpty });
  assert.deepEqual(capParsed(true, "  "), { kind: "error", message: APP.buy.capEmpty });
  assert.equal(capRequest(true, null), null);
  assert.deepEqual(capParsed(true, "0,5"), { kind: "ok", value: 50 });
  assert.deepEqual(capParsed(true, ",5"), { kind: "ok", value: 50 });
  assert.deepEqual(capParsed(true, ".25"), { kind: "ok", value: 25 });
  assert.equal(capParsed(true, "0").kind, "error");
  assert.equal(capParsed(true, "0.").kind, "error");
  assert.equal(capParsed(true, "100.01").kind, "error");
  assert.equal(APP.buy.capEmpty.includes("—"), false);
});

test("max slippage: the exact words", () => {
  const B = APP.buy;
  assert.equal(B.capLabel, "Max slippage");
  assert.equal(B.capHelp, "The most you'll pay above the price you see now. Rung tries tighter first. Up to 100%.");
  assert.equal(B.capSuggested("24"), "suggested 24%");
  assert.equal(B.capWhy, "for this token's ladder");
  assert.equal(B.useSuggested, "use suggested");
  assert.equal(B.ladderIntro, "Rung tries the tightest level first and steps up only if the price has moved. It never goes past your max slippage.");
  assert.equal(B.levelBasis, "Each level is counted from the live price at the moment your buy goes out.");
  assert.equal(B.capLine("30%"), "Max slippage 30%: counted from the price you see now. No level can take you past it.");
  assert.equal(B.cappedByUser, "held at your max slippage");
  assert.equal(B.fitHeading, "How these two fit together");
  assert.equal(
    B.fitExample,
    "You see a price of 100 and set max slippage 30%. While you approve, the price moves to 108. Level 3 (20%) may then fill up to 129.6. Your max slippage stops everything at 130. With a max slippage of 21% the same level would stop at 121.",
  );
  assert.ok(APP.replay.rulesNote(null).includes("the max slippage the buy page suggests"));
});

/** Every text of APP (functions called with sample arguments), for the scans below. */
function allTexts(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (typeof v === "function") return allTexts((v as (...a: unknown[]) => unknown)("X", "Y", "Z"));
  if (v && typeof v === "object") return Object.values(v).flatMap(allTexts);
  return [];
}

test("no user-visible \"cap\" on the buy and replay pages (market cap aside)", () => {
  const capWord = (t: string) => /\bcap(s|ped)?\b/i.test(t.replace(/market[- ]cap/gi, ""));
  const shown = allTexts(APP).filter(capWord);
  assert.deepEqual(shown, []);
  // Text written straight into the JSX of the pages (between tags), not through APP.
  for (const f of ["app/buy/buy-app.tsx", "app/buy/buy-card.tsx", "app/buy/ladder-steps.tsx", "app/replay/replay-app.tsx", "app/app-shell.tsx", "app/app-parts.tsx"]) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    const jsxText = [...src.matchAll(/>\s*([A-Za-z][^<>{}();=]*?)\s*</g)].map((m) => m[1]);
    assert.deepEqual(jsxText.filter(capWord), [], f);
  }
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

test("replay: the window actually read, singular and plural, an empty state instead of 0 buys", () => {
  const at = Date.UTC(2026, 11, 11, 13, 0) / 1000; // 13:00 UTC
  const data = (windowSeconds: number | null | undefined, rowsReceived: number) => ({ source: "CoinGecko onchain API", sinceUnix: at, rowsReceived, windowSeconds });
  assert.equal(replayDataText(data(900, 2)), "Trades since 13:00 UTC (the last 15 minutes); 2 rows read.");
  assert.equal(replayDataText(data(3600, 1)), "Trades since 13:00 UTC (the last hour); 1 row read.");
  assert.equal(replayDataText(data(86400, 148)), "Trades since 13:00 UTC (the last 24 hours); 148 rows read.");
  assert.equal(replayDataText(data(null, 600)), "Trades since 13:00 UTC; 600 rows read.", "a window not read whole: no window named");
  assert.equal(replayDataText(data(undefined, 3)), "Trades since 13:00 UTC (the last 15 minutes); 3 rows read.", "an older server: 15 minutes");
  assert.equal(replaySummaryText(1), "This token's last 1 real buy, re-checked under two rules");
  assert.equal(replaySummaryText(50), "This token's last 50 real buys, re-checked under two rules");
  assert.equal(replayEmptyText(data(86400, 0)), "No buys in the last 24 hours.");
  assert.equal(replayEmptyText(data(3600, 0)), "No buys in the last hour.");
  assert.equal(replayEmptyText(data(null, 0)), "No buys since 13:00 UTC.");
  const answer = (buys: number | null) => ({ result: buys === null ? null : { rungAuto: { buys } } }) as never;
  assert.equal(isReplayEmpty(answer(null)), true);
  assert.equal(isReplayEmpty(answer(0)), true);
  assert.equal(isReplayEmpty(answer(1)), false);
});

test("replay with no buy in the last hour: one notice, and one button for a token that trades now (symbol, else a short mint)", () => {
  const at = Date.UTC(2026, 11, 11, 13, 0) / 1000;
  const LIVE = "LiveLiveccccddddeeeeffffgggghhhhiiiipump";
  const hour = { source: "CoinGecko onchain API", sinceUnix: at, rowsReceived: 0, windowSeconds: 3600 };
  assert.deepEqual(replayEmptyNotice({ data: hour, suggestion: { mint: LIVE, symbol: "LIVE", name: "Live Token" } }), {
    text: "No buys of this token in the last hour. Try one that is trading now:",
    suggestion: { mint: LIVE, label: "LIVE" },
  });
  assert.deepEqual(replayEmptyNotice({ data: hour, suggestion: { mint: LIVE } }).suggestion, { mint: LIVE, label: "Live…pump" });
  assert.deepEqual(replayEmptyNotice({ data: hour, suggestion: { mint: LIVE, symbol: "  " } }).suggestion, { mint: LIVE, label: "Live…pump" });
  assert.deepEqual(replayEmptyNotice({ data: hour }), { text: "No buys of this token in the last hour. Try a token that is trading now.", suggestion: null });
  // a suggestion that is not a token address is not shown
  assert.equal(replayEmptyNotice({ data: hour, suggestion: { mint: "nope", symbol: "X" } }).suggestion, null);
  // an hour that could not be read whole (an older server, a held-back call): the window actually read is named
  assert.deepEqual(replayEmptyNotice({ data: { ...hour, windowSeconds: 900 } }), { text: "No buys in the last 15 minutes.", suggestion: null });
  assert.equal(replayEmptyNotice({ data: { ...hour, windowSeconds: 900 }, suggestion: { mint: LIVE, symbol: "LIVE" } }).text, "No buys in the last 15 minutes. Try one that is trading now:");
  assert.equal(shortMint(LIVE), "Live…pump");
});

test("amount: 0.01 SOL is the starting value, so a pasted token alone asks for the ladder", () => {
  assert.equal(initialAmountText(undefined), "0.01");
  assert.equal(initialAmountText(""), "0.01");
  assert.equal(initialAmountText("  "), "0.01");
  assert.equal(initialAmountText("0.05"), "0.05", "a remembered amount still comes back");
  assert.deepEqual(parseAmount(initialAmountText(undefined), 100_000_000n), { kind: "ok", value: 10_000_000n });
  // a server maximum below 0.01: the usual check says so
  const low = parseAmount(initialAmountText(undefined), 5_000_000n);
  assert.equal(low.kind === "error" && low.message, APP.buy.amountMax("0.005 SOL"));
  assert.equal(APP.buy.amountMax("0.1 SOL"), "Up to 0.1 SOL per buy on this site.");
});

test("remembered inputs: the amount only; a max slippage typed earlier never comes back", () => {
  assert.deepEqual(readBuyStore('{"amount":"0.05","cap":"0.01"}'), { amount: "0.05" });
  assert.deepEqual(readBuyStore('{"cap":"0.01"}'), {});
  assert.deepEqual(readBuyStore(null), {});
  assert.deepEqual(readBuyStore("not json"), {});
  assert.deepEqual(readBuyStore('{"amount":5}'), {});
  assert.deepEqual(JSON.parse(buyStoreText("0.05")), { amount: "0.05" });
});

test("token field: a message as soon as the text is not a token address", () => {
  assert.equal(mintFieldError("not-a-token"), APP.tokenInvalid);
  assert.equal(mintFieldError(MINT.slice(0, 20)), APP.tokenInvalid);
  assert.equal(mintFieldError(""), null);
  assert.equal(mintFieldError("   "), null);
  assert.equal(mintFieldError(MINT), null);
  assert.equal(mintFieldError(`https://pump.fun/coin/${MINT}`), null);
});

test("ladder line: 1 trade, 2 trades; the pooled table's sentence beside it when it was mixed in", () => {
  assert.equal(dataLine({ tradesUsed: 1, newestTradeAgeSeconds: 40 }), "1 trade used; the newest is 40 s old.");
  assert.equal(dataLine({ tradesUsed: 2, newestTradeAgeSeconds: null }), "2 trades used.");
  assert.equal(dataLine({ tradesUsed: 1, newestTradeAgeSeconds: null }, "measured+prior"), `1 trade used. ${APP.buy.kind["measured+prior"]}`);
  assert.equal(dataLine({ tradesUsed: 120, newestTradeAgeSeconds: 40 }, "measured"), "120 trades used; the newest is 40 s old.");
});

test("a slow approval is named:the wallet came back with too little of the buy's lifetime left", () => {
  // signed at 1000, valid until 1147 (about 30 s); the wallet returned at 1144: nothing can land in three slots
  assert.equal(slowApproval({ signSlot: 1000n, walletReturnedSlot: 1144n, validUntilSlot: 1147n }), true);
  assert.equal(slowApproval({ signSlot: 1000n, walletReturnedSlot: 1150n, validUntilSlot: 1147n }), true, "past the last valid slot");
  assert.equal(slowApproval({ signSlot: 1000n, walletReturnedSlot: 1012n, validUntilSlot: 1147n }), false, "a prompt approval");
  assert.equal(slowApproval({ signSlot: 1000n, validUntilSlot: 1147n }), false, "the wallet never returned: not this case");
  assert.equal(slowApproval(undefined), false);
  const live = nextLive(IDLE, { state: "not-bought", reason: "slot 1152 is past valid_until_slot 1147", result: { signSlot: 1000n, walletReturnedSlot: 1144n, validUntilSlot: 1147n, log: [] } } as never);
  assert.equal(live.slowApproval, true);
  assert.equal(APP.buy.slowApproval, "The approval took too long. A signed buy stays valid for about 30 seconds from the moment your wallet opens, and that time ran out before the buy could fill. Nothing was paid. Press Buy again and approve right away.");
  assert.equal(APP.buy.walletHint, "Approve it right away: a signed buy stays valid for about 30 seconds.");
});
