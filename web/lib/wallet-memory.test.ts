// node --test lib/*.test.ts: the wallet the site remembers and the silent reconnect after a reload (lib/wallet-memory.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { WALLET_KEY, rememberedWallet, silentConnect, silentTarget, walletMemoryText } from "./wallet-memory.ts";

const ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const key = { toString: () => ADDRESS };

test("the key is versioned and the text is the name only", () => {
  assert.match(WALLET_KEY, /:v1$/);
  assert.equal(walletMemoryText("phantom"), "phantom");
  assert.equal(walletMemoryText("solflare"), "solflare");
});

test("only a known wallet name is read back", () => {
  assert.equal(rememberedWallet("phantom"), "phantom");
  assert.equal(rememberedWallet("solflare"), "solflare");
  assert.equal(rememberedWallet(null), null);
  assert.equal(rememberedWallet(""), null);
  assert.equal(rememberedWallet("backpack"), null);
  assert.equal(rememberedWallet(ADDRESS), null);
});

test("a silent try only for a remembered wallet, never on the replay", () => {
  assert.equal(silentTarget(null, false), null);
  assert.equal(silentTarget("phantom", false), "phantom");
  assert.equal(silentTarget("solflare", false), "solflare");
  assert.equal(silentTarget("phantom", true), null);
});

test("Phantom: connect is asked with onlyIfTrusted and its key is the address", async () => {
  const calls: unknown[] = [];
  const p = { connect: async (o?: unknown) => (calls.push(o), { publicKey: key }), signTransaction: async (t: unknown) => t };
  assert.deepEqual(await silentConnect(p, 1500), { kind: "ok", address: ADDRESS });
  assert.deepEqual(calls, [{ onlyIfTrusted: true }]);
});

test("a wallet already connected answers without connect", async () => {
  let called = 0;
  const p = { isConnected: true, publicKey: key, connect: async () => (called++, true), signTransaction: async (t: unknown) => t };
  assert.deepEqual(await silentConnect(p, 1500), { kind: "ok", address: ADDRESS });
  assert.equal(called, 0);
});

test("Solflare style: connect resolves and sets publicKey", async () => {
  const p: { publicKey: typeof key | null; connect(o?: unknown): Promise<unknown>; signTransaction(t: unknown): Promise<unknown> } = {
    publicKey: null,
    connect: async () => {
      p.publicKey = key;
      return true;
    },
    signTransaction: async (t) => t,
  };
  assert.deepEqual(await silentConnect(p, 1500), { kind: "ok", address: ADDRESS });
});

test("a refused silent connect is refused", async () => {
  const p = { connect: async () => Promise.reject(new Error("User rejected the request.")), signTransaction: async (t: unknown) => t };
  assert.deepEqual(await silentConnect(p, 1500), { kind: "refused" });
});

test("no address back is refused", async () => {
  const p = { connect: async () => ({}), signTransaction: async (t: unknown) => t };
  assert.deepEqual(await silentConnect(p, 1500), { kind: "refused" });
});

test("a wallet that never answers stops at the time box", async () => {
  const p = { connect: () => new Promise<unknown>(() => undefined), signTransaction: async (t: unknown) => t };
  const t0 = Date.now();
  assert.deepEqual(await silentConnect(p, 30), { kind: "timeout" });
  assert.ok(Date.now() - t0 < 500);
});
