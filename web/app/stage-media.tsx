"use client";

// Behind the first screen: the stairs video (public/bg/stairs-c3, a front view of a dark staircase with a thin
// green line climbing away) on both sides of the card; the right copy is the mirror and plays in step with the
// left one. Wide screens only. With reduced motion the first frame stands still; if the video cannot load, the
// drawn stairs (app/stairs-backdrop.tsx) stay.

import { useEffect, useRef, useState, type CSSProperties } from "react";

import StairsBackdrop from "./stairs-backdrop";

type Mode = "svg" | "video" | "still" | "failed";

const SRC = "/bg/stairs-c3";
/** How far each copy runs under the card, so the two sides meet behind it. */
const TUCK = 48;

/** The first screen's size and the card's width (layout values, not the box on screen: the card slides in). */
interface Geometry {
  sw: number;
  sh: number;
  cardHalf: number;
}

export default function StageMedia() {
  const [mode, setMode] = useState<Mode>("svg");
  const [geo, setGeo] = useState<Geometry | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const left = useRef<HTMLVideoElement>(null);
  const right = useRef<HTMLVideoElement>(null);

  // Video on wide screens; the still frame with reduced motion; the drawn stairs (hidden in CSS) below 900 px.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 901px)");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pick = () => setMode((m) => (m === "failed" ? m : !wide.matches ? "svg" : still.matches ? "still" : "video"));
    const t = setTimeout(pick, 0);
    wide.addEventListener("change", pick);
    still.addEventListener("change", pick);
    return () => {
      clearTimeout(t);
      wide.removeEventListener("change", pick);
      still.removeEventListener("change", pick);
    };
  }, []);

  // The first screen's size and the card's width, so each side ends just under the card.
  useEffect(() => {
    const stage = box.current?.parentElement;
    const card = stage?.querySelector<HTMLElement>(".stage-card");
    if (!stage || !card) return;
    const measure = () => setGeo({ sw: stage.clientWidth, sh: stage.clientHeight, cardHalf: card.offsetWidth / 2 });
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    ro.observe(card);
    return () => ro.disconnect();
  }, []);

  const placed = geo !== null;

  // The right copy follows the left one's clock; both pause while the first screen is out of view.
  useEffect(() => {
    if (mode !== "video") return;
    const a = left.current;
    const b = right.current;
    const el = box.current;
    if (!a || !b || !el) return;
    let visible = true;
    const align = () => {
      const loop = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 8;
      let gap = Math.abs(a.currentTime - b.currentTime);
      gap = Math.min(gap, loop - gap);
      if (!b.seeking && gap > 0.06) b.currentTime = a.currentTime;
    };
    const timer = setInterval(() => {
      if (!a.paused) align();
    }, 400);
    a.addEventListener("playing", align);
    a.addEventListener("seeked", align);
    const io = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      if (visible) {
        align();
        a.play().catch(() => undefined);
        b.play().catch(() => undefined);
      } else {
        a.pause();
        b.pause();
      }
    });
    io.observe(el);
    return () => {
      clearInterval(timer);
      io.disconnect();
      a.removeEventListener("playing", align);
      a.removeEventListener("seeked", align);
    };
  }, [mode, placed]);

  const fail = () => setMode("failed");
  const sideW = geo ? geo.sw / 2 - geo.cardHalf + TUCK : 0;
  const sides: ["left" | "right", CSSProperties][] = geo
    ? [
        ["left", { left: "0px", top: "0px", width: `${Math.round(sideW)}px`, height: `${Math.round(geo.sh)}px` }],
        ["right", { left: `${Math.round(geo.sw - sideW)}px`, top: "0px", width: `${Math.round(sideW)}px`, height: `${Math.round(geo.sh)}px` }],
      ]
    : [];

  return (
    <div ref={box} className={`stage-media is-${mode}`} aria-hidden="true">
      {(mode === "svg" || mode === "failed") && <StairsBackdrop />}
      {(mode === "video" || mode === "still") && sides.length > 0 && (
        <div className="stage-sides">
          {sides.map(([side, style]) => (
            <div key={side} className={side === "right" ? "stage-side mirror" : "stage-side"} style={style}>
              {mode === "video" ? (
                <video ref={side === "left" ? left : right} autoPlay muted loop playsInline preload="metadata" poster={`${SRC}-poster.jpg`} tabIndex={-1} onError={fail}>
                  <source src={`${SRC}.webm`} type="video/webm" />
                  {/* the last source failing means no video at all */}
                  <source src={`${SRC}.mp4`} type="video/mp4" onError={fail} />
                </video>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- a decorative still behind the card
                <img src={`${SRC}-poster.jpg`} alt="" />
              )}
            </div>
          ))}
        </div>
      )}
      <div className="stage-veil" />
    </div>
  );
}
