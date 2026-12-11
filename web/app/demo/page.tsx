import type { Metadata } from "next";

import { APP } from "@/lib/app-copy";

// rungbot.xyz/demo: the home page itself; its buy card sees the address and plays "Watch a real buy" at once
// (app/buy/buy-app.tsx, lib/demo-play.ts isDemoPath).
export const metadata: Metadata = {
  title: APP.buy.demo.metaTitle,
  description: APP.buy.demo.metaDescription,
  openGraph: { title: APP.buy.demo.metaTitle, description: APP.buy.demo.metaDescription, url: "/demo", images: ["/icon.png"] },
};

export { default } from "../page";
