import Link from "next/link";

import { APP } from "@/lib/app-copy";

import { AppFoot, AppNav } from "./app-shell";

// Any address the site does not have (and /dev/states on the hosted site): the site's frame, one line, the way back.
export default function NotFound() {
  const N = APP.notFound;
  return (
    <>
      <AppNav current="other" />
      <main className="tool">
        <div className="wrap narrow not-found">
          <h1 className="tool-title">{N.title}</h1>
          <p className="not-found-links">
            <Link className="btn primary" href="/">
              {N.buy}
            </Link>
            <Link className="btn" href="/replay">
              {N.replay}
            </Link>
          </p>
        </div>
      </main>
      <AppFoot />
    </>
  );
}
