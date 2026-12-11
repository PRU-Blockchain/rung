// Behind the first screen: flat outlines of stairs on both sides, rising toward the middle. Faint lines in the
// site's own colours, one faint green tread that climbs now and then. The middle (the card and the claim) is
// masked out in CSS (.stairs in globals.css); hidden on narrow screens; still with reduced motion.

import type { CSSProperties } from "react";

interface Flight {
  x: number;
  y: number;
  w: number;
  h: number;
  n: number;
  back?: boolean;
  glint?: boolean;
}

// viewBox 600 x 800 for each side; the right side is the left one mirrored.
const FLIGHTS: Flight[] = [
  { x: 30, y: 790, w: 72, h: 58, n: 9, glint: true },
  { x: -70, y: 610, w: 48, h: 40, n: 12, back: true },
  { x: 250, y: 800, w: 40, h: 32, n: 6, back: true },
];

function Side() {
  let i = 0;
  return (
    <svg viewBox="0 0 600 800" preserveAspectRatio="xMinYMax slice" aria-hidden="true" focusable="false">
      {FLIGHTS.map((f, k) => (
        <g key={k}>
          {Array.from({ length: f.n }, (_, s) => {
            const x = f.x + s * f.w;
            const y = f.y - s * f.h;
            const style = { "--i": i++ } as CSSProperties;
            // one step: up the riser, along the tread
            return <path key={s} className={f.back ? "st back" : "st"} d={`M${x} ${y}V${y - f.h}H${x + f.w}`} style={style} />;
          })}
          {f.glint &&
            Array.from({ length: f.n }, (_, s) => {
              const x = f.x + s * f.w;
              const y = f.y - (s + 1) * f.h;
              const style = { "--i": s, "--n": f.n } as CSSProperties;
              return <path key={`g${s}`} className="glint" d={`M${x + 6} ${y}H${x + f.w - 6}`} style={style} />;
            })}
        </g>
      ))}
    </svg>
  );
}

export default function StairsBackdrop({ faint = false }: { faint?: boolean }) {
  return (
    <div className={faint ? "stairs faint" : "stairs"} aria-hidden="true">
      <Side />
      <Side />
    </div>
  );
}
