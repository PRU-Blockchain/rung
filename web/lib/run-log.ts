// Each buy's run, kept in this browser so that real test buys leave data behind (QA, 11 Dec 2026). Pure: the page
// (app/buy/buy-app.tsx) feeds a `RunRecorder` while the buy runs and hands the finished record to `saveRun` with its
// localStorage. Newest first, at most 30. No secrets: no device key, no wallet address (it is cut from every text),
// only the wallet's name. A refused wallet transaction's message names the wallet as fee payer, so it is kept only
// under `LAST_REFUSED_KEY` (the last one, to read what the wallet changed), never in the run list. Tested in
// lib/run-log.test.ts.

import type { DirectLogEntry, DirectRunResult } from "@rung/client";
import type { BuyState } from "@rung/client/web";

export const RUNS_KEY = "rung-auto:runs:v1";
/** Kept as it was first written (commit 09830f2): the last refused wallet transaction's message. */
export const LAST_REFUSED_KEY = "rung-auto:last-refused:v1";
export const MAX_RUNS = 30;

export interface RunRecord {
  v: 1;
  /** ISO time Buy was pressed. */
  startedAt: string;
  network: string;
  mint: string;
  amountLamports: string;
  rungsBps: number[];
  capBps: number;
  /** The quote the signed buy carries (the market read at signing). */
  seen: { expectedTokens: string; quoteReserve: string; baseReserve: string } | null;
  /** "phantom", "solflare": the wallet's name, never its address. */
  wallet: string | null;
  /** Every state the buy emitted: ms since start, and the newest slot of the log at that moment. */
  states: { ms: number; state: string; slot?: string; detail?: string }[];
  /** Each level handed out (set_level left the device). */
  raises: { ms: number; slot?: string; level: number }[];
  outcome: string | null;
  reason: string | null;
  buySignature: string | null;
  signSlot: string | null;
  validUntilSlot: string | null;
  fill: { level: number; tokens: string; lamportsSpent: string; slot: string } | null;
  /** The lines the card shows under "Details". */
  logs: string[];
  /** Only while the run is recorded: `saveRun` keeps it under `LAST_REFUSED_KEY` and leaves it out of the run list. */
  refusedMessageBase64?: string;
}

const redactor = (address: string | null) => (text: string) => (address ? text.split(address).join("<wallet>") : text);

/** Follows one buy: its states, its log lines and its end. */
export class RunRecorder {
  readonly record: RunRecord;
  private readonly t0: number;
  private slot: bigint | undefined;
  private released = 0;
  private readonly clean: (t: string) => string;
  private readonly now: () => number;

  constructor(
    start: { mint: string; amountLamports: bigint; rungsBps: readonly number[]; capBps: number; network: string; wallet: string | null; address: string | null },
    now: () => number = () => Date.now(),
  ) {
    this.now = now;
    this.t0 = now();
    this.clean = redactor(start.address);
    this.record = {
      v: 1,
      startedAt: new Date(this.t0).toISOString(),
      network: start.network,
      mint: start.mint,
      amountLamports: start.amountLamports.toString(),
      rungsBps: [...start.rungsBps],
      capBps: start.capBps,
      seen: null,
      wallet: start.wallet,
      states: [],
      raises: [],
      outcome: null,
      reason: null,
      buySignature: null,
      signSlot: null,
      validUntilSlot: null,
      fill: null,
      logs: [],
    };
  }

  private ms() {
    return this.now() - this.t0;
  }

  market(seen: { expectedTokens: bigint; quoteReserve: bigint; baseReserve: bigint }) {
    this.record.seen = { expectedTokens: seen.expectedTokens.toString(), quoteReserve: seen.quoteReserve.toString(), baseReserve: seen.baseReserve.toString() };
  }

  /** A log entry and the line the card shows for it. */
  log(e: Pick<DirectLogEntry, "slot" | "released">, line: string) {
    this.slot = e.slot;
    if (e.released > this.released) {
      for (let level = this.released + 1; level <= e.released; level++) this.record.raises.push({ ms: this.ms(), slot: e.slot.toString(), level });
      this.released = e.released;
    }
    this.record.logs.push(this.clean(line));
  }

  state(s: BuyState) {
    const detail = s.state === "progress" ? s.now : s.state === "level-opened" ? String(s.level) : "reason" in s ? this.clean(s.reason) : undefined;
    this.record.states.push({ ms: this.ms(), state: s.state, ...(this.slot !== undefined ? { slot: this.slot.toString() } : {}), ...(detail !== undefined ? { detail } : {}) });
    if (s.state === "filled" || s.state === "not-bought" || s.state === "cancelled") this.end(s.state === "filled" ? s.result : (s.result ?? null), s.state, "reason" in s ? s.reason : null);
  }

  /** The end of the run: its result when there is one, else the outcome and reason of the state or the error. */
  end(r: Pick<DirectRunResult, "outcome" | "reason" | "buySignature" | "signSlot" | "validUntilSlot" | "fill" | "refusedMessageBase64"> | null, outcome: string, reason: string | null) {
    const rec = this.record;
    rec.outcome = r?.outcome ?? outcome;
    rec.reason = reason === null ? (r?.reason ?? null) : this.clean(reason);
    if (!r) return;
    rec.buySignature = r.buySignature ?? null;
    rec.signSlot = r.signSlot?.toString() ?? null;
    rec.validUntilSlot = r.validUntilSlot?.toString() ?? null;
    if (r.fill) rec.fill = { level: r.fill.rungIndex + 1, tokens: r.fill.tokensBought.toString(), lamportsSpent: r.fill.lamportsSpent.toString(), slot: r.fill.slot.toString() };
    if (r.refusedMessageBase64) rec.refusedMessageBase64 = r.refusedMessageBase64;
  }
}

/** The stored list with `rec` first, at most `MAX_RUNS`; anything unreadable stored before is dropped. */
export function appendRun(raw: string | null, rec: RunRecord, max = MAX_RUNS): RunRecord[] {
  let list: unknown = [];
  try {
    list = JSON.parse(raw ?? "[]");
  } catch {
    list = [];
  }
  const old = Array.isArray(list) ? list.filter((x): x is RunRecord => typeof x === "object" && x !== null && (x as RunRecord).v === 1) : [];
  return [rec, ...old].slice(0, max);
}

type Store = Pick<Storage, "getItem" | "setItem">;

/**
 * Stores the run (and, for a refused wallet transaction, its message under `LAST_REFUSED_KEY`, as before). A full storage
 * is tried again with the older half of the list dropped, then given up; an unavailable one (null, or one that throws) is
 * skipped. Returns how many runs are stored (0: none).
 */
export function saveRun(store: Store | null, rec: RunRecord): number {
  if (!store) return 0;
  if (rec.outcome === "refused" && rec.refusedMessageBase64) {
    try {
      store.setItem(LAST_REFUSED_KEY, JSON.stringify({ at: new Date().toISOString(), reason: rec.reason, message: rec.refusedMessageBase64 }));
    } catch {
      // Storage full or unavailable: nothing to keep.
    }
  }
  // The refused message holds the wallet's address (its fee payer): not in the run list.
  const listed: RunRecord = { ...rec };
  delete listed.refusedMessageBase64;
  let list: RunRecord[];
  try {
    list = appendRun(store.getItem(RUNS_KEY), listed);
  } catch {
    return 0;
  }
  for (let keep = list.length; keep >= 1; keep = keep === 1 ? 0 : Math.ceil(keep / 2)) {
    try {
      store.setItem(RUNS_KEY, JSON.stringify(list.slice(0, keep)));
      return keep;
    } catch {
      // Full: keep fewer.
    }
  }
  return 0;
}
