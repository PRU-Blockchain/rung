// The frame of every page: the top bar (the logo, Buy, Replay, GitHub), the footer, and the small
// pieces the pages share (network tag, "Data by CoinGecko API").

import Link from "next/link";

import { APP } from "@/lib/app-copy";
import { COPY } from "@/lib/copy";
import { STATUS, explorerAddress } from "@/lib/status";

export type AppPage = "buy" | "replay" | "other";

/** The logo, from its one file (public/rung-icon.svg), so a new logo needs no code change. */
export function Logo({ size = 26 }: { size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element -- a 26 px SVG: nothing for the image optimiser to do
  return <img className="logo" src="/rung-icon.svg" alt="" width={size} height={size} />;
}

export function AppNav({ current }: { current: AppPage }) {
  const link = (page: AppPage, href: string, label: string) => (
    <Link href={href} aria-current={current === page ? "page" : undefined}>
      {label}
    </Link>
  );
  return (
    <header className="nav">
      <div className="wrap">
        <Link className="brand" href="/" aria-label="Rung, buy page">
          <Logo />
          Rung
        </Link>
        <nav className="nav-links" aria-label={APP.nav.label}>
          {link("buy", "/", APP.nav.buy)}
          {link("replay", "/replay", APP.nav.replay)}
          <a href={STATUS.repoUrl} rel="noopener noreferrer">
            {APP.nav.github}
          </a>
        </nav>
      </div>
    </header>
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
  const H = COPY.home;
  return (
    <footer className="foot">
      <div className="wrap">
        <p>
          <DataBy /> ·{" "}
          <a href={STATUS.repoUrl} rel="noopener noreferrer">
            {COPY.footerRepo}
          </a>{" "}
          · {COPY.footerOpenSource}, {COPY.footerLicense} {STATUS.license} · {STATUS.audit}
        </p>
        <p>
          {COPY.footerProgram} ({STATUS.network}):{" "}
          <a className="mono" href={explorerAddress(STATUS.programId)} rel="noopener noreferrer">
            {STATUS.programId}
          </a>
        </p>
        <p>
          {COPY.footerTeam} {STATUS.team} · {COPY.footerContact}{" "}
          <a href={STATUS.contact.url} rel="noopener noreferrer">
            {STATUS.contact.handle}
          </a>
        </p>
        {(STATUS.apkUrl || STATUS.videoUrl) && (
          <p className="foot-old">
            {H.earlier}{" "}
            {STATUS.apkUrl && (
              <a href={STATUS.apkUrl} rel="noopener noreferrer">
                {H.androidApp}
              </a>
            )}
            {STATUS.apkUrl && STATUS.videoUrl && " · "}
            {STATUS.videoUrl && (
              <a href={STATUS.videoUrl} rel="noopener noreferrer">
                {H.video}
              </a>
            )}
          </p>
        )}
      </div>
    </footer>
  );
}
