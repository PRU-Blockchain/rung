import type { Metadata } from "next";
import { Suspense } from "react";

import { APP } from "@/lib/app-copy";

import { AppFoot, AppNav } from "../app-shell";
import StairsBackdrop from "../stairs-backdrop";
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
        <StairsBackdrop faint />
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
