// Try the direct ladder on devnet or a local validator: the user signs one buy,
// the relayer writes the reference record, the sender submits the same signed
// buy once per slot (raising the level only when the price needs it) until it
// fills, expires or is cancelled. Prints the structured log and the result.
//
//   npx tsx scripts/direct.ts --mint <MINT> --amount 0.01
//       [--keypair ~/.config/solana/rung-devnet.json]   the user (buyer); also the relayer's fee payer
//       [--relayer-keypair <path>]                     a separate fee payer for record / set_level
//       [--rungs 1,3,6] (percent) [--cap 50] (percent) [--lifetime 100] (slots)
//       [--venue auto|curve|pool] [--cu-price 5000] [--rpc <devnet or local URL>]
//       [--dry-run]          build, sign, simulate; print sizes and the decoded limits; send nothing
//       [--cancel-after N]   cancel N slots after signing (Ctrl+C cancels too)
//
// DEVNET AND LOCAL ONLY. A URL that names mainnet, or that names neither devnet
// nor this machine, is refused before the first request (scripts/direct-rules.ts).
// Submissions go through `preflightTransport`: simulate, send only if clean.
// That only approximates mainnet's Jito road: it is public, and a
// [set_level, buy] pair is not atomic (the level can rise without a fill).
//
// Keypair files are read, never printed. The ref_key lives only in memory and is
// printed (public key only) so the record can be closed later.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";

import {
  Connection,
  DIRECT_FEE_BPS,
  Keypair,
  PublicKey,
  REFERENCE_LIFETIME_SLOTS,
  SPL_TOKEN_ACCOUNT_LEN,
  type DirectBuyArgs,
  type DirectLogEntry,
  type DirectRunResult,
  type PoolAccounts,
  type Venue,
  buildDirectBuyTransaction,
  buildLevelAndBuyBundle,
  buildRecordTransaction,
  chooseValidUntil,
  connectionChain,
  connectionPreflight,
  cuLimitFor,
  decodeFeeConfig,
  decodeMint,
  decodePumpGlobal,
  directLimit,
  estimateTokensNow,
  fetchPoolMarket,
  keypairRelayer,
  keypairSigner,
  minTokensAt,
  preflightTransport,
  pumpFeeConfigPda,
  pumpGlobalPda,
  quoteOrder,
  quotePoolOrder,
  resolveVenue,
  runDirectBuy,
} from "../client/src/index";
import { checkDirectGenesis, checkDirectRpc, parseRungs, parseSol, percentToBps } from "./direct-rules";
import { explorerTx, hideRpc } from "./network";

const DEFAULT_RPC = "https://api.devnet.solana.com";
const DEFAULT_KEYPAIR = "~/.config/solana/rung-devnet.json";

type Flags = Record<string, string | true>;

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[a.slice(2)] = next;
      i++;
    } else flags[a.slice(2)] = true;
  }
  return flags;
}

const str = (f: Flags, k: string) => (typeof f[k] === "string" ? (f[k] as string) : undefined);

function int(f: Flags, k: string, fallback: bigint): bigint {
  const s = str(f, k);
  if (s === undefined) return fallback;
  if (!/^\d+$/.test(s)) throw new Error(`--${k} must be a whole number`);
  return BigInt(s);
}

function loadKeypair(path: string): Keypair {
  const full = path.startsWith("~/") ? homedir() + path.slice(1) : path;
  if (!existsSync(full)) throw new Error(`keypair file not found: ${path}`);
  let bytes: number[];
  try {
    bytes = JSON.parse(readFileSync(full, "utf8"));
  } catch {
    throw new Error(`keypair file is not a JSON byte array: ${path}`);
  }
  try {
    return Keypair.fromSecretKey(Uint8Array.from(bytes));
  } catch {
    throw new Error(`keypair file does not hold a valid secret key: ${path}`);
  }
}

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
/** JSON with bigints as strings and keys as base58. */
const show = (x: unknown) =>
  JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));

interface Market {
  venue: Venue;
  tokenProgram: PublicKey;
  buybackRecipient: PublicKey;
  pool?: PoolAccounts;
  seen: { expectedTokens: bigint; quoteReserve: bigint; baseReserve: bigint };
}

/** The venue, its buyback account and the quote the "user" sees now. */
async function loadMarket(connection: Connection, mint: PublicKey, amount: bigint, venueFlag: string): Promise<Market> {
  if (!["auto", "curve", "pool"].includes(venueFlag)) throw new Error("--venue must be auto, curve or pool");
  const r = await resolveVenue(connection, mint);
  if (!r.ok) throw new Error(`no venue for this mint: ${r.reason}`);
  if (r.venue === "PumpSwap") {
    if (venueFlag === "curve") throw new Error("the bonding curve is complete: this token trades in its pool");
    const pm = await fetchPoolMarket(connection, mint, r);
    const q = quotePoolOrder(amount, pm.reserves, pm.feeConfig, pm.supply);
    return {
      venue: "PumpSwap",
      tokenProgram: pm.tokenProgram,
      buybackRecipient: pick(pm.buybackWsolAccounts),
      pool: pm.poolAccounts,
      seen: { expectedTokens: q.expectedTokensSeen, quoteReserve: pm.reserves.virtualQuoteReserves, baseReserve: pm.reserves.virtualTokenReserves },
    };
  }
  if (venueFlag === "pool") throw new Error("the bonding curve is still open: no canonical pool yet");
  const [mintInfo, feeInfo, globalInfo] = await connection.getMultipleAccountsInfo([mint, pumpFeeConfigPda(), pumpGlobalPda()]);
  if (!mintInfo || !feeInfo || !globalInfo) throw new Error("mint, pump fee_config or pump global not found on this cluster");
  const recipients = decodePumpGlobal(globalInfo.data).buybackFeeRecipients.filter((k) => !k.equals(PublicKey.default));
  if (recipients.length === 0) throw new Error("pump global lists no buyback fee recipients");
  const q = quoteOrder(amount, r.curve, decodeFeeConfig(feeInfo.data), decodeMint(mintInfo.data).supply);
  return {
    venue: "Curve",
    tokenProgram: r.tokenProgram,
    buybackRecipient: pick(recipients),
    seen: { expectedTokens: q.expectedTokensSeen, quoteReserve: r.curve.virtualQuoteReserves, baseReserve: r.curve.virtualTokenReserves },
  };
}

const size = (tx: { serialize(o: { requireAllSignatures: boolean; verifySignatures: boolean }): Uint8Array }) =>
  tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;

async function dryRun(connection: Connection, o: Options) {
  const { user, relayer, mint, market } = o;
  const refKey = Keypair.generate();
  const slot = BigInt(await connection.getSlot("processed"));
  const height = BigInt(await connection.getBlockHeight("confirmed"));
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const validUntilSlot = chooseValidUntil({ signSlot: slot, lifetimeSlots: o.lifetime, blockHeight: height, lastValidBlockHeight: BigInt(lastValidBlockHeight) });
  const args: DirectBuyArgs = {
    venue: market.venue,
    amount: o.amount,
    expectedTokensSeen: market.seen.expectedTokens,
    seenQuoteReserve: market.seen.quoteReserve,
    seenBaseReserve: market.seen.baseReserve,
    capBps: o.capBps,
    rungsBps: o.rungs,
    signSlot: slot,
    validUntilSlot,
    refKey: refKey.publicKey,
    feeBps: DIRECT_FEE_BPS,
  };
  const buy = buildDirectBuyTransaction({
    user: user.publicKey,
    mint,
    tokenProgram: market.tokenProgram,
    args,
    buybackRecipient: market.buybackRecipient,
    pool: market.pool,
    tokenAccountRent: o.tokenAccountRent,
    computeUnitLimit: cuLimitFor(market.venue),
    computeUnitPriceMicroLamports: o.cuPrice,
    recentBlockhash: blockhash,
  });
  buy.sign(user);
  const record = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint, venue: market.venue, initialLevel: 0, pool: market.pool, recentBlockhash: blockhash });
  const [level] = buildLevelAndBuyBundle({ refKey: refKey.publicKey, payer: relayer.publicKey, newLevel: 1, recentBlockhash: blockhash, buyTransaction: buy });
  console.log("DRY RUN: nothing is sent.");
  console.log(`  venue ${market.venue}, amount ${o.amount} lamports, sign_slot ${slot}, valid_until_slot ${validUntilSlot}, blockhash valid to height ${lastValidBlockHeight}`);
  console.log(`  sizes: buy ${size(buy)} bytes (limit 1232), record ${size(record)}, set_level ${size(level)}`);
  console.log(`  seen: ${market.seen.expectedTokens} tokens from quote ${market.seen.quoteReserve} / base ${market.seen.baseReserve}`);
  console.log(`  cap ${pct(o.capBps)}: never fewer than ${minTokensAt(market.seen.expectedTokens, o.capBps)} tokens`);
  console.log(`  no record (fallback, rung 0 ${pct(o.rungs[0])} against the seen price): limit ${directLimit(args, { kind: "fallback" })}`);
  const now = await connectionChain(connection, { pool: market.pool }).readReserves(mint, market.venue);
  console.log(`  price now: quote ${now.quoteReserve} / base ${now.baseReserve}; estimated tokens now ${estimateTokensNow(args, now)}`);
  for (const lvl of [0, 1, 2]) {
    const limit = directLimit(args, { kind: "record", reserves: now, level: lvl, slot });
    console.log(`  a record written now, level ${lvl} (${pct(o.rungs[lvl])}): limit ${limit}`);
  }
  const sim = await connectionPreflight(connection).simulate(buy);
  console.log(`  simulation of the buy (no record exists, so fallback): ${sim.err ? `FAILED ${show(sim.err)}` : "ok"}`);
  for (const line of sim.logs.slice(-12)) console.log(`    ${line}`);
}

interface Options {
  user: Keypair;
  relayer: Keypair;
  mint: PublicKey;
  amount: bigint;
  rungs: [number, number, number];
  capBps: number;
  lifetime: bigint;
  cuPrice: bigint;
  tokenAccountRent: bigint;
  market: Market;
}

function printEntry(e: DirectLogEntry) {
  const parts = [`slot ${e.slot}`, e.action.padEnd(17)];
  if (e.level !== undefined) parts.push(`level ${e.level}`);
  parts.push(`released ${e.released}`);
  if (e.reference) parts.push(`ref ${e.reference}`);
  if (e.tokensNow !== undefined) parts.push(`tokens now ${e.tokensNow}`);
  if (e.limit !== undefined) parts.push(`limit ${e.limit}`);
  console.log(`  ${parts.join("  ")}  ${e.reason}`);
}

function printResult(r: DirectRunResult, cluster: string) {
  console.log("");
  console.log(`RESULT: ${r.outcome.toUpperCase()} (${r.reason})`);
  console.log(`  mode ${r.mode}; highest level released ${r.highestLevelReleased}; sign_slot ${r.signSlot}; valid_until_slot ${r.validUntilSlot}`);
  console.log(`  ref_key ${r.refKey.publicKey.toBase58()} (its record can be closed ${REFERENCE_LIFETIME_SLOTS} slots after it was written or its level last changed)`);
  if (r.buySignature) console.log(`  buy ${cluster === "devnet" ? explorerTx("devnet", r.buySignature) : r.buySignature}`);
  if (r.fill) console.log(`  fill: rung ${r.fill.rungIndex}, ${r.fill.tokensBought} tokens for ${r.fill.lamportsSpent} lamports, reference slot ${r.fill.referenceSlot}`);
}

let rpcInUse = "";

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const rpc = str(flags, "rpc") ?? DEFAULT_RPC;
  rpcInUse = rpc;
  // Before any request: a mainnet URL never receives a single call.
  const cluster = checkDirectRpc(rpc);
  const mintText = str(flags, "mint");
  const amountText = str(flags, "amount");
  if (!mintText || !amountText) throw new Error("--mint <MINT> and --amount <SOL> are required");
  const mint = new PublicKey(mintText);
  const amount = parseSol(amountText);
  const rungs = parseRungs(str(flags, "rungs") ?? "1,3,6");
  const capBps = percentToBps(str(flags, "cap") ?? "50", "--cap");
  const lifetime = int(flags, "lifetime", 100n);
  const cancelAfter = str(flags, "cancel-after") !== undefined ? int(flags, "cancel-after", 0n) : undefined;
  const user = loadKeypair(str(flags, "keypair") ?? DEFAULT_KEYPAIR);
  const relayerPath = str(flags, "relayer-keypair");
  const relayer = relayerPath ? loadKeypair(relayerPath) : user;

  const connection = new Connection(rpc, "confirmed");
  checkDirectGenesis(cluster, await connection.getGenesisHash());
  console.log(`${cluster.toUpperCase()}: direct ladder; user ${user.publicKey.toBase58()}, relayer ${relayer.publicKey.toBase58()}`);
  console.log(`  rungs ${rungs.map(pct).join(", ")}, cap ${pct(capBps)}, lifetime ${lifetime} slots`);

  const market = await loadMarket(connection, mint, amount, str(flags, "venue") ?? "auto");
  const o: Options = {
    user,
    relayer,
    mint,
    amount,
    rungs,
    capBps,
    lifetime,
    cuPrice: int(flags, "cu-price", 5_000n),
    tokenAccountRent: BigInt(await connection.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_LEN)),
    market,
  };
  if (flags["dry-run"] !== undefined) {
    await dryRun(connection, o);
    return;
  }

  console.log("  transport: preflight (simulate, then send). Public, and [set_level, buy] is not atomic here.");
  const cancel = { aborted: false };
  process.on("SIGINT", () => {
    console.log("  Ctrl+C: cancelling (the buy can still land until the cancel is confirmed)");
    cancel.aborted = true;
  });
  let signSlot: bigint | undefined;
  const result = await runDirectBuy({
    user: keypairSigner(user),
    relayer: keypairRelayer(relayer),
    chain: connectionChain(connection, { pool: market.pool }),
    transport: preflightTransport(connectionPreflight(connection)),
    mint,
    tokenProgram: market.tokenProgram,
    venue: market.venue,
    pool: market.pool,
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent: o.tokenAccountRent,
    amount,
    seen: market.seen,
    ladder: { rungsBps: rungs, capBps },
    lifetimeSlots: lifetime,
    computeUnitPriceMicroLamports: o.cuPrice,
    cancel,
    onRefKey: (k) => console.log(`  ref_key ${k.publicKey.toBase58()}`),
    onLog: (e) => {
      printEntry(e);
      signSlot ??= e.slot;
      if (cancelAfter !== undefined && e.slot >= signSlot + cancelAfter) cancel.aborted = true;
    },
  });
  printResult(result, cluster);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(`Error: ${hideRpc(e instanceof Error ? e.message : String(e), rpcInUse)}`);
    process.exit(1);
  });
