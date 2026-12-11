// node --test lib/*.test.ts: the run history kept in the browser (lib/run-log.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { LAST_REFUSED_KEY, MAX_RUNS, RUNS_KEY, RunRecorder, appendRun, saveRun, type RunRecord } from "./run-log.ts";

const ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

function recorder(t = { now: 1_000_000 }) {
  return new RunRecorder(
    { mint: "Mint1111111111111111111111111111111111111", amountLamports: 10_000_000n, rungsBps: [100, 300, 600], capBps: 1_500, network: "mainnet", wallet: "solflare", address: ADDRESS },
    () => t.now,
  );
}

const entry = (slot: bigint, released: number) => ({ slot, released });

test("a run's record: inputs, the quote signed, every state with its time and slot, the raises, the end, the log lines", () => {
  const t = { now: 1_000_000 };
  const r = recorder(t);
  r.state({ state: "building" });
  r.market({ expectedTokens: 3_500_000n, quoteReserve: 30n, baseReserve: 1_073n });
  t.now += 4_000;
  r.state({ state: "waiting-for-wallet" });
  r.log(entry(100n, 0), "slot 100  signed  buy signed");
  r.state({ state: "sending" });
  t.now += 600;
  r.log(entry(103n, 2), "slot 103  level-sent  level 2");
  r.state({ state: "level-opened", level: 1 });
  r.state({ state: "progress", now: "above-levels" });
  r.state({
    state: "not-bought",
    reason: "the blockhash expired (block height 9 > 8)",
    result: { outcome: "not-bought", reason: "the blockhash expired (block height 9 > 8)", buySignature: "SIG", signSlot: 99n, validUntilSlot: 249n, log: [] } as never,
  });
  const rec = r.record;
  assert.equal(rec.startedAt, new Date(1_000_000).toISOString());
  assert.deepEqual([rec.mint, rec.amountLamports, rec.rungsBps, rec.capBps, rec.wallet, rec.network], ["Mint1111111111111111111111111111111111111", "10000000", [100, 300, 600], 1_500, "solflare", "mainnet"]);
  assert.deepEqual(rec.seen, { expectedTokens: "3500000", quoteReserve: "30", baseReserve: "1073" });
  assert.deepEqual(
    rec.states.map((s) => [s.ms, s.state, s.slot, s.detail]),
    [
      [0, "building", undefined, undefined],
      [4_000, "waiting-for-wallet", undefined, undefined],
      [4_000, "sending", "100", undefined],
      [4_600, "level-opened", "103", "1"],
      [4_600, "progress", "103", "above-levels"],
      [4_600, "not-bought", "103", "the blockhash expired (block height 9 > 8)"],
    ],
  );
  assert.deepEqual(rec.raises, [
    { ms: 4_600, slot: "103", level: 1 },
    { ms: 4_600, slot: "103", level: 2 },
  ]);
  assert.deepEqual([rec.outcome, rec.reason, rec.buySignature, rec.signSlot, rec.validUntilSlot], ["not-bought", "the blockhash expired (block height 9 > 8)", "SIG", "99", "249"]);
  assert.deepEqual(rec.logs, ["slot 100  signed  buy signed", "slot 103  level-sent  level 2"]);
});

test("no wallet address in the record: cut from the log lines and the reason; only the wallet's name is kept", () => {
  const r = recorder();
  r.log(entry(5n, 0), `slot 5  refused  the fee payer is X, not the user ${ADDRESS}`);
  r.state({ state: "not-bought", refused: true, reason: `the wallet's transaction is refused (the fee payer is X, not the user ${ADDRESS}); nothing was sent` });
  const text = JSON.stringify(r.record);
  assert.ok(!text.includes(ADDRESS));
  assert.ok(text.includes("not the user <wallet>"));
  assert.equal(r.record.wallet, "solflare");
});

test("a filled run keeps its fill; an error before any result keeps the reason", () => {
  const r = recorder();
  const fill = { rungIndex: 1, tokensBought: 7n, lamportsSpent: 10_000_000n, minTokensOut: 6n, referenceSlot: 3n, slot: 4n };
  r.state({ state: "filled", result: { outcome: "filled", reason: "filled at rung 1", buySignature: "SIG", signSlot: 1n, validUntilSlot: 151n, fill, log: [] } as never });
  assert.deepEqual(r.record.fill, { level: 2, tokens: "7", lamportsSpent: "10000000", slot: "4" });
  assert.equal(r.record.outcome, "filled");
  const e = recorder();
  e.state({ state: "not-bought", reason: "config: HTTP 503", error: true });
  assert.deepEqual([e.record.outcome, e.record.reason, e.record.buySignature], ["not-bought", "config: HTTP 503", null]);
});

const rec = (n: number): RunRecord => ({ ...recorder().record, mint: `m${n}` });

test("append: newest first, at most 30; corrupt or foreign JSON starts a fresh list", () => {
  let raw: string | null = null;
  for (let i = 1; i <= 35; i++) raw = JSON.stringify(appendRun(raw, rec(i)));
  const list = JSON.parse(raw!) as RunRecord[];
  assert.equal(list.length, MAX_RUNS);
  assert.equal(list[0].mint, "m35");
  assert.equal(list[29].mint, "m6");
  assert.deepEqual(appendRun("{not json", rec(1)).map((r) => r.mint), ["m1"]);
  assert.deepEqual(appendRun('{"a":1}', rec(1)).map((r) => r.mint), ["m1"]);
  assert.deepEqual(appendRun(JSON.stringify([{ v: 2 }, null, 3, rec(9)]), rec(1)).map((r) => r.mint), ["m1", "m9"]);
});

class MemoryStore {
  data = new Map<string, string>();
  limit: number;
  constructor(limit = Infinity) {
    this.limit = limit;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (v.length > this.limit) throw new Error("QuotaExceededError");
    this.data.set(k, v);
  }
}

test("save: tolerates a full storage (keeps fewer runs, then none) and an unavailable one", () => {
  const store = new MemoryStore();
  for (let i = 1; i <= 3; i++) assert.equal(saveRun(store, rec(i)), i);
  const one = JSON.stringify([rec(1)]).length;
  const tight = new MemoryStore(one * 2 + 10);
  tight.data.set(RUNS_KEY, store.getItem(RUNS_KEY)!);
  assert.equal(saveRun(tight, rec(4)), 2, "four runs do not fit: the newest two are kept");
  assert.deepEqual((JSON.parse(tight.getItem(RUNS_KEY)!) as RunRecord[]).map((r) => r.mint), ["m4", "m3"]);
  assert.equal(saveRun(new MemoryStore(5), rec(1)), 0, "not even one fits");
  assert.equal(saveRun(null, rec(1)), 0);
  const throwing = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
  assert.equal(saveRun(throwing, rec(1)), 0);
});

test(`a refused wallet transaction still writes ${LAST_REFUSED_KEY} as before ({ at, reason, message })`, () => {
  const store = new MemoryStore();
  const r = recorder();
  r.state({ state: "not-bought", refused: true, reason: "the wallet's transaction is refused (...)", result: { outcome: "refused", reason: "the wallet's transaction is refused (...)", refusedMessageBase64: "AQID", log: [] } as never });
  saveRun(store, r.record);
  const kept = JSON.parse(store.getItem(LAST_REFUSED_KEY)!) as { at: string; reason: string; message: string };
  assert.deepEqual([kept.reason, kept.message, typeof kept.at], ["the wallet's transaction is refused (...)", "AQID", "string"]);
  // The message names the wallet as fee payer: it stays under that key only, never in the run list (review, 11 Dec 2026).
  const listed = (JSON.parse(store.getItem(RUNS_KEY)!) as RunRecord[])[0];
  assert.equal(listed.refusedMessageBase64, undefined);
  assert.equal(listed.outcome, "refused");
  assert.ok(!store.getItem(RUNS_KEY)!.includes("AQID"));
  // Other outcomes leave that key alone.
  const other = new MemoryStore();
  saveRun(other, rec(1));
  assert.equal(other.getItem(LAST_REFUSED_KEY), null);
});
