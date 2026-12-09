// What must outlive one request: rate-limit counters, the CoinGecko cache and call budget, the Jito
// region timestamps, cached Jito facts and the time of the last record clean-up. `handle` keeps
// all of it behind this small interface, so a deployment chooses where it lives:
//  - `memoryState()`: in this process. Right for one long-lived server (server.mjs). On a
//    serverless host every instance has its own copy (see README.md, "What persists").
//  - a shared store (Redis, a KV service, ...): implement the five methods below on it; the
//    README lists what each guarantee needs from it.
// Values are plain JSON (numbers, strings, arrays, objects); no bigint.

export interface ServiceState {
  /** Times (ms) of the events recorded under `key` that are later than `sinceMs`, oldest first. */
  hits(key: string, sinceMs: number): Promise<number[]>;
  /** Records one event at `atMs` under `key`; events older than `atMs - keepMs` may be dropped. */
  addHit(key: string, atMs: number, keepMs: number): Promise<void>;
  get<T>(key: string): Promise<T | undefined>;
  /** `ttlMs`: the value may be forgotten after this long (absent: kept until evicted). */
  set(key: string, value: unknown, ttlMs?: number): Promise<void>;
  /** Adds `by` (default 1) to a number stored under `key` (absent: 0) and returns the new value. */
  incr(key: string, by?: number): Promise<number>;
}

export interface MemoryStateOptions {
  /** Milliseconds since the epoch, for expiry (default Date.now). */
  now?: () => number;
  /** At most this many keys; the least recently used go first (default 5,000). */
  maxKeys?: number;
}

interface Slot {
  value: unknown;
  expires: number;
}

/**
 * The in-process store. Values are copied in and out (structuredClone), so code that works with
 * it does not depend on sharing objects with the store, as it could not with a shared one.
 */
export function memoryState(options: MemoryStateOptions = {}): ServiceState {
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 5_000;
  const values = new Map<string, Slot>();
  const hitLists = new Map<string, number[]>();

  const touch = (key: string, slot: Slot) => {
    values.delete(key);
    values.set(key, slot);
    while (values.size + hitLists.size > maxKeys && values.size > 0) {
      const oldest = values.keys().next().value as string;
      values.delete(oldest);
    }
  };
  const live = (key: string): Slot | undefined => {
    const s = values.get(key);
    if (!s) return undefined;
    if (s.expires <= now()) {
      values.delete(key);
      return undefined;
    }
    return s;
  };

  return {
    async hits(key, sinceMs) {
      return (hitLists.get(key) ?? []).filter((t) => t > sinceMs);
    },
    async addHit(key, atMs, keepMs) {
      const list = (hitLists.get(key) ?? []).filter((t) => t > atMs - keepMs);
      list.push(atMs);
      hitLists.set(key, list);
    },
    async get<T>(key: string) {
      const s = live(key);
      if (!s) return undefined;
      touch(key, s);
      return structuredClone(s.value) as T;
    },
    async set(key, value, ttlMs) {
      touch(key, { value: structuredClone(value), expires: ttlMs === undefined ? Infinity : now() + ttlMs });
    },
    async incr(key, by = 1) {
      const s = live(key);
      const next = (typeof s?.value === "number" ? s.value : 0) + by;
      touch(key, { value: next, expires: s?.expires ?? Infinity });
      return next;
    },
  };
}

/**
 * Runs `fn` alone among the callers in this process that use the same state and `key` (a
 * check-then-write on the state is then not interleaved here). Across instances it gives no
 * guarantee: a shared store needs its own atomic operation for that (README.md).
 */
const locks = new WeakMap<object, Map<string, Promise<unknown>>>();
export function exclusive<T>(state: ServiceState, key: string, fn: () => Promise<T>): Promise<T> {
  let byKey = locks.get(state);
  if (!byKey) {
    byKey = new Map();
    locks.set(state, byKey);
  }
  const before = byKey.get(key) ?? Promise.resolve();
  const run = before.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  byKey.set(key, settled);
  void settled.then(() => {
    if (byKey!.get(key) === settled) byKey!.delete(key);
  });
  return run;
}

export interface RateWindow {
  windowMs: number;
  max: number;
}

export type RateVerdict = { ok: true } | { ok: false; retryAfterMs: number; limit: string };

export interface RateLimiter {
  /** Whether one more event fits now; does not count it. */
  check(): Promise<RateVerdict>;
  /** Counts one event now. */
  hit(): Promise<void>;
  /** `check`, and `hit` when it fits (one step in this process). */
  take(): Promise<RateVerdict>;
}

/** Sliding windows over the times of past events, kept in `state` under `key`. */
export function rateLimiter(state: ServiceState, key: string, windows: readonly RateWindow[], now: () => number = Date.now): RateLimiter {
  const longest = Math.max(...windows.map((w) => w.windowMs));
  const evaluate = async (t: number): Promise<RateVerdict> => {
    const hits = await state.hits(key, t - longest);
    for (const w of windows) {
      const inside = hits.filter((h) => h > t - w.windowMs);
      if (inside.length >= w.max) return { ok: false, retryAfterMs: inside[0] + w.windowMs - t, limit: `${w.max} per ${w.windowMs / 1000} s` };
    }
    return { ok: true };
  };
  return {
    check: () => evaluate(now()),
    hit: () => state.addHit(key, now(), longest),
    take: () =>
      exclusive(state, `rate:${key}`, async () => {
        const t = now();
        const v = await evaluate(t);
        if (v.ok) await state.addHit(key, t, longest);
        return v;
      }),
  };
}
