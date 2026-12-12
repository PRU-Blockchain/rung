// Time limits on every call of the buy loop, and the record's second ask (12 Dec 2026).
//
// A read or a send that never answers (an RPC or a relay that accepted the request and hangs) must not hold the loop:
// each try of a read counts as failed after READ_ATTEMPT_TIMEOUT_MS and the read retry takes over; a send counts as
// "may have been sent" after SEND_TIMEOUT_MS; a cancel pressed meanwhile is seen within one step. The record's co-sign,
// when the relayer's road fails (no answer, 5xx, 429), is asked again for the same bytes, never after a rule refusal.
// Every limit runs on the injected clock (`timedClock`): no real timer.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Transaction } from "@solana/web3.js";

import {
  CallTimeout,
  COSIGN_TIMEOUT_MS,
  DIRECT_IX,
  LEVEL_CANCELLED,
  READ_ATTEMPT_TIMEOUT_MS,
  READ_RETRY_BUDGET_MS,
  RECORD_COSIGN_RETRIES,
  SEND_TIMEOUT_MS,
  base58Encode,
  runDirectBuy,
  type Chain,
  type DirectLogEntry,
  type Relayer,
} from "../src/index";
import { MINT, RELAYER, START, afterRecordFrom, World, actions, hangs, isIx, never, params, timedClock, TIMER_JUMP_MS, up, type WorldOpts } from "./fake-world";

/** A Jito-style world: one read per pass, the price carries its slot, no atomic pair. */
const jito = (o: WorldOpts = {}) => new World({ oneRead: true, anyStatus: true, pair: false, ...o });
/** 2% above the price seen, then 2% more from the record on: nothing fills against the seen price, the record's level 1 is passed. */
const pastLevel1 = afterRecordFrom(200, 200);

/** Settles within `turns` turns of the event loop, or says it is still running. */
async function settles<T>(p: Promise<T>, turns = 20_000): Promise<{ value?: T; error?: unknown; running?: true }> {
  let out: { value?: T; error?: unknown } | undefined;
  p.then(
    (value) => (out = { value }),
    (error) => (out = { error }),
  );
  for (let i = 0; i < turns && !out; i++) await new Promise((r) => setImmediate(r));
  return out ?? { running: true };
}

const isRecordTx = (tx: Transaction) => isIx(tx.instructions[0], DIRECT_IX.recordReference) && tx.instructions[0].data[9] === 0;
/** The level-0 record's co-signs asked of the relayer. */
const recordAsks = (w: World) => w.cosigned.filter(isRecordTx);

/** The world's relayer, counting what it signed: every relayer signature it put on a level-0 record. */
function countingRelayer(w: World) {
  const inner = w.relayer();
  const signatures: string[] = [];
  const relayer: Relayer = {
    publicKey: inner.publicKey,
    cosign: async (tx) => {
      const out = await inner.cosign(tx);
      if (isRecordTx(out)) {
        const s = out.signatures.find((x) => x.publicKey.equals(RELAYER.publicKey))?.signature;
        if (s) signatures.push(base58Encode(Uint8Array.from(s)));
      }
      return out;
    },
  };
  return { relayer, signatures };
}

// --- reads that never answer ------------------------------------------------------------------------

test("a read that never answers before the wallet (each method): the run ends within the read budget; the wallet is never asked", async () => {
  for (const method of ["getSlot", "getConfirmedHeight", "getLatestBlockhash"] as const) {
    const w = jito();
    const clock = timedClock();
    let hungFrom: number | undefined;
    const r = await settles(runDirectBuy(params(w, { chain: hangs(w.chain(), method, () => ((hungFrom ??= clock.t), true)), clock })));
    assert.ok(!r.running, `${method}: still waiting`);
    assert.ok(r.error instanceof CallTimeout, `${method}: ${String(r.error)}`);
    assert.match(String((r.error as Error).message), new RegExp(`${method} did not answer within`));
    assert.equal(w.signCalls, 0, method);
    // Within the read budget, plus the last step of the injected clock (each of its steps is a whole second).
    assert.ok(clock.t - hungFrom! <= READ_RETRY_BUDGET_MS + TIMER_JUMP_MS, `${method}: ${clock.t - hungFrom!} ms`);
  }
});

test("a read that never answers once while level 1 is open (each method): that try fails, the read is tried again, the buy fills", async () => {
  for (const method of ["readReserves", "readReference", "getSignatureState"] as const) {
    const w = jito({ dropFirst: 3 });
    const r = await settles(runDirectBuy(params(w, { chain: hangs(w.chain(), method, (n) => n === 3), clock: timedClock() })));
    assert.ok(!r.running, `${method}: still waiting`);
    assert.equal(r.value?.outcome, "filled", `${method}: ${String(r.error ?? r.value?.reason)}`);
    assert.ok(r.value!.log.some((e) => e.reason.includes(`${method} did not answer within ${READ_ATTEMPT_TIMEOUT_MS} ms`)), method);
  }
});

test("reads that never answer from the 4th pass on, after the buy was submitted: the run ends instead of waiting for ever", async () => {
  for (const [method, from] of [["readReference", 2], ["getSignatureState", 4]] as const) {
    const w = jito({ land: "never" });
    let submits = 0;
    const r = await settles(runDirectBuy(params(w, { chain: hangs(w.chain(), method, (n) => n >= from), clock: timedClock(), onBuySubmit: () => submits++ })));
    assert.ok(!r.running, `${method}: still waiting`);
    assert.ok(r.error instanceof CallTimeout, `${method}: ${String(r.error ?? r.value?.outcome)}`);
    assert.ok(submits > 0, "the buy was out: the page says it may still fill");
  }
  // The price read alone hanging: each pass goes on without a price, and the order still expires.
  const w = jito({ land: "never" });
  const r = await settles(runDirectBuy(params(w, { chain: hangs(w.chain(), "readReserves", (n) => n >= 4), clock: timedClock() })));
  assert.equal(r.value?.outcome, "not-bought");
  assert.match(r.value!.reason, /valid_until_slot/);
});

test("Cancel pressed while a status read hangs: seen once the read is past its grace (250 ms) plus one step; the cancel goes out and is confirmed", async () => {
  const w = jito({ land: "never" });
  const clock = timedClock();
  let pressedAt = -1;
  let requestedAt = -1;
  const chain = hangs(w.chain(), "getSignatureState", (n) => {
    if (n !== 4) return false;
    w.cancel.aborted = true;
    pressedAt = clock.timers;
    return true;
  });
  const onLog = (e: DirectLogEntry) => {
    if (e.action === "cancel-requested") requestedAt = clock.timers;
  };
  const r = await settles(runDirectBuy(params(w, { chain, clock, onLog })));
  assert.equal(r.value?.outcome, "cancelled", String(r.error ?? r.value?.reason));
  // This clock's steps are whole seconds: one to pass the grace, one to see the cancel.
  assert.ok(pressedAt >= 0 && requestedAt - pressedAt <= 2, `${requestedAt - pressedAt} timer steps from the press to the cancel`);
  assert.equal(w.record?.level, LEVEL_CANCELLED);
});

test("a read that never answers during the cancel: the run ends (the page says the buy may still fill) instead of waiting for ever", async () => {
  const w = jito({ land: "never", onSlot: (s, world) => s === START + 6n && (world.cancel.aborted = true) });
  let calls = 0;
  const base = w.chain();
  const chain: Chain = { ...base, readReference: (k) => (w.cancel.aborted && ++calls > 1 ? never() : base.readReference(k)) };
  const r = await settles(runDirectBuy(params(w, { chain, clock: timedClock() })));
  assert.ok(!r.running);
  assert.ok(r.error instanceof CallTimeout, String(r.error ?? r.value?.outcome));
});

// --- sends that never answer ------------------------------------------------------------------------

test("the buy's send never answers (the relay hung, the bundle landed): it counts as maybe sent, the loop goes on and reports the fill", async () => {
  const w = jito();
  const inner = w.transport();
  let hung = 0;
  const transport = { ...inner, submitBuy: (txs: Transaction[]) => (inner.submitBuy(txs), hung++, never<{ accepted: boolean }>()) };
  let submits = 0;
  const r = await settles(runDirectBuy(params(w, { transport, clock: timedClock(), onBuySubmit: () => submits++ })));
  assert.equal(r.value?.outcome, "filled", String(r.error ?? r.value?.reason));
  assert.ok(hung >= 1 && submits >= 1);
  assert.equal(w.buySignatures.size, 1, "one signed buy, the same bytes");
});

test("every buy send never answers and nothing lands: each counts as maybe sent, the order expires as not bought", async () => {
  const w = jito({ land: "never" });
  const inner = w.transport();
  const transport = { ...inner, submitBuy: (txs: Transaction[]) => (inner.submitBuy(txs), never<{ accepted: boolean }>()) };
  const r = await settles(runDirectBuy(params(w, { transport, clock: timedClock() })));
  assert.equal(r.value?.outcome, "not-bought", String(r.error));
  assert.ok(r.value!.log.some((e) => e.action === "transport-refused" && e.reason.includes(`did not answer within ${SEND_TIMEOUT_MS} ms; it may have been sent`)));
});

test("a raise's send never answers (the relay hung, set_level landed): counted once, the buy fills on level 2", async () => {
  const w = jito({ dropFirst: 4, price: pastLevel1 });
  const inner = w.transport();
  const transport = {
    ...inner,
    submitRelayed: (tx: Transaction, o?: { private?: boolean }) => (isIx(tx.instructions[0], DIRECT_IX.setLevel) ? (inner.submitRelayed(tx, o), never<{ accepted: boolean }>()) : inner.submitRelayed(tx, o)),
  };
  const r = await settles(runDirectBuy(params(w, { transport, clock: timedClock() })));
  assert.equal(r.value?.outcome, "filled", String(r.error ?? r.value?.reason));
  assert.equal(r.value!.fill?.rungIndex, 1);
  assert.equal(r.value!.highestLevelReleased, 1);
  const handed = w.cosigned.filter((tx) => isIx(tx.instructions[0], DIRECT_IX.setLevel)).map((tx) => tx.instructions[0].data[8]);
  assert.deepEqual(handed, [1], "set_level(1) handed to the relayer once");
});

// --- the record's second ask -------------------------------------------------------------------------

test("the record's co-sign fails twice (HTTP 503), the third ask succeeds: level 2 opens and the buy fills there", async () => {
  const w = jito({ dropFirst: 4, relayer: "fails-twice", price: pastLevel1 });
  const { relayer, signatures } = countingRelayer(w);
  const r = await runDirectBuy(params(w, { relayer }));
  assert.equal(r.outcome, "filled", r.reason);
  assert.equal(r.fill?.rungIndex, 1);
  assert.equal(r.mode, "record");
  assert.equal(recordAsks(w).length, 3);
  assert.equal(new Set(recordAsks(w).map((tx) => tx.serializeMessage().toString("base64"))).size, 1, "the same record each time");
  assert.equal(signatures.length, 1, "the relayer signed one record");
  assert.equal(actions(r, "no-record").length, 0);
});

test("the record's co-sign is refused by the rules: not asked again; no level raises", async () => {
  const w = jito({ dropFirst: 4, relayer: "refuses-first", price: pastLevel1 });
  const r = await runDirectBuy(params(w));
  assert.equal(r.outcome, "not-bought");
  assert.equal(recordAsks(w).length, 1);
  assert.ok(actions(r, "relayer-error").some((e) => e.reason.includes("not asked again")));
  assert.equal(actions(r, "no-record").length, 1);
  assert.equal(w.cosigned.filter((tx) => isIx(tx.instructions[0], DIRECT_IX.setLevel)).length, 0);
});

test("the record's co-sign never answers: past COSIGN_TIMEOUT_MS it is asked again; level 2 opens and the buy fills there", async () => {
  const w = jito({ dropFirst: 4, relayer: "hang-first", price: pastLevel1 });
  const r = await settles(runDirectBuy(params(w, { clock: timedClock() })));
  assert.equal(r.value?.outcome, "filled", String(r.error ?? r.value?.reason));
  assert.equal(r.value!.fill?.rungIndex, 1);
  assert.equal(recordAsks(w).length, 2);
  assert.ok(actions(r.value!, "relayer-error").some((e) => e.reason.includes(`did not answer within ${COSIGN_TIMEOUT_MS} ms`)));
});

test("the record's co-sign times out but the record lands anyway: the chain is read first, no second ask", async () => {
  const w = jito({ dropFirst: 4, relayer: "hang-first", price: pastLevel1 });
  // When the sender notes the timeout, the record shows up on chain one slot later (as if the relayer's road had sent it).
  const onLog = (e: DirectLogEntry) => {
    if (e.action === "relayer-error" && e.reason.startsWith("record:") && !w.record && w.cosigned[0]) {
      const tx = w.cosigned[0];
      w.pending.push({ at: w.slot + 1n, apply: () => void writeRecordNow(w, tx) });
    }
  };
  const r = await settles(runDirectBuy(params(w, { clock: timedClock(), onLog })));
  assert.equal(r.value?.outcome, "filled", String(r.error ?? r.value?.reason));
  assert.equal(r.value!.fill?.rungIndex, 1);
  assert.equal(recordAsks(w).length, 1, "no second record asked");
  assert.ok(actions(r.value!, "relayer-error").some((e) => e.reason.includes(`did not answer within ${COSIGN_TIMEOUT_MS} ms`)));
});

test("a relayer down for good: the record is asked at most 1 + RECORD_COSIGN_RETRIES times, always the same bytes; the relayer pays for nothing", async () => {
  const w = jito({ relayer: "down", price: () => up(200) });
  const { relayer, signatures } = countingRelayer(w);
  const r = await runDirectBuy(params(w, { relayer, lifetimeSlots: 60n }));
  assert.equal(r.outcome, "not-bought");
  assert.equal(recordAsks(w).length, 1 + RECORD_COSIGN_RETRIES);
  assert.equal(new Set(recordAsks(w).map((tx) => tx.serializeMessage().toString("base64"))).size, 1);
  assert.equal(signatures.length, 0);
  assert.equal(w.relayed.length, 0, "nothing relayed");
  assert.equal(actions(r, "no-record").length, 1);
});

/** Writes the level-0 record of `tx` (a record_reference) at the world's slot, at the price now. */
function writeRecordNow(w: World, tx: Transaction) {
  if (w.record) return;
  const p = w.priceAt(w.slot);
  w.record = {
    refKey: tx.instructions[0].keys[0].pubkey.toBase58(),
    mint: MINT,
    venue: "Curve",
    quoteReserve: p.quoteReserve,
    baseReserve: p.baseReserve,
    slot: w.slot,
    level: 0,
    levelSlot: w.slot,
    payer: RELAYER.publicKey,
    bump: 255,
  };
}

test("the site's relayer: HTTP 429, 408 and 5xx are failures of the road (asked again); any other 4xx is a rule refusal", async () => {
  const { RelayerRefusal: Refusal, Keypair: KP, Transaction: Tx, SystemProgram: SP } = await import("../src/index");
  const { httpRelayer } = await import("../src/web/index");
  const key = KP.generate().publicKey;
  const tx = new Tx({ feePayer: key, recentBlockhash: KP.generate().publicKey.toBase58() }).add(SP.transfer({ fromPubkey: key, toPubkey: key, lamports: 1 }));
  for (const [status, refusal] of [[400, true], [403, true], [408, false], [429, false], [500, false], [503, false], [504, false]] as const) {
    const fetchFn = async (url: string) =>
      url.endsWith("/api/relayer")
        ? { ok: true, status: 200, json: async () => ({ publicKey: key.toBase58() }) }
        : { ok: false, status, json: async () => ({ error: `status ${status}` }) };
    const relayer = await httpRelayer("http://rung.test", fetchFn as never);
    const e = await relayer.cosign(tx).then(() => null, (x: unknown) => x);
    assert.ok(e instanceof Error, String(status));
    assert.equal(e instanceof Refusal, refusal, `HTTP ${status}`);
  }
});

// --- review, 12 Dec 2026 ------------------------------------------------------------------------------

test("review: Cancel pressed while the fill's details are read (the buy landed): still reported as filled", async () => {
  const w = jito();
  const base = w.chain();
  let logsCalls = 0;
  let waits = 0;
  const chain: Chain = {
    ...base,
    getTransactionLogs: async (s) => (++logsCalls === 1 ? null : base.getTransactionLogs(s)),
    waitForSlotAfter: (s) => {
      if (logsCalls >= 1 && waits++ === 0) {
        w.cancel.aborted = true;
        return never();
      }
      return base.waitForSlotAfter(s);
    },
  };
  const r = await settles(runDirectBuy(params(w, { chain, clock: timedClock() })));
  assert.equal(r.value?.outcome, "filled", String(r.error ?? r.value?.reason));
});

test("review: Cancel pressed while the last looks after expiry hang: ends as not bought, not as an error", async () => {
  const w = jito({ land: "never" });
  const base = w.chain();
  let expired = false;
  let waits = 0;
  const chain: Chain = {
    ...base,
    waitForSlotAfter: (s) => {
      if (expired && waits++ === 0) {
        w.cancel.aborted = true;
        return never();
      }
      return base.waitForSlotAfter(s);
    },
  };
  const onLog = (e: DirectLogEntry) => void (e.action === "expired" && (expired = true));
  const r = await settles(runDirectBuy(params(w, { chain, clock: timedClock(), onLog })));
  assert.equal(r.value?.outcome, "not-bought", String(r.error ?? r.value?.reason));
});

test("review: connectionChain's wait for the next slot stops polling on its own when the slot does not move", async () => {
  const { connectionChain } = await import("../src/index");
  let calls = 0;
  const connection = { getSlot: async () => (calls++, 5) } as never;
  const c = connectionChain(connection, { pollMs: 0 });
  await assert.rejects(c.waitForSlotAfter(5n), /did not move past slot 5/);
  const after = calls;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, after, "no poller left behind");
  assert.ok(after <= Math.ceil(READ_ATTEMPT_TIMEOUT_MS / 100) + 1, `${after} polls`);
});
