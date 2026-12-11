"use client";

// Form parts both app pages use: a labelled field, the token field with its Paste button, and the
// box that says what went wrong with an API call.

import { useEffect, useRef, useState, type ReactNode } from "react";

import { APP } from "@/lib/app-copy";
import { type ApiFailure, describeApiError, parseMint } from "@/lib/app-logic";

export function Field({ label, id, error, help, children }: { label: string; id: string; error?: string | null; help?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? (
        <p id={`${id}-help`} className="field-error" role="alert">
          {error}
        </p>
      ) : help ? (
        <p id={`${id}-help`} className="field-help">
          {help}
        </p>
      ) : null}
    </div>
  );
}

/** The token field with a Paste button; a pasted pump.fun or explorer link keeps only the mint. */
/** A long address shown whole while the field has focus; shortened in the middle otherwise, so it never runs out of the box. */
export const middleShort = (v: string) => (v.length > 26 ? `${v.slice(0, 10)}…${v.slice(-10)}` : v);

export function MintInput(p: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  invalid: boolean;
  disabled?: boolean;
  autoFocusDesktop?: boolean;
  placeholder?: string;
}) {
  const [pasteMsg, setPasteMsg] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  // On a desktop (a fine pointer), the page opens with the cursor in this field; a phone does not get its keyboard pushed up.
  useEffect(() => {
    if (p.autoFocusDesktop && ref.current && ref.current.value === "" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) ref.current.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the field first appears
  }, []);
  const tidy = (text: string) => {
    const m = parseMint(text);
    return m.kind === "ok" ? m.value : text.trim();
  };
  const paste = async () => {
    setPasteMsg(null);
    try {
      const text = await navigator.clipboard.readText();
      p.onChange(tidy(text));
      p.onBlur?.();
    } catch {
      setPasteMsg(APP.pasteFailed);
    }
  };
  return (
    <>
      <div className="with-btn">
        <input
          ref={ref}
          id={p.id}
          className="input mono"
          title={p.value || undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={p.placeholder ?? APP.tokenPlaceholder}
          value={focused ? p.value : middleShort(p.value)}
          onFocus={() => setFocused(true)}
          onChange={(e) => p.onChange(e.target.value)}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (text) {
              e.preventDefault();
              p.onChange(tidy(text));
            }
          }}
          onBlur={() => {
            setFocused(false);
            p.onBlur?.();
          }}
          aria-invalid={p.invalid}
          aria-describedby={`${p.id}-help`}
          disabled={p.disabled}
        />
        <button type="button" className="btn paste-btn" onClick={paste} disabled={p.disabled}>
          {APP.paste}
        </button>
      </div>
      {pasteMsg && <p className="field-help">{pasteMsg}</p>}
    </>
  );
}

export function ErrorBox({ failure, onRetry }: { failure: ApiFailure; onRetry?: () => void }) {
  const e = describeApiError(failure);
  return (
    <div className="error-box" role="alert">
      <p>{e.title}</p>
      {e.detail && (
        <p className="small">
          {APP.api.serverSaid} <span className="mono">{e.detail}</span>
        </p>
      )}
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          {APP.retry}
        </button>
      )}
    </div>
  );
}
