"use client";

// Behind the first screen: the stairs video (public/bg, a green light climbing a dark staircase), full width,
// muted, looping, under the card. Wide screens only, and only when motion is welcome; otherwise, and if the
// video cannot play, the drawn stairs (app/stairs-backdrop.tsx) stay. The two are never shown together.

import { useEffect, useState } from "react";

import StairsBackdrop from "./stairs-backdrop";

type Mode = "svg" | "video" | "failed";

export default function StageMedia() {
  const [mode, setMode] = useState<Mode>("svg");

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 901px)");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pick = () => setMode((m) => (m === "failed" ? m : wide.matches && !still.matches ? "video" : "svg"));
    const t = setTimeout(pick, 0);
    wide.addEventListener("change", pick);
    still.addEventListener("change", pick);
    return () => {
      clearTimeout(t);
      wide.removeEventListener("change", pick);
      still.removeEventListener("change", pick);
    };
  }, []);

  return (
    <div className={`stage-media is-${mode}`} aria-hidden="true">
      {mode !== "video" && <StairsBackdrop />}
      {mode === "video" && (
        <video className="stage-video" autoPlay muted loop playsInline preload="metadata" poster="/bg/stairs-poster.jpg" tabIndex={-1} onError={() => setMode("failed")}>
          <source src="/bg/stairs.webm" type="video/webm" />
          {/* the last source failing means no video at all */}
          <source src="/bg/stairs.mp4" type="video/mp4" onError={() => setMode("failed")} />
        </video>
      )}
      <div className="stage-veil" />
    </div>
  );
}
