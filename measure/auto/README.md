# Rung Auto measurements

The replays behind the Rung Auto numbers in the main README: every figure, what exactly it measures and the result file
it is read from are in [RESULTS.md](RESULTS.md). This folder holds the small result files themselves, the scripts as
they were run, and GMGN's table readings.

```sh
node measure/auto/scripts/print-results.mjs     # every figure of RESULTS.md, from results/
node measure/auto/scripts/cgk4-sum.mjs --cells   # the CoinGecko rebuild pooled over the six train -> test pairs
```

Both only read `results/`; no network, no data folder.

## Layout

| path | what |
|---|---|
| `RESULTS.md` | each figure with its definition and its source file and field |
| `gmgn-readings.md` | the 20 readings of GMGN's buy panel and the four-step table derived from them |
| `results/decoded-blocks/` | November, decoded Solana blocks: `olcu2-ek22-tavan.json` (Rung Auto with the product's max slippage), `olcu2-ek21-kazanc.json` (GMGN's Auto and the fixed ladder on the same buys), `olcu2-ek15-mayhem.json` (the counts of the automated agent's buys), `olcu2-ek13-pumponsel.json` and `olcu2-ek8-durumsecim.json` (inputs of the Ek 22 script), `feed-delay-excerpt.txt` (the delayed-feed runs) |
| `results/coingecko-replay/` | `W1`, `W2`, `W3` (November) and `D1` (8 Dec): `replay-capd.json` (product max slippage) and `replay-cap50check.json` (flat 50%) |
| `results/starting-table/cgp-d1.json` | the 8 Dec replay with the starting table built from CoinGecko rows against the one built from decoded blocks |
| `results/coingecko-lag/lag-result.json` | the 30-minute lag measurement of CoinGecko's trade list and WebSocket stream |
| `scripts/` | the replay scripts (below) |

"Ek N" in file names is follow-up N of the internal measurement report; W1–W3 are the November windows of
[`measure/windows.json`](../windows.json), D1 the 8 Dec window.

The JSON files are copied unchanged, with one exception: in the eight `results/coingecko-replay/*/replay-*.json` files
the value of the `rowsDir` field (a folder path on the machine that ran them) was replaced by the folder's path relative
to the data folder (`cg/kasim/W1`, …, `cg/aralik/D1`). `feed-delay-excerpt.txt` is an excerpt: the selected lines of
twelve output files, unchanged, with a header saying how they were selected.

## The three studies

### A. November, decoded blocks (125,609 buys)

Input: the decoded blocks of W1–W3 and the row files built from them by the scripts in [`measure/`](../README.md)
(`fetch-blocks.mjs`, `build-rows.mjs`; `MEASURE_DATA_DIR`).

```sh
cd measure/auto/scripts
C=$MEASURE_DATA_DIR/ek22-cache; mkdir -p "$C"
for w in W1 W2 W3; do
  for s in olcu-prep2.mjs olcu-mints2.mjs olcu-creates2.mjs olcu-mayhem2.mjs; do
    node --max-old-space-size=6144 "$s" "$w" "$C"
  done
done
O=../results/decoded-blocks   # holds the Ek 13, Ek 8 and Ek 21 inputs; the run rewrites olcu2-ek22-tavan.json there
node --max-old-space-size=6144 olcu-ek22-tavan.mjs "$C" "$O" "$O"
```

`olcu-ek22-tavan.mjs` replays every buy under GMGN's Auto and under Rung Auto with eleven max slippage rules (rule `d`
is the product's), at D = 0 and D = 20 slots, and checks that its flat-50% rows equal `olcu2-ek21-kazanc.json`
(`sanityAllMatch`). `olcu2-ek21-kazanc.json` itself (GMGN's Auto, the fixed 10-20-30 ladder) and
`olcu2-ek15-mayhem.json` (agent counts) were written by earlier follow-up scripts of the same series on the same cache;
those scripts are not included.

The delayed-feed runs: `LAG_SLOTS=<0|25|50|165> node olcu-verify-fresh.mjs <W1|W2|W3>` (an independent implementation
with fixed percentiles and no prior; flat 50% max slippage).

### B and C. November and 8 Dec rebuilt from CoinGecko data

Inputs, under `MEASURE_DATA_DIR/cg/`:

- `kasim/W1|W2|W3/`: CoinGecko `trades/range` pages (`range_<pool>_<page>.json`) and pool details (`pools_*.json`),
  collected with [`measure/coingecko/collect.mjs`](../coingecko/collect.mjs), and `chain.json`, the window's venues and
  trades from the decoded blocks (collect.mjs reads its venue list; the replay uses its trades for the side-by-side
  column and the coverage count; the script that wrote it from the decoded blocks is not included);
- `aralik/D1/`: the 8 Dec window (megafilter, new pools, `trades/range` pages, `window.json`), collected with
  [`measure/coingecko/live-window.mjs`](../coingecko/live-window.mjs);
- `havuz-k-rpc.json`, `cg-replay-v2-rpc.json`: one read of each PumpSwap Pool account (virtual quote reserve, flags) and
  Pump's fee configuration.

The script imports the rule library from `service/src/rule/` (TypeScript), so it runs with `tsx`, as it did originally
(`node --import tsx`, from the rule package folder). In this repository, from `service/` after `npm ci`:

```sh
cd service
R=../measure/auto/scripts/cgk4-replay.mjs
for w in W1 W2 W3; do node --max-old-space-size=8192 --import tsx $R --window $w --tag capd; done
node --max-old-space-size=8192 --import tsx $R --dir "$MEASURE_DATA_DIR/cg/aralik/D1" --tag capd
CGK4_CAP=fixed50 node --max-old-space-size=8192 --import tsx $R --window W1 --tag cap50check   # flat 50%; W2, W3, D1 alike
CGK4_DIR=$MEASURE_DATA_DIR/cgk4 node ../measure/auto/scripts/cgk4-sum.mjs --cells
```

Outputs go to `MEASURE_DATA_DIR/cgk4/<window>/replay-<tag>.json|md` (`--out` to change). `cg-state-lib.mjs` and
`cgk3-lib.mjs` rebuild the price path of each venue from CoinGecko rows; `cgk4-replay.mjs` replays the buys on it and,
in November, on the decoded blocks of the same venues.

### D. The starting table

`results/starting-table/cgp-d1.json` comes from the same replay with a flat 50% max slippage (the cgk3 version of
`cgk4-replay.mjs`, i.e. `CGK4_CAP=fixed50`) on the 8 Dec window, run once with the decoded-block tables
`prior-pump-W1|W2|W3.json` and once with the CoinGecko tables (`--prior`, CG1 = the shipped
[`prior-pump-CG1.json`](../../service/src/rule/prior/prior-pump-CG1.json)). The table builder is not included.

### E. Lag

`results/coingecko-lag/lag-result.json` was written by [`measure/coingecko/live-lag.mjs`](../coingecko/live-lag.mjs).

## What changed in the scripts

Absolute imports became relative; the rule library import points to `service/src/rule/index.ts` (its exports, including
`ladderFor`, are the ones the runs used: the library files are identical to the ones the scripts imported, prior files
included); hard-coded data folders became `MEASURE_DATA_DIR` (default `measure/data`, as in
[`measure/lib/config.mjs`](../lib/config.mjs)); `windows.json` is read from `measure/`; comments are in English and
`cgk4-replay.mjs` prints its Markdown table in English (it printed Turkish labels). No computation was changed. Every
script passes `node --check`. `print-results.mjs` was added for this folder.

## Raw data

The raw data is not in the repository because of its size: the decoded blocks of the three November windows are about
744 MB, the CoinGecko pages of the November windows about 271 MB, the 8 Dec window about 61 MB, and the lag run's trade
log about 9 MB. The November blocks can be fetched again with the scripts in [`measure/`](../README.md); the CoinGecko
pages with the collectors in [`measure/coingecko/`](../coingecko/README.md) (a CoinGecko API key is needed).
