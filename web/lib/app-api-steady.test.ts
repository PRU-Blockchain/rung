import assert from "node:assert/strict";
import { test } from "node:test";

import { getJsonSteady } from "./app-api.ts";

const answers = (...codes: number[]) => {
  let n = 0;
  const waits: number[] = [];
  const fetchFn = async () => {
    const code = codes[Math.min(n++, codes.length - 1)];
    return new Response(JSON.stringify(code === 200 ? { fine: true } : { error: `e${code}` }), { status: code });
  };
  return { fetchFn, wait: async (ms: number) => void waits.push(ms), waits, calls: () => n };
};

test("getJsonSteady: a 502 and a 429 pass by themselves; the caller sees only the answer", async () => {
  const a = answers(502, 429, 200);
  assert.deepEqual(await getJsonSteady("/x", a), { ok: true, data: { fine: true } });
  assert.equal(a.calls(), 3);
  assert.deepEqual(a.waits, [600, 1500]);
});

test("getJsonSteady: a 4xx with a reason is final at once; a server that stays down is reported after two more tries", async () => {
  const no = answers(404, 200);
  assert.deepEqual(await getJsonSteady("/x", no), { ok: false, status: 404, error: "e404" });
  assert.equal(no.calls(), 1);
  const down = answers(503);
  assert.deepEqual(await getJsonSteady("/x", down), { ok: false, status: 503, error: "e503" });
  assert.equal(down.calls(), 3);
});

test("getJsonSteady: an abort while waiting ends it", async () => {
  const ctl = new AbortController();
  const a = answers(502, 200);
  await assert.rejects(getJsonSteady("/x", { ...a, signal: ctl.signal, wait: async () => ctl.abort() }), /abort/i);
  assert.equal(a.calls(), 1);
});
