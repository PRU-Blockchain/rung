// The counter's view of direct buys. The fixture is the first direct buy on mainnet
// (9 Dec 2026, signature 2LnC6GvE…TmQ3r, slot 479,537,679): its event exactly as the chain logged it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { countDirectBuys } from "./counter-direct.ts";
import { DIRECT_IX, RUNG_EVENT, base64Decode, decodeEvent, parseEvents } from "./rung-events.ts";

const PROGRAM = "Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio";
const EVENT_B64 =
  "cnmpg2er5V20JFMLQQagY24a/MER2ieSeRnSs1PUyK1TiJPq4b+BWbyJXbCPGudQPsScxcDhBOiwS30eHZwmi7z5ugB4vDZYAYCWmAAAAAAA9uBX2wcAAACAlpgAAAAAAABkAI0Tec8HAAAAAAAAAAAAAAAlunfjBwAAAIgTAAAAAAAAAAAPKpUcAAAAAA==";
const logsOf = (b64: string) => [
  `Program ${PROGRAM} invoke [1]`,
  "Program log: Instruction: BuyDirect",
  `Program data: ${b64}`,
  `Program ${PROGRAM} consumed 107087 of 259320 compute units`,
  `Program ${PROGRAM} success`,
];

test("DirectFilled decodes from the chain's own log line", () => {
  const data = base64Decode(EVENT_B64);
  assert.deepEqual([...data.subarray(0, 8)], [...RUNG_EVENT.DirectFilled]);
  const ev = decodeEvent(data);
  assert.ok(ev && ev.name === "DirectFilled");
  assert.equal(ev.venue, "PumpSwap");
  assert.equal(ev.amount, 10_000_000);
  assert.equal(ev.tokensBought, 33_744_740_598);
  assert.equal(ev.lamportsSpent, 10_000_000);
  assert.equal(ev.rungIndex, 0);
  assert.equal(ev.rungBps, 100);
  assert.equal(ev.referenceSlot, 0, "this buy used the seen price: no record was on chain yet");
  assert.equal(ev.capBps, 5_000);
  assert.equal(ev.slot, 479_537_679);
  const parsed = parseEvents(logsOf(EVENT_B64), PROGRAM);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, "DirectFilled");
});

test("the four direct instructions have their own discriminators", () => {
  const all = Object.values(DIRECT_IX).map((d) => d.join(","));
  assert.equal(new Set(all).size, 4);
  assert.deepEqual([...DIRECT_IX.buyDirect], [67, 70, 156, 194, 208, 111, 193, 100]);
});

test("countDirectBuys: one buy per successful buy_direct with its event; failed ones and other transactions are not buys", () => {
  const tx = (signature: string, o: { failed?: boolean; logs?: string[]; blockTime?: number | null; buy?: boolean } = {}) => ({
    signature,
    blockTime: o.blockTime ?? 1_796_849_525,
    failed: o.failed ?? false,
    isBuyDirect: o.buy ?? true,
    logs: o.logs ?? logsOf(EVENT_B64),
  });
  const c = countDirectBuys(
    [
      tx("a"),
      tx("b", { failed: true }), // landed and failed: its log lines are not events
      tx("c", { buy: false }), // a record or a level change: not a buy
      tx("d", { logs: [`Program ${PROGRAM} invoke [1]`, `Program ${PROGRAM} success`] }), // no event
      tx("e", { blockTime: 1_796_849_999 }),
    ],
    PROGRAM,
  );
  assert.equal(c.buys, 2);
  assert.equal(c.onPools, 2);
  assert.equal(c.withFreshReference, 0);
  assert.equal(c.failedBuys, 1);
  assert.deepEqual(c.rungs, [{ rungIndex: 0, rungBps: 100, buys: 2 }]);
  assert.deepEqual(
    c.recent.map((r) => r.signature),
    ["e", "a"],
    "newest first",
  );
  assert.equal(countDirectBuys([], PROGRAM).buys, 0);
});
