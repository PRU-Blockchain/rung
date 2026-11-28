> Method notes of the measurement of Nov 22, 2026, translated from the Turkish original. Written before the project was named Rung: "One Approval, One Buy" was its working title. The script names in it are the originals; the versions in this repository are in [`measure/`](../README.md), which maps every published number to its script and output. The two earlier single-window reports it mentions are not in the repository.

# T3-06 "One Approval, One Buy" · Second measurement: other windows, a subset close to real users, declared tolerance, the cost of a failed try

**Measurement:** Nov 22, 2026. Read-only (`getBlock`, `getTransaction`, `getSignaturesForAddress`, `getBlockTime`; no account, signature, transaction sending or key). Tags: `[measured]` computed from the chain in this session, `[code]` IDL, `[own calculation]` derivation under assumptions, `[inference]`.
**The two earlier reports:** `tekonay-olcum-tutma.md` (W1, single window), `tekonay-olcum-onayarlar.md` (rung presets). The same method and the same simulation were used. W1 was re-fetched in this session, reprocessed with the same logic, and reproduced the earlier numbers: (a) 1-2-3 81.3%; (b1) 77.9% (earlier 77.8%, a difference of one anchor); (c) 98.7%; (d) 90.5%.
**Scripts and raw data:** under `pano/olcum/`: `parse3.mjs` (extended block parser: fee parsing, Jito tip, top-level program list, fee transfers, program of the failed instruction), `blkfetch3.mjs`, `load3.mjs`, `build3.mjs` (buy rows per window: `rows_W1/W2/W3.json`), `report3.mjs` (all tables: `rapor3_tablolar.md`, `rapor3.json`), `pool_age3.mjs`, `tipcheck.mjs`, `sigcheck.mjs`, `extra3.mjs`. Raw blocks: `blk_w1`, `blk_w2`, `blk_w3s`.

## 0. Result (short)

1. **Consistency across windows: launch (a) and the mature pool (c) repeat; transition (b) and the highest-volume pools (d) move.** The 3%-capped 1-2-3 ladder: (a) **80.1–81.3%** (3 windows, 27,403 anchors, 705 tokens; combined 95% CI 79.5–81.6%); (c) **98.7–99.4%** (52,373 anchors, 1,211 pools); (d) **89.6–98.0%**; (b) **77.9–98.9%** (4–5 pools per window).
2. **The "observation that would make us drop the idea" was again not triggered:** in no window and in no situation did the fill rate of the 1-2-3 ladder fall below 77.9%. At launch a single 3% try fills 67.1–70.8%, and the ladder adds +10–13 pp; in (c) ≈0, in (d) −4…+0 pp against a single 3%.
3. **Manual-like buys, in the $5–500 subset:** **no difference** from the whole sample (all situations combined: single 1% 86.0% / 86.1%; 1-2-3 93.1% / 94.0%, difference −0.9 pp, CI −2.0…+0.4). **But there is one within situations: at launch (a) 70.2% / 80.1% (−9.9 pp, CI −14.7…−5.8, n=983); in the mature pool (c) 97.4% / 99.0% (−1.6 pp, CI −2.6…−0.9, n=5,399).** The subset is 6.4% of buys; the manual-like class is 27.6–34.0% of buys, bot-like 55–61%.
4. **The declared tolerance is far above the needed one (the founder's observation is confirmed in the data):** in the 71,873 successful buys where the tolerance could be recovered (30.7% of buys) the declared median is **10.2%** [quartiles 2.4–22.3%], the needed median **0.36%** (p90 8.2%). In **56.8% of buys the declared tolerance is more than 5 times the needed one, in 43.5% more than 10 times** (needed floor 0.5%; with a 1% floor 55.6% / 37.5%). Manual-like $5–500: declared median 20.0%, needed 1.1%; 5×: 67.7%; 10×: 53.1%. Per window, 5×: 56.8% / 44.3% / 66.9%.
5. **A wide tolerance does not worsen the price of the typical buy; the mean difference is created by a jump tail, not by sandwiches.** Individual buy medians are equal (tight ≤5%: +0.13%; wide ≥20%: 0.00%). With same-venue + 10-slot matching the difference in pools is zero (mean +0.86%, CI −0.05…+2.28). On curves the mean difference is +5–8 pp, but **14.9% of wide buys fill with an overpayment above 5% (mean 30.5%)**, i.e. jumps that a tight-tolerance buy could not have bought anyway (truncation effect). The sandwich share is equal in the two groups (0.13% / 0.12%). The part of the sentence "tolerance is an upper bound, it does not change the typical price" is **supported**, the part "the difference comes from accepting jumps" is **supported**, the "sandwich" part is **not supported in this data** (separable sandwiches 0.13%, a lower bound).
6. **The cost of a failed slippage try:** across all failed tries the total fee median is **$0.0004** (135,217 tries, 82.7% of them base fee only); **in the manual-like group median $0.016, p90 $0.56 (n=362)**, because 96% of the failed tries in this group pay a priority fee. **The priority fee is charged on a failed transaction too** (in 35/35 sample transactions the signer's loss = `meta.fee`). **The Jito tip is not charged on a failed transaction** (no extra loss in 25/25 transactions with a declared tip >0). Only 0.5% of the buy tries of manual-like signers fail with a slippage error (bot-like 50.1%).
7. **The biggest limitations:** (i) a weekday morning window could not be done (RPC access; W3 is Saturday 08:00 UTC); (ii) the tolerance could be recovered for only 30.7% of buys (the buy in WSOL-based pools is a `sell*` instruction, which the parser does not record; 171 transfer-fee/taxed token venues are excluded) and there is no tolerance result for (d)/(b); (iii) "manual-like" is a behavioural rule, verified with 40 samples; (iv) the names Axiom/Photon/Bloom could not be tied to the programs in the data.

## 1. Window selection rule (written before looking at the results)

- **Length and method the same as W1:** 3,600 slots (≈12.8 min), `getBlock` full, the same anchor/ladder/situation definitions; for the "$100 buy" the SOL price is the Binance SOLUSDT hourly volume-weighted average of the window's hour (W1: the earlier report's $70.33; W2 $68.2; W3 $67.2).
- **Rule:** "as far back from today as you can reach; a different day and a different hour from W1; one weekday evening and one weekday morning hour UTC." The target top of the hour was converted to its first slot with a `getBlockTime` binary search.
- **W2 = Friday Nov 20, 2026 19:00:00 UTC** (weekday evening), slots 471,846,601–471,850,200. 3,587 blocks read (8 skipped, 5 unreachable).
- **First plan for W3 = Thursday Nov 19 08:00 UTC** (weekday morning, slots 471,261,015–471,264,614). Started and **abandoned**: for blocks of this age only `public.rpc.solanavibestation.com` responds (publicnode says "skipped" with `-32007`; `api.mainnet-beta`, tatum, pocket constantly 429); ≈0.3 blocks/s, full window ≈3 hours. The decision was made without seeing results (the Thursday data was never processed).
- **W3 = Saturday Nov 21, 2026 08:00:00 UTC** (slots 472,064,043–472,067,642). Fallback rule: "the nearest morning hour within the range the fast endpoints hold". 3,600 blocks, 0 skipped. **A weekday morning could not be measured.**
- **Three windows:** Sunday Nov 22 15:24 (W1), Friday Nov 20 19:00 (W2), Saturday Nov 21 08:00 (W3).
- **Data integrity error and fix:** publicnode returns `-32007` in an old/partial range (indistinguishable from a really skipped slot). In the first pass of W3, 296 blocks (8%) had been wrongly written as "skipped"; all of them were deleted and re-fetched from the other endpoints (nothing is written as "skipped" unless three endpoints say the same). W1 (single endpoint, 1 skipped, the same as in the first report) and W2 (three-endpoint vote) were not affected.
- **(b)** is the earlier report's (b1): transition pools seen in the window, the 5 min after the transition (W1 4 pools, W2 5, W3 4). The earlier report's (b2) (the first 10 s after the transition, 16 pools) could not be repeated.
- **(c)** for each window, pools with ≥3 transactions that had a transaction before the reference signature A−20,000 slots (≈72 min) earlier (W2: 679/782 old; W3: 300/346), excluding the 10 highest-volume ones. **(d)** the 10 PumpSwap pools with the highest SOL volume in the window. **(a)** ≤120 s from creation.

## 2. Part 1 result summary (detailed table: Appendix A)

| situation | measure | W1 Sun 15:24 | W2 Fri 19:00 | W3 Sat 08:00 | lowest–highest | combined 95% CI |
|---|---|---|---|---|---|---|
| (a) launch 2 min (n: 7,950 / 9,652 / 9,801) | 1-2-3 fill | 81.3% | 80.1% | 80.4% | 80.1–81.3 | 80.6% (79.5–81.6) |
| | 2-3-5 | 83.4% | 82.1% | 82.8% | 82.1–83.4 | 82.7% (81.9–83.7) |
| | 5-10-15 | 90.6% | 88.2% | 88.9% | 88.2–90.6 | 89.1% (88.4–90.0) |
| | 10-20-30 | 95.2% | 93.6% | 94.3% | 93.6–95.2 | 94.3% (93.7–94.9) |
| | single 3% | 70.8% | 67.1% | 68.2% | 67.1–70.8 | |
| | single 20% | 91.7% | 89.8% | 89.7% | 89.7–91.7 | |
| | mean paid (clipped) 1-2-3 / 10-20-30 | 0.10 / 2.06% | 0.07 / 2.19% | 0.10 / 2.21% | 0.07–0.10 / 2.06–2.21 | |
| (b) transition 5 min (anchors, pools: 303, 4 / 2,924, 5 / 3,079, 4) | 1-2-3 | 77.9% | 84.2% | 98.9% | **77.9–98.9** | 91.1% (80.4–97.9) |
| | 10-20-30 | 96.4% | 99.8% | 100.0% | 96.4–100.0 | |
| | single 3% | 65.7% | 86.3% | 99.0% | 65.7–99.0 | |
| (c) established ≥70 min (n: 12,355 / 17,288 / 22,730) | 1-2-3 | 98.7% | 98.7% | 99.4% | 98.7–99.4 | 99.0% (98.7–99.3) |
| | 2-3-5 | 99.3% | 99.3% | 99.7% | 99.3–99.7 | |
| | single 3% | 98.7% | 98.7% | 99.5% | 98.7–99.5 | |
| (d) top-10 volume (n: 13,499 / 24,421 / 9,528) | 1-2-3 | 90.5% | 89.6% | 98.0% | **89.6–98.0** | 91.5% (89.0–94.4) |
| | 5-10-15 | 99.2% | 99.7% | 100.0% | 99.2–100.0 | |
| | single 3% | 92.7% | 93.3% | 97.7% | 92.7–97.7 | |

- **Do the first window's results repeat?** (a) and (c): yes, within 0.6–1.2 pp. (d): W1 ≈ W2 (90%), W3 98%. (b): no; with 4–5 pools no stable number comes out, "77.9–98.9%" can be written, a single number cannot.
- **Which number moves?** (b): most anchors come from 1–2 pools and depend on that pool's 5 min after the transition; W1's 4 pools were the most volatile ones. (d): in W3 the 10 highest-volume pools moved less (single 3%: 97.7%); the morning-hour hypothesis is `[inference]`, it cannot be verified with a single window.
- **Landing-delay sensitivity (combined, 1-2-3, d=2/3/4):** (a) 84.9 / 80.6 / 78.8; (b) 93.3 / 91.1 / 89.7; (c) 99.1 / 99.0 / 98.9; (d) 93.5 / 91.5 / 90.0.
- **Ladder − single 3% (in the same combined sample):** (a) 80.6 − 68.5 = +12.1 pp; (c) 99.0 − 99.0 = 0; (d) 91.5 − 94.0 = −2.5 (because the first step is 1%); (b) 91.1 − 91.5 = −0.4.

## 3. Part 2 result summary: a subset close to real users

**Classification rule** (signer = fee payer; from the pump/PumpSwap transactions inside the window):
- **Bot-like:** ≥10 pump/PumpSwap transactions in the window **or** ≥2 transactions in the same slot **or** a "private program" in its buy (a top-level program used by <25 distinct signers in the window).
- **Manual-like:** ≤3 pump/PumpSwap transactions in the window, a single transaction per slot, no private program.
- **Ambiguous:** the rest (4–9 transactions).
- **Rationale:** bots send multiple transactions from the same account at high frequency/in the same slot and call their own contract; a manual buyer makes a few transactions in 12.8 min. A Jito tip alone was not counted as a bot indicator (the "MEV protection" setting of terminals also sends a tip); separate column.
- **Router/terminal flag (separate group):** a shared router program in the buy transaction (used by ≥25 distinct signers; Jupiter and Lighthouse excluded) or a popular fee account to which ≥40 distinct signers sent SOL. 19.2% of buys (W1 23.7%, W2 18.4%, W3 16.7%). **I could not attach the names Axiom/Photon/Bloom**: I could not verify the program and account IDs with a reliable source. Verified: `JUP6Lkb…` Jupiter v6; `L2TExMF…` Lighthouse (Phantom wallet guard; [orbmarkets.io](https://orbmarkets.io/address/L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95/history)); `DF1ow4t…` DFlow v4 ([Helius](https://www.helius.dev/parsed-data/dflow/program-v4)). The `GMgnVFR8…`, `GMGNreQc…`, `gmgnpkx…` accounts may be GMGN (vanity prefix, not verified). `6Vo3245esz…` (5,196 signers), `FLASHX8Dr…` (5,048), `term9YPb…`, `proVF4pM…`, and the `KfHbT5J…` fee account (3,702 signers) **could not be labelled**.
- **Jito tip:** a system transfer to the 8 official tip accounts; in 1.7% of buys (in manual-like 1.0%).
- **Independent verification:** `getSignaturesForAddress` (last 100 transactions) for 40 signers of each class from W2: **manual-like** 17/40 accounts have the full 100 transactions, and their 100 transactions span a median of **48.8 hours** (23/40 accounts have fewer than 100 transactions in their lifetime); ambiguous 23/40 full, median 9.1 hours; **bot-like** 29/40 full, median **1.6 hours**. The rule separates account activity. Weak point: accounts that make ≤3 transactions in the window but trade often at other times stay in the manual class (among the manual class's 17 full accounts p25 is 34.7 hours, p75 236.9 hours).
- **Amount band:** SOL amount × the window's SOL price.

**Fill rate (simulation with the buy's own amount; all situations combined, 232,770 anchors):**

| subset | n | 1-2-3 | 2-3-5 | single 1% (tight first try) | single 3% |
|---|---|---|---|---|---|
| all | 232,770 | 94.0% | 95.8% | 86.1% | 92.9% |
| <5 $ / 5–50 $ / 50–500 $ / >500 $ | 144,648 / 52,790 / 35,026 / 306 | 95.3 / 91.7 / 92.2 / 90.2 | 96.5 / 94.5 / 94.8 / 92.2 | 87.6 / 82.4 / 85.5 / 83.3 | 93.6 / 90.8 / 93.0 / 88.9 |
| manual-like / ambiguous / bot-like | 74,586 / 25,233 / 132,951 | 95.9 / 94.8 / 92.8 | 97.9 / 96.7 / 94.5 | 87.3 / 88.9 / 84.9 | 96.6 / 94.6 / 90.5 |
| **manual ∩ 5–500 $** | 14,976 | **93.1%** | **95.6%** | **86.0%** | 93.6% |
| manual ∩ 5–500 $ ∩ no router / router | 9,910 / 5,066 | 96.7 / 86.1 | 98.4 / 90.1 | 91.9 / 74.5 | 97.7 / 85.5 |
| router/terminal (all classes) | 44,846 | 87.3 | 90.5 | 75.9 | 84.1 |

**Question: for manual-like $5–500 buys, does the fill rate of the tight first try differ from the whole sample?** (subset − whole, 95% CI, venue-clustered bootstrap)
- **All situations combined: no.** single 1%: 86.0% / 86.1% (difference −0.1 pp, CI −2.5…+2.2); 1-2-3: −0.9 pp (CI −2.0…+0.4); 2-3-5: −0.2 (CI −1.1…+0.7).
- **By situation: worse at launch and in the mature pool, no difference in (d) and (b).** single 1% difference: (a) **−12.7 pp** (50.4% / 63.1%; CI −18.7…−7.7; n=983); (c) **−2.3 pp** (95.1% / 97.4%; CI −3.7…−1.3; n=5,399); (d) +1.3 (CI −7.7…+11.1; n=2,650); (b) −5.4 (CI −19.4…+13.5; n=667, insufficient).
- **Why "all" looks no different:** the situation mix. The manual∩5–500 subset is concentrated in (c) (36%), 6.6% in (a); 87% of the buys in (a) are bot-like and (a) is already the hardest situation; because the share of manual-like buyers in (a) is low, the overall average is affected less by (a), while the subset is clearly worse than the whole in (a).
- **At launch the manual-like buyer almost always comes through a terminal:** 900/983 of manual∩5–500∩(a) are router/terminal flagged; only 83 anchors without a router (fill rate 51.8%, small n).
- **Amount band effect (a):** <$5 82.1%; $5–50 80.0%; **$50–500 61.1%** (n=1,774); >$500 56.3% (n=32). In (c): <$5 99.7%; $50–500 94.4%.
- **Router effect (within the same situation):** in (c) manual∩5–500: no router 98.9% (n=3,986), router/terminal 93.0% (n=1,413).
- **Manual-like with a Jito tip:** (a) 50.0% (n=92), (c) 98.9% (n=471), (d) 97.8% (n=323).

## 4. Part 3 result summary: declared tolerance and needed

**Recovery method (like the slippage typed in the interface):** from the `buy*` instruction data of the successful buy. **Exact-in** (`buy_exact_quote_in*`, `buy_exact_sol_in`): declared = 1 − `min_tokens_out` / q_ref; needed = 1 − realised_tokens / q_ref. **max_cost** (`buy`, `buy_v2/v3`): declared = `max_sol_cost` / cost_ref − 1; needed = realised_cost / cost_ref − 1. q_ref and cost_ref: with the same spend/amount in the end-of-slot state k=3 slots before the buy (the assumption that the user got the quote at that moment; k=2/4 sensitivity in Appendix A). Fee share: the pump event fields, a fixed 0.3% on PumpSwap `[own calculation]`. A declared value ≥99% (exact-in) or ≥200% (max_cost) is "unprotected" (14.1%) and was clipped to 100% in the statistics.
**Reliability:** `min_out` and `max_cost` are exact from the instruction data; what is uncertain is the moment the quote was taken. In buys whose price stayed stable (|needed|<0.3%) the declared values settle on round numbers (below), so the recovery is correct there; in buys where the price moved (launch) the declared value moves by ± a few pp. Bots take the quote at k=0–1 slots; the declared value of bot max_cost buys looks somewhat larger under the k=3 assumption.
**Coverage:** 71,873 of 234,131 successful buys (30.7%). Not recoverable: in WSOL-based pools the buy is a `sell*` instruction (`parse3` records only `buy*`; most of the highest-volume pools are of this type), routes off the main path, and 171 venues (68,312 buys) were excluded by the "transfer-fee/taxed token" indicator (the vault balance and the tokens reaching the user consistently differ; median needed >5%). **No tolerance result for (d) and (b)** (n=624, 61).

**Gap (k=3, needed floor 0.5%):**

| group | n | declared median [quartiles] | needed median / p90 | gap median [quartiles] | declared >5× | >10× |
|---|---|---|---|---|---|---|
| all | 71,873 | 10.2% [2.4–22.3] | 0.36% / 8.2% | 9.8% [1.7–19.7] | 56.8% | 43.5% |
| (a) launch | 23,693 | 5.5% [0–35.9] | 0.00% / 15.6% | 1.0% [0–30.0] | 34.9% | 31.4% |
| (c) established | 32,231 | 10.3% [6.0–22.0] | 1.12% / 3.6% | 9.8% [4.8–19.1] | 74.5% | 49.5% |
| exact-in (min_out) | 34,894 | 22.1% [17.8–100] | 0.91% / 10.6% | 19.4% [13.2–89.2] | 78.3% | 54.4% |
| max_cost | 36,979 | 5.1% [0–10.2] | 0.34% / 5.2% | 1.8% [0–9.8] | 36.4% | 33.2% |
| manual-like | 14,660 | 10.8% [5.5–30.7] | 1.76% / 6.9% | 9.8% [2.5–21.0] | 56.0% | 37.7% |
| bot-like | 48,993 | 10.1% [0–22.0] | 0.31% / 9.0% | 6.7% [0–19.3] | 52.5% | 43.8% |
| manual ∩ 5–500 $ | 4,955 | 20.0% [7.8–100] | 1.10% / 8.7% | 14.5% [4.9–87.4] | 67.7% | 53.1% |
| router/terminal | 25,054 | 22.9% [9.7–100] | 0.00% / 11.8% | 20.0% [8.0–95.4] | 68.7% | 60.8% |
| no router | 46,819 | 7.5% [0–21.5] | 0.52% / 4.2% | 4.8% [0–9.9] | 50.4% | 34.2% |
| <5 $ / 5–50 $ / 50–500 $ | 48,277 / 18,938 / 4,555 | 10.2% / 10.2 / 21.9 | 0.36% / 0.39 / 0.92 | | 57.0% / 53.4 / 68.1 | 42.2% / 43.9 / 55.0 |

- **The founder's observation ("you enter 3%, it is actually 1%"):** in mature pools (c) the median declared is 10.3%, the median needed 1.1%; at launch the firm result is weak (median declared 5.5% but p90 needed 15.6%, the tail is wide).
- **k sensitivity (5×):** k=2 57.7% / k=3 56.8% / k=4 56.0%. Per window (5×): W1 56.8%; W2 44.3%; W3 66.9% (declared median 10.1% / 8.5% / 12.3%).
- **Limitation:** "needed" can be measured only in **successful** buys (the failed ones were rejected for insufficient tolerance); the distribution is that of the survivors, the real needed value is somewhat higher.

**Declared tolerance distribution** (19,199 buys whose price stayed stable; cell = share within ±0.5 pp, %):

| group | n | 1% | 2% | 3% | 5% | 10% | 15% | 20% | 25% | 30% | 40% | 50% | <0.5% | unprotected (min_out≈0) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| all | 19,199 | 1.0 | 3.5 | 1.2 | 2.4 | 2.8 | 0.9 | **9.5** | 0.9 | 1.5 | 1.4 | 1.4 | 47.3 | 18.0 |
| router/terminal | 9,602 | 1.3 | 7.1 | 2.0 | 3.0 | 5.4 | 1.8 | **19.0** | 1.5 | 2.9 | 2.7 | 2.8 | 5.1 | **30.1** |
| no router | 9,597 | 0.7 | 0.0 | 0.3 | 1.8 | 0.2 | 0.1 | 0.0 | 0.2 | 0.1 | 0.0 | 0.0 | **89.6** | 5.9 |
| manual-like | 2,862 | 2.1 | **21.5** | 5.6 | 6.4 | 4.5 | 1.3 | 9.3 | 0.7 | 3.3 | 1.2 | 0.7 | 3.8 | 26.8 |
| bot-like | 14,600 | 0.5 | 0.2 | 0.2 | 1.7 | 2.3 | 0.8 | 8.0 | 0.9 | 0.8 | 1.4 | 1.5 | 60.7 | |

- **There is a 20% cluster, and it is pronounced in router/terminal-flagged buys (19.0%); in manual-like buys the 2% mode is more pronounced (21.5%).** The 20% share per window: W1 8.9%, W2 7.8%, W3 11.9%. **Consistency with the Axiom and Photon default: consistent, but it cannot be proven.** For Photon a single third-party source says "default max slippage 20%" (a search result summary, not official documentation; no source was found for Axiom); because I cannot name the programs in the data, I cannot tie the 20% mode to a terminal `[inference]`.
- **The unprotected (min_out ≈ 0) cluster is large:** **30.1%** of router/terminal buys, 26.8% of manual-like buys (18.0% of all). These buys, whose declared value is effectively 100% slippage, leave the execution open to sandwiches.
- **The no-router group is bot style:** 89.6% are <0.5% (bots take the quote from their own simulation); these are of the `max_cost` type.
- **1%, 3%, 5%, 10%, 15%, 25%, 30%, 50%:** no pronounced cluster (all 0.9–2.8%); the prominent round values are 20%, 2%, 10%, 5%. "Within ±0.5 pp of any round value": all 26.5%; router/terminal 49.6%; manual 56.4%.

**Does a wide tolerance really make the buy more expensive?** Matching: same venue, same N-slot bin; tight = declared ≤5%, wide = declared ≥20%; the difference of the per-bin means (wide − tight), weighted mean, CI by bin bootstrap.
- **Individual buy medians are equal:** tight (n=20,891) o3 median +0.13%, wide (n=27,878) 0.00%. Sandwich share: tight 0.13%, wide 0.12%.
- **No difference in pools:** 3 slots +1.13% (CI −0.08…+3.46; 90 bins), 10 slots +0.86% (CI −0.05…+2.28; 143 bins).
- **On curves the mean difference is positive:** the o3 measure at 3 slots **+5.26%** (CI +4.41…+6.10; 2,129 bins), at 10 slots **+7.95%** (CI +7.15…+8.69; 3,596 bins). The execution price measure on common ground (log): +1.64% / +2.09%.
- **The source of this difference is the tail and truncation:** **14.9% of wide buys filled with an overpayment above 5% (mean 30.5%)**; a tight-tolerance buy could not have executed at this price (it would have failed), i.e. the tight group contains only those filled at ≤5%. A filter that softens truncation (the declared value falls into the same group at k=1 and at k=3): at 3 slots +0.67% (CI −0.04…+1.37), at 10 slots **−1.86%** (CI −2.68…−1.03); bots excluded ∩ same group: +2.40% / +2.72% (CI 1.28…3.88; 76 / 133 bins, median +0.06%…+0.12). So the sign and size depend on the conditioning; no single number comes out.
- **Testing the sentence** ("tolerance is only an upper bound, under honest execution it does not change the price; the difference is created by accepting sandwiches and price jumps"): for the typical buy and for pools **supported**; "accepting jumps" **supported** (14.9% of wide buys with a mean overpayment of 30.5%); "sandwich" **not supported in this data** (separable sandwiches 0.13% and equal in the two groups; but this is a lower bound).

**Declared tolerance of sandwich victims** (66 victims with a recoverable tolerance; 294 victims in total; lower bound: same slot, same signer buy–sell):

| bucket | buys | victims | /10,000 (Wilson 95%) | Bitquery bucket /10,000 (earlier report) |
|---|---|---|---|---|
| ≤3% | 19,150 | 26 | 13.6 (9.3–19.9) | 8 |
| 3–10% | 11,291 | 5 | 4.4 (1.9–10.4) | 44 |
| 10–20% | 13,553 | 1 | 0.7 (0.1–4.2) | 87 |
| >20% | 27,878 | 34 | 12.2 (8.7–17.0) | 148 |

- **Can I reproduce Bitquery's bucket rates in this sample: no.** The rate does not rise with tolerance (≤3% and >20% are at the same level, the middle buckets are low) and the absolute values are lower than Bitquery's; separable sandwiches are a lower bound, the bucket/universe definition may differ, and 66 victims are not enough per bucket. The victims' declared median is 22.3% [0–62.9], in buys without a sandwich 10.2%.

## 5. Part 4 result summary: the cost of a failed try

**Definition:** a buy that failed with a slippage error = an error code (pump 6002/6042, PumpSwap 6004/6040) and the presence of that program's buy instruction in the transaction; 135,217 tries (74,471 of them directly from that program; 60,746 fail inside a router/bot program, where 6xxx codes can collide across programs, i.e. an upper bound). **Failure rate** (failed / (failed + successful), per buy): W1 35.1%; W2 44.9%; W3 19.9%. By class: manual-like **0.5%** (362 / 75,396), ambiguous 1.7% (450 / 25,823), bot-like **50.1%** (134,405 / 268,129).

| group | n | base $ mean | priority fee $ median / p90 | **total fee $ median / p90** | with a declared Jito tip | with priority >0 |
|---|---|---|---|---|---|---|
| all | 135,217 | 0.00034 | 0.00007 / 0.00162 | **0.00041 / 0.00196** | 11.4% | 87.0% |
| (a) launch | 24,836 | 0.00034 | 0.00002 / 0.00162 | 0.00038 / 0.00198 | 17.7% | 82.4% |
| (b) transition | 9,587 | 0.00034 | 0.00000 / 0.00046 | 0.00034 / 0.00081 | 0% | 100% |
| (c) established | 2,714 | 0.00035 | 0.00001 / 0.00176 | 0.00036 / 0.00211 | 0.9% | 99.7% |
| (d) top-10 | 27,239 | 0.00035 | 0.00002 / 0.00044 | 0.00037 / 0.00078 | 0% | 95.9% |
| pump curve / PumpSwap | 51,802 / 83,415 | 0.00034 | 0.00001 / 0.00014 | 0.00035 / 0.00049 | 29.7% / 0.1% | 70.3% / 97.3% |
| bot-like | 134,405 | 0.00034 | 0.00007 / 0.00161 | 0.00041 / 0.00195 | 11.5% | 87.0% |
| **manual-like** | **362** | 0.00035 | **0.01558 / 0.56264** | **0.01591 / 0.56299** | 4.4% | 95.9% |
| manual ∩ router/terminal | 178 | 0.00035 | 0.00974 / 0.34100 | 0.01009 / 0.34134 | 6.7% | 99.4% |
| manual ∩ no router | 184 | 0.00034 | 0.05654 / 0.70330 | 0.05690 / 0.70365 | 2.2% | 92.4% |
| manual ∩ launch (a) | 203 | 0.00034 | 0.04396 / 0.70330 | 0.04431 / 0.70365 | 7.9% | 99.5% |

- **In the "manual-like" group the typical cost of a failed try is ≈ $0.016 (median), p90 $0.56, mean $0.36 (n=362).** Median per window: W1 $0.018, W2 $0.009, W3 $0.041. For bots the median is $0.0004 (base fee only). The difference comes from 98% of the fee of manual-like accounts being priority fee (a high-priority setting). Because of the small n and the variety of settings (median 1.6 cents, one in every 10 failures ≥56 cents) the range is wide.
- **The priority fee is charged on a failed transaction too `[measured]`:** in 35 failed slippage transactions checked with `getTransaction` (25 of them with a declared Jito tip >0; 10 with a priority fee of 120,300–1,100,000 lamports) the drop in the signer's balance is **exactly `meta.fee`** (35/35, difference 0); `meta.fee` includes the base + priority fee. **The declared Jito tip is not charged on a failed transaction** (25/25: no extra loss; in a failed transaction the tip transfer is rolled back). The same holds in the broad sample: in 87.0% of failed slippage tries `fee − 5000×signatures` > 0. Evidence file: `pano/olcum/tipcheck_rows_test_json.json`.
- **In 82.7% of failed tries the median of the total is "base fee only" (5,000 lamports/signature)**; the cost tail comes from the priority fee.

## 6. Limitations and what could not be verified

1. **No weekday morning window** (§1): the three windows are Sunday 15:24, Friday 19:00, Saturday 08:00 UTC; all in the week of Nov 19–22, 2026 (SOL $67–70). Asian/US hours and other weeks were not measured.
2. **Manual-like is a class, not an identity.** Verified with 40 samples; bots that make few transactions in the window can enter the manual class. The manual class is 27.6–34.0% of buys; the median buy amount is $1.1–1.9.
3. **Terminal/router could not be named** (the program and fee account mapping of Axiom, Photon, Bloom, Trojan, GMGN could not be verified with a reliable source); the flag is structural, not by name. `[unverified]`.
4. **Tolerance recovery in 30.7% of buys**; WSOL-based pools and 171 transfer-fee/taxed token venues are excluded; no tolerance result for (d), (b). The declared value depends on the k=3 quote assumption.
5. **"Needed" can be measured only in a successful buy** (survivorship bias).
6. **The matched comparison carries a truncation effect;** in the manual-like subset there are not enough matched bins (16 at 3 slots, 35 at 10 slots).
7. **Sandwich detection is a lower bound** (same slot, same signer buy–sell): 0.097–0.140%; it does not catch Jito bundles and multi-signer structures.
8. **Among the failed tries, the 60,746 transactions that fail inside a router carry a code-collision risk** (upper bound). The situation of a failed buy could be determined only from the venue's in-window transaction history: 57.5% have no situation.
9. **The failed-buy rate is very sensitive to the window** (19.9–44.9%); a single number cannot be written.
10. **Axiom/Photon 20% default:** only one third-party blog (Photon); no source for Axiom.
11. **(b2)** (the first 10 s after the transition, 16 pools) could not be repeated.
12. **Instead of the earlier report's "tolerance" proxy** (`qtok/min_out − 1`, 25% mode), this report uses the interface slippage definition; the numbers are not comparable.

## 7. Numbers that could go into the README (at most eight)

1. **"On a newly launched token (first 2 min) the 1-2-3% ladder fills 80–81% of buys; a single 3% try 67–71%":** 3 windows, 27,403 buys, 705 tokens; across windows 80.1–81.3% (combined CI 79.5–81.6%). Weak: 87% of buys are bots; for the manual-like $5–500 buyer only 70.2%.
2. **"In a mature pool (≥70 min) a single 3% try already fills 98.7–99.5%; the ladder adds ≈0":** 52,373 buys, 1,211 pools, 3 windows. Weak: age ≥72 min reference; manual-like $5–500 97.4% (−1.6 pp).
3. **"In the 10 highest-volume pools the 1-2-3 ladder fills 90–98%, 5-10-15 fills 99.2–100%":** 47,448 buys, 30 pools. Weak: the window range is wide (W3 98%, W1–W2 90%); selection by volume.
4. **"In the 5 min after the transition from curve to pool, 1-2-3 fills 78–99%":** 13 pools, 4–5 per window; a single number cannot be written (the number moves).
5. **"The tolerance users enter is on average more than 5 times what the buy needs: >5× in 57% of buys, >10× in 44% (median declared 10%, median needed 0.4%)":** 71,873 successful buys (30.7% of buys); per window >5×: 44.3–66.9%. Weak: the recovery depends on the k=3 quote assumption; successful buys only; WSOL-based pools excluded.
6. **"30% of the buys that come from a router/terminal are unprotected (min_out≈0), 19% are sent with exactly 20% slippage":** 9,602 buys whose price stayed stable. Weak: the terminal name could not be verified; only buys whose instruction could be decoded.
7. **"A wide tolerance does not worsen the price of the typical buy (median difference ≈0, in pools the mean is ≈0 too); the difference comes from the jump above 5% in 15% of wide-tolerance buys, not from sandwiches (0.13%)":** 3 windows, 20,891 tight / 27,878 wide buys. Weak: truncation effect; the result depends on the conditioning; the pool subset is 90–143 bins.
8. **"A buy that failed with a slippage error costs a bot $0.0004 and a manual-like user a median $0.016 (p90 $0.56); the priority fee is charged on a failure too, the Jito tip is not":** 135,217 failed (manual-like 362), direct evidence from 35 transactions. Weak: the manual-like n is small; it depends on the fee setting; the failure rate is 20–45% across windows.

## 8. Numbers that changed from the earlier reports

| earlier report / number | in this report | status |
|---|---|---|
| fill §0: (b) 75.5% (b2, 16 pools, first 10 s) / 77.8% (b1) | (b1) W1 77.9%; W2 84.2%; W3 98.9%; **77.9–98.9%** | should not be written as the number of a single window |
| (d) 10 highest-volume: 90.5% | **89.6–98.0%** | the range widened |
| (a): 81.3% | **80.1–81.3%** | repeated |
| (c): 98.7% | **98.7–99.4%** | repeated |
| median buy amount 0.026 SOL ≈ $1.8 | W1 $1.83; W2 $1.88; W3 **$1.08** | W3 smaller |
| sandwich 0.13% (lower bound) | W1 0.133; W2 0.140; W3 **0.097**; combined 0.126 | repeated |
| failures: pump 6.2%, PumpSwap 26.7% (slippage-coded, in a transaction containing a buy) | failed/(failed+successful) W1 35.1%, W2 44.9%, W3 19.9% | depends on the definition and the window; no single number |
| presets: Normal buy 2-3-5 (c) 99.3% | **99.3–99.7%** | repeated |
| presets: Fast buy 5-10-15 (d) 99.2% | **99.2–100.0%** | repeated |
| presets: Launch hunt 10-20-30 (a) 95.2% | **93.6–95.2%** | W1 the highest |
| presets: Launch hunt 10-20-30 (b) 96.4–96.6% | **96.4–100.0%** (b1) | repeated |
| presets: the ladder fills +3.5 pp more than single 20% (a) | W1 +3.5; W2 +3.8; W3 +4.6 | repeated |
| limitation "single window" | three windows (one of them a weekday evening) | partly closed; no weekday morning |
| limitation "most buys are bots, retail was not measured" | manual-like subset measured (28–34% of buys; $5–500 ∩ manual 6.4%) | partly closed |
| earlier tolerance proxy (`qtok/min_out − 1`, "25%" mode) | interface slippage definition (1 − min_out/q_ref), "20%" mode | the definition changed, not comparable |

## 9. What could not be verified, and the plan for a second try

1. **Terminal naming:** verify the program and the fee account from official documentation/GitHub/a Solscan label (may require a login); or a test transaction in a wallet (test needed).
2. **Tolerance in WSOL-based pools:** add the `sell`/`sell_v2` instructions to `parse3` and re-fetch W1 and W3 (fast endpoint) (≈25 min/window); W2 ≈1 hour with the slow endpoint.
3. **Weekday morning window:** Tuesday–Wednesday 08:00 UTC or Thursday Nov 19 (slow endpoint ≈3 hours); the fast endpoints do not reach back to this age.
4. **Verification of the manual-like class:** a larger account-age sample (today 40/class).
5. **Removing truncation from the wide-tolerance comparison:** match the instruction data of the failed tries (today `a2` is recorded, no ref state) with the successful tries; pairs in which the same signer's tight try fails and the wide try fills.
6. **Sandwich reproduction:** multi-slot / multi-signer sandwich detection (Jito bundle).
7. **Candidates for the pre-event test list (requiring an account, "test needed"):** a ladder try with a single approval in a real wallet (Transaction v1/durable nonce, four transactions in one slot); whether the priority fee is charged on a failed try; the effect of a tight tolerance + high-priority setting on the cost of a failure.

---

# Appendix A · Detailed tables (generated automatically: `pano/olcum/report3.mjs`, input `rows_W1/W2/W3.json`)

## Part 1 · Ladder table per window (X = $100, landing delay d = 3 slots)
Cell: fill rate / mean overpayment vs P0 among filled buys (drops count as 0, "clipped"). n = anchor buys (venues).

### (a) launch 2 min
| window | n (venues) | 1-2-3 | 2-3-5 | 5-10-15 | 10-20-30 | single 2% | single 3% | single 5% | single 10% | single 20% |
|---|---|---|---|---|---|---|---|---|---|---|
| W1 | 7950 (222) | 81.3% / 0.10% | 83.4% / 0.22% | 90.6% / 0.96% | 95.2% / 2.06% | 68.4% / 0.11% | 70.8% / 0.19% | 75.1% / 0.40% | 81.7% / 0.95% | 91.7% / 2.45% |
| W2 | 9652 (261) | 80.1% / 0.07% | 82.1% / 0.16% | 88.2% / 0.89% | 93.6% / 2.19% | 65.3% / 0.08% | 67.1% / 0.14% | 70.5% / 0.33% | 78.7% / 1.07% | 89.8% / 2.73% |
| W3 | 9801 (222) | 80.4% / 0.10% | 82.8% / 0.22% | 88.9% / 0.94% | 94.3% / 2.21% | 65.9% / 0.12% | 68.2% / 0.19% | 71.6% / 0.38% | 78.9% / 1.02% | 89.7% / 2.66% |
| all | 27403 (705) | 80.6% / 0.09% | 82.7% / 0.20% | 89.1% / 0.93% | 94.3% / 2.16% | 66.4% / 0.10% | 68.5% / 0.17% | 72.2% / 0.37% | 79.6% / 1.02% | 90.3% / 2.62% |
| **range (windows with n≥100: W1,W2,W3)** | | 80.1%–81.3% | 82.1%–83.4% | 88.2%–90.6% | 93.6%–95.2% | 65.3%–68.4% | 67.1%–70.8% | 70.5%–75.1% | 78.7%–81.7% | 89.7%–91.7% |
| **clipped payment range** | | 0.07%–0.10% | 0.16%–0.22% | 0.89%–0.96% | 2.06%–2.21% | 0.08%–0.12% | 0.14%–0.19% | 0.33%–0.40% | 0.95%–1.07% | 2.45%–2.73% |

### (b) transition 5 min
| window | n (venues) | 1-2-3 | 2-3-5 | 5-10-15 | 10-20-30 | single 2% | single 3% | single 5% | single 10% | single 20% |
|---|---|---|---|---|---|---|---|---|---|---|
| W1 | 303 (4) | 77.9% / 0.08% | 80.5% / 0.21% | 93.4% / 1.53% | 96.4% / 2.32% | 63.4% / 0.03% | 65.7% / 0.12% | 73.6% / 0.54% | 86.1% / 1.52% | 96.4% / 2.79% |
| W2 | 2924 (5) | 84.2% / 0.32% | 92.6% / 0.59% | 99.5% / 1.15% | 99.8% / 1.26% | 74.9% / 0.48% | 86.3% / 0.74% | 96.2% / 1.05% | 98.5% / 1.18% | 99.4% / 1.30% |
| W3 | 3079 (4) | 98.9% / 0.14% | 99.2% / 0.15% | 99.9% / 0.21% | 100.0% / 0.22% | 98.5% / 0.13% | 99.0% / 0.14% | 99.4% / 0.16% | 99.7% / 0.18% | 100.0% / 0.21% |
| all | 6306 (13) | 91.1% / 0.21% | 95.2% / 0.35% | 99.4% / 0.70% | 99.7% / 0.80% | 85.9% / 0.27% | 91.5% / 0.40% | 96.6% / 0.58% | 98.5% / 0.70% | 99.5% / 0.83% |
| **range (windows with n≥100: W1,W2,W3)** | | 77.9%–98.9% | 80.5%–99.2% | 93.4%–99.9% | 96.4%–100.0% | 63.4%–98.5% | 65.7%–99.0% | 73.6%–99.4% | 86.1%–99.7% | 96.4%–100.0% |
| **clipped payment range** | | 0.08%–0.32% | 0.15%–0.59% | 0.21%–1.53% | 0.22%–2.32% | 0.03%–0.48% | 0.12%–0.74% | 0.16%–1.05% | 0.18%–1.52% | 0.21%–2.79% |

### (c) established ≥70 min
| window | n (venues) | 1-2-3 | 2-3-5 | 5-10-15 | 10-20-30 | single 2% | single 3% | single 5% | single 10% | single 20% |
|---|---|---|---|---|---|---|---|---|---|---|
| W1 | 12355 (305) | 98.7% / 0.05% | 99.3% / 0.07% | 99.7% / 0.10% | 99.9% / 0.14% | 98.2% / 0.03% | 98.7% / 0.05% | 99.3% / 0.07% | 99.7% / 0.10% | 99.8% / 0.12% |
| W2 | 17288 (623) | 98.7% / 0.04% | 99.3% / 0.06% | 99.7% / 0.10% | 99.9% / 0.13% | 98.2% / 0.03% | 98.7% / 0.04% | 99.3% / 0.06% | 99.6% / 0.09% | 99.8% / 0.11% |
| W3 | 22730 (283) | 99.4% / 0.05% | 99.7% / 0.06% | 99.9% / 0.07% | 100.0% / 0.09% | 99.2% / 0.04% | 99.5% / 0.05% | 99.7% / 0.06% | 99.9% / 0.07% | 99.9% / 0.07% |
| all | 52373 (1211) | 99.0% / 0.04% | 99.5% / 0.06% | 99.8% / 0.09% | 99.9% / 0.11% | 98.6% / 0.04% | 99.0% / 0.05% | 99.5% / 0.06% | 99.7% / 0.08% | 99.9% / 0.10% |
| **range (windows with n≥100: W1,W2,W3)** | | 98.7%–99.4% | 99.3%–99.7% | 99.7%–99.9% | 99.9%–100.0% | 98.2%–99.2% | 98.7%–99.5% | 99.3%–99.7% | 99.6%–99.9% | 99.8%–99.9% |
| **clipped payment range** | | 0.04%–0.05% | 0.06%–0.07% | 0.07%–0.10% | 0.09%–0.14% | 0.03%–0.04% | 0.04%–0.05% | 0.06%–0.07% | 0.07%–0.10% | 0.07%–0.12% |

### (d) top-10 volume
| window | n (venues) | 1-2-3 | 2-3-5 | 5-10-15 | 10-20-30 | single 2% | single 3% | single 5% | single 10% | single 20% |
|---|---|---|---|---|---|---|---|---|---|---|
| W1 | 13499 (10) | 90.5% / 0.22% | 94.9% / 0.36% | 99.2% / 0.66% | 99.8% / 0.76% | 88.1% / 0.25% | 92.7% / 0.36% | 96.9% / 0.51% | 99.1% / 0.65% | 99.6% / 0.71% |
| W2 | 24421 (10) | 89.6% / 0.27% | 95.2% / 0.44% | 99.7% / 0.71% | 99.9% / 0.74% | 87.8% / 0.34% | 93.3% / 0.46% | 98.1% / 0.63% | 99.7% / 0.72% | 99.9% / 0.75% |
| W3 | 9528 (10) | 98.0% / 0.18% | 99.6% / 0.28% | 100.0% / 0.36% | 100.0% / 0.37% | 93.5% / 0.19% | 97.7% / 0.29% | 99.8% / 0.36% | 100.0% / 0.37% | 100.0% / 0.37% |
| all | 47448 (30) | 91.5% / 0.23% | 96.0% / 0.38% | 99.6% / 0.63% | 99.9% / 0.67% | 89.0% / 0.28% | 94.0% / 0.40% | 98.1% / 0.54% | 99.6% / 0.63% | 99.8% / 0.66% |
| **range (windows with n≥100: W1,W2,W3)** | | 89.6%–98.0% | 94.9%–99.6% | 99.2%–100.0% | 99.8%–100.0% | 87.8%–93.5% | 92.7%–97.7% | 96.9%–99.8% | 99.1%–100.0% | 99.6%–100.0% |
| **clipped payment range** | | 0.18%–0.27% | 0.28%–0.44% | 0.36%–0.71% | 0.37%–0.76% | 0.19%–0.34% | 0.29%–0.46% | 0.36%–0.63% | 0.37%–0.72% | 0.37%–0.75% |

### Windows combined, 95% confidence interval (venue-clustered bootstrap), fill rate
| situation | 1-2-3 | 2-3-5 | 5-10-15 | 10-20-30 | single 3% | single 20% |
|---|---|---|---|---|---|---|
| (a) launch 2 min n=27403 | 80.6% (79.5%–81.6%) | 82.7% (81.9%–83.7%) | 89.1% (88.4%–90.0%) | 94.3% (93.7%–94.9%) | 68.5% (67.5%–69.7%) | 90.3% (89.3%–91.3%) |
| (b) transition 5 min n=6306 | 91.1% (80.4%–97.9%) | 95.2% (86.7%–98.6%) | 99.4% (96.1%–100.0%) | 99.7% (98.2%–100.0%) | 91.5% (74.4%–97.7%) | 99.5% (97.0%–100.0%) |
| (c) established ≥70 min n=52373 | 99.0% (98.7%–99.3%) | 99.5% (99.3%–99.6%) | 99.8% (99.7%–99.9%) | 99.9% (99.9%–100.0%) | 99.0% (98.7%–99.3%) | 99.9% (99.8%–99.9%) |
| (d) top-10 volume n=47448 | 91.5% (89.0%–94.4%) | 96.0% (94.4%–97.8%) | 99.6% (99.4%–99.9%) | 99.9% (99.9%–100.0%) | 94.0% (91.6%–96.6%) | 99.8% (99.7%–100.0%) |

### Landing-delay sensitivity (combined), 1-2-3 and 10-20-30 fill, d = 2 / 3 / 4 slots
| situation | 1-2-3 d2 / d3 / d4 | 10-20-30 d2 / d3 / d4 |
|---|---|---|
| (a) launch 2 min | 84.9% / 80.6% / 78.8% | 95.8% / 94.3% / 93.1% |
| (b) transition 5 min | 93.3% / 91.1% / 89.7% | 99.9% / 99.7% / 99.7% |
| (c) established ≥70 min | 99.1% / 99.0% / 98.9% | 99.9% / 99.9% / 99.9% |
| (d) top-10 volume | 93.5% / 91.5% / 90.0% | 99.9% / 99.9% / 99.9% |

## Part 2 · Subsets (3 windows combined; ladder simulated with the anchor buy's OWN amount, as a buy of its own size)

### All situations, own amount
| subset | n | share | 1-2-3 | 2-3-5 | 10-20-30 | single 1% (tight first try) | single 3% | single 20% | clipped mean payment (2-3-5) |
|---|---|---|---|---|---|---|---|---|---|
| all | 232770 | 100.0% | 94.0% | 95.8% | 98.9% | 86.1% | 92.9% | 98.0% | 0.20% |
| <5 $ | 144648 | 62.1% | 95.3% | 96.5% | 98.8% | 87.6% | 93.6% | 97.9% | 0.17% |
| 5–50 $ | 52790 | 22.7% | 91.7% | 94.5% | 98.9% | 82.4% | 90.8% | 97.9% | 0.26% |
| 50–500 $ | 35026 | 15.0% | 92.2% | 94.8% | 99.2% | 85.5% | 93.0% | 98.7% | 0.21% |
| >500 $ | 306 | 0.1% | 90.2% | 92.2% | 97.4% | 83.3% | 88.9% | 95.8% | 0.24% |
| manual-like | 74586 | 32.0% | 95.9% | 97.9% | 99.8% | 87.3% | 96.6% | 99.7% | 0.24% |
| bot-like | 132951 | 57.1% | 92.8% | 94.5% | 98.3% | 84.9% | 90.5% | 96.9% | 0.18% |
| ambiguous | 25233 | 10.8% | 94.8% | 96.7% | 99.6% | 88.9% | 94.6% | 99.1% | 0.19% |
| manual ∩ 5–500 $ | 14976 | 6.4% | 93.1% | 95.6% | 99.1% | 86.0% | 93.6% | 98.8% | 0.23% |
| manual ∩ 5–500 $ ∩ no router | 9910 | 4.3% | 96.7% | 98.4% | 99.7% | 91.9% | 97.7% | 99.6% | 0.16% |
| manual ∩ 5–500 $ ∩ router/terminal | 5066 | 2.2% | 86.1% | 90.1% | 98.1% | 74.5% | 85.5% | 97.2% | 0.40% |
| manual ∩ has Jito tip | 1064 | 0.5% | 93.2% | 94.9% | 97.3% | 89.2% | 93.9% | 97.0% | 0.16% |
| router/terminal (all classes) | 44846 | 19.3% | 87.3% | 90.5% | 97.7% | 75.9% | 84.1% | 95.7% | 0.30% |
| has Lighthouse (Phantom guard) | 1159 | 0.5% | 74.5% | 79.8% | 96.9% | 55.1% | 67.0% | 94.8% | 0.55% |
| bot ∩ 5–500 $ | 56759 | 24.4% | 91.0% | 93.9% | 98.8% | 82.0% | 90.6% | 97.8% | 0.25% |

### All situations, fixed X = 100 $ (comparison)
| subset | n | share | 1-2-3 | 2-3-5 | 10-20-30 | single 1% (tight first try) | single 3% | single 20% | clipped mean payment (2-3-5) |
|---|---|---|---|---|---|---|---|---|---|
| all | 232770 | 100.0% | 94.1% | 95.9% | 99.2% | 86.3% | 93.1% | 98.6% | 0.20% |
| <5 $ | 144648 | 62.1% | 95.4% | 96.7% | 99.2% | 87.8% | 93.9% | 98.7% | 0.18% |
| 5–50 $ | 52790 | 22.7% | 91.8% | 94.6% | 99.0% | 82.5% | 90.9% | 98.2% | 0.26% |
| 50–500 $ | 35026 | 15.0% | 92.3% | 94.9% | 99.2% | 85.5% | 93.0% | 98.7% | 0.21% |
| >500 $ | 306 | 0.1% | 89.9% | 92.2% | 96.7% | 83.3% | 88.9% | 95.8% | 0.25% |
| manual-like | 74586 | 32.0% | 95.9% | 97.9% | 99.8% | 87.4% | 96.6% | 99.7% | 0.24% |
| bot-like | 132951 | 57.1% | 93.0% | 94.7% | 98.7% | 85.1% | 90.8% | 97.9% | 0.18% |
| ambiguous | 25233 | 10.8% | 94.9% | 96.8% | 99.6% | 88.9% | 94.7% | 99.3% | 0.19% |
| manual ∩ 5–500 $ | 14976 | 6.4% | 93.2% | 95.7% | 99.2% | 86.1% | 93.6% | 98.8% | 0.23% |
| manual ∩ 5–500 $ ∩ no router | 9910 | 4.3% | 96.8% | 98.4% | 99.7% | 91.9% | 97.7% | 99.6% | 0.16% |
| manual ∩ 5–500 $ ∩ router/terminal | 5066 | 2.2% | 86.1% | 90.2% | 98.2% | 74.6% | 85.6% | 97.3% | 0.40% |
| manual ∩ has Jito tip | 1064 | 0.5% | 93.2% | 94.9% | 97.4% | 89.2% | 94.0% | 97.2% | 0.16% |
| router/terminal (all classes) | 44846 | 19.3% | 87.5% | 90.7% | 98.2% | 76.0% | 84.5% | 96.8% | 0.31% |
| has Lighthouse (Phantom guard) | 1159 | 0.5% | 74.9% | 80.4% | 97.8% | 55.2% | 67.8% | 96.7% | 0.56% |
| bot ∩ 5–500 $ | 56759 | 24.4% | 91.1% | 94.0% | 98.9% | 82.0% | 90.6% | 98.1% | 0.25% |

### (a) launch 2 min, own amount
| subset | n | share | 1-2-3 | 2-3-5 | 10-20-30 | single 1% (tight first try) | single 3% | single 20% | clipped mean payment (2-3-5) |
|---|---|---|---|---|---|---|---|---|---|
| all | 27403 | 100.0% | 80.1% | 82.0% | 92.8% | 63.1% | 67.5% | 86.9% | 0.18% |
| <5 $ | 16658 | 60.8% | 82.1% | 83.3% | 92.4% | 65.8% | 68.1% | 86.2% | 0.11% |
| 5–50 $ | 8939 | 32.6% | 80.0% | 82.8% | 94.7% | 62.5% | 69.7% | 89.8% | 0.26% |
| 50–500 $ | 1774 | 6.5% | 61.1% | 65.8% | 87.5% | 40.7% | 50.1% | 80.3% | 0.50% |
| >500 $ | 32 | 0.1% | 56.3% | 59.4% | 75.0% | 43.8% | 53.1% | 62.5% | 0.66% |
| manual-like | 1660 | 6.1% | 79.4% | 82.8% | 94.0% | 64.9% | 75.6% | 92.1% | 0.37% |
| bot-like | 23765 | 86.7% | 80.3% | 81.9% | 92.4% | 63.0% | 66.6% | 86.2% | 0.15% |
| ambiguous | 1978 | 7.2% | 77.3% | 81.4% | 96.4% | 61.6% | 70.4% | 92.2% | 0.37% |
| manual ∩ 5–500 $ | 983 | 3.6% | 70.2% | 74.8% | 90.9% | 50.4% | 64.6% | 88.0% | 0.52% |
| manual ∩ 5–500 $ ∩ no router | 83 | 0.3% | 51.8% | 51.8% | 67.5% | 37.3% | 48.2% | 62.7% | 0.42% |
| manual ∩ 5–500 $ ∩ router/terminal | 900 | 3.3% | 71.9% | 76.9% | 93.1% | 51.6% | 66.1% | 90.3% | 0.53% |
| manual ∩ has Jito tip | 92 | 0.3% | 50.0% | 53.3% | 68.5% | 39.1% | 52.2% | 67.4% | 0.59% |
| router/terminal (all classes) | 13653 | 49.8% | 78.9% | 81.8% | 94.1% | 61.9% | 69.0% | 88.7% | 0.28% |
| has Lighthouse (Phantom guard) | 544 | 2.0% | 75.7% | 78.5% | 94.7% | 55.9% | 64.2% | 91.9% | 0.35% |
| bot ∩ 5–500 $ | 8460 | 30.9% | 78.3% | 80.9% | 93.4% | 60.4% | 66.8% | 87.8% | 0.24% |

### (b) transition 5 min, own amount
| subset | n | share | 1-2-3 | 2-3-5 | 10-20-30 | single 1% (tight first try) | single 3% | single 20% | clipped mean payment (2-3-5) |
|---|---|---|---|---|---|---|---|---|---|
| all | 6306 | 100.0% | 91.0% | 95.0% | 99.4% | 76.0% | 91.3% | 98.9% | 0.35% |
| <5 $ | 4947 | 78.4% | 91.5% | 95.1% | 99.4% | 78.0% | 91.8% | 98.8% | 0.30% |
| 5–50 $ | 732 | 11.6% | 87.2% | 92.8% | 99.6% | 65.0% | 85.7% | 99.2% | 0.53% |
| 50–500 $ | 577 | 9.2% | 90.6% | 96.9% | 100.0% | 71.1% | 93.9% | 100.0% | 0.49% |
| >500 $ | 50 | 0.8% | 100.0% | 100.0% | 100.0% | 96.0% | 100.0% | 100.0% | 0.18% |
| manual-like | 2131 | 33.8% | 83.2% | 92.7% | 99.9% | 58.6% | 88.1% | 99.9% | 0.60% |
| bot-like | 3743 | 59.4% | 96.1% | 96.8% | 99.2% | 87.3% | 93.9% | 98.5% | 0.18% |
| ambiguous | 432 | 6.9% | 84.7% | 91.0% | 99.5% | 65.0% | 84.7% | 98.6% | 0.58% |
| manual ∩ 5–500 $ | 667 | 10.6% | 89.5% | 95.8% | 100.0% | 70.6% | 94.0% | 100.0% | 0.47% |
| manual ∩ 5–500 $ ∩ no router | 562 | 8.9% | 89.3% | 95.9% | 100.0% | 70.5% | 94.7% | 100.0% | 0.45% |
| manual ∩ 5–500 $ ∩ router/terminal | 105 | 1.7% | 90.5% | 95.2% | 100.0% | 71.4% | 90.5% | 100.0% | 0.54% |
| manual ∩ has Jito tip | 41 | 0.7% | 82.9% | 90.2% | 100.0% | 65.9% | 85.4% | 100.0% | 0.59% |
| router/terminal (all classes) | 699 | 11.1% | 83.4% | 88.8% | 98.1% | 60.8% | 79.0% | 96.6% | 0.54% |
| has Lighthouse (Phantom guard) | 31 | 0.5% | 71.0% | 83.9% | 100.0% | 19.4% | 64.5% | 100.0% | 1.04% |
| bot ∩ 5–500 $ | 383 | 6.1% | 88.3% | 93.2% | 99.2% | 62.9% | 82.2% | 98.4% | 0.50% |

### (c) established ≥70 min, own amount
| subset | n | share | 1-2-3 | 2-3-5 | 10-20-30 | single 1% (tight first try) | single 3% | single 20% | clipped mean payment (2-3-5) |
|---|---|---|---|---|---|---|---|---|---|
| all | 52373 | 100.0% | 99.0% | 99.4% | 99.9% | 97.4% | 99.0% | 99.9% | 0.06% |
| <5 $ | 38575 | 73.7% | 99.7% | 99.8% | 100.0% | 98.6% | 99.7% | 99.9% | 0.04% |
| 5–50 $ | 10536 | 20.1% | 98.0% | 99.0% | 99.9% | 95.4% | 98.0% | 99.9% | 0.11% |
| 50–500 $ | 3156 | 6.0% | 94.4% | 96.2% | 99.4% | 90.7% | 94.5% | 98.9% | 0.16% |
| >500 $ | 106 | 0.2% | 94.3% | 98.1% | 100.0% | 89.6% | 93.4% | 100.0% | 0.27% |
| manual-like | 16717 | 31.9% | 98.9% | 99.4% | 99.9% | 97.8% | 99.0% | 99.8% | 0.05% |
| bot-like | 28211 | 53.9% | 99.1% | 99.5% | 99.9% | 97.3% | 99.1% | 99.8% | 0.06% |
| ambiguous | 7445 | 14.2% | 98.6% | 99.3% | 100.0% | 97.1% | 98.8% | 99.9% | 0.07% |
| manual ∩ 5–500 $ | 5399 | 10.3% | 97.4% | 98.4% | 99.7% | 95.1% | 97.5% | 99.5% | 0.10% |
| manual ∩ 5–500 $ ∩ no router | 3986 | 7.6% | 98.9% | 99.6% | 99.9% | 97.1% | 99.0% | 99.9% | 0.08% |
| manual ∩ 5–500 $ ∩ router/terminal | 1413 | 2.7% | 93.0% | 94.9% | 99.1% | 89.5% | 93.1% | 98.4% | 0.16% |
| manual ∩ has Jito tip | 471 | 0.9% | 98.9% | 99.6% | 100.0% | 98.3% | 99.2% | 99.8% | 0.05% |
| router/terminal (all classes) | 6678 | 12.8% | 96.1% | 97.5% | 99.7% | 93.3% | 96.1% | 99.4% | 0.13% |
| has Lighthouse (Phantom guard) | 111 | 0.2% | 69.4% | 77.5% | 100.0% | 47.7% | 66.7% | 100.0% | 1.05% |
| bot ∩ 5–500 $ | 5885 | 11.2% | 97.1% | 98.4% | 99.9% | 94.1% | 97.1% | 99.8% | 0.13% |

### (d) top-10 volume, own amount
| subset | n | share | 1-2-3 | 2-3-5 | 10-20-30 | single 1% (tight first try) | single 3% | single 20% | clipped mean payment (2-3-5) |
|---|---|---|---|---|---|---|---|---|---|
| all | 47448 | 100.0% | 91.5% | 96.0% | 99.9% | 78.4% | 94.0% | 99.8% | 0.38% |
| <5 $ | 18732 | 39.5% | 90.0% | 95.2% | 99.9% | 72.9% | 92.3% | 99.9% | 0.47% |
| 5–50 $ | 13366 | 28.2% | 91.4% | 96.1% | 99.9% | 78.8% | 94.3% | 99.8% | 0.41% |
| 50–500 $ | 15245 | 32.1% | 93.3% | 96.7% | 99.9% | 84.9% | 95.7% | 99.9% | 0.25% |
| >500 $ | 105 | 0.2% | 97.1% | 98.1% | 100.0% | 89.5% | 95.2% | 100.0% | 0.17% |
| manual-like | 16587 | 35.0% | 90.8% | 95.8% | 99.9% | 74.4% | 93.0% | 99.9% | 0.45% |
| bot-like | 25616 | 54.0% | 91.7% | 95.8% | 99.9% | 80.6% | 94.5% | 99.8% | 0.34% |
| ambiguous | 5245 | 11.1% | 92.9% | 96.9% | 99.9% | 80.5% | 94.2% | 99.8% | 0.40% |
| manual ∩ 5–500 $ | 2650 | 5.6% | 92.5% | 96.6% | 99.8% | 79.7% | 94.4% | 99.9% | 0.35% |
| manual ∩ 5–500 $ ∩ no router | 1956 | 4.1% | 93.3% | 97.4% | 100.0% | 81.5% | 95.5% | 100.0% | 0.30% |
| manual ∩ 5–500 $ ∩ router/terminal | 694 | 1.5% | 90.2% | 94.5% | 99.3% | 74.6% | 91.2% | 99.7% | 0.48% |
| manual ∩ has Jito tip | 323 | 0.7% | 97.8% | 99.1% | 100.0% | 94.7% | 98.8% | 99.7% | 0.13% |
| router/terminal (all classes) | 6223 | 13.1% | 87.9% | 93.3% | 99.7% | 71.3% | 88.6% | 99.4% | 0.50% |
| has Lighthouse (Phantom guard) | 134 | 0.3% | 62.7% | 73.1% | 99.3% | 28.4% | 54.5% | 96.3% | 1.01% |
| bot ∩ 5–500 $ | 21980 | 46.3% | 92.1% | 96.2% | 99.9% | 82.2% | 95.1% | 99.8% | 0.32% |

### Does "manual-like ∩ 5–500 $" differ from the whole sample? (subset fill − whole; 95% CI, venue-clustered bootstrap)
| situation | measure | subset (n) | whole (n) | difference | CI |
|---|---|---|---|---|---|
| all situations | 1-2-3 (own amount) | 93.1% (14976) | 94.0% (232770) | -0.9% | -2.0% … 0.4% |
| all situations | 2-3-5 (own amount) | 95.6% (14976) | 95.8% (232770) | -0.2% | -1.1% … 0.7% |
| all situations | single 1% | 86.0% (14976) | 86.1% (232770) | -0.1% | -2.5% … 2.2% |
| all situations | 1-2-3 (100 $) | 93.2% (14976) | 94.1% (232770) | -1.0% | -2.1% … 0.3% |
| all situations | 2-3-5 (100 $) | 95.7% (14976) | 95.9% (232770) | -0.3% | -1.2% … 0.6% |
| all situations | single 1% (100 $) | 86.1% (14976) | 86.3% (232770) | -0.2% | -2.5% … 2.2% |
| (a) launch 2 min | 1-2-3 (own amount) | 70.2% (983) | 80.1% (27403) | -9.9% | -14.7% … -5.8% |
| (a) launch 2 min | 2-3-5 (own amount) | 74.8% (983) | 82.0% (27403) | -7.2% | -12.2% … -2.8% |
| (a) launch 2 min | single 1% | 50.4% (983) | 63.1% (27403) | -12.7% | -18.7% … -7.7% |
| (a) launch 2 min | 1-2-3 (100 $) | 70.3% (983) | 80.6% (27403) | -10.3% | -15.2% … -6.1% |
| (a) launch 2 min | 2-3-5 (100 $) | 74.9% (983) | 82.7% (27403) | -7.9% | -13.0% … -3.6% |
| (a) launch 2 min | single 1% (100 $) | 50.5% (983) | 63.5% (27403) | -13.0% | -19.0% … -8.2% |
| (b) transition 5 min | 1-2-3 (own amount) | 89.5% (667) | 91.0% (6306) | -1.5% | -11.4% … 7.9% |
| (b) transition 5 min | 2-3-5 (own amount) | 95.8% (667) | 95.0% (6306) | 0.8% | -9.1% … 7.1% |
| (b) transition 5 min | single 1% | 70.6% (667) | 76.0% (6306) | -5.4% | -19.4% … 13.5% |
| (b) transition 5 min | 1-2-3 (100 $) | 89.5% (667) | 91.1% (6306) | -1.6% | -11.5% … 7.5% |
| (b) transition 5 min | 2-3-5 (100 $) | 95.8% (667) | 95.2% (6306) | 0.6% | -9.6% … 6.3% |
| (b) transition 5 min | single 1% (100 $) | 70.6% (667) | 76.2% (6306) | -5.6% | -19.5% … 13.2% |
| (c) established ≥70 min | 1-2-3 (own amount) | 97.4% (5399) | 99.0% (52373) | -1.6% | -2.6% … -0.9% |
| (c) established ≥70 min | 2-3-5 (own amount) | 98.4% (5399) | 99.4% (52373) | -1.1% | -1.9% … -0.5% |
| (c) established ≥70 min | single 1% | 95.1% (5399) | 97.4% (52373) | -2.3% | -3.7% … -1.3% |
| (c) established ≥70 min | 1-2-3 (100 $) | 97.4% (5399) | 99.0% (52373) | -1.6% | -2.6% … -0.9% |
| (c) established ≥70 min | 2-3-5 (100 $) | 98.4% (5399) | 99.5% (52373) | -1.0% | -1.9% … -0.5% |
| (c) established ≥70 min | single 1% (100 $) | 95.1% (5399) | 97.5% (52373) | -2.3% | -3.7% … -1.3% |
| (d) top-10 volume | 1-2-3 (own amount) | 92.5% (2650) | 91.5% (47448) | 1.0% | -3.1% … 5.5% |
| (d) top-10 volume | 2-3-5 (own amount) | 96.6% (2650) | 96.0% (47448) | 0.7% | -1.9% … 3.0% |
| (d) top-10 volume | single 1% | 79.7% (2650) | 78.4% (47448) | 1.3% | -7.7% … 11.1% |
| (d) top-10 volume | 1-2-3 (100 $) | 92.5% (2650) | 91.5% (47448) | 1.0% | -3.2% … 5.5% |
| (d) top-10 volume | 2-3-5 (100 $) | 96.7% (2650) | 96.0% (47448) | 0.7% | -1.8% … 3.0% |
| (d) top-10 volume | single 1% (100 $) | 79.7% (2650) | 78.5% (47448) | 1.2% | -7.7% … 11.0% |

### Class distribution (per buy, successful buys)
| window | buys | manual-like | ambiguous | bot-like | router/terminal | has Jito tip | Lighthouse | median $ | 5–500 $ share |
|---|---|---|---|---|---|---|---|---|---|
| W1 | 59467 | 33.8% | 10.8% | 55.5% | 23.7% | 1.8% | 0.6% | 1.83 | 38.5% |
| W2 | 105519 | 34.0% | 10.7% | 55.3% | 18.4% | 1.1% | 0.4% | 1.88 | 38.5% |
| W3 | 69145 | 27.6% | 11.1% | 61.4% | 16.7% | 2.5% | 0.5% | 1.08 | 35.9% |
| all | 234131 | 32.0% | 10.8% | 57.1% | 19.2% | 1.7% | 0.5% | 1.55 | 37.7% |

## Part 3 · Declared tolerance vs needed (k = 3 slots quote delay; k=2/4 sensitivity)
Unprotected declaration (exact-in ≥99% / max_cost ≥200%) share: 14.1%.
Excluded venues with persistent deviation (median needed > 5%: transfer-fee / taxed token): 171 venues, 68312 buys.
Successful buys with a recoverable tolerance: 71873 / 234131 (exact-in min_out: 34894, max_cost: 36979).

### k = 3 (main), needed floor 0.5%
| group | n | declared: median [quartiles] | needed: median / p75 / p90 | gap (declared−needed) median [quartiles] | declared > 5× needed | declared > 10× needed |
|---|---|---|---|---|---|---|
| all | 71873 | 10.2% [2.4%–22.3%] | 0.36% / 2.21% / 8.21% | 9.8% [1.7%–19.7%] | 56.8% | 43.5% |
| (a) launch 2 min | 23693 | 5.5% [0.0%–35.9%] | 0.00% / 1.17% / 15.56% | 1.0% [0.0%–30.0%] | 34.9% | 31.4% |
| (b) transition 5 min | 61 | 99.7% [0.9%–100.0%] | 0.00% / 1.12% / 8.76% | 91.2% [16.0%–103.2%] | 67.2% | 62.3% |
| (c) established ≥70 min | 32231 | 10.3% [6.0%–22.0%] | 1.12% / 2.93% / 3.62% | 9.8% [4.8%–19.1%] | 74.5% | 49.5% |
| (d) top-10 volume | 624 | 10.8% [10.8%–10.9%] | 0.94% / 1.02% / 1.14% | 9.9% [9.9%–9.9%] | 96.6% | 86.7% |
| exact-in (min_out) | 34894 | 22.1% [17.8%–100.0%] | 0.91% / 3.08% / 10.56% | 19.4% [13.2%–89.2%] | 78.3% | 54.4% |
| max_cost type | 36979 | 5.1% [0.0%–10.2%] | 0.34% / 1.01% / 5.22% | 1.8% [0.0%–9.8%] | 36.4% | 33.2% |
| manual-like | 14660 | 10.8% [5.5%–30.7%] | 1.76% / 3.54% / 6.88% | 9.8% [2.5%–21.0%] | 56.0% | 37.7% |
| bot-like | 48993 | 10.1% [0.0%–22.0%] | 0.31% / 1.23% / 8.96% | 6.7% [0.0%–19.3%] | 52.5% | 43.8% |
| manual ∩ 5–500 $ | 4955 | 20.0% [7.8%–100.0%] | 1.10% / 2.92% / 8.68% | 14.5% [4.9%–87.4%] | 67.7% | 53.1% |
| router/terminal | 25054 | 22.9% [9.7%–100.0%] | 0.00% / 1.83% / 11.84% | 20.0% [8.0%–95.4%] | 68.7% | 60.8% |
| no router | 46819 | 7.5% [0.0%–21.5%] | 0.52% / 2.63% / 4.22% | 4.8% [0.0%–9.9%] | 50.4% | 34.2% |
| <5 $ | 48277 | 10.2% [2.1%–22.0%] | 0.36% / 2.20% / 4.19% | 9.8% [0.2%–19.3%] | 57.0% | 42.2% |
| 5–50 $ | 18938 | 10.2% [3.0%–40.0%] | 0.39% / 2.14% / 13.10% | 7.4% [1.8%–30.0%] | 53.4% | 43.9% |
| 50–500 $ | 4555 | 21.9% [10.2%–100.0%] | 0.92% / 3.47% / 12.33% | 19.0% [6.0%–96.9%] | 68.1% | 55.0% |
| >500 $ | 103 | 10.8% [5.5%–100.0%] | 0.94% / 2.69% / 4.25% | 9.9% [1.1%–97.3%] | 67.0% | 63.1% |

### k = 3, needed floor 1% (more conservative)
| group | n | declared: median [quartiles] | needed: median / p75 / p90 | gap (declared−needed) median [quartiles] | declared > 5× needed | declared > 10× needed |
|---|---|---|---|---|---|---|
| all | 71873 | 10.2% [2.4%–22.3%] | 0.36% / 2.21% / 8.21% | 9.8% [1.7%–19.7%] | 55.6% | 37.5% |
| (a) launch 2 min | 23693 | 5.5% [0.0%–35.9%] | 0.00% / 1.17% / 15.56% | 1.0% [0.0%–30.0%] | 33.5% | 29.4% |
| (b) transition 5 min | 61 | 99.7% [0.9%–100.0%] | 0.00% / 1.12% / 8.76% | 91.2% [16.0%–103.2%] | 67.2% | 62.3% |
| (c) established ≥70 min | 32231 | 10.3% [6.0%–22.0%] | 1.12% / 2.93% / 3.62% | 9.8% [4.8%–19.1%] | 73.7% | 40.0% |
| (d) top-10 volume | 624 | 10.8% [10.8%–10.9%] | 0.94% / 1.02% / 1.14% | 9.9% [9.9%–9.9%] | 96.6% | 86.2% |
| exact-in (min_out) | 34894 | 22.1% [17.8%–100.0%] | 0.91% / 3.08% / 10.56% | 19.4% [13.2%–89.2%] | 76.8% | 49.9% |

### k = 2 (quote 2 slots earlier)
| group | n | declared: median [quartiles] | needed: median / p75 / p90 | gap (declared−needed) median [quartiles] | declared > 5× needed | declared > 10× needed |
|---|---|---|---|---|---|---|
| all | 71873 | 10.2% [0.4%–22.1%] | 0.33% / 2.10% / 3.62% | 9.8% [1.7%–19.8%] | 57.7% | 44.6% |
| (a) launch 2 min | 23693 | 0.0% [0.0%–30.2%] | 0.00% / 0.00% / 3.40% | 1.0% [0.0%–30.0%] | 37.0% | 33.8% |
| (b) transition 5 min | 61 | 99.7% [0.9%–100.0%] | 0.00% / 1.12% / 7.69% | 91.7% [16.0%–103.2%] | 68.9% | 65.6% |
| (c) established ≥70 min | 32231 | 10.3% [6.0%–22.0%] | 1.12% / 2.92% / 3.62% | 9.8% [4.8%–19.1%] | 74.5% | 49.5% |
| (d) top-10 volume | 624 | 10.8% [10.8%–10.8%] | 0.94% / 0.95% / 1.06% | 9.9% [9.9%–9.9%] | 98.2% | 91.5% |
| exact-in (min_out) | 34894 | 22.0% [17.9%–100.0%] | 0.70% / 3.00% / 7.69% | 19.4% [13.2%–90.1%] | 80.0% | 56.6% |

### k = 4 (quote 4 slots earlier)
| group | n | declared: median [quartiles] | needed: median / p75 / p90 | gap (declared−needed) median [quartiles] | declared > 5× needed | declared > 10× needed |
|---|---|---|---|---|---|---|
| all | 71873 | 10.4% [3.3%–23.4%] | 0.46% / 3.00% / 13.72% | 9.8% [1.5%–19.5%] | 56.0% | 42.4% |
| (a) launch 2 min | 23693 | 10.6% [0.0%–37.5%] | 0.00% / 7.28% / 21.28% | 0.6% [0.0%–29.8%] | 33.0% | 29.2% |
| (b) transition 5 min | 61 | 99.7% [0.0%–100.0%] | 0.00% / 1.12% / 9.34% | 90.7% [13.6%–103.2%] | 60.7% | 55.7% |
| (c) established ≥70 min | 32231 | 10.3% [6.0%–22.0%] | 1.10% / 2.92% / 3.62% | 9.8% [4.8%–19.1%] | 74.5% | 49.5% |
| (d) top-10 volume | 624 | 10.8% [10.8%–10.9%] | 0.95% / 1.03% / 1.24% | 9.9% [9.9%–9.9%] | 96.3% | 82.9% |
| exact-in (min_out) | 34894 | 22.1% [16.6%–100.0%] | 0.98% / 3.10% / 12.20% | 19.4% [13.0%–87.9%] | 76.9% | 52.3% |

### Per window (k = 3, floor 0.5%)
| window | n | declared median [quartiles] | needed median / p90 | gap median | >5× | >10× |
|---|---|---|---|---|---|---|
| W1 | 21458 | 10.1% [2.4%–23.4%] | 0.32% / 6.71% | 9.8% | 56.8% | 43.5% |
| W2 | 22621 | 8.5% [0.0%–26.0%] | 0.36% / 14.82% | 4.9% | 44.3% | 38.7% |
| W3 | 27794 | 12.3% [5.4%–22.0%] | 0.53% / 4.67% | 9.9% | 66.9% | 47.3% |

### Declared tolerance distribution (k = 3)

#### Buys whose price stayed stable (|needed| < 0.3%: quote estimate most reliable), all windows
| group | n | ±0.5pp @1% | ±0.5pp @2% | ±0.5pp @3% | ±0.5pp @5% | ±0.5pp @10% | ±0.5pp @15% | ±0.5pp @20% | ±0.5pp @25% | ±0.5pp @30% | ±0.5pp @40% | ±0.5pp @50% | <0.5% | within ±0.5pp of any round value |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| all | 19199 | 1.0% | 3.5% | 1.2% | 2.4% | 2.8% | 0.9% | 9.5% | 0.9% | 1.5% | 1.4% | 1.4% | 47.3% | 26.5% |
| router/terminal | 9602 | 1.3% | 7.1% | 2.0% | 3.0% | 5.4% | 1.8% | 19.0% | 1.5% | 2.9% | 2.7% | 2.8% | 5.1% | 49.6% |
| no router | 9597 | 0.7% | 0.0% | 0.3% | 1.8% | 0.2% | 0.1% | 0.0% | 0.2% | 0.1% | 0.0% | 0.0% | 89.6% | 3.4% |
| manual-like | 2862 | 2.1% | 21.5% | 5.6% | 6.4% | 4.5% | 1.3% | 9.3% | 0.7% | 3.3% | 1.2% | 0.7% | 3.8% | 56.4% |
| bot-like | 14600 | 0.5% | 0.2% | 0.2% | 1.7% | 2.3% | 0.8% | 8.0% | 0.9% | 0.8% | 1.4% | 1.5% | 60.7% | 18.3% |
| exact-in | 8537 | 1.1% | 7.7% | 2.2% | 1.5% | 4.1% | 1.5% | 21.0% | 1.8% | 3.4% | 3.1% | 3.0% | 0.4% | 50.5% |
| max_cost | 10662 | 0.9% | 0.2% | 0.3% | 3.1% | 1.7% | 0.5% | 0.3% | 0.1% | 0.0% | 0.0% | 0.1% | 84.8% | 7.3% |
| has Lighthouse (Phantom) | 72 | 2.8% | 1.4% | 0.0% | 5.6% | 0.0% | 4.2% | 0.0% | 56.9% | 1.4% | 0.0% | 0.0% | 1.4% | 72.2% |

#### All buys (with price-movement noise)
| group | n | ±0.5pp @1% | ±0.5pp @2% | ±0.5pp @3% | ±0.5pp @5% | ±0.5pp @10% | ±0.5pp @15% | ±0.5pp @20% | ±0.5pp @25% | ±0.5pp @30% | ±0.5pp @40% | ±0.5pp @50% | <0.5% | within ±0.5pp of any round value |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| all | 71873 | 1.3% | 3.1% | 2.0% | 5.9% | 12.9% | 0.8% | 4.0% | 0.5% | 0.8% | 0.9% | 0.9% | 21.5% | 33.1% |
| router/terminal | 25054 | 1.9% | 3.3% | 1.6% | 1.8% | 4.0% | 1.6% | 11.0% | 1.1% | 1.9% | 2.5% | 2.5% | 11.1% | 33.3% |
| manual-like | 14660 | 0.7% | 9.8% | 4.8% | 6.9% | 7.9% | 0.6% | 2.4% | 0.3% | 1.2% | 0.4% | 0.3% | 1.2% | 35.1% |

#### W1 (stable price)
| group | n | ±0.5pp @1% | ±0.5pp @2% | ±0.5pp @3% | ±0.5pp @5% | ±0.5pp @10% | ±0.5pp @15% | ±0.5pp @20% | ±0.5pp @25% | ±0.5pp @30% | ±0.5pp @40% | ±0.5pp @50% | <0.5% | within ±0.5pp of any round value |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| all | 6962 | 0.6% | 9.5% | 2.4% | 4.2% | 2.2% | 1.2% | 8.9% | 0.9% | 1.2% | 1.1% | 0.9% | 40.0% | 33.2% |

#### W2 (stable price)
| group | n | ±0.5pp @1% | ±0.5pp @2% | ±0.5pp @3% | ±0.5pp @5% | ±0.5pp @10% | ±0.5pp @15% | ±0.5pp @20% | ±0.5pp @25% | ±0.5pp @30% | ±0.5pp @40% | ±0.5pp @50% | <0.5% | within ±0.5pp of any round value |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| all | 6056 | 1.1% | 0.2% | 0.3% | 0.8% | 1.6% | 0.5% | 7.8% | 0.7% | 1.8% | 1.8% | 2.0% | 58.8% | 18.7% |

#### W3 (stable price)
| group | n | ±0.5pp @1% | ±0.5pp @2% | ±0.5pp @3% | ±0.5pp @5% | ±0.5pp @10% | ±0.5pp @15% | ±0.5pp @20% | ±0.5pp @25% | ±0.5pp @30% | ±0.5pp @40% | ±0.5pp @50% | <0.5% | within ±0.5pp of any round value |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| all | 6181 | 1.3% | 0.1% | 0.6% | 1.9% | 4.6% | 1.1% | 11.9% | 1.0% | 1.6% | 1.2% | 1.4% | 44.2% | 26.8% |

#### Most frequent declared values (1pp rounding, stable-price buys, router/terminal separately)
- all (n=19199): 0%: 47.3%, 100%: 18.0%, 20%: 9.5%, 2%: 3.5%, 10%: 2.8%, 5%: 2.4%, 23%: 1.9%, 30%: 1.5%, 50%: 1.4%, 40%: 1.4%
- router/terminal (n=9602): 100%: 30.1%, 20%: 19.0%, 2%: 7.1%, 10%: 5.4%, 0%: 5.1%, 23%: 3.8%, 5%: 3.0%, 30%: 2.9%, 50%: 2.8%, 40%: 2.7%
- no router (n=9597): 0%: 89.6%, 100%: 5.9%, 5%: 1.8%, 1%: 0.7%, 3%: 0.3%, 8%: 0.3%, 10%: 0.2%, 25%: 0.2%, 6%: 0.1%, 22%: 0.1%
- manual-like (n=2862): 100%: 26.8%, 2%: 21.5%, 20%: 9.3%, 5%: 6.4%, 3%: 5.6%, 10%: 4.5%, 0%: 3.8%, 30%: 3.3%, 8%: 2.7%, 4%: 2.3%

### Does a wide tolerance really make the buy more expensive? (same venue, same slot bin; tight ≤5% vs wide ≥20% declared)
| measure | slot bin | filter | matched (venue, bin) | tight buys / wide buys | difference (wide − tight) weighted mean | median difference | 95% CI |
|---|---|---|---|---|---|---|---|
| realised overpayment o3 (vs the k=3 quote) | 3 | all | 2129 | 2685 / 3299 | 5.26% | 0.99% | 4.41% … 6.10% |
| realised overpayment o3 (vs the k=3 quote) | 3 | no sandwich | 2127 | 2657 / 3268 | 5.26% | 0.99% | 4.36% … 6.00% |
| realised overpayment o3 (vs the k=3 quote) | 3 | manual-like | 16 | insufficient |
| realised overpayment o3 (vs the k=3 quote) | 3 | pools only (A) | 90 | 125 / 216 | 1.13% | -0.00% | -0.08% … 3.46% |
| realised overpayment o3 (vs the k=3 quote) | 3 | curves only (C) | 2039 | 2560 / 3083 | 5.48% | 1.22% | 4.69% … 6.41% |
| realised overpayment o3 (vs the k=3 quote) | 3 | (a) launch 2 min | 1487 | 1808 / 2296 | 4.89% | 1.13% | 4.00% … 6.04% |
| realised overpayment o3 (vs the k=3 quote) | 3 | (c) established pool | 86 | 120 / 212 | 1.08% | -0.00% | -0.09% … 3.32% |
| realised overpayment o3 (vs the k=3 quote) | 3 | manual+ambiguous (bots excluded) | 85 | 99 / 125 | 2.29% | 0.09% | 1.22% … 3.51% |
| realised overpayment o3 (vs the k=3 quote) | 3 | k=1 and k=3 same group | 1642 | 2070 / 2594 | 0.67% | 0.28% | -0.04% … 1.37% |
| realised overpayment o3 (vs the k=3 quote) | 3 | bots excluded ∩ k=1/k=3 same group | 76 | 85 / 111 | 2.40% | 0.06% | 1.28% … 3.77% |
| realised overpayment o3 (vs the k=3 quote) | 10 | all | 3596 | 6356 / 7356 | 7.95% | 2.27% | 7.15% … 8.69% |
| realised overpayment o3 (vs the k=3 quote) | 10 | no sandwich | 3594 | 6328 / 7333 | 7.94% | 2.27% | 7.19% … 8.72% |
| realised overpayment o3 (vs the k=3 quote) | 10 | manual-like | 35 | 51 / 56 | 4.45% | 0.12% | 1.89% … 8.34% |
| realised overpayment o3 (vs the k=3 quote) | 10 | pools only (A) | 143 | 228 / 401 | 0.86% | 0.00% | -0.05% … 2.28% |
| realised overpayment o3 (vs the k=3 quote) | 10 | curves only (C) | 3453 | 6128 / 6955 | 8.27% | 3.07% | 7.39% … 9.08% |
| realised overpayment o3 (vs the k=3 quote) | 10 | (a) launch 2 min | 2554 | 4452 / 5180 | 7.14% | 3.44% | 6.24% … 8.00% |
| realised overpayment o3 (vs the k=3 quote) | 10 | (c) established pool | 135 | 218 / 392 | 0.68% | 0.00% | -0.13% … 1.85% |
| realised overpayment o3 (vs the k=3 quote) | 10 | manual+ambiguous (bots excluded) | 146 | 210 / 359 | 3.39% | 0.16% | 2.02% … 4.77% |
| realised overpayment o3 (vs the k=3 quote) | 10 | k=1 and k=3 same group | 2711 | 4693 / 5676 | -1.86% | -0.08% | -2.68% … -1.03% |
| realised overpayment o3 (vs the k=3 quote) | 10 | bots excluded ∩ k=1/k=3 same group | 133 | 185 / 317 | 2.72% | 0.12% | 1.37% … 3.88% |
| execution price on common ground (log, ≈ %) | 3 | all | 2129 | 2685 / 3299 | 1.64% | 0.54% | 1.00% … 2.24% |
| execution price on common ground (log, ≈ %) | 3 | no sandwich | 2127 | 2657 / 3268 | 1.63% | 0.54% | 1.03% … 2.17% |
| execution price on common ground (log, ≈ %) | 3 | manual-like | 16 | insufficient |
| execution price on common ground (log, ≈ %) | 3 | pools only (A) | 90 | 125 / 216 | 0.34% | -0.00% | -0.32% … 1.44% |
| execution price on common ground (log, ≈ %) | 3 | curves only (C) | 2039 | 2560 / 3083 | 1.71% | 0.64% | 1.11% … 2.28% |
| execution price on common ground (log, ≈ %) | 3 | (a) launch 2 min | 1487 | 1808 / 2296 | 0.94% | 0.59% | 0.21% … 1.74% |
| execution price on common ground (log, ≈ %) | 3 | (c) established pool | 86 | 120 / 212 | 0.44% | -0.00% | -0.07% … 1.45% |
| execution price on common ground (log, ≈ %) | 3 | manual+ambiguous (bots excluded) | 85 | 99 / 125 | 1.38% | 0.10% | 0.22% … 2.70% |
| execution price on common ground (log, ≈ %) | 3 | k=1 and k=3 same group | 1642 | 2070 / 2594 | -0.91% | 0.11% | -1.54% … -0.27% |
| execution price on common ground (log, ≈ %) | 3 | bots excluded ∩ k=1/k=3 same group | 76 | 85 / 111 | 1.65% | 0.20% | 0.59% … 3.20% |
| execution price on common ground (log, ≈ %) | 10 | all | 3596 | 6356 / 7356 | 2.09% | 0.41% | 1.51% … 2.72% |
| execution price on common ground (log, ≈ %) | 10 | no sandwich | 3594 | 6328 / 7333 | 2.08% | 0.41% | 1.49% … 2.70% |
| execution price on common ground (log, ≈ %) | 10 | manual-like | 35 | 51 / 56 | 1.46% | 0.04% | -0.32% … 3.53% |
| execution price on common ground (log, ≈ %) | 10 | pools only (A) | 143 | 228 / 401 | 0.22% | 0.00% | -0.50% … 1.10% |
| execution price on common ground (log, ≈ %) | 10 | curves only (C) | 3453 | 6128 / 6955 | 2.17% | 0.68% | 1.59% … 2.85% |
| execution price on common ground (log, ≈ %) | 10 | (a) launch 2 min | 2554 | 4452 / 5180 | 1.57% | 0.57% | 0.79% … 2.28% |
| execution price on common ground (log, ≈ %) | 10 | (c) established pool | 135 | 218 / 392 | 0.43% | 0.00% | -0.19% … 1.28% |
| execution price on common ground (log, ≈ %) | 10 | manual+ambiguous (bots excluded) | 146 | 210 / 359 | 0.88% | 0.15% | -1.03% … 2.29% |
| execution price on common ground (log, ≈ %) | 10 | k=1 and k=3 same group | 2711 | 4693 / 5676 | -2.26% | -0.06% | -2.95% … -1.65% |
| execution price on common ground (log, ≈ %) | 10 | bots excluded ∩ k=1/k=3 same group | 133 | 185 / 317 | 0.88% | 0.10% | -0.88% … 2.24% |

Truncation check: tight buys n=20891 (o3 mean 3.27%, median 0.13%); wide buys n=27878 (mean 3.37%, median 0.00%); wide buys with o3 ≤ 5% (below the tight cap) n=23728, mean -1.38%; 14.9% of wide buys filled with an overpayment above 5% (mean 30.5%, "accepted tail").
Sandwich share: tight ≤5%: 0.13%, wide ≥20%: 0.12%.

### Declared tolerance of sandwich victims (separable = same slot, same signer buy–sell; lower bound)
Victim (buy) count over all buys: 294 / 234131 (0.126%); victims with a recoverable tolerance: 66.
| declared tolerance bucket (Bitquery bucket) | buys (tolerance known) | victims | this sample /10,000 | Wilson 95% | Bitquery bucket /10,000 (earlier report) |
|---|---|---|---|---|---|
| ≤3% | 19150 | 26 | 13.6 | 9.3–19.9 | 8 |
| 3–10% | 11291 | 5 | 4.4 | 1.9–10.4 | 44 |
| 10–20% | 13553 | 1 | 0.7 | 0.1–4.2 | 87 |
| >20% | 27878 | 34 | 12.2 | 8.7–17.0 | 148 |
| >20% and ≤50% | 15514 | 16 | 10.3 | 6.3–16.7 |  |
| >50% | 12364 | 18 | 14.6 | 9.2–23.0 |  |
Victims' declared tolerance median 22.3% [quartiles 0.0%–62.9%], median among non-sandwiched buys 10.2%.

Sandwich rate (per buy, all buys): (a) launch 2 min 0.19% (n=27562); (b) transition 5 min 0.22% (n=6315); (c) established ≥70 min 0.03% (n=52664); (d) top-10 volume 0.30% (n=47666)

## Part 4 · Cost of a buy that failed on slippage
Transactions with a failed buy: 527566; of these, failed with a slippage error (pump 6002/6042, PumpSwap 6004/6040): 135217 (25.6%).
Of these, failed directly in the pump/PumpSwap instruction (error code from that program): 74471; failed inside another program (router/bot): 60746 (same code, but 6xxx codes can collide across programs: upper bound).
Failure code distribution (top 8): o:3 → 79190, o:6040 → 56645, o:1 → 46357, P:6042 → 42166, o:6001 → 38764, o:26374 → 35614, o:6009 → 34576, o:301 → 33609

Buys per window: successful buys / failed buys (slippage) / failure rate
- W1: 59467 / 32146 / 35.1%
- W2: 105519 / 85898 / 44.9%
- W3: 69145 / 17173 / 19.9%

### Fee of a failed (slippage) buy, by situation and class (combined)
| group | n | base fee $ mean | priority fee $ median / p90 | total fee $ median / p90 / mean | declared Jito tip | priority fee > 0 | base fee share of total (median) |
|---|---|---|---|---|---|---|---|
| all | 135217 | 0.00034 | 0.00007 / 0.00162 | 0.00041 / 0.00196 / 0.00346 | 11.4% | 87.0% | 82.7% |
| (a) launch 2 min | 24836 | 0.00034 | 0.00002 / 0.00162 | 0.00038 / 0.00198 / 0.00966 | 17.7% | 82.4% | 93.4% |
| (b) transition 5 min | 9587 | 0.00034 | 0.00000 / 0.00046 | 0.00034 / 0.00081 / 0.00050 | 0.0% | 100.0% | 100.0% |
| (c) established ≥70 min | 2714 | 0.00035 | 0.00001 / 0.00176 | 0.00036 / 0.00211 / 0.00719 | 0.9% | 99.7% | 96.4% |
| (d) top-10 volume | 27239 | 0.00035 | 0.00002 / 0.00044 | 0.00037 / 0.00078 / 0.00174 | 0.0% | 95.9% | 95.5% |
| situation unknown (other venue) | 77789 | 0.00034 | 0.00008 / 0.00223 | 0.00042 / 0.00257 / 0.00205 | 14.1% | 84.4% | 80.6% |
| manual-like | 362 | 0.00035 | 0.01558 / 0.56264 | 0.01591 / 0.56299 / 0.35872 | 4.4% | 95.9% | 2.1% |
| ambiguous | 450 | 0.00035 | 0.00738 / 0.16128 | 0.00774 / 0.16162 / 0.08532 | 2.9% | 80.7% | 4.8% |
| bot-like | 134405 | 0.00034 | 0.00007 / 0.00161 | 0.00041 / 0.00195 / 0.00223 | 11.5% | 87.0% | 82.8% |
| manual ∩ router/terminal | 178 | 0.00035 | 0.00974 / 0.34100 | 0.01009 / 0.34134 / 0.19163 | 6.7% | 99.4% | 3.5% |
| manual ∩ no router | 184 | 0.00034 | 0.05654 / 0.70330 | 0.05690 / 0.70365 / 0.52037 | 2.2% | 92.4% | 0.8% |
| pump curve (P) | 51802 | 0.00034 | 0.00001 / 0.00080 | 0.00035 / 0.00115 / 0.00638 | 29.7% | 70.3% | 98.4% |
| PumpSwap (A) | 83415 | 0.00034 | 0.00014 / 0.00185 | 0.00049 / 0.00219 / 0.00165 | 0.1% | 97.3% | 71.0% |
| manual ∩ a launch | 203 | 0.00034 | 0.04396 / 0.70330 | 0.04431 / 0.70365 / 0.47887 | 7.9% | 99.5% | 0.8% |
| manual ∩ b transition | 8 | insufficient |
| manual ∩ c established | 24 | 0.00035 | 0.00974 / 0.34100 | 0.01009 / 0.34134 / 0.13195 | 0.0% | 100.0% | 3.5% |
| manual ∩ d top-10 | 28 | 0.00034 | 0.00132 / 0.14066 | 0.00167 / 0.14101 / 0.40761 | 0.0% | 89.3% | 21.1% |

### W1: fee of a failed (slippage) buy
| group | n | base fee $ mean | priority fee $ median / p90 | total fee $ median / p90 / mean | declared Jito tip | priority fee > 0 | base fee share of total (median) |
|---|---|---|---|---|---|---|---|
| all | 32146 | 0.00035 | 0.00008 / 0.00059 | 0.00044 / 0.00094 / 0.00443 | 8.4% | 90.4% | 80.6% |
| manual-like | 132 | 0.00035 | 0.01793 / 0.42198 | 0.01829 / 0.42233 / 0.30744 | 3.8% | 97.7% | 2.2% |

### W2: fee of a failed (slippage) buy
| group | n | base fee $ mean | priority fee $ median / p90 | total fee $ median / p90 / mean | declared Jito tip | priority fee > 0 | base fee share of total (median) |
|---|---|---|---|---|---|---|---|
| all | 85898 | 0.00034 | 0.00008 / 0.00206 | 0.00042 / 0.00240 / 0.00253 | 13.7% | 84.6% | 80.8% |
| manual-like | 116 | 0.00035 | 0.00853 / 0.68234 | 0.00887 / 0.68268 / 0.27080 | 3.4% | 92.2% | 4.0% |

### W3: fee of a failed (slippage) buy
| group | n | base fee $ mean | priority fee $ median / p90 | total fee $ median / p90 / mean | declared Jito tip | priority fee > 0 | base fee share of total (median) |
|---|---|---|---|---|---|---|---|
| all | 17173 | 0.00034 | 0.00006 / 0.00100 | 0.00039 / 0.00134 / 0.00630 | 5.8% | 92.6% | 85.3% |
| manual-like | 114 | 0.00034 | 0.04032 / 0.62496 | 0.04066 / 0.62530 / 0.50758 | 6.1% | 97.4% | 1.0% |

Fee structure of the transaction itself compared with a successful buy (total fee of successful buys $, median / p90): W1 0.00088 / 0.00844; W2 0.00102 / 0.00716; W3 0.00101 / 0.00706

Failed-buy share of the manual-like class (failed / (failed + successful), per buy): man: 0.5% (362/75396); amb: 1.7% (450/25823); bot: 50.1% (134405/268129)

Per manual-like signer: mean number of failed tries (signers with a failed buy): 282 signers, mean 1.28, median 1, p90 2