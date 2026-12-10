// Direct buys in the counter. A direct buy is one transaction of the user's own wallet
// (`buy_direct`): it either buys or does not land, so the chain shows buys only. There is no
// "order" to open, expire or refund, and nothing to count as "not bought".
import { type RungEvent, parseEvents } from "./rung-events.ts";

export interface DirectTx {
  signature: string;
  blockTime: number | null;
  failed: boolean;
  /** The transaction carries a top-level `buy_direct`. */
  isBuyDirect: boolean;
  logs: string[];
}

export interface DirectCount {
  /** Successful `buy_direct` transactions with their `DirectFilled` event. */
  buys: number;
  /** Of `buys`, bought from a PumpSwap pool (the rest from a bonding curve). */
  onPools: number;
  /** Of `buys`, measured against a reference record written after the signature (the rest against the price seen). */
  withFreshReference: number;
  /** `buy_direct` transactions that landed and failed (they bought nothing). */
  failedBuys: number;
  rungs: { rungIndex: number; rungBps: number; buys: number }[];
  /** Newest first. */
  recent: { time: number | null; rungIndex: number; rungBps: number; signature: string }[];
}

type Filled = Extract<RungEvent, { name: "DirectFilled" }>;

/** `txs` in any order; `recent` comes back newest first by block time. */
export function countDirectBuys(txs: readonly DirectTx[], programId: string): DirectCount {
  const fills: { ev: Filled; tx: DirectTx }[] = [];
  let failedBuys = 0;
  for (const tx of txs) {
    if (!tx.isBuyDirect) continue;
    if (tx.failed) {
      failedBuys++;
      continue; // a failed transaction changed nothing; its log lines are not events
    }
    const ev = parseEvents(tx.logs, programId).find((e): e is Filled => e.name === "DirectFilled");
    if (ev) fills.push({ ev, tx });
  }
  const buckets = new Map<string, { rungIndex: number; rungBps: number; buys: number }>();
  for (const { ev } of fills) {
    const key = `${ev.rungIndex}:${ev.rungBps}`;
    const b = buckets.get(key) ?? { rungIndex: ev.rungIndex, rungBps: ev.rungBps, buys: 0 };
    b.buys++;
    buckets.set(key, b);
  }
  const recent = fills
    .map(({ ev, tx }) => ({ time: tx.blockTime, rungIndex: ev.rungIndex, rungBps: ev.rungBps, signature: tx.signature }))
    .sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
    .slice(0, 10);
  return {
    buys: fills.length,
    onPools: fills.filter(({ ev }) => ev.venue === "PumpSwap").length,
    withFreshReference: fills.filter(({ ev }) => ev.referenceSlot > 0).length,
    failedBuys,
    rungs: [...buckets.values()].sort((a, b) => a.rungIndex - b.rungIndex || a.rungBps - b.rungBps),
    recent,
  };
}
