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
 * With the site's own RPC_URL the counter shares the provider's limit with the buys in progress: on a fresh
 * instance it has every transaction to read, so it keeps to a few calls a second and leaves the rest to them.
 */
export const OWN_RPC_RATE: Rate = { calls: 4, perMs: 1_000 };

export const counterRate = (hasOwnRpc: boolean): Rate => (hasOwnRpc ? OWN_RPC_RATE : PUBLIC_RATE);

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
