"use client";

// /buy: connect a browser wallet, paste a token, see its ladder (GET /api/ladder), sign once, watch
// the levels and read the receipt. The buy itself is the client library's `buy()`
// (@rung/client/web), loaded when the user presses Buy.

import { useEffect, useRef, useState, type ReactNode } from "react";

import type { BuyHandle, ServiceConfig, SignReport } from "@rung/client/web";

import { getBalance, getJson } from "@/lib/app-api";
import { APP } from "@/lib/app-copy";
import {
  IDLE,
  type ApiFailure,
  type LadderResult,
  type Live,
  type Parsed,
  type Receipt,
  barHeights,
  capFieldText,
  capNotes,
  capRequest,
  dataLine,
  isDone,
  isRunning,
  kindSentence,
  testRungsFrom,
  withTestRungs,
  nextLive,
  paidLine,
  parseAmount,
  parseCapPercent,
  parseMint,
  parseTip,
  pctText,
  receipt,
  rungSourceText,
  levelOpenedLine,
  solText,
  splitWarnings,
  statusText,
  suggestionKey,
  suggestionOf,
  stepStates,
  tipRanges,
  tokensText,
  utcClock,
  venueText,
} from "@/lib/app-logic";
import { type InjectedWallet, type WalletName, WALLET_LABEL, connectWallet, findWallet, installedWallets, offWallet, shortAddress } from "@/lib/wallet";

import { ErrorBox, Field, MintInput } from "../app-parts";
import { AppHead, DataBy, NetworkTag } from "../app-shell";

const B = APP.buy;
// v2: the cap is kept only when the user chose it (else the page follows the suggested cap).
const STORE = "rung-auto:buy:v2";

type ConfigState = { status: "loading" } | { status: "ok"; data: ServiceConfig } | { status: "error"; failure: ApiFailure };

export default function BuyApp() {
  const [config, setConfig] = useState<ConfigState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    getJson<ServiceConfig>("/api/config", { signal: ctl.signal, timeoutMs: 15_000 })
      .then((r) => setConfig(r.ok ? { status: "ok", data: r.data } : { status: "error", failure: r }))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [attempt]);

  const network = config.status === "ok" ? config.data.network : null;
  return (
    <>
      <AppHead>
        <NetworkTag network={network} />
      </AppHead>
      {config.status === "loading" && (
        <p className="tool-note" role="status">
          {APP.configLoading}
        </p>
      )}
      {config.status === "error" && (
        <ErrorBox
          failure={config.failure}
          onRetry={() => {
            setConfig({ status: "loading" });
            setAttempt((a) => a + 1);
          }}
        />
      )}
      {config.status === "ok" && <BuyForm config={config.data} />}
    </>
  );
}

// --- the form, the ladder and the buy --------------------------------------------------------------

interface Connected {
  name: WalletName;
  provider: InjectedWallet;
  address: string;
}

type LadderState =
  | { status: "idle" }
  | { status: "loading"; key: string; previous?: LadderResult }
  | { status: "ok"; key: string; data: LadderResult; at: number }
  | { status: "error"; key: string; failure: ApiFailure };

interface Snapshot {
  rungsBps: [number, number, number];
  network: ServiceConfig["network"];
}

function readStore(): { amount?: string; cap?: string | null } {
  try {
    return JSON.parse(window.localStorage.getItem(STORE) ?? "{}") as { amount?: string; cap?: string | null };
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
  const [mintText, setMintText] = useState("");
  const [amountText, setAmountText] = useState(remembered.amount ?? "");
  // The cap follows the site's suggestion until the user types one (`capOwn`).
  const [capText, setCapText] = useState(remembered.cap ?? "");
  const [capOwn, setCapOwn] = useState(Boolean(remembered.cap));
  /** The suggested max slippage (bps) per token and amount, from the ladder answers' `suggestedCapBps`. */
  const [suggested, setSuggested] = useState<Record<string, number>>({});
  const [jitoText, setJitoText] = useState(config.defaultTipLamports);
  const [relayerText, setRelayerText] = useState(config.relayerTipDefaultLamports);
  const [touched, setTouched] = useState({ mint: false, amount: false });

  const [wallet, setWallet] = useState<Connected | null>(null);
  const [walletBusy, setWalletBusy] = useState<WalletName | null>(null);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [available, setAvailable] = useState<WalletName[] | null>(null);

  const [ladder, setLadder] = useState<LadderState>({ status: "idle" });
  const [refresh, setRefresh] = useState(0);

  const [live, setLive] = useState<Live>(IDLE);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [walletLine, setWalletLine] = useState<string | null>(null);
  const [paid, setPaid] = useState<Receipt | null>(null);
  const [cancelAsked, setCancelAsked] = useState(false);
  const handleRef = useRef<BuyHandle | null>(null);

  const mint = parseMint(mintText);
  const amount = parseAmount(amountText, maxAmount);
  const cap: Parsed<number> = capOwn ? parseCapPercent(capText) : { kind: "empty" };
  const userCapBps = cap.kind === "ok" ? cap.value : null;
  const jito = parseTip(jitoText, ranges.jito.min, ranges.jito.max);
  const relayer = parseTip(relayerText, ranges.relayer.min, ranges.relayer.max);
  const sKey = mint.kind === "ok" && amount.kind === "ok" ? suggestionKey(mint.value, amount.value) : null;
  const suggestedBps = sKey ? suggested[sKey] : undefined;
  const request = sKey ? capRequest(capOwn, userCapBps) : null;
  // "auto": no `cap` parameter (the server applies its suggestion).
  const key = sKey && request ? `${sKey}|${request.cap ?? "auto"}` : null;
  const notes = capNotes(capOwn, userCapBps, suggestedBps);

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

  // Remember the amount and the cap.
  useEffect(() => {
    try {
      window.localStorage.setItem(STORE, JSON.stringify({ amount: amountText, cap: capOwn ? capText : null }));
    } catch {
      /* storage off: nothing to remember */
    }
  }, [amountText, capText, capOwn]);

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
      getJson<LadderResult>(`/api/ladder?mint=${encodeURIComponent(m)}&amount=${a}${c === "auto" ? "" : `&cap=${c}`}`, { signal: ctl.signal })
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
    } catch (e) {
      setWalletMsg(`${B.walletRefused}${e instanceof Error && e.message ? ` (${e.message})` : ""}`);
    } finally {
      setWalletBusy(null);
    }
  };

  const disconnect = async () => {
    const w = wallet;
    setWallet(null);
    try {
      await w?.provider.disconnect?.();
    } catch {
      /* already gone */
    }
  };

  const ready = ladder.status === "ok" && ladder.key === key ? ladder.data : null;
  const running = isRunning(live);
  const tipsOk = !mainnet || (jito.kind === "ok" && relayer.kind === "ok");
  const canBuy = Boolean(wallet && ready && tipsOk && !running && (!mainnet || config.buyEnabled));

  const startBuy = async () => {
    if (!wallet || !ready) return;
    const L = ready;
    const amountLamports = BigInt(L.amountLamports);
    const tipLamports = mainnet && jito.kind === "ok" ? jito.value : undefined;
    const relayerTipLamports = mainnet && relayer.kind === "ok" ? relayer.value : undefined;
    setSnapshot({ rungsBps: L.rungsBps, network: config.network });
    setLive({ phase: "building", open: 0 });
    setLogs([]);
    setWalletLine(null);
    setPaid(null);
    setCancelAsked(false);
    const address = wallet.address;
    let seenTokens: bigint | null = L.quote.expectedTokens === null ? null : BigInt(L.quote.expectedTokens);
    try {
      const before = await getBalance(address);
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
          onState: (s) => setLive((prev) => nextLive(prev, s)),
          onLog: (e) => setLogs((prev) => [...prev, formatEntry(e)]),
          onWalletChange: (r: SignReport) => setWalletLine(walletChangeText(r)),
          onMarket: (m) => {
            seenTokens = m.seen.expectedTokens;
          },
        },
      );
      handleRef.current = handle;
      const result = await handle.result.catch(() => null);
      handleRef.current = null;
      if (!result) return; // the state is already "not bought" with the reason
      const after = result.outcome === "filled" ? await getBalance(address) : null;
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
      setLive((prev) => ({ ...prev, phase: "not-bought", error: true, reason: e instanceof Error ? e.message : String(e) }));
    }
  };

  const cancel = () => {
    handleRef.current?.cancel();
    setCancelAsked(true);
  };

  const buyNote = !wallet ? B.connectFirst : mainnet && !config.buyEnabled ? B.buyDisabled : !ready ? B.needLadder : null;
  const mintError = touched.mint && mint.kind === "error" ? mint.message : null;
  const amountError = touched.amount && amount.kind === "error" ? amount.message : null;

  return (
    <div className="buy-grid">
      <section className="card form-card">
        <div className="field" role="group" aria-labelledby="wallet-h">
          <h2 id="wallet-h" className="field-label">
            {B.walletHeading}
          </h2>
          {wallet ? (
            <div className="wallet-row">
              <span>
                {B.connectedAs} {WALLET_LABEL[wallet.name]} <span className="mono">{shortAddress(wallet.address)}</span>
              </span>
              <button type="button" className="link-btn" onClick={disconnect} disabled={running}>
                {B.disconnect}
              </button>
            </div>
          ) : (
            <div className="wallet-row">
              {(["phantom", "solflare"] as const).map((n) => (
                <button key={n} type="button" className="btn" onClick={() => connect(n)} disabled={walletBusy !== null}>
                  {walletBusy === n ? B.connecting : n === "phantom" ? B.connectPhantom : B.connectSolflare}
                </button>
              ))}
            </div>
          )}
          {!wallet && available !== null && available.length === 0 && <p className="field-help">{B.noWallet}</p>}
          {walletMsg && (
            <p className="field-help" role="alert">
              {walletMsg}
            </p>
          )}
          {wallet && !mainnet && <p className="field-help">{B.walletNetworkHint("devnet")}</p>}
        </div>

        <Field label={APP.tokenLabel} id="mint" error={mintError} help={APP.tokenHelp}>
          <MintInput
            id="mint"
            value={mintText}
            onChange={setMintText}
            onBlur={() => setTouched((t) => ({ ...t, mint: true }))}
            invalid={Boolean(mintError)}
            disabled={running}
          />
        </Field>

        <div className="two">
          <Field label={B.amountLabel} id="amount" error={amountError} help={mainnet ? `${B.realSolNote} ${B.amountMax(solText(maxAmount))}` : B.amountMax(solText(maxAmount))}>
            <input
              id="amount"
              className="input num"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.01"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, amount: true }))}
              aria-invalid={Boolean(amountError)}
              aria-describedby="amount-help"
              disabled={running}
            />
          </Field>
          <Field label={B.capLabel} id="cap" error={cap.kind === "error" ? cap.message : null} help={B.capHelp}>
            <div className="suffix">
              <input
                id="cap"
                className="input num"
                inputMode="decimal"
                autoComplete="off"
                value={capFieldText(capOwn, capText, suggestedBps)}
                onChange={(e) => {
                  setCapText(e.target.value);
                  setCapOwn(e.target.value.trim() !== "");
                }}
                aria-invalid={cap.kind === "error"}
                aria-describedby={notes.warning ? "cap-help cap-warn" : "cap-help"}
                disabled={running}
              />
              <span aria-hidden="true">%</span>
            </div>
            {notes.suggested && (
              <p className="cap-suggest">
                <span>
                  {notes.suggested}
                  {notes.why && <span className="cap-why"> {notes.why}</span>}
                </span>
                {notes.useSuggested && (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setCapOwn(false);
                      setCapText("");
                    }}
                    disabled={running}
                  >
                    {B.useSuggested}
                  </button>
                )}
              </p>
            )}
            {notes.warning && (
              <p id="cap-warn" className="field-warn">
                {notes.warning}
              </p>
            )}
          </Field>
        </div>

        <details className="fold slim">
          <summary>{B.advanced}</summary>
          <div className="fold-body">
            {!mainnet && <p className="field-help">{B.tipsDevnet}</p>}
            <div className="two">
              <TipField id="jito" label={B.jitoTip} help={B.jitoTipHelp} value={jitoText} onChange={setJitoText} parsed={jito} disabled={!mainnet || running} />
              <TipField id="relayer" label={B.relayerTip} help={B.relayerTipHelp} value={relayerText} onChange={setRelayerText} parsed={relayer} disabled={!mainnet || running} />
            </div>
          </div>
        </details>
      </section>

      <LadderCard
        state={key ? ladder : { status: "idle" }}
        live={live}
        liveRungs={snapshot?.rungsBps ?? null}
        onRefresh={() => setRefresh((n) => n + 1)}
        busy={running}
      />

      <section className="card action-card" aria-labelledby="action-h">
        <h2 id="action-h" className="sr-only">
          {B.buyButton}
        </h2>
        <div className="buy-row">
          <button type="button" className="btn primary buy-btn" onClick={startBuy} disabled={!canBuy} aria-describedby="buy-hint">
            {B.buyButton}
          </button>
        </div>
        <p id="buy-hint" className="field-help">
          {buyNote ?? B.buyHint}
        </p>
        {running && (
          <div className="cancel-row">
            <button type="button" className="btn" onClick={cancel} disabled={cancelAsked} aria-describedby="cancel-note">
              {B.cancel}
            </button>
            <p id="cancel-note" className="field-help">
              {B.cancelNote}
            </p>
          </div>
        )}

        {live.phase !== "idle" && snapshot && (
          <LiveStatus live={live} rungsBps={snapshot.rungsBps} walletLine={walletLine} receiptData={paid} network={snapshot.network} />
        )}

        <ul className="facts">
          {B.facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>

        {live.phase !== "idle" && (
          <details className="fold slim">
            <summary>{B.logHeading}</summary>
            <div className="fold-body">
              {logs.length === 0 ? <p className="field-help">{B.logEmpty}</p> : <pre className="log">{logs.join("\n")}</pre>}
            </div>
          </details>
        )}
      </section>
    </div>
  );
}

function walletChangeText(r: SignReport): string {
  const v = r.verdict;
  if (!v.accepted) return B.walletChangeRefused(v.reason);
  if (v.changed) return B.walletChanged(solText(v.priorityFeeLamportsBefore), solText(v.priorityFeeLamportsAfter));
  return "";
}

function TipField(p: { id: string; label: string; help: string; value: string; onChange: (v: string) => void; parsed: Parsed<bigint>; disabled: boolean }) {
  const error = !p.disabled && p.parsed.kind === "error" ? p.parsed.message : null;
  return (
    <Field label={p.label} id={p.id} error={error} help={p.help}>
      <input
        id={p.id}
        className="input num"
        inputMode="numeric"
        autoComplete="off"
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={`${p.id}-help`}
        disabled={p.disabled}
      />
    </Field>
  );
}

// --- the ladder card ---------------------------------------------------------------------------------

function LadderCard(p: { state: LadderState; live: Live; liveRungs: [number, number, number] | null; onRefresh: () => void; busy: boolean }) {
  const s = p.state;
  const data = s.status === "ok" ? s.data : s.status === "loading" ? s.previous : undefined;
  return (
    <section className="card ladder-card" aria-labelledby="ladder-h" aria-busy={s.status === "loading"}>
      <div className="card-head">
        <h2 id="ladder-h">{B.ladderHeading}</h2>
        {s.status === "ok" && (
          <button type="button" className="link-btn" onClick={p.onRefresh} disabled={p.busy}>
            {B.ladderRefresh}
          </button>
        )}
      </div>

      <p className="ladder-intro">{B.ladderIntro}</p>
      {s.status === "idle" && <p className="tool-note">{B.ladderEmpty}</p>}
      {s.status === "loading" && (
        <p className="tool-note" role="status">
          {B.ladderLoading}
        </p>
      )}
      {s.status === "error" && <ErrorBox failure={s.failure} onRetry={p.onRefresh} />}

      {data && s.status !== "error" && <LadderBody data={data} live={p.live} liveRungs={p.liveRungs} stale={s.status === "loading"} at={s.status === "ok" ? s.at : null} />}
    </section>
  );
}

function LadderBody({ data, live, liveRungs, stale, at }: { data: LadderResult; live: Live; liveRungs: [number, number, number] | null; stale: boolean; at: number | null }) {
  const heights = barHeights(data.rungsBps, data.capBps);
  // While a buy runs (or after it), the steps show its levels; they are the ladder it was built with.
  const showLive = live.phase !== "idle" && liveRungs !== null && liveRungs.every((b, i) => b === data.rungsBps[i]);
  const steps = showLive ? stepStates(live) : null;
  const { strong, calm } = splitWarnings(data.warnings);
  return (
    <div className={stale ? "is-stale" : undefined}>
      <p className="kind">{kindSentence(data.kind)}</p>
      {"testRungs" in data && <p className="tool-note" role="status">{B.testRungsNote}</p>}
      {strong.map((w) => (
        <p key={w} className="warn-strong">
          {w}
        </p>
      ))}

      <ol className="steps" aria-label={B.ladderHeading}>
        {data.perRung.map((r, i) => (
          <li key={r.rung} className={steps ? `step-${steps[i]}` : undefined}>
            <div className="bar-box" aria-hidden="true">
              <div className="bar" style={{ height: `${Math.round(heights[i] * 100)}%` }} />
            </div>
            <p className="step-top">
              <span className="step-n">{B.rung(r.rung)}</span>
              <b className="step-v">{pctText(r.bps)}</b>
              {steps && <span className="step-state">{B.steps[steps[i]]}</span>}
            </p>
            <p className="step-src">
              {rungSourceText(r)}
              {r.cappedByUser && <span className="capped">. {B.cappedByUser}</span>}
            </p>
          </li>
        ))}
      </ol>
      <p className="cap-line">{B.levelBasis}</p>
      <p className="cap-line strong">{B.capLine(pctText(data.capBps))}</p>
      <details className="fold slim fit">
        <summary>{B.fitHeading}</summary>
        <div className="fold-body">
          <p className="fit-example">{B.fitExample}</p>
        </div>
      </details>

      <dl className="facts-dl">
        {data.quote.expectedTokens !== null && (
          <div>
            <dt>{B.livePrice}</dt>
            <dd>
              {B.quoteLine(solText(data.amountLamports), tokensText(data.quote.expectedTokens))} {venueText(data.venue)}.
            </dd>
          </div>
        )}
        <div>
          <dt>{B.tradeHistory}</dt>
          <dd>
            {dataLine(data.data)} <DataBy />
          </dd>
        </div>
      </dl>

      {(calm.length > 0 || data.impact.aboveNoticeLine) && (
        <ul className="calm">
          {calm.map((w) => (
            <li key={w}>
              {w}
              {w === B.warnings["history-unavailable"] && data.data.error && <span className="mono"> ({data.data.error})</span>}
            </li>
          ))}
          {data.impact.aboveNoticeLine && <li>{B.impactLine}</li>}
        </ul>
      )}
      {at !== null && <p className="field-help">{B.ladderReadAt(utcClock(at))}</p>}
    </div>
  );
}

// --- live status and receipt ------------------------------------------------------------------------

function LiveStatus({ live, rungsBps, walletLine, receiptData, network }: { live: Live; rungsBps: [number, number, number]; walletLine: string | null; receiptData: Receipt | null; network: ServiceConfig["network"] }) {
  const done = isDone(live);
  return (
    <div className={`status status-${live.phase}`}>
      <h3>{done ? B.receiptHeading : B.statusHeading}</h3>
      <p className="status-line" role="status" aria-live="polite">
        {statusText(live, rungsBps)}
      </p>
      {live.phase === "wallet" && <p className="field-help">{B.walletHint}</p>}
      {levelOpenedLine(live, rungsBps) && <p className="field-help">{levelOpenedLine(live, rungsBps)}</p>}
      {walletLine && <p className="field-help">{walletLine}</p>}

      {live.phase === "filled" && receiptData && (
        <dl className="receipt">
          {receiptData.level && <Row k={B.rBoughtOn} v={receiptData.level} />}
          {receiptData.tokens && <Row k={B.rTokens} v={receiptData.tokens} />}
          {receiptData.vsSeen && <Row k={B.rVsSeen} v={receiptData.vsSeen} />}
          {receiptData.spent && <Row k={B.rSpent} v={receiptData.spent} />}
          {receiptData.tip && <Row k={B.rTip} v={receiptData.tip} />}
          {receiptData.rest && <Row k={B.rRest} v={receiptData.rest} />}
          {receiptData.total ? <Row k={B.rTotal} v={receiptData.total} strong /> : <p className="field-help">{B.rTotalUnknown}</p>}
          {receiptData.txUrl && (
            <Row
              k={B.rTx}
              v={
                <a href={receiptData.txUrl} rel="noopener noreferrer" target="_blank">
                  {APP.explorer} ({network})
                </a>
              }
            />
          )}
        </dl>
      )}

      {(live.phase === "not-bought" || live.phase === "cancelled") && (
        <dl className="receipt">
          {live.slowApproval && <p className="tool-note" role="status">{B.slowApproval}</p>}
          {live.reason && <Row k={B.rWhy} v={live.reason} />}
          {!live.refused && <p className="paid-line">{paidLine(live)}</p>}
        </dl>
      )}
    </div>
  );
}

function Row({ k, v, strong }: { k: string; v: ReactNode; strong?: boolean }) {
  return (
    <div className={strong ? "strong" : undefined}>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
