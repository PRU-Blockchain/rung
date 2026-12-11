// Pacing for the counter's RPC reads: a sliding window, plus a shared back-off after a 429.
// Pure (the clock is passed in), so node tests can drive it.

export interface Rate {
  calls: number;
  perMs: number;
}

/**
 * The public endpoint allows about 10 getTransaction calls per 10 s per IP (measured on Nov 23, 2026: the 11th
 * call got 429 with Retry-After: 10, also inside a JSON-RPC batch).
 */
export const PUBLIC_RATE: Rate = { calls: 10, perMs: 10_500 };
/**
 * Where the counter reads, and how fast: always the network's public endpoint at `PUBLIC_RATE`, whatever the server
 * is given. The site's own RPC (`RPC_URL`, `RUNG_RPC_URL`) is kept for the buys: on a free plan (5 requests a second)
 * a fresh instance reading every transaction would take most of it (12 Dec 2026). The genesis check goes there too.
 */
export function counterRpc(publicRpc: string): { url: string; rate: Rate } {
  return { url: publicRpc, rate: PUBLIC_RATE };
}

export interface Pacer {
  /** 0 and the call is counted, or the milliseconds to wait before asking again. */
  next(now: number): number;
  /** No call before `until` (a 429's Retry-After). */
  block(until: number): void;
}

export function makePacer(rate: Rate): Pacer {
  const sent: number[] = [];
  let blockedUntil = 0;
  return {
    next(now) {
      while (sent.length && now - sent[0] >= rate.perMs) sent.shift();
      if (now >= blockedUntil && sent.length < rate.calls) {
        sent.push(now);
        return 0;
      }
      return Math.max(blockedUntil - now, sent.length >= rate.calls ? rate.perMs - (now - sent[0]) : 0, 1);
    },
    block(until) {
      blockedUntil = Math.max(blockedUntil, until);
    },
  };
}
