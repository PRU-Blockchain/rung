"use client";

// The buy card, drawn from what it is given: no fetch, no wallet call, no timer. app/buy/buy-app.tsx
// holds the state and the buy; app/dev/states draws every state from a fixed example.

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { ServiceConfig } from "@rung/client/web";

import { amountPresets, isPresetPicked } from "@/lib/amount-presets";
import { APP } from "@/lib/app-copy";
import { DEMO_BUY, type DemoStep } from "@/lib/demo-buy";
import { DEMO_AT_LEAST } from "@/lib/demo-play";
import {
  type ApiFailure,
  type LadderResult,
  type Live,
  type Parsed,
  type Receipt,
  capNotes,
  dataLine,
  isDone,
  isRunning,
  kindSentence,
  levelOpenedLine,
  paidLine,
  pctText,
  rungSourceText,
  solText,
  splitWarnings,
  statusText,
  stepStates,
  tokensText,
  utcClock,
  venueText,
} from "@/lib/app-logic";
import { atLeastTokens } from "@/lib/min-tokens";
import { STATUS } from "@/lib/status";
import { type WalletName, WALLET_LABEL, shortAddress } from "@/lib/wallet";

import { ErrorBox, MintInput } from "../app-parts";
import { DataBy, NetworkTag } from "../app-shell";
import { LadderSteps } from "./ladder-steps";
import { type WalletIcons, WalletIcon, standardWalletIcons } from "./wallet-icon";

const B = APP.buy;
const C = APP.buy.card;
const D = APP.buy.demo;

export type LadderState =
  | { status: "idle" }
  | { status: "loading"; key: string; previous?: LadderResult }
  | { status: "ok"; key: string; data: LadderResult; at: number }
  | { status: "error"; key: string; failure: ApiFailure };

export interface BuyCardProps {
  network: ServiceConfig["network"];
  buyEnabled: boolean;
  maxAmountLamports: bigint;

  mintText: string;
  onMintText: (v: string) => void;
  onMintBlur: () => void;
  mintError: string | null;
  amountText: string;
  onAmountText: (v: string) => void;
  onAmountBlur: () => void;
  amountError: string | null;

  wallet: { name: WalletName; address: string } | null;
  walletBusy: WalletName | null;
  walletMsg: string | null;
  /** Wallets found in the browser (null: not looked yet). */
  available: WalletName[] | null;
  onConnect: (name: WalletName) => void;
  onDisconnect: () => void;
  /** Looks for wallets again at the moment of the click (extensions can inject late). */
  detectWallets: () => WalletName[];
  onDetected: (found: WalletName[]) => void;

  /** Token and amount are both valid (a ladder is asked for, or would be). */
  hasInputs: boolean;
  ladder: LadderState;
  onRefresh: () => void;

  cap: {
    own: boolean;
    /** What the field shows (capFieldText). */
    fieldText: string;
    parsed: Parsed<number>;
    suggestedBps: number | undefined;
    onText: (v: string) => void;
    onReset: () => void;
  };
  tips: {
    jitoText: string;
    relayerText: string;
    onJito: (v: string) => void;
    onRelayer: (v: string) => void;
    jito: Parsed<bigint>;
    relayer: Parsed<bigint>;
  };

  live: Live;
  liveRungs: [number, number, number] | null;
  /** The fewest tokens of the buy that was signed (its own quote and max slippage), once known. */
  signedAtLeast: bigint | null;
  walletLine: string | null;
  receipt: Receipt | null;
  logs: string[];
  cancelAsked: boolean;
  canBuy: boolean;
  buyNote: string | null;
  onBuy: () => void;
  onCancel: () => void;

  /**
   * "Watch a real buy" playing on the card (app/buy/buy-app.tsx): the step of the replay, `ended` once the receipt shows,
   * `run` counts the plays (each one draws the steps again). The live fields above then carry the replay's frame.
   */
  demo?: { step: DemoStep; ended: boolean; run: number } | null;
  /** Starts the replay (or plays it again). */
  onDemo?: () => void;
  /** Connect pressed while the replay shows: back to the normal card. */
  onDemoStop?: () => void;

  /** app/dev/states: no field takes the focus by itself. */
  noAutoFocus?: boolean;
  /** app/dev/states only: open the parts that otherwise open on a tap. */
  preview?: { capOpen?: boolean; chooserOpen?: boolean; advancedOpen?: boolean; justConnected?: boolean };
}

export function BuyCard(p: BuyCardProps) {
  const [capOpen, setCapOpen] = useState(Boolean(p.preview?.capOpen));
  const [chooser, setChooser] = useState(Boolean(p.preview?.chooserOpen));
  const [advanced, setAdvanced] = useState(Boolean(p.preview?.advancedOpen));
  const mainnet = p.network === "mainnet";
  const running = isRunning(p.live);
  const done = isDone(p.live);

  const s = p.ladder;
  const data = s.status === "ok" ? s.data : s.status === "loading" ? s.previous : undefined;
  const userBps = p.cap.own && p.cap.parsed.kind === "ok" ? p.cap.parsed.value : null;
  const notes = capNotes(p.cap.own, userBps, p.cap.suggestedBps);
  const shownCapBps = data && s.status === "ok" ? data.capBps : (userBps ?? p.cap.suggestedBps);
  const showCapRow = p.hasInputs || p.cap.own;

  // One wallet in the browser: its own connect request opens at once. Two: a small chooser over the card.
  const [choices, setChoices] = useState<WalletName[]>(p.preview?.chooserOpen ? (p.available ?? []) : []);
  const connectRef = useRef<HTMLButtonElement>(null);
  // The wallets own icons (Wallet Standard), read after the first render and again on each click.
  const [icons, setIcons] = useState<WalletIcons>({});
  useEffect(() => {
    const t = setTimeout(() => setIcons(standardWalletIcons()), 0);
    return () => clearTimeout(t);
  }, []);

  // The moment a wallet connects (with or without its approval window): a short "Connected" on the button itself.
  const addr = p.wallet?.address ?? null;
  const [seenAddr, setSeenAddr] = useState(addr);
  const [flash, setFlash] = useState<WalletName | null>(p.preview?.justConnected && p.wallet ? p.wallet.name : null);
  if (addr !== seenAddr) {
    setSeenAddr(addr);
    setFlash(addr && !seenAddr && p.wallet ? p.wallet.name : null);
  }
  const keepFlash = Boolean(p.preview?.justConnected);
  useEffect(() => {
    if (!flash || keepFlash) return;
    const t = setTimeout(() => setFlash(null), 1400);
    return () => clearTimeout(t);
  }, [flash, keepFlash]);

  // The amount's quick picks show while the amount field (or a pick) has the focus.
  const [quickOpen, setQuickOpen] = useState(false);
  const presets = amountPresets(p.maxAmountLamports);

  // The replay: its status (under the button) is brought into view as it changes, with no smooth scroll when motion is reduced.
  const demo = p.demo ?? null;
  const demoStep = demo?.step;
  const demoRun = demo?.run;
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (demoStep === undefined || demoStep === "ladder") return;
    const el = cardRef.current?.querySelector<HTMLElement>(".status");
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= window.innerHeight) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [demoStep, demoRun]);
  const noWallet = !p.wallet && p.available !== null && p.available.length === 0;

  const connect = () => {
    p.onDemoStop?.();
    setIcons(standardWalletIcons());
    const found = p.detectWallets();
    p.onDetected(found);
    if (found.length === 1) p.onConnect(found[0]);
    else if (found.length > 1) {
      setChoices(found);
      setChooser(true);
    }
  };
  const closeChooser = (refocus: boolean) => {
    setChooser(false);
    if (refocus) connectRef.current?.focus();
  };

  return (
    <section ref={cardRef} className={`swap${demo ? " is-demo" : ""}`} aria-labelledby="buy-h">
      <div className="swap-head">
        <h2 id="buy-h">{B.buyButton}</h2>
        {demo ? (
          <span className="pill demo-tag">
            <PlayIcon />
            {D.tag}
          </span>
        ) : (
          <NetworkTag network={p.network} />
        )}
        {p.wallet && (
          <div className={`wallet-chip${flash ? " fresh" : ""}`}>
            <WalletIcon name={p.wallet.name} src={icons[p.wallet.name]} size={18} />
            <span className="wallet-name">{WALLET_LABEL[p.wallet.name]}</span>
            <span className="mono" title={p.wallet.address}>
              {shortAddress(p.wallet.address)}
            </span>
            <button type="button" className="chip-x" onClick={p.onDisconnect} disabled={running} aria-label={B.disconnect} title={B.disconnect}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 7l10 10M17 7 7 17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        )}
        <button
          type="button"
          className={`icon-btn${advanced ? " on" : ""}`}
          aria-label={B.advanced}
          aria-expanded={advanced}
          aria-controls="buy-advanced"
          onClick={() => setAdvanced((o) => !o)}
          disabled={Boolean(demo)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h10M18 7h2M4 17h4M12 17h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="16" cy="7" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <circle cx="10" cy="17" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
        </button>
      </div>


      {advanced && !demo && (
        <div id="buy-advanced" className="swap-adv">
          <p className="adv-title">{B.advanced}</p>
          {!mainnet && <p className="field-help">{B.tipsDevnet}</p>}
          <div className="two">
            <TipField id="jito" label={B.jitoTip} help={B.jitoTipHelp} value={p.tips.jitoText} onChange={p.tips.onJito} parsed={p.tips.jito} disabled={!mainnet || running} />
            <TipField id="relayer" label={B.relayerTip} help={B.relayerTipHelp} value={p.tips.relayerText} onChange={p.tips.onRelayer} parsed={p.tips.relayer} disabled={!mainnet || running} />
          </div>
        </div>
      )}

      <div className={`swap-box${p.mintError ? " bad" : ""}`}>
        <label htmlFor="mint" className="box-label">
          {C.tokenShort}
        </label>
        <MintInput id="mint" value={p.mintText} onChange={p.onMintText} onBlur={p.onMintBlur} invalid={Boolean(p.mintError)} disabled={running} autoFocusDesktop={!p.preview && !p.noAutoFocus} />
        <p id="mint-help" className={p.mintError ? "field-error" : "sr-only"} role={p.mintError ? "alert" : undefined}>
          {p.mintError ?? APP.tokenHelp}
        </p>
      </div>

      <div
        className="amount-wrap"
        onFocus={() => setQuickOpen(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setQuickOpen(false);
        }}
      >
        <div className={`swap-box${p.amountError ? " bad" : ""}`}>
          <label htmlFor="amount" className="box-label">
            {C.amountShort}
          </label>
          <div className="amount-row">
            <input
              id="amount"
              className="amount-input"
              inputMode="decimal"
              autoComplete="off"
              value={p.amountText}
              onChange={(e) => p.onAmountText(e.target.value)}
              onBlur={p.onAmountBlur}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuickOpen(false);
              }}
              aria-invalid={Boolean(p.amountError)}
              aria-describedby="amount-help"
              disabled={running}
            />
            <span className="sol-badge">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M5.5 4h12l-3 3h-12zM2.5 8.5h12l3 3h-12zM5.5 13h12l-3 3h-12z" fill="currentColor" />
              </svg>
              SOL
            </span>
          </div>
          <p id="amount-help" className={p.amountError ? "field-error" : "field-help"} role={p.amountError ? "alert" : undefined}>
            {p.amountError ?? B.amountMax(solText(p.maxAmountLamports))}
          </p>
        </div>
        {/* Over the gap under the field (the card keeps its height); a tap keeps the cursor in the field. */}
        {quickOpen && !running && presets.length > 0 && (
          <div className="amount-quick" role="group" aria-label={C.quickAmounts}>
            {presets.map((v) => (
              <button
                key={v}
                type="button"
                className="quick"
                aria-pressed={isPresetPicked(p.amountText, v)}
                aria-label={C.quickAmount(v)}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => p.onAmountText(v)}
              >
                {v}
              </button>
            ))}
          </div>
        )}
      </div>

      <LadderPanel {...p} data={data} notes={notes} capOpen={capOpen} setCapOpen={setCapOpen} shownCapBps={shownCapBps} showCapRow={showCapRow} />

      <div className="swap-cta">
        {demo && !demo.ended ? (
          // the replay's own button: what the buyer's card showed, nothing to press
          <button type="button" className="btn primary big" disabled>
            {p.live.phase === "idle" ? B.buyButton : C.buying}
          </button>
        ) : demo && noWallet ? (
          <Link className="btn primary big" href="/replay">
            {D.tryReplay}
          </Link>
        ) : !p.wallet && noWallet ? (
          <button type="button" className="btn primary big two-line" onClick={p.onDemo} aria-describedby="buy-hint">
            <span>{D.watch}</span>
            <small>{D.noWalletNeeded}</small>
          </button>
        ) : p.wallet ? (
          <button type="button" className={`btn primary big${flash ? " just-connected" : ""}`} onClick={p.onBuy} disabled={!p.canBuy || flash !== null} aria-describedby="buy-hint">
            {flash ? (
              <>
                <svg className="ok-tick" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {C.connected} · {WALLET_LABEL[flash]}
              </>
            ) : running ? (
              C.buying
            ) : done ? (
              C.buyAgain
            ) : (
              B.buyButton
            )}
          </button>
        ) : (
          <button ref={connectRef} type="button" className="btn primary big" onClick={connect} disabled={p.walletBusy !== null} aria-haspopup="dialog" aria-expanded={chooser} aria-controls={chooser ? "wallet-choice" : undefined} aria-describedby="buy-hint">
            {p.walletBusy ? B.connecting : C.connectWallet}
          </button>
        )}
        <p className="sr-only" role="status" aria-live="polite">
          {flash ? `${C.connected} · ${WALLET_LABEL[flash]}` : demo?.step === "ladder" ? D.started : ""}
        </p>
        {!p.wallet && chooser && (
          <WalletChooser
            names={choices}
            icons={icons}
            busy={p.walletBusy}
            onPick={(n) => {
              p.onConnect(n);
              closeChooser(false);
            }}
            onDemo={
              p.onDemo &&
              (() => {
                closeChooser(false);
                p.onDemo?.();
              })
            }
            onClose={closeChooser}
            anchor={connectRef}
            autoFocus={!p.preview?.chooserOpen}
          />
        )}
        {p.walletMsg && (
          <p className="field-help" role="alert">
            {p.walletMsg}
          </p>
        )}
        {p.wallet && !mainnet && <p className="field-help">{B.walletNetworkHint("devnet")}</p>}
        {demo ? (
          demo.ended && (
            <button type="button" className="link-btn cta-link" onClick={p.onDemo}>
              {D.playAgain}
            </button>
          )
        ) : noWallet ? (
          <p id="buy-hint" className="cta-hint">
            {D.install}{" "}
            <a href={D.phantomUrl} rel="noopener noreferrer" target="_blank">
              {WALLET_LABEL.phantom}
            </a>{" "}
            {D.installOr}{" "}
            <a href={D.solflareUrl} rel="noopener noreferrer" target="_blank">
              {WALLET_LABEL.solflare}
            </a>
            .
          </p>
        ) : (
          <>
            <p id="buy-hint" className="cta-hint">
              {p.wallet && p.buyNote ? p.buyNote : C.approveSoon}
            </p>
            {!p.wallet && p.onDemo && (
              <button type="button" className="link-btn cta-link" onClick={p.onDemo}>
                {D.noWalletLink}
              </button>
            )}
          </>
        )}
      </div>

      {p.live.phase !== "idle" && p.liveRungs && (
        <LiveStatus
          live={p.live}
          rungsBps={p.liveRungs}
          walletLine={p.walletLine}
          receiptData={p.receipt}
          network={p.network}
          cancelAsked={p.cancelAsked}
          onCancel={p.onCancel}
          logs={p.logs}
          replay={Boolean(demo)}
        />
      )}

      <div className="swap-foot">
        <DataBy />
        <span>{APP.free}</span>
        {/* "unaudited, use small amounts": the team's approved line. */}
        <span>{STATUS.audit}</span>
      </div>
      <details className="fold slim">
        <summary>{C.factsHeading}</summary>
        <div className="fold-body">
          <ul className="facts">
            {B.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      </details>
    </section>
  );
}

// --- the ladder, the result line and max slippage ------------------------------------------------------

function LadderPanel(
  p: BuyCardProps & {
    data: LadderResult | undefined;
    notes: ReturnType<typeof capNotes>;
    capOpen: boolean;
    setCapOpen: (f: (o: boolean) => boolean) => void;
    shownCapBps: number | undefined;
    showCapRow: boolean;
  },
) {
  if (p.demo) return <DemoLadder live={p.live} run={p.demo.run} />;
  const s = p.ladder;
  const data = p.data;
  const running = isRunning(p.live);
  // While a buy runs (or after it), the steps show its levels; they are the ladder it was built with.
  const showLive = p.live.phase !== "idle" && p.liveRungs !== null && (!data || p.liveRungs.every((b, i) => b === data.rungsBps[i]));
  const states = showLive ? stepStates(p.live) : null;
  const warn = data ? splitWarnings(data.warnings) : { strong: [], calm: [] };

  let atLeast: bigint | null = null;
  if (showLive && p.signedAtLeast !== null) atLeast = p.signedAtLeast;
  else if (data && s.status === "ok" && data.quote.expectedTokens !== null) atLeast = atLeastTokens(BigInt(data.quote.expectedTokens), data.capBps);

  const mode = s.status === "loading" && !data ? "loading" : data && s.status !== "error" ? "ready" : "ghost";

  return (
    <div className={`ladder${s.status === "loading" ? " is-loading" : ""}`} aria-busy={s.status === "loading"}>
      {warn.strong.map((w) => (
        <p key={w} className="warn-strong" role="note">
          {w}
        </p>
      ))}
      {data && "testRungs" in data && (
        <p className="tool-note" role="status">
          {B.testRungsNote}
        </p>
      )}

      {s.status === "error" ? (
        <ErrorBox failure={s.failure} onRetry={p.onRefresh} />
      ) : (
        <LadderSteps
          mode={mode}
          rungsBps={showLive && p.liveRungs ? p.liveRungs : data?.rungsBps}
          capBps={data?.capBps}
          states={states}
          drawKey={data ? data.rungsBps.join("-") + "|" + data.capBps : mode}
        />
      )}

      {s.status === "loading" && (
        <p className="ladder-msg" role="status">
          {B.ladderLoading}
        </p>
      )}
      {s.status === "idle" && !p.hasInputs && <p className="ladder-msg">{B.ladderEmpty}</p>}

      {atLeast !== null && (
        <p className="at-least" aria-live="polite">
          {C.atLeast(tokensText(atLeast))}
        </p>
      )}

      {p.showCapRow && (
        <div className="cap-row">
          <span>{B.capLabel}</span>
          <span className={`chip${p.cap.own ? " custom" : ""}`}>{p.cap.own ? C.custom : C.auto}</span>
          <b className="num">{p.shownCapBps !== undefined ? pctText(p.shownCapBps) : "–"}</b>
          <button type="button" className="link-btn" aria-expanded={p.capOpen} aria-controls="cap-edit" onClick={() => p.setCapOpen((o) => !o)} disabled={running}>
            {p.capOpen ? C.done : C.edit}
          </button>
        </div>
      )}
      {p.showCapRow && p.capOpen && (
        <div id="cap-edit" className="cap-edit">
          <label htmlFor="cap">{B.capLabel}</label>
          <div className="cap-edit-row">
            <div className="suffix">
              <input
                id="cap"
                className="input num"
                inputMode="decimal"
                autoComplete="off"
                value={p.cap.fieldText}
                onChange={(e) => p.cap.onText(e.target.value)}
                aria-invalid={p.cap.parsed.kind === "error"}
                aria-describedby={p.notes.warning ? "cap-help cap-warn" : "cap-help"}
                disabled={running}
              />
              <span aria-hidden="true">%</span>
            </div>
            {p.cap.own && (
              <button type="button" className="btn small" onClick={p.cap.onReset} disabled={running}>
                {C.resetSuggested}
              </button>
            )}
          </div>
          {p.cap.parsed.kind === "error" ? (
            <p id="cap-help" className="field-error" role="alert">
              {p.cap.parsed.message}
            </p>
          ) : (
            <p id="cap-help" className="field-help">
              {B.capHelp}
              {p.notes.suggested && <span className="cap-why"> ({p.notes.suggested})</span>}
            </p>
          )}
        </div>
      )}
      {p.notes.warning && (
        <p id="cap-warn" className="field-warn">
          {p.notes.warning}
        </p>
      )}

      {data && s.status !== "error" && (
        <>
          {(warn.calm.length > 0 || data.impact.aboveNoticeLine) && (
            <ul className="calm">
              {warn.calm.map((w) => (
                <li key={w}>
                  {w}
                  {w === B.warnings["history-unavailable"] && data.data.error && <span className="mono"> ({data.data.error})</span>}
                </li>
              ))}
              {data.impact.aboveNoticeLine && <li>{B.impactLine}</li>}
            </ul>
          )}
          <p className="data-line">
            {dataLine(data.data, data.kind)} <DataBy />
          </p>
          <details className="fold slim">
            <summary>{C.measuredHeading}</summary>
            <div className="fold-body measured">
              <p>{kindSentence(data.kind)}</p>
              <p>{B.ladderIntro}</p>
              <p>{B.levelBasis}</p>
              <p>{B.capLine(pctText(data.capBps))}</p>
              <p>{C.atLeastNote}</p>
              <h3>{C.perLevelHeading}</h3>
              <ul className="per-level">
                {data.perRung.map((r) => (
                  <li key={r.rung}>
                    <b className="num">
                      {B.rung(r.rung)} · {pctText(r.bps)}
                    </b>{" "}
                    {rungSourceText(r)}
                    {r.cappedByUser && <span className="capped">. {B.cappedByUser}</span>}
                  </li>
                ))}
              </ul>
              <h3>{B.fitHeading}</h3>
              <p>{B.fitExample}</p>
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
              {s.status === "ok" && (
                <p className="read-at">
                  {B.ladderReadAt(utcClock(s.at))}{" "}
                  <button type="button" className="link-btn" onClick={p.onRefresh} disabled={running}>
                    {B.ladderRefresh}
                  </button>
                </p>
              )}
            </div>
          </details>
        </>
      )}
    </div>
  );
}

/**
 * The replay's ladder: the real buy's three levels and max slippage, and its "at least" line. What the transaction does
 * not carry (the trades the levels came from, their age, Auto or Custom) is left out, not filled in.
 */
function DemoLadder({ live, run }: { live: Live; run: number }) {
  const states = live.phase !== "idle" ? stepStates(live) : null;
  return (
    <div className="ladder">
      <LadderSteps mode="ready" rungsBps={DEMO_BUY.rungsBps} capBps={DEMO_BUY.capBps} states={states} drawKey={`demo-${run}`} />
      <p className="at-least">{C.atLeast(tokensText(DEMO_AT_LEAST, DEMO_BUY.decimals))}</p>
      <div className="cap-row">
        <span>{B.capLabel}</span>
        <b className="num">{pctText(DEMO_BUY.capBps)}</b>
      </div>
    </div>
  );
}

function PlayIcon() {
  return (
    <svg className="play-ic" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5 3.5v9l7.5-4.5z" fill="currentColor" />
    </svg>
  );
}

// --- live status and receipt ------------------------------------------------------------------------

function LiveStatus(p: {
  live: Live;
  rungsBps: [number, number, number];
  walletLine: string | null;
  receiptData: Receipt | null;
  network: ServiceConfig["network"];
  cancelAsked: boolean;
  onCancel: () => void;
  logs: string[];
  /** A replay of a real buy: the wallet step is the buyer's, and there is nothing to cancel. */
  replay?: boolean;
}) {
  const { live, rungsBps, receiptData } = p;
  const done = isDone(live);
  const running = isRunning(live);
  const opened = levelOpenedLine(live, rungsBps);
  return (
    <div className={`status status-${live.phase}`}>
      <h3 className="sr-only">{done ? B.receiptHeading : B.statusHeading}</h3>
      <p className="status-line" role="status" aria-live="polite">
        <span className="status-dot" aria-hidden="true" />
        {p.replay && live.phase === "wallet" ? D.wallet : statusText(live, rungsBps)}
      </p>
      {live.phase === "wallet" && !p.replay && <p className="field-help">{B.walletHint}</p>}
      {p.replay && receiptData && <p className="field-help">{D.receiptNote}</p>}
      {opened && <p className="field-help">{opened}</p>}
      {p.walletLine && <p className="field-help">{p.walletLine}</p>}

      {running && !p.replay && (
        <div className="cancel-row">
          <button type="button" className="btn small" onClick={p.onCancel} disabled={p.cancelAsked} aria-describedby="cancel-note">
            {B.cancel}
          </button>
          <p id="cancel-note" className="field-help">
            {B.cancelNote}
          </p>
        </div>
      )}

      {live.phase === "filled" && receiptData && (
        <dl className="receipt">
          {receiptData.level && <Row k={B.rBoughtOn} v={receiptData.level} />}
          {receiptData.tokens && <Row k={B.rTokens} v={receiptData.tokens} strong />}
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
                  {APP.explorer} ({p.network})
                </a>
              }
            />
          )}
        </dl>
      )}

      {(live.phase === "not-bought" || live.phase === "cancelled") && (
        <div className="receipt">
          {!live.refused && <p className="paid-line">{paidLine(live)}</p>}
          {live.slowApproval && (
            <p className="tool-note" role="status">
              {B.slowApproval}
            </p>
          )}
          {live.reason && (
            <dl>
              <Row k={B.rWhy} v={live.reason} />
            </dl>
          )}
        </div>
      )}

      <details className="fold slim">
        <summary>{B.logHeading}</summary>
        <div className="fold-body">{p.logs.length === 0 ? <p className="field-help">{B.logEmpty}</p> : <pre className="log">{p.logs.join("\n")}</pre>}</div>
      </details>
    </div>
  );
}

/** The wallet choice when two wallets are installed: a small dialog over the card, above the button. */
function WalletChooser(p: {
  names: WalletName[];
  icons: WalletIcons;
  busy: WalletName | null;
  onPick: (n: WalletName) => void;
  /** The third row: the replay of a real buy, no wallet. */
  onDemo?: () => void;
  onClose: (refocus: boolean) => void;
  anchor: RefObject<HTMLButtonElement | null>;
  autoFocus: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(p.onClose);
  const { anchor, autoFocus } = p;
  useEffect(() => {
    closeRef.current = p.onClose;
  });
  // Focus moves into the chooser once, when it opens.
  useEffect(() => {
    if (autoFocus) box.current?.querySelector<HTMLButtonElement>(".wallet-opt")?.focus();
  }, [autoFocus]);
  useEffect(() => {
    const onClose = (refocus: boolean) => closeRef.current(refocus);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose(true);
      if (e.key === "Tab" && box.current) {
        const items = [...box.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        if (items.length === 0) return;
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === items.length - 1 ? 0 : i + 1;
        e.preventDefault();
        items[next].focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [anchor]);
  return (
    <div id="wallet-choice" ref={box} className="wallet-pop" role="dialog" aria-modal="false" aria-labelledby="wallet-choice-h">
      <div className="wallet-pop-head">
        <p id="wallet-choice-h">{C.chooseWallet}</p>
        <button type="button" className="icon-btn small" aria-label={C.close} onClick={() => p.onClose(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      {p.names.map((n) => (
        <button key={n} type="button" className="wallet-opt" onClick={() => p.onPick(n)} disabled={p.busy !== null}>
          <WalletIcon name={n} src={p.icons[n]} size={30} />
          {p.busy === n ? B.connecting : WALLET_LABEL[n]}
        </button>
      ))}
      {p.onDemo && (
        <button type="button" className="wallet-opt demo-opt" onClick={p.onDemo} disabled={p.busy !== null}>
          <span className="wallet-mark" aria-hidden="true">
            <PlayIcon />
          </span>
          {D.chooserRow}
        </button>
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

function TipField(p: { id: string; label: string; help: string; value: string; onChange: (v: string) => void; parsed: Parsed<bigint>; disabled: boolean }) {
  const error = !p.disabled && p.parsed.kind === "error" ? p.parsed.message : null;
  return (
    <div className="field">
      <label htmlFor={p.id}>{p.label}</label>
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
      <p id={`${p.id}-help`} className={error ? "field-error" : "field-help"}>
        {error ?? p.help}
      </p>
    </div>
  );
}
