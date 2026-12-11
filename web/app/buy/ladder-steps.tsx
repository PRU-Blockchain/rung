// The ladder drawn small: three rising steps under the max slippage line. The same drawing shows the
// levels before a buy and plays the buy on them (trying, filled, not used).

import type { CSSProperties } from "react";

import { APP } from "@/lib/app-copy";
import { type StepState, pctText } from "@/lib/app-logic";

const B = APP.buy;

/** Step heights by order, not to scale: equal levels stand equal, a higher level stands higher, all under the line. */
export function stepHeights(rungsBps: readonly number[]): number[] {
  const distinct = [...new Set(rungsBps)].sort((a, b) => a - b);
  const top = Math.max(1, distinct.length - 1);
  return rungsBps.map((b) => (distinct.length === 1 ? 0.62 : 0.34 + (0.5 * distinct.indexOf(b)) / top));
}

function Check() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function LadderSteps(p: {
  mode: "ghost" | "loading" | "ready";
  rungsBps?: readonly number[];
  capBps?: number;
  states?: readonly StepState[] | null;
  /** Changes when a new ladder arrives, so the steps rise again. */
  drawKey?: string;
}) {
  const rungs = p.rungsBps ?? [0, 0, 0];
  const heights = p.mode === "ready" ? stepHeights(rungs) : [0.34, 0.59, 0.84];
  return (
    <div className={`lsteps lsteps-${p.mode}${p.states ? " is-live" : ""}`} key={p.drawKey}>
      <div className="lsteps-line" aria-hidden="true">
        {p.mode === "ready" && p.capBps !== undefined && (
          <span>
            {APP.buy.card.maxShort} {pctText(p.capBps)}
          </span>
        )}
      </div>
      <ol aria-label={B.ladderHeading}>
        {[0, 1, 2].map((i) => {
          const state = p.states?.[i];
          const style = { "--h": heights[i], "--i": i } as CSSProperties;
          return (
            <li key={i} className={state ? `ls ls-${state}` : "ls"} style={style}>
              <span className="ls-pct">{p.mode === "ready" ? pctText(rungs[i]) : " "}</span>
              <span className="ls-col" aria-hidden="true">
                <span className="ls-bar">{state === "filled" && <Check />}</span>
              </span>
              <span className="ls-n">
                {B.rung(i + 1)}
                {state && <span className="ls-state"> · {B.steps[state]}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
