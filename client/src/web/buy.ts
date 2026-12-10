// The buy as a website runs it, on top of the library's `runDirectBuy`:
//
//  - `signOnlyWith` / `signOnly`: the real builder up to the wallet's signature, then stop (the
//    Signer throws after recording the wallet's answer). Nothing is sent: the relayer and the
//    transport throw if they are reached.
//  - `buyWithMarket`: the whole buy against a loaded market, a `Chain` and a `Transport`.
//  - `buyOnDevnet` / `buyOnMainnet`: the same with the network's transport (transport.ts).
//  - `buy(params, callbacks)`: what a UI calls. It reads GET /api/config, picks the network's
//    road, loads the market through the backend's RPC proxy, asks the wallet once, and reports
//    every log entry, every state change and the wallet's changes. `cancel()` on the handle it
//    returns asks the sender to cancel (see `DirectRunResult` for what "cancelled" means).

import { Connection, Keypair, PublicKey } from "@solana/web3.js";

import {
  type Chain,
  type DirectLogEntry,
  type DirectRunParams,
  type DirectRunResult,
  type Relayer,
  type Transport,
  connectionChain,
  runDirectBuy,
} from "../directSender";
import { type FetchLike, runtimeFetch } from "../jito";
import { type ServiceConfig, fetchConfig, httpRelayer } from "./api";
import { type BuyInputs, type VenueChoice, checkMainnetInputs } from "./inputs";
import { type Market, loadMarket, tokenAccountRentOf } from "./market";
import { type SignReport, signReport } from "./report";
import { devnetTransport, mainnetTransport } from "./transport";
import { type WalletProvider, walletSigner } from "./wallet";

type Tip = { account: PublicKey; lamports: bigint };

class SignOnlyStop extends Error {
  constructor() {
    super("sign-only: stopped after the wallet signed; nothing was sent");
  }
}

const untouchable = (what: string) => () => {
  throw new Error(`sign-only must never reach the ${what}`);
};

interface MarketRun {
  provider: WalletProvider;
  publicKey: PublicKey;
  chain: Chain;
  market: Market;
  inputs: BuyInputs;
  mint: PublicKey;
  tokenAccountRent: bigint;
  tip?: Tip;
}

/**
 * Sign only, against an already loaded market and a `Chain`. Runs `runDirectBuy` (the real
 * builder, a fresh ref_key, the chain's slot and blockhash, the seen quote) up to the wallet's
 * signature, records what the wallet returned, and stops. Nothing is sent.
 */
export async function signOnlyWith(o: MarketRun & { relayerPublicKey?: PublicKey }) {
  const { provider, publicKey, chain, market, inputs, mint, tokenAccountRent, relayerPublicKey, tip } = o;
  let report: SignReport | null = null;
  let walletError: string | null = null;
  const user = walletSigner(
    {
      signTransaction: async (tx) => {
        try {
          return await provider.signTransaction(tx);
        } catch (e) {
          walletError = e instanceof Error ? e.message : String(e);
          throw e;
        }
      },
    },
    publicKey,
    {
      onSigned: (s) => {
        report = signReport({ ...s, user: publicKey, maxPriorityFeeLamports: inputs.maxWalletPriorityFeeLamports });
        throw new SignOnlyStop();
      },
    },
  );
  const result = await runDirectBuy({
    user,
    relayer: { publicKey: relayerPublicKey ?? Keypair.generate().publicKey, cosign: untouchable("relayer") },
    chain,
    transport: { name: "none", submitBuy: untouchable("transport"), submitRelayed: untouchable("transport") },
    mint,
    tokenProgram: market.tokenProgram,
    venue: market.venue,
    pool: market.pool,
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent,
    amount: inputs.amount,
    seen: market.seen,
    ladder: { rungsBps: inputs.rungsBps, capBps: inputs.capBps },
    lifetimeSlots: inputs.lifetimeSlots,
    approvalAllowanceSlots: inputs.approvalAllowanceSlots,
    maxWalletPriorityFeeLamports: inputs.maxWalletPriorityFeeLamports,
    tip,
  });
  // The library reads the slot when the wallet returns (here: when sign-only stopped it).
  const r = report as SignReport | null;
  if (r && result.walletReturnedSlot !== undefined) {
    r.walletReturnedSlot = result.walletReturnedSlot;
    r.approvalSlots = result.walletReturnedSlot - result.signSlot;
    r.slotsLeft = result.validUntilSlot - result.walletReturnedSlot;
    r.validUntilSlot = result.validUntilSlot;
  }
  return { report: r, walletError: walletError as string | null, result };
}

/** Sign only over a web3.js connection (on a website: the backend's /api/rpc). */
export async function signOnly(o: { provider: WalletProvider; publicKey: PublicKey; connection: Connection; inputs: BuyInputs; relayerPublicKey?: PublicKey; tip?: Tip }) {
  const market = await loadMarket(o.connection, o.inputs.mint, o.inputs.amount, o.inputs.venueFlag);
  const tokenAccountRent = await tokenAccountRentOf(o.connection);
  const out = await signOnlyWith({ ...o, chain: connectionChain(o.connection, { pool: market.pool }), market, mint: o.inputs.mint, tokenAccountRent });
  return { ...out, market };
}

export interface RunHooks {
  cancel?: { readonly aborted: boolean };
  onLog?: (e: DirectLogEntry) => void;
  onRefKey?: (k: Keypair) => void;
  /** The report on what the wallet returned (every time, changed or not). */
  onSigned?: (r: SignReport) => void;
  /** Right before the wallet is asked. */
  onAsk?: () => void;
}

/**
 * The whole buy against an already loaded market, a `Chain` and a `Transport`. Whatever the wallet
 * returns goes through `toOurTransaction` and then the library's own `checkWalletSignedBuy`
 * decides: byte-for-byte as built, or only the fee settings changed. No check of its own.
 */
export function buyWithMarket(o: MarketRun & RunHooks & { relayer: Relayer; transport: Transport; relayedTip?: Tip }): Promise<DirectRunResult> {
  const { provider, publicKey, inputs, market } = o;
  const params: DirectRunParams = {
    user: walletSigner(provider, publicKey, {
      onAsk: () => o.onAsk?.(),
      onSigned: (s) => o.onSigned?.(signReport({ ...s, user: publicKey, maxPriorityFeeLamports: inputs.maxWalletPriorityFeeLamports })),
    }),
    relayer: o.relayer,
    chain: o.chain,
    transport: o.transport,
    mint: o.mint,
    tokenProgram: market.tokenProgram,
    venue: market.venue,
    pool: market.pool,
    buybackRecipient: market.buybackRecipient,
    tokenAccountRent: o.tokenAccountRent,
    amount: inputs.amount,
    seen: market.seen,
    ladder: { rungsBps: inputs.rungsBps, capBps: inputs.capBps },
    lifetimeSlots: inputs.lifetimeSlots,
    approvalAllowanceSlots: inputs.approvalAllowanceSlots,
    maxWalletPriorityFeeLamports: inputs.maxWalletPriorityFeeLamports,
    tip: o.tip,
    relayedTip: o.relayedTip,
    cancel: o.cancel,
    onRefKey: o.onRefKey,
    onLog: o.onLog,
  };
  return runDirectBuy(params);
}

/** The whole buy on devnet: simulate-then-send through the backend's RPC proxy. */
export async function buyOnDevnet(o: { provider: WalletProvider; publicKey: PublicKey; connection: Connection; inputs: BuyInputs; relayer: Relayer; onMarket?: (m: Market) => void } & RunHooks) {
  const market = await loadMarket(o.connection, o.inputs.mint, o.inputs.amount, o.inputs.venueFlag);
  o.onMarket?.(market);
  const tokenAccountRent = await tokenAccountRentOf(o.connection);
  return buyWithMarket({ ...o, chain: connectionChain(o.connection, { pool: market.pool }), market, mint: o.inputs.mint, tokenAccountRent, transport: devnetTransport(o.connection) });
}

/**
 * Mainnet, against a loaded market and a `Chain`: the library's bundleTransport through the
 * backend. The buy goes ALONE as a bundle of one (/api/jito), with the Jito tip as its last
 * instruction; it is never paired (Jito refuses a bundle whose jitodontfront buy is not at index
 * 0), so a raise is set_level alone on the relayed road. Relayed transactions carry the relayer's
 * own tip (`relayedTip`) and go both as bundles of one and through /api/relay.
 */
export function mainnetBuyWith(o: Omit<Parameters<typeof buyWithMarket>[0], "transport"> & { serverBase: string; fetchFn?: FetchLike }) {
  if (!o.tip?.account || typeof o.tip.lamports !== "bigint") throw new Error("mainnet: a Jito tip is required");
  if (!o.relayedTip?.account || typeof o.relayedTip.lamports !== "bigint") throw new Error("mainnet: the relayer's tip (relayedTip) is required: relayed transactions go to Jito as bundles of one");
  return buyWithMarket({ ...o, transport: mainnetTransport(o.serverBase, o.fetchFn ?? runtimeFetch()) });
}

/** The whole buy on mainnet over the backend's /api/rpc (reads only) and its Jito and relay routes. */
export async function buyOnMainnet(o: { provider: WalletProvider; publicKey: PublicKey; connection: Connection; inputs: BuyInputs; relayer: Relayer; serverBase: string; fetchFn?: FetchLike; tip: Tip; relayedTip: Tip; onMarket?: (m: Market) => void } & RunHooks) {
  const market = await loadMarket(o.connection, o.inputs.mint, o.inputs.amount, o.inputs.venueFlag);
  o.onMarket?.(market);
  const tokenAccountRent = await tokenAccountRentOf(o.connection);
  return mainnetBuyWith({ ...o, chain: connectionChain(o.connection, { pool: market.pool }), market, mint: o.inputs.mint, tokenAccountRent });
}

// --- the UI's entry point ------------------------------------------------------------------------

export type BuyState =
  | { state: "building" }
  | { state: "waiting-for-wallet" }
  | { state: "sending" }
  /** A higher level's set_level left the device (it is treated as open from then on). */
  | { state: "level-opened"; level: number }
  | { state: "filled"; result: DirectRunResult }
  /** Expired without a landing, the buy landed and failed, the wallet refused (`refused`), or the run could not start (`error`). */
  | { state: "not-bought"; reason: string; refused?: boolean; error?: boolean; result?: DirectRunResult }
  /** The chain shows the cancel (level 255), or `cancel()` came before the wallet was asked. */
  | { state: "cancelled"; reason: string; result?: DirectRunResult };

export interface BuyParams {
  /** The site's origin: the backend answers under `${baseUrl}/api/...`. */
  baseUrl: string;
  wallet: { provider: WalletProvider; publicKey: PublicKey };
  mint: PublicKey | string;
  amountLamports: bigint;
  rungsBps: [number, number, number];
  capBps: number;
  /** Default 100 (the library's default). */
  lifetimeSlots?: bigint;
  /** Slots added to the lifetime for the wallet's approval. Default 120 (the test page's value). */
  approvalAllowanceSlots?: bigint;
  venue?: VenueChoice;
  /** Mainnet: the user's Jito tip on the buy (default: the server's `defaultTipLamports`). */
  tipLamports?: bigint;
  /** Mainnet: the relayer's tip on each relayed transaction (default: the server's default). */
  relayerTipLamports?: bigint;
  maxWalletPriorityFeeLamports?: bigint;
  /** Already fetched GET /api/config (otherwise it is read). */
  config?: ServiceConfig;
  /** Injection points (tests; a page leaves them out). */
  fetch?: FetchLike;
  connection?: Connection;
  chain?: Chain;
  transport?: Transport;
  market?: Market;
  tokenAccountRent?: bigint;
}

export interface BuyCallbacks {
  /** Every entry of the sender's log, with its one-line text. */
  onLog?: (entry: DirectLogEntry) => void;
  onState?: (s: BuyState) => void;
  /** Only when the wallet changed the transaction (the report says what and whether the library accepted it). */
  onWalletChange?: (report: SignReport) => void;
  onMarket?: (m: Market) => void;
  /** The one-time ref_key, before anything is signed: keep it until the order is settled. */
  onRefKey?: (k: Keypair) => void;
}

export interface BuyHandle {
  result: Promise<DirectRunResult>;
  /** Asks to cancel: no more buy submissions; the buy can still land until the cancel shows on chain or it expires. */
  cancel(): void;
}

const pickTipAccount = (accounts: string[]) => new PublicKey(accounts[Math.floor(Math.random() * accounts.length)]);

/** One buy, as a UI runs it. See the module notes. */
export function buy(params: BuyParams, callbacks: BuyCallbacks = {}): BuyHandle {
  const cancel = { aborted: false };
  const state = (s: BuyState) => callbacks.onState?.(s);
  const run = async (): Promise<DirectRunResult> => {
    state({ state: "building" });
    const base = params.baseUrl.replace(/\/+$/, "");
    const fetchFn = params.fetch ?? runtimeFetch();
    const config = params.config ?? (await fetchConfig(base, fetchFn));
    const mint = typeof params.mint === "string" ? new PublicKey(params.mint) : params.mint;
    const inputs: BuyInputs = {
      mint,
      amount: params.amountLamports,
      rungsBps: params.rungsBps,
      capBps: params.capBps,
      lifetimeSlots: params.lifetimeSlots ?? 100n,
      approvalAllowanceSlots: params.approvalAllowanceSlots ?? 120n,
      venueFlag: params.venue ?? "auto",
      maxWalletPriorityFeeLamports: params.maxWalletPriorityFeeLamports,
    };
    let tip: Tip | undefined;
    let relayedTip: Tip | undefined;
    if (config.network === "mainnet") {
      if (!config.buyEnabled || config.tipAccounts.length === 0) throw new Error("buying is disabled on this server (ephemeral relayer or no Jito tip accounts)");
      const caps = checkMainnetInputs(inputs, config, String(params.tipLamports ?? config.defaultTipLamports), String(params.relayerTipLamports ?? config.relayerTipDefaultLamports));
      tip = { account: pickTipAccount(config.tipAccounts), lamports: caps.tipLamports };
      relayedTip = { account: pickTipAccount(config.tipAccounts), lamports: caps.relayerTipLamports };
    } else if (inputs.amount > BigInt(config.maxAmountLamports)) {
      throw new Error(`this server buys at most ${config.maxAmountLamports} lamports; asked ${inputs.amount}`);
    }
    const connection = params.connection ?? new Connection(`${base}/api/rpc`, "confirmed");
    const relayer = await httpRelayer(base, fetchFn);
    if (relayer.publicKey.toBase58() !== config.relayer) throw new Error("the backend's relayer changed between two answers; reload the page");
    const market = params.market ?? (await loadMarket(connection, mint, inputs.amount, inputs.venueFlag));
    callbacks.onMarket?.(market);
    const tokenAccountRent = params.tokenAccountRent ?? (await tokenAccountRentOf(connection));
    if (cancel.aborted) throw new CancelledEarly();
    const chain = params.chain ?? connectionChain(connection, { pool: market.pool });
    const transport = params.transport ?? (config.network === "mainnet" ? mainnetTransport(base, fetchFn) : devnetTransport(connection));
    let sending = false;
    let released = 0;
    return buyWithMarket({
      provider: params.wallet.provider,
      publicKey: params.wallet.publicKey,
      chain,
      market,
      inputs,
      mint,
      tokenAccountRent,
      relayer,
      transport,
      tip,
      relayedTip,
      cancel,
      onRefKey: callbacks.onRefKey,
      onAsk: () => state({ state: "waiting-for-wallet" }),
      onSigned: (r) => {
        if (!r.unchanged) callbacks.onWalletChange?.(r);
      },
      onLog: (e) => {
        callbacks.onLog?.(e);
        if (!sending && (e.action === "signed" || e.action === "wallet-changed")) {
          sending = true;
          state({ state: "sending" });
        }
        if (e.released > released) {
          for (let level = released + 1; level <= e.released; level++) state({ state: "level-opened", level });
          released = e.released;
        }
      },
    });
  };
  const result = run().then(
    (r) => {
      if (r.outcome === "filled") state({ state: "filled", result: r });
      else if (r.outcome === "cancelled") state({ state: "cancelled", reason: r.reason, result: r });
      else state({ state: "not-bought", reason: r.reason, refused: r.outcome === "refused", result: r });
      return r;
    },
    (e: unknown) => {
      if (e instanceof CancelledEarly) state({ state: "cancelled", reason: e.message });
      else state({ state: "not-bought", reason: e instanceof Error ? e.message : String(e), error: true });
      throw e;
    },
  );
  return {
    result,
    cancel() {
      cancel.aborted = true;
    },
  };
}

class CancelledEarly extends Error {
  constructor() {
    super("cancelled before the wallet was asked; nothing was signed or sent");
  }
}
