// Levels typed by the user, on a young curve only. Under 10 minutes a curve has no trade history to measure, so the
// service gives it fixed levels (kind "young-curve"); there the user may type the three levels instead. A measured
// ladder is never edited. Typed levels belong to one token and last while its curve is young; nothing is stored in
// the browser. Pure (tests: lib/custom-levels.test.ts).

import { APP } from "./app-copy.ts";
import { type LadderResult, type Parsed, pctNumber, pctText } from "./app-logic.ts";

const L = APP.buy.levels;

export type LevelTexts = [string, string, string];
export type LevelRungs = [number, number, number];

/** The product's lowest level (the rule's RUNG_FLOOR, 0.5%), in basis points. The program itself takes 1..10,000. */
export const LEVEL_FLOOR_BPS = 50;

/** The answer kind of the fixed young-curve ladder (GET /api/ladder `kind`). */
export const YOUNG_KIND = "young-curve";

/** One tap writes these levels. */
export const LEVEL_PRESETS: LevelTexts[] = [["5", "10", "20"]];

/** The levels the user typed, for one token. */
export interface CustomLevels {
  mint: string;
  texts: LevelTexts;
}

export type LevelsCheck =
  | { ok: true; rungsBps: LevelRungs; errors: [null, null, null]; message: null }
  | { ok: false; errors: [string | null, string | null, string | null]; message: string };

/** Only the fixed young-curve ladder can be typed over (never a measured one, never the development test levels). */
export function canEditLevels(l: { kind: string; testRungs?: true } | null | undefined): boolean {
  return Boolean(l && l.kind === YOUNG_KIND && !("testRungs" in l && l.testRungs));
}

/** Why the levels are fixed: the curve's age when known, else the service's reserve test. */
export const youngWhy = (ageSeconds: number | null | undefined) => (typeof ageSeconds === "number" ? L.whyAge : L.whyReserve);

/** "15", "2,5", "12.25%": a percent above 0 with at most two decimals, as basis points. Range checks come after. */
export function parseLevelPercent(text: string): Parsed<number> {
  const t = text.trim().replace(",", ".").replace(/%$/, "").trim();
  if (t === "") return { kind: "empty" };
  // ",5" and ".5" read as 0.5.
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t) ?? /^()\.(\d{1,2})$/.exec(t);
  if (!m) return { kind: "error", message: "invalid" };
  return { kind: "ok", value: Number(m[1] || "0") * 100 + Number((m[2] ?? "").padEnd(2, "0")) };
}

/**
 * The three typed levels against the rules: each a percent, at least the floor, at most the max slippage in force,
 * and none below the one before. Each field gets its own message; `message` is the first one.
 */
export function checkLevels(texts: LevelTexts, capBps: number): LevelsCheck {
  const bps: (number | null)[] = [];
  const errors: (string | null)[] = texts.map((text, i) => {
    const n = i + 1;
    const p = parseLevelPercent(text);
    bps.push(p.kind === "ok" ? p.value : null);
    if (p.kind === "empty") return L.empty(n);
    if (p.kind === "error") return L.invalid(n);
    if (p.value < LEVEL_FLOOR_BPS) return L.belowFloor(n, pctText(LEVEL_FLOOR_BPS));
    if (p.value > capBps) return L.aboveCap(n, pctText(capBps));
    return null;
  });
  for (let i = 1; i < 3; i++) {
    const prev = bps[i - 1];
    const cur = bps[i];
    if (errors[i] === null && prev !== null && cur !== null && cur < prev) errors[i] = L.order(i + 1, pctText(prev));
  }
  const message = errors.find((e) => e !== null);
  if (message) return { ok: false, errors: errors as [string | null, string | null, string | null], message };
  return { ok: true, rungsBps: bps as LevelRungs, errors: [null, null, null], message: null };
}

/** The suggested levels as the user would type them: 1500 -> "15". */
export const levelTexts = (rungsBps: readonly number[]): LevelTexts => rungsBps.map(pctNumber) as LevelTexts;

/** What the steps draw while typing: each field that reads as a percent, else the suggested level. */
export function previewLevels(texts: LevelTexts, fallback: readonly number[]): LevelRungs {
  return texts.map((t, i) => {
    const p = parseLevelPercent(t);
    return p.kind === "ok" ? p.value : fallback[i];
  }) as LevelRungs;
}

export const presetLabel = (preset: LevelTexts) => preset.join(" / ");

/** True when the fields hold this pick's levels ("5,0" and "5" alike). */
export function isPresetOn(texts: LevelTexts, preset: LevelTexts): boolean {
  return texts.every((t, i) => {
    const a = parseLevelPercent(t);
    const b = parseLevelPercent(preset[i]);
    return a.kind === "ok" && b.kind === "ok" && a.value === b.value;
  });
}

/**
 * Typed levels against what the card shows now: dropped when the token is another one (or none), or when the ladder
 * answer for this token is no longer the young-curve one (the curve passed 10 minutes). `kind` undefined: no answer
 * yet for the current inputs (a new ladder loads), so they stay.
 */
export function reconcileLevels(
  custom: CustomLevels | null,
  now: { mint: string | null; kind: string | undefined },
): { custom: CustomLevels | null; dropped: "token" | "measured" | null } {
  if (!custom) return { custom: null, dropped: null };
  if (now.mint !== custom.mint) return { custom: null, dropped: "token" };
  if (now.kind !== undefined && now.kind !== YOUNG_KIND) return { custom: null, dropped: "measured" };
  return { custom, dropped: null };
}

export type CustomLadder = LadderResult & { customRungs: true; suggestedRungsBps: LevelRungs };

/** The ladder answer with the typed levels in place of the fixed ones: what the card shows and the buy signs. */
export function withCustomRungs(l: LadderResult, rungs: LevelRungs): CustomLadder {
  return {
    ...l,
    rungsBps: [...rungs] as LevelRungs,
    suggestedRungsBps: [...l.rungsBps] as LevelRungs,
    perRung: l.perRung.map((p, i) => ({ ...p, bps: rungs[i], source: L.source, cappedByUser: false })) as LadderResult["perRung"],
    customRungs: true,
  };
}
