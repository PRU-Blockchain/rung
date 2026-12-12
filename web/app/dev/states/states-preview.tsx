"use client";

// The buy card in every state, one under the other, from one fixed example (not a real token, not a
// real buy). Nothing here fetches, connects a wallet or sends anything: every action is a no-op.

import { APP } from "@/lib/app-copy";
import { type LadderResult, type Live, type Parsed, type ReplayAnswer, capFieldText, receipt, walletGuardsLine } from "@/lib/app-logic";
import { type LevelTexts, checkLevels, levelTexts, previewLevels, withCustomRungs, youngWhy } from "@/lib/custom-levels";
import { atLeastTokens } from "@/lib/min-tokens";

import { BuyCard, type BuyCardProps, type LadderState } from "../../buy/buy-card";
import { ReplayResultView } from "../../replay/replay-app";
import StairsBackdrop from "../../stairs-backdrop";

const noop = () => undefined;
const MINT = "Samp1eMint111111111111111111111111111pump";
const SEEN = 2_798_996_657_422n;
const RUNGS: [number, number, number] = [50, 50, 75];
const AT = Date.UTC(2026, 11, 11, 14, 3, 22);

const rung = (n: 1 | 2 | 3, bps: number, slots: number) => ({
  rung: n,
  horizonSlots: slots,
  percentile: 0.85,
  analogs: 100,
  effectiveSample: 100,
  rawMeasured: bps / 10_000,
  ruleRung: bps / 10_000,
  bps,
  cappedByUser: false,
  source: `85th percentile of the last 100 buys' ${slots}-slot move`,
});

const LADDER: LadderResult = {
  mint: MINT,
  venue: "pool",
  amountLamports: "10000000",
  rungsBps: RUNGS,
  capBps: 1500,
  suggestedCapBps: 1500,
  kind: "measured",
  perRung: [rung(1, 50, 3), rung(2, 50, 7), rung(3, 75, 11)],
  warnings: [],
  impact: { shareOfReserveBps: 2, aboveNoticeLine: false, noticeLineLamports: "1000000000" },
  quote: { slot: 480_000_000, expectedTokens: SEEN.toString(), rawTokens: SEEN.toString(), seenQuoteReserve: "1", seenBaseReserve: "1" },
  data: {
    source: "CoinGecko onchain API",
    venueAddress: MINT,
    tradesUsed: 100,
    rowsReceived: 100,
    newestTradeUnix: null,
    oldestTradeUnix: null,
    newestTradeAgeSeconds: 40,
    method: null,
    chainPriceGapBps: null,
  },
  age: { seconds: 40, source: "sample" },
} as LadderResult;

const MAYHEM: LadderResult = {
  ...LADDER,
  venue: "curve",
  kind: "fallback",
  warnings: ["mayhem-curve", "thin-history"],
  impact: { shareOfReserveBps: 180, aboveNoticeLine: true, noticeLineLamports: "125000000" },
  data: { ...LADDER.data, tradesUsed: 0 },
} as LadderResult;

const CUSTOM: LadderResult = { ...LADDER, capBps: 2000 };

// A young curve (under 10 minutes): fixed 15 / 40 / 50% levels, which the user may type over (lib/custom-levels.ts).
const YOUNG_RUNGS: [number, number, number] = [1500, 4000, 5000];
const YOUNG: LadderResult = {
  ...LADDER,
  venue: "curve",
  kind: "young-curve",
  rungsBps: YOUNG_RUNGS,
  capBps: 5000,
  suggestedCapBps: 5000,
  perRung: YOUNG_RUNGS.map((b, i) => ({ ...rung((i + 1) as 1 | 2 | 3, b, 3 + 4 * i), rawMeasured: null, source: "fixed level for a young curve" })) as LadderResult["perRung"],
  data: { ...LADDER.data, tradesUsed: 0, newestTradeAgeSeconds: 6 },
  age: { seconds: 240, source: "sample" },
} as LadderResult;

const youngLevels = (texts: LevelTexts | null, open: boolean, capBps = 5000) => {
  const check = texts ? checkLevels(texts, capBps) : null;
  return {
    editable: true,
    open,
    custom: texts !== null,
    texts: texts ?? levelTexts(YOUNG_RUNGS),
    previewBps: texts ? previewLevels(texts, YOUNG_RUNGS) : null,
    check,
    why: youngWhy(240),
    notice: null,
    onEdit: noop,
    onDone: noop,
    onText: noop,
    onPreset: noop,
    onReset: noop,
  };
};
const TYPED: LevelTexts = ["5", "10", "20"];
const TYPED_RUNGS: [number, number, number] = [500, 1000, 2000];

const ok = (data: LadderResult): LadderState => ({ status: "ok", key: "sample", data, at: AT });
const parsedOk = (v: number): Parsed<number> => ({ kind: "ok", value: v });

const RECEIPT = receipt({
  result: { fill: { rungIndex: 1, tokensBought: 2_790_000_000_000n, lamportsSpent: 10_000_000n, minTokensOut: 0n, referenceSlot: 1n, slot: 2n }, buySignature: "Samp1eSignature" } as never,
  amountLamports: 10_000_000n,
  seenExpectedTokens: SEEN,
  rungsBps: RUNGS,
  network: "mainnet",
  tipLamports: 10_000n,
  balanceBefore: 1_000_000_000n,
  balanceAfter: 987_950_000n,
});

const base: BuyCardProps = {
  network: "mainnet",
  buyEnabled: true,
  maxAmountLamports: 10_000_000_000n,
  mintText: MINT,
  onMintText: noop,
  onMintBlur: noop,
  mintError: null,
  amountText: "0.01",
  onAmountText: noop,
  onAmountBlur: noop,
  amountError: null,
  wallet: { name: "phantom", address: "Samp1eWa11et1111111111111111111111111111111" },
  walletBusy: null,
  walletMsg: null,
  available: ["phantom", "solflare"],
  onConnect: noop,
  noAutoFocus: true,
  onDisconnect: noop,
  detectWallets: () => ["phantom", "solflare"],
  onDetected: noop,
  hasInputs: true,
  ladder: ok(LADDER),
  onRefresh: noop,
  cap: { own: false, fieldText: capFieldText(false, "", 1500), parsed: { kind: "empty" }, suggestedBps: 1500, onText: noop, onReset: noop },
  tips: { jitoText: "10000", relayerText: "1000", onJito: noop, onRelayer: noop, jito: { kind: "ok", value: 10_000n }, relayer: { kind: "ok", value: 1_000n } },
  live: { phase: "idle", open: 0 },
  liveRungs: null,
  signedAtLeast: null,
  walletLine: null,
  receipt: null,
  logs: [],
  cancelAsked: false,
  canBuy: true,
  buyNote: null,
  onBuy: noop,
  onCancel: noop,
};

const running = (live: Live): Partial<BuyCardProps> => ({ live, liveRungs: RUNGS, signedAtLeast: atLeastTokens(SEEN, 1500), canBuy: false });

const STATES: { name: string; props: Partial<BuyCardProps> }[] = [
  {
    name: "Empty, two wallets installed, choice open",
    props: { mintText: "", amountText: "", wallet: null, hasInputs: false, ladder: { status: "idle" }, canBuy: false, buyNote: APP.buy.connectFirst, preview: { chooserOpen: true } },
  },
  {
    name: "Empty, one wallet installed (one tap connects it)",
    props: { mintText: "", amountText: "", wallet: null, available: ["phantom"], detectWallets: () => ["phantom"], hasInputs: false, ladder: { status: "idle" }, canBuy: false, buyNote: APP.buy.connectFirst },
  },
  {
    name: "Just connected (the button confirms for a moment)",
    props: { mintText: "", amountText: "", hasInputs: false, ladder: { status: "idle" }, canBuy: false, buyNote: APP.buy.needLadder, preview: { justConnected: true } },
  },
  {
    name: "Empty, no wallet installed",
    props: { mintText: "", amountText: "", wallet: null, available: [], detectWallets: () => [], hasInputs: false, ladder: { status: "idle" }, canBuy: false, buyNote: APP.buy.connectFirst },
  },
  { name: "Reading the ladder", props: { ladder: { status: "loading", key: "sample" }, canBuy: false, buyNote: APP.buy.needLadder } },
  { name: "Ladder ready", props: {} },
  {
    name: "Max slippage being edited (above the suggestion)",
    props: { ladder: ok(CUSTOM), cap: { ...base.cap, own: true, fieldText: "20", parsed: parsedOk(2000) }, preview: { capOpen: true } },
  },
  { name: "Young curve: fixed levels, Edit", props: { ladder: ok(YOUNG), cap: { ...base.cap, fieldText: "50", suggestedBps: 5000 }, levels: youngLevels(null, false) } },
  { name: "Young curve: levels being typed", props: { ladder: ok(withCustomRungs(YOUNG, TYPED_RUNGS)), cap: { ...base.cap, fieldText: "50", suggestedBps: 5000 }, levels: youngLevels(TYPED, true) } },
  {
    name: "Young curve: a level below the one before (Buy off)",
    props: { ladder: ok(YOUNG), cap: { ...base.cap, fieldText: "50", suggestedBps: 5000 }, levels: youngLevels(["10", "5", "20"], true), canBuy: false, buyNote: APP.buy.levels.fixFirst },
  },
  {
    name: "Young curve: max slippage lowered under a typed level (Buy off)",
    props: {
      ladder: ok({ ...YOUNG, capBps: 1500, rungsBps: [1500, 1500, 1500] }),
      cap: { ...base.cap, own: true, fieldText: "15", parsed: parsedOk(1500), suggestedBps: 5000 },
      levels: youngLevels(TYPED, false, 1500),
      canBuy: false,
      buyNote: APP.buy.levels.fixFirst,
    },
  },
  { name: "Young curve: typed levels, ready to buy", props: { ladder: ok(withCustomRungs(YOUNG, TYPED_RUNGS)), cap: { ...base.cap, fieldText: "50", suggestedBps: 5000 }, levels: youngLevels(TYPED, false) } },
  {
    name: "Young curve: trying level 2 of the typed levels",
    props: { ladder: ok(withCustomRungs(YOUNG, TYPED_RUNGS)), cap: { ...base.cap, fieldText: "50", suggestedBps: 5000 }, levels: youngLevels(TYPED, false), live: { phase: "sending", open: 2 }, liveRungs: TYPED_RUNGS, signedAtLeast: atLeastTokens(SEEN, 5000), canBuy: false },
  },
  { name: "Typed levels dropped: the curve passed 10 minutes", props: { levels: { ...youngLevels(null, false), editable: false, notice: APP.buy.levels.droppedMeasured } } },
  { name: "Waiting for the wallet", props: running({ phase: "wallet", open: 0 }) },
  { name: "Trying level 1", props: running({ phase: "sending", open: 1 }) },
  { name: "Trying level 2", props: { ...running({ phase: "sending", open: 2 }), logs: ["14:03:25 level 1: price above the limit, waiting", "14:03:26 set_level(1) sent"] } },
  { name: "Trying level 3", props: running({ phase: "sending", open: 3 }) },
  { name: "Trying level 1, the wallet added its own checks", props: { ...running({ phase: "sending", open: 1 }), walletLine: walletGuardsLine({ count: 2, minTokens: 2_380_000_000_000n }) } },
  { name: "Cancelling (Cancel pressed, not yet on chain)", props: { ...running({ phase: "sending", open: 2, cancelAsked: true }), cancelAsked: true } },
  // QA, 11 Dec 2026: the states client/test/web-scenarios.test.ts found (lib/app-logic.ts).
  { name: "Price past level 3, waiting (the owner's case)", props: running({ phase: "sending", open: 3, now: "above-levels" }) },
  { name: "Price past level 1, no higher level for this buy", props: running({ phase: "sending", open: 1, now: "above-open", noRaise: true }) },
  { name: "Price past the max slippage, waiting", props: running({ phase: "sending", open: 2, now: "above-cap" }) },
  { name: "The buy is on chain, not yet confirmed", props: running({ phase: "sending", open: 1, now: "landing" }) },
  { name: "Cancelling (while the wallet is open)", props: { ...running({ phase: "wallet", open: 0, cancelAsked: true }), cancelAsked: true } },
  { name: "Not bought: past level 3 until expiry", props: { ...running({ phase: "not-bought", open: 3, endWhy: "above-levels", reason: "slot 1151 is past valid_until_slot 1150" }), canBuy: true } },
  { name: "Connection dropped while the buy was out", props: { ...running({ phase: "not-bought", open: 1, error: true, lostTrack: true, reason: "HTTP 502 Bad Gateway" }), canBuy: true } },
  { name: "Wallet added its Lighthouse guard", props: { ...running({ phase: "not-bought", open: 0, refused: true, walletTxRefused: true, walletGuard: true }), canBuy: true } },
  { name: "The wallet's own check cancelled the buy on chain", props: { ...running({ phase: "not-bought", open: 1, landedFailed: true, guardFailed: true, endWhy: "expired" }), canBuy: true } },
  {
    name: "The wallet's own check would have cancelled the buy",
    props: { ...running({ phase: "not-bought", open: 1, guardWouldFail: { source: "price", requiredTokens: 2_380_000_000_000n }, endWhy: "expired" }), canBuy: true },
  },
  { name: "Filled on level 2, receipt", props: { ...running({ phase: "filled", open: 2, filledLevel: 2 }), receipt: RECEIPT, canBuy: true } },
  { name: "Not bought", props: { ...running({ phase: "not-bought", open: 3, reason: "the price stayed above level 3 until the buy expired" }), canBuy: true } },
  { name: "Not bought: slow approval", props: { ...running({ phase: "not-bought", open: 0, slowApproval: true, reason: "slot 1152 is past valid_until_slot 1147" }), canBuy: true } },
  { name: "Cancelled", props: { ...running({ phase: "cancelled", open: 1, reason: "level 255" }), canBuy: true } },
  { name: "Error from the server", props: { ladder: { status: "error", key: "sample", failure: { status: 503, error: "the trade history is unavailable (CoinGecko onchain API)" } }, canBuy: false, buyNote: APP.buy.needLadder } },
  { name: "Mayhem warning, little history, large amount", props: { ladder: ok(MAYHEM), amountText: "0.1" } },
];

// The /replay result, from a fixed example too (the page itself needs the trade history API).
const REPLAY: ReplayAnswer = {
  mint: MINT,
  venue: "pool",
  venueAddress: MINT,
  requestedBuys: 50,
  k: { source: "sample", value: null },
  approximate: false,
  approximateReasons: [],
  data: { source: "sample", rowsReceived: 120, sinceUnix: AT / 1000 - 900 },
  result: {
    venue: "pool",
    method: "sample",
    approximate: false,
    delaySlots: 3,
    capBps: null,
    solUsd: 140,
    slotRange: [480_000_000, 480_002_000],
    rungAuto: { buys: 50, fills: 47, fillRate: 0.94, mostASandwichBotCouldHaveTakenSol: 0.0123 },
    marketCapTable: { buys: 50, fills: 49, fillRate: 0.98, mostASandwichBotCouldHaveTakenSol: 0.0481 },
    buys: [
      { slot: 480_000_100, tx: "Samp1eTx1", sol: 0.5, rungsBps: RUNGS, auto: { filled: true, tryNumber: 1, mostASandwichBotCouldHaveTakenSol: 0.001 }, marketCapTable: { toleranceBps: 950, marketCapUsd: 2e6, filled: true, mostASandwichBotCouldHaveTakenSol: 0.004 } },
      { slot: 480_000_200, tx: "Samp1eTx2", sol: 0.2, rungsBps: RUNGS, auto: { filled: false, tryNumber: null, mostASandwichBotCouldHaveTakenSol: 0 }, marketCapTable: { toleranceBps: 950, marketCapUsd: 2e6, filled: true, mostASandwichBotCouldHaveTakenSol: 0.002 } },
    ],
  },
} as ReplayAnswer;

export default function StatesPreview() {
  return (
    <>
    <section className="stage state-stage" aria-labelledby="state-stage">
      <StairsBackdrop />
      <h2 id="state-stage">
        <span className="sample-tag">{APP.preview.sample}</span> Ladder ready, on the home page background
      </h2>
      <div className="stage-card">
        <BuyCard {...base} />
      </div>
    </section>
    <div className="states">
      {STATES.map((s, i) => (
        <section key={s.name} className="state" aria-labelledby={`state-${i}`}>
          <h2 id={`state-${i}`}>
            <span className="sample-tag">{APP.preview.sample}</span> {s.name}
          </h2>
          <div className="stage-card">
            <BuyCard {...base} {...s.props} />
          </div>
        </section>
      ))}
    </div>
    <section className="state replay-state" aria-labelledby="state-replay">
      <h2 id="state-replay">
        <span className="sample-tag">{APP.preview.sample}</span> /replay result
      </h2>
      <ReplayResultView data={REPLAY} copied={false} onCopy={noop} />
    </section>
    </>
  );
}
