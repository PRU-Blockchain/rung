"use client";

// "How it works" in three small drawings: a token and an amount go in, three levels are measured from
// the token's trades, one signature climbs them until one fills. Each drawing shows its last frame
// until it scrolls into view; then it plays once. With reduced motion it stays on the last frame.

import { useEffect, useRef, useState } from "react";

import { COPY } from "@/lib/copy";

const H = COPY.home;

export default function HowItWorks() {
  const ref = useRef<HTMLOListElement>(null);
  const [play, setPlay] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setPlay(true);
          io.disconnect();
        }
      },
      { threshold: 0.45 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <ol ref={ref} className={`how-steps${play ? " play" : ""}`}>
      <li>
        <svg viewBox="0 0 240 140" aria-hidden="true" className="how-art art-in">
          <rect x="20" y="26" width="200" height="38" rx="10" className="a-box" />
          <rect x="34" y="41" width="120" height="8" rx="4" className="a-type" />
          <rect x="20" y="78" width="200" height="38" rx="10" className="a-box" />
          <text x="34" y="103" className="a-num">
            0.01
          </text>
          <g className="a-sol">
            <rect x="160" y="87" width="48" height="20" rx="10" />
            <text x="184" y="101">
              SOL
            </text>
          </g>
        </svg>
        <p>{H.steps[0]}</p>
      </li>
      <li>
        <svg viewBox="0 0 240 140" aria-hidden="true" className="how-art art-measure">
          <polyline points="16,92 34,84 50,96 66,78 82,88 98,70 114,82 130,64" className="a-trades" />
          {[16, 34, 50, 66, 82, 98, 114, 130].map((x, i) => (
            <circle key={x} cx={x} cy={[92, 84, 96, 78, 88, 70, 82, 64][i]} r="3" className="a-dot" style={{ animationDelay: `${i * 0.08}s` }} />
          ))}
          <path d="M146 78h14" className="a-arrow" />
          <path d="m156 73 5 5-5 5" className="a-arrow" />
          <rect x="172" y="88" width="14" height="28" rx="3" className="a-bar b1" />
          <rect x="192" y="76" width="14" height="40" rx="3" className="a-bar b2" />
          <rect x="212" y="62" width="14" height="54" rx="3" className="a-bar b3" />
        </svg>
        <p>{H.steps[1]}</p>
      </li>
      <li>
        <svg viewBox="0 0 240 140" aria-hidden="true" className="how-art art-climb">
          <path d="M30 34h180" className="a-ceil" />
          <rect x="52" y="86" width="36" height="34" rx="5" className="a-step s1" />
          <rect x="102" y="68" width="36" height="52" rx="5" className="a-step s2" />
          <rect x="152" y="50" width="36" height="70" rx="5" className="a-step s3" />
          <path d="m111 92 6 6 12-13" className="a-check" />
          <circle cx="70" cy="76" r="6" className="a-runner" />
        </svg>
        <p>{H.steps[2]}</p>
      </li>
    </ol>
  );
}
