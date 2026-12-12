"use client";

// /replay: no wallet. A token's latest real buys (GET /api/replay) checked again under Rung Auto
// and the market-cap table. /replay?mint=... opens the page with that token, so a result can be
// shared as a link. The result leads with the two rules side by side, drawn as bars.

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type CSSProperties, type FormEvent } from "react";

import { getJsonSteady } from "@/lib/app-api";
import { APP } from "@/lib/app-copy";
import {
  REPLAY_BUYS,
  type ApiFailure,
  type ReplayAnswer,
  type ReplayResult,
  autoCell,
  explorerAddressUrl,
  explorerTxUrl,
  filledText,
  isReplayEmpty,
  mintFieldError,
  parseMint,
  pctText,
  replayDataText,
  replayEmptyNotice,
  replaySummaryText,
  solFloatText,
  tableCell,
  venueText,
} from "@/lib/app-logic";

import { ErrorBox, MintInput } from "../app-parts";
import { DataBy } from "../app-shell";

const R = APP.replay;

export default function ReplayApp() {
  const params = useSearchParams();
  const fromUrl = params.get("mint") ?? "";
  // A new address in the URL (a shared link, back / forward) starts the page over with that token.
  return <Replay key={fromUrl} fromUrl={fromUrl} />;
}

type View = { status: "idle" } | { status: "loading" } | { status: "ok"; data: ReplayAnswer } | { status: "error"; failure: ApiFailure };

function Replay({ fromUrl }: { fromUrl: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [text, setText] = useState(fromUrl);
  const [view, setView] = useState<View>(() => (parseMint(fromUrl).kind === "ok" ? { status: "loading" } : { status: "idle" }));
  const [run, setRun] = useState(0);
  const [copied, setCopied] = useState(false);

  const urlMint = parseMint(fromUrl);
  const mintFromUrl = urlMint.kind === "ok" ? urlMint.value : null;

  useEffect(() => {
    if (!mintFromUrl) return;
    const ctl = new AbortController();
    getJsonSteady<ReplayAnswer>(`/api/replay?mint=${encodeURIComponent(mintFromUrl)}&buys=${REPLAY_BUYS}`, { signal: ctl.signal, timeoutMs: 40_000 })
      .then((r) => setView(r.ok ? { status: "ok", data: r.data } : { status: "error", failure: r }))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [mintFromUrl, run]);

  const typed = parseMint(text);
  // Also for an address that came in through ?mint=: a message as soon as the text is not a token address.
  const error = mintFieldError(text);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (typed.kind !== "ok") return;
    if (typed.value === mintFromUrl) {
      setView({ status: "loading" });
      setRun((n) => n + 1);
    } else {
      router.replace(`${pathname}?mint=${encodeURIComponent(typed.value)}`, { scroll: false });
    }
  };

  // One click on a suggested token: the address goes into the field and the page replays it (the URL starts it over).
  const tryToken = (mint: string) => {
    setText(mint);
    router.replace(`${pathname}?mint=${encodeURIComponent(mint)}`, { scroll: false });
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* the address bar still has it */
    }
  };

  return (
    <>
      <form className="replay-form" onSubmit={submit} noValidate aria-label={R.heading}>
        <label htmlFor="mint" className="box-label">
          {APP.tokenLabel}
        </label>
        <div className="replay-row">
          <div className="replay-input">
            <MintInput id="mint" value={text} onChange={setText} invalid={Boolean(error)} />
          </div>
          <button type="submit" className="btn primary" disabled={view.status === "loading"}>
            {R.button}
          </button>
        </div>
        <p id="mint-help" className={error ? "field-error" : "field-help"} role={error ? "alert" : undefined}>
          {error ?? APP.tokenHelp}
        </p>
      </form>

      {view.status === "loading" && <ReplaySkeleton />}
      {view.status === "error" && (
        <ErrorBox
          failure={view.failure}
          onRetry={() => {
            setView({ status: "loading" });
            setRun((n) => n + 1);
          }}
        />
      )}
      {view.status === "ok" && <ReplayResultView data={view.data} copied={copied} onCopy={copyLink} onTry={tryToken} />}
    </>
  );
}

function ReplaySkeleton() {
  return (
    <div className="result" aria-busy="true">
      <p className="tool-note" role="status">
        {R.loading}
      </p>
      <div className="rules">
        {[0, 1].map((i) => (
          <div key={i} className="rule skeleton" aria-hidden="true" />
        ))}
      </div>
    </div>
  );
}

/** One rule's two numbers as bars: the share of buys filled, and the ceiling against the larger of the two rules'. */
function RuleCard({ name, t, maxSol, lead }: { name: string; t: ReplayResult["rungAuto"]; maxSol: number; lead: boolean }) {
  const fill = t.fillRate !== null && Number.isFinite(t.fillRate) ? Math.max(0, Math.min(1, t.fillRate)) : 0;
  const ceil = maxSol > 0 ? Math.max(0, Math.min(1, t.mostASandwichBotCouldHaveTakenSol / maxSol)) : 0;
  return (
    <article className={`rule${lead ? " lead" : ""}`}>
      <h3>{name}</h3>
      <div className="metric">
        <p>
          <span>{R.filledCol}</span>
          <b className="num">{filledText(t)}</b>
        </p>
        <span className="mbar" aria-hidden="true">
          <i style={{ "--w": fill } as CSSProperties} />
        </span>
      </div>
      <div className="metric">
        <p>
          <span>{R.ceilingCol}</span>
          <b className="num">{solFloatText(t.mostASandwichBotCouldHaveTakenSol)}</b>
        </p>
        <span className="mbar ceil" aria-hidden="true">
          <i style={{ "--w": ceil } as CSSProperties} />
        </span>
      </div>
    </article>
  );
}

export function ReplayResultView({ data, copied, onCopy, onTry }: { data: ReplayAnswer; copied: boolean; onCopy: () => void; onTry?: (mint: string) => void }) {
  const r = data.result;
  const meta = (
    <p className="meta-row">
      <span>{R.venue(venueText(data.venue))}</span>
      <span>{replayDataText(data.data)}</span>
      <DataBy />
      <button type="button" className="link-btn" onClick={onCopy}>
        {copied ? R.copied : R.copyLink}
      </button>
      <span className="sr-only" role="status">
        {copied ? R.copied : ""}
      </span>
    </p>
  );

  if (!r || isReplayEmpty(data)) {
    // without a way to start a replay (the states preview), no button: the notice alone
    const notice = replayEmptyNotice(onTry ? data : { ...data, suggestion: undefined });
    const live = notice.suggestion;
    return (
      <section className="result" aria-label={R.heading}>
        <div className="empty-note">
          <svg className="empty-ic" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="7.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10 9v5M10 6.2v.1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
          <p>{notice.text}</p>
          {live && (
            <button type="button" className="btn small try-live" onClick={() => onTry?.(live.mint)} aria-label={R.tryLiveLabel(live.label)} title={live.mint}>
              {live.label}
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>
        {meta}
      </section>
    );
  }

  const buys = [...(r.buys ?? [])].reverse();
  const maxSol = Math.max(r.rungAuto.mostASandwichBotCouldHaveTakenSol, r.marketCapTable.mostASandwichBotCouldHaveTakenSol);
  return (
    <section className="result" aria-labelledby="summary-h">
      <h2 id="summary-h">{replaySummaryText(r.rungAuto.buys)}</h2>
      {meta}

      <div className="rules">
        <RuleCard name={R.rungAuto} t={r.rungAuto} maxSol={maxSol} lead />
        <RuleCard name={R.mcapTable} t={r.marketCapTable} maxSol={maxSol} lead={false} />
      </div>
      <p className="ceil-note">{R.ceilingNote}</p>

      {data.approximate && (
        <div className="calm-box">
          <p>{R.approximate}</p>
          <ul>
            {(data.approximateReasons.length ? data.approximateReasons : [r.method]).map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}

      <details className="fold slim">
        <summary>{R.rulesHeading}</summary>
        <div className="fold-body">
          <p className="tool-note">{R.rulesNote(r.capBps === null ? null : pctText(r.capBps))}</p>
        </div>
      </details>

      <details className="fold slim">
        <summary>
          {R.buysHeading} ({buys.length})
        </summary>
        <div className="fold-body">
          <div className="tablewrap">
            <table className="buys">
              <thead>
                <tr>
                  <th scope="col">{R.colSlot}</th>
                  <th scope="col">{R.colAmount}</th>
                  <th scope="col">{R.colAuto}</th>
                  <th scope="col">{R.colTable}</th>
                  <th scope="col">{R.colTx}</th>
                </tr>
              </thead>
              <tbody>
                {buys.map((b) => (
                  <tr key={`${b.tx}:${b.slot}`}>
                    <td className="num">{b.slot.toLocaleString("en-US")}</td>
                    <td className="num">{solFloatText(b.sol)}</td>
                    <td className={b.auto.filled ? "ok" : "muted"}>{autoCell(b)}</td>
                    <td className={b.marketCapTable.filled ? "ok" : "muted"}>{tableCell(b)}</td>
                    <td>
                      <a className="mono" href={explorerTxUrl(b.tx, "mainnet")} rel="noopener noreferrer" target="_blank">
                        {b.tx.slice(0, 8)}…
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>

      <details className="fold slim">
        <summary>{APP.technical}</summary>
        <div className="fold-body">
          <dl className="facts-dl">
            <div>
              <dt>{R.techVenue}</dt>
              <dd>
                <a className="mono" href={explorerAddressUrl(data.venueAddress, "mainnet")} rel="noopener noreferrer" target="_blank">
                  {data.venueAddress}
                </a>
              </dd>
            </div>
            <div>
              <dt>{R.techMethod}</dt>
              <dd>{r.method}</dd>
            </div>
            <div>
              <dt>{R.techK}</dt>
              <dd>
                {data.k.source}
                {data.k.value !== null && <span className="mono"> ({data.k.value.toLocaleString("en-US", { maximumFractionDigits: 2 })})</span>}
              </dd>
            </div>
            <div>
              <dt>{R.techSlots}</dt>
              <dd className="num">
                {r.slotRange[0].toLocaleString("en-US")} – {r.slotRange[1].toLocaleString("en-US")}
              </dd>
            </div>
            <div>
              <dt>{R.techSolUsd}</dt>
              <dd className="num">${r.solUsd.toFixed(2)}</dd>
            </div>
          </dl>
        </div>
      </details>
    </section>
  );
}
