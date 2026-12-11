# Rung Auto: where each measured number comes from

Every figure below is read from a file in [`results/`](results/). `node measure/auto/scripts/print-results.mjs` prints
them all from those files; `node measure/auto/scripts/cgk4-sum.mjs --cells` prints the CoinGecko pooled rows. How the
files were produced: [README.md](README.md).

## Definitions (all studies)

- **Buy (anchor).** A real, successful buy of a pump.fun token on a pump.fun bonding curve or a PumpSwap pool. The replay
  asks: had this buyer used rule X at the moment of this buy, with the same amount, would the buy have filled, and how
  much room would it have left?
- **Seen price, delay, reference.** The buyer sees the price right after the anchor (slot *s*) and approves *D* slots
  later. At *R = s + D* the reference price is recorded. Ladder try *j* (j = 0, 1, 2) lands at the end of slot
  *R + 3 + 4j*. *D = 0* is "approved at once"; *D = 20* slots is about 4.3 s (the scripts use 770 / 3,599 s per slot,
  0.214 s; the slot clock measured on 8 Dec was 0.2136 s).
- **Fill.** Share of buys in which at least one try lands at a price within its limit. A ladder try's limit is
  min(reference × (1 + level *j*), seen price × (1 + max slippage)). A one-try rule is signed at the seen price,
  lands at *s + D + 3* and fills if the landing price is within seen price × (1 + its slippage).
- **Room.** For every filled buy: (limit − max(landing price, reference price)) / reference price × the buy's SOL,
  summed (for a one-try rule the reference is the seen price). It is the most a sandwich bot could have taken between
  the price and the limit: an upper limit, not money taken. "Share of GMGN's" is the rule's room divided by the room of
  GMGN's Auto on the same buys.
- **Fill difference.** The rule's fill minus GMGN's Auto fill on the same buys, in percentage points.
- **The three rules.**
  - *GMGN's Auto*: one try at the slippage of GMGN's market-cap table (30% / 9.5% / 5.5% / 2.5%; [gmgn-readings.md](gmgn-readings.md)).
  - *Fixed ladder 10-20-30*: three tries at 10%, 20% and 30% above the reference; max slippage 50% of the seen price.
  - *Rung Auto*: the ladder measured from the token's own recent trades (levels at percentiles of recent price moves:
    the product's 0.85 / 0.95 / 0.995, or in study A the percentiles chosen on the training window; last level × 1.5; a fixed 15-40-75 ladder for a curve in its first 600 s; a
    pooled starting table mixed in when fewer than 8 effective recent buys). **Max slippage as the product suggests
    it** ([`service/src/ladder/cap.ts`](../../service/src/ladder/cap.ts)): 50% for a curve in its first 600 s,
    otherwise 2 × the last level, at least 15% and at most 30%. In the decoded-blocks files this is cap rule `d`; in
    the CoinGecko replay files it is tag `capd`. Where a run used a flat 50% instead, it is said so.
- **Train → test.** Rung Auto's prior (starting table) and settings come from another window than the one replayed.
  "W3→W1" = trained on W3, replayed on W1. With three windows there are six such pairs.
- **Windows.** November: W1 Sun 22 Nov 2026 15:24 UTC, W2 Fri 20 Nov 19:00 UTC, W3 Sat 21 Nov 08:00 UTC, 3,600 slots
  each (about 12.8 minutes; slot ranges in [`measure/windows.json`](../windows.json)). December: D1, 8 Dec 2026
  10:46–10:59 UTC.

## A. November, Solana blocks decoded by us (125,609 buys)

Script `scripts/olcu-ek22-tavan.mjs`; comparators from the earlier run `olcu2-ek21-kazanc.json` (same anchors, same
model). Files in `results/decoded-blocks/`. Pooled rows count every window once, each replayed with the prior of
another window: rotation 1 = W1→W2, W2→W3, W3→W1 (`rot1`), rotation 2 = W1→W3, W2→W1, W3→W2 (`rot2`). The README
uses rotation 1.

| Figure | Value | What exactly it is | File and field |
|---|---|---|---|
| Buys before removal | 141,654 | all pump.fun-token anchors in W1–W3 (31,542 / 66,069 / 44,043) | `olcu2-ek15-mayhem.json` `counts.<W>.pump` |
| Removed | 16,045 | buys made by pump.fun's own automated agent on "mayhem mode" tokens (4,331 / 6,630 / 5,084) | `olcu2-ek15-mayhem.json` `counts.<W>.agentBuys` |
| Buys replayed | 125,609 (D = 0); 125,300 (D = 20) | 141,654 − 16,045; at D = 20 buys too close to the window end are left out | `olcu2-ek22-tavan.json` `models.fresh_D0.rotations.rot1.n`, `models.fresh_D20.rotations.rot1.n` |
| GMGN's Auto fill | 99.037% / 97.780% | D = 0 / D = 20 | `models.fresh_D0.rotations.rot1.McapTable.fill3`, same under `fresh_D20` |
| GMGN's Auto room | 7,704.2 / 7,450.3 SOL | D = 0 / D = 20 | `...rot1.McapTable.ownSol` |
| Fixed ladder 10-20-30 fill | 99.143% / 98.582% | D = 0 / D = 20; max slippage 50% | `olcu2-ek21-kazanc.json` `models.fresh_D0.pooled.Launch.fill3`, same under `fresh_D20` |
| Fixed ladder room | 2,963.9 / 2,983.8 SOL | D = 0 / D = 20 | `...pooled.Launch.ownSol` |
| Fixed ladder share of GMGN's room | 0.3847 / 0.4005 | D = 0 / D = 20 | `...pooled.Launch.vsTable.ratio` |
| Rung Auto fill | 99.024% / 98.405% | D = 0 / D = 20; product max slippage (rule `d`); rotation 1 | `olcu2-ek22-tavan.json` `models.fresh_D0.rotations.rot1.rules.d.fill3`, same under `fresh_D20` |
| Rung Auto room | 1,243.7 / 1,241.7 SOL | D = 0 / D = 20 | `...rot1.rules.d.ownSol` |
| Rung Auto fill difference | −0.014 / +0.625 points | D = 0 / D = 20 | `...rot1.rules.d.vsTable.dFill` |
| Rung Auto share of GMGN's room | 0.1614 / 0.1667 | D = 0 / D = 20 | `...rot1.rules.d.vsTable.ratio` |
| Same, rotation 2 | 99.026% / 98.399%; 1,235.5 / 1,238.0 SOL; −0.012 / +0.619 points; 0.1604 / 0.1662 | the other train → test assignment | `...rotations.rot2.rules.d` |
| Fill difference by train → test pair | −0.28 to +0.38 points (D = 0); +0.24 to +0.98 (D = 20) | the six pairs below | `models.<D>.windows.<tested>.<trained>.rules.d.vsTable.dFill` |
| Share of GMGN's room by pair | 0.096 to 0.288 (D = 0); 0.101 to 0.300 (D = 20) | the six pairs below | `...rules.d.vsTable.ratio` |
| Tests passed | 6 of 6 (at D = 0 and at D = 20) | test per train → test pair: Rung Auto's fill at most 1 point below GMGN's Auto **and** the upper end of the 95% interval of the room share below 0.5 | `...rules.d.vsTable.dFill`, `...rules.d.vsTable.ratioCI[1]` |
| Percentiles chosen on the training window | W1: 0.85 / 0.95 / 0.995; W2: 0.85 / 0.95 / 0.995; W3: 0.6 / 0.95 / 0.995 | the setting Rung Auto takes from its training window in this study | `olcu2-ek13-pumponsel.json` `selection["3/7/11"].<W>.pump.q` |

95% intervals: bootstrap over venues, 1,000 resamples.

### By window, D = 0 (approved at once)

| Window (buys) | GMGN's Auto: fill / room | Fixed 10-20-30: fill / room | Rung Auto, trained on: fill / room / difference / share |
|---|---|---|---|
| W1 (27,211) | 99.03% / 1,599.6 | 99.07% / 674.1 | W2: 99.06% / 375.0 / +0.02 / 0.234 · W3: 98.88% / 335.7 / −0.15 / 0.210 |
| W2 (59,439) | 99.13% / 4,680.5 | 99.21% / 1,638.3 | W1: 98.92% / 497.6 / −0.20 / 0.106 · W3: 98.85% / 450.3 / −0.28 / 0.096 |
| W3 (38,959) | 98.90% / 1,424.1 | 99.10% / 651.6 | W1: 99.28% / 410.1 / +0.38 / 0.288 · W2: 99.28% / 410.3 / +0.37 / 0.288 |

Room in SOL. Pair intervals (difference; share): W2→W1 [−0.32; +0.39], [0.184; 0.280]; W3→W1 [−0.58; +0.28],
[0.162; 0.256]; W1→W2 [−0.42; +0.15], [0.078; 0.174]; W3→W2 [−0.54; +0.12], [0.070; 0.160]; W1→W3 [+0.15; +0.65],
[0.194; 0.334]; W2→W3 [+0.15; +0.65], [0.191; 0.334].

### By window, D = 20 slots (approved after about 4.3 s)

| Window (buys) | GMGN's Auto: fill / room | Fixed 10-20-30: fill / room | Rung Auto, trained on: fill / room / difference / share |
|---|---|---|---|
| W1 (27,131) | 97.16% / 1,519.1 | 98.35% / 685.3 | W2: 98.14% / 367.5 / +0.98 / 0.242 · W3: 98.10% / 309.4 / +0.94 / 0.204 |
| W2 (59,318) | 98.08% / 4,567.8 | 98.70% / 1,645.7 | W1: 98.35% / 522.7 / +0.27 / 0.114 · W3: 98.32% / 461.1 / +0.24 / 0.101 |
| W3 (38,851) | 97.75% / 1,363.5 | 98.56% / 652.8 | W1: 98.70% / 409.4 / +0.95 / 0.300 · W2: 98.70% / 409.7 / +0.95 / 0.300 |

Pair intervals: W2→W1 [+0.44; +1.80], [0.198; 0.320]; W3→W1 [+0.38; +1.76], [0.161; 0.293]; W1→W2 [−0.03; +0.94],
[0.091; 0.207]; W3→W2 [−0.05; +0.92], [0.080; 0.186]; W1→W3 [+0.56; +1.38], [0.237; 0.380]; W2→W3 [+0.56; +1.38],
[0.238; 0.381].

Sources: GMGN's Auto `olcu2-ek21-kazanc.json` `models.<D>.windows.<W>.McapTable` (`fill3`, `ownSol`; the same values
are in `olcu2-ek22-tavan.json` `models.<D>.windows.<W>.<T>.McapTable`); fixed ladder `olcu2-ek21-kazanc.json`
`models.<D>.windows.<W>.Launch`; Rung Auto `olcu2-ek22-tavan.json` `models.<D>.windows.<W>.<T>.rules.d`.

## B. November, the same three windows rebuilt from CoinGecko data

Script `scripts/cgk4-replay.mjs` (rule library = [`service/src/rule/`](../../service/src/rule/), product max
slippage); pooled by `scripts/cgk4-sum.mjs`. Files `results/coingecko-replay/W1|W2|W3/replay-capd.json`. Curves are
rebuilt from CoinGecko trade rows alone; pools from CoinGecko rows plus pool balances, one on-chain constant per pool and
Pump's public fee table. Mayhem pools and pools whose quote is not WSOL are left out on both sides
(`leftOut`). In the same run the script also replays the decoded blocks of the same venues ("chain"), so the two
columns cover the same venues. Pooled rows add all six train → test pairs (each window counted twice).

| Figure | Value | What exactly it is | File and field |
|---|---|---|---|
| Fill difference, rebuilt from CoinGecko | −0.096 points (D = 0); +0.572 (D = 20) | listed real-user buys (251,806 / 250,582 pair-buys); Rung Auto 99.014% vs 99.110% (D = 0), 98.611% vs 98.039% (D = 20) | `cells["<T>>W<k> D<D>\|CoinGecko only, listed real-user buys\|all"]`: n-weighted `fill3` and `mcapFill` |
| Share of GMGN's room, rebuilt from CoinGecko | 0.162 (D = 0); 0.173 (D = 20) | sum of `ownSol` / sum of `mcapSol` over the six pairs | same cells, `ownSol`, `mcapSol` |
| Fill difference, decoded blocks, same script | −0.003 points (D = 0); +0.613 (D = 20) | real-user anchors of the same venues (248,464 / 247,848 pair-buys); 99.060% vs 99.063%, 98.488% vs 97.875% | `cells["...\|chain, all real-user anchors\|all"]` |
| Share of GMGN's room, decoded blocks, same script | 0.166 (D = 0); 0.175 (D = 20) | as above | same cells |
| Largest gap between the two replays | 0.129 points and 0.0110 in share | over twelve cells: 6 pairs × D = 0 and 20 | per-cell `dFill`, `solRatio` of the two sets |
| Same script, flat 50% max slippage | CoinGecko −0.077 / 0.164 (D = 0), +0.631 / 0.177 (D = 20); decoded blocks +0.031 / 0.168, +0.736 / 0.178 | the run with `CGK4_CAP=fixed50` | `replay-cap50check.json`, same cells |

The twelve cells (fill difference in points / share of GMGN's room):

| Pair, D | Rebuilt from CoinGecko | Decoded blocks, same script |
|---|---|---|
| W2→W1, 0 | −0.09 / 0.227 | +0.01 / 0.234 |
| W3→W1, 0 | −0.20 / 0.218 | −0.09 / 0.225 |
| W1→W2, 0 | −0.29 / 0.103 | −0.22 / 0.106 |
| W3→W2, 0 | −0.32 / 0.101 | −0.26 / 0.103 |
| W1→W3, 0 | +0.26 / 0.294 | +0.39 / 0.305 |
| W2→W3, 0 | +0.26 / 0.296 | +0.39 / 0.306 |
| W2→W1, 20 | +0.96 / 0.234 | +0.96 / 0.241 |
| W3→W1, 20 | +0.96 / 0.229 | +0.96 / 0.237 |
| W1→W2, 20 | +0.20 / 0.114 | +0.23 / 0.114 |
| W3→W2, 20 | +0.20 / 0.113 | +0.23 / 0.112 |
| W1→W3, 20 | +0.86 / 0.309 | +0.97 / 0.319 |
| W2→W3, 20 | +0.86 / 0.309 | +0.97 / 0.319 |

**How B's "decoded blocks, same script" differs from A.** Both use the same delay, the same tries and the same max
slippage rule. A uses the study's own implementation of the measured ladder, with the percentiles and prior chosen on
the training window (`olcu2-ek13-pumponsel.json`), on all 3,129 venues (125,609 buys), pooled by rotation (each window
once). B uses the product's rule library (fixed percentiles 0.85 / 0.95 / 0.995, the product's prior files
`service/src/rule/prior/prior-pump-W*.json`) on the venues collected from CoinGecko (896 / 1,378 / 800 venues;
124,232 real-user anchors per pass), pooled over all six pairs. GMGN's Auto fill on these anchors is 99.063% (B) against
99.037% (A).

## C. 8 Dec 2026, a fresh window rebuilt from CoinGecko data

Same script, `--dir` mode (CoinGecko rows only; pools also use one on-chain constant per pool and Pump's public fee
table), rules trained on November. File `results/coingecko-replay/D1/replay-capd.json`. 1,191 venues found through
CoinGecko's megafilter and new-pools endpoints.

| Figure | Value | What exactly it is | File and field |
|---|---|---|---|
| Buys | 23,976 (D = 0); 23,859 (D = 20) | listed real-user buys of the window | `cells["W1>D1 D0\|CoinGecko only, listed real-user buys\|all"].n` |
| Fill difference | +0.279 points (D = 0); +0.998 (D = 20) | Rung Auto 99.203% vs 98.924% (D = 0), 98.562% vs 97.565% (D = 20); the three November priors pooled (71,928 / 71,577 pair-buys) | n-weighted `fill3`, `mcapFill` of the three `<W>>D1` cells |
| Share of GMGN's room | 0.214 (D = 0); 0.217 (D = 20) | as above | sum `ownSol` / sum `mcapSol` |
| By prior (D = 0) | W1: +0.32 / 0.216; W2: +0.32 / 0.218; W3: +0.20 / 0.208 | one cell per November prior | `cells["<W>>D1 D0\|...\|all"]` `dFill`, `solRatio` |
| By prior (D = 20) | W1: +1.00 / 0.218; W2: +1.00 / 0.219; W3: +1.00 / 0.213 | | `cells["<W>>D1 D20\|...\|all"]` |
| Same, flat 50% max slippage | +0.295 / 0.215 (D = 0); +1.023 / 0.219 (D = 20) | | `replay-cap50check.json` |

Across B and C (product max slippage): with no delay the fill difference is −0.10 (November) and +0.28 (8 Dec); with a
20-slot delay +0.57 and +1.00; the share of GMGN's room is 0.162, 0.173, 0.214 and 0.217.

## D. The starting table built from CoinGecko data

The product's starting table [`service/src/rule/prior/prior-pump-CG1.json`](../../service/src/rule/prior/prior-pump-CG1.json)
is built from the CoinGecko trade rows of W1 (22 Nov). It is compared with `prior-pump-W1.json`, the table built from
the decoded blocks of the same window, by replaying the 8 Dec window with each. **Max slippage: a flat 50%** (this
replay predates the suggested max slippage; it was not repeated with it). File `results/starting-table/cgp-d1.json`.

| Figure | Value | What exactly it is | File and field |
|---|---|---|---|
| Fill | 99.253% with either table (D = 0); 98.588% (D = 20) | 23,976 / 23,859 buys | `runs.check.per["W1\|0\|all"].auto`, `runs.cg.per["CG1\|0\|all"].auto` |
| Share of GMGN's room | 0.2140 (CoinGecko table) against 0.2173 (decoded-block table), D = 0; 0.2187 against 0.2199, D = 20 | | `runs.cg.per["CG1\|<D>\|all"].ratio`, `runs.check.per["W1\|<D>\|all"].ratio` |
| Three tables pooled | +0.29 / 0.214 (CoinGecko) against +0.29 / 0.215 (decoded blocks), D = 0 | CG1–CG3 against W1–W3 | `runs.cg.pooled["0\|all"]`, `runs.check.pooled["0\|all"]` |
| Buys whose fill changed | 0 of 23,976 | same buys, W1 against CG1 | per-buy pair replay (`cgp-replay.mjs`); its per-buy output was not kept, the count is from its report |
| Starting table in play | 2,855 of 23,976 buys (11.9%), D = 0; 2,437 of 23,859 (10.2%), D = 20 | ladders that mixed in the starting table | same pair replay and report |
| When it is mixed in | fewer than 8 effective recent buys | the product's threshold | [`service/src/rule/constants.ts`](../../service/src/rule/constants.ts) `MIN_EFFECTIVE_SAMPLE` |

## E. CoinGecko coverage and lag

| Figure | Value | What exactly it is | File and field |
|---|---|---|---|
| Share of the chain's trades CoinGecko listed | 99.83% / 99.31% / 99.79% (W1 / W2 / W3) | chain trades of the collected venues matched by a CoinGecko row: 56,381 of 56,478; 102,609 of 103,320; 74,926 of 75,080 | `results/coingecko-replay/<W>/replay-capd.json` `coverage.chainTrades`, `coverage.chainMissing` |
| Trade-list lag (REST) | median 11.12 s (p90 36.1 s) | `trades` endpoint polled every 10 s; first time a trade appears minus its block time; 31,979 trades, 13 active pools, 8 Dec 2026 11:10–11:40 UTC | `results/coingecko-lag/lag-result.json` `delayS.rest_firstSeen_vs_slotTime` |
| Trades counted | 31,983 | all trades of the 13 pools in the 30 minutes | `tradesCounted` |
| WebSocket lag | median 5.249 s (p90 35.2 s) over 24,484 trades | OnchainTrade channel; the stream stopped at its 25,000-message limit, 24,484 of the 31,983 trades arrived on it | `delayS.ws_firstSeen_vs_slotTime`, `usage.ws.stopped` |
| Credits of the lag run | about 4,933 | REST 1 per call (2,433 calls), WebSocket 0.1 per message | `usage.creditsApprox` |
| Credits for all measurements | about 12,140 (2.4% of a 500,000 quota) | November collection 3,669 calls, 8 Dec window 1,647 calls, lag run about 4,933 credits, earlier trials about 1,891 | call logs of each run (not in the repository), `usage.creditsApprox` |
| Effect of a delayed trade list on the rule | fill moved by at most 0.30 points | decoded blocks; the ladder sees only trades up to 25, 50 or 165 slots (5.3 / 10.7 / 35.3 s) before the reference; each window replayed with fixed percentiles 0.85 / 0.95 / 0.995 and no prior; **flat 50% max slippage**; largest move W2 D = 0, 98.97% → 98.67% at 165 slots | `results/decoded-blocks/feed-delay-excerpt.txt` (output of `scripts/olcu-verify-fresh.mjs`) |

Feed-delay runs, Rung Auto fill (fill difference against GMGN's Auto), from `feed-delay-excerpt.txt`:

| Window, D | no delay | 25 slots | 50 slots | 165 slots |
|---|---|---|---|---|
| W1, 0 | 99.12% (+0.09) | 99.12% (+0.08) | 99.05% (+0.02) | 99.17% (+0.13) |
| W2, 0 | 98.97% (−0.16) | 98.86% (−0.27) | 98.77% (−0.36) | 98.67% (−0.46) |
| W3, 0 | 99.30% (+0.40) | 99.27% (+0.37) | 99.32% (+0.42) | 99.31% (+0.41) |
| W1, 20 | 98.50% (+1.34) | 98.53% (+1.36) | 98.50% (+1.34) | 98.48% (+1.32) |
| W2, 20 | 98.49% (+0.41) | 98.47% (+0.39) | 98.40% (+0.32) | 98.28% (+0.20) |
| W3, 20 | 98.73% (+0.98) | 98.72% (+0.97) | 98.73% (+0.98) | 98.66% (+0.91) |

With no delay this run (fixed percentiles 0.85 / 0.95 / 0.995, no prior, one window at a time) gives a fill difference
of +0.09 / −0.16 / +0.40 points and a share of GMGN's room of 0.318 / 0.147 / 0.359 (W1 / W2 / W3; `ownRungSOL` of the
`AutoM75m15` line divided by that of the `McapTab` line).

## F. GMGN's table

| Figure | Value | What exactly it is | File |
|---|---|---|---|
| Readings | 20 | GMGN's buy panel, 5 Dec 2026, 09:43–09:55 UTC, no wallet connected | [gmgn-readings.md](gmgn-readings.md) |
| Table | 30% / 9.5% / 5.5% / 2.5% | by market cap: below $1M / $1M–10M / $10M–50M / from $50M (the $50M edge chosen inside the observed $34M–$70.5M gap) | [gmgn-readings.md](gmgn-readings.md); `mcapTol` in the scripts |
