// Closing the relayer's expired reference records: the rent goes back to the relayer. On demand
// (POST /api/close-records), opportunistically at most once per AUTO_CLOSE_INTERVAL_MS at the start
// of a POST /api/cosign (a serverless host has no timer), and on a timer in the long-lived server.

import { PublicKey, REFERENCE_RECORD_DISCRIMINATOR, REFERENCE_RECORD_LEN, RUNG_PROGRAM_ID, base58Encode, base64Decode, base64Encode } from "@rung/client";

import { type RelayerSigner, cosignBytes } from "./cosign-rules.ts";
import { MAX_CLOSE_PER_REQUEST, buildCloseTransactions, selectClosable } from "./mainnet.ts";
import { type Forwarder, rpcCall } from "./rpc.ts";
import type { ServiceState } from "./state.ts";

/** The backend closes its relayer's expired records by itself at most this often. */
export const AUTO_CLOSE_INTERVAL_MS = 120_000;

export interface CloseResult {
  slot: string;
  closed: { reference: string; signature: string }[];
  failed: { reference: string; error: string }[];
  waiting: { reference: string; closableAtSlot: string }[];
  more: number;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const rawOf = (tx: { serialize(o: object): Uint8Array }) => Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));

/**
 * Closes the relayer's expired reference records (at most MAX_CLOSE_PER_REQUEST per call), through
 * the same co-sign rules as everything else; one log line per closed record. Throws when the RPC
 * cannot be read.
 */
export async function closeExpired(o: { forward: Forwarder; relayer: RelayerSigner; log: (line: string) => void; now: () => number }, how = "manual"): Promise<CloseResult> {
  const relayer = o.relayer.publicKey;
  const stamp = () => new Date(o.now()).toISOString();
  const slot = BigInt(await rpcCall(o.forward, "getSlot", [{ commitment: "confirmed" }]));
  const accounts = await rpcCall(o.forward, "getProgramAccounts", [
    RUNG_PROGRAM_ID.toBase58(),
    {
      encoding: "base64",
      commitment: "confirmed",
      filters: [
        { dataSize: REFERENCE_RECORD_LEN },
        { memcmp: { offset: 0, bytes: base58Encode(Uint8Array.from(REFERENCE_RECORD_DISCRIMINATOR)) } },
        { memcmp: { offset: 74, bytes: relayer.toBase58() } },
      ],
    },
  ]);
  const list = (Array.isArray(accounts) ? accounts : []).map((a: { pubkey: string; account: { data: [string, string] } }) => ({
    pubkey: new PublicKey(a.pubkey),
    data: base64Decode(a.account.data[0]),
  }));
  const { closable, waiting } = selectClosable(list, { relayer, slot });
  const take = closable.slice(0, MAX_CLOSE_PER_REQUEST);
  const closed: CloseResult["closed"] = [];
  const failed: CloseResult["failed"] = [];
  if (take.length > 0) {
    const { value } = await rpcCall<{ value: { blockhash: string } }>(o.forward, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    const txs = buildCloseTransactions(take, relayer, value.blockhash);
    for (const [i, tx] of txs.entries()) {
      const refs = take.slice(i * 3, i * 3 + 3).map((c) => c.reference.toBase58());
      const verdict = await cosignBytes(rawOf(tx), o.relayer); // the same rule set as every co-sign (no tip)
      if (!verdict.ok) {
        failed.push(...refs.map((reference) => ({ reference, error: verdict.reason })));
        continue;
      }
      try {
        const signature = await rpcCall<string>(o.forward, "sendTransaction", [base64Encode(verdict.transaction), { encoding: "base64", preflightCommitment: "confirmed" }]);
        closed.push(...refs.map((reference) => ({ reference, signature })));
        for (const reference of refs) o.log(`${stamp()} close: reference ${reference} closed in ${signature} (${how})`);
      } catch (e) {
        failed.push(...refs.map((reference) => ({ reference, error: errText(e) })));
        for (const reference of refs) o.log(`${stamp()} close: reference ${reference} FAILED (${how}): ${errText(e)}`);
      }
    }
  }
  return {
    slot: String(slot),
    closed,
    failed,
    waiting: waiting.map((w) => ({ reference: w.reference.toBase58(), closableAtSlot: String(w.closableAt) })),
    more: closable.length - take.length,
  };
}

/**
 * Starts `run` if the last start recorded in `state` is at least `intervalMs` old, and records
 * this start first (so concurrent requests of this process do not both start it). Returns the
 * run's promise, or null when it is not due. Never throws: a failure is one log line.
 */
export async function closeIfDue(o: { state: ServiceState; now: () => number; intervalMs?: number; log: (line: string) => void; run: () => Promise<unknown> }): Promise<Promise<void> | null> {
  const interval = o.intervalMs ?? AUTO_CLOSE_INTERVAL_MS;
  const t = o.now();
  const last = await o.state.get<number>("close:last");
  if (last !== undefined && t - last < interval) return null;
  await o.state.set("close:last", t, interval * 2);
  return o.run().then(
    () => undefined,
    (e) => o.log(`${new Date(o.now()).toISOString()} auto-close failed: ${errText(e)}`),
  );
}

/**
 * The long-lived server's timer: runs `closeExpired("auto")` every `intervalMs` (2 minutes).
 * Silent when there is nothing to close; one line when a run fails. A run still in progress is
 * not overlapped. Returns a function that stops it.
 */
export function startAutoClose(o: {
  closeExpired: (how: string) => Promise<unknown>;
  log: (line: string) => void;
  intervalMs?: number;
  setIntervalFn?: (fn: () => Promise<void>, ms: number) => unknown;
  clearIntervalFn?: (t: any) => void;
  now?: () => number;
}): () => void {
  const now = o.now ?? Date.now;
  const setIntervalFn = o.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearIntervalFn = o.clearIntervalFn ?? ((t: unknown) => clearInterval(t as ReturnType<typeof setInterval>));
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await o.closeExpired("auto");
    } catch (e) {
      o.log(`${new Date(now()).toISOString()} auto-close failed: ${errText(e)}`);
    } finally {
      running = false;
    }
  };
  const timer = setIntervalFn(tick, o.intervalMs ?? AUTO_CLOSE_INTERVAL_MS) as { unref?: () => void } | undefined;
  timer?.unref?.();
  return () => clearIntervalFn(timer);
}
