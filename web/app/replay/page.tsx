import type { Metadata } from "next";
import { Suspense } from "react";

import { APP } from "@/lib/app-copy";

import { AppFoot, AppNav } from "../app-shell";
import ReplayApp from "./replay-app";

export const metadata: Metadata = {
  title: APP.replay.metaTitle,
  description: APP.lead,
  openGraph: { title: APP.replay.metaTitle, description: APP.lead, url: "/replay", images: ["/icon.png"] },
};

export default function ReplayPage() {
  return (
    <>
      <AppNav current="replay" />
      <main className="tool">
        <div className="replay-sides" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- a decorative still behind the page */}
          <img className="replay-side" src="/bg/stairs-c3-poster.jpg" alt="" />
          {/* eslint-disable-next-line @next/next/no-img-element -- a decorative still behind the page */}
          <img className="replay-side mirror" src="/bg/stairs-c3-poster.jpg" alt="" />
        </div>
        <div className="wrap narrow">
          <h1 className="tool-title">{APP.replay.heading}</h1>
          <p className="tool-sub">{APP.replay.intro}</p>
          {/* The token comes from the address (?mint=), which is only known in the browser. */}
          <Suspense fallback={<p className="tool-note">{APP.configLoading}</p>}>
            <ReplayApp />
          </Suspense>
        </div>
      </main>
      <AppFoot />
    </>
  );
}
