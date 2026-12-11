import type { Metadata } from "next";

import { APP } from "@/lib/app-copy";

import { AppFoot, AppNav } from "../app-shell";
import BuyApp from "./buy-app";
import StairsBackdrop from "../stairs-backdrop";

// The buy card on its own (the README and posts link to rungbot.xyz/buy); the home page shows the same card.
export const metadata: Metadata = {
  title: APP.buy.metaTitle,
  description: APP.lead,
  openGraph: { title: APP.buy.metaTitle, description: APP.lead, url: "/buy", images: ["/icon.png"] },
};

export default function BuyPage() {
  return (
    <>
      <AppNav current="buy" />
      <main>
        <section className="stage">
          <StairsBackdrop />
          <div className="wrap">
            <h1 className="stage-claim">{APP.headline}</h1>
            <div className="stage-card">
              <BuyApp />
            </div>
            <p className="stage-fine">{APP.fineprint}</p>
          </div>
        </section>
      </main>
      <AppFoot />
    </>
  );
}
