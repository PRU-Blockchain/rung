# @rung/service

The website's backend as one function:

```ts
handle(request: Request, env: ServiceEnv): Promise<Response>
```

It takes a standard Fetch API `Request` and returns a `Response`, so the same code runs in the
long-lived Node server of this folder (`server.mjs`) and in the Next.js route handler of the site
(`web/app/api/[...path]/route.ts`). Everything environment-specific comes in through `env`.

What it holds:

| Part | Files |
| --- | --- |
| Routing, body limits, Host and Origin checks, secret-free errors | `src/handle.ts` |
| What the relayer agrees to co-sign | `src/cosign-rules.ts` |
| Mainnet rules: amount and tip caps, Jito route and forwarder, bundle checks, record closing | `src/mainnet.ts`, `src/records.ts` |
| RPC proxy: method allow-list, network (genesis) checks, URL hiding | `src/rpc.ts` |
| Auto ladder and replay (trade history from the CoinGecko onchain API, price and reserves from Solana) | `src/ladder/` |
| The rule library and its prior tables | `src/rule/`, `src/rule/prior/` |
| State that outlives a request, in memory | `src/state.ts` |
| Environment variables -> `ServiceEnv` | `src/env.ts` |
| Relayer key loading, startup checks, node:http adapter | `src/relayer.ts`, `src/node.ts`, `server.mjs` |

The browser side (wallet signer, HTTP relayer, transports, `buy()`) is in `client/src/web/`
(`@rung/client/web`).

## Routes

All under `/api/`. Amounts are decimal strings of lamports unless said otherwise. Every error is
JSON `{ "error": string }`, except on the two JSON-RPC routes (`/api/rpc`, `/api/jito`), whose
refusals are JSON-RPC error objects (`{ jsonrpc, id, error: { code, message } }`) because their
callers (web3.js, the library's Jito transport) read that shape. No answer carries the RPC URL,
the CoinGecko key or key material.

POST requests must have `content-type: application/json` and, when the browser sends an `Origin`,
come from the site's own origin or one listed in `ALLOWED_ORIGINS` (403 otherwise). Bodies above
the route's limit get 413.

### GET /api/config

```json
{
  "network": "devnet | mainnet",
  "programId": "Ej2b...",
  "relayer": "<the relayer's address>",
  "maxAmountLamports": "10000000000",
  "minTipLamports": "1000",
  "maxTipLamports": "100000",
  "defaultTipLamports": "1000",
  "tipAccounts": ["<Jito tip account>", "..."],
  "buyEnabled": true,
  "relayerTipMaxLamports": "5000",
  "relayerTipDefaultLamports": "1000",
  "dataSource": "CoinGecko onchain API",
  "rpcFallback": "none | ready | ignored"
}
```

- `maxAmountLamports`: the most one buy may spend. Mainnet: enforced by `/api/jito`. Devnet: the
  page checks it (the devnet buy goes through the RPC proxy, which does not open transactions).
- `defaultTipLamports`: mainnet: the median landed Jito tip from Jito's tip floor, 1,000..20,000
  lamports (kept 5 minutes); devnet: 1,000.
- `tipAccounts`: mainnet: Jito's tip accounts (kept 1 hour); empty on devnet or when unreadable.
- `buyEnabled`: mainnet: false when the relayer is ephemeral or the tip accounts are unknown
  (only sign-only works then); devnet: true.
- `rpcFallback`: the second RPC (`RUNG_RPC_URL_FALLBACK`). `none`: not set. `ready`: its genesis
  hash matched the network, so it is asked when the primary is busy. `ignored`: set but not used
  (not https, local, the wrong network, or no answer to the check); the reason is in the server
  log, without the URL. A bad value no longer stops the server: it runs on the primary alone. The
  check runs at the first ask (at most 2 s) and is repeated 30 s after a failure. Never the URL.

### GET /api/relayer

`{ "publicKey": "<the relayer's address>" }`

### GET /api/ladder?mint=&amount=&cap=

- `mint`: base58 address of a pump.fun token (curve or PumpSwap pool).
- `amount`: lamports to spend, whole number above 0.
- `cap`: optional, the buyer's own cap on every level in basis points, 1..10000. Without it the service
  suggests one (`suggestedCapBps`): 50% on a young curve (the fixed 15 / 40 / 75% ladder), otherwise twice
  the last level, at least 15% and at most 30% (`src/ladder/cap.ts`). The cap is measured from the price
  the buyer saw and is the only limit that holds if the price is moved before the reference is
  recorded, so it is not wider than the token needs. On 125,609 replayed buys this costs 0.05 percentage
  points of fill against a flat 50% (0.15 after a 20-slot approval).

200: the `getLadder` result (`src/ladder/types.ts`, `LadderServiceResult`):

```json
{
  "mint": "...", "venue": "curve | pool", "amountLamports": "10000000",
  "rungsBps": [1500, 4000, 5000], "capBps": 5000, "suggestedCapBps": 5000,
  "kind": "young-curve | measured | measured+prior | fallback",
  "perRung": [{ "rung": 1, "horizonSlots": 3, "percentile": 0.85, "analogs": 0, "effectiveSample": 0,
                "rawMeasured": null, "ruleRung": 0.15, "bps": 1500, "cappedByUser": false, "source": "..." }, "..."],
  "warnings": ["mayhem-curve | mayhem-agent-trades | thin-history | stale-data | history-behind-chain | history-unavailable"],
  "impact": { "shareOfReserveBps": 3.3, "aboveNoticeLine": false, "noticeLineLamports": "..." },
  "quote": { "slot": 0, "expectedTokens": "...", "rawTokens": "...", "seenQuoteReserve": "...", "seenBaseReserve": "..." },
  "data": { "source": "CoinGecko onchain API", "venueAddress": "...", "tradesUsed": 0, "rowsReceived": 0,
            "newestTradeUnix": null, "oldestTradeUnix": null, "newestTradeAgeSeconds": null,
            "method": null, "chainPriceGapBps": null, "error": "only when the history could not be read" },
  "age": { "seconds": 0, "source": "..." }
}
```

The order's reserves and quote always come from the chain. CoinGecko trouble (no key, a refused
key, a rate limit) is not an error: the ladder is built without history and `warnings` holds
`history-unavailable`, `data.error` says why. 400: bad input; 404: the mint has no venue
(`no venue for this mint: ...`); 502: the chain could not be read; 503: the RPC is not the
configured network.

### GET /api/active

One token that is trading now on a venue Rung buys on, or `null`: `{ "token": { "mint", "symbol"?, "name"? } | null, "source": "CoinGecko onchain API" }`. It is the same answer the replay's `suggestion` uses: one CoinGecko megafilter call, kept 60 s, under the same call budget. The site's "Try the demo" starts with it.

### GET /api/replay?mint=&buys=

- `buys`: how many of the token's latest real buys to replay, 1..200 (default 50).

The trades of the last 15 minutes (CoinGecko onchain API, shared with the ladder's cache) are
replayed; when that window holds fewer buys than asked, the last hour is read instead (one call
more). The replay never reads further back than one hour. The buys are replayed under two rules: Rung Auto (the rule library's ladder, three tries landing 3 / 7 / 11
slots after the reference) and the market-cap table (one try). Curves are rebuilt from the
CoinGecko rows alone, with the protocol constant. Pools need the rows, the constant product the
chain reports now, and Pump's public fee table (read from the chain in the same batch): a buy
row's SOL is what entered the pool, a sell row's SOL is what the seller received, and the fee
tier follows the pool's market cap. CoinGecko rows carry no position inside a block, so rows of
one slot are put in the order their own states chain; where they do not chain, the published
order is kept and counted (`result.slotOrdering`).

```json
{
  "mint": "...", "venue": "curve | pool", "venueAddress": "...", "requestedBuys": 50, "buys": 50,
  "k": { "source": "chain (pool reserves at slot N) | protocol constant (...) | row pairs (...)", "value": 123.4 },
  "approximate": false,
  "approximateReasons": [],
  "result": {
    "venue": "pool", "method": "closed form, chain k + fee model", "approximate": false, "delaySlots": 0, "capBps": null,
    "solUsd": 0, "slotRange": [0, 0],
    "slotOrdering": { "multiRowSlots": 0, "fullChain": 0, "lastOnly": 0, "fallback": 0, "fallbackWhy": {} },
    "rungAuto": { "buys": 0, "fills": 0, "fillRate": null, "firstTryFills": 0, "mostASandwichBotCouldHaveTakenSol": 0 },
    "marketCapTable": { "buys": 0, "fills": 0, "fillRate": null, "mostASandwichBotCouldHaveTakenSol": 0 },
    "buys": [{ "slot": 0, "tx": "...", "sol": 0, "rungsBps": [0, 0, 0],
               "auto": { "filled": true, "tryNumber": 1, "mostASandwichBotCouldHaveTakenSol": 0 },
               "marketCapTable": { "toleranceBps": 3000, "marketCapUsd": 0, "filled": true, "mostASandwichBotCouldHaveTakenSol": 0 } }]
  },
  "data": { "source": "CoinGecko onchain API", "rowsReceived": 0, "sinceUnix": 0, "windowSeconds": 900 }
}
```

With no buy in the last hour the answer is still 200, with an empty result:

```json
{
  "mint": "...", "venue": "curve | pool", "venueAddress": "...", "requestedBuys": 50, "buys": 0,
  "suggestion": { "mint": "...pump", "symbol": "...", "name": "..." },
  "k": { "source": "...", "value": null }, "approximate": false, "approximateReasons": [],
  "result": null, "reason": "no SOL-quoted trades of this venue in the last hour",
  "data": { "source": "CoinGecko onchain API", "rowsReceived": 0, "sinceUnix": 0, "windowSeconds": 3600 }
}
```

- `result.capBps` is null: each replayed buy is held to the cap the service would suggest for its ladder.
- `mostASandwichBotCouldHaveTakenSol` is a ceiling on what the slack of the limit would have let a
  bot take, never money that was taken.
- `approximate` is true, with the reasons in `approximateReasons`, when the pool's constant
  product could not be read from the chain (prices are then rebuilt from pairs of rows), on a
  mayhem curve, on a pool with the mayhem flag (the fee model does not hold there), or when no
  usable pair of rows exists.
- `buys`: how many buys were replayed (0: none in the window read).
- `data.windowSeconds`: the window read, 900 (15 minutes) or 3600 (1 hour); null when the page cap
  cut the window, and `data.sinceUnix` then says from when the rows are complete.
- `result` is null (and `reason` says so) when the venue had no SOL-quoted trades in the window.
- `suggestion` (only when `buys` is 0): one token that trades now on a venue Rung buys on, so the
  page can offer it. It comes from one CoinGecko pools megafilter call (pump.fun curves and
  PumpSwap pools with at least 5 transactions in the last 5 minutes, page 1); of those, an open
  curve or a canonical pool (the token as base, wrapped SOL as quote) of a pump.fun mint, the one
  with the most transactions in the last 5 minutes. The call shares the trade lists' key, budget
  and cool-down, and its answer is kept 60 s in the state, so many empty replays cost one call.
  `symbol` and `name` are left out when CoinGecko does not give them. No key, a limit, a failed
  call or no candidate: no `suggestion` field, and the replay answers as usual.
- 503 `the trade history is unavailable (CoinGecko onchain API): ...` when there is no key or
  CoinGecko cannot be read; 400 / 404 / 502 as for the ladder.

### POST /api/rpc

A JSON-RPC 2.0 request or a batch of up to 20, forwarded to the RPC if every method is one of:
`getGenesisHash, getSlot, getBlockHeight, getEpochInfo, getLatestBlockhash, getAccountInfo,
getMultipleAccounts, getBalance, getMinimumBalanceForRentExemption, getSignatureStatuses,
getTransaction, simulateTransaction`, plus `sendTransaction` on devnet only (the devnet buy is
simulated, then sent, through this proxy). On mainnet nothing is sent through it: the buy, the
record and a level raise go to Jito only (`/api/jito`); a cancel goes to Jito and through
`/api/relay`. The RPC's answer comes back as it is, with the
RPC URL and its key-like pieces removed. An RPC that does not answer within 2 s
(`RPC_FORWARD_TIMEOUT_MS`) gives HTTP 504 `{ "error": "the ... RPC did not answer within 2000 ms" }`;
the page reads it as any failed read and tries again. Jito gets 2.5 s (`JITO_FORWARD_TIMEOUT_MS`,
HTTP 504 with a JSON-RPC error), CoinGecko 4 s per call.

### POST /api/cosign

`{ "transaction": "<base64 legacy transaction>" }` -> `{ "transaction": "<base64, co-signed>" }`
or 400 with the rule that refused it, 429 when the co-sign rate limit is reached. See "The
relayer's rules" below.

### POST /api/relay (mainnet)

`{ "transaction": "<base64>" }`, fully signed and passing the co-sign rules -> sent over the RPC
-> `{ "signature": "..." }`. Anything else 400; 502 when the RPC refuses it. Devnet: 404.

The page uses this road for a cancel only. The record and a level raise are not sent over an RPC,
where a transaction is visible before it lands: a record seen on its way can be front-run (the
price is pushed first and the record captures the pushed price; `docs/ATTACKS.md`, scenario 5).
They go to Jito alone, as bundles of one with the relayer's own tip.

### POST /api/jito (mainnet)

One JSON-RPC request of `sendBundle`, `getBundleStatuses`, `getInflightBundleStatuses` or
`getTipAccounts`, forwarded to Jito's block engine (the host is chosen here, never by the
browser). A `sendBundle` must hold ONE transaction: the user's buy within the caps, or a relayed
transaction carrying the relayer's own tip. Jito's answer comes back as it is; 429 when no region
is free this second. Devnet: 404.

### POST /api/close-records

`{}` -> closes up to 9 of the relayer's reference records whose lifetime has passed; the rent goes
back to the relayer.

```json
{ "slot": "...", "closed": [{ "reference": "...", "signature": "..." }],
  "failed": [{ "reference": "...", "error": "..." }],
  "waiting": [{ "reference": "...", "closableAtSlot": "..." }], "more": 0 }
```

The same clean-up also runs by itself: at most once per 2 minutes at the start of a
`POST /api/cosign` (a serverless host has no timer; the work is handed to `env.waitUntil`, which
the Next.js route maps to `after()`), and every 2 minutes in `server.mjs`.

## The relayer's rules, in plain words

The relayer is the backend's own wallet. It pays the fees and the rent of the small "reference
record" each buy uses, and nothing else. So it signs a transaction only when:

- it is a plain (legacy) transaction whose fee payer is the relayer, with no address lookup
  tables and no account listed twice;
- it has one to three instructions, and every one is either Rung's `record_reference`,
  `set_level` or `close_reference` (in exactly the shape the client library builds, with the
  relayer only in the payer place) or a compute-budget setting with a capped priority fee;
- on mainnet it may also carry one transfer, the last instruction, from the relayer to one of
  Jito's tip accounts, of at most `RELAYER_TIP_MAX_LAMPORTS` (default 5,000 lamports): the
  relayer's own tip, so the transaction can go to Jito alone;
- everyone else who must sign has signed, and every signature checks out.

Nothing else can move the relayer's SOL: no other program, no other transfer. The user's buy is
never signed or paid by the relayer; the backend only forwards it to Jito, and only when it holds
exactly one buy within the amount and tip caps. The relayer's key never leaves its signer: the
backend asks the signer to sign and checks the result (the message must not change, the
signature must verify).

## Environment

`server.mjs` reads the names below as they are; the Next.js route reads them with the prefix
`RUNG_` (`RUNG_NETWORK`, `RUNG_RPC_URL`, ...; see `web/.env.example`).

| Variable | Meaning |
| --- | --- |
| `NETWORK` | `devnet` (default) or `mainnet` |
| `RPC_URL` | devnet: default the public devnet RPC, refused if it names mainnet; mainnet: required, https, not on this machine, not devnet |
| `RPC_URL_FALLBACK` | optional: a second RPC of the same network, checked as `RPC_URL` (a bad one is ignored, not fatal; see `rpcFallback` in `/api/config`), used only once its genesis hash matches (checked again after 30 s if it did not). A call that `RPC_URL` answers with HTTP 429, a 5xx or not within 2 s is asked of it once; after a 429 the other is asked first for 2 s. Never sent, logged or quoted |
| `RELAYER_KEYPAIR` | path of the relayer keypair file (a JSON array of 64 numbers) |
| `RELAYER_SECRET_KEY` | the same array as text, for hosts without files |
| `RELAYER_EPHEMERAL` | `1`: a throwaway in-memory relayer with no SOL (local tests; mainnet buying is then off) |
| `COINGECKO_API_KEY` | optional; without it the ladder has no history and the replay answers 503 |
| `MAX_AMOUNT_LAMPORTS` | the most one buy may spend; default 10000000000 (10 SOL), at most 10 SOL |
| `RELAYER_TIP_MAX_LAMPORTS` | cap of the relayer's own Jito tip; default 5000 (1000..100000) |
| `JITO_REGION` | `all` (default: frankfurt, amsterdam, london, dublin in turn) or one of them |
| `COSIGN_RATE`, `RELAY_RATE`, `CLOSE_RATE` | rate limits as `max/seconds` pairs; defaults `6/60,60/3600`, `5/1,120/60`, `3/60` |
| `RPC_RATE` | requests through the public RPC proxy, for the whole backend; default `3000/60` (one buy polls about ten reads a second while it is being sent); beyond it the proxy answers HTTP 429 with a JSON-RPC error and forwards nothing |
| `CG_MAX_CALLS_PER_MINUTE`, `CG_MAX_CALLS_TOTAL`, `CG_MIN_INTERVAL_SECONDS`, `CG_MAX_PAGES_PER_FETCH` | CoinGecko budget (below) |
| `LADDER_PRIOR` | the starting table for tokens with few recent buys of their own: `CG1` (default), built from CoinGecko trade rows of the 22 Nov 2026 window (pools also need the pool's balances, one on-chain constant per pool and Pump's fee table); `W1`, `W2` or `W3`, built from Solana blocks decoded by us. On the 8 Dec 2026 window `CG1` and `W1` filled the same buys |
| `ALLOWED_HOSTS` | comma-separated Host headers to accept; `server.mjs` on a loopback address defaults to `127.0.0.1:PORT,localhost:PORT` |
| `ALLOWED_ORIGINS` | comma-separated extra origins allowed to POST |
| `HOST`, `PORT` | `server.mjs` only; default `127.0.0.1:5190` |
| `STATIC_DIR` | `server.mjs` only; GET requests outside `/api/` are served from this directory |

The RPC URL and the keys are never printed, logged or put into an answer.

## Run it for devnet

```bash
(cd client && npm install)                      # from the repository root
cd service && npm install
RELAYER_EPHEMERAL=1 npm run dev:devnet          # http://127.0.0.1:5190/api/config
# or with a funded devnet relayer:
RELAYER_KEYPAIR=<path of the keypair file> npm run dev:devnet
```

At start it checks the RPC's genesis hash (it stops unless the RPC is the chosen network), prints
the relayer's address and balance, and warns when the relayer cannot pay for one record.
`npm run start` is the same without forcing `NETWORK`.

Tests and typecheck: `npm test`, `npm run typecheck`. The cross-checks against the research
scripts (`test/ladder/reconstruct.test.ts`, `test/ladder/replay.test.ts`) look for them in
`RUNG_RESEARCH_TOOLS` (default `~/.rung-tools`) and are skipped when they are not there.

## What persists

`handle` keeps everything that must outlive one request in `env.state` (`src/state.ts`):

| What | Keys | Lifetime |
| --- | --- | --- |
| Co-sign, relay and close rate limits | `cosign`, `relay`, `close` (event times) | the longest window |
| CoinGecko cache per venue | `cg:venue:<address>` | 30 minutes |
| CoinGecko call budget and counters | `cg:calls`, `cg:minute`, `cg:cooldownUntil`, `cg:stopped`, `cg:*` | until restart |
| Jito region spacing | `jito:last:<host>`, `jito:next` | 60 s |
| Jito tip accounts, default tip | `jito:tipAccounts`, `jito:defaultTip` | 1 hour, 5 minutes |
| Last record clean-up | `close:last` | 4 minutes |

`memoryState()` keeps them in the process. With one long-lived server (`server.mjs`) that is
the whole story. On a serverless host (the Next.js route on Vercel) every instance has its own
memory, so these guarantees weaken:

- **Rate limits** count per instance: with N warm instances, up to N times the co-sign, relay and
  close limits can pass. The co-sign rules themselves do not weaken (they are checked on every
  request): what grows is how many records the relayer may be asked to pay for per minute.
- **CoinGecko budget**: `CG_MAX_CALLS_TOTAL` and `CG_MAX_CALLS_PER_MINUTE` are per instance, and
  each instance fills its own cache, so the same token can be fetched once per instance. A
  fresh instance starts with a fresh total.
- **Jito spacing**: each instance spaces its own requests; two instances can hit one region in
  the same second (Jito then answers 429 to one of them, and the sender tries the next slot).
- **Record clean-up**: each instance runs it at most once per 2 minutes; several may overlap.
  Closing the same record twice fails harmlessly for the second (the account is gone).
- **The RPC network check** (genesis hash) runs once per instance, which is fine.
- `RELAYER_EPHEMERAL=1` makes a new relayer per instance: only for local tests.

A shared store (Redis, a KV service) makes them one again. It has to provide the five methods of
`ServiceState`:

- `hits(key, since)` / `addHit(key, at, keepMs)`: a list of times per key, trimmed by age (a
  sorted set with a score per event). For an exact limit across instances, the check and the add
  of `rateLimiter.take` must be one atomic step in the store (a script or transaction);
  `exclusive()` only serializes callers inside one process.
- `get` / `set(key, value, ttlMs)`: JSON values with an optional expiry.
- `incr(key, by)`: an atomic counter (the CoinGecko call total).

## CoinGecko budget controls

The ladder's history is the token's recent trades from the CoinGecko onchain API
(`/networks/solana/pools/{address}/trades/range`). The key is sent only in the
`x-cg-pro-api-key` header to CoinGecko's host, never in a URL, a log line or an answer.

| Control | Default | Meaning |
| --- | --- | --- |
| `CG_MIN_INTERVAL_SECONDS` | 15 | at most one call per token per 15 s; requests in between come from the cache |
| `CG_MAX_CALLS_PER_MINUTE` | 30 | across all tokens |
| `CG_MAX_CALLS_TOTAL` | 20000 | then no more calls (per state: per process with the in-memory state) |
| `CG_MAX_PAGES_PER_FETCH` | 2 | at most 600 trades per refresh |
| after HTTP 429 | 60 s | no call |
| after HTTP 401 / 403 | until restart | no call (key refused) |

Each refresh asks only for trades newer than the cached ones (minus 180 s for late arrivals).
Concurrent requests for one token in one process share one call. When a limit holds a call back,
the cached trades are used; with nothing cached the ladder is built without history
(`history-unavailable`).

## How the site uses these packages

`web/package.json` depends on `"@rung/client": "file:../client"` and
`"@rung/service": "file:../service"`. npm links them (symlinks in `web/node_modules/@rung/`), Next
compiles their TypeScript (`transpilePackages`), and `next.config.ts` sets the repository as the
Turbopack and file-tracing root so the linked sources are found and shipped with the route. npm
does not install a linked package's own dependencies, so `client/` and `service/` are installed
on their own: locally with `npm install` in each, and on Vercel by `web/vercel.json`'s
`installCommand` (the project's Root Directory stays `web/`; Vercel's setting to include files
outside the root directory must stay on). One copy of `@solana/web3.js` is used: the one in
`client/node_modules`, through `@rung/client`.
