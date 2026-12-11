import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { APP } from "@/lib/app-copy";

import { AppNav } from "../../app-shell";
import StatesPreview from "./states-preview";

// Every state of the buy card, drawn from a fixed example, for looking at the card without a wallet.
// Local development only: a production build answers 404 here.
export const metadata: Metadata = { title: `Rung: ${APP.preview.title}`, robots: { index: false, follow: false } };

export default function StatesPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <>
      <AppNav current="other" />
      <main className="tool">
        <div className="wrap">
          <h1 className="tool-title">{APP.preview.title}</h1>
          <p className="tool-sub">{APP.preview.note}</p>
          <StatesPreview />
        </div>
      </main>
    </>
  );
}
