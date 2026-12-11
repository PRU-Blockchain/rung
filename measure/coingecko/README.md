# CoinGecko collectors

These are the scripts that collected the CoinGecko on-chain data behind the measurements in the main README: trade lists
for fixed time windows, the pools active in a window, and how far CoinGecko's trade list runs behind the chain. They are
measurement tools, not part of the live product; the product's own CoinGecko call is in
[`service/src/ladder/coingecko.ts`](../../service/src/ladder/coingecko.ts).

## Endpoints

All requests go to `https://pro-api.coingecko.com/api/v3/onchain`.

| endpoint | script | used for |
|---|---|---|
| `/networks/solana/pools/{address}/trades/range` | `collect.mjs`, `live-window.mjs` | the trade lists of the November windows and of the 8 Dec window |
| `/pools/megafilter` | `live-window.mjs`, `live-lag.mjs` | finding the pump.fun curves and PumpSwap pools that trade during a window; picking active pools for the delay measurement |
| `/networks/solana/new_pools` | `live-window.mjs` | pools created during the window |
| `/networks/solana/pools/{address}/trades` | `live-lag.mjs` | the delay measurement (the list ran a median 11 s behind the chain in a 30-minute run) |
| `/networks/solana/pools/multi/{addresses}` | `collect.mjs` | pool attributes of the window's venues |

| file | what |
|---|---|
| `http-lib.mjs` | keyed REST client shared by `live-window.mjs` and `live-lag.mjs` (call budget, spacing, stop on 401/403/429, call log) |
| `collect.mjs` | trade lists and pool attributes for one November window |
| `live-window.mjs` | captures a fresh window from CoinGecko alone: discovery while the window is live, trade lists after it ends |
| `live-lag.mjs` | delay of the trade list against block time; also listens to the `OnchainTrade` WebSocket channel |
| `mock-server.mjs` | local stand-in for these endpoints and the WebSocket, for runs without a key |

## Running

Node 24, no dependencies. Run from this folder.

- **Key:** `COINGECKO_API_KEY` in the environment. Every networked run also needs `--max-calls N` (a hard stop); each
  script's `--dry-run` prints its call estimate without any network access.
- **Data:** output goes under `MEASURE_DATA_DIR` (default `measure/data`, git-ignored): `coingecko/collect/<W>/` for
  `collect.mjs`, `coingecko/live/<name>/` and `coingecko/live/lag-<name>/` for the live scripts. `--root DIR` overrides
  the folder per script.

```sh
node collect.mjs --window W1|W2|W3 [--max-calls N] [--dry-run] [--root DIR] [--chain FILE]
node live-window.mjs --minutes 13 --name D1 --max-calls N [--dry-run] [--start ISO|now] [--snap-every 4] [--max-pages 60]
        [--new-pages 25] [--settle 180] [--expect-venues 1100] [--accept-partial] [--root DIR] [--api-base URL]
node live-lag.mjs --minutes 30 --every 10 --max-calls N [--pools 20 | --pool-list a,b,..] [--name L1] [--grace 60]
        [--max-ws-messages 25000] [--dry-run] [--trades-per-min 15] [--root DIR] [--api-base URL] [--ws-url URL]
```

`collect.mjs` needs the window's venue list as input: `--chain FILE` (default `<root>/<W>/chain.json`), a JSON object
`{ fromUnix, toUnix, venues: [{ address, type: "curve" | "pool", nTrades, multiHopSigs: [...] }] }` with the window's
time range (Unix seconds) and the pump.fun curves and PumpSwap pools that traded in it on chain, with their trade
counts. Both `collect.mjs` and `live-window.mjs` resume: a venue with a `done_<address>.json` file is skipped on a rerun.
`live-window.mjs` must be started before or during its window, since discovery only works while the window is live.

**Without a key**, against the mock:

```sh
node mock-server.mjs --port 18080 --venues 6 &
export COINGECKO_API_KEY=mock-local
node live-window.mjs --minutes 1 --snap-every 1 --settle 5 --name T1 --max-calls 300 --api-base http://127.0.0.1:18080/api/v3/onchain
node live-lag.mjs --minutes 1 --every 5 --grace 5 --name T1 --max-calls 200 --api-base http://127.0.0.1:18080/api/v3/onchain --ws-url ws://127.0.0.1:18080/v1
```

`mock-server.mjs` also takes `--rate`, `--skew`, `--rest-delay`, `--ws-delay`, `--only-one`, `--fail-after` and
`--truth FILE` (writes the generated trades, to compare with a run's output).

## Key handling

The key is read only from the environment variable `COINGECKO_API_KEY` and sent only in the `x-cg-pro-api-key`
header; it is never put in a URL, printed or saved, and every printed or saved text passes through `redact()`. A
non-CoinGecko base URL is accepted only for `127.0.0.1` / `localhost` and only with a key that starts with `mock-`, so a
real key can never be sent anywhere but CoinGecko.
