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
  notBoughtWhy,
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
import { type LevelRungs, type LevelTexts, type LevelsCheck, LEVEL_PRESETS, isPresetOn, presetLabel } from "@/lib/custom-levels";
import { atLeastTokens } from "@/lib/min-tokens";
import { STATUS } from "@/lib/status";
import type { TryReceipt } from "@/lib/try-demo";
import { type WalletName, WALLET_LABEL, shortAddress } from "@/lib/wallet";

import { ErrorBox, MintInput } from "../app-parts";
import { DataBy, NetworkTag } from "../app-shell";
import { LadderSteps } from "./ladder-steps";
import { type WalletIcons, WalletIcon, standardWalletIcons } from "./wallet-icon";

const B = APP.buy;
const C = APP.buy.card;
const D = APP.buy.demo;
const T = APP.buy.tryDemo;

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

  /** `restored`: reconnected silently on load, so no "Connected" moment. */
  wallet: { name: WalletName; address: string; restored?: boolean } | null;
  /** A remembered wallet is being reconnected silently: the main button is held, disabled. */
  walletRestoring?: boolean;
  walletBusy: WalletName | null;
  walletMsg: string | null;
  /** Wallets found in the browser (null: not looked yet). */
  available: WalletName[] | null;
  onConnect: (name: WalletName) => void;
  onDisconnect: () => void;
  /** A phone browser with no wallet in it: each wallet's link that opens this page in its app (lib/mobile-wallet.ts). */
  walletLinks?: Record<WalletName, string> | null;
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
  /** Connect pressed while the replay (or the demo) shows: back to the normal card. */
  onDemoStop?: () => void;

  /**
   * "Try the demo" is on (app/buy/buy-app.tsx, lib/try-demo.ts): the visitor's own token, live prices, no wallet. The
   * main button is "Buy (demo)" (onBuy, canBuy); `end` is the computed result once the three reads are in.
   */
  tryDemo?: { end: { headline: string; receipt: TryReceipt | null; failed: boolean } | null; onExit: () => void; onAnother: () => void } | null;
  /** Turns "Try the demo" on. */
  onTry?: () => void;

  /**
   * A young curve's fixed levels, which the user may type over (app/buy/buy-app.tsx, lib/custom-levels.ts). `editable`:
   * the ladder shown is the young-curve one; `custom`: typed levels are in force for this token; `previewBps`: what the
   * steps draw while typed levels exist; `notice`: typed levels were just dropped, and why.
   */
  levels?: {
    editable: boolean;
    open: boolean;
    custom: boolean;
    texts: LevelTexts;
    previewBps: LevelRungs | null;
    check: LevelsCheck | null;
    why: string;
    notice: string | null;
    onEdit: () => void;
    onDone: () => void;
    onText: (i: number, v: string) => void;
    onPreset: (texts: LevelTexts) => void;
    onReset: () => void;
  } | null;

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
    setFlash(addr && !seenAddr && p.wallet && !p.wallet.restored ? p.wallet.name : null);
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
  // On a phone with no wallet in the browser, "Connect wallet" stays first and opens the page in the wallet app.
  const phoneLinks = noWallet ? (p.walletLinks ?? null) : null;
  const demoFirst = noWallet && !phoneLinks;

  // "Try the demo": its status is brought into view as it changes, the same way.
  const trial = p.tryDemo ?? null;
  const trialPhase = trial ? p.live.phase : null;
  useEffect(() => {
    if (!trialPhase || trialPhase === "idle") return;
    const el = cardRef.current?.querySelector<HTMLElement>(".status");
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= window.innerHeight) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [trialPhase]);

  const connect = () => {
    p.onDemoStop?.();
    setIcons(standardWalletIcons());
    const found = p.detectWallets();
    p.onDetected(found);
    if (found.length === 1) p.onConnect(found[0]);
    else if (found.length > 1 || p.walletLinks) {
      setChoices(found);
      setChooser(true);
    }
  };
  const closeChooser = (refocus: boolean) => {
    setChooser(false);
    if (refocus) connectRef.current?.focus();
  };

  return (
    <section ref={cardRef} className={`swap${demo ? " is-demo" : ""}${trial ? " is-trial" : ""}`} aria-labelledby="buy-h">
      <div className="swap-head">
        <h2 id="buy-h">{B.buyButton}</h2>
        {demo ? (
          <span className="pill demo-tag">
            <PlayIcon />
            {D.tag}
          </span>
        ) : trial ? (
          <>
            <span className="pill demo-tag try-tag" title={T.tag}>
              <span className="tag-long">{T.tag}</span>
              <span className="tag-short" aria-hidden="true">
                {T.tagShort}
              </span>
            </span>
            <button type="button" className="link-btn exit-demo" onClick={trial.onExit}>
              {T.exit}
            </button>
          </>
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
        {!trial && <button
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
        </button>}
      </div>

      {advanced && !demo && !trial && (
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
        <MintInput
          id="mint"
          value={p.mintText}
          onChange={p.onMintText}
          onBlur={p.onMintBlur}
          invalid={Boolean(p.mintError)}
          disabled={running}
          autoFocusDesktop={!p.preview && !p.noAutoFocus}
          placeholder={trial ? T.placeholder : undefined}
        />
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
        ) : trial ? (
          <button type="button" className="btn primary big" onClick={p.onBuy} disabled={!p.canBuy} aria-describedby="buy-hint">
            {running ? C.buying : T.buy}
          </button>
        ) : !p.wallet && p.walletRestoring ? (
          // a remembered wallet reconnecting with no window: the last known label, held
          <button type="button" className="btn primary big" disabled aria-describedby="buy-hint">
            {B.buyButton}
          </button>
        ) : !p.wallet && demoFirst ? (
          // no wallet in the browser: the two wallet-less ways, side by side; each one acts on its own tap
          <div className="cta-pair">
            <button type="button" className="btn primary big two-line" onClick={p.onDemo} aria-describedby="buy-hint">
              <span>{D.watch}</span>
              <small>{D.noWalletNeeded}</small>
            </button>
            {p.onTry && (
              <button type="button" className="btn big two-line try-btn" onClick={p.onTry} aria-describedby="buy-hint">
                <span>{T.button}</span>
                <small>{T.buttonSub}</small>
              </button>
            )}
          </div>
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
          {flash ? `${C.connected} · ${WALLET_LABEL[flash]}` : demo?.step === "ladder" ? D.started : trial && p.live.phase === "idle" ? T.started : ""}
        </p>
        {!p.wallet && chooser && (
          <WalletChooser
            names={choices}
            links={choices.length === 0 ? phoneLinks : null}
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
            onTry={
              p.onTry &&
              (() => {
                closeChooser(false);
                p.onTry?.();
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
        ) : trial ? (
          <p id="buy-hint" className="cta-hint">
            {p.buyNote ?? T.hint}
          </p>
        ) : demoFirst ? (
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
            {!p.wallet && (p.onDemo || p.onTry) && (
              <div className="cta-pair small" role="group" aria-label={T.noWalletLabel}>
                {p.onDemo && (
                  <button type="button" className="btn small" onClick={p.onDemo}>
                    <PlayIcon />
                    {D.watch}
                  </button>
                )}
                {p.onTry && (
                  <button type="button" className="btn small" onClick={p.onTry}>
                    {T.button}
                  </button>
                )}
              </div>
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
          trial={
            trial
              ? {
                  end: trial.end,
                  onAnother: trial.onAnother,
                  next: p.available !== null && p.available.length > 0 ? { label: T.connectReal, run: connect } : p.onDemo ? { label: D.watch, run: p.onDemo } : null,
                }
              : null
          }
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

  // A young curve: its fixed levels can be typed over, on the steps themselves.
  const lv = p.levels && p.levels.editable && mode === "ready" ? p.levels : null;
  const editing = Boolean(lv?.open && !running);
  const levelsBad = lv?.check && !lv.check.ok ? lv.check : null;
  const stepRungs = showLive && p.liveRungs ? p.liveRungs : lv?.previewBps && !showLive ? lv.previewBps : data?.rungsBps;
  // Typing redraws the step heights, not the rise: the steps rise again only for a new answer.
  const drawn = data ? ("suggestedRungsBps" in data ? (data.suggestedRungsBps as number[]) : data.rungsBps) : null;
  const openLevels = () => {
    lv?.onEdit();
    // The first field takes the cursor where a mouse is used; on a touch screen the keyboard waits for a tap.
    if (window.matchMedia("(pointer: fine)").matches) setTimeout(() => document.getElementById("level-1")?.focus(), 0);
  };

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
          rungsBps={stepRungs}
          capBps={data?.capBps}
          states={states}
          running={running}
          held={isHeld(p.live)}
          drawKey={data && drawn ? drawn.join("-") + "|" + data.capBps : mode}
          edit={
            lv && editing
              ? { texts: lv.texts, errors: lv.check?.errors ?? [null, null, null], onText: lv.onText, onClose: lv.onDone, disabled: running, describedBy: "levels-error" }
              : null
          }
        />
      )}

      {lv && (
        <div className="cap-row levels-row">
          {editing ? (
            <div className="levels-quick" role="group" aria-label={B.levels.presetsLabel}>
              {LEVEL_PRESETS.map((pr) => (
                <button key={pr.join("-")} type="button" className="quick" aria-pressed={isPresetOn(lv.texts, pr)} onClick={() => lv.onPreset(pr)}>
                  {presetLabel(pr)}
                </button>
              ))}
              {lv.custom && (
                <button type="button" className="quick" onClick={lv.onReset}>
                  {C.resetSuggested}
                </button>
              )}
            </div>
          ) : (
            <>
              <span>{B.levels.label}</span>
              <span className={`chip${lv.custom ? " custom" : ""}`}>{lv.custom ? C.custom : B.levels.fixed}</span>
              <span className="levels-why">{lv.custom ? B.levels.yours : lv.why}</span>
            </>
          )}
          <button type="button" className="link-btn" aria-expanded={editing} onClick={editing ? lv.onDone : openLevels} disabled={running}>
            {editing ? C.done : C.edit}
          </button>
        </div>
      )}
      {levelsBad && (
        <p id="levels-error" className="field-error levels-error" role="alert">
          {levelsBad.message}
        </p>
      )}
      {p.levels?.notice && (
        <p className="levels-note" role="status">
          {p.levels.notice}
        </p>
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
          {/* A young curve has no trades to count: its levels line above says so (the count stays under "How it's measured"). */}
          {!lv && (
            <p className="data-line">
              {dataLine(data.data, data.kind)} <DataBy />
            </p>
          )}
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
      <LadderSteps mode="ready" rungsBps={DEMO_BUY.rungsBps} capBps={DEMO_BUY.capBps} states={states} running={isRunning(live)} held={isHeld(live)} drawKey={`demo-${run}`} />
      <p className="at-least">{C.atLeast(tokensText(DEMO_AT_LEAST, DEMO_BUY.decimals))}</p>
      <div className="cap-row">
        <span>{B.capLabel}</span>
        <b className="num">{pctText(DEMO_BUY.capBps)}</b>
      </div>
    </div>
  );
}

/** A running buy that sends nothing while the price stays past every level or the max slippage. */
const isHeld = (l: Live) => isRunning(l) && !l.cancelAsked && (l.now === "above-levels" || l.now === "above-cap");

/**
 * A finished buy whose end asks for a look: the connection dropped while it was out (check the wallet), or the wallet's
 * own safety check stopped it (or would have). Drawn in the caution tone, not the error red.
 */
const needsLook = (l: Live) =>
  (l.phase === "not-bought" || l.phase === "cancelled") && (paidLine(l) === B.noContactPaid || Boolean(l.walletGuard || l.guardFailed || l.guardWouldFail));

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
  /** "Try the demo": a computed result, not a buy; `next` is the way to a real one. */
  trial?: { end: { headline: string; receipt: TryReceipt | null; failed: boolean } | null; onAnother: () => void; next: { label: string; run: () => void } | null } | null;
}) {
  const { live, rungsBps, receiptData } = p;
  const done = isDone(live);
  const running = isRunning(live);
  const opened = levelOpenedLine(live, rungsBps);
  if (p.trial) return <TrialStatus live={live} rungsBps={rungsBps} logs={p.logs} trial={p.trial} opened={opened} />;
  const cancelling = running && (p.cancelAsked || Boolean(live.cancelAsked));
  const tone = needsLook(live) ? " is-caution" : cancelling ? " is-cancelling" : isHeld(live) ? " is-held" : "";
  return (
    <div className={`status status-${live.phase}${tone}`}>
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
          <button type="button" className={`btn small${cancelling ? " is-busy" : ""}`} onClick={p.onCancel} disabled={cancelling} aria-busy={cancelling} aria-describedby="cancel-note">
            {cancelling && <span className="busy-ring" aria-hidden="true" />}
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
          {notBoughtWhy(live, rungsBps) && <p className="tool-note">{notBoughtWhy(live, rungsBps)}</p>}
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

/** "Try the demo" under the button: the steps as a real buy shows them, then the computed result (no fee, tip or total). */
function TrialStatus(p: {
  live: Live;
  rungsBps: [number, number, number];
  logs: string[];
  opened: string | null;
  trial: NonNullable<Parameters<typeof LiveStatus>[0]["trial"]>;
}) {
  const { live, trial } = p;
  const end = trial.end;
  let line: string;
  if (end) line = end.headline;
  else if (live.phase === "wallet" || live.phase === "building") line = T.wallet;
  else if (live.phase === "sending") line = live.open <= 1 ? T.sending(pctText(p.rungsBps[0])) : B.state.level(live.open);
  else line = statusText(live, p.rungsBps);
  const r = end?.receipt ?? null;
  return (
    <div className={`status status-${live.phase} trial-status`}>
      <h3 className="sr-only">{end ? B.receiptHeading : B.statusHeading}</h3>
      <p className="status-line" role="status" aria-live="polite">
        <span className="status-dot" aria-hidden="true" />
        {line}
      </p>
      {!end && p.opened && <p className="field-help">{p.opened}</p>}
      {end && !end.failed && <p className="field-help">{T.note}</p>}
      {r && (
        <dl className="receipt">
          <Row k={B.rBoughtOn} v={r.level} />
          <Row k={T.rTokens} v={r.tokens} strong />
          {r.vsSeen && <Row k={T.rVsSeen} v={r.vsSeen} />}
          <Row k={T.rSpent} v={r.spent} />
        </dl>
      )}
      {end && (
        <div className="trial-next">
          <button type="button" className="btn small" onClick={trial.onAnother}>
            {T.another}
          </button>
          {trial.next && (
            <button type="button" className="btn small" onClick={trial.next.run}>
              {trial.next.label}
            </button>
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
  /** A phone with no wallet in the browser: "Open in …" rows, each one a wallet's link to this page. */
  links?: Record<WalletName, string> | null;
  icons: WalletIcons;
  busy: WalletName | null;
  onPick: (n: WalletName) => void;
  /** The third row, no wallet: the replay of a real buy and the demo, side by side. */
  onDemo?: () => void;
  onTry?: () => void;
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
    if (autoFocus) box.current?.querySelector<HTMLElement>(".wallet-opt")?.focus();
  }, [autoFocus]);
  useEffect(() => {
    const onClose = (refocus: boolean) => closeRef.current(refocus);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose(true);
      if (e.key === "Tab" && box.current) {
        const items = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]")];
        if (items.length === 0) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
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
      {p.links &&
        (["phantom", "solflare"] as const).map((n) => (
          <a key={n} className="wallet-opt" href={p.links?.[n]} rel="noopener">
            <WalletIcon name={n} src={p.icons[n]} size={30} />
            {C.openIn(WALLET_LABEL[n])}
          </a>
        ))}
      {p.links && <p className="wallet-pop-note">{C.opensInWallet}</p>}
      {(p.onDemo || p.onTry) && (
        <div className="wallet-opt-pair" role="group" aria-labelledby="wallet-pair-h">
          <p id="wallet-pair-h" className="pair-label">
            {T.noWalletLabel}
          </p>
          {p.onDemo && (
            <button type="button" className="wallet-opt demo-opt" onClick={p.onDemo} disabled={p.busy !== null}>
              <span className="wallet-mark" aria-hidden="true">
                <PlayIcon />
              </span>
              {T.chooserWatch}
            </button>
          )}
          {p.onTry && (
            <button type="button" className="wallet-opt demo-opt" onClick={p.onTry} disabled={p.busy !== null}>
              {T.chooserRow}
            </button>
          )}
        </div>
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
