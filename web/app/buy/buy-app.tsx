"use client";

// The buy card's state: connect a browser wallet, paste a token, see its ladder (GET /api/ladder),
// sign once, watch the levels and read the receipt. The buy itself is the client library's `buy()`
// (@rung/client/web), loaded when the user presses Buy. What the card looks like is app/buy/buy-card.tsx.

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { BuyHandle, BuyState, ServiceConfig, SignReport } from "@rung/client/web";

import { getBalance, getJson, getJsonSteady } from "@/lib/app-api";
import { APP } from "@/lib/app-copy";
import {
  IDLE,
  askCancel,
  fundsCheck,
  startLive,
  walletChangeText,
  type ApiFailure,
  type LadderResult,
  type Live,
  type Parsed,
  type Receipt,
  buyStoreText,
  capEdit,
  capFieldText,
  capParsed,
  capRequest,
  initialAmountText,
  isRunning,
  mintFieldError,
  readBuyStore,
  testRungsFrom,
  withTestRungs,
  nextLive,
  parseAmount,
  parseMint,
  parseTip,
  receipt,
  tokensText,
  suggestionKey,
  suggestionOf,
  tipRanges,
} from "@/lib/app-logic";
import { readBalance } from "@/lib/balance-read";
import { type CustomLevels, type LevelTexts, canEditLevels, checkLevels, levelTexts, previewLevels, reconcileLevels, withCustomRungs, youngWhy } from "@/lib/custom-levels";
import { RunRecorder, saveRun } from "@/lib/run-log";
import { DEMO_DURATION_MS, DEMO_STEPS, demoFrameAt } from "@/lib/demo-buy";
import { DEMO_FIELDS, demoEnded, isDemoPath, typedOverDemo } from "@/lib/demo-play";
import { atLeastTokens } from "@/lib/min-tokens";
import { type QuoteRead, type TryOutcome, levelsOpened, referenceStage, tryHeadline, tryOutcome, tryReceipt } from "@/lib/try-demo";
import { type InjectedWallet, type WalletName, connectWallet, findWallet, installedWallets, offWallet } from "@/lib/wallet";
import { buyPageUrl, buyQueryInputs, isMobileBrowser, walletBrowseUrl } from "@/lib/mobile-wallet";
import { SILENT_TIMEOUT_MS, WALLET_KEY, rememberedWallet, silentConnect, silentTarget, walletMemoryText } from "@/lib/wallet-memory";

const noSubscribe = () => () => undefined;

function readWalletMemory(): string | null {
  try {
    return window.localStorage.getItem(WALLET_KEY);
  } catch {
    return null;
  }
}

/** Keeps the connected wallet's name (null forgets it). */
function writeWalletMemory(name: WalletName | null) {
  try {
    if (name) window.localStorage.setItem(WALLET_KEY, walletMemoryText(name));
    else window.localStorage.removeItem(WALLET_KEY);
  } catch {
    /* storage off: nothing to remember */
  }
}

import { ErrorBox } from "../app-parts";
import { NetworkTag } from "../app-shell";
import { BuyCard, type LadderState } from "./buy-card";
import { LadderSteps } from "./ladder-steps";

const B = APP.buy;
const noop = () => undefined;
/** The levels prop when only a "typed levels were dropped" line is to show. */
const EMPTY_LEVELS = {
  editable: false,
  open: false,
  custom: false,
  texts: ["", "", ""] as LevelTexts,
  previewBps: null,
  check: null,
  why: "",
  onEdit: noop,
  onDone: noop,
  onText: noop,
  onPreset: noop,
  onReset: noop,
};
// The amount only: a max slippage is never kept (lib/app-logic.ts readBuyStore), so every visit starts on Auto.
const STORE = "rung-auto:buy:v2";

type ConfigState = { status: "loading" } | { status: "ok"; data: ServiceConfig } | { status: "error"; failure: ApiFailure };

export default function BuyApp() {
  const [config, setConfig] = useState<ConfigState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    getJsonSteady<ServiceConfig>("/api/config", { signal: ctl.signal, timeoutMs: 15_000 })
      .then((r) => setConfig(r.ok ? { status: "ok", data: r.data } : { status: "error", failure: r }))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [attempt]);

  if (config.status === "ok") return <BuyForm config={config.data} />;
  return (
    <CardShell>
      {config.status === "loading" ? (
        <>
          <LadderSteps mode="loading" />
          <p className="ladder-msg" role="status">
            {APP.configLoading}
          </p>
        </>
      ) : (
        <ErrorBox
          failure={config.failure}
          onRetry={() => {
            setConfig({ status: "loading" });
            setAttempt((a) => a + 1);
          }}
        />
      )}
    </CardShell>
  );
}

/** The card's frame while the server's settings load (same size and place as the card, so nothing jumps). */
export function CardShell({ children }: { children: ReactNode }) {
  // The server page has no wallet memory: its button stays blank. In the browser it shows "Buy" for a remembered wallet.
  const memory = useSyncExternalStore(noSubscribe, readWalletMemory, () => undefined);
  const label = memory === undefined ? " " : rememberedWallet(memory) ? B.buyButton : B.card.connectWallet;
  return (
    <section className="swap is-shell" aria-labelledby="buy-h">
      <div className="swap-head">
        <h2 id="buy-h">{B.buyButton}</h2>
        <NetworkTag network={null} />
      </div>
      <div className="swap-box skeleton" aria-hidden="true" />
      <div className="swap-box skeleton tall" aria-hidden="true" />
      <div className="ladder">{children}</div>
      <div className="swap-cta">
        <button type="button" className="btn primary big" disabled>
          {label}
        </button>
      </div>
    </section>
  );
}

// --- the form, the ladder and the buy --------------------------------------------------------------

interface Connected {
  name: WalletName;
  provider: InjectedWallet;
  address: string;
  /** Reconnected silently on load (no "Connected" moment). */
  restored?: boolean;
}

interface Snapshot {
  rungsBps: [number, number, number];
  capBps: number;
  network: ServiceConfig["network"];
}

function readStore(): { amount?: string } {
  try {
    return readBuyStore(window.localStorage.getItem(STORE));
  } catch {
    return {};
  }
}

/** Mounted only in the browser (after GET /api/config), so the remembered inputs can be read on the first render. */
function BuyForm({ config }: { config: ServiceConfig }) {
  const mainnet = config.network === "mainnet";
  const maxAmount = BigInt(config.maxAmountLamports);
  const ranges = tipRanges(config);

  const [remembered] = useState(readStore);
  // `?mint=&amount=` (lib/mobile-wallet.ts): a link from a phone browser into the wallet app's browser keeps what was typed.
  const [fromQuery] = useState(() => buyQueryInputs(window.location.search, maxAmount));
  const [mobile] = useState(() => isMobileBrowser(navigator.userAgent, navigator.maxTouchPoints ?? 0));
  const [mintText, setMintText] = useState(fromQuery.mint ?? "");
  const [amountText, setAmountText] = useState(() => fromQuery.amount ?? initialAmountText(remembered.amount));
  // The cap follows the site's suggestion until the user types one (`capOwn`); a page load always starts on the suggestion.
  const [capText, setCapText] = useState("");
  const [capOwn, setCapOwn] = useState(false);
  /** The suggested max slippage (bps) per token and amount, from the ladder answers' `suggestedCapBps`. */
  const [suggested, setSuggested] = useState<Record<string, number>>({});
  const [jitoText, setJitoText] = useState(config.defaultTipLamports);
  const [relayerText, setRelayerText] = useState(config.relayerTipDefaultLamports);
  // A starting amount the server does not accept (its maximum below 0.01 SOL) shows its message at once.
  const [touched, setTouched] = useState(() => ({ mint: false, amount: parseAmount(fromQuery.amount ?? initialAmountText(remembered.amount), maxAmount).kind === "error" }));

  const [wallet, setWallet] = useState<Connected | null>(null);
  const [walletBusy, setWalletBusy] = useState<WalletName | null>(null);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [available, setAvailable] = useState<WalletName[] | null>(null);
  // A wallet connected on an earlier visit (lib/wallet-memory.ts): reconnected on load with no window, the button held meanwhile.
  const [silentName] = useState(() => silentTarget(rememberedWallet(readWalletMemory()), isDemoPath(window.location.pathname)));
  const [restoring, setRestoring] = useState(silentName !== null);

  const [ladder, setLadder] = useState<LadderState>({ status: "idle" });
  const [refresh, setRefresh] = useState(0);
  // A young curve's levels typed by the user (lib/custom-levels.ts): one token, while its curve is young, never stored.
  const [levels, setLevels] = useState<CustomLevels | null>(null);
  /** The token whose level fields are open (null: closed). */
  const [levelsOpenFor, setLevelsOpenFor] = useState<string | null>(null);
  /** Typed levels were dropped for this token, and why. */
  const [levelsNotice, setLevelsNotice] = useState<{ mint: string; why: "token" | "measured" } | null>(null);

  const [live, setLive] = useState<Live>(IDLE);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  /** The quote the signed buy carries (onMarket), for its "at least" line. */
  const [signedSeen, setSignedSeen] = useState<bigint | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [walletLine, setWalletLine] = useState<string | null>(null);
  const [paid, setPaid] = useState<Receipt | null>(null);
  const [cancelAsked, setCancelAsked] = useState(false);
  const handleRef = useRef<BuyHandle | null>(null);
  /** Cancel pressed for this run (also before the buy's handle exists, while the balance is read). */
  const cancelAskedRef = useRef(false);

  // "Try the demo" (lib/try-demo.ts): the visitor's own token and amount, priced live, no wallet, nothing sent. It uses
  // the card's own live state (live, snapshot, logs) as a real buy does; a wallet is never connected while it is on.
  const [trying, setTrying] = useState(false);
  const [tryEnd, setTryEnd] = useState<{ o: TryOutcome; amountLamports: bigint; rungsBps: readonly number[] } | null>(null);
  const tryCtl = useRef<AbortController | null>(null);
  const focusMint = () => setTimeout(() => document.getElementById("mint")?.focus(), 0);
  const resetLive = () => {
    tryCtl.current?.abort();
    tryCtl.current = null;
    setLive(IDLE);
    setSnapshot(null);
    setSignedSeen(null);
    setLogs([]);
    setTryEnd(null);
  };
  const exitTry = () => {
    if (tryCtl.current || trying) resetLive();
    setTrying(false);
  };

  // "Watch a real buy" (lib/demo-buy.ts): a replay on this card, no wallet, nothing sent. `run` counts the plays;
  // /demo starts one at once. The replay only changes what the card is given; the form's own state stays as it was.
  const [demoRun, setDemoRun] = useState<number | null>(() => (isDemoPath(window.location.pathname) ? 1 : null));
  const [demoMs, setDemoMs] = useState(0);
  useEffect(() => {
    if (demoRun === null) return;
    const marks = [...DEMO_STEPS.map((s) => s.fromMs), DEMO_DURATION_MS].filter((ms) => ms > 0);
    const timers = marks.map((ms) => setTimeout(() => setDemoMs(ms), ms));
    return () => timers.forEach(clearTimeout);
  }, [demoRun]);
  const startDemo = () => {
    exitTry();
    setDemoMs(0);
    setDemoRun((n) => (n ?? 0) + 1);
  };
  const stopDemo = () => setDemoRun(null);
  const frame = demoRun !== null ? demoFrameAt(demoMs) : null;

  const mint = parseMint(mintText);
  const amount = parseAmount(amountText, maxAmount);
  const cap: Parsed<number> = capParsed(capOwn, capText);
  const userCapBps = cap.kind === "ok" ? cap.value : null;
  const jito = parseTip(jitoText, ranges.jito.min, ranges.jito.max);
  const relayer = parseTip(relayerText, ranges.relayer.min, ranges.relayer.max);
  const sKey = mint.kind === "ok" && amount.kind === "ok" ? suggestionKey(mint.value, amount.value) : null;
  const suggestedBps = sKey ? suggested[sKey] : undefined;
  const request = sKey ? capRequest(capOwn, userCapBps) : null;
  // "auto": no `cap` parameter (the server applies its suggestion).
  const key = sKey && request ? `${sKey}|${request.cap ?? "auto"}` : null;

  // Which wallets the browser has (extensions inject after the page starts, so look again shortly after).
  useEffect(() => {
    const look = () => setAvailable(installedWallets());
    const t1 = setTimeout(look, 0);
    const t2 = setTimeout(look, 800);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  // Remember the amount (not the max slippage).
  useEffect(() => {
    try {
      window.localStorage.setItem(STORE, buyStoreText(amountText));
    } catch {
      /* storage off: nothing to remember */
    }
  }, [amountText]);

  // The silent reconnect: wait briefly for the extension to inject, then ask with onlyIfTrusted, all within the time box.
  useEffect(() => {
    if (!silentName) return;
    let stop = false;
    const t0 = Date.now();
    (async () => {
      await null; // a dev double run of this effect asks the wallet once
      if (stop) return;
      let p = findWallet(silentName);
      while (!p && !stop && Date.now() - t0 < 800) {
        await new Promise((r) => setTimeout(r, 100));
        p = findWallet(silentName);
      }
      if (stop) return;
      const r = p ? await silentConnect(p, Math.max(300, SILENT_TIMEOUT_MS - (Date.now() - t0))) : null;
      if (stop) return;
      if (p && r?.kind === "ok") setWallet((w) => w ?? { name: silentName, provider: p, address: r.address, restored: true });
      else if (r) writeWalletMemory(null);
      setRestoring(false);
    })();
    return () => {
      stop = true;
    };
  }, [silentName]);

  // The wallet's own account switch and disconnect.
  useEffect(() => {
    if (!wallet) return;
    const p = wallet.provider;
    const onAccount = (...args: unknown[]) => {
      const next = args[0] as { toString(): string } | null | undefined;
      if (next) setWallet((w) => (w ? { ...w, address: next.toString() } : w));
      else setWallet(null);
    };
    const onDisconnect = () => setWallet(null);
    p.on?.("accountChanged", onAccount);
    p.on?.("disconnect", onDisconnect);
    return () => {
      offWallet(p, "accountChanged", onAccount);
      offWallet(p, "disconnect", onDisconnect);
    };
  }, [wallet]);

  // The ladder for the current token, amount and cap (debounced; the previous request is dropped).
  useEffect(() => {
    if (!key) return;
    const ctl = new AbortController();
    const [m, a, c] = key.split("|");
    const t = setTimeout(() => {
      setLadder((prev) => ({ status: "loading", key, previous: prev.status === "ok" ? prev.data : prev.status === "loading" ? prev.previous : undefined }));
      getJsonSteady<LadderResult>(`/api/ladder?mint=${encodeURIComponent(m)}&amount=${a}${c === "auto" ? "" : `&cap=${c}`}`, { signal: ctl.signal })
        .then((r) => {
          const sug = r.ok ? suggestionOf(r.data, c !== "auto") : undefined;
          if (sug !== undefined) setSuggested((s) => ({ ...s, [suggestionKey(m, a)]: sug }));
          // Local development only: levels typed into the address bar replace the measured ones (see testRungsFrom).
          const test = r.ok ? testRungsFrom(window.location.search, process.env.NODE_ENV !== "production") : null;
          setLadder(r.ok ? { status: "ok", key, data: test ? withTestRungs(r.data, test) : r.data, at: Date.now() } : { status: "error", key, failure: r });
        })
        .catch(() => undefined);
    }, 450);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [key, refresh]);

  const connect = async (name: WalletName) => {
    const p = findWallet(name);
    if (!p) {
      setWalletMsg(B.noWallet);
      return;
    }
    setWalletBusy(name);
    setWalletMsg(null);
    try {
      const address = await connectWallet(p);
      setWallet({ name, provider: p, address });
      writeWalletMemory(name);
    } catch (e) {
      setWalletMsg(`${B.walletRefused}${e instanceof Error && e.message ? ` (${e.message})` : ""}`);
    } finally {
      setWalletBusy(null);
    }
  };

  const disconnect = async () => {
    const w = wallet;
    setWallet(null);
    writeWalletMemory(null);
    try {
      await w?.provider.disconnect?.();
    } catch {
      /* already gone */
    }
  };

  const answer = ladder.status === "ok" && ladder.key === key ? ladder.data : null;

  // Typed levels: dropped when the token changes or this token's answer is measured now (its curve passed 10 minutes).
  const mintNow = mint.kind === "ok" ? mint.value : null;
  const kept = reconcileLevels(levels, { mint: mintNow, kind: answer?.kind });
  if (kept.custom !== levels) {
    setLevels(kept.custom);
    setLevelsOpenFor(null);
    if (kept.dropped && mintNow) setLevelsNotice({ mint: mintNow, why: kept.dropped });
  }
  // The answer on the card (a new one may be loading): the suggestion the fields start from, and the max slippage they are held to.
  const shown = ladder.status === "ok" ? ladder.data : ladder.status === "loading" ? ladder.previous : undefined;
  const levelsEditable = Boolean(key && shown && mintNow !== null && shown.mint === mintNow && canEditLevels(shown));
  const custom = levelsEditable && kept.custom && kept.custom.mint === mintNow ? kept.custom : null;
  const levelsCheck = custom && shown ? checkLevels(custom.texts, shown.capBps) : null;
  const customRungs = levelsCheck?.ok ? levelsCheck.rungsBps : null;
  const levelsBad = Boolean(levelsCheck && !levelsCheck.ok);
  // What the card shows and the buy signs: the typed levels in place of the fixed ones once they pass every rule.
  const withLevels = (d: LadderResult) => (customRungs && d.mint === mintNow ? withCustomRungs(d, customRungs) : d);
  const ready = answer ? withLevels(answer) : null;
  const cardLadder: LadderState =
    ladder.status === "ok" ? { ...ladder, data: withLevels(ladder.data) } : ladder.status === "loading" && ladder.previous ? { ...ladder, previous: withLevels(ladder.previous) } : ladder;

  const running = isRunning(live);
  const tipsOk = !mainnet || (jito.kind === "ok" && relayer.kind === "ok");
  const canBuy = Boolean(wallet && ready && tipsOk && !running && !levelsBad && (!mainnet || config.buyEnabled));

  const levelsFor = (m: string): LevelTexts => (custom ? custom.texts : levelTexts(shown && shown.mint === m ? shown.rungsBps : [0, 0, 0]));
  const levelsProps =
    levelsEditable && shown && mintNow
      ? {
          editable: true,
          open: levelsOpenFor === mintNow,
          custom: custom !== null,
          texts: levelsFor(mintNow),
          previewBps: custom ? previewLevels(custom.texts, shown.rungsBps) : null,
          check: levelsCheck,
          why: youngWhy(shown.age?.seconds),
          notice: null as string | null,
          onEdit: () => {
            setLevelsOpenFor(mintNow);
            setLevelsNotice(null);
          },
          onDone: () => setLevelsOpenFor(null),
          onText: (i: number, v: string) => {
            const next = [...levelsFor(mintNow)] as LevelTexts;
            next[i] = v;
            setLevels({ mint: mintNow, texts: next });
          },
          onPreset: (t: LevelTexts) => setLevels({ mint: mintNow, texts: [...t] as LevelTexts }),
          onReset: () => setLevels(null),
        }
      : null;
  // "New token" only where the fixed levels show again; a measured new token needs no word about them.
  const notice =
    levelsNotice && levelsNotice.mint === mintNow ? (levelsNotice.why === "measured" ? B.levels.droppedMeasured : levelsEditable ? B.levels.droppedToken : null) : null;
  const levelsCard = levelsProps ? { ...levelsProps, notice } : notice ? { ...EMPTY_LEVELS, notice } : null;

  const startBuy = async () => {
    if (!wallet || !ready) return;
    const L = ready;
    const amountLamports = BigInt(L.amountLamports);
    const tipLamports = mainnet && jito.kind === "ok" ? jito.value : undefined;
    const relayerTipLamports = mainnet && relayer.kind === "ok" ? relayer.value : undefined;
    setLevelsOpenFor(null);
    setSnapshot({ rungsBps: L.rungsBps, capBps: L.capBps, network: config.network });
    setSignedSeen(null);
    setLive({ phase: "building", open: 0 });
    setLogs([]);
    setWalletLine(null);
    setPaid(null);
    setCancelAsked(false);
    cancelAskedRef.current = false;
    const address = wallet.address;
    let seenTokens: bigint | null = L.quote.expectedTokens === null ? null : BigInt(L.quote.expectedTokens);
    // This run's record in the browser's history (lib/run-log.ts): the wallet's name, never its address.
    const run = new RunRecorder({ mint: L.mint, amountLamports, rungsBps: L.rungsBps, capBps: L.capBps, network: config.network, wallet: wallet.name, address });
    const onState = (s: BuyState) => {
      run.state(s);
      setLive((prev) => nextLive(prev, s));
    };
    try {
      // retried (lib/balance-read.ts): one failed read would leave the receipt without its total
      const before = await readBalance(() => getBalance(address));
      // Too little SOL for the amount, tip and fee: stopped here, before the wallet opens.
      const funds = fundsCheck({ balance: before, amount: amountLamports, tip: tipLamports });
      if (funds.kind === "short") {
        run.end(null, "not-bought", funds.message);
        setLive(startLive(funds));
        return;
      }
      setLive((prev) => ({ ...startLive(funds), cancelAsked: prev.cancelAsked }));
      const [{ buy, formatEntry }, { PublicKey }] = await Promise.all([import("@rung/client/web"), import("@rung/client")]);
      const handle = buy(
        {
          baseUrl: window.location.origin,
          wallet: { provider: wallet.provider, publicKey: new PublicKey(address) },
          mint: L.mint,
          amountLamports,
          rungsBps: L.rungsBps,
          capBps: L.capBps,
          tipLamports,
          relayerTipLamports,
          config,
        },
        {
          // A refused wallet transaction's message is kept too (rung-auto:last-refused:v1, by saveRun), to read what the wallet changed.
          onState,
          onLog: (e) => {
            const line = formatEntry(e);
            run.log(e, line);
            setLogs((prev) => [...prev, line]);
          },
          onWalletChange: (r: SignReport) => setWalletLine(walletChangeText(r)),
          onMarket: (m) => {
            seenTokens = m.seen.expectedTokens;
            run.market(m.seen);
            setSignedSeen(m.seen.expectedTokens);
          },
        },
      );
      handleRef.current = handle;
      // A Cancel pressed while the balance was read: the buy stops before the wallet is asked.
      if (cancelAskedRef.current) handle.cancel();
      const result = await handle.result.catch(() => null);
      handleRef.current = null;
      if (!result) return; // the state is already "not bought" with the reason
      // a value still equal to the one before the buy is read again: the RPC may not have seen the buy yet
      const after = result.outcome === "filled" ? await readBalance(() => getBalance(address), { changedFrom: before }) : null;
      setPaid(
        receipt({
          result,
          amountLamports,
          seenExpectedTokens: seenTokens,
          rungsBps: L.rungsBps,
          network: config.network,
          tipLamports,
          balanceBefore: before,
          balanceAfter: after,
        }),
      );
    } catch (e) {
      handleRef.current = null;
      onState({ state: "not-bought", reason: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      try {
        saveRun(window.localStorage, run.record);
      } catch {
        // No storage in this browser: nothing to keep.
      }
    }
  };

  const cancel = () => {
    handleRef.current?.cancel();
    cancelAskedRef.current = true;
    setCancelAsked(true);
    setLive(askCancel);
  };

  const startTry = () => {
    stopDemo();
    resetLive();
    setTrying(true);
    if (mintText.trim() !== "") return;
    focusMint();
    // One click: an empty field is filled with a token that is trading now (GET /api/active), unless the visitor typed meanwhile.
    void getJson<{ token: { mint: string } | null }>("/api/active", { timeoutMs: 8_000 })
      .then((r) => {
        const mint = r.ok ? r.data.token?.mint : undefined;
        if (mint) setMintText((now) => (now.trim() === "" ? mint : now));
      })
      .catch(() => undefined);
  };

  const tryAnother = () => {
    resetLive();
    setMintText("");
    setTouched((t) => ({ ...t, mint: false }));
    focusMint();
  };

  // The demo buy: three live price reads (the ladder's quote) about 2 s and 1.5 s apart, compared as the program does.
  const startTryBuy = async () => {
    if (!ready) return;
    const L = ready;
    tryCtl.current?.abort();
    const ctl = new AbortController();
    tryCtl.current = ctl;
    const amountLamports = BigInt(L.amountLamports);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, Math.max(0, ms)));
    const url = `/api/ladder?mint=${encodeURIComponent(L.mint)}&amount=${L.amountLamports}&cap=${L.capBps}`;
    const read = async (): Promise<QuoteRead> => {
      const r = await getJsonSteady<LadderResult>(url, { signal: ctl.signal, timeoutMs: 15_000 }).catch(() => null);
      return r && r.ok ? r.data.quote : null;
    };
    const log = (line: string) => setLogs((prev) => [...prev, `${new Date().toISOString().slice(11, 19)} ${line}`]);
    const end = (o: TryOutcome) => {
      if (ctl.signal.aborted) return;
      tryCtl.current = null;
      setTryEnd({ o, amountLamports, rungsBps: L.rungsBps });
      setLive((prev) =>
        o.kind === "filled" ? { ...prev, phase: "filled", filledLevel: o.level } : { ...prev, phase: "not-bought", error: o.kind === "error", reason: undefined },
      );
    };
    const T = B.tryDemo;

    setLevelsOpenFor(null);
    setSnapshot({ rungsBps: L.rungsBps, capBps: L.capBps, network: config.network });
    setSignedSeen(null);
    setTryEnd(null);
    setLogs([]);
    setLive({ phase: "wallet", open: 0 });

    // 1. the price seen: read at the press, while the demo wallet "approves"
    const shownFrom = Date.now();
    const seen = await read();
    const seenAt = Date.now();
    if (ctl.signal.aborted) return;
    const seenTokens = seen?.expectedTokens ?? null;
    if (seenTokens === null) return end({ kind: "error", stage: "seen" });
    setSignedSeen(BigInt(seenTokens));
    log(T.logSeen(tokensText(seenTokens)));
    await wait(reduce ? 0 : 900 - (Date.now() - shownFrom));
    if (ctl.signal.aborted) return;
    setLive({ phase: "sending", open: 1 });

    // 2. about 2 s after the price seen: the reference
    await wait(2_000 - (Date.now() - seenAt));
    const reference = await read();
    if (ctl.signal.aborted) return;
    if (reference?.expectedTokens) log(T.logReference(tokensText(reference.expectedTokens)));
    const early = referenceStage({ amountLamports, rungsBps: L.rungsBps, capBps: L.capBps, seen, reference });
    if (early) return end(early);

    // 3. about 1.5 s later: the landing price
    const referenceAt = Date.now();
    await wait(1_500 - (Date.now() - referenceAt));
    const fill = await read();
    if (ctl.signal.aborted) return;
    if (fill?.expectedTokens) log(T.logFill(tokensText(fill.expectedTokens)));
    const o = tryOutcome({ amountLamports, rungsBps: L.rungsBps, capBps: L.capBps, seen, reference, fill });
    // the levels open one after the other, as in a real buy (at once when motion is reduced)
    for (let n = 2; n <= levelsOpened(o); n++) {
      if (!reduce) await wait(650);
      if (ctl.signal.aborted) return;
      setLive((prev) => ({ ...prev, phase: "sending", open: n }));
    }
    if (!reduce && levelsOpened(o) > 1) await wait(650);
    end(o);
  };

  const tryOn = trying && !wallet;
  const holding = restoring && !wallet;
  // A phone browser with no wallet in it: links that open this page, with the token and amount, in the wallet app.
  const walletLinks = (() => {
    if (!mobile || available === null || available.length > 0) return null;
    const { origin, pathname } = window.location;
    const page = buyPageUrl(origin, pathname, mintText, amountText);
    return { phantom: walletBrowseUrl("phantom", page, origin), solflare: walletBrowseUrl("solflare", page, origin) };
  })();
  const buyNote = tryOn
    ? !ready
      ? B.needLadder
      : levelsBad
        ? B.levels.fixFirst
        : null
    : holding
      ? null
      : !wallet
        ? B.connectFirst
        : mainnet && !config.buyEnabled
          ? B.buyDisabled
          : !ready
            ? B.needLadder
            : levelsBad
              ? B.levels.fixFirst
              : null;
  const tryProps = tryOn
    ? {
        tryDemo: {
          end: tryEnd ? { headline: tryHeadline(tryEnd.o), receipt: tryReceipt(tryEnd.o, tryEnd.amountLamports, tryEnd.rungsBps), failed: tryEnd.o.kind === "error" } : null,
          onExit: exitTry,
          onAnother: tryAnother,
        },
        canBuy: Boolean(ready && !running && !levelsBad && mainnet),
        onBuy: startTryBuy,
      }
    : null;
  const mintError = mintFieldError(mintText);
  const amountError = touched.amount && amount.kind === "error" ? amount.message : null;

  // While the replay shows, the card is given its frame; a key in a field or Connect ends it (the card calls onDemoStop).
  const replay = frame
    ? {
        network: "mainnet" as const,
        mintText: DEMO_FIELDS.mint,
        onMintText: (v: string) => {
          stopDemo();
          setMintText(typedOverDemo(v, DEMO_FIELDS.mint));
        },
        mintError: null,
        amountText: DEMO_FIELDS.amount,
        onAmountText: (v: string) => {
          stopDemo();
          setAmountText(v);
        },
        amountError: null,
        hasInputs: true,
        live: frame.live,
        liveRungs: frame.liveRungs,
        signedAtLeast: frame.signedAtLeast,
        walletLine: null,
        receipt: frame.receipt,
        logs: frame.logs,
        cancelAsked: false,
        canBuy: false,
        buyNote: null,
        demo: { step: frame.step, ended: demoEnded(frame.step), run: demoRun ?? 0 },
      }
    : null;

  return (
    <BuyCard
      network={config.network}
      buyEnabled={config.buyEnabled}
      maxAmountLamports={maxAmount}
      mintText={mintText}
      onMintText={setMintText}
      onMintBlur={() => setTouched((t) => ({ ...t, mint: true }))}
      mintError={mintError}
      amountText={amountText}
      onAmountText={setAmountText}
      onAmountBlur={() => setTouched((t) => ({ ...t, amount: true }))}
      amountError={amountError}
      wallet={wallet ? { name: wallet.name, address: wallet.address, restored: wallet.restored } : null}
      walletRestoring={holding}
      walletLinks={walletLinks}
      walletBusy={walletBusy}
      walletMsg={walletMsg}
      available={available}
      onConnect={connect}
      onDisconnect={disconnect}
      detectWallets={installedWallets}
      onDetected={setAvailable}
      hasInputs={sKey !== null}
      ladder={key ? cardLadder : { status: "idle" }}
      levels={levelsCard}
      onRefresh={() => setRefresh((n) => n + 1)}
      cap={{
        own: capOwn,
        fieldText: capFieldText(capOwn, capText, suggestedBps),
        parsed: cap,
        suggestedBps,
        onText: (v) => {
          // Also an emptied field stays the user's: the suggestion comes back only with "Reset to suggested".
          const next = capEdit(v);
          setCapText(next.text);
          setCapOwn(next.own);
        },
        onReset: () => {
          setCapOwn(false);
          setCapText("");
        },
      }}
      tips={{ jitoText, relayerText, onJito: setJitoText, onRelayer: setRelayerText, jito, relayer }}
      live={live}
      liveRungs={snapshot?.rungsBps ?? null}
      signedAtLeast={snapshot && signedSeen !== null ? atLeastTokens(signedSeen, snapshot.capBps) : null}
      walletLine={walletLine}
      receipt={paid}
      logs={logs}
      cancelAsked={cancelAsked}
      canBuy={canBuy}
      buyNote={buyNote}
      onBuy={startBuy}
      onCancel={cancel}
      onDemo={running || wallet ? undefined : startDemo}
      onDemoStop={() => {
        stopDemo();
        exitTry();
      }}
      onTry={running || wallet || !mainnet ? undefined : startTry}
      {...tryProps}
      {...replay}
    />
  );
}
