// The pages' calls to the site's own backend (/api/...): a GET that never throws (it returns the
// answer or what went wrong, for lib/app-logic.ts `describeApiError`) and one balance read through
// the backend's RPC proxy. `fetch` can be passed in (tests).

import type { ApiFailure } from "./app-logic.ts";

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type ApiResult<T> = { ok: true; data: T } | ({ ok: false } & ApiFailure);

const DEFAULT_TIMEOUT_MS = 25_000;

/** GET a JSON route. Every backend error is `{ error }` (service/README.md). */
export async function getJson<T>(
  path: string,
  opt: { signal?: AbortSignal; timeoutMs?: number; fetchFn?: FetchFn } = {},
): Promise<ApiResult<T>> {
  const fetchFn = opt.fetchFn ?? ((i, init) => fetch(i, init));
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), opt.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opt.signal ? AbortSignal.any([opt.signal, timer.signal]) : timer.signal;
  let res: Response;
  try {
    res = await fetchFn(path, { signal, headers: { accept: "application/json" }, cache: "no-store" });
  } catch (e) {
    clearTimeout(timeout);
    if (opt.signal?.aborted) throw e; // the caller cancelled: not a failure to show
    return { ok: false, status: 0, timeout: timer.signal.aborted };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    clearTimeout(timeout);
    if (opt.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return res.ok ? { ok: false, status: -1 } : { ok: false, status: res.status, timeout: timer.signal.aborted };
  }
  clearTimeout(timeout);
  if (!res.ok) {
    const error = (body as { error?: unknown } | null)?.error;
    return { ok: false, status: res.status, error: typeof error === "string" ? error : undefined };
  }
  return { ok: true, data: body as T };
}

/** The wallet's balance in lamports through POST /api/rpc (getBalance is on its allow-list), or null. */
export async function getBalance(address: string, fetchFn: FetchFn = (i, init) => fetch(i, init)): Promise<bigint | null> {
  try {
    const res = await fetchFn("/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [address, { commitment: "confirmed" }] }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { result?: { value?: unknown } };
    const v = body?.result?.value;
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null;
  } catch {
    return null;
  }
}

/** Worth asking again without telling the user: no answer, a busy or failing server. Not a 4xx with a reason. */
export const isPassing = (f: { status: number; timeout?: boolean }): boolean => !f.timeout && (f.status === 0 || f.status === 429 || f.status >= 500);

/** `getJson`, asked again up to twice (after 0.6 s and 1.5 s) when the failure is a passing one. */
export async function getJsonSteady<T>(
  path: string,
  opt: { signal?: AbortSignal; timeoutMs?: number; fetchFn?: FetchFn; wait?: (ms: number) => Promise<void> } = {},
): Promise<ApiResult<T>> {
  const wait = opt.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let r = await getJson<T>(path, opt);
  for (const ms of [600, 1500]) {
    if (r.ok || !isPassing(r)) return r;
    await wait(ms);
    if (opt.signal?.aborted) throw new DOMException("aborted", "AbortError");
    r = await getJson<T>(path, opt);
  }
  return r;
}
