// Keyed CoinGecko REST client shared by live-window.mjs and live-lag.mjs.
// Key: read ONLY from env COINGECKO_API_KEY, sent ONLY in the header x-cg-pro-api-key; never in a URL, never printed or saved;
// every printed or saved text passes through redact(). Request headers are never logged. Hard stop at maxCalls; >= gapMs between
// calls (default 150); the first 401/403/429 throws Stop (the caller ends the run). Every call is appended to a calls.jsonl log
// (time, ms, path with the cursor shortened, status, rows, file, the response's Date header).
import fs from 'node:fs';
export const PRO_BASE = 'https://pro-api.coingecko.com/api/v3/onchain';
export const WS_URL = 'wss://stream.coingecko.com/v1';
export class Stop extends Error {}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns the key, or exits with a clear message. A non-CoinGecko base (the local mock) is allowed only for 127.0.0.1 / localhost
// and only with a key that starts with "mock-", so that a real key can never be sent anywhere but CoinGecko.
export function getKey(...urls) {
  const KEY = process.env.COINGECKO_API_KEY || '';
  if (KEY.length < 8) { console.error('COINGECKO_API_KEY is not set (put the key in the environment; it is read only from there)'); process.exit(2); }
  for (const u of urls) {
    const h = new URL(u).hostname;
    if (h === 'pro-api.coingecko.com' || h === 'stream.coingecko.com') continue;
    if ((h === '127.0.0.1' || h === 'localhost') && KEY.startsWith('mock-')) continue;
    console.error('refusing to send the key to ' + h + ' (only CoinGecko hosts; a local mock needs a key starting with "mock-")'); process.exit(2);
  }
  return KEY;
}
export const makeRedact = (KEY) => (s) => (KEY ? String(s).split(KEY).join('[REDACTED]') : String(s));

export function makeClient({ base, key, maxCalls, gapMs = 150, logFile, onStatusStop = [401, 403, 429], timeoutMs = 60000 }) {
  const redact = makeRedact(key);
  const st = { n: 0, nextFree: 0, rows: 0, byStatus: {}, stopped: null };
  async function call(pq, { file = null, tag = null } = {}) {
    if (st.stopped) throw new Stop(st.stopped);
    if (st.n >= maxCalls) throw new Stop(`--max-calls ${maxCalls} reached`);
    // reserve a start time >= gapMs after the previous call's start (safe when several calls are in flight)
    const n = ++st.n; const startAt = Math.max(Date.now(), st.nextFree); st.nextFree = startAt + gapMs;
    const w = startAt - Date.now(); if (w > 0) await sleep(w);
    if (st.stopped) throw new Stop(st.stopped);
    const t0 = Date.now(); let status = 0, text = '', date = null;
    try { const r = await fetch(base + pq, { headers: { accept: 'application/json', 'x-cg-pro-api-key': key }, signal: AbortSignal.timeout(timeoutMs) }); status = r.status; date = r.headers.get('date'); text = await r.text(); }
    catch (e) { text = 'fetch error: ' + (e?.message || e); }
    const t1 = Date.now();
    text = redact(text); let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    const nr = Array.isArray(body?.data) ? body.data.length : null; if (nr) st.rows += nr;
    st.byStatus[status] = (st.byStatus[status] || 0) + 1;
    if (logFile) fs.appendFileSync(logFile, JSON.stringify({ n, at: new Date(t0).toISOString(), ms: t1 - t0, path: redact(pq.replace(/cursor=[^&]+/, 'cursor=…')), status, rows: nr, file, tag, date }) + '\n');
    if (onStatusStop.includes(status)) { st.stopped = 'status ' + status; console.log(`STOP at call ${n}: HTTP ${status}: ${text.slice(0, 600)}`); throw new Stop(st.stopped); }
    if (status !== 200) { console.log(`call ${n}: HTTP ${status} ${redact(pq).slice(0, 120)}: ${text.slice(0, 300)}`); return { ok: false, status, body, t0, t1, date }; }
    return { ok: true, status, body, t0, t1, date };
  }
  return { call, st, redact };
}
