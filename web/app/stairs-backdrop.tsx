// Behind the first screen: stairs on both sides, rising toward the middle. Each step has a body that fades to
// the floor, a thin top face drawn lighter and set back (so the stairs have depth), and a lit front edge. On
// the main flight a green light climbs step by step and leaves a short afterglow on each edge. The middle (the
// card and the claim) and the bottom are masked out in CSS (.stairs in globals.css); hidden on narrow
// screens; still with reduced motion.

import type { CSSProperties } from "react";

interface Flight {
  x: number;
  y: number;
  w: number;
  h: number;
  n: number;
  /** how far the top face is set back (up and to the right), for depth */
  d: number;
  back?: boolean;
  glint?: boolean;
}

// viewBox 600 x 800 for each side; the right side is the left one mirrored. Back flights first, so the main one
// is drawn over them.
const FLIGHTS: Flight[] = [
  { x: -70, y: 600, w: 48, h: 40, n: 12, d: 6, back: true },
  { x: 250, y: 812, w: 40, h: 32, n: 6, d: 5, back: true },
  { x: 0, y: 812, w: 46, h: 60, n: 8, d: 9, glint: true },
];

function Side() {
  let i = 0;
  return (
    <svg viewBox="0 0 600 800" preserveAspectRatio="xMinYMax slice" aria-hidden="true" focusable="false">
      {FLIGHTS.map((f, k) => (
        <g key={k} className={f.back ? "flight back" : "flight"}>
          {Array.from({ length: f.n }, (_, s) => {
            const x = f.x + s * f.w;
            const top = f.y - (s + 1) * f.h;
            const style = { "--i": i++, "--s": s, "--n": f.n } as CSSProperties;
            return (
              <g key={s} className="step" style={style}>
                <rect className="riser" x={x} y={top} width={f.w} height={820 - top} />
                <path className="tread" d={`M${x} ${top}L${x + f.d} ${top - f.d * 0.7}H${x + f.w + f.d}L${x + f.w} ${top}Z`} />
                <path className="edge" d={`M${x} ${top + f.h}V${top}H${x + f.w}`} />
                {f.glint && <path className="glint" d={`M${x + 1} ${top}H${x + f.w - 1}`} />}
              </g>
            );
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
