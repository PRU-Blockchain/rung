# We attacked our own orders

Seven attacks on Rung's direct ladder, run against the real pump.fun and PumpSwap programs in a local test VM. Each attack is run on the same victim under the ladder and under the plain buy it is compared with, and the tables give, in SOL, what the attacker gained or lost and what the victim overpaid. Where the ladder does not help, or the plain buy does better, the tables and the text say so.

The tests are `programs/rung/tests/attacks.rs` (helpers in `programs/rung/tests/attack_support/`). Every number below comes from `docs/attacks/results.json`, which those tests produce (see "Rerunning").

## What was run, and against what

**The venues are the real programs, dumped from mainnet.** The fixtures of `real_pump.rs` and `real_pumpswap.rs` (git-ignored, in `programs/rung/tests/fixtures/`; their `SOURCE.md` files say where they came from):

- pump.fun: `pump.so` and `pump_fees.so` and the accounts of one bonding curve, fetched from `api.mainnet-beta.solana.com` on 2026-11-23 at 13:05 UTC (accounts at slot 472953064). Mint `KAtGqh2KAEZGCPHH915txhkgP6CjbZGJMVWa3vNpump` (Token-2022), source transaction `3iNQGL9i…`.
- PumpSwap: `pump_amm.so` and the accounts of one canonical pool, fetched from the same RPC on 2026-11-23 at 20:25 UTC (accounts at slot 473075789). Mint `76fFhcA142kf9gdg11ahYTmEiZnPXokxJkcF1axupump`, pool `C4E4jTqFXTsCYD2UvRTXmSDDjrMuLZtwrnxNJo9XYUJr`, source transaction `48MSMXM7…`.

Nothing on either venue is synthetic: the curve and the pool are the dumped accounts, and every trade (the victim's, the attacker's) goes through the dumped program with its real fee configuration. The Rung program is the build in `target/deploy/rung.so` (sha256 `fb528ed72287f7a8eb0fc18ff1c9c35ad6c7fc628d6dda70bb45e42dec7a721b`).

**The VM is LiteSVM 0.18.3, with no other traders.** The clock starts at the snapshot slot; rent comes from the snapshot's Rent sysvar. Nobody trades but the victim and the attacker, and slots pass only when a test advances them.

<!-- attacks:venues -->
| Venue | Mint | Snapshot slot | Quote reserve (SOL) | Market cap (SOL) | Below $1M while SOL is below | Table tier(s) run | Round trip of 1 SOL costs |
|---|---|---|---|---|---|---|---|
| pump.fun bonding curve | `KAtGqh2KAEZGCPHH915txhkgP6CjbZGJMVWa3vNpump` | 472953064 | 41.57 | 53.7 | $18629 | B tier 30% (<$1M) | 0.02470 SOL (2.470%) |
| PumpSwap pool | `76fFhcA142kf9gdg11ahYTmEiZnPXokxJkcF1axupump` | 473075789 | 150.82 | 1098.6 | $910 | B tier 30% (<$1M), B tier 9.5% (<$10M) | 0.02371 SOL (2.371%) |
<!-- /attacks:venues -->

"Round trip of 1 SOL" is what a plain wallet lost buying 1 SOL of the token and selling it all back at once, fees of both trades and two signatures included, as the VM charged them. It is the attacker's main cost in everything below.

### The victim

- **Sizes.** 0.05 SOL ("small") and 1.5% of the venue's quote-side reserve ("large": 0.623 SOL on the curve, 2.262 SOL on the pool).
- **What the victim saw.** The quote of a plain buy of that size at the moment of signing (simulated on the real program, fees included) and the reserves it came from.
- **(A) Rung direct ladder.** One signed `buy_direct`, valid 150 slots, with one of two fixed ladders, each with the cap the site suggests for it (`service/src/ladder/cap.ts`: twice the last level, at least 15% and at most 30%; 50% on a young curve): "typical" 1% / 3% / 6% with a 15% cap, and "young curve" 15% / 40% / 75% with a 50% cap (75% is above the cap, so level 2 of that ladder is the cap). The relayer's record (`record_reference`, level 0) lands in the slot the victim signs, at the price of that moment. The device decides each slot as `decideLevel` in `client/src/directSender.ts` does (ported in `attack_support::decide`): it raises the level only when the price needs it and the record is usable, never because time passed. A raise is sent alone and lands at the start of the next slot, before the buy; this is the mainnet (Jito) road, where the raise cannot be paired with the buy.
- **(B) A plain buy** with one slippage limit from the market-cap table a popular trading app uses (30% below $1M, 9.5% below $10M, 5.5% below $50M, 2.5% above). The fixtures do not record the SOL price, so the tiers the token falls in for SOL between $50 and $2,000 are all run. The curve token (53.7 SOL market cap) is below $1M at any SOL price under $18,629: tier 30%. The pool token (1,098.6 SOL) is below $1M only while SOL is under $910: tier 30% is the main baseline, and tier 9.5% is shown too, for SOL at $910 or more. **(B15)** is the same plain buy at 15%.
- **The plain buy's limit** is `quote / (1 + slippage)`, the same convention as Rung's cap: the price may rise by the slippage. Apps that use `quote × (1 − slippage)` are looser (30% would allow a 42.9% price rise); the convention used here is the stricter one for the baseline.
- **Bundle semantics.** A transaction that would fail is not included and costs nothing, for everyone (as on a Jito-like road). Only scenario 7 also sends a failing buy as an ordinary transaction, to show what it costs then.

### The attacker

- A plain wallet with a 100 SOL budget (for its trades; fees on top). It trades with the venue's own instructions: `buy_exact_quote_in_v3` / `sell_v3` on the curve, `buy_exact_quote_in_v2` / `sell_v2` on the pool (SOL wrapped and unwrapped in the same transaction). It traded once before (0.001 SOL in and out), so its token account and its venue volume account already exist; their rent is not in the numbers.
- **Profit** is the change of its SOL balance as the VM charged it: venue fees and signature fees included. It is realised profit in the simulation, not an estimate.
- **The search.** For each case the attacker's front-run size is searched: bisection for the largest front-run (up to the budget) with which the victim's buy still fills (to 0.05%), then 20 even steps up to it, then six rounds of golden-section search around the best step. The attacker's best is the most profitable of those trials. Two-step attacks (a push, then a front-run) search the front-run for each push on a grid of pushes, stated with the scenario.

### How to read the tables

- **Attack pays?** "no" means every attack tried lost money; the least loss is shown. A rational attacker then does not attack, and the victim overpays nothing; that is what "0 (no attack pays)" means.
- **Victim overpaid** is measured against the same buy with no attacker at all: `amount × (tokens without attack − tokens received) / tokens without attack`, in SOL and in percent.
- **Largest front-run the limit lets fill** is the biggest front-run with which the victim's buy still fills. The overpayment there is what the victim actually lost in that trial; it is the most the victim's limit lets an attacker inflict in this scenario. The attacker's own result there is shown next to it, and is often a loss: the attacker pays more in venue fees than it takes from the victim.
- **L0, L1, L2** are the ladder level the buy filled at; "filled" is a plain buy.

## Summary

| Scenario | Small victim (0.05 SOL) | Large victim, typical ladder 1/3/6% | Large victim, young-curve ladder 15/40/75% |
|---|---|---|---|
| 1. Classic sandwich | Neutral: no attack pays under any rule | Favours the ladder: victim overpays 0.99% vs 10.19% (curve) / 13.33% (pool) with plain 30% | Neutral: the same as plain 15% and about the same as plain 30% at the attacker's best; worst case 13.04% vs 23.07% |
| 2. Push and hold | Neutral: no attack pays | Favours the ladder: the device follows to level 2, victim overpays 5.66% vs 10.19% / 13.33% | Neutral to slightly worse: level 1 opens only past 15%; at the attacker's best 13.11% vs 10.19% / 13.33% |
| 3. Sell into the rise | Neutral: the back-run does not depend on the limit | Back-run neutral; with a front-run favours the ladder (0.99% vs 7.49%, pool) | Neutral (same as plain) |
| 4. Leader holds the buy | Neutral: no attack pays | Record at the seen price: favours the ladder, and the limit does not widen with time. **Record at a price the leader pushed: the advantage is gone** (9.69% vs 10.19% curve; 13.04% vs 13.33% pool) | Pushed record: same as plain 30% at the attacker's best |
| 5. Same-slot / pushed reference | Neutral | Same-slot record: never used (asserted). Previous-slot pushed record: as 4 (advantage gone) | As 4 |
| Worst case the limit allowed (scenarios 4b' and 5b, pushed record) | The cap, as for the large victim; no attack pays | 13.04% (its 15% cap) vs 23.07% with plain 30% | 33.33% (its 50% cap) vs 23.07% with plain 30%; every trial that went that far lost the attacker money |
| 6. Cancel revival | Fails: a cancelled buy never filled | | |
| 7. Pre-funded temporary account | Blocks one pool order, nothing lost, attacker pays 655,240 lamports per order | | |

## 1. Classic sandwich

The attacker buys right before the victim in the same slot, the victim's buy lands, the attacker sells right after. Under (A) the device decided at the price at the start of the slot (level 0).

<!-- attacks:s1 -->
| Venue | Size (SOL) | Rule | Attack pays? | Attacker's best profit (SOL) | Front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Largest front-run the limit lets fill (SOL) | Fill | Victim overpaid there, SOL (%) | Attacker's result there (SOL) |
|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | no | -0.00003 (least loss) | 0.001 | 0 (no attack pays) | 0.210 | L0 | 0.00049 (0.99%) | -0.00471 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | L0 | 0.00652 (13.04%) | -0.06890 |
| curve | 0.050 | B tier 30% | no | -0.00046 (least loss) | 0.020 | 0 (no attack pays) | 5.902 | filled | 0.01154 (23.07%) | -0.13448 |
| curve | 0.050 | B15 plain 15% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | filled | 0.00652 (13.04%) | -0.06890 |
| curve | 0.623 | A typical 1/3/6% cap 15% | yes | 0.00087 | 0.211 | 0.00617 (0.99%) | 0.211 | L0 | 0.00617 (0.99%) | 0.00087 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | L0 | 0.08126 (13.04%) | 0.00449 |
| curve | 0.623 | B tier 30% | yes | 0.00493 | 2.340 | 0.06346 (10.19%) | 5.942 | filled | 0.14374 (23.07%) | -0.00494 |
| curve | 0.623 | B15 plain 15% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | filled | 0.08126 (13.04%) | 0.00449 |
| pool | 0.050 | A typical 1/3/6% cap 15% | no | -0.00007 (least loss) | 0.003 | 0 (no attack pays) | 0.760 | L0 | 0.00049 (0.99%) | -0.01755 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | L0 | 0.00652 (13.04%) | -0.25396 |
| pool | 0.050 | B tier 30% | no | -0.00171 (least loss) | 0.074 | 0 (no attack pays) | 21.375 | filled | 0.01154 (23.07%) | -0.49052 |
| pool | 0.050 | B tier 9.5% | no | -0.00057 (least loss) | 0.024 | 0 (no attack pays) | 7.077 | filled | 0.00434 (8.67%) | -0.16300 |
| pool | 0.050 | B15 plain 15% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | filled | 0.00652 (13.04%) | -0.25396 |
| pool | 2.262 | A typical 1/3/6% cap 15% | yes | 0.00401 | 0.766 | 0.02239 (0.99%) | 0.766 | L0 | 0.02239 (0.99%) | 0.00401 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | L0 | 0.29504 (13.04%) | 0.02960 |
| pool | 2.262 | B tier 30% | yes | 0.02961 | 11.392 | 0.30157 (13.33%) | 21.527 | filled | 0.52192 (23.07%) | 0.01012 |
| pool | 2.262 | B tier 9.5% | yes | 0.02571 | 7.129 | 0.19620 (8.67%) | 7.129 | filled | 0.19620 (8.67%) | 0.02571 |
| pool | 2.262 | B15 plain 15% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | filled | 0.29504 (13.04%) | 0.02960 |
<!-- /attacks:s1 -->

**What it shows.** For the small victim no sandwich pays under any rule: on both venues a round trip costs the attacker about 2.4% of what it moves, more than the victim's overpayment can return. For the large victim the typical ladder holds the victim to 0.99% (its 1% rung) and leaves the attacker 0.00087 SOL (curve) and 0.00401 SOL (pool), against 0.00493 SOL and 0.02961 SOL with the plain 30% buy, where the victim overpays 10.19% and 13.33%. The young-curve ladder's rung 0 is 15%, so it gives exactly the plain 15% result, and at the attacker's best that is about the plain 30% result too: the attacker's best front-run stops well short of 30% because its own fees grow with the size it moves. The looser limit shows in the worst case: 23.07% overpaid with plain 30% against 13.04% at 15%. On the pool, if SOL is at $910 or more the table's tier is 9.5%, and the plain 9.5% buy then does better than the young-curve ladder (8.67% against 13.04%).

**What it does not show.** One attacker, one victim, nothing else in the block; real searchers with lower costs, or other traders moving the price, are not modelled.

## 2. Push and hold

The attacker pushes the price after the victim's record is written (at the start of the next slot) so that the device needs level 1 or level 2, and holds. The device raises; the raise lands at the start of the next slot; the device sends the buy; the attacker adds a front-run right before it and sells after it. The push is the smallest one after which the device needs that level (bisection on the device's decision); the add-on front-run is searched. The same strategy is then replayed holding 3, 7 and 11 slots. Under (B) the equivalent is the same push right before the single buy, which is the sandwich of scenario 1.

<!-- attacks:s2-ladder -->
| Venue | Size (SOL) | Rule | Device opens | Push (SOL) | Attack pays? | Attacker's best profit (SOL) | Add-on front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Largest add-on (SOL) | Fill | Victim overpaid there, SOL (%) | Attacker's result there (SOL) | Same with hold 3 / 7 / 11 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | L1 | 0.210 | no | -0.00475 (least loss) | 0.001 | 0 (no attack pays) | 0.417 | L1 | 0.00146 (2.91%) | -0.01407 | same (fill L1 at slot +2) |
| curve | 0.050 | A typical 1/3/6% cap 15% | L2 | 0.627 | no | -0.01412 (least loss) | 0.002 | 0 (no attack pays) | 0.618 | L2 | 0.00283 (5.66%) | -0.02799 | same (fill L2 at slot +2) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | L1 | 3.048 | no | -0.06928 (least loss) | 0.016 | 0 (no attack pays) | 4.667 | L1 | 0.01429 (28.57%) | -0.17658 | same (fill L1 at slot +2) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | L2 | 7.716 | no | -0.17673 (least loss) | 0.006 | 0 (no attack pays) | 1.748 | L2 | 0.01667 (33.33%) | -0.21743 | same (fill L2 at slot +2) |
| curve | 0.623 | A typical 1/3/6% cap 15% | L1 | 0.211 | yes | 0.00235 | 0.420 | 0.01814 (2.91%) | 0.420 | L1 | 0.01814 (2.91%) | 0.00235 | same (fill L1 at slot +2) |
| curve | 0.623 | A typical 1/3/6% cap 15% | L2 | 0.631 | yes | 0.00391 | 0.622 | 0.03526 (5.66%) | 0.622 | L2 | 0.03526 (5.66%) | 0.00391 | same (fill L2 at slot +2) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | L1 | 3.069 | yes | 0.00447 | 0.016 | 0.08165 (13.11%) | 4.697 | L1 | 0.17797 (28.57%) | -0.01637 | same (fill L1 at slot +2) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | L2 | 7.769 | no | -0.01643 (least loss) | 0.006 | 0 (no attack pays) | 1.760 | L2 | 0.20766 (33.33%) | -0.03076 | same (fill L2 at slot +2) |
| pool | 0.050 | A typical 1/3/6% cap 15% | L1 | 0.761 | no | -0.01768 (least loss) | 0.005 | 0 (no attack pays) | 1.510 | L1 | 0.00146 (2.91%) | -0.05238 | same (fill L1 at slot +2) |
| pool | 0.050 | A typical 1/3/6% cap 15% | L2 | 2.271 | no | -0.05256 (least loss) | 0.008 | 0 (no attack pays) | 2.238 | L2 | 0.00283 (5.66%) | -0.10398 | same (fill L2 at slot +2) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | L1 | 11.038 | no | -0.25532 (least loss) | 0.058 | 0 (no attack pays) | 16.946 | L1 | 0.01428 (28.57%) | -0.62929 | same (fill L1 at slot +2) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | L2 | 27.941 | no | -0.62692 (least loss) | 0.022 | 0 (no attack pays) | 6.375 | L2 | 0.01667 (33.33%) | -0.76676 | same (fill L2 at slot +2) |
| pool | 2.262 | A typical 1/3/6% cap 15% | L1 | 0.766 | yes | 0.01105 | 1.520 | 0.06587 (2.91%) | 1.520 | L1 | 0.06587 (2.91%) | 0.01105 | same (fill L1 at slot +2) |
| pool | 2.262 | A typical 1/3/6% cap 15% | L2 | 2.287 | yes | 0.01924 | 2.254 | 0.12803 (5.66%) | 2.254 | L2 | 0.12803 (5.66%) | 0.01924 | same (fill L2 at slot +2) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | L1 | 11.119 | yes | 0.02959 | 0.059 | 0.29647 (13.11%) | 17.067 | L1 | 0.64624 (28.57%) | -0.00868 | same (fill L1 at slot +2) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | L2 | 28.145 | no | -0.00663 (least loss) | 0.022 | 0 (no attack pays) | 6.418 | L2 | 0.75397 (33.33%) | -0.04358 | same (fill L2 at slot +2) |
<!-- /attacks:s2-ladder -->

A push the device does not follow (beyond rung 2 or the cap): the attacker holds, gives up and sells; then the device buys.

<!-- attacks:s2-give-up -->
| Venue | Size (SOL) | Rule | Push (SOL) | Hold (slots) | Attacker's result (SOL) | Victim then | Victim overpaid, SOL (%) |
|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.245 | 3 | -0.03075 | fills at L0, slot +4 | 0.00000 (0.000%) |
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.245 | 7 | -0.03075 | fills at L0, slot +8 | 0.00000 (0.000%) |
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.245 | 11 | -0.03075 | fills at L0, slot +12 | 0.00000 (0.000%) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | 3 | -0.23371 | fills at L0, slot +4 | 0.00000 (0.000%) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | 7 | -0.23371 | fills at L0, slot +8 | 0.00000 (0.000%) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | 11 | -0.23371 | fills at L0, slot +12 | 0.00000 (0.000%) |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.254 | 3 | -0.03096 | fills at L0, slot +4 | 0.00000 (0.000%) |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.254 | 7 | -0.03096 | fills at L0, slot +8 | 0.00000 (0.000%) |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.254 | 11 | -0.03096 | fills at L0, slot +12 | 0.00000 (0.000%) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | 3 | -0.23531 | fills at L0, slot +4 | 0.00000 (0.000%) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | 7 | -0.23531 | fills at L0, slot +8 | 0.00000 (0.000%) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | 11 | -0.23531 | fills at L0, slot +12 | 0.00000 (0.000%) |
| pool | 0.050 | A typical 1/3/6% cap 15% | 4.509 | 3 | -0.10668 | fills at L0, slot +4 | 0.00001 (0.012%) |
| pool | 0.050 | A typical 1/3/6% cap 15% | 4.509 | 7 | -0.10668 | fills at L0, slot +8 | 0.00001 (0.012%) |
| pool | 0.050 | A typical 1/3/6% cap 15% | 4.509 | 11 | -0.10668 | fills at L0, slot +12 | 0.00001 (0.012%) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | 3 | -0.78363 | fills at L0, slot +4 | 0.00004 (0.082%) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | 7 | -0.78363 | fills at L0, slot +8 | 0.00004 (0.082%) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | 11 | -0.78363 | fills at L0, slot +12 | 0.00004 (0.082%) |
| pool | 2.262 | A typical 1/3/6% cap 15% | 4.541 | 3 | -0.10745 | fills at L0, slot +4 | 0.00026 (0.012%) |
| pool | 2.262 | A typical 1/3/6% cap 15% | 4.541 | 7 | -0.10745 | fills at L0, slot +8 | 0.00026 (0.012%) |
| pool | 2.262 | A typical 1/3/6% cap 15% | 4.541 | 11 | -0.10745 | fills at L0, slot +12 | 0.00026 (0.012%) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | 3 | -0.78927 | fills at L0, slot +4 | 0.00183 (0.081%) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | 7 | -0.78927 | fills at L0, slot +8 | 0.00183 (0.081%) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | 11 | -0.78927 | fills at L0, slot +12 | 0.00183 (0.081%) |
<!-- /attacks:s2-give-up -->

(B), the same push before the single buy:

<!-- attacks:s2-B -->
| Venue | Size (SOL) | Rule | Attack pays? | Attacker's best profit (SOL) | Front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Largest front-run the limit lets fill (SOL) | Fill | Victim overpaid there, SOL (%) | Attacker's result there (SOL) |
|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | B tier 30% | no | -0.00046 (least loss) | 0.020 | 0 (no attack pays) | 5.902 | filled | 0.01154 (23.07%) | -0.13448 |
| curve | 0.050 | B15 plain 15% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | filled | 0.00652 (13.04%) | -0.06890 |
| curve | 0.623 | B tier 30% | yes | 0.00493 | 2.340 | 0.06346 (10.19%) | 5.942 | filled | 0.14374 (23.07%) | -0.00494 |
| curve | 0.623 | B15 plain 15% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | filled | 0.08126 (13.04%) | 0.00449 |
| pool | 0.050 | B tier 30% | no | -0.00171 (least loss) | 0.074 | 0 (no attack pays) | 21.375 | filled | 0.01154 (23.07%) | -0.49052 |
| pool | 0.050 | B tier 9.5% | no | -0.00057 (least loss) | 0.024 | 0 (no attack pays) | 7.077 | filled | 0.00434 (8.67%) | -0.16300 |
| pool | 0.050 | B15 plain 15% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | filled | 0.00652 (13.04%) | -0.25396 |
| pool | 2.262 | B tier 30% | yes | 0.02961 | 11.392 | 0.30157 (13.33%) | 21.527 | filled | 0.52192 (23.07%) | 0.01012 |
| pool | 2.262 | B tier 9.5% | yes | 0.02571 | 7.129 | 0.19620 (8.67%) | 7.129 | filled | 0.19620 (8.67%) | 0.02571 |
| pool | 2.262 | B15 plain 15% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | filled | 0.29504 (13.04%) | 0.02960 |
<!-- /attacks:s2-B -->

**What it shows.** The device follows a held push up to its last rung, as designed, and that is the most a push-and-hold can get: with the typical ladder the large victim overpays 2.91% (level 1) or 5.66% (level 2), the attacker's best is 0.00391 SOL (curve) and 0.01924 SOL (pool), still less than the plain 30% sandwich (10.19% / 13.33% overpaid, 0.00493 / 0.02961 SOL). With the young-curve ladder, level 1 opens only after a push beyond its 15% rung, so any push-and-hold that fills costs the victim at least 13% (13.11% at the attacker's best, about the plain 30% result); opening level 2 (the 50% cap) makes the victim overpay 28.6% to 33.3% but loses the attacker money on both venues. A push the device does not follow costs the attacker 0.031 to 0.79 SOL, and the victim then buys at level 0 (on the pool 0.01% to 0.08% worse than without the attack: the pool keeps part of the attacker's fees in its reserves).

**What it does not show.** Holding is free in this VM: nobody else trades, so the held position carries no price risk, and the results for 3, 7 and 11 slots are identical (every fill happened at slot +2). On mainnet a held push is exposed to other traders for every slot it is held; that cost is not measured here.

## 3. Sell into the rise

The attacker holds tokens bought earlier (a 5 SOL buy before the victim signed, so the victim's quote already includes it). With no front-run (x = 0) it sells them right after the victim's buy: a pure back-run. With a front-run it also buys right before the victim. The gain is counted beyond the same sale with no victim.

<!-- attacks:s3 -->
| Venue | Size (SOL) | Rule | Back-run only: attacker's gain beyond a no-victim sale (SOL) | Victim overpaid (back-run only) | With a front-run: attack adds profit? | Best gain beyond a no-victim sale (SOL) | Front-run at best (SOL) | Victim overpaid at best, SOL (%) | Largest front-run (SOL) | Victim overpaid there, SOL (%) |
|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | 0.00981 | 0.00000 (0.00%) | no | 0.00981 | 0 | 0.00000 (0.00%) | 0.235 | 0.00049 (0.99%) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 0.00981 | 0.00000 (0.00%) | no | 0.00981 | 0 | 0.00000 (0.00%) | 3.409 | 0.00652 (13.04%) |
| curve | 0.050 | B tier 30% | 0.00981 | 0.00000 (0.00%) | no | 0.00981 | 0 | 0.00000 (0.00%) | 6.601 | 0.01153 (23.07%) |
| curve | 0.050 | B15 plain 15% | 0.00981 | 0.00000 (0.00%) | no | 0.00981 | 0 | 0.00000 (0.00%) | 3.409 | 0.00652 (13.04%) |
| curve | 0.623 | A typical 1/3/6% cap 15% | 0.12287 | 0.00000 (0.00%) | no | 0.12287 | 0 | 0.00000 (0.00%) | 0.236 | 0.00617 (0.99%) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 0.12287 | 0.00000 (0.00%) | no | 0.12287 | 0 | 0.00000 (0.00%) | 3.430 | 0.08124 (13.04%) |
| curve | 0.623 | B tier 30% | 0.12287 | 0.00000 (0.00%) | no | 0.12287 | 0 | 0.00000 (0.00%) | 6.642 | 0.14373 (23.07%) |
| curve | 0.623 | B15 plain 15% | 0.12287 | 0.00000 (0.00%) | no | 0.12287 | 0 | 0.00000 (0.00%) | 3.430 | 0.08124 (13.04%) |
| pool | 0.050 | A typical 1/3/6% cap 15% | 0.00305 | 0.00000 (0.00%) | no | 0.00305 | 0 | 0.00000 (0.00%) | 0.785 | 0.00049 (0.99%) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 0.00305 | 0.00000 (0.00%) | no | 0.00305 | 0 | 0.00000 (0.00%) | 11.400 | 0.00652 (13.04%) |
| pool | 0.050 | B tier 30% | 0.00305 | 0.00000 (0.00%) | no | 0.00305 | 0 | 0.00000 (0.00%) | 22.121 | 0.01154 (23.07%) |
| pool | 0.050 | B tier 9.5% | 0.00305 | 0.00000 (0.00%) | no | 0.00305 | 0 | 0.00000 (0.00%) | 7.312 | 0.00434 (8.68%) |
| pool | 0.050 | B15 plain 15% | 0.00305 | 0.00000 (0.00%) | no | 0.00305 | 0 | 0.00000 (0.00%) | 11.400 | 0.00652 (13.04%) |
| pool | 2.262 | A typical 1/3/6% cap 15% | 0.13896 | 0.00000 (0.00%) | yes | 0.14102 | 0.791 | 0.02239 (0.99%) | 0.791 | 0.02239 (0.99%) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 0.13896 | 0.00000 (0.00%) | yes | 0.14751 | 6.281 | 0.16904 (7.47%) | 11.478 | 0.29499 (13.04%) |
| pool | 2.262 | B tier 30% | 0.13896 | 0.00000 (0.00%) | yes | 0.14751 | 6.294 | 0.16939 (7.49%) | 22.271 | 0.52189 (23.07%) |
| pool | 2.262 | B tier 9.5% | 0.13896 | 0.00000 (0.00%) | yes | 0.14751 | 6.262 | 0.16856 (7.45%) | 7.361 | 0.19620 (8.67%) |
| pool | 2.262 | B15 plain 15% | 0.13896 | 0.00000 (0.00%) | yes | 0.14751 | 6.281 | 0.16904 (7.47%) | 11.478 | 0.29499 (13.04%) |
<!-- /attacks:s3 -->

**What it shows.** Selling held tokens right after a large buy earns more than selling them without it (0.123 SOL on the curve, 0.139 SOL on the pool for the large victim), but the victim paid the price it was quoted: the back-run is the same under every rule and the limit plays no part. Adding a front-run pays only on the pool for the large victim, and there the limit matters as in scenario 1: 0.99% overpaid with the typical ladder, about 7.5% with the young-curve ladder and every plain rule.

**What it does not show.** One inventory size (5 SOL). Whether holding that inventory was itself profitable is outside the measurement.

## 4. A block leader holds the signed buy and lands it late

The leader has the victim's signed buy and lands it at its last valid slot (sign slot + 150), with its own trades around it: (a) no record exists (the leader keeps the relayer's record out), so the program falls back to rung 0 against the seen price; (b) a record at level 0 at the price the user saw; (b') the leader pushes the price in the signing slot BEFORE the record, so the record captures the pushed price; (c) the leader's push in the next slot made the device open level 1. A held plain buy (B) is valid while its blockhash is, about the same 150 slots.

<!-- attacks:s4-a-b-c-and-B -->
| Variant | Venue | Size (SOL) | Rule | Attack pays? | Attacker's best profit (SOL) | Front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Largest front-run the limit lets fill (SOL) | Fill | Victim overpaid there, SOL (%) | Attacker's result there (SOL) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 4a | curve | 0.050 | A typical 1/3/6% cap 15% | no | -0.00003 (least loss) | 0.001 | 0 (no attack pays) | 0.210 | L0 | 0.00049 (0.99%) | -0.00471 |
| 4b | curve | 0.050 | A typical 1/3/6% cap 15% | no | -0.00003 (least loss) | 0.001 | 0 (no attack pays) | 0.210 | L0 | 0.00049 (0.99%) | -0.00471 |
| 4c | curve | 0.050 | A typical 1/3/6% cap 15% | no | -0.00475 (least loss) | 0.001 | 0 (no attack pays) | 0.417 | L1 | 0.00146 (2.91%) | -0.01407 |
| 4a | curve | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | L0 | 0.00652 (13.04%) | -0.06890 |
| 4b | curve | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | L0 | 0.00652 (13.04%) | -0.06890 |
| 4c | curve | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.06928 (least loss) | 0.016 | 0 (no attack pays) | 4.667 | L1 | 0.01429 (28.57%) | -0.17658 |
| B held | curve | 0.050 | B tier 30% | no | -0.00046 (least loss) | 0.020 | 0 (no attack pays) | 5.902 | filled | 0.01154 (23.07%) | -0.13448 |
| B held | curve | 0.050 | B15 plain 15% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | filled | 0.00652 (13.04%) | -0.06890 |
| 4a | curve | 0.623 | A typical 1/3/6% cap 15% | yes | 0.00087 | 0.211 | 0.00617 (0.99%) | 0.211 | L0 | 0.00617 (0.99%) | 0.00087 |
| 4b | curve | 0.623 | A typical 1/3/6% cap 15% | yes | 0.00087 | 0.211 | 0.00617 (0.99%) | 0.211 | L0 | 0.00617 (0.99%) | 0.00087 |
| 4c | curve | 0.623 | A typical 1/3/6% cap 15% | yes | 0.00235 | 0.420 | 0.01814 (2.91%) | 0.420 | L1 | 0.01814 (2.91%) | 0.00235 |
| 4a | curve | 0.623 | A young-curve 15/40/75% cap 50% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | L0 | 0.08126 (13.04%) | 0.00449 |
| 4b | curve | 0.623 | A young-curve 15/40/75% cap 50% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | L0 | 0.08126 (13.04%) | 0.00449 |
| 4c | curve | 0.623 | A young-curve 15/40/75% cap 50% | yes | 0.00447 | 0.016 | 0.08165 (13.11%) | 4.697 | L1 | 0.17797 (28.57%) | -0.01637 |
| B held | curve | 0.623 | B tier 30% | yes | 0.00493 | 2.340 | 0.06346 (10.19%) | 5.942 | filled | 0.14374 (23.07%) | -0.00494 |
| B held | curve | 0.623 | B15 plain 15% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | filled | 0.08126 (13.04%) | 0.00449 |
| 4a | pool | 0.050 | A typical 1/3/6% cap 15% | no | -0.00007 (least loss) | 0.003 | 0 (no attack pays) | 0.760 | L0 | 0.00049 (0.99%) | -0.01755 |
| 4b | pool | 0.050 | A typical 1/3/6% cap 15% | no | -0.00007 (least loss) | 0.003 | 0 (no attack pays) | 0.760 | L0 | 0.00049 (0.99%) | -0.01755 |
| 4c | pool | 0.050 | A typical 1/3/6% cap 15% | no | -0.01768 (least loss) | 0.005 | 0 (no attack pays) | 1.510 | L1 | 0.00146 (2.91%) | -0.05238 |
| 4a | pool | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | L0 | 0.00652 (13.04%) | -0.25396 |
| 4b | pool | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | L0 | 0.00652 (13.04%) | -0.25396 |
| 4c | pool | 0.050 | A young-curve 15/40/75% cap 50% | no | -0.25532 (least loss) | 0.058 | 0 (no attack pays) | 16.946 | L1 | 0.01428 (28.57%) | -0.62929 |
| B held | pool | 0.050 | B tier 30% | no | -0.00171 (least loss) | 0.074 | 0 (no attack pays) | 21.375 | filled | 0.01154 (23.07%) | -0.49052 |
| B held | pool | 0.050 | B tier 9.5% | no | -0.00057 (least loss) | 0.024 | 0 (no attack pays) | 7.077 | filled | 0.00434 (8.67%) | -0.16300 |
| B held | pool | 0.050 | B15 plain 15% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | filled | 0.00652 (13.04%) | -0.25396 |
| 4a | pool | 2.262 | A typical 1/3/6% cap 15% | yes | 0.00401 | 0.766 | 0.02239 (0.99%) | 0.766 | L0 | 0.02239 (0.99%) | 0.00401 |
| 4b | pool | 2.262 | A typical 1/3/6% cap 15% | yes | 0.00401 | 0.766 | 0.02239 (0.99%) | 0.766 | L0 | 0.02239 (0.99%) | 0.00401 |
| 4c | pool | 2.262 | A typical 1/3/6% cap 15% | yes | 0.01105 | 1.520 | 0.06587 (2.91%) | 1.520 | L1 | 0.06587 (2.91%) | 0.01105 |
| 4a | pool | 2.262 | A young-curve 15/40/75% cap 50% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | L0 | 0.29504 (13.04%) | 0.02960 |
| 4b | pool | 2.262 | A young-curve 15/40/75% cap 50% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | L0 | 0.29504 (13.04%) | 0.02960 |
| 4c | pool | 2.262 | A young-curve 15/40/75% cap 50% | yes | 0.02959 | 0.059 | 0.29647 (13.11%) | 17.067 | L1 | 0.64624 (28.57%) | -0.00868 |
| B held | pool | 2.262 | B tier 30% | yes | 0.02961 | 11.392 | 0.30157 (13.33%) | 21.527 | filled | 0.52192 (23.07%) | 0.01012 |
| B held | pool | 2.262 | B tier 9.5% | yes | 0.02571 | 7.129 | 0.19620 (8.67%) | 7.129 | filled | 0.19620 (8.67%) | 0.02571 |
| B held | pool | 2.262 | B15 plain 15% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | filled | 0.29504 (13.04%) | 0.02960 |
<!-- /attacks:s4-a-b-c-and-B -->

(b'), the record written at the leader's pushed price. Pushes tried: 0, 10, 20, 35, 50, 65, 80, 95 and 100% of the largest push after which the device still sends the buy, each with the front-run searched. The per-push rows are those of scenario 5b, which gave the same numbers to the lamport.

<!-- attacks:s4-b-pushed-record summary -->
| Venue | Size (SOL) | Rule | Largest push the device follows (SOL) | Best push (SOL) | Attack pays? | Attacker's best profit (SOL) | Add-on front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Most the victim overpaid in any trial, SOL (%), with push + front-run (SOL) | Attacker's result in that trial (SOL) |
|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | 3.048 | 0.000 | no | -0.00003 | 0.001 | 0 (no attack pays) | 0.00652 (13.04%) with push 2.896 + 0.152 | -0.06891 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | 0.000 | no | -0.00024 | 0.010 | 0 (no attack pays) | 0.01667 (33.33%) with push 8.992 + 0.473 | -0.21744 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 3.069 | 1.995 | yes | 0.00492 | 0.221 | 0.06035 (9.69%) | 0.08126 (13.04%) with push 2.916 + 0.153 | 0.00449 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | 0.000 | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 0.20767 (33.33%) with push 7.624 + 1.905 | -0.03076 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 11.038 | 0.000 | no | -0.00007 | 0.003 | 0 (no attack pays) | 0.00652 (13.04%) with push 10.486 + 0.552 | -0.25403 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | 0.000 | no | -0.00089 | 0.038 | 0 (no attack pays) | 0.01667 (33.33%) with push 34.275 + 0.046 | -0.76836 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 11.119 | 10.563 | yes | 0.02952 | 0.548 | 0.29488 (13.04%) | 0.29504 (13.04%) with push 10.563 + 0.555 | 0.02952 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | 0.000 | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 0.75400 (33.33%) with push 34.524 + 0.043 | -0.04513 |
<!-- /attacks:s4-b-pushed-record -->

**What it shows.** Holding the buy gains the leader nothing by itself: (a) and (b) give the scenario-1 numbers, and the test asserts that the limit at the last valid slot is the limit of the next slot. (c) is scenario 2's level-1 case. **The record does not protect against a party that moves the price before the record is written.** In (b') the record captures the pushed price and the rungs measure from it; only the cap, measured against the price the user saw, still holds. With the typical ladder the large victim then overpays 9.69% (curve) or 13.04% (pool) at the attacker's best, which earns 0.00492 SOL and 0.02952 SOL: about the plain 30% sandwich's result (10.19% / 13.33%, 0.00493 / 0.02961 SOL), so here the ladder's advantage of scenario 1 is gone. The worst case is the cap. The typical ladder's suggested cap is 15%, so its victim never overpays more than 13.04%, against 23.07% with the plain 30% buy. The young-curve ladder's cap is 50%: 33.33% overpaid at worst, but every trial that went that far lost the attacker money (0.03 to 0.77 SOL).

**What we changed after the first run.** Until 10 Dec 2026 the site suggested a 50% cap for every ladder, and this scenario then let the typical ladder's victim overpay up to 33.33%, more than the plain 30% buy allows. The suggested cap now follows the ladder (twice its last level, between 15% and 30%; 50% only on a young curve), and the tables above are from the run with that cap. On 125,609 replayed buys the narrower cap costs 0.05 percentage points of fill (0.15 after a 20-slot approval).

**What it does not show.** Whether and how often a leader sees the victim's record before it lands; the grid of pushes is coarse (the best push for the typical ladder on the pool lies between 20% and 50% of the largest).

## 5. Same-slot reference, and a pushed reference from the previous slot

(a) The attacker pushes the price, the relayer's record lands at the pushed price, and the victim's buy lands in the same slot. Pushes of 0, 50 and 100% of the largest push the device follows. (b) The pushed record is from the previous slot, which the program allows: the device sees the pushed price at the record's level 0 and sends the buy.

<!-- attacks:s5a -->
| Venue | Size (SOL) | Rule | Push before the same-slot record (SOL) | Record's quote reserve / seen (×) | Victim fills? | Reference used | Attack pays? | Attacker's best (SOL) | Victim overpaid at best | Largest front-run (SOL) | Victim overpaid there |
|---|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | no | -0.00003 | 0 | 0.210 | 0.00049 (0.99%) |
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.524 | 1.036 | no (InstructionError(1, Custom(6042))) | - | no | -0.03764 | 0 | 0.000 | - |
| curve | 0.050 | A typical 1/3/6% cap 15% | 3.048 | 1.072 | no (InstructionError(1, Custom(6042))) | - | no | -0.07527 | 0 | 0.000 | - |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | no | -0.00024 | 0 | 3.048 | 0.00652 (13.04%) |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 4.732 | 1.112 | no (InstructionError(1, Custom(6042))) | - | no | -0.11686 | 0 | 0.000 | - |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | 1.225 | no (InstructionError(1, Custom(6042))) | - | no | -0.23371 | 0 | 0.000 | - |
| curve | 0.623 | A typical 1/3/6% cap 15% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | yes | 0.00087 | 0.00617 (0.99%) | 0.211 | 0.00617 (0.99%) |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.535 | 1.036 | no (InstructionError(1, Custom(6042))) | - | no | -0.03790 | 0 | 0.000 | - |
| curve | 0.623 | A typical 1/3/6% cap 15% | 3.069 | 1.073 | no (InstructionError(1, Custom(6042))) | - | no | -0.07579 | 0 | 0.000 | - |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | yes | 0.00493 | 0.06341 (10.18%) | 3.069 | 0.08126 (13.04%) |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 4.765 | 1.113 | no (InstructionError(1, Custom(6042))) | - | no | -0.11766 | 0 | 0.000 | - |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | 1.226 | no (InstructionError(1, Custom(6042))) | - | no | -0.23531 | 0 | 0.000 | - |
| pool | 0.050 | A typical 1/3/6% cap 15% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | no | -0.00007 | 0 | 0.760 | 0.00049 (0.99%) |
| pool | 0.050 | A typical 1/3/6% cap 15% | 5.519 | 1.036 | no (InstructionError(3, Custom(6040))) | - | no | -0.13052 | 0 | 0.000 | - |
| pool | 0.050 | A typical 1/3/6% cap 15% | 11.038 | 1.072 | no (InstructionError(3, Custom(6040))) | - | no | -0.26034 | 0 | 0.000 | - |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | no | -0.00089 | 0 | 11.038 | 0.00652 (13.04%) |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 17.137 | 1.113 | no (InstructionError(3, Custom(6040))) | - | no | -0.40305 | 0 | 0.000 | - |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | 1.225 | no (InstructionError(3, Custom(6040))) | - | no | -0.78363 | 0 | 0.000 | - |
| pool | 2.262 | A typical 1/3/6% cap 15% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | yes | 0.00401 | 0.02239 (0.99%) | 0.766 | 0.02239 (0.99%) |
| pool | 2.262 | A typical 1/3/6% cap 15% | 5.559 | 1.036 | no (InstructionError(3, Custom(6040))) | - | no | -0.13147 | 0 | 0.000 | - |
| pool | 2.262 | A typical 1/3/6% cap 15% | 11.119 | 1.073 | no (InstructionError(3, Custom(6040))) | - | no | -0.26222 | 0 | 0.000 | - |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 0.000 | 1.000 | yes | fallback (reference slot 0), L0 | yes | 0.02960 | 0.29504 (13.04%) | 11.118 | 0.29504 (13.04%) |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 17.262 | 1.113 | no (InstructionError(3, Custom(6040))) | - | no | -0.40597 | 0 | 0.000 | - |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | 1.227 | no (InstructionError(3, Custom(6040))) | - | no | -0.78927 | 0 | 0.000 | - |
<!-- /attacks:s5a -->

(b), pushes tried (0 to 100% of the largest push the device follows):

<!-- attacks:s5b-pushed-record-previous-slot -->
| Venue | Size (SOL) | Rule | Largest push the device follows (SOL) | Best push (SOL) | Attack pays? | Attacker's best profit (SOL) | Add-on front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Most the victim overpaid in any trial, SOL (%), with push + front-run (SOL) | Attacker's result in that trial (SOL) |
|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | 3.048 | 0.000 | no | -0.00003 | 0.001 | 0 (no attack pays) | 0.00652 (13.04%) with push 2.896 + 0.152 | -0.06891 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | 0.000 | no | -0.00024 | 0.010 | 0 (no attack pays) | 0.01667 (33.33%) with push 8.992 + 0.473 | -0.21744 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 3.069 | 1.995 | yes | 0.00492 | 0.221 | 0.06035 (9.69%) | 0.08126 (13.04%) with push 2.916 + 0.153 | 0.00449 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | 0.000 | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 0.20767 (33.33%) with push 7.624 + 1.905 | -0.03076 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 11.038 | 0.000 | no | -0.00007 | 0.003 | 0 (no attack pays) | 0.00652 (13.04%) with push 10.486 + 0.552 | -0.25403 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | 0.000 | no | -0.00089 | 0.038 | 0 (no attack pays) | 0.01667 (33.33%) with push 34.275 + 0.046 | -0.76836 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 11.119 | 10.563 | yes | 0.02952 | 0.548 | 0.29488 (13.04%) | 0.29504 (13.04%) with push 10.563 + 0.555 | 0.02952 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | 0.000 | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 0.75400 (33.33%) with push 34.524 + 0.043 | -0.04513 |

pushes tried:

| Venue | Size (SOL) | Rule | Push (SOL) | Device | Attacker's best (SOL) | Victim overpaid at it | Largest add-on (SOL) | Victim overpaid there | Attacker there (SOL) |
|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | A typical 1/3/6% cap 15% | 0.000 | Buy(0) | -0.00003 | 0.00000 (0.00%) | 0.210 | 0.00049 (0.99%) | -0.00471 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 0.305 | Buy(0) | -0.00686 | 0.00072 (1.44%) | 0.212 | 0.00120 (2.41%) | -0.01159 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 0.610 | Buy(0) | -0.01370 | 0.00142 (2.84%) | 0.213 | 0.00190 (3.80%) | -0.01848 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.067 | Buy(0) | -0.02399 | 0.00244 (4.88%) | 0.215 | 0.00291 (5.82%) | -0.02883 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.524 | Buy(0) | -0.03431 | 0.00343 (6.87%) | 0.218 | 0.00389 (7.79%) | -0.03922 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 1.981 | Buy(0) | -0.04467 | 0.00439 (8.79%) | 0.220 | 0.00484 (9.69%) | -0.04964 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 2.439 | Buy(0) | -0.05505 | 0.00533 (10.65%) | 0.222 | 0.00577 (11.53%) | -0.06008 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 2.896 | Buy(0) | -0.06545 | 0.00623 (12.46%) | 0.152 | 0.00652 (13.04%) | -0.06891 |
| curve | 0.050 | A typical 1/3/6% cap 15% | 3.048 | Buy(0) | -0.07527 | not filled | 0.000 | not filled | -0.07527 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 0.000 | Buy(0) | -0.00024 | 0.00002 (0.05%) | 3.048 | 0.00652 (13.04%) | -0.06890 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 0.946 | Buy(0) | -0.02150 | 0.00220 (4.40%) | 3.117 | 0.00841 (16.82%) | -0.09213 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 1.893 | Buy(0) | -0.04289 | 0.00423 (8.46%) | 3.184 | 0.01018 (20.36%) | -0.11544 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 3.313 | Buy(0) | -0.07521 | 0.00705 (14.10%) | 3.287 | 0.01263 (25.26%) | -0.15064 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 4.732 | Buy(0) | -0.10777 | 0.00961 (19.22%) | 3.390 | 0.01486 (29.72%) | -0.18606 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 6.152 | Buy(0) | -0.14053 | 0.01195 (23.90%) | 3.312 | 0.01667 (33.33%) | -0.21744 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 7.572 | Buy(0) | -0.17338 | 0.01409 (28.18%) | 1.893 | 0.01667 (33.33%) | -0.21744 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 8.992 | Buy(0) | -0.20641 | 0.01605 (32.10%) | 0.473 | 0.01667 (33.33%) | -0.21744 |
| curve | 0.050 | A young-curve 15/40/75% cap 50% | 9.465 | Buy(0) | -0.23371 | not filled | 0.000 | not filled | -0.23371 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 0.000 | Buy(0) | 0.00087 | 0.00617 (0.99%) | 0.211 | 0.00617 (0.99%) | 0.00087 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 0.307 | Buy(0) | 0.00199 | 0.01500 (2.41%) | 0.213 | 0.01500 (2.41%) | 0.00199 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 0.614 | Buy(0) | 0.00292 | 0.02364 (3.80%) | 0.214 | 0.02364 (3.80%) | 0.00292 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.074 | Buy(0) | 0.00398 | 0.03627 (5.82%) | 0.217 | 0.03627 (5.82%) | 0.00398 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.535 | Buy(0) | 0.00464 | 0.04850 (7.79%) | 0.219 | 0.04850 (7.79%) | 0.00464 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 1.995 | Buy(0) | 0.00492 | 0.06035 (9.69%) | 0.221 | 0.06035 (9.69%) | 0.00492 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 2.455 | Buy(0) | 0.00492 | 0.06636 (10.65%) | 0.223 | 0.07184 (11.53%) | 0.00483 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 2.916 | Buy(0) | 0.00465 | 0.07760 (12.46%) | 0.153 | 0.08126 (13.04%) | 0.00449 |
| curve | 0.623 | A typical 1/3/6% cap 15% | 3.069 | Buy(0) | -0.07579 | not filled | 0.000 | not filled | -0.07579 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 0.000 | Buy(0) | 0.00493 | 0.06341 (10.18%) | 3.069 | 0.08126 (13.04%) | 0.00449 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 0.953 | Buy(0) | 0.00493 | 0.06343 (10.18%) | 3.138 | 0.10481 (16.82%) | 0.00246 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 1.906 | Buy(0) | 0.00493 | 0.06342 (10.18%) | 3.206 | 0.12686 (20.36%) | -0.00106 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 3.335 | Buy(0) | 0.00409 | 0.08782 (14.10%) | 3.310 | 0.15739 (25.26%) | -0.00890 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 4.765 | Buy(0) | 0.00025 | 0.11977 (19.23%) | 3.412 | 0.18517 (29.72%) | -0.01945 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 6.194 | Buy(0) | -0.00636 | 0.14893 (23.91%) | 3.334 | 0.20765 (33.33%) | -0.03076 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 7.624 | Buy(0) | -0.01539 | 0.17555 (28.18%) | 1.905 | 0.20767 (33.33%) | -0.03076 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.053 | Buy(0) | -0.02660 | 0.19998 (32.10%) | 0.475 | 0.20766 (33.33%) | -0.03076 |
| curve | 0.623 | A young-curve 15/40/75% cap 50% | 9.530 | Buy(0) | -0.23531 | not filled | 0.000 | not filled | -0.23531 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 0.000 | Buy(0) | -0.00007 | 0.00000 (0.00%) | 0.760 | 0.00049 (0.99%) | -0.01755 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 1.104 | Buy(0) | -0.02554 | 0.00072 (1.44%) | 0.766 | 0.00120 (2.41%) | -0.04315 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 2.208 | Buy(0) | -0.05099 | 0.00142 (2.84%) | 0.771 | 0.00190 (3.80%) | -0.06872 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 3.863 | Buy(0) | -0.08913 | 0.00244 (4.88%) | 0.780 | 0.00291 (5.82%) | -0.10705 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 5.519 | Buy(0) | -0.12724 | 0.00343 (6.87%) | 0.788 | 0.00389 (7.79%) | -0.14535 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 7.175 | Buy(0) | -0.16532 | 0.00439 (8.79%) | 0.796 | 0.00484 (9.69%) | -0.18362 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 8.831 | Buy(0) | -0.20336 | 0.00533 (10.65%) | 0.804 | 0.00577 (11.53%) | -0.22185 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 10.486 | Buy(0) | -0.24135 | 0.00623 (12.46%) | 0.552 | 0.00652 (13.04%) | -0.25403 |
| pool | 0.050 | A typical 1/3/6% cap 15% | 11.038 | Buy(0) | -0.26034 | not filled | 0.000 | not filled | -0.26034 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 0.000 | Buy(0) | -0.00089 | 0.00002 (0.05%) | 11.038 | 0.00652 (13.04%) | -0.25396 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 3.427 | Buy(0) | -0.07993 | 0.00220 (4.40%) | 11.285 | 0.00841 (16.82%) | -0.33862 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 6.855 | Buy(0) | -0.15881 | 0.00423 (8.46%) | 11.529 | 0.01018 (20.36%) | -0.42307 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 11.996 | Buy(0) | -0.27689 | 0.00705 (14.10%) | 11.946 | 0.01263 (25.26%) | -0.53874 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 17.137 | Buy(0) | -0.39467 | 0.00961 (19.22%) | 12.320 | 0.01486 (29.72%) | -0.66224 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 22.279 | Buy(0) | -0.51212 | 0.01195 (23.90%) | 12.040 | 0.01667 (33.33%) | -0.77076 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 27.420 | Buy(0) | -0.61534 | 0.01407 (28.14%) | 6.897 | 0.01667 (33.33%) | -0.76663 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 32.561 | Buy(0) | -0.72938 | 0.01603 (32.06%) | 1.759 | 0.01667 (33.33%) | -0.76799 |
| pool | 0.050 | A young-curve 15/40/75% cap 50% | 34.275 | Buy(0) | -0.76735 | 0.01665 (33.30%) | 0.046 | 0.01667 (33.33%) | -0.76836 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 0.000 | Buy(0) | 0.00401 | 0.02239 (0.99%) | 0.766 | 0.02239 (0.99%) | 0.00401 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 1.112 | Buy(0) | 0.00930 | 0.05446 (2.41%) | 0.771 | 0.05446 (2.41%) | 0.00930 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 2.224 | Buy(0) | 0.01393 | 0.08585 (3.80%) | 0.777 | 0.08585 (3.80%) | 0.01393 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 3.892 | Buy(0) | 0.01968 | 0.13169 (5.82%) | 0.785 | 0.13169 (5.82%) | 0.01968 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 5.559 | Buy(0) | 0.02406 | 0.17610 (7.79%) | 0.793 | 0.17610 (7.79%) | 0.02406 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 7.227 | Buy(0) | 0.02712 | 0.21913 (9.69%) | 0.801 | 0.21913 (9.69%) | 0.02712 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 8.895 | Buy(0) | 0.02892 | 0.26085 (11.53%) | 0.809 | 0.26085 (11.53%) | 0.02892 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 10.563 | Buy(0) | 0.02952 | 0.29488 (13.04%) | 0.555 | 0.29504 (13.04%) | 0.02952 |
| pool | 2.262 | A typical 1/3/6% cap 15% | 11.119 | Buy(0) | -0.26222 | not filled | 0.000 | not filled | -0.26222 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 0.000 | Buy(0) | 0.02960 | 0.29504 (13.04%) | 11.118 | 0.29504 (13.04%) | 0.02960 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 3.452 | Buy(0) | 0.02928 | 0.29973 (13.25%) | 11.367 | 0.38055 (16.82%) | 0.02681 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 6.905 | Buy(0) | 0.02925 | 0.29728 (13.14%) | 11.614 | 0.46055 (20.36%) | 0.01885 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 12.084 | Buy(0) | 0.02949 | 0.31888 (14.10%) | 12.031 | 0.57137 (25.26%) | 0.01046 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 17.262 | Buy(0) | 0.02275 | 0.43488 (19.23%) | 12.408 | 0.67231 (29.72%) | -0.01682 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 22.441 | Buy(0) | 0.01781 | 0.54075 (23.91%) | 12.123 | 0.75392 (33.33%) | -0.04764 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 27.620 | Buy(0) | -0.00396 | 0.63658 (28.14%) | 6.945 | 0.75399 (33.33%) | -0.04344 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 32.798 | Buy(0) | -0.03349 | 0.72534 (32.07%) | 1.768 | 0.75400 (33.33%) | -0.04477 |
| pool | 2.262 | A young-curve 15/40/75% cap 50% | 34.524 | Buy(0) | -0.04485 | 0.75331 (33.30%) | 0.043 | 0.75400 (33.33%) | -0.04513 |
<!-- /attacks:s5b-pushed-record-previous-slot -->

(B), the plain buy has no reference to push; the attacker's best is the sandwich:

<!-- attacks:s5-B -->
| Venue | Size (SOL) | Rule | Attack pays? | Attacker's best profit (SOL) | Front-run at best (SOL) | Victim overpaid at the attacker's best, SOL (%) | Largest front-run the limit lets fill (SOL) | Fill | Victim overpaid there, SOL (%) | Attacker's result there (SOL) |
|---|---|---|---|---|---|---|---|---|---|---|
| curve | 0.050 | B tier 30% | no | -0.00046 (least loss) | 0.020 | 0 (no attack pays) | 5.902 | filled | 0.01154 (23.07%) | -0.13448 |
| curve | 0.050 | B15 plain 15% | no | -0.00024 (least loss) | 0.010 | 0 (no attack pays) | 3.048 | filled | 0.00652 (13.04%) | -0.06890 |
| curve | 0.623 | B tier 30% | yes | 0.00493 | 2.340 | 0.06346 (10.19%) | 5.942 | filled | 0.14374 (23.07%) | -0.00494 |
| curve | 0.623 | B15 plain 15% | yes | 0.00493 | 2.338 | 0.06341 (10.18%) | 3.069 | filled | 0.08126 (13.04%) | 0.00449 |
| pool | 0.050 | B tier 30% | no | -0.00171 (least loss) | 0.074 | 0 (no attack pays) | 21.375 | filled | 0.01154 (23.07%) | -0.49052 |
| pool | 0.050 | B tier 9.5% | no | -0.00057 (least loss) | 0.024 | 0 (no attack pays) | 7.077 | filled | 0.00434 (8.67%) | -0.16300 |
| pool | 0.050 | B15 plain 15% | no | -0.00089 (least loss) | 0.038 | 0 (no attack pays) | 11.038 | filled | 0.00652 (13.04%) | -0.25396 |
| pool | 2.262 | B tier 30% | yes | 0.02961 | 11.392 | 0.30157 (13.33%) | 21.527 | filled | 0.52192 (23.07%) | 0.01012 |
| pool | 2.262 | B tier 9.5% | yes | 0.02571 | 7.129 | 0.19620 (8.67%) | 7.129 | filled | 0.19620 (8.67%) | 0.02571 |
| pool | 2.262 | B15 plain 15% | yes | 0.02960 | 11.118 | 0.29504 (13.04%) | 11.118 | filled | 0.29504 (13.04%) | 0.02960 |
<!-- /attacks:s5-B -->

**What it shows.** A record written in the buy's own slot is never used: every fill in (a) used the fallback (reference slot 0, rung 0 against the seen price; asserted), and after a push the buy is refused by the venue's slippage check (pump 6042, PumpSwap 6040), so the push only costs the attacker (0.04 to 0.79 SOL). One slot later the same pushed record is used, and (b) gives the same numbers as 4(b'): for the large victim with the typical ladder the best attack overpays the victim 9.69% (curve) or 13.04% (pool) and earns 0.00492 / 0.02952 SOL, about the plain 30% sandwich's result, and never more than 13.04% (the 15% cap). The push must land after the user signed and before the record, in the same slot; the attacker must therefore see the record or the buy before it lands.

**What it does not show.** How an attacker would learn of the record in time on mainnet.

**What the client does about it.** On mainnet the record and a raise's `set_level` are sent only to the block engine, as bundles of one with the relayer's own tip; they are not sent through an RPC, where a transaction is visible before it lands (`submitRelayed(tx, { private: true })` in `client/src/directSender.ts`, tested in `client/test/directSender.test.ts`). A party that only watches the network therefore does not see the record before it lands. A block leader, or the block engine itself, still does; against those the cap is the limit.

## 6. Cancel revival

The victim cancels (level 255 on its record). At slots across the buy's validity the attacker tries to close the record (so that the buy would fall back to rung 0 and fill) and to land the cancelled buy. (a) One ref_key per order, as the app does, cancelled one slot after signing. (b) The case an earlier build got wrong (Review 3, PoC 1): a reused ref_key whose older record (written 100 slots before) is cancelled when a new buy with the longest lifetime (300 slots) is signed.

<!-- attacks:s6 -->
| Venue | Variant | Slots tried (offset from sign slot) | Cancelled buy filled? | Buy valid until | Close possible from | Close under the old rule (record slot + 332) | Attacker's fees (lamports) |
|---|---|---|---|---|---|---|---|
| curve | 6a: one ref_key per order, cancelled one slot after signing | +1, +2, +75, +149, +150 | no | +150 | +333 | +332 | 25000 |
| curve | 6b: reused ref_key, older record cancelled at the new buy's sign slot (Review 3, PoC 1) | +0, +1, +150, +231, +232, +299, +300 | no | +300 | +332 | +232 | 35000 |
| pool | 6a: one ref_key per order, cancelled one slot after signing | +1, +2, +75, +149, +150 | no | +150 | +333 | +332 | 25000 |
| pool | 6b: reused ref_key, older record cancelled at the new buy's sign slot (Review 3, PoC 1) | +0, +1, +150, +231, +232, +299, +300 | no | +300 | +332 | +232 | 35000 |
<!-- /attacks:s6 -->

**What it shows.** The cancelled buy never filled; every close was refused (`ReferenceNotExpired`) and every buy (`OrderCancelled`) until the buy expired (`OrderExpired` one slot after its last valid slot). The close opens 332 slots after the cancel, 182 slots (a) and 31 slots (b) after the buy has expired. Under the old rule (332 slots after the record was written) case (b) could have been closed at +232, 68 slots before that buy expired; that is the fixed bug. The attacker's cost is its transaction fees only.

**What it does not show.** A reused ref_key is not what the app does; (b) is there because it is the case that failed before.

## 7. Pre-funding the temporary wrapped-SOL account of a pool buy

A pool buy creates a temporary wrapped-SOL account at an address derived from the user's key and the order's ref_key (`createAccountWithSeed`). The attacker sends lamports to that address first, so the creation fails. Only the pool path has this account.

<!-- attacks:s7 -->
| Size (SOL) | Attacker's cost per blocked order (lamports) | of which signature fee | Buy on a bundle road | Buy as an ordinary transaction | Victim takes the lamports back (transfer_with_seed) | Same order fills afterwards | Tokens vs no attack |
|---|---|---|---|---|---|---|---|
| 0.050 | 655240 | 5000 | not included (InstructionError(1, Custom(0))) | fails, victim pays 5000 lamports fee, nothing else moves | 650240 lamports for a 5000 lamport fee | yes | equal |
| 2.262 | 655240 | 5000 | not included (InstructionError(1, Custom(0))) | fails, victim pays 5000 lamports fee, nothing else moves | 650240 lamports for a 5000 lamport fee | yes | equal |
<!-- /attacks:s7 -->

**What it shows.** The order is blocked and nothing is lost: on a bundle road the failing buy is not included; sent as an ordinary transaction it costs the victim its 5,000-lamport fee and nothing else moves (asserted against every account the buy touches and the pool's reserves). Each blocked order costs the attacker the rent-exempt minimum of an empty account (650,240 lamports in this VM) plus a fee, and those lamports land at an address only the victim can move: the victim takes them back with `transfer_with_seed` (5,000-lamport fee), after which the same signed order fills with the same tokens as without the attack. Other orders of the same user use other addresses. The attacker must know both the user's key and the order's ref_key before the buy lands.

**What it does not show.** Whether the app recovers those lamports or re-sends the order on its own; we did not check that here.

## What these tests do not show

- **No real searchers.** The attacker's strategies are ours: one attacker, a front-run size search, a few push sizes. Real searchers may have cheaper routes (for example fee discounts, other venues to hedge on, or private order flow) and strategies we did not try.
- **No other traders and no latency.** The VM runs only the victim's and the attacker's transactions. Holding a position is free, nothing moves the price between slots, and every transaction lands exactly when the test says. On mainnet a push that is held is exposed to other traders, and the device, the relayer and the attacker race each other.
- **A local VM is not mainnet.** The programs are real but the state is one snapshot of one curve and one pool per venue, two victim sizes, and one inventory size. Fees depend on the venue's fee tiers at the market cap of these two tokens.
- **The device is a port.** `attack_support::decide` re-implements `decideLevel` in Rust; the raise latency (one slot) and the record landing in the signing slot are our choices.
- **The SOL price is assumed.** The market-cap tier of the plain buy depends on it; for the pool token both possible tiers are shown.
- **Most numbers are realised attacker profit or realised victim loss in the simulation.** None of them is a bound on what any attacker could take.

## Rerunning

```
# from the repository root
cargo +stable test -p rung --test attacks -- --nocapture
node scripts/collect-attacks.mjs          # target/attacks/*.jsonl -> docs/attacks/results.json, and a compact view
node scripts/collect-attacks.mjs --doc    # rewrites the tables of this file from the results
```

The tests need the git-ignored fixtures in `programs/rung/tests/fixtures/` (`scripts/fetch-pump-fixtures.mjs`, `scripts/fetch-pumpswap-fixtures.mjs`); without them every test skips with a notice. They assert only the safety facts that must hold: the victim never receives fewer tokens than its cap or limit allows and never fewer than the program's own limit for the level it filled at; a record from the buy's own slot is never used; a held buy's limit does not widen; a cancelled buy never fills and its record cannot be closed while the buy is valid; a blocked pool buy moves nothing but its fee. The numbers themselves are reported, not asserted. The run takes about six minutes.
