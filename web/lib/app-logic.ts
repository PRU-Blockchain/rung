// The pure part of the /buy and /replay pages: input checks, number and time formats, the buy's
// states in words, the receipt and the replay's cells. No DOM, no fetch: tested with node's own
// test runner (lib/app-logic.test.ts). Types come from the backend and the client library; the
// imports are type-only, so nothing of them runs here.

import type { DirectRunResult } from "@rung/client";
import type { BuyState, ServiceConfig } from "@rung/client/web";
import type { ladder } from "@rung/service";

import { APP } from "./app-copy.ts";

export type LadderResult = ladder.LadderServiceResult;
export type ReplayBuy = ladder.ReplayBuy;
export type ReplayResult = ladder.ReplayResult;
export type Network = ServiceConfig["network"];

/** GET /api/replay (service/src/handle.ts `replayRoute`). */
export interface ReplayAnswer {
  mint: string;
  venue: "curve" | "pool";
  venueAddress: string;
  requestedBuys: number;
  k: { source: string; value: number | null };
  approximate: boolean;
  approximateReasons: string[];
  result: ReplayResult | null;
  /** Buys replayed (0: none in the window read); absent from an older server. */
  buys?: number;
  /** With no buy to replay: one token that trades now on a venue Rung supports, when the server could find one. */
  suggestion?: { mint: string; symbol?: string; name?: string };
  reason?: string;
  /** windowSeconds: the window read (900, 3600), null when it was not read whole; absent from an older server (900). */
  data: { source: string; rowsReceived: number; sinceUnix: number; windowSeconds?: number | null };
}

/** pump.fun mints are created with 6 decimals. */
export const PUMP_DECIMALS = 6;
export const REPLAY_BUYS = 50;

export type Parsed<T> = { kind: "empty" } | { kind: "ok"; value: T } | { kind: "error"; message: string };

// --- token address -------------------------------------------------------------------------------

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A pasted mint, or the mint inside a pasted link (pump.fun, an explorer): the first 32..44-character base58 run. */
export function extractMint(text: string): string | null {
  const t = text.trim();
  if (BASE58_ADDRESS.test(t)) return t;
  for (const part of t.split(/[^1-9A-HJ-NP-Za-km-z]+/)) if (BASE58_ADDRESS.test(part)) return part;
  return null;
}

export function parseMint(text: string): Parsed<string> {
  if (text.trim() === "") return { kind: "empty" };
  const mint = extractMint(text);
  return mint ? { kind: "ok", value: mint } : { kind: "error", message: APP.tokenInvalid };
}

/** The token field's message: shown as soon as the text is not empty and holds no token address. */
export function mintFieldError(text: string): string | null {
  const m = parseMint(text);
  return m.kind === "error" ? m.message : null;
}

// --- numbers typed by the user ---------------------------------------------------------------------

/** "0,01" and "0.01" alike. */
const decimalText = (text: string) => text.trim().replace(",", ".");

/** SOL -> lamports, exactly; above 0 and, when given, at most `maxLamports`. */
export function parseAmount(text: string, maxLamports?: bigint): Parsed<bigint> {
  const t = decimalText(text);
  if (t === "") return { kind: "empty" };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[1] === "" && (m[2] ?? "") === "")) return { kind: "error", message: APP.buy.amountInvalid };
  const frac = m[2] ?? "";
  if (frac.length > 9) return { kind: "error", message: APP.buy.amountDecimals };
  const lamports = BigInt(m[1] || "0") * 1_000_000_000n + BigInt(frac.padEnd(9, "0") || "0");
  if (lamports <= 0n) return { kind: "error", message: APP.buy.amountZero };
  if (maxLamports !== undefined && lamports > maxLamports) return { kind: "error", message: APP.buy.amountMax(solText(maxLamports)) };
  return { kind: "ok", value: lamports };
}

/** The amount field's starting text: the remembered amount, else 0.01 SOL (a real value, so a pasted token alone asks for the ladder). */
export function initialAmountText(remembered: string | undefined): string {
  return remembered !== undefined && remembered.trim() !== "" ? remembered : "0.01";
}

/**
 * The buy page's remembered inputs (localStorage): the amount only. A max slippage is never kept, so every visit starts on
 * the suggested one; a value an earlier version stored is ignored.
 */
export function readBuyStore(raw: string | null): { amount?: string } {
  try {
    const v = JSON.parse(raw ?? "{}") as { amount?: unknown } | null;
    return typeof v?.amount === "string" ? { amount: v.amount } : {};
  } catch {
    return {};
  }
}

export const buyStoreText = (amountText: string) => JSON.stringify({ amount: amountText });

/** A percent with at most two decimals, above 0 and at most 100 -> basis points. */
export function parseCapPercent(text: string): Parsed<number> {
  const t = decimalText(text).replace(/%$/, "").trim();
  if (t === "") return { kind: "empty" };
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return { kind: "error", message: APP.buy.capInvalid };
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bps < 1 || bps > 10_000) return { kind: "error", message: APP.buy.capInvalid };
  return { kind: "ok", value: bps };
}

/** Whole lamports within min..max. Empty is an error: the field starts with the server's default. */
export function parseTip(text: string, min: bigint, max: bigint): Parsed<bigint> {
  const t = text.trim();
  const bad = { kind: "error" as const, message: APP.buy.tipInvalid(min.toLocaleString("en-US"), max.toLocaleString("en-US")) };
  if (!/^\d+$/.test(t)) return bad;
  const v = BigInt(t);
  return v < min || v > max ? bad : { kind: "ok", value: v };
}

const minBig = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * The tip fields' ranges, the same as the client library's checks (client/src/web/inputs.ts):
 * the Jito tip within the server's min..min(server max, 100,000), the relayer's within
 * 1,000..min(server cap, 5,000).
 */
export function tipRanges(c: Pick<ServiceConfig, "minTipLamports" | "maxTipLamports" | "relayerTipMaxLamports">) {
  return {
    jito: { min: BigInt(c.minTipLamports), max: minBig(BigInt(c.maxTipLamports), 100_000n) },
    relayer: { min: 1_000n, max: minBig(BigInt(c.relayerTipMaxLamports), 5_000n) },
  };
}

// --- formats ---------------------------------------------------------------------------------------

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Lamports -> "0.01 SOL", every significant decimal kept (at most 9). */
export function solText(lamports: bigint | string | number): string {
  const v = BigInt(lamports);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000_000n;
  const frac = (a % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${group(whole.toString())}${frac ? `.${frac}` : ""} SOL`;
}

/** A SOL amount the replay gives as a float: three decimals from 1 SOL up, then up to six. */
export function solFloatText(sol: number): string {
  if (!Number.isFinite(sol)) return "–";
  if (sol === 0) return "0 SOL";
  const digits = Math.abs(sol) >= 1 ? 3 : Math.abs(sol) >= 0.01 ? 4 : 6;
  const s = sol.toFixed(digits).replace(/\.?0+$/, "");
  return s === "0" || s === "-0" ? "< 0.000001 SOL" : `${s} SOL`;
}

/** Basis points -> "15%", "2.5%". */
export function pctText(bps: number): string {
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

/** A fraction -> "86.7%" (one decimal at most). */
export function rateText(fraction: number | null): string | null {
  if (fraction === null || !Number.isFinite(fraction)) return null;
  return `${(fraction * 100).toFixed(1).replace(/\.0$/, "")}%`;
}

/** Raw token units -> "2,798,996.66" (two decimals from 1 token up, else up to `decimals`). */
export function tokensText(raw: bigint | string, decimals = PUMP_DECIMALS): string {
  const v = BigInt(raw);
  const unit = 10n ** BigInt(decimals);
  const whole = v / unit;
  let frac = (v % unit).toString().padStart(decimals, "0");
  frac = (whole > 0n ? frac.slice(0, 2) : frac).replace(/0+$/, "");
  return `${group(whole.toString())}${frac ? `.${frac}` : ""}`;
}

/** Seconds -> "45 s", "3 min", "1 h 5 min". */
export function ageText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** Milliseconds since the epoch -> "14:03:22 UTC". */
export function utcClock(ms: number): string {
  return `${new Date(ms).toISOString().slice(11, 19)} UTC`;
}

/** Unix seconds -> "14:03 UTC". */
export function utcMinute(unix: number): string {
  return `${new Date(unix * 1000).toISOString().slice(11, 16)} UTC`;
}

/** 0.85 -> "85th", 0.975 -> "97.5th", 0.5 -> "50th". */
export function percentileText(fraction: number): string {
  const p = Math.round(fraction * 1000) / 10;
  const n = Number.isInteger(p) ? p : null;
  let suffix = "th";
  if (n !== null && !(n % 100 >= 11 && n % 100 <= 13)) suffix = ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${p}${suffix}`;
}

export const venueText = (venue: string) => (venue === "pool" ? APP.buy.venuePool : APP.buy.venueCurve);

export function explorerTxUrl(signature: string, network: Network): string {
  return `https://explorer.solana.com/tx/${signature}${network === "mainnet" ? "" : "?cluster=devnet"}`;
}

export function explorerAddressUrl(address: string, network: Network): string {
  return `https://explorer.solana.com/address/${address}${network === "mainnet" ? "" : "?cluster=devnet"}`;
}

// --- max slippage (the program's `cap`) and the site's suggestion ---------------------------------
//
// The user gives ONE number: the most they pay above the price they see now ("max slippage" on
// screen, `cap` in the program and the API). The three levels are Rung's tries inside it.
// GET /api/ladder answers `suggestedCapBps` on every answer (also when the request sent its own
// `cap`), so the page reads the suggestion from whichever answer it has: no extra request.

/** Basis points -> the percent number the user types: 5000 -> "50", 1250 -> "12.5". */
export const pctNumber = (bps: number) => (bps / 100).toFixed(2).replace(/\.?0+$/, "");

export const suggestionKey = (mint: string, amountLamports: bigint | string) => `${mint}|${amountLamports}`;

/**
 * Which ladder request to send. `own`: the user typed a max slippage (else the page follows the
 * suggestion). Null when the typed value is not valid. `{}`: no `cap` parameter (the server applies
 * its suggestion); `{ cap }`: the user's own value.
 */
export function capRequest(own: boolean, userBps: number | null): { cap?: number } | null {
  if (!own) return {};
  return userBps === null ? null : { cap: userBps };
}

/** The suggestion an answer carries: `suggestedCapBps`, or (an older server) `capBps` of an answer to a request without `cap`. */
export function suggestionOf(answer: { capBps: number; suggestedCapBps?: number }, sentCap: boolean): number | undefined {
  if (typeof answer.suggestedCapBps === "number") return answer.suggestedCapBps;
  return sentCap ? undefined : answer.capBps;
}

/** What the field shows: the user's text, or the suggestion while the user has not changed it. */
export function capFieldText(own: boolean, text: string, suggestedBps: number | undefined): string {
  if (own) return text;
  return suggestedBps === undefined ? "" : pctNumber(suggestedBps);
}

/** The small lines by the field: the suggestion (with its reason while followed), the way back to it, and the calm note above it. */
export function capNotes(
  own: boolean,
  userBps: number | null,
  suggestedBps: number | undefined,
): { suggested: string | null; why: string | null; useSuggested: boolean; warning: string | null } {
  if (suggestedBps === undefined) return { suggested: null, why: null, useSuggested: false, warning: null };
  const differs = own && userBps !== null && userBps !== suggestedBps;
  return {
    suggested: APP.buy.capSuggested(pctNumber(suggestedBps)),
    why: own ? null : APP.buy.capWhy,
    useSuggested: own && (userBps === null || differs),
    warning: own && userBps !== null && userBps > suggestedBps ? APP.buy.capAbove(pctNumber(userBps)) : null,
  };
}

// --- the ladder card --------------------------------------------------------------------------------

export function kindSentence(kind: string): string {
  return APP.buy.kind[kind] ?? APP.buy.kindUnknown;
}

const STRONG = new Set(["mayhem-curve", "mayhem-agent-trades"]);

/** Mayhem warnings stand out (without blocking); the others are calm information lines. */
export function splitWarnings(warnings: readonly string[]): { strong: string[]; calm: string[] } {
  const strong: string[] = [];
  const calm: string[] = [];
  for (const w of new Set(warnings)) (STRONG.has(w) ? strong : calm).push(APP.buy.warnings[w] ?? w);
  return { strong, calm };
}

/**
 * "120 trades used; the newest is 40 s old." Given the ladder's kind: when the pooled pump.fun table was mixed in, its
 * sentence follows, so a ladder from a few trades does not read as measured from those trades alone.
 */
export function dataLine(d: Pick<LadderResult["data"], "tradesUsed" | "newestTradeAgeSeconds">, kind?: string): string {
  const line = APP.buy.dataLine(d.tradesUsed, d.newestTradeAgeSeconds === null ? null : ageText(d.newestTradeAgeSeconds));
  return kind === "measured+prior" ? `${line} ${kindSentence(kind)}` : line;
}

/** Height of each level's bar, 0..1 of the tallest drawn value (the cap, or the top level if higher). */
export function barHeights(rungsBps: readonly number[], capBps: number): number[] {
  const top = Math.max(capBps, ...rungsBps, 1);
  return rungsBps.map((b) => Math.max(0.06, b / top));
}

// --- the buy's live state ---------------------------------------------------------------------------

export type Phase = "idle" | "building" | "wallet" | "sending" | "filled" | "not-bought" | "cancelled";

export interface Live {
  phase: Phase;
  /** The highest level open (0: none yet; 1..3). */
  open: number;
  /** 1..3 once filled. */
  filledLevel?: number;
  reason?: string;
  refused?: boolean;
  error?: boolean;
  /** The buy landed and failed: its network fee was paid. */
  landedFailed?: boolean;
  /** Not bought because the wallet approval used up the buy's lifetime. */
  slowApproval?: boolean;
}

export const IDLE: Live = { phase: "idle", open: 0 };

export const isRunning = (l: Live) => l.phase === "building" || l.phase === "wallet" || l.phase === "sending";
export const isDone = (l: Live) => l.phase === "filled" || l.phase === "not-bought" || l.phase === "cancelled";

/**
 * True when the wallet came back with fewer than 24 slots (about five seconds) of the buy's lifetime left, or after it:
 * too little for the reference record and the buy to land. The lifetime runs from the moment the buy is built, before the
 * wallet opens (about 150 slots: a transaction's blockhash does not live longer).
 */
export function slowApproval(r?: { signSlot?: bigint; walletReturnedSlot?: bigint; validUntilSlot?: bigint }): boolean {
  if (!r || r.signSlot === undefined || r.walletReturnedSlot === undefined || r.validUntilSlot === undefined) return false;
  return r.validUntilSlot - r.walletReturnedSlot < 24n;
}

const landedFailed = (r?: Pick<DirectRunResult, "log">) => Boolean(r?.log?.some((e) => e.action === "landed-failed"));

/** One state of `buy()` applied to the page's live state. */
export function nextLive(prev: Live, s: BuyState): Live {
  switch (s.state) {
    case "building":
      return { phase: "building", open: 0 };
    case "waiting-for-wallet":
      return { ...prev, phase: "wallet" };
    case "sending":
      return { ...prev, phase: "sending", open: Math.max(prev.open, 1) };
    case "level-opened":
      // set_level(1) opens the second level, set_level(2) the third.
      return { ...prev, phase: "sending", open: Math.min(3, Math.max(prev.open, s.level + 1)) };
    case "filled":
      return { ...prev, phase: "filled", filledLevel: s.result.fill ? s.result.fill.rungIndex + 1 : undefined, reason: s.result.reason };
    case "not-bought":
      return { ...prev, phase: "not-bought", reason: s.reason, refused: s.refused, error: s.error, landedFailed: landedFailed(s.result), slowApproval: slowApproval(s.result) };
    case "cancelled":
      return { ...prev, phase: "cancelled", reason: s.reason, landedFailed: landedFailed(s.result) };
    default:
      return prev;
  }
}

/** The status line for the live state. */
export function statusText(l: Live, rungsBps: readonly number[]): string {
  const S = APP.buy.state;
  switch (l.phase) {
    case "building":
      return S.building;
    case "wallet":
      return S.wallet;
    case "sending":
      return l.open <= 1 ? S.sending(pctText(rungsBps[0])) : S.level(l.open);
    case "filled":
      return l.filledLevel ? S.filled(l.filledLevel) : APP.buy.receiptHeading;
    case "not-bought":
      return l.refused ? S.refused : l.error ? S.error : S.notBought;
    case "cancelled":
      return S.cancelled;
    default:
      return "";
  }
}

export type StepState = "pending" | "open" | "tried" | "filled" | "unused";

/** Each level's state for the three-step indicator. */
export function stepStates(l: Live): [StepState, StepState, StepState] {
  return [1, 2, 3].map((n): StepState => {
    if (l.phase === "filled" && l.filledLevel) return n === l.filledLevel ? "filled" : n < l.filledLevel ? "tried" : "unused";
    if (isRunning(l)) return n <= l.open ? "open" : "pending";
    if (l.phase === "idle") return "pending";
    return n <= l.open ? "tried" : "unused";
  }) as [StepState, StepState, StepState];
}

/** While a buy runs and a higher level has been opened: what that level now allows. */
export function levelOpenedLine(l: Live, rungsBps: readonly number[]): string | null {
  if (!isRunning(l) || l.open < 2) return null;
  return APP.buy.levelOpened(l.open, pctText(rungsBps[l.open - 1]));
}

/** One plain sentence on where a level came from: the server's own text, or the horizon when it sent none. */
export function rungSourceText(r: { source?: string | null; horizonSlots: number; percentile: number }): string {
  const s = (r.source ?? "").trim();
  return s !== "" ? s : APP.buy.horizon(r.horizonSlots, percentileText(r.percentile));
}

/** The line for "not bought" / "cancelled": what was paid. */
export function paidLine(l: Live): string {
  return l.landedFailed ? APP.buy.landedFailed : APP.buy.nothingPaid;
}

/** Under "Not bought.": why, in words, when the buy ran out without filling (not for a refusal, an error or a landed failure). */
export function notBoughtWhy(l: Live, rungsBps: readonly number[]): string | null {
  if (l.phase !== "not-bought" || l.refused || l.error || l.landedFailed) return null;
  return l.open >= 3 && rungsBps.length >= 3 ? APP.buy.notBoughtAllLevels(pctText(rungsBps[2])) : APP.buy.notBoughtExpired;
}

// --- the receipt -----------------------------------------------------------------------------------

export interface ReceiptInput {
  result: Pick<DirectRunResult, "fill" | "buySignature">;
  amountLamports: bigint;
  /** The quote the buy was built against (the market's seen expected tokens). */
  seenExpectedTokens: bigint | null;
  rungsBps: readonly number[];
  network: Network;
  /** Mainnet: the Jito tip inside the buy (paid only by a filled buy). */
  tipLamports?: bigint;
  balanceBefore?: bigint | null;
  balanceAfter?: bigint | null;
}

export interface Receipt {
  level: string | null;
  tokens: string | null;
  vsSeen: string | null;
  spent: string | null;
  tip: string | null;
  rest: string | null;
  total: string | null;
  txUrl: string | null;
}

/** Paid per token against the price seen: spent x seen tokens / (tokens x amount) - 1, as words. */
export function vsSeenText(spent: bigint, tokens: bigint, amount: bigint, seenTokens: bigint): string | null {
  if (tokens <= 0n || amount <= 0n || seenTokens <= 0n) return null;
  const ppm = Number((spent * seenTokens * 1_000_000n) / (tokens * amount)) - 1_000_000;
  const bps = Math.round(ppm / 100);
  if (bps === 0) return APP.buy.same;
  return bps > 0 ? APP.buy.above(pctText(bps)) : APP.buy.below(pctText(-bps));
}

export function receipt(i: ReceiptInput): Receipt {
  const f = i.result.fill;
  const tip = f && i.network === "mainnet" && i.tipLamports !== undefined ? i.tipLamports : null;
  let total: bigint | null = null;
  if (i.balanceBefore != null && i.balanceAfter != null) total = i.balanceBefore - i.balanceAfter;
  let rest: bigint | null = null;
  if (f && total !== null) {
    const r = total - f.lamportsSpent - (tip ?? 0n);
    rest = r >= 0n ? r : null;
  }
  return {
    level: f ? APP.buy.rLevel(f.rungIndex + 1, pctText(i.rungsBps[f.rungIndex] ?? 0)) : null,
    tokens: f ? tokensText(f.tokensBought) : null,
    vsSeen: f && i.seenExpectedTokens !== null ? vsSeenText(f.lamportsSpent, f.tokensBought, i.amountLamports, i.seenExpectedTokens) : null,
    spent: f ? solText(f.lamportsSpent) : null,
    tip: tip !== null ? solText(tip) : null,
    rest: rest !== null ? solText(rest) : null,
    total: total !== null && total >= 0n ? solText(total) : null,
    txUrl: i.result.buySignature ? explorerTxUrl(i.result.buySignature, i.network) : null,
  };
}

// --- the replay -------------------------------------------------------------------------------------

/** The window the replay read, in words ("the last hour"); null when it was not read whole. An older server: 15 minutes. */
function windowWords(seconds: number | null | undefined): string | null {
  const s = seconds === undefined ? 900 : seconds;
  if (s === null) return null;
  const R = APP.replay;
  return s === 3600 ? R.windowHour : s < 3600 ? R.windowMinutes(Math.round(s / 60)) : R.windowHours(Math.round(s / 3600));
}

/** "Trades since 13:00 UTC (the last hour); 1 row read." */
export function replayDataText(d: ReplayAnswer["data"]): string {
  return APP.replay.dataAge(utcMinute(d.sinceUnix), windowWords(d.windowSeconds), d.rowsReceived);
}

export const replaySummaryText = (buys: number) => APP.replay.summary(buys);

/** No buy to show (no SOL-quoted trades, or none of them a buy that could be replayed): the plain empty state. */
export const isReplayEmpty = (a: Pick<ReplayAnswer, "result">) => !a.result || a.result.rungAuto.buys === 0;

/** "No buys in the last 24 hours." */
export function replayEmptyText(d: ReplayAnswer["data"]): string {
  return APP.replay.noBuys(windowWords(d.windowSeconds), utcMinute(d.sinceUnix));
}

/** "Live…pump": a mint shortened for a button. */
export const shortMint = (mint: string) => (mint.length > 10 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint);

/**
 * The empty replay's notice: no buy in the last hour, and the token the server suggests (one that trades now) as a button
 * label, its symbol or a short mint. Null suggestion: the notice alone.
 */
export function replayEmptyNotice(a: Pick<ReplayAnswer, "data" | "suggestion">): { text: string; suggestion: { mint: string; label: string } | null } {
  const R = APP.replay;
  const s = a.suggestion && BASE58_ADDRESS.test(a.suggestion.mint) ? a.suggestion : null;
  const symbol = s?.symbol?.trim();
  const suggestion = s ? { mint: s.mint, label: symbol ? symbol : shortMint(s.mint) } : null;
  if (a.data.windowSeconds === 3600) return { text: `${R.noBuysHour} ${suggestion ? R.tryLive : R.tryLiveNone}`, suggestion };
  return { text: suggestion ? `${replayEmptyText(a.data)} ${R.tryLive}` : replayEmptyText(a.data), suggestion };
}

export function filledText(t: Pick<ReplayResult["rungAuto"], "fills" | "buys" | "fillRate">): string {
  return APP.replay.filledOf(t.fills, t.buys, rateText(t.fillRate));
}

export function autoCell(b: ReplayBuy): string {
  if (!b.auto.filled || b.auto.tryNumber === null) return APP.replay.notFilled;
  return APP.replay.autoFilled(b.auto.tryNumber, pctText(b.rungsBps[b.auto.tryNumber - 1] ?? 0));
}

export function tableCell(b: ReplayBuy): string {
  const pct = pctText(b.marketCapTable.toleranceBps);
  return b.marketCapTable.filled ? APP.replay.tableFilled(pct) : APP.replay.notFilledAt(pct);
}

// --- API errors -------------------------------------------------------------------------------------

export interface ApiFailure {
  /** HTTP status; 0 when no answer came. */
  status: number;
  /** The body's `{ error }`, when there was one. */
  error?: string;
  timeout?: boolean;
}

/** An API failure in words: a plain title, and the server's own text as detail. */
export function describeApiError(f: ApiFailure): { title: string; detail?: string } {
  const A = APP.api;
  const detail = f.error && f.error.trim() ? f.error.trim() : undefined;
  if (f.timeout) return { title: A.timeout };
  if (f.status === 0) return { title: A.unreachable };
  if (f.status === 404 && detail && /^no venue for this mint/.test(detail)) return { title: A.noVenue, detail };
  if (f.status === 400 && detail && /mint is not a base58 address/.test(detail)) return { title: APP.tokenInvalid };
  if (f.status === 400) return { title: A.badInput, detail };
  if (f.status === 429) return { title: A.tooMany, detail };
  if (f.status === 502) return { title: A.chain, detail };
  if (f.status === 503) return { title: A.unavailable, detail };
  if (f.status === -1) return { title: A.notJson };
  return { title: A.unavailable, detail: detail ?? `HTTP ${f.status}` };
}

// --- test levels (local development only) --------------------------------------------------------

/**
 * Levels typed into the address bar, `?rungs=1,300,600` (basis points). Honoured ONLY by a local
 * development server: on mainnet a level raise cannot be made to happen on demand, and a first
 * level of 1 basis point makes the price pass it almost at once. The ladder card says so, and
 * shows the levels that will be signed.
 */
export function testRungsFrom(search: string, isDev: boolean): [number, number, number] | null {
  if (!isDev) return null;
  const raw = new URLSearchParams(search).get("rungs");
  if (!raw) return null;
  const parts = raw.split(",");
  if (parts.length !== 3 || !parts.every((p) => /^[0-9]+$/.test(p))) return null;
  const r = parts.map(Number) as [number, number, number];
  if (!r.every((x) => x >= 1 && x <= 10_000) || r[0] > r[1] || r[1] > r[2]) return null;
  return r;
}

/** The ladder answer with the test levels in place of the measured ones (each at most the cap). */
export function withTestRungs(l: LadderResult, rungs: [number, number, number]): LadderResult & { testRungs: true } {
  const bps = rungs.map((x) => Math.min(x, l.capBps)) as [number, number, number];
  return { ...l, rungsBps: bps, perRung: l.perRung.map((p, i) => ({ ...p, bps: bps[i], source: APP.buy.testRungsSource })) as LadderResult["perRung"], testRungs: true };
}
