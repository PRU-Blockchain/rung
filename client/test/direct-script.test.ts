// The rules of scripts/direct.ts (scripts/direct-rules.ts): devnet and local
// only, checked before the first RPC call; percents and SOL parsed exactly.

import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDirectGenesis, checkDirectRpc, parseRungs, parseSol, percentToBps } from "../../scripts/direct-rules";
import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH } from "../../scripts/network";

test("the direct CLI refuses mainnet URLs and unnamed hosts before any call", () => {
  for (const url of [
    "https://api.mainnet-beta.solana.com",
    "https://mainnet.helius-rpc.com/?api-key=abc",
    "https://solana-mainnet.g.alchemy.com/v2/key",
    "https://rpc.example.com",
    "not a url",
  ]) {
    assert.throws(() => checkDirectRpc(url), /nothing was sent/, url);
  }
  assert.equal(checkDirectRpc("https://api.devnet.solana.com"), "devnet");
  assert.equal(checkDirectRpc("https://devnet.helius-rpc.com/?api-key=abc"), "devnet");
  assert.equal(checkDirectRpc("http://127.0.0.1:8899"), "local");
  assert.equal(checkDirectRpc("http://localhost:8899"), "local");
});

test("a devnet URL must report devnet's genesis hash", () => {
  assert.doesNotThrow(() => checkDirectGenesis("devnet", DEVNET_GENESIS_HASH));
  assert.throws(() => checkDirectGenesis("devnet", MAINNET_GENESIS_HASH), /nothing was sent/);
  assert.throws(() => checkDirectGenesis("devnet", "x"), /nothing was sent/);
  assert.doesNotThrow(() => checkDirectGenesis("local", "anything"));
});

test("percents and rungs become basis points exactly", () => {
  assert.equal(percentToBps("1", "x"), 100);
  assert.equal(percentToBps("0.5", "x"), 50);
  assert.equal(percentToBps("50", "x"), 5_000);
  assert.equal(percentToBps("100", "x"), 10_000);
  for (const bad of ["0", "100.01", "-1", "1.234", "abc", ""]) assert.throws(() => percentToBps(bad, "x"), Error, bad);
  assert.deepEqual(parseRungs("1,3,6"), [100, 300, 600]);
  assert.deepEqual(parseRungs("1,1,1"), [100, 100, 100]);
  assert.throws(() => parseRungs("3,1,6"), /decrease/);
  assert.throws(() => parseRungs("1,3"), /three/);
  assert.equal(parseSol("0.01"), 10_000_000n);
  assert.throws(() => parseSol("0.0000000001"));
});
