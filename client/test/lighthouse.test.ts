// The Lighthouse table and the reading of a wallet's guards (client/src/lighthouse.ts), against the bytes of a real
// Solflare transaction (mainnet, 11 Dec 2026).

import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import { LIGHTHOUSE, MAX_WALLET_GUARDS, concat, decodeWalletGuard, guardInstructionProblem, summarizeWalletGuards, u64, u8 } from "../src/index";
import { REAL_GUARD_A, USER, USER_ATA, realGuardB } from "./fake-world";

test("the Lighthouse table: the program id and the 18 instructions of its IDL; 0 and 1 are memory, 2..17 assertions", () => {
  assert.equal(LIGHTHOUSE.programId.toBase58(), "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
  assert.deepEqual(LIGHTHOUSE.instructions, [
    "MemoryWrite",
    "MemoryClose",
    "AssertAccountData",
    "AssertAccountDataMulti",
    "AssertAccountDelta",
    "AssertAccountInfo",
    "AssertAccountInfoMulti",
    "AssertMintAccount",
    "AssertMintAccountMulti",
    "AssertTokenAccount",
    "AssertTokenAccountMulti",
    "AssertStakeAccount",
    "AssertStakeAccountMulti",
    "AssertUpgradeableLoaderAccount",
    "AssertUpgradeableLoaderAccountMulti",
    "AssertSysvarClock",
    "AssertMerkleTreeAccount",
    "AssertBubblegumTreeConfigAccount",
  ]);
  assert.equal(LIGHTHOUSE.firstAssert, 2);
  assert.equal(MAX_WALLET_GUARDS, 4);
  const L = LIGHTHOUSE.programId;
  for (let d = 2; d <= 17; d++) assert.equal(guardInstructionProblem(L, Uint8Array.of(d)), null, String(d));
  assert.match(guardInstructionProblem(L, Uint8Array.of(0)) ?? "", /MemoryWrite \(0\) is not an assertion/);
  assert.match(guardInstructionProblem(L, Uint8Array.of(1)) ?? "", /MemoryClose \(1\) is not an assertion/);
  assert.match(guardInstructionProblem(L, Uint8Array.of(18)) ?? "", /discriminator 18/);
  assert.match(guardInstructionProblem(L, new Uint8Array(0)) ?? "", /no data/);
  assert.match(guardInstructionProblem(Keypair.generate().publicKey, Uint8Array.of(6)) ?? "", /is not Lighthouse/);
});

test("decodeWalletGuard reads Solflare's two guards: the SOL floor and the token floor", () => {
  assert.deepEqual(decodeWalletGuard(Uint8Array.from(REAL_GUARD_A)), { name: "AssertAccountInfoMulti", decoded: true, minLamports: 6_297_083n });
  assert.deepEqual(decodeWalletGuard(Uint8Array.from(realGuardB(USER.publicKey))), { name: "AssertTokenAccountMulti", decoded: true, minTokens: 259_031_006_482n });
});

test("decodeWalletGuard: > adds one, other operators set no floor, single forms read, unknown shapes are kept but not read", () => {
  // AssertTokenAccount (single): Amount > 100 -> at least 101.
  assert.deepEqual(decodeWalletGuard(concat(u8(9), u8(5), u8(2), u64(100n), u8(2))), { name: "AssertTokenAccount", decoded: true, minTokens: 101n });
  // AssertAccountInfo (single): Lamports <= 5: no floor.
  assert.deepEqual(decodeWalletGuard(concat(u8(5), u8(0), u8(0), u64(5n), u8(5))), { name: "AssertAccountInfo", decoded: true });
  // Two Amount floors in one: the higher one.
  assert.deepEqual(decodeWalletGuard(concat(u8(10), u8(0), u8(2), u8(2), u64(7n), u8(4), u8(2), u64(9n), u8(4))), { name: "AssertTokenAccountMulti", decoded: true, minTokens: 9n });
  // Optional fields with a value (Delegate Some, IsNative Some), Mint and State.
  const pk = new PublicKey(new Uint8Array(32).fill(3)).toBytes();
  assert.deepEqual(decodeWalletGuard(concat(u8(10), u8(0), u8(4), u8(3), u8(1), pk, u8(1), u8(5), u8(1), u64(1n), u8(0), u8(0), pk, u8(0), u8(4), u8(1), u8(0))), {
    name: "AssertTokenAccountMulti",
    decoded: true,
  });
  // VerifyDatahash is not read: the floor before it is kept, the guard is marked not read whole.
  assert.deepEqual(decodeWalletGuard(concat(u8(6), u8(0), u8(2), u8(0), u64(10n), u8(4), u8(8), new Uint8Array(40))), { name: "AssertAccountInfoMulti", decoded: false, minLamports: 10n });
  // Truncated, trailing bytes, another assertion kind.
  assert.equal(decodeWalletGuard(Uint8Array.from(REAL_GUARD_A.slice(0, 20))).decoded, false);
  assert.equal(decodeWalletGuard(Uint8Array.from([...REAL_GUARD_A, 0])).decoded, false);
  assert.deepEqual(decodeWalletGuard(Uint8Array.of(15, 5, 0)), { name: "AssertSysvarClock", decoded: false });
});

test("summarizeWalletGuards: count, names, and the floors on the user's wallet and the user's token account only", () => {
  const a = { index: 4, name: "AssertAccountInfoMulti", accounts: [USER.publicKey.toBase58()], decoded: true, minLamports: 6_297_083n };
  const b = { index: 5, name: "AssertTokenAccountMulti", accounts: [USER_ATA.toBase58()], decoded: true, minTokens: 259_031_006_482n };
  const elsewhere = { index: 6, name: "AssertTokenAccount", accounts: [Keypair.generate().publicKey.toBase58()], decoded: true, minTokens: 9n ** 20n };
  const odd = { index: 7, name: "AssertSysvarClock", accounts: [], decoded: false };
  assert.deepEqual(summarizeWalletGuards([a, b, elsewhere, odd], { wallet: USER.publicKey, tokenAccount: USER_ATA }), {
    count: 4,
    names: ["AssertAccountInfoMulti", "AssertTokenAccountMulti", "AssertTokenAccount", "AssertSysvarClock"],
    undecoded: 1,
    minTokens: 259_031_006_482n,
    minLamports: 6_297_083n,
  });
  assert.deepEqual(summarizeWalletGuards([], { wallet: USER.publicKey, tokenAccount: USER_ATA }), { count: 0, names: [], undecoded: 0 });
});
