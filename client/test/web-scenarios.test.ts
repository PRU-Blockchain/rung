// The buy card through whole buys: each scenario runs the site's real entry (`buy()` in
// client/src/web/buy.ts, which runs the real `runDirectBuy`) against the fake world of
// fake-world.ts, and feeds every state it emits through the card's own pure logic
// (web/lib/app-logic.ts: `nextLive`, `statusText`, `stepStates`, `levelOpenedLine`, `paidLine`,
// `notBoughtWhy`, `receipt`). A "frame" is what the card shows after a state: the headline, the
// three bars' labels and the lines under them, as app/buy/buy-card.tsx `LiveStatus` draws them.
// Each test asserts the frames in order, so the scenario table comes from passing tests.
//
// The fake world plays a Jito-style mainnet road (no atomic pair; one read per pass, the price
// read carries its slot); slots move only when the sender waits for one (see fake-world.ts).

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";

import { Transaction } from "@solana/web3.js";

import { DIRECT_IX, PASS_LAG_WAIT_MS, READ_RETRY_BUDGET_MS, RUNG_PROGRAM_ID, RelayerRefusal, TOKEN_PROGRAM_ID, base64Decode, base64Encode, type Chain, type DirectRunResult, type PassClock, type Transport } from "../src/index";
import { buy, type BuyHandle, type BuyState, type ServiceConfig } from "../src/web/index";
import { APP } from "../../web/lib/app-copy.ts";
import * as card from "../../web/lib/app-logic.ts";
import { AMOUNT, BUYBACK, EXPECTED, MINT, RELAYER, RUNGS, SEEN_B, SEEN_Q, TIMER_JUMP_MS, USER, World, hangs, isIx, never, up, type Res, type WalletKind, type WorldOpts } from "./fake-world";

const B = APP.buy;

const CONFIG: ServiceConfig = {
  network: "devnet",
  programId: RUNG_PROGRAM_ID.toBase58(),
  relayer: RELAYER.publicKey.toBase58(),
  maxAmountLamports: "10000000000",
  minTipLamports: "1000",
  maxTipLamports: "100000",
  defaultTipLamports: "1000",
  tipAccounts: [],
  buyEnabled: true,
  relayerTipMaxLamports: "5000",
  relayerTipDefaultLamports: "1000",
  dataSource: "CoinGecko onchain API",
};

const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/**
 * The backend's /api/relayer and /api/cosign over the world's relayer: a refusal by the co-sign rules (`RelayerRefusal`,
 * or a message that says HTTP 403) becomes HTTP 403; any other failure HTTP 503 (the road); no answer stays no answer.
 */
function backend(w: World) {
  const relayer = w.relayer();
  return async (url: string, init?: { body?: string }) => {
    if (url.endsWith("/api/relayer")) return answer(200, { publicKey: RELAYER.publicKey.toBase58() });
    if (url.endsWith("/api/cosign")) {
      const tx = Transaction.from(base64Decode(String(JSON.parse(init?.body ?? "{}").transaction)));
      try {
        const out = await relayer.cosign(tx);
        return answer(200, { transaction: base64Encode(Uint8Array.from(out.serialize())) });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return answer(e instanceof RelayerRefusal || message.includes("HTTP 403") ? 403 : 503, { error: message });
      }
    }
    throw new Error(`unexpected request ${url}`);
  };
}

/** What `LiveStatus` (app/buy/buy-card.tsx) shows for a live state, line by line. */
function cardLines(live: card.Live, rungs: readonly number[], walletLine: string | null): string[] {
  const lines: string[] = [];
  const opened = card.levelOpenedLine(live, rungs);
  if (opened) lines.push(opened);
  if (walletLine) lines.push(walletLine);
  if (live.phase === "not-bought" || live.phase === "cancelled") {
    if (!live.refused) lines.push(card.paidLine(live));
    const why = card.notBoughtWhy(live, rungs);
    if (why) lines.push(why);
    if (live.slowApproval) lines.push(B.slowApproval);
    if (live.reason) lines.push(`${B.rWhy}: ${live.reason}`);
  }
  return lines;
}

interface Frame {
  slot: bigint;
  state: string;
  text: string;
}

interface Scenario {
  world?: WorldOpts;
  rungs?: [number, number, number];
  capBps?: number;
  /** Slots the wallet takes to approve. */
  approvalSlots?: number;
  wallet?: "honest" | "rejects" | "other-account" | "lighthouse" | "lighthouse-tight" | "lighthouse-memory";
  /** The balance read before the buy (the page's funds check, \`fundsCheck\`); absent: not read. */
  balance?: bigint;
  /** Press Cancel when this returns true (checked at every slot and while the wallet is open). */
  cancelWhen?: (slot: bigint, w: World, where: "slot" | "wallet") => boolean;
  /** The same world for a second run (scenario 22). */
  w?: World;
  /** The user's balance of the token before the buy (raw units; default 0: a first buy). */
  tokenBalance?: bigint;
  /** The market and the rent reads answer HTTP 429 this many times first (review 2, 11 Dec 2026). */
  marketFails?: number;
  rentFails?: number;
  /** The chain and the road as the buy sees them (a read or a send that hangs); `press` presses Cancel. */
  chain?: (c: Chain, w: World, press: () => void) => Chain;
  transport?: (t: Transport, w: World) => Transport;
  /** The backend as the page reaches it (an /api call that hangs). */
  fetch?: (f: ReturnType<typeof backend>) => ReturnType<typeof backend>;
  /** The clock's timer moves its time on (`timedClock` in fake-world.ts): a call that never answers reaches its limit. */
  timed?: boolean;
}

/** The market the scenarios buy against. */
const MARKET = { venue: "Curve" as const, tokenProgram: TOKEN_PROGRAM_ID, buybackRecipient: BUYBACK, seen: { expectedTokens: EXPECTED, quoteReserve: SEEN_Q, baseReserve: SEEN_B } };
/** A read that answers HTTP 429 `n` times, then `value`. */
const failing = <T>(n: number, value: T) => {
  let left = n;
  return async () => {
    if (left-- > 0) throw new Error("429 Too Many Requests");
    return value;
  };
};

interface Run {
  frames: Frame[];
  result: DirectRunResult | null;
  error: unknown;
  w: World;
  live: card.Live;
  receipt: card.Receipt | null;
  states: BuyState[];
}

/**
 * The scenarios' clock. A wait of a slot's length (a read tried again, a node behind) lets a slot pass in the world; the
 * pause's short steps do not. The timer (the time limits of reads and sends) is one turn of the event loop; `timed`:
 * each of its turns also moves the time on by TIMER_JUMP_MS, so a call that never answers reaches its limit.
 */
function sceneClock(w: World, timed: boolean): PassClock {
  let t = 0;
  const turn = () => new Promise<void>((r) => setImmediate(r));
  return {
    now: () => t,
    sleep: (ms) => (ms >= PASS_LAG_WAIT_MS && w.step(), turn()),
    timer: () => {
      if (timed) t += TIMER_JUMP_MS;
      return turn();
    },
  };
}

/** One buy through the site's entry; every state through the card's logic. */
async function drive(s: Scenario): Promise<Run> {
  const w = s.w ?? new World({ oneRead: true, anyStatus: true, pair: false, ...s.world });
  const rungs = s.rungs ?? RUNGS;
  let live: card.Live = card.IDLE;
  // The page's own start (app/buy/buy-app.tsx): the balance read, then the funds check.
  const funds = card.fundsCheck({ balance: s.balance ?? null, amount: AMOUNT });
  if (funds.kind === "short") {
    live = card.startLive(funds);
    const text = `${card.statusText(live, s.rungs ?? RUNGS)} [${card.stepStates(live).map((x) => B.steps[x]).join(" / ")}] ${cardLines(live, s.rungs ?? RUNGS, null).map((l) => `<${l}>`).join(" ")}`;
    return { frames: [{ slot: w.slot, state: "funds-short", text }], result: null, error: null, w, live, receipt: null, states: [] };
  }
  live = card.startLive(funds);
  let walletLine: string | null = null;
  const frames: Frame[] = [];
  const states: BuyState[] = [];
  const show = (state: string) => {
    const bars = card.stepStates(live).map((x) => B.steps[x]).join(" / ");
    const lines = cardLines(live, rungs, walletLine);
    const text = `${card.statusText(live, rungs)} [${bars}]${lines.length ? ` ${lines.map((l) => `<${l}>`).join(" ")}` : ""}`;
    if (frames.at(-1)?.text !== text) frames.push({ slot: w.slot, state, text });
  };
  let handle: BuyHandle | null = null;
  let pressed = false;
  const press = () => {
    if (pressed || !handle) return;
    pressed = true;
    handle.cancel();
    live = card.askCancel(live);
    show("cancel pressed");
  };
  const honest = w.signer(s.wallet?.startsWith("lighthouse") ? (s.wallet as WalletKind) : "honest", s.approvalSlots ?? 0);
  const provider = {
    signTransaction: async (tx: Transaction) => {
      if (s.cancelWhen?.(w.slot, w, "wallet")) press();
      if (s.wallet === "rejects") throw new Error("User rejected the request.");
      const out = await honest.signTransaction(tx);
      if (s.wallet === "other-account") {
        // The account was switched in the wallet: the message is signed by another key.
        const t = Transaction.from(out.serialize({ requireAllSignatures: false, verifySignatures: false }));
        t.signatures[0].signature = Buffer.alloc(64, 7);
        return t;
      }
      return out;
    },
  };
  const onSlot = w.o.onSlot;
  w.o.onSlot = (slot, world) => {
    onSlot?.(slot, world);
    if (s.cancelWhen?.(slot, world, "slot")) press();
  };
  handle = buy(
    {
      baseUrl: "http://rung.test",
      wallet: { provider, publicKey: USER.publicKey },
      mint: MINT,
      amountLamports: AMOUNT,
      rungsBps: rungs,
      capBps: s.capBps ?? 5_000,
      config: CONFIG,
      fetch: s.fetch ? s.fetch(backend(w)) : backend(w),
      chain: s.chain ? s.chain(w.chain(), w, press) : w.chain(),
      transport: s.transport ? s.transport(w.transport(), w) : w.transport(),
      ...(s.marketFails ? { loadMarket: failing(s.marketFails, MARKET) } : { market: MARKET }),
      ...(s.rentFails ? { readTokenAccountRent: failing(s.rentFails, 2_039_280n) } : { tokenAccountRent: 2_039_280n }),
      tokenBalanceBefore: s.tokenBalance ?? 0n,
      // A wait of a slot's length (a read tried again, a node behind) lets a slot pass in the world; the pause's short steps do not.
      clock: sceneClock(w, s.timed === true),
    },
    {
      onState: (st) => {
        states.push(st);
        live = card.nextLive(live, st);
        show(st.state === "progress" ? `progress:${st.now}` : st.state === "level-opened" ? `level-opened:${st.level}` : st.state);
      },
      onWalletChange: (r) => {
        walletLine = card.walletChangeText(r);
      },
    },
  );
  let error: unknown;
  const result = await handle.result.catch((e) => ((error = e), null));
  const receipt = result && live.phase === "filled" ? card.receipt({ result, amountLamports: AMOUNT, seenExpectedTokens: EXPECTED, rungsBps: rungs, network: "devnet" }) : null;
  return { frames, result, error, w, live, receipt, states };
}

/** The receipt's rows as the card shows them (labels from app-copy). */
function receiptRows(r: card.Receipt | null): string[] {
  if (!r) return [];
  const rows: [string, string | null][] = [
    [B.rBoughtOn, r.level],
    [B.rTokens, r.tokens],
    [B.rVsSeen, r.vsSeen],
    [B.rSpent, r.spent],
    [B.rTx, r.txUrl ? "explorer link" : null],
  ];
  return rows.filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`);
}

/** The run as lines: each frame (slot since the start, the state, what the card shows), the receipt, the end. */
function lines(r: Run): string[] {
  return [
    ...r.frames.map((f) => `+${f.slot - 1_000n} ${f.state} | ${f.text}`),
    ...receiptRows(r.receipt).map((row) => `receipt | ${row}`),
    `end | ${r.result?.outcome ?? (r.error ? `error: ${r.error instanceof Error ? r.error.message : String(r.error)}` : "stopped before the wallet")}`,
  ];
}

/**
 * The card's rules (QA brief, 11 Dec 2026), checked on every frame of every run: no "bought" without a landed buy; at
 * most one bar "open"; no "nothing was sent" once the buy went out; no "nothing was paid" when a fee was paid; never
 * still running at the end; a "not bought" or "cancelled" card carries a plain line besides the technical Reason row.
 */
function violations(r: Run): string[] {
  const v: string[] = [];
  const head = (t: string) => t.split(" [")[0];
  for (const f of r.frames) {
    if (/^Bought on level/.test(head(f.text)) && r.result?.outcome !== "filled") v.push(`bought without a landed buy: ${f.text}`);
    const bars = /\[(.*?)\]/.exec(f.text)?.[1].split(" / ") ?? [];
    if (bars.filter((b) => b === B.steps.open).length > 1) v.push(`two bars read "open": ${f.text}`);
  }
  const out = r.frames.findIndex((f) => f.state === "sending");
  if (out >= 0) for (const f of r.frames.slice(out)) if (/[Nn]othing was sent/.test(f.text)) v.push(`"nothing was sent" after the buy went out: ${f.text}`);
  if (r.result?.log.some((e) => e.action === "landed-failed") && r.frames.some((f) => f.text.includes(B.nothingPaid))) v.push("nothing paid, yet a fee was paid");
  if (card.isRunning(r.live)) v.push("still running at the end");
  if (r.live.phase === "not-bought" || r.live.phase === "cancelled") {
    const last = r.frames.at(-1)!.text;
    const plain = [...last.matchAll(/<([^>]*)>/g)].map((m) => m[1]).filter((l) => !l.startsWith(`${B.rWhy}:`));
    if (plain.length === 0 && !/[Nn]othing was paid/.test(head(last))) v.push(`no plain line: ${last}`);
  }
  return v;
}

/** The frames of every scenario, as the tests last produced them (RUNG_UPDATE_FRAMES=1 writes them). */
const FRAMES_FILE = new URL("./web-scenarios.frames.json", import.meta.url);
const UPDATE = process.env.RUNG_UPDATE_FRAMES === "1";
const pinned: Record<string, string[]> = existsSync(FRAMES_FILE) ? JSON.parse(readFileSync(FRAMES_FILE, "utf8")) : {};
const produced: Record<string, string[]> = {};
after(() => {
  if (UPDATE) writeFileSync(FRAMES_FILE, `${JSON.stringify(produced, null, 1)}\n`);
});

function check(name: string, r: Run) {
  const got = lines(r);
  produced[name] = got;
  for (const l of got) console.log(`FRAME ${name} | ${l}`);
  assert.deepEqual(violations(r), [], name);
  if (!UPDATE) assert.deepEqual(got, pinned[name], `${name}: the card's frames (run with RUNG_UPDATE_FRAMES=1 after a deliberate change)`);
}

/** The record's slot once written (the world writes it one slot after it is sent). */
const recSlot = (w: World) => w.record?.slot;
/** `bps` above the price seen, from `after` slots past the record on; the seen price before. */
const afterRecordBy = (after: number, bps: number, before = 0) => (s: bigint, w: World): Res => {
  const r = recSlot(w);
  return r !== undefined && s >= r + BigInt(after) ? up(bps) : up(before);
};

// "D4": the first four buy submissions do not land (lost auctions), so the price can move before the buy fills.
const D4 = { dropFirst: 4 };

const SCENARIOS: Record<string, Scenario> = {
  "01 calm: fills on level 1 at once": {},
  "01b calm: fills on level 1 four slots after the record": { world: { dropFirst: 4 } },
  "02 price passes level 1 only: raise to level 2, fills there": { world: { ...D4, price: afterRecordBy(1, 200) } },
  "03 price passes levels 1 and 2 at once: one raise to level 3, fills there": { world: { ...D4, price: afterRecordBy(1, 400) } },
  "04 vertical: past level 3 two slots after the record, until expiry (the owner's case)": {
    world: { ...D4, price: (s, w) => (recSlot(w) === undefined || s <= recSlot(w)! ? up(0) : s === recSlot(w)! + 1n ? up(400) : up(900)) },
  },
  "05 past the max slippage (10%) from the price signed, inside level 2 from the reference": {
    capBps: 1_000,
    world: { price: (s, w) => (recSlot(w) !== undefined && s >= recSlot(w)! + 1n ? up(1_160) : up(950)) },
  },
  "06a spike past level 1, back inside before the raise lands": {
    world: { ...D4, levelDelay: 6, price: (s, w) => (recSlot(w) !== undefined && s >= recSlot(w)! + 1n && s < recSlot(w)! + 4n ? up(200) : up(50)) },
  },
  "06b spike past level 1, back inside after the raise landed": {
    world: { dropFirst: 4, price: (s, w) => (recSlot(w) !== undefined && s >= recSlot(w)! + 1n && s < recSlot(w)! + 4n ? up(200) : up(50)) },
  },
  "07 price falls after signing": { world: { price: () => up(-300) } },
  "08 the wallet rejects": { wallet: "rejects" },
  "09a the wallet approves after 20 s (93 slots)": { approvalSlots: 93 },
  "09b the wallet approves after 28 s (131 slots), fills 2 slots later": { approvalSlots: 131, world: D4 },
  "09c the wallet approves after 40 s (187 slots)": { approvalSlots: 187 },
  "10a cancel pressed while the wallet is open, then approved": { cancelWhen: (_s, _w, where) => where === "wallet" },
  "10b cancel pressed while level 1 is open": { world: { land: "never" }, cancelWhen: (s) => s === 1_010n },
  "10c cancel pressed while a raise is in flight": { world: { ...D4, levelNeverLands: true, price: afterRecordBy(1, 200) }, cancelWhen: (s) => s === 1_006n },
  "10d cancel pressed, the buy lands anyway": { world: { fillVisibleDelay: 3, cancelDelay: 5 }, cancelWhen: (s) => s === 1_001n },
  "11a record co-sign fails once (HTTP 503), asked again, price inside level 1": { world: { relayer: "down-first" } },
  "11b record co-sign fails once (HTTP 503), asked again: level 2 opens, fills there": { world: { relayer: "down-first", price: afterRecordBy(1, 400, 200) } },
  "11c record lands late (after 40 slots), price past level 1": { world: { ...D4, recordDelay: 45, price: (s) => (s >= 1_002n ? up(200) : up(0)) } },
  "11d the buy lands in the record's own slot (fallback)": { world: { dropFirst: 1 } },
  // 12 Dec 2026: a failed record co-sign is asked again when the road failed, never after a rule refusal.
  "11e record co-sign fails twice (HTTP 503), the third ask succeeds: fills on level 2": { world: { relayer: "fails-twice", price: afterRecordBy(1, 400, 200) } },
  "11f record refused by the co-sign rules (HTTP 400): not asked again, higher levels cannot open": {
    world: { ...D4, relayer: "refuses-first", price: (s) => (s >= 1_002n ? up(200) : up(0)) },
  },
  "11g record co-sign never answers: asked again past its time limit, fills on level 2": {
    timed: true,
    world: { relayer: "hang-first", price: afterRecordBy(1, 400, 200) },
  },
  "12a the raise is sent and never lands": { world: { ...D4, levelNeverLands: true, price: afterRecordBy(1, 200) } },
  "12b the raise lands late (12 slots)": { world: { ...D4, levelDelay: 12, price: afterRecordBy(1, 200) } },
  "12c the relayer refuses to co-sign the raise": { world: { ...D4, relayer: "refuses-levels", price: afterRecordBy(1, 200) } },
  "13 the buy lands and fails on chain": { world: { landFails: true } },
  "14 the buy is seen at processed, then dropped (fork)": { world: { forkDropAfter: 2 } },
  "15a one failed status read (HTTP 500)": { world: { dropFirst: 5, readFails: (m, _s, n) => (m === "getSignatureState" && n === 3 ? new Error("HTTP 500 Internal Server Error") : null) } },
  "15b status reads fail for 14 slots (a 3 s burst of 429s)": {
    world: { dropFirst: 30, readFails: (m, s) => (m === "getSignatureState" && s >= 1_004n && s < 1_018n ? new Error("429 Too Many Requests") : null) },
  },
  "15c one failed record read (HTTP 500)": { world: { readFails: (m, _s, n) => (m === "readReference" && n === 2 ? new Error("HTTP 500") : null), dropFirst: 5 } },
  "15d a price node stuck behind from the 3rd slot": { world: { priceStuckFrom: 1_003n, dropFirst: 2 } },
  "15e a status read that never answers from the 5th slot (an RPC that hangs): each try fails at its limit, then the card says the buy may still fill": {
    timed: true,
    world: { land: "never" },
    chain: (c, w) => hangs(c, "getSignatureState", () => w.slot >= 1_004n),
  },
  "15g one status read that never answers: that try fails at its limit, fills as if nothing happened": {
    timed: true,
    world: { dropFirst: 5 },
    chain: (c) => hangs(c, "getSignatureState", (n) => n === 3),
  },
  "15f status reads fail for good from the 4th slot": { world: { land: "never", readFails: (m, s) => (m === "getSignatureState" && s >= 1_004n ? new Error("HTTP 502 Bad Gateway") : null) } },
  "16a the block engine refuses every buy": { world: { refuseFirst: 1_000_000 } },
  "16b the relay road is down (HTTP 503), price inside level 1": { world: { relayDown: true } },
  "16c the relay road is down (HTTP 503), price past level 1": { world: { ...D4, relayDown: true, price: (s) => (s >= 1_002n ? up(200) : up(0)) } },
  "17a expiry by valid_until_slot (nothing lands)": { world: { land: "never" } },
  "17b expiry by the blockhash (block height ahead of the slots)": { world: { land: "never", oneRead: false, heightPerSlot: 2n } },
  "18 a balance that may not cover a first buy's rent, and the buy never lands": { balance: AMOUNT + 1_000_000n, world: { land: "never" } },
  "18b a balance below the amount: stopped before the wallet": { balance: AMOUNT - 1n },
  "19 a young curve's wide fixed ladder (15/30/50%): price 20% up, fills on level 2": { rungs: [1_500, 3_000, 5_000], world: { ...D4, price: afterRecordBy(1, 2_000) } },
  "20 the wallet signs with another account (switched in the wallet)": { wallet: "other-account" },
  "23 the wallet adds its Lighthouse guard (Solflare, young curves): accepted, fills on level 1": { wallet: "lighthouse", capBps: 2_000 },
  "23b the wallet's guard, the price needs level 2, its token floor still holds: fills on level 2": { wallet: "lighthouse", world: { ...D4, price: afterRecordBy(1, 200) } },
  "23c the wallet's guard is tighter than the fill: the buy lands and fails on its check": {
    wallet: "lighthouse-tight",
    world: { dropFirst: 1, price: (s) => (s >= 1_001n ? up(50) : up(0)) },
  },
  "23d the wallet adds a Lighthouse instruction that is not a check: refused, nothing sent": { wallet: "lighthouse-memory" },
  // Review, 11 Dec 2026: a read retried before the wallet opened, and reads failing for good before signing or with nothing sent.
  "24a one failed read before the wallet opens: the wallet step, then Sent after the first submission": {
    world: { readFails: (m, _s, n) => (m === "getConfirmedHeight" && n === 1 ? new Error("HTTP 500 Internal Server Error") : null) },
  },
  "24b reads fail for good before anything is signed: could not start, nothing was sent": {
    world: { readFails: (m) => (m === "getConfirmedHeight" ? new Error("429 Too Many Requests") : null) },
  },
  "24c cancel pressed while the wallet is open, then the reads fail for good: nothing was sent": {
    cancelWhen: (_s, _w, where) => where === "wallet",
    world: { readFails: (m) => (m === "getSignatureState" ? new Error("HTTP 502 Bad Gateway") : null) },
  },
  // Second review, 11 Dec 2026.
  "25a the relay answers 502 to the buy's bundle, then the reads fail for good: the buy may still fill": {
    world: { refuseFirst: 1_000_000, refuseDetail: "HTTP 502", readFails: (m, s) => (m === "getSignatureState" && s >= 1_001n ? new Error("429 Too Many Requests") : null) },
  },
  "25b one 429 on the market, the rent and the price reads: fills as if nothing happened": {
    marketFails: 1,
    rentFails: 1,
    world: { readFails: (m, _s, n) => (m === "readReserves" && n === 2 ? new Error("429 Too Many Requests") : null) },
  },
  "25c a continuous 429 on the market read: could not start, nothing was sent": { marketFails: 1_000 },
  // 12 Dec 2026: reads and sends that never answer.
  "26a a read that never answers before the wallet: could not start, nothing was sent": {
    timed: true,
    chain: (c) => hangs(c, "getConfirmedHeight", () => true),
  },
  "26b Cancel pressed while a status read hangs: cancelled": {
    timed: true,
    world: { land: "never" },
    chain: (c, w, press) => hangs(c, "getSignatureState", (n) => n === 6 && (press(), true)),
  },
  "26c the buy's send never answers (the bundle landed): fills": {
    timed: true,
    transport: (t) => ({ ...t, submitBuy: (txs) => (t.submitBuy(txs), never()) }),
  },
  "26d a raise's send never answers (set_level landed): fills on level 2": {
    timed: true,
    world: { ...D4, price: afterRecordBy(1, 200) },
    transport: (t) => ({ ...t, submitRelayed: (tx, o) => (isIx(tx.instructions[0], DIRECT_IX.setLevel) ? (t.submitRelayed(tx, o), never()) : t.submitRelayed(tx, o)) }),
  },
  "26e a read that never answers during the cancel: the card says the buy may still fill": {
    timed: true,
    world: { land: "never" },
    cancelWhen: (s) => s === 1_006n,
    chain: (c, w) => ({ ...c, readReference: (k) => (w.slot >= 1_006n ? never() : c.readReference(k)) }),
  },
  // Review, 12 Dec 2026: the backend's relayer key, read before the wallet, never answers.
  "26f the backend's /api/relayer never answers: could not start, nothing was sent": {
    timed: true,
    fetch: (f) => (url, init) => (url.endsWith("/api/relayer") ? never() : f(url, init)),
  },
  "23e mainnet's road: the wallet's check would fail, the bundle is dropped until the buy expires": {
    wallet: "lighthouse-tight",
    world: { bundleOnly: true, dropFirst: 1, price: (s) => (s >= 1_001n ? up(50) : up(0)) },
  },
  "23f the user already holds the token: the wallet's floor is shown as a balance, no 'tighter' sentence": {
    wallet: "lighthouse",
    tokenBalance: 5_000_000_000_000n,
  },
};

for (const [name, s] of Object.entries(SCENARIOS)) {
  test(`scenario ${name}`, async () => check(name, await drive(s)));
}

// The owner's case and the two other level questions of the brief, spelled out beyond the pinned frames.
test("the owner's case: once the price is past level 3 the card says so, levels 1 and 2 read 'tried', and 'not bought' says why in words", async () => {
  const r = await drive(SCENARIOS["04 vertical: past level 3 two slots after the record, until expiry (the owner's case)"]);
  const above = r.frames.find((f) => f.state === "progress:above-levels")!;
  assert.ok(above.text.startsWith(`${B.state.aboveLevels("6%")} [${B.steps.tried} / ${B.steps.tried} / ${B.steps.open}]`), above.text);
  assert.equal(r.live.phase, "not-bought");
  assert.equal(card.notBoughtWhy(r.live, RUNGS), B.notBoughtAllLevels("6%"));
});

test("level 1 does not fill: the card moves to level 2 and level 1 no longer reads 'open'", async () => {
  const r = await drive(SCENARIOS["02 price passes level 1 only: raise to level 2, fills there"]);
  const raised = r.frames.find((f) => f.state === "level-opened:1")!;
  assert.ok(raised.text.startsWith(`${B.state.level(2)} [${B.steps.tried} / ${B.steps.open} / ${B.steps.pending}]`), raised.text);
  assert.equal(r.result?.fill?.rungIndex, 1);
});

test("the wallet's guards: the card says what the wallet added while the buy runs and on the receipt, and a guard that fails is named", async () => {
  const floorText = card.tokensText((EXPECTED * 75n) / 100n);
  const one = await drive(SCENARIOS["23 the wallet adds its Lighthouse guard (Solflare, young curves): accepted, fills on level 1"]);
  assert.equal(one.result?.outcome, "filled");
  const line = B.walletGuardsAdded(floorText);
  assert.ok(one.frames.find((f) => f.state === "sending")?.text.includes(`<${line}>`), "while it runs");
  assert.ok(one.frames.at(-1)?.text.includes(`<${line}>`), "on the receipt");
  assert.ok(!one.frames.at(-1)?.text.includes(B.walletGuardsTight), "75% is not tighter than a 20% max slippage");
  const two = await drive(SCENARIOS["23b the wallet's guard, the price needs level 2, its token floor still holds: fills on level 2"]);
  assert.equal(two.result?.fill?.rungIndex, 1);
  assert.ok(two.frames.at(-1)?.text.includes(`<${line} ${B.walletGuardsTight}>`), "75% is tighter than a 50% max slippage");
  const failed = await drive(SCENARIOS["23c the wallet's guard is tighter than the fill: the buy lands and fails on its check"]);
  assert.equal(failed.result?.outcome, "not-bought");
  assert.ok(failed.frames.at(-1)?.text.includes(`<${B.walletGuardFailed}>`), failed.frames.at(-1)?.text);
});

test("review 11 Dec: a failed read before the wallet keeps the wallet step and 'Sent' comes after it; reads failing for good say only what is true", async () => {
  const S = B.state;
  const head = (t: string) => t.split(" [")[0];
  const a = await drive(SCENARIOS["24a one failed read before the wallet opens: the wallet step, then Sent after the first submission"]);
  const states = a.frames.map((f) => f.state);
  assert.ok(states.indexOf("sending") > states.indexOf("waiting-for-wallet"), states.join(", "));
  assert.equal(a.result?.outcome, "filled");
  // After a submission, reads that fail for good: the buy may still fill (scenario 15f).
  const out = await drive(SCENARIOS["15f status reads fail for good from the 4th slot"]);
  assert.equal(out.live.lostTrack, true);
  assert.equal(head(out.frames.at(-1)!.text), S.noContact);
  assert.ok(out.frames.at(-1)!.text.includes(B.noContactPaid));
  // Before anything is signed: could not start, nothing was sent; the wallet was never asked.
  const before = await drive(SCENARIOS["24b reads fail for good before anything is signed: could not start, nothing was sent"]);
  assert.equal(head(before.frames.at(-1)!.text), S.error);
  assert.ok(!before.frames.some((f) => f.state === "sending"));
  assert.equal(before.w.signCalls, 0);
  // Cancel while the wallet is open, then failing reads: nothing was submitted, so no "may still fill".
  const cancelled = await drive(SCENARIOS["24c cancel pressed while the wallet is open, then the reads fail for good: nothing was sent"]);
  assert.equal(cancelled.w.buySubmissions.length, 0);
  assert.equal(cancelled.live.lostTrack, false);
  assert.ok(!cancelled.frames.at(-1)!.text.includes(B.noContactPaid), cancelled.frames.at(-1)!.text);
});

test("second review 11 Dec: a refused submission still counts as out; one 429 does not stop a buy; a continuous one ends plainly", async () => {
  const S = B.state;
  const head = (t: string) => t.split(" [")[0];
  const out = await drive(SCENARIOS["25a the relay answers 502 to the buy's bundle, then the reads fail for good: the buy may still fill"]);
  assert.ok(out.w.buySubmissions.length > 0);
  assert.equal(out.live.lostTrack, true);
  assert.equal(head(out.frames.at(-1)!.text), S.noContact);
  assert.ok(out.frames.at(-1)!.text.includes(B.noContactPaid));
  const once = await drive(SCENARIOS["25b one 429 on the market, the rent and the price reads: fills as if nothing happened"]);
  assert.equal(once.result?.outcome, "filled");
  assert.ok(!once.result!.log.some((e) => /price could not be read/.test(e.reason)), "the price turn was not lost");
  const stuck = await drive(SCENARIOS["25c a continuous 429 on the market read: could not start, nothing was sent"]);
  assert.equal(head(stuck.frames.at(-1)!.text), S.error);
  assert.ok(stuck.frames.at(-1)!.text.includes(B.errorNext));
  assert.equal(stuck.w.signCalls, 0);
});

test("second review 11 Dec: a continuous 429 before the run gives up within the read budget of the injected clock", async () => {
  const clock = { t: 0, now: () => clock.t, sleep: async (ms: number) => void (clock.t += ms) };
  let tries = 0;
  const w = new World({ oneRead: true, anyStatus: true, pair: false });
  const h = buy(
    {
      baseUrl: "http://rung.test",
      wallet: { provider: w.signer(), publicKey: USER.publicKey },
      mint: MINT,
      amountLamports: AMOUNT,
      rungsBps: RUNGS,
      capBps: 5_000,
      config: CONFIG,
      fetch: backend(w),
      chain: w.chain(),
      transport: w.transport(),
      loadMarket: async () => {
        tries++;
        throw new Error("429 Too Many Requests");
      },
      tokenAccountRent: 2_039_280n,
      clock,
    },
    {},
  );
  await assert.rejects(h.result, /429/);
  assert.ok(clock.t <= READ_RETRY_BUDGET_MS, `${clock.t} ms`);
  assert.ok(tries >= 2 && tries <= Math.floor(READ_RETRY_BUDGET_MS / PASS_LAG_WAIT_MS) + 1, `${tries} tries`);
  assert.equal(w.signCalls, 0);
});

test("second review 11 Dec: on mainnet's road a wallet check that would fail is named; the floor reads as a balance", async () => {
  const gone = await drive(SCENARIOS["23e mainnet's road: the wallet's check would fail, the bundle is dropped until the buy expires"]);
  assert.equal(gone.result?.outcome, "not-bought");
  assert.equal(gone.result?.walletGuardWouldFail?.source, "price");
  const need = card.tokensText(gone.result!.walletGuardWouldFail!.requiredTokens!);
  assert.ok(gone.frames.at(-1)!.text.includes(`<${B.walletGuardWouldFail(need)}>`), gone.frames.at(-1)!.text);
  const held = await drive(SCENARIOS["23f the user already holds the token: the wallet's floor is shown as a balance, no 'tighter' sentence"]);
  assert.equal(held.result?.outcome, "filled");
  const floor = card.tokensText((EXPECTED * 75n) / 100n);
  assert.ok(held.frames.at(-1)!.text.includes(`<${B.walletGuardsAdded(floor)}>`), held.frames.at(-1)!.text);
});

test("scenario 22 a second buy of the same token right after the first: its own record, fills", async () => {
  const first = await drive({});
  const w = first.w;
  const second = await drive({ w });
  check("22 a second buy of the same token", second);
  assert.equal(first.result?.outcome, "filled");
  assert.equal(second.result?.outcome, "filled");
  assert.notEqual(first.result?.refKey.publicKey.toBase58(), second.result?.refKey.publicKey.toBase58());
});

test("12 Dec: reads and sends that never answer end plainly; the record is asked again only when the road failed", async () => {
  const S = B.state;
  const head = (t: string) => t.split(" [")[0];
  const hung = await drive(SCENARIOS["15e a status read that never answers from the 5th slot (an RPC that hangs): each try fails at its limit, then the card says the buy may still fill"]);
  assert.equal(hung.live.lostTrack, true);
  assert.equal(head(hung.frames.at(-1)!.text), S.noContact);
  const before = await drive(SCENARIOS["26a a read that never answers before the wallet: could not start, nothing was sent"]);
  assert.equal(head(before.frames.at(-1)!.text), S.error);
  assert.equal(before.w.signCalls, 0);
  const cancelled = await drive(SCENARIOS["26b Cancel pressed while a status read hangs: cancelled"]);
  assert.equal(cancelled.result?.outcome, "cancelled");
  const twice = await drive(SCENARIOS["11e record co-sign fails twice (HTTP 503), the third ask succeeds: fills on level 2"]);
  assert.equal(twice.result?.fill?.rungIndex, 1);
  assert.equal(twice.w.cosigned.filter((tx) => isIx(tx.instructions[0], DIRECT_IX.recordReference)).length, 3);
  const refused = await drive(SCENARIOS["11f record refused by the co-sign rules (HTTP 400): not asked again, higher levels cannot open"]);
  assert.equal(refused.w.cosigned.filter((tx) => isIx(tx.instructions[0], DIRECT_IX.recordReference)).length, 1);
  assert.ok(refused.frames.some((f) => head(f.text) === S.aboveOpenNoRaise(1, "1%")), "the card says higher levels cannot open");
});

test("review 12 Dec: a market read that takes 3 s in all (several calls, a cold proxy) is not cut by one read's limit", async () => {
  const w = new World({ oneRead: true, anyStatus: true, pair: false });
  const clock = sceneClock(w, true);
  const market = { venue: "Curve" as const, tokenProgram: TOKEN_PROGRAM_ID, buybackRecipient: BUYBACK, seen: { expectedTokens: EXPECTED, quoteReserve: SEEN_Q, baseReserve: SEEN_B } };
  const h = buy(
    {
      baseUrl: "http://rung.test",
      wallet: { provider: w.signer(), publicKey: USER.publicKey },
      mint: MINT,
      amountLamports: AMOUNT,
      rungsBps: RUNGS,
      capBps: 5_000,
      config: CONFIG,
      fetch: backend(w),
      chain: w.chain(),
      transport: w.transport(),
      loadMarket: async () => {
        for (let i = 0; i < 3; i++) await clock.timer!(1_000);
        return market;
      },
      tokenAccountRent: 2_039_280n,
      tokenBalanceBefore: 0n,
      clock,
    },
    {},
  );
  const r = await h.result;
  assert.equal(r.outcome, "filled");
});
