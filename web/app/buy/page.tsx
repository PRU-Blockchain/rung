import type { Metadata } from "next";

import { APP } from "@/lib/app-copy";

import { AppFoot, AppNav } from "../app-shell";
import "../tool.css";
import BuyApp from "./buy-app";

export const metadata: Metadata = {
  title: APP.buy.metaTitle,
  description: APP.lead,
  openGraph: { title: APP.buy.metaTitle, description: APP.lead, url: "/buy", images: ["/icon.png"] },
};

export default function BuyPage() {
  return (
    <>
      <AppNav current="buy" />
      <main className="tool">
        <div className="wrap">
          <BuyApp />
        </div>
      </main>
      <AppFoot />
    </>
  );
}
