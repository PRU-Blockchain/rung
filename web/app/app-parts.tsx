"use client";

// Form parts both app pages use: a labelled field, the token field with its Paste button, and the
// box that says what went wrong with an API call.

import { useState, type ReactNode } from "react";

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
export function MintInput(p: { id: string; value: string; onChange: (v: string) => void; onBlur?: () => void; invalid: boolean; disabled?: boolean }) {
  const [pasteMsg, setPasteMsg] = useState<string | null>(null);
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
          id={p.id}
          className="input mono"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={APP.tokenPlaceholder}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (text) {
              e.preventDefault();
              p.onChange(tidy(text));
            }
          }}
          onBlur={p.onBlur}
          aria-invalid={p.invalid}
          aria-describedby={`${p.id}-help`}
          disabled={p.disabled}
        />
        <button type="button" className="btn" onClick={paste} disabled={p.disabled}>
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
