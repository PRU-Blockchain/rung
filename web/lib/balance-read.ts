// The receipt's two balance reads (before and after a buy), tried again when a read fails. One read through the RPC proxy
// can fail (a busy provider answers HTTP 429); without a retry the receipt has no total. After a buy the RPC may still
// answer the balance from before it: a value equal to the one before the buy is read again, within the same tries.
// Pure: the read and the wait are passed in (tests: lib/balance-read.test.ts).

export const BALANCE_READ = { tries: 3, waitMs: 400 } as const;

export interface BalanceReadOptions {
  /** How many reads at most (default 3). */
  tries?: number;
  /** Wait between two reads (default 400 ms). */
  waitMs?: number;
  wait?: (ms: number) => Promise<void>;
  /** The balance before the buy: a value equal to it is not taken as the balance after the buy. Null or absent: any value. */
  changedFrom?: bigint | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The balance in lamports, or null when no usable value came back within the tries. */
export async function readBalance(read: () => Promise<bigint | null>, o: BalanceReadOptions = {}): Promise<bigint | null> {
  const tries = o.tries ?? BALANCE_READ.tries;
  const waitMs = o.waitMs ?? BALANCE_READ.waitMs;
  const wait = o.wait ?? sleep;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await wait(waitMs);
    let v: bigint | null = null;
    try {
      v = await read();
    } catch {
      v = null;
    }
    if (v === null) continue;
    if (o.changedFrom != null && v === o.changedFrom) continue;
    return v;
  }
  return null;
}
