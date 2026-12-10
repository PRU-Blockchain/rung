import type { Metadata } from "next";
import { Suspense } from "react";

import { APP } from "@/lib/app-copy";

import { AppFoot, AppHead, AppNav } from "../app-shell";
import "../tool.css";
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
        <div className="wrap">
          <AppHead compact />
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
