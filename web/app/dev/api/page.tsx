"use client";

// Temporary: proves that the /api routes are wired (GET /api/config). To be deleted with the real UI.

import { useEffect, useState } from "react";

export default function ApiConfigCheck() {
  const [text, setText] = useState("loading /api/config ...");
  useEffect(() => {
    fetch("/api/config")
      .then(async (r) => setText(`HTTP ${r.status}\n${JSON.stringify(await r.json(), null, 2)}`))
      .catch((e: unknown) => setText(`failed: ${e instanceof Error ? e.message : String(e)}`));
  }, []);
  return <pre>{text}</pre>;
}
