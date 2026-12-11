import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { APP } from "@/lib/app-copy";
import { COPY } from "@/lib/copy";
import { MAX_SIGNATURES, getCounter, type CounterData } from "@/lib/counter";
import { isModeRung } from "@/lib/rungs";
import { STATUS, explorerAddress, explorerTx } from "@/lib/status";

import { AppFoot, AppNav } from "./app-shell";
import BuyApp from "./buy/buy-app";
import HowItWorks from "./how-it-works";
import StageMedia from "./stage-media";

// The home page is the buy card (Dec 11, 2026): the card first, then how it works in three drawings,
// the numbers, the way to Replay and the source, and the counter for whoever wants to check.

/** Rows of "Recent buys" on the page; the full list is on Solana Explorer. */
const RECENT_SHOWN = 5;
const NETWORK_LABEL = STATUS.network === "mainnet-beta" ? "mainnet" : STATUS.network;
const H = COPY.home;

function NetworkPill() {
  return (
    <span className="pill">
      <i />
      {NETWORK_LABEL}
    </span>
  );
}

const sol = (lamports: number) => `${(lamports / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, "")} SOL`;
const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Home() {
  const proof = [
    { ...H.replayed, source: H.sourceReplay },
    ...COPY.band.slice(0, 2).map((b) => ({ ...b, source: H.sourceNumbers })),
  ];
  return (
    <>
      <AppNav current="buy" />
      <main id="top">
        <section className="stage">
          <StageMedia />
          <div className="wrap">
            <h1 className="stage-claim">{APP.headline}</h1>
            <p className="stage-sub">{APP.subline}</p>
            <div className="stage-card">
              <BuyApp />
            </div>
            <p className="stage-fine">
              {APP.proof} {APP.roomNote}
            </p>
          </div>
        </section>

        <section className="block how" aria-labelledby="how-h">
          <div className="wrap">
            <h2 id="how-h">{H.howHeading}</h2>
            <HowItWorks />
          </div>
        </section>

        <section className="block proof" aria-label={H.proofLabel}>
          <div className="wrap">
            <ul className="strip">
              {proof.map((b) => (
                <li key={b.big}>
                  <b>{b.big}</b>
                  <span>{b.text}</span>
                  {b.small && <small>{b.small}</small>}
                  <a className="strip-src" href={b.source} rel="noopener noreferrer">
                    {H.sourceLabel}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="block go" aria-label={APP.nav.label}>
          <div className="wrap">
            <Link className="go-card" href="/replay">
              <span className="go-title">
                {H.replayLink} <Arrow />
              </span>
              <span className="go-text">{H.replayText}</span>
            </Link>
            <a className="go-card" href={STATUS.repoUrl} rel="noopener noreferrer">
              <span className="go-title">
                {H.githubLink} <Arrow />
              </span>
              <span className="go-text">{H.githubText}</span>
            </a>
          </div>
        </section>

        <section className="block" id="tech" aria-label={COPY.techHeading}>
          <div className="wrap">
            <details className="fold tech">
              <summary>{COPY.techHeading}</summary>
              <div className="fold-body">
                <Suspense
                  fallback={
                    <CounterSection>
                      <p className="small">{COPY.counterLoading}</p>
                    </CounterSection>
                  }
                >
                  <Live />
                </Suspense>
              </div>
            </details>
          </div>
        </section>
      </main>
      <AppFoot />
    </>
  );
}

function CounterSection({ children }: { children: ReactNode }) {
  return (
    <div id="counter">
      <h3 className="tech-h">
        {COPY.counterHeading} <NetworkPill />
      </h3>
      {children}
    </div>
  );
}

async function Live() {
  const result = await getCounter();
  if (!result.ok) {
    return (
      <CounterSection>
        <p className="warn">
          {COPY.counterUnavailable}. {COPY.lastRead} {result.lastGood ? utc(result.lastGood.readAt) : COPY.neverRead}.
        </p>
        {result.lastGood && <CounterBody d={result.lastGood} />}
      </CounterSection>
    );
  }
  return (
    <CounterSection>
      <CounterBody d={result.data} />
    </CounterSection>
  );
}

/** "bought on rung 1 (1%)"; a rung that belongs to no mode says so: "(0.01%, custom rungs)". */
function recentResult(r: CounterData["recent"][number]): string {
  if (r.outcome !== "bought") return COPY.notBought;
  const index = r.rungIndex ?? 0;
  const bps = r.rungBps ?? 0;
  return COPY.boughtOn(index + 1, isModeRung(index, bps) ? pct(bps) : `${pct(bps)}, ${COPY.customRungs}`);
}

/** Direct buys (buy_direct): only buys land, so there is no "not bought" count here. */
function DirectBuys({ d }: { d: CounterData["direct"] }) {
  return (
    <>
      <h3>{COPY.directHeading}</h3>
      <p>{COPY.directLine(d.buys, d.onPools)}</p>
      {d.rungs.length > 0 && (
        <p>
          {COPY.directLevels}: {d.rungs.map((r) => `${COPY.directLevel(r.rungIndex + 1, pct(r.rungBps))}: ${r.buys}`).join(" · ")}
        </p>
      )}
      <p className="small">
        {COPY.directOnlyBuys}
        {d.failedBuys > 0 && ` ${COPY.directFailed(d.failedBuys)}`}
      </p>
      {d.recent.length === 0 ? (
        <p>{COPY.directRecentEmpty}</p>
      ) : (
        <div className="tablewrap">
          <table className="recent">
            <caption className="small direct-caption">{COPY.directRecentHeading}</caption>
            <thead>
              <tr>
                {COPY.directRecentHeader.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.recent.slice(0, RECENT_SHOWN).map((r) => (
                <tr key={r.signature}>
                  <td>{r.time === null ? "–" : utc(r.time * 1000)}</td>
                  <td>{COPY.directLevel(r.rungIndex + 1, pct(r.rungBps))}</td>
                  <td>
                    <a className="mono" href={explorerTx(r.signature)} rel="noopener noreferrer">
                      {r.signature.slice(0, 8)}… ({COPY.explorer})
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function CounterBody({ d }: { d: CounterData }) {
  const L = COPY.labels;
  const more: [string, string][] = [
    [L.openedOnPools, String(d.openedOnPools)],
    [L.cancelled, String(d.cancelled)],
    ...(d.stillOpen ? [[L.open, String(d.stillOpen)] as [string, string]] : []),
    [L.avgRung, d.avgRungBps === null ? "–" : pct(d.avgRungBps)],
    [L.doubleBuys, String(d.doubleBuys)],
    [L.feesTotal, sol(d.feesLamports.total)],
    [L.feesOpen, sol(d.feesLamports.openOrder)],
    [L.feesTries, sol(d.feesLamports.tryRung)],
    [L.feesOther, sol(d.feesLamports.refundCancel)],
  ];
  return (
    <>
      <p className="counter-sum">
        <b>{COPY.counterSummary(d.opened, d.direct.buys, NETWORK_LABEL)}</b>
      </p>
      <p className="small">{COPY.counterByTeam}</p>

      <h3>{COPY.classicHeading}</h3>
      <div className="tiles">
        <div className="tile">
          <span className="v">{d.opened}</span>
          <span className="k">{L.opened}</span>
        </div>
        <div className="tile">
          <span className="v">{d.filled}</span>
          <span className="k">{L.filled}</span>
        </div>
        <div className="tile">
          <span className="v">{d.notBought}</span>
          <span className="k">{L.notBought}</span>
        </div>
      </div>
      <p className="caveat">
        {COPY.counterNote}
        {STATUS.network === "devnet" && ` ${COPY.counterNoteDevnet}`}
      </p>

      <details className="fold">
        <summary>{COPY.counterMore}</summary>
        <div className="fold-body">
          <dl className="stats">
            {more.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <p className="small gap-top">{COPY.doubleBuyDefinition}</p>
          <p className="small">
            {COPY.failedTriesLine(d.failedTries.slippage, d.failedTries.orderFilled, d.failedTries.other)}
          </p>
          <h3>{COPY.rungDistHeading}</h3>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  {COPY.rungDistHeader.map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="num">
                {d.rungs.map((r) => (
                  <tr key={`${r.rungIndex}:${r.rungBps}`}>
                    <td>{r.rungIndex + 1}</td>
                    <td>{pct(r.rungBps)}</td>
                    <td>{r.buys}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small gap-top">
            {COPY.readLine(utc(d.readAt), MAX_SIGNATURES, d.signaturesRead, d.programTransactions.total, d.programTransactions.failed)}
            {d.transactionsSkipped > 0 && ` ${COPY.skippedLine(d.transactionsSkipped)}`}
            {d.eventsWithoutOpenInWindow > 0 && ` ${COPY.orphanLine(d.eventsWithoutOpenInWindow)}`}
          </p>
        </div>
      </details>

      <h3>{COPY.recentHeading}</h3>
      {d.recent.length === 0 ? (
        <p>{COPY.recentEmpty}</p>
      ) : (
        <div className="tablewrap">
          <table className="recent">
            <thead>
              <tr>
                {COPY.recentHeader.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.recent.slice(0, RECENT_SHOWN).map((r) => (
                <tr key={r.signature}>
                  <td>{r.time === null ? "–" : utc(r.time * 1000)}</td>
                  <td>{recentResult(r)}</td>
                  <td>
                    <a className="mono" href={explorerTx(r.signature)} rel="noopener noreferrer">
                      {r.signature.slice(0, 8)}… ({COPY.explorer})
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <DirectBuys d={d.direct} />
      <p className="small more-link">
        <a href={explorerAddress(STATUS.programId)} rel="noopener noreferrer">
          {COPY.explorerAll}
        </a>
      </p>
    </>
  );
}
