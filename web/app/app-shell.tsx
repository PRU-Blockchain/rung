// The frame of the two app pages (/buy, /replay): the top bar with the home page, Buy and Replay,
// and the small pieces both pages show (network tag, "Data by CoinGecko API", the status tags).

import Link from "next/link";
import type { ReactNode } from "react";

import { APP } from "@/lib/app-copy";
import { COPY } from "@/lib/copy";
import { STATUS } from "@/lib/status";

export type AppPage = "buy" | "replay";

function Mark() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M5 2v16M15 2v16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M5 10h10M5 5.5h10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M5 14.5h10" stroke="#FFC233" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function AppNav({ current }: { current: AppPage }) {
  const link = (page: AppPage, href: string, label: string) => (
    <Link href={href} aria-current={current === page ? "page" : undefined}>
      {label}
    </Link>
  );
  return (
    <header className="nav tool-nav">
      <div className="wrap">
        <Link className="brand" href="/" aria-label="Rung, home page">
          <Mark />
          Rung
        </Link>
        <nav className="tool-links" aria-label={APP.nav.label}>
          <Link href="/">{APP.nav.home}</Link>
          {link("buy", "/buy", APP.nav.buy)}
          {link("replay", "/replay", APP.nav.replay)}
        </nav>
      </div>
    </header>
  );
}

/** The product name small on top, the headline as the sentence read first, then the lead and the fine print. */
export function AppHead({ children, compact = false }: { children?: ReactNode; compact?: boolean }) {
  return (
    <div className={compact ? "tool-head compact" : "tool-head"}>
      <h1>
        <span className="tool-name">{APP.name}</span>
        <span className="tool-claim">{APP.headline}</span>
      </h1>
      <p className="tool-lead">{APP.lead}</p>
      <p className="tool-fine">{APP.fineprint}</p>
      <p className="tool-tags">
        <span className="tag">{APP.free}</span>
        <span className="tag">{STATUS.audit}</span>
        {children}
      </p>
    </div>
  );
}

/** "DEVNET" stands out; mainnet is the quiet pill with "real SOL". */
export function NetworkTag({ network }: { network: "devnet" | "mainnet" | null }) {
  if (network === null) return null;
  if (network === "devnet") return <span className="net-devnet">{APP.devnet}</span>;
  return (
    <span className="pill">
      <i />
      {APP.mainnet} · {APP.realSol}
    </span>
  );
}

export function DataBy() {
  return (
    <a className="data-by" href={APP.dataByUrl} rel="noopener noreferrer">
      {APP.dataBy}
    </a>
  );
}

export function AppFoot() {
  return (
    <footer className="foot">
      <div className="wrap">
        <p>
          <DataBy /> ·{" "}
          <a href={STATUS.repoUrl} rel="noopener noreferrer">
            {COPY.footerRepo}
          </a>
        </p>
      </div>
    </footer>
  );
}
