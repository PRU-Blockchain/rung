// The ladder drawn small: three rising steps under the max slippage line. The same drawing shows the
// levels before a buy and plays the buy on them (trying, passed, paused, filled, not used).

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

function Pause() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.5 4v8M10.5 4v8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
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
  /** The buy is still running: a "tried" level is one the price has passed, not one of a finished buy. */
  running?: boolean;
  /** The price is past every level or the max slippage: the open level sends nothing while it stays there. */
  held?: boolean;
  /** A young curve's levels being typed: each percent becomes a small field over its step (lib/custom-levels.ts). */
  edit?: {
    texts: readonly string[];
    errors: readonly (string | null)[];
    onText: (i: number, v: string) => void;
    /** Enter or Escape in a field: the editor closes (as "Done"). */
    onClose?: () => void;
    disabled: boolean;
    /** Id of the line that says what is wrong. */
    describedBy?: string;
  } | null;
}) {
  const rungs = p.rungsBps ?? [0, 0, 0];
  const heights = p.mode === "ready" ? stepHeights(rungs) : [0.34, 0.59, 0.84];
  const edit = p.mode === "ready" ? (p.edit ?? null) : null;
  return (
    <div className={`lsteps lsteps-${p.mode}${p.states ? " is-live" : ""}${edit ? " is-editing" : ""}`} key={p.drawKey}>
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
          // The look and the label: a passed level and a held one are drawn apart from the level being tried.
          const look = state === "tried" && p.running ? "passed" : state === "open" && p.held ? "held" : state;
          const style = { "--h": heights[i], "--i": i } as CSSProperties;
          return (
            <li key={i} className={look ? `ls ls-${look}` : "ls"} style={style}>
              {edit ? (
                <span className="ls-pct ls-field">
                  <input
                    id={`level-${i + 1}`}
                    className="ls-input num"
                    inputMode="decimal"
                    autoComplete="off"
                    value={edit.texts[i] ?? ""}
                    onChange={(e) => edit.onText(i, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === "Escape") edit.onClose?.();
                    }}
                    aria-label={B.levels.inputLabel(i + 1)}
                    aria-invalid={edit.errors[i] !== null}
                    aria-describedby={edit.errors[i] !== null ? edit.describedBy : undefined}
                    disabled={edit.disabled}
                  />
                  <span aria-hidden="true">%</span>
                </span>
              ) : (
                <span className="ls-pct">{p.mode === "ready" ? pctText(rungs[i]) : " "}</span>
              )}
              <span className="ls-col" aria-hidden="true">
                <span className="ls-bar">
                  {state === "filled" && <Check />}
                  {look === "held" && <Pause />}
                </span>
              </span>
              <span className="ls-n">
                {B.rung(i + 1)}
                {look && <span className="ls-state"> · {B.steps[look]}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
