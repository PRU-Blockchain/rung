<p align="center"><img src="web/public/rung-icon.png" width="84" alt="Rung icon: a ladder"></p>

# Rung Auto: stop guessing slippage. Three tries measured from each token's own trades

**Rung Auto is a new mode for Rung, the on-chain buy ladder for people who buy pump.fun tokens on Solana: it sets three slippage levels from each token's own recent trades (CoinGecko onchain data), and you sign one transaction, straight from your wallet.**

When you buy a new token you pick a number. Too tight: the buy fails. Too wide: a bot can take the difference. A ladder replaces that one number with three levels tried in order: the tightest first, the next one only if the price has moved, and never past the max slippage you signed.

Why it matters: [Bitquery counted](https://bitquery.io/investigations/solana-sandwich-attacks) 6,850,144 sandwiches on Solana between 30 Oct 2025 and 7 Oct 2026 ($29.7M gross), 96% of them on pump.fun curves and PumpSwap. In the mainnet blocks we decoded, 2 out of 3 manual buys set more than 5× the slippage they needed (median typed 20%, needed 1.1%; 4,955 buys) and 1 in 4 had no slippage limit at all ([docs/NUMBERS.md](docs/NUMBERS.md)).

- **125,609 real buys** of pump.fun tokens replayed (three windows, 20–22 Nov 2026).
- **About 6 times less room for sandwich bots:** about 1,240 SOL against 7,704 SOL for GMGN's Auto (16%); at least 3 times less in every test window, whichever window the rule was fitted on (10–29%). "Room" is the most a sandwich bot could have taken: an upper limit, not money taken. "GMGN's Auto" is the slippage GMGN's buy panel sets from its market-cap table, used in one try.
- **Fill rate level with GMGN's Auto:** 99.02% against 99.04% (99.024 and 99.037 before rounding). When approving in the wallet takes about 4.3 seconds (20 slots) the price moves meanwhile, and Rung Auto fills more: 98.40% against 97.78%.
- **It held on fresh data:** the rules were fitted on November. On a fresh 8 Dec window rebuilt from CoinGecko data, Rung Auto filled 0.28 percentage points more buys than GMGN's Auto, with 21% of its room (November: 16%).
- **Live on Solana mainnet:** the same flow has made twenty-three buys on twelve tokens, signed in Phantom and in Solflare, and three cancels. **Attacked with seven strategies** against the real pump.fun and PumpSwap programs: a large buy hit by a classic sandwich overpaid 0.99% with the ladder and 10–13% with a flat 30%.

| | Fill rate: approved at once / after about 4.3 s in the wallet | Room for sandwich bots in SOL: approved at once / after about 4.3 s (share of GMGN's) | Built |
|---|---|---|---|
| The market: GMGN's Auto (market-cap table, one try) | 99.04% / 97.78% | 7,704 / 7,450 (100%) | competitor |
| Rung before 1 Dec: fixed ladder 10-20-30, uses no data | 99.14% / 98.58% | 2,964 / 2,984 (38% / 40%) | Rung, before 1 Dec |
| **Rung Auto: ladder measured from each token's own trades** | **99.02% / 98.40%** | **about 1,240 / 1,240 (16% / 17%)** | **built during Long Tail, from 1 Dec** |

A ladder instead of one try already removes about 60% of the room for bots. Measuring each token, the part built from 1 Dec, removes more than half of what the fixed ladder still leaves (2,964 → about 1,240 SOL) with the fill rate within 0.2 percentage points: about a sixth of what GMGN's table leaves open. No per-token tuning: one rule, fixed once on November data, measures each token's own trades. When the approval takes about 4.3 seconds, Rung Auto fills more than GMGN's Auto: +0.62 percentage points over all three windows, +0.24 to +0.98 for each pair of windows.
<sub>All three windows together (125,609 real buys, 20–22 Nov 2026). Every figure with its result file: [measure/auto/RESULTS.md](measure/auto/RESULTS.md).</sub>

<p><img src="docs/shots/web-replay-result.png" width="900" alt="The replay page on rungbot.xyz/replay: the last 50 real buys of one PumpSwap pool token re-checked under two rules; Rung Auto filled 50 of 50 and left a sandwich bot at most 0.3947 SOL; one try at the market-cap table's slippage filled 50 of 50 and left at most 7.547 SOL"></p>
<sub>The replay page on 11 Dec 2026, mainnet, one PumpSwap pool token, trade data by CoinGecko API: of its last 50 real buys, Rung Auto filled 50 of 50 and left a sandwich bot at most 0.3947 SOL; one try at the market-cap table's slippage filled 50 of 50 and left at most 7.547 SOL.</sub>

**Try it, no wallet needed:**

1. [rungbot.xyz/demo](https://rungbot.xyz/demo) plays a real mainnet buy in the buy card, step by step, and ends on its receipt with the transaction link.
2. [rungbot.xyz/replay](https://rungbot.xyz/replay): paste any pump.fun token address and see its ladder and its last buys re-checked under two rules. If the token has not traded in the last hour, the page suggests one that is trading now.
3. [rungbot.xyz](https://rungbot.xyz), **Try the demo**: one click fills in a token that is trading now and shows its measured ladder; change the token or the amount and press Buy (demo). The result is worked out from three live mainnet price reads, the way the program compares them. Nothing is sent.

**With a wallet (Phantom or Solflare):** connect, press Buy and approve one transaction in your wallet within about 30 seconds. Free during the hackathon. *Data by CoinGecko API.*

<p align="center">
  <img src="docs/shots/web-home-ladder.png" width="420" alt="The buy card on rungbot.xyz with a measured ladder loaded: Level 1 0.5%, Level 2 0.5%, Level 3 2.63%; at least 128.75 tokens for 0.01 SOL; Max slippage Auto 15%; 600 trades used, the newest 25 s old; Data by CoinGecko API">
</p>
<sub>The buy card on rungbot.xyz, 11 Dec 2026, mainnet: token address, amount, one button; the ladder is shown before a wallet is connected. Level 1 0.5%, Level 2 0.5% (both at the 0.5% floor), Level 3 2.63%, each counted from the live price at the moment the buy goes out; max slippage Auto 15%, counted from the price you see, so no level can take you past it; at least 128.75 tokens for 0.01 SOL; 600 trades used, the newest 25 s old.</sub>

<p align="center">
  <img src="docs/shots/web-receipt-mainnet.png" width="420" alt="The receipt of a real mainnet buy on rungbot.xyz: Bought on level 1; filled on level 1 (up to 0.5%); tokens received 729.82; against the price you saw: the same price; spent on the token 0.01 SOL; Jito tip 0.000001 SOL; network fees and new account rent 0.00079835 SOL; paid in total 0.01079935 SOL; transaction link to the explorer">
</p>
<sub>The receipt of a real buy on rungbot.xyz, 11 Dec 2026, mainnet, signed in Solflare: filled on level 1 (up to 0.5%) four slots after the reference record, 729.82 tokens at exactly the price shown before signing, 0.01079935 SOL paid in total, the new token account's rent included. <a href="https://explorer.solana.com/tx/49JpNwMJfzxZQSBncAmz98JWWFxnRrRGEQ6qFuZA7vbxawK4u6xntLw893C68hBAxhHYWcvLiNhbSd7aJAVKL375">Transaction</a>.</sub>

**Built during Long Tail.** Everything named Rung Auto on this page was built between 1 and 15 Dec 2026: the measured ladder, the one-signature buy with nothing deposited, the ladder and replay service on CoinGecko data, and the website's buy card and replay page. Each part with its code, tests, mainnet transaction and commits: [Built from 1 Dec onwards](#built-from-1-dec-onwards).

| | |
|---|---|
| Live (buy) | [rungbot.xyz](https://rungbot.xyz): opens on the buy card; the same card at [rungbot.xyz/buy](https://rungbot.xyz/buy) |
| Demo, no wallet | [rungbot.xyz/demo](https://rungbot.xyz/demo): a real mainnet buy replayed in the buy card |
| Replay, no wallet | [rungbot.xyz/replay](https://rungbot.xyz/replay) |
| Program ID (mainnet) | [`Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio`](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio) |
| CoinGecko endpoints used | pool trades by range (`/onchain/networks/solana/pools/{address}/trades/range`), recent pool trades, megafilter, new pools, pool details and the WebSocket trade stream ([what each one feeds, with the code](#how-coingecko-api-is-used)) |
| On X | [@rung_sol](https://x.com/rung_sol) |
| Event and license | Long Tail, a Solana hackathon by CoinGecko API & Superteam, 1–15 Dec 2026, Trading track · [MIT](LICENSE) |

Rung placed 2nd overall at the Dev3pack Global Hackathon (Nov 27–29, 2026), out of 551 projects from 73 countries, and 2nd in the Türkiye track ([results](https://app.dev3pack.xyz/hackathon/projects)). Rung Auto is what we built from 1 Dec.

## How CoinGecko API is used

| CoinGecko onchain endpoint | What it feeds | Code |
|---|---|---|
| `/networks/solana/pools/{address}/trades/range` (pool trades by range) | **In the product, on every ladder:** the token's latest trades (up to 600 per refresh; the rule weighs the latest buys, up to 100 per level) set the three levels on the buy card and on the replay page. In the measurements: the trade lists of the November windows and of the 8 Dec window | [`coingecko.ts`](service/src/ladder/coingecko.ts); [`collect.mjs`](measure/coingecko/collect.mjs), [`live-window.mjs`](measure/coingecko/live-window.mjs) |
| `/pools/megafilter` (networks=solana, dexes=pump-fun,pumpswap) | **In the product:** when a token has not traded in the last hour, the replay page suggests a pump.fun token that is trading now: the busiest steady one on CoinGecko's 5-minute trending page (price within 5% over 5 minutes, at least $50,000 of liquidity; one call, kept 60 s). The site's demo starts with the same token. In the measurements: finding the curves and pools that trade during a window; picking active pools for the delay measurement | [`coingecko.ts`](service/src/ladder/coingecko.ts); [`live-window.mjs`](measure/coingecko/live-window.mjs), [`live-lag.mjs`](measure/coingecko/live-lag.mjs) |
| `/networks/solana/new_pools` (new pools) | Pools created during the window | [`live-window.mjs`](measure/coingecko/live-window.mjs) |
| `/networks/solana/pools/{address}/trades` (recent pool trades) | The delay measurement: the list ran a median 11 s behind the chain in a 30-minute run | [`live-lag.mjs`](measure/coingecko/live-lag.mjs) |
| `/networks/solana/pools/multi/{addresses}` (pool details) | Pool attributes (creation time, composition and others) of the window's venues | [`collect.mjs`](measure/coingecko/collect.mjs), [`live-window.mjs`](measure/coingecko/live-window.mjs) |
| `wss://stream.coingecko.com/v1` (WebSocket, OnchainTrade channel) | The delay measurement on the stream: a median 5.2 s behind the chain over 24,484 trades in the same 30-minute run | [`live-lag.mjs`](measure/coingecko/live-lag.mjs) |

The key is sent only in the `x-cg-pro-api-key` request header, and the service keeps a call budget: at most one call per token per 15 s and at most 30 calls a minute across all tokens ([budget controls](service/README.md#coingecko-budget-controls)).

- **Every ladder is measured from CoinGecko's latest trades of that token.** Each time a token address is pasted, the ladder service reads the token's latest trades from CoinGecko's onchain API and the live price from Solana, and sets the three levels from what recent buys of that token actually needed. Without CoinGecko's trade history there is no measured ladder.
- **The result was rebuilt from CoinGecko data, and it held.** We replayed three November windows and one December window against the market-cap slippage table. With no approval delay, Rung Auto fills within 0.3 percentage points of the table; with a 20-slot delay (about 4.3 s), 0.6–1.0 percentage points more. Its room is 16–22% of the table's. Curves come from CoinGecko trade rows alone; pools need CoinGecko rows and pool balances, one on-chain constant per pool and Pump's public fee table.
- **The starting table the product ships with is built from CoinGecko data.** When a token has fewer than 8 effective recent buys, a pooled starting table is mixed in with a small weight. That table is built from the CoinGecko trade rows of our 22 Nov window. On the fresh 8 Dec window (23,976 buys) it fills exactly the same buys as the table built from decoded blocks, with the same room for bots (ratio 0.214 against 0.217; measured with a flat 50% max slippage). It is in play for 10–12% of buys.
- **What CoinGecko caught that we missed.** CoinGecko listed 99.3–99.8% of the chain's trades, and it correctly listed PumpSwap `multi_hop_swap` trades that our own chain decoder did not recognise.
- **Replay page.** Any pump.fun token's last buys (the last 15 minutes, then the last hour), from CoinGecko pool trades, re-checked under Rung Auto and under GMGN's table. A token that has not traded gets a suggestion from CoinGecko's megafilter: one that is trading now. No wallet and no key needed.
- **Usage and key handling.** About 12,100 credits (2.4% of the quota) used for all measurements. The key lives on the server and is sent in a request header, never in a URL; the repository has only `.env.example`. "Data by CoinGecko API" appears wherever the data is shown.

<details>
<summary><b>Which number comes from where</b> (every figure on the site and in this README, with its source)</summary>

| Number | How it is built | Source |
|---|---|---|
| The three levels you see before you sign | the token's recent trades from CoinGecko's onchain API (`trades/range`); live price read from Solana | CoinGecko (trade history, live); Solana (live price) |
| Replay page | CoinGecko pool trades, re-checked under two rules; for pools the pool constant is read from Solana | CoinGecko; Solana (pool constant) |
| Starting table for tokens with few recent buys | built from the CoinGecko trade rows of the 22 Nov window (curves from rows alone; pools also need pool balances, one on-chain constant per pool and Pump's public fee table) | CoinGecko (historical rows); Solana (one constant per pool) |
| November, rebuilt from CoinGecko data | CoinGecko `trades/range` rows; for pools also pool balances from Solana vaults, one on-chain constant per pool and Pump's public fee table | CoinGecko (historical trade rows); Solana (pool balances and constant) |
| 8 Dec window (about 24,000 buys) | CoinGecko megafilter + new pools + `trades/range` rows and CoinGecko pool composition; for pools also one on-chain constant per pool and Pump's public fee table | CoinGecko (historical); Solana (one constant per pool) |
| Trade-list lag (median 11.1 s) | our 30-minute measurement, 13 pools | CoinGecko (measured on its trade list) |
| Young-curve check (first 600 s) | read from the chain | Solana |
| The 1.25% size note | reserve + formula (bot profit ≈ τ·a·(1 + a/S)); on the live site the reserve is read from Solana; on the replay page the pool constant is read from Solana too | Solana |
| November, Solana blocks (125,609 buys) | Solana blocks of 20–22 Nov 2026, decoded by us | Solana (decoded by us) |
| GMGN's table | 20 readings of GMGN's buy panel, 5 Dec 2026 | GMGN |
| Sandwich counts (6,850,144; $29.7M) | Bitquery's count | Bitquery |

</details>

## Built from 1 Dec onwards

Built during Long Tail, between 1 and 15 Dec 2026. Each row: what was built, where the code is, the tests, a mainnet transaction and the commits.

| What was built | Code | Tests | On mainnet | Commits |
|---|---|---|---|---|
| `buy_direct`: the buyer signs one transaction in which they are the buyer; the three levels and the max slippage are inside it. No vault, no approval; max slippage up to 100% (Rung suggests 15% to 50%); no amount limit in the program (the hosted site buys up to 10 SOL per buy); a fee field set to 0 | [`direct.rs`](programs/rung/src/instructions/direct.rs) | [`direct_buy.rs`](programs/rung/tests/direct_buy.rs), [`direct_pool.rs`](programs/rung/tests/direct_pool.rs), [`direct_venues.rs`](programs/rung/tests/direct_venues.rs) | [9 Dec 2026 buy](https://explorer.solana.com/tx/2LnC6GvEeWdRprqAukk6nvA6eQ7QMEpp32S8iWR8B8AXD3abKE4xCQ6wRAi2TuQaG5uBfFxF2ErgUFzfNiLTmQ3r) | [`2725fb1`](https://github.com/PRU-Blockchain/rung/commit/2725fb16995b1de6dab2e895de87ca12448cbc39), [`4b8031f`](https://github.com/PRU-Blockchain/rung/commit/4b8031fab0bc361b495139008b51c6a52eecd762) |
| `record_reference`: the program reads the reserves itself | [`direct.rs`](programs/rung/src/instructions/direct.rs) | [`direct_record.rs`](programs/rung/tests/direct_record.rs) | [11 Dec 2026, a record written at level 255 (cancelled)](https://explorer.solana.com/tx/48rygXMCnrD8GEozdtESZ1qs5EJD1T6mUBfwDuq4zCQFTv6EKtAruXrHB5zqSFB49vJ2Yh3nmiy9purRNjCq8dus) | [`2725fb1`](https://github.com/PRU-Blockchain/rung/commit/2725fb16995b1de6dab2e895de87ca12448cbc39), [`4b8031f`](https://github.com/PRU-Blockchain/rung/commit/4b8031fab0bc361b495139008b51c6a52eecd762) |
| `set_level`, `close_reference`: the level only goes up; level 255 cancels the buy; the record closes after its lifetime | [`direct.rs`](programs/rung/src/instructions/direct.rs) | [`direct_record.rs`](programs/rung/tests/direct_record.rs) | [10 Dec 2026, filled at the raised level](https://explorer.solana.com/tx/662MWR9mfoaDks2dxWUL1acUYHyombVweY2FUiAsHVu4z1vAwW8idYF97txC7v67SMyoqZewgooQrZ6ZXQS7rVfU); [11 Dec 2026, cancelled while the buy was waiting](https://explorer.solana.com/tx/4XRkvGYTPerHaQf5hhcDYGgV7XyhQaBCse7oGxeuRG9z4iU44Qu8B2rFPosCDGqEJGSFQeLfRyFQcMhFGjkhs28Y) | [`2725fb1`](https://github.com/PRU-Blockchain/rung/commit/2725fb16995b1de6dab2e895de87ca12448cbc39), [`4b8031f`](https://github.com/PRU-Blockchain/rung/commit/4b8031fab0bc361b495139008b51c6a52eecd762) |
| The Auto rule: no mode to pick; a fixed wide ladder for a curve's first 600 s, which the buyer can edit there, a ladder measured from the token's own trades for the rest, last level 1.5 × measured | [`service/src/rule/`](service/src/rule/) | [`service/test/rule/`](service/test/rule/) | [10 Dec 2026, live site, a ladder measured from the token's last 600 trades on CoinGecko](https://explorer.solana.com/tx/4rKx2MeZRuw7qbAxY3FfAD4aK9W6AaZ955BFEAAexWtjeftJHNewm9C5wj2QvBh75NpHwY9tHN5CsCrgwdCkcBCQ) | [`bc99fa1`](https://github.com/PRU-Blockchain/rung/commit/bc99fa195c8487378f4726669be7cee3762ea550) |
| The ladder service on CoinGecko's recent trades; November and December results rebuilt from CoinGecko data; the product's starting table built from CoinGecko trade data | [`service/src/ladder/`](service/src/ladder/) | [`service/test/ladder/`](service/test/ladder/), [`ladder-routes.test.mjs`](service/test/ladder-routes.test.mjs) | [11 Dec 2026, live site, a PumpSwap pool token](https://explorer.solana.com/tx/SiPe8UqQ8CHmuYPkE6S8b9phuFKgtoirMuShUVKZrGKYqbawBW4af6881E8Je1NnLTZypexR5FhV4fCjoQQBy6i) | [`bc99fa1`](https://github.com/PRU-Blockchain/rung/commit/bc99fa195c8487378f4726669be7cee3762ea550), [`18ee715`](https://github.com/PRU-Blockchain/rung/commit/18ee7159cce66d73b0f2db79a41f2e7f5ded7efe), [`9d3c98a`](https://github.com/PRU-Blockchain/rung/commit/9d3c98a) |
| The relayer, the one-time device key for the reference record and the level, and the same signed transaction resent as a Jito bundle | [`cosign-rules.ts`](service/src/cosign-rules.ts), [`mainnet.ts`](service/src/mainnet.ts), [`client/src/web/`](client/src/web/) | [`cosign-rules.test.mjs`](service/test/cosign-rules.test.mjs), [`mainnet-rules.test.mjs`](service/test/mainnet-rules.test.mjs), [`directSender.test.ts`](client/test/directSender.test.ts) | [11 Dec 2026, live site, a pump.fun bonding-curve token](https://explorer.solana.com/tx/5K39G5131wepJwSXjtfrftmNsaZGpF1FCKz28j37b8Af48KLSuB2MwDp13krqNKCKcWd5SrpUUDY2tTrYUSmESDg) | [`c10f839`](https://github.com/PRU-Blockchain/rung/commit/c10f839dd1b3c32165110c66112686b2bf60f344), [`17e485b`](https://github.com/PRU-Blockchain/rung/commit/17e485bf4cfe042c15e5794c329bb438642d6780), [`78a08ae`](https://github.com/PRU-Blockchain/rung/commit/78a08ae834e4b1a07e60b9210c0a2b7b6816c4fb), [`9213b5a`](https://github.com/PRU-Blockchain/rung/commit/9213b5a61831e6a9f5f71de32526f1562c7de690) |
| The website: wallet connect, the buy card (the site opens on it since 11 Dec 2026) and the replay page, which needs no wallet | [`web/app/buy/`](web/app/buy/), [`web/app/replay/`](web/app/replay/), [`replay.ts`](service/src/ladder/replay.ts) | [`app-logic.test.ts`](web/lib/app-logic.test.ts), [`replay.test.ts`](service/test/ladder/replay.test.ts) | [11 Dec 2026, live site, max slippage 0.01%](https://explorer.solana.com/tx/3Xc9JTc4Eh15kfsP6rLsVeqzA6zLeqZquRoUT3ULkhbRQgPxvh9wT8x7geLpqfn4bASHLH7F5ocrxPshKzZUZNme); [rungbot.xyz/replay](https://rungbot.xyz/replay) | [`dfc14ef`](https://github.com/PRU-Blockchain/rung/commit/dfc14ef0c044f955a31d095f82749fa05b98bf55), [`8e1a901`](https://github.com/PRU-Blockchain/rung/commit/8e1a9014411fc05ca87accc386d63be1932342c3), [`41025ef`](https://github.com/PRU-Blockchain/rung/commit/41025efd890c48bb2baa55f6d680119e7348018f) |
| Independent read-only reviews of the new code, with the issues they found fixed, and attack tests against our own orders | [`docs/ATTACKS.md`](docs/ATTACKS.md) | [`attacks.rs`](programs/rung/tests/attacks.rs) | | [`4b8031f`](https://github.com/PRU-Blockchain/rung/commit/4b8031fab0bc361b495139008b51c6a52eecd762), [`bf97373`](https://github.com/PRU-Blockchain/rung/commit/bf973732538d1ee7ffbaa916281ceb5753208476) |

## Measured on 125,609 real buys

| Data | Buys | Rung Auto's fill rate minus GMGN Auto's (percentage points) | The most sandwich bots could have taken (share of GMGN's) |
|---|---|---|---|
| November, Solana blocks decoded by us | 125,609 | −0.28 to +0.38 across the six train→test pairs of windows; −0.01 together | 10–29% across the pairs; 16% together |
| November, same three windows rebuilt from CoinGecko data | three windows | −0.10 | 16% |
| 8 Dec, fresh window, rebuilt from CoinGecko data (rules fitted on November) | about 24,000 | +0.28 | 21% |

The November rebuild from CoinGecko data, side by side with our own decoded blocks run through the same script (the product's rule library with its fixed percentiles; the venues CoinGecko lists), three windows together:

| November, all three windows | Fill difference vs. GMGN's table (percentage points) | Room ratio (share of GMGN's) |
|---|---|---|
| Rebuilt from CoinGecko data | −0.10 | 0.162 |
| Decoded Solana blocks, same script | 0.00 | 0.166 |

Across the twelve cells we compared, the two replays are at most 0.13 percentage points and 0.011 in ratio apart.

### How it was measured

- 125,609 real buys of pump.fun tokens in three windows of about 12.8 minutes, 20–22 Nov 2026. Buys made by pump.fun's own automated agent on "mayhem mode" tokens were removed (16,045 of 141,654).
- Rule settings were chosen on one day and tested on the other two: 6 of 6 tests passed. The six tests are the six train→test pairs of windows; a test passes when Rung Auto's fill is at most 1 percentage point below GMGN's Auto and the upper end of the 95% interval of the room share stays below 0.5. The percentiles were chosen on the training window; with the product's fixed values 0.85 / 0.95 / 0.995 (the product's rule library, same windows) the result was 0.00 percentage points and 0.166 of GMGN's room.
- Max slippage as the product suggests it: 50% in a curve's first 600 s, otherwise twice the last level, at least 15% and at most 30%. Last level 1.5 × the measured value.
- GMGN's table: 20 readings of GMGN's buy panel, 5 Dec 2026 ([the readings](measure/auto/gmgn-readings.md)).
- Result files, the scripts that wrote them and a table that maps every figure to its file: [measure/auto/](measure/auto/).
- The same three windows were rebuilt from CoinGecko data: curves from CoinGecko trade rows alone; pools from CoinGecko rows and pool balances, one on-chain constant per pool and Pump's public fee table. Mayhem pools are excluded. CoinGecko listed 99.3–99.8% of the chain's trades.
- A fresh 8 Dec window (about 24,000 buys), rebuilt from CoinGecko data, was replayed with the rules fitted on November.
- The live CoinGecko trade list ran a median 11.1 s behind the block time (30 minutes, 13 active pools). Replaying November with the rule's inputs delayed by 5, 11 and 35 s moved the fill by at most 0.3 percentage points.

## How Solana is used

- **The Rung program**, [`Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio`](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio), buys on pump.fun bonding curves and PumpSwap pools by CPI.
- **Upgrade at the same address:** `record_reference`, `set_level`, `close_reference`, `buy_direct`. Deployed to mainnet on 9 Dec 2026 at 19:42 UTC (slot 479,517,999); same address, same upgrade authority. The program on chain is byte for byte the tested build: 319,088 bytes, SBPF v3, sha256 `fb528ed72287f7a8eb0fc18ff1c9c35ad6c7fc628d6dda70bb45e42dec7a721b`. A fresh clone gives the same hash with `cargo build-sbf --arch v3 --tools-version v1.58`.
- **Transaction size** measured on mainnet: 1,209 bytes for the PumpSwap pool buys (10 and 11 Dec) and 1,035 bytes for the curve buys, against the 1,232-byte limit.
- **Raising the level** is shown on devnet, in mainnet-fork runs and on mainnet (10 Dec 2026). **Cancel** was shown on mainnet on 11 Dec 2026, both paths: before the wallet approved and while the buy was waiting.

**Check it in two minutes**

1. **Watch a real buy and replay a token, no wallet.** [rungbot.xyz/demo](https://rungbot.xyz/demo) plays a real mainnet buy in the buy card. On [rungbot.xyz/replay](https://rungbot.xyz/replay) paste a pump.fun token address: you see its ladder and its last buys re-checked under two rules.
2. **See a level raised on mainnet.** On 10 Dec 2026 the reference record was written at slot 479,714,393, the device raised the level, and the buy filled at the second level (3%) at slot 479,714,443: [transaction](https://explorer.solana.com/tx/662MWR9mfoaDks2dxWUL1acUYHyombVweY2FUiAsHVu4z1vAwW8idYF97txC7v67SMyoqZewgooQrZ6ZXQS7rVfU).
3. **Buy with 0.01 SOL.** Open [rungbot.xyz](https://rungbot.xyz), paste a token, connect a wallet and approve in your wallet within about 30 seconds. Free during the hackathon.

**Mainnet buys with the new flow: twenty-three buys on twelve tokens, all 0.01 SOL, and three cancels**

| What | Wallet | Result | Transaction |
|---|---|---|---|
| 9 Dec 2026, from a local build of the site: one signature, no vault, no approval; a PumpSwap pool | Phantom | Filled at the first level | [transaction](https://explorer.solana.com/tx/2LnC6GvEeWdRprqAukk6nvA6eQ7QMEpp32S8iWR8B8AXD3abKE4xCQ6wRAi2TuQaG5uBfFxF2ErgUFzfNiLTmQ3r) |
| 10 Dec 2026: levels set by hand to 0.01% / 3% / 6% so that the second level was needed | Phantom | Reference record at slot 479,714,393; the device raised the level; filled at the second level (3%) at slot 479,714,443, 1.17% below the quoted amount | [transaction](https://explorer.solana.com/tx/662MWR9mfoaDks2dxWUL1acUYHyombVweY2FUiAsHVu4z1vAwW8idYF97txC7v67SMyoqZewgooQrZ6ZXQS7rVfU) |
| 10 Dec 2026: a PumpSwap pool | Solflare | Filled at the first level (1.64%) four slots after its reference record was written, with exactly the quoted tokens. Solflare raised the priority fee and added no instruction | [transaction](https://explorer.solana.com/tx/2PPuHFSxw64SeRCc9nJJakUkJdzFkFTBCrJw6U5fULJ8YtLmHHUk43HPxZLoXiNMWWjF24NwmPKJXd1uWdxtDXpw) |
| 10 Dec 2026, from the live site: two buys of a PumpSwap pool token | Solflare | Each filled at the first level (0.5%) of a ladder measured from that token's last 600 trades on CoinGecko, four and five slots after the reference record | [transaction](https://explorer.solana.com/tx/4rKx2MeZRuw7qbAxY3FfAD4aK9W6AaZ955BFEAAexWtjeftJHNewm9C5wj2QvBh75NpHwY9tHN5CsCrgwdCkcBCQ), [transaction](https://explorer.solana.com/tx/4AvQr3nWAJD3oyS89Ws43cVjiwBPgMEPS5HS8VATn2q36L4mqyabms2VJPxx3fXq5uYkZgizr4QkQNKhgPyt5het) |
| 11 Dec 2026, from the live site: PumpSwap pool token `CSocnzcRpgSCr1naKcNTieWZUxb6rABe45j844m7pump` | Phantom (browser extension) | Filled at the first level, no level raise: reference record at slot 480,208,990, filled 4 slots later (slot 480,208,994) | [transaction](https://explorer.solana.com/tx/SiPe8UqQ8CHmuYPkE6S8b9phuFKgtoirMuShUVKZrGKYqbawBW4af6881E8Je1NnLTZypexR5FhV4fCjoQQBy6i) |
| 11 Dec 2026, from the live site: pump.fun bonding-curve token `6tq4xBeMBffpNtxVwG9wjDixDpaxuaPQ3yZFtdpHpump` | Phantom (browser extension) | Filled at the first level, no level raise: record at slot 480,210,618, filled 10 slots later (slot 480,210,628) | [transaction](https://explorer.solana.com/tx/5K39G5131wepJwSXjtfrftmNsaZGpF1FCKz28j37b8Af48KLSuB2MwDp13krqNKCKcWd5SrpUUDY2tTrYUSmESDg) |
| 11 Dec 2026, from a local build of the site: the same curve token | Phantom (browser extension) | Filled at the first level, no level raise: record at slot 480,214,296, filled 3 slots later (slot 480,214,299) | [transaction](https://explorer.solana.com/tx/wgsSpjaRV6DtPB6dxc8yBnBDsUVzpsJFpbT2pzbcuieHkqPWb9yU69pXMfaxSnKkLQRvz6hQM2xaAf7zDVoXBqj) |
| 11 Dec 2026, from the live site: PumpSwap pool token `NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump`, max slippage set by hand to 0.01% | Phantom (browser extension) | Filled at the first level, no level raise: record at slot 480,259,316, filled 13 slots later (slot 480,259,329) | [transaction](https://explorer.solana.com/tx/3Xc9JTc4Eh15kfsP6rLsVeqzA6zLeqZquRoUT3ULkhbRQgPxvh9wT8x7geLpqfn4bASHLH7F5ocrxPshKzZUZNme) |
| 11 Dec 2026, from the live site: the same `NV2RYH…` token, max slippage Auto 15% | Solflare | Filled at the first level (0.5%): record at slot 480,274,254, filled 11 slots later (slot 480,274,265) | [transaction](https://explorer.solana.com/tx/4q3MvoKnoBDCFoPA5ZDnSpsstiPiKTyHtdEDqTsXkAj2cBJCrWXHk5KDGEJHYnMd2ptUejVd5Zgne15J42Na5Jqp) |
| 11 Dec 2026, from the live site: the same token again | Solflare | The buy landed in the same slot as its reference record (slot 480,274,388). A record is not usable in its own slot, so the program applied the first level (0.5%) to the price signed; filled with 158.40 tokens against 158.29 quoted | [transaction](https://explorer.solana.com/tx/mbeTtvurgga7amWbnaTWg9vtPiEyjTodYPVjpFrmCFjHr195R7ip2pUhYdzL5kENWjDwCSwmbfKW8fjoytGgxVA) |
| 11 Dec 2026, from the live site: PumpSwap pool token `CSocnz…` (the receipt shown above) | Solflare | Filled at the first level (0.5%) with exactly the quoted tokens: record at slot 480,279,288, filled 4 slots later (slot 480,279,292) | [transaction](https://explorer.solana.com/tx/49JpNwMJfzxZQSBncAmz98JWWFxnRrRGEQ6qFuZA7vbxawK4u6xntLw893C68hBAxhHYWcvLiNhbSd7aJAVKL375) |
| 11 Dec 2026, from a local build of the site with the buy loop that reads less and paces its turns: the same `NV2RYH…` token | Solflare | Filled at the first level (0.5%) one slot after its reference record: record at slot 480,312,996, filled at slot 480,312,997, with 146.01 tokens against 145.98 quoted | [transaction](https://explorer.solana.com/tx/pFsYaDP5xybhxEkuUYZagGsafnb9uacxK4eVm4hRLGcfcs76prvXiM2HDMEjTCcWN1dDoPA5yRuSXVkbwqukpJN) |
| 11 Dec 2026, from the live site with the same buy loop: six buys on five tokens in 22 minutes, two fast-moving pools (`foKRVp…`, `9ZE8uW…`) and three steady ones (`DXdzFa…` twice in a row, `9Pq7aL…`, `NV2RYH…`) | Solflare | All six filled at the first level (0.5% to 0.81%), 3 to 15 slots after the reference record (3, 3, 3 and 5 slots on the steady pools) | [transaction](https://explorer.solana.com/tx/4Gh4ABLpYb8YWLkofBZtFf8Pr2KcRkr1xomB7preD5PGYiRRCH8BCJ9N6WQ3cgXjKyit9gjEMb38syuAiQhuZKTb), [transaction](https://explorer.solana.com/tx/4nrma37cRjSvzQvvv3BsTskvd7Sog5w3Kk9CjBpmdSvrNFxgtBNcgCwNmxz3WXaESbZSz3pSD53bEoZtsuGp2CXy), [transaction](https://explorer.solana.com/tx/frA6nqZncpGh58Dca5cAhURFTAgyHMvyXVHtw5MTbLVZDyTXpFoRJQzXwMKTY1hkS5KkdGhdo6mT9zEPXDi6Dv6), [transaction](https://explorer.solana.com/tx/52ZNWxgvvDRo5GchDoBxggCgkx4rvvhBsWMPtQCvEzaYVRaMhVQSiPG3tMs2yreHXCqwLB9vekg9f2xC6VNA2tC6), [transaction](https://explorer.solana.com/tx/4earq2AVpTQaDeyY4fccnPSFZJAZrBC4VsRMAoCkvBdeHVAneSU3GqasJt4sdWRshGtGWRtS9DJJg1rUdPHuMheY), [transaction](https://explorer.solana.com/tx/5EiwnYxaunxWS4urp6gcBTicu3DjdB8ffPNgTSQLdgtN3FCxu13s6GqY2X84hvq2art6K8HXxoGRXCQeGx8Pka3r) |
| 11 Dec 2026, from a local build of the site after the review fixes: a PumpSwap pool token (`NV2RYH…`) and a bonding-curve token (`H4XCBi…`) | Solflare | Both filled at the first level. Pool token (0.5%): record at slot 480,339,192, filled 9 slots later (slot 480,339,201), 184.80 tokens. Curve token (15%): record at slot 480,339,376, filled 6 slots later (slot 480,339,382), 297,820.77 tokens; the curve buy carried Solflare's two Lighthouse assertions and filled with them | [pool transaction](https://explorer.solana.com/tx/2KaUQTLtRdaatrCdbus3krwCHqZrTTRn7i3MU93uDgxjS1swNcRspSLkcBv5MZgD2XheuYdc9qFHPCnj6obWBYzT), [curve transaction](https://explorer.solana.com/tx/3Dzen6ayRHSJzHLrwb9kiMUz4NugD3xG4wEoVw28xwijbvsuJdLTMUbNJVAda9Yx51c4T5LxJTDykywdugDWv9W6) |
| 12 Dec 2026, from a local build of the site with read timeouts, the reference-record retry and hand-typed levels: a PumpSwap pool token (`NV2RYH…`) and a bonding-curve token under 10 minutes old (`JDcesV…`) bought with levels typed by hand | Solflare | Both filled at the first level. Pool token (0.5%): record at slot 480,522,408, filled 2 slots later (slot 480,522,410), 215.79 tokens. Curve token: the signed buy carried the typed levels 5% / 10% / 20% (max slippage 50%) and filled at the first level (5%): record at slot 480,522,752, filled 3 slots later (slot 480,522,755), 276,122.32 tokens; it carried Solflare's two Lighthouse assertions and filled with them | [pool transaction](https://explorer.solana.com/tx/2xWixUfVX6AwjGM4h3WQVzXNr72tpcEmDg2tYjyCddYLwT7HthaJ7nawr2fmn9LcjcCVB6ysSpdeqHm1XhBuSCY7), [curve transaction](https://explorer.solana.com/tx/43nfx1MMPiUCrNVZ273pBX44WV4hh4dQ6q8qjp6pgZQhQhWqnK9c59QvpawWmo4opF1BCMiyTfMZtxEzPWCRuiGY) |
| 11 Dec 2026, from the live site, the same `NV2RYH…` token: cancelled while the buy was waiting | Solflare | Reference record at slot 480,321,488, level set to 255 at slot 480,321,498 (10 slots later); no buy left the wallet | [transaction](https://explorer.solana.com/tx/34nTqLJ6AkEuUaEtPeVF9qsYg2e4qEWT67Xb4Es5eB6JLyFxxaciiNnFBSXnqPKdg1JNKw1mWcn26BvXSq94XsWB) |
| 11 Dec 2026, from the live site, the same `NV2RYH…` token, max slippage set by hand to 0.01%: cancelled before the wallet approved | Phantom (browser extension) | The relayer wrote the reference record directly at level 255 (cancelled), slot 480,257,931; no buy left the wallet | [transaction](https://explorer.solana.com/tx/48rygXMCnrD8GEozdtESZ1qs5EJD1T6mUBfwDuq4zCQFTv6EKtAruXrHB5zqSFB49vJ2Yh3nmiy9purRNjCq8dus) |
| 11 Dec 2026, from the live site, the same token and max slippage: cancelled while the buy was waiting | Phantom (browser extension) | Reference record at slot 480,259,207, level set to 255 at slot 480,259,234 (27 slots later); no buy left the wallet | [transaction](https://explorer.solana.com/tx/4XRkvGYTPerHaQf5hhcDYGgV7XyhQaBCse7oGxeuRG9z4iU44Qu8B2rFPosCDGqEJGSFQeLfRyFQcMhFGjkhs28Y) |

**Mainnet-fork runs** (a local copy of mainnet with the real pump.fun and PumpSwap programs, 0.01 SOL each): a curve buy and a pool buy filled at the first level with the tokens shown; with the price pushed 2% after the reference record, the first level refused, the device opened the next level and the buy filled there; with a push beyond the max slippage nothing was sent and the user paid 0; a buy signed before a cancel simulated as `OrderCancelled`.

## Attacked with seven strategies

We attacked our own orders with seven strategies on the real pump.fun and PumpSwap programs (dumped from mainnet), run locally in LiteSVM. A small buy (0.05 SOL): no attack paid, under any rule. A large buy (1.5% of the pool) hit by a classic sandwich overpaid 0.99% with a typical 1% / 3% / 6% ladder and 10–13% with a flat 30%. Full tables: [docs/ATTACKS.md](docs/ATTACKS.md).

## How it works

1. **The ladder.** The ladder service reads the token's recent trades from CoinGecko's onchain API and the price and reserves from Solana, and returns three levels and a suggested max slippage. The site shows the ladder before a wallet is connected.
2. **One signature.** The buyer signs one transaction in which they are the buyer; the three levels and the max slippage are inside it. No vault, no approval, no key that can move your money: the program holds no money and keeps no order account, and the one-time device key can only write the reference record and raise the level.
3. **The reference record.** A one-time key on the device authorises a "record reference" transaction (the program reads the reserves itself). A relayer pays its fees but cannot raise the level on its own.
4. **The level comes from the reference record, not from time.** When the price really passes a level, the device sends a "raise level" transaction on its own before the buy. The level only goes up; waiting widens nothing; the buy fills at a raised level only once the chain shows that level; the record cannot be used in its own slot; "cancel" ends the buy.
5. **Jito bundle.** The app resends the same signed transaction as a Jito bundle, so a buy whose limit does not hold is not included; it can land only once.
6. **Fee field.** In the program, rate 0: free during the hackathon.

How the direct buy works, instruction by instruction: [docs/TECHNICAL.md](docs/TECHNICAL.md#the-direct-buy-one-signature-nothing-deposited). The site's backend (relayer rules, ladder, replay, CoinGecko budget): [service/README.md](service/README.md).

## Who it is for

**People who buy memecoins by hand.** They paste a token address, type an amount and sign once. They do not have to type a slippage number: the three levels come from the token's own trades.

**Other apps.** The website is the showcase; the product is the on-chain program and the ladder service behind it. Wallets, Telegram bots and trading terminals can give their users the same ladder without writing an on-chain program of their own. The program is live on mainnet, the code is open, and the TypeScript client in [`client/`](client/) builds every instruction. Want it in your product? Write to us on X: [@rung_sol](https://x.com/rung_sol)

**Business model.** The fee field is already in the program: a small share of a buy that fills, nothing from a buy that does not. During the hackathon its rate is 0. After it, Rung will earn that share on buys made on our own site and in any bot, wallet or terminal that plugs Rung in.

## Run it yourself

**No wallet needed: the replay page.** It needs a Solana mainnet RPC URL and a CoinGecko API key of your own, both read from `web/.env.local` on your machine (the hosted page at [rungbot.xyz/replay](https://rungbot.xyz/replay) needs neither).

```bash
git clone https://github.com/PRU-Blockchain/rung.git && cd rung
(cd client && npm ci) && (cd service && npm ci) && cd web && npm ci
cp .env.example .env.local        # set the four values below
npm run dev                       # http://localhost:3000/replay
```

```bash
RUNG_NETWORK=mainnet
RUNG_RPC_URL=                     # an https Solana mainnet RPC
RUNG_COINGECKO_API_KEY=           # CoinGecko onchain API key
RUNG_RELAYER_EPHEMERAL=1          # a throwaway relayer: ladders and replays work, buying is off
```

**The full app (website, ladder service, relayer).** The same commands; the buy card is at http://localhost:3000/ (and /buy). For buying on mainnet, replace `RUNG_RELAYER_EPHEMERAL` with a relayer key of your own (`RUNG_RELAYER_KEYPAIR`, a small wallet that pays the fees of the reference record; about 0.000015 SOL per buy). On devnet, set `RUNG_NETWORK=devnet` and leave `RUNG_RPC_URL` empty. Every variable, with its default, is in [`web/.env.example`](web/.env.example); no real value is in the repository. The backend also runs on its own as one Node server: [service/README.md](service/README.md#run-it-for-devnet).

**Tests.** Node 24; toolchain versions: [docs/TECHNICAL.md](docs/TECHNICAL.md#setup). The Rust tests run against the real pump.fun and PumpSwap programs; fetch them first (read-only mainnet snapshots): `node scripts/fetch-pump-fixtures.mjs && node scripts/fetch-pumpswap-fixtures.mjs`.

```bash
cargo build-sbf --arch v3 --tools-version v1.58 && cargo +stable test -p rung   # 310 Rust tests of the program (LiteSVM), 7 of them attack tests
(cd client && npm ci && npm test)       # 443 client tests
(cd service && npm ci && npm test)      # 246 service tests
(cd web && npm ci && npm test)          # 103 web tests
```

## Risk controls

- **Max slippage is signed by you.** No level, no raise and no delay can take the buy past it; the program checks it.
- **The level only goes up, and only from the chain.** A raise needs the reference record on chain; the relayer cannot raise it on its own; level 255 cancels.
- **Lands once.** The same signed transaction is resent as a Jito bundle; it can land only once.
- **Nothing waits forever.** Every chain read and every send has a time limit; a read that fails or hangs is tried again for a few seconds, and if the network stays away the card says that the signed buy may still fill and to check the wallet. With a second RPC configured, a busy first one is bypassed.
- **Nothing deposited.** The program holds no money and keeps no order account. A buy that does not fill costs nothing.
- **The wallet shows the outcome before you approve, and may add its own checks.** The buy is one plain transaction, so the wallet's own simulation shows the SOL leaving and the tokens arriving. Solflare adds two assertions of its own to some buys (your SOL stays above a floor; at least 75% of the simulated tokens arrive). Rung accepts exactly that kind of addition, read-only checks after its own instructions, and refuses any other change to the transaction.
- **Forty scenarios, run through the real buy loop.** A level that does not fill, a price that runs past every level, a late approval, a cancel at four moments, a reference record or a raise that does not land, a failed read, a buy that lands and fails: each is a test that pins what the card says at every step ([`web-scenarios.test.ts`](client/test/web-scenarios.test.ts)).
- **Attacked with seven strategies** on the real pump.fun and PumpSwap programs: [docs/ATTACKS.md](docs/ATTACKS.md).
- **"Room" is an upper limit**, the most a bot could have taken, not money taken.

Unaudited; use small amounts. The new code went through independent read-only reviews; the issues they found are fixed, and two of them are scenarios in [docs/ATTACKS.md](docs/ATTACKS.md).

## Before 1 Dec 2026

Before 1 Dec, Rung was a buy ladder with a vault: one wallet approval opened an order, the SOL waited in a vault that only the program can move, and a one-time key made on an Android phone sent the tries. It ran 23 orders on mainnet and placed 2nd overall at the Dev3pack Global Hackathon. The entry as submitted: [docs/DEV3PACK.md](docs/DEV3PACK.md).

## Sources

- Bitquery, Solana sandwich attacks: https://bitquery.io/investigations/solana-sandwich-attacks
- CryptoSlate on Bitquery's estimate: https://cryptoslate.com/solana-sandwich-bots-took-29-7-million-before-costs-bitquery-estimates/

## License

MIT. See [LICENSE](LICENSE).
