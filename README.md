<p align="center"><img src="web/public/rung-icon.png" width="84" alt="Rung icon: a ladder"></p>

# Rung Auto: three rising slippage tries measured from each token's own trades, instead of one fixed 30%

A new mode for Rung, the on-chain buy ladder for people who buy pump.fun tokens on Solana.

When you buy a new token you pick a number. Too tight: the buy fails. Too wide: a bot can take the difference.

**Close to GMGN's Auto fill rate, with at least 3 times less room for sandwich bots.** Rung Auto sets three slippage levels from each pump.fun token's own recent trades (CoinGecko onchain data). You sign one transaction, straight from your wallet: nothing deposited, nothing approved. The Rung program on Solana enforces the three levels and the max slippage you signed, and nothing leaves your wallet unless it fills.

Replayed on 125,609 real buys of pump.fun tokens, Rung Auto filled within 0.28 percentage points of one try at GMGN's Auto slippage and left sandwich bots at least 3 times less room (10–29% of what GMGN's table leaves open); when the approval takes four seconds, Rung Auto fills more (+0.2 to +1.0 percentage points).
<sub>"Room" is an upper limit: the most a bot could have taken, not money actually taken; no sandwich was simulated. Three windows of about 12.8 minutes, 20–22 Nov 2026. Method notes under the table.</sub>

| Data | Buys | Rung Auto's fill rate minus GMGN Auto's (percentage points) | The most sandwich bots could have taken (share of GMGN's) |
|---|---|---|---|
| November, Solana blocks decoded by us | 125,609 | −0.28 to +0.38 by window; −0.01 together | 10–29% by window; 16% together |
| November, same three windows rebuilt from CoinGecko data | three windows | −0.10 | 16% |
| 8 Dec, fresh window, rebuilt from CoinGecko data (rules fitted on November) | about 24,000 | +0.28 | 21% |

<sub>CoinGecko rows: curves come from CoinGecko trade rows alone; pools need CoinGecko rows and pool balances, one on-chain constant per pool and Pump's public fee table; mayhem pools are excluded. CoinGecko listed 99.3–99.8% of the chain's trades.</sub>

<sub>Method: buys made by pump.fun's own automated agent on "mayhem mode" tokens removed (16,045 of 141,654) · rule settings chosen on one day, tested on the other two (6 of 6 tests passed) · max slippage as the product suggests it: 50% in a curve's first 600 s, otherwise twice the last level, at least 15% and at most 30% · last level 1.5 × the measured value · GMGN's table read once on 20 tokens (5 Dec 2026), token supply assumed 1 billion.</sub>

Live: the ladder is computed from the token's recent trades, read from CoinGecko's onchain API; that list ran a median 11 s behind the chain in our 30-minute measurement. That delay barely matters: replaying November with the rule's inputs delayed by 5, 11 and 35 s moved the fill by at most 0.3 percentage points.

Why it matters: Bitquery counted 6,850,144 sandwiches on Solana between 30 Oct 2025 and 7 Oct 2026 ($29.7M gross), 96% of them on pump.fun curves and PumpSwap.

![The last 50 real buys of one pump.fun token, re-checked under two rules: Rung Auto filled 50 of 50 and left a sandwich bot at most 0.005931 SOL; one try at the market-cap table's slippage filled 50 of 50 and left at most 0.3693 SOL](docs/shots/hero-replay.png)
<sub>The replay page on 10 Dec 2026, one PumpSwap token, trade data by CoinGecko API. Upper limits, not money taken.</sub>

**Try it:** open [rungbot.xyz/buy](https://rungbot.xyz/buy), connect a wallet and buy any pump.fun token with one signature (approve in your wallet within about 30 seconds); or open [rungbot.xyz/replay](https://rungbot.xyz/replay) with no wallet and no key, paste any pump.fun token address and see its ladder and its last buys re-checked under two rules. Free during the hackathon. *Data by CoinGecko API.*

<p align="center">
  <img src="docs/shots/web-ladder-card.png" width="400" alt="The ladder card on rungbot.xyz/buy: Level 1 0.5%, Level 2 0.5%, Level 3 0.75%, each with the measurement behind it; Max slippage 15%; 0.01 SOL buys about 0.686188 tokens; 600 trades used, the newest 17 s old; Data by CoinGecko API">
  <img src="docs/shots/web-receipt.png" width="400" alt="A receipt on rungbot.xyz: Bought on level 1, filled on level 1 (up to 0.5%), 0.685534 tokens received, 0.02% above the price seen, paid in total 0.010032 SOL">
</p>
<sub>rungbot.xyz/buy on Solana mainnet, 10 Dec 2026. Left: the ladder measured for one PumpSwap token, before signing. Right: the receipt of a 0.01 SOL buy of the same token that day.</sub>

CoinGecko endpoints used: recent pool trades, pool trades by range (`/onchain/networks/solana/pools/{address}/trades/range`), megafilter, new pools, pool details.

## Built from 1 Dec 2026

| Before 1 Dec 2026 (Rung, Dev3pack) | From 1 Dec 2026 (this entry) |
|---|---|
| Rung program on mainnet since 24 Nov: `open_order`, `try_rung`, `refund`, `cancel`; SOL waits in a vault; max slippage at most 30%, 0.5 SOL per order | Upgrade at the same address: `record_reference`, `set_level`, `close_reference`, `buy_direct`: one signature from the wallet, no vault, no approval; max slippage up to 100% (Rung suggests 15% to 50%), no amount limit; a fee field set to 0. Commits [`2725fb1`](https://github.com/PRU-Blockchain/rung/commit/2725fb16995b1de6dab2e895de87ca12448cbc39), [`4b8031f`](https://github.com/PRU-Blockchain/rung/commit/4b8031fab0bc361b495139008b51c6a52eecd762) |
| Fixed modes the buyer picks (Tight, Normal, Fast, Launch, Custom) | Auto: no mode to pick; a fixed wide ladder for a curve's first 600 s, a ladder measured from the token's own trades for the rest, last level 1.5 × measured. Commit [`bc99fa1`](https://github.com/PRU-Blockchain/rung/commit/bc99fa195c8487378f4726669be7cee3762ea550) (`service/src/rule/`) |
| Jito bundles in the command-line script only | The same signed transaction resent as a Jito bundle; a relayer and a one-time device key for the reference record and the level. Commits [`c10f839`](https://github.com/PRU-Blockchain/rung/commit/c10f839dd1b3c32165110c66112686b2bf60f344), [`17e485b`](https://github.com/PRU-Blockchain/rung/commit/17e485bf4cfe042c15e5794c329bb438642d6780), [`78a08ae`](https://github.com/PRU-Blockchain/rung/commit/78a08ae834e4b1a07e60b9210c0a2b7b6816c4fb), [`9213b5a`](https://github.com/PRU-Blockchain/rung/commit/9213b5a61831e6a9f5f71de32526f1562c7de690) |
| Android app | Website with wallet connect, and a replay page that needs no wallet. Commits [`dfc14ef`](https://github.com/PRU-Blockchain/rung/commit/dfc14ef0c044f955a31d095f82749fa05b98bf55), [`8e1a901`](https://github.com/PRU-Blockchain/rung/commit/8e1a9014411fc05ca87accc386d63be1932342c3), [`41025ef`](https://github.com/PRU-Blockchain/rung/commit/41025efd890c48bb2baa55f6d680119e7348018f) |
| Measurement on decoded Solana blocks | CoinGecko's recent trades feeding the live ladder; November and December results rebuilt from CoinGecko data; the product's starting table built from CoinGecko trade data. Commits [`bc99fa1`](https://github.com/PRU-Blockchain/rung/commit/bc99fa195c8487378f4726669be7cee3762ea550) (`service/src/ladder/`), [`18ee715`](https://github.com/PRU-Blockchain/rung/commit/18ee7159cce66d73b0f2db79a41f2e7f5ded7efe), [`9d3c98a`](https://github.com/PRU-Blockchain/rung/commit/9d3c98a) |
| Two AI code reviews | Independent read-only reviews of the new code, with the issues they found fixed, and attack tests against our own orders. Commits [`4b8031f`](https://github.com/PRU-Blockchain/rung/commit/4b8031fab0bc361b495139008b51c6a52eecd762), [`bf97373`](https://github.com/PRU-Blockchain/rung/commit/bf973732538d1ee7ffbaa916281ceb5753208476) |

## Where the gain comes from

| Step | Fill at the approval instant / after a ~4 s approval | The most sandwich bots could have taken, SOL (share of GMGN's table) | Built |
|---|---|---|---|
| GMGN's market-cap table, one try | 99.04% / 97.78% | 7,704 / 7,450 (1) | competitor |
| Fixed ladder 10-20-30 (Rung "Launch"), uses no data | 99.14% / 98.58% | 2,964 / 2,984 (0.39 / 0.40) | existing, before 1 Dec |
| **Rung Auto: ladder measured per token, last level × 1.5, suggested max slippage** | **99.02% / 98.40%** | **about 1,240 / 1,240 (0.16 / 0.17)** | **new since 1 Dec** |

Reading: a ladder instead of one try already removes about 60% of the room for bots. Measuring each token, the part built from 1 Dec, removes more than half of what the fixed ladder still leaves (2,964 → about 1,240 SOL) with the fill rate within 0.2 percentage points: about a sixth of what GMGN's table leaves open. It needs no tuning: the levels come from each token's own trades.
<sub>All three windows together (125,609 real buys, 20–22 Nov 2026). SOL figures are upper limits, not money taken; how bots would react to a Rung order was not simulated.</sub>

## We attacked our own orders

We attacked our own orders with seven strategies on the real pump.fun and PumpSwap programs, in a local test VM. A small buy (0.05 SOL): no attack paid, under any rule. A large buy (1.5% of the pool) hit by a classic sandwich overpaid 0.99% with a typical 1% / 3% / 6% ladder and 10–13% with a flat 30%. Full tables, including the cases where the ladder does not help: [docs/ATTACKS.md](docs/ATTACKS.md).

## How Coingecko API is used

- **The live ladder runs on CoinGecko's recent trades.** Trade history comes from CoinGecko, the live price from Solana. The ladder service reads each token's recent trades from CoinGecko's onchain API (recent pool trades, one call per ladder) and reads the live price from Solana. We measured the list for 30 minutes on 13 active pools: it ran a median 11.1 s behind the block time. Replaying November with the rule's inputs delayed by 5, 11 and 35 s moved the fill by at most 0.3 percentage points.
- **The result was rebuilt from CoinGecko data, and it held.** We replayed three November windows and one December window against the market-cap slippage table. With no approval delay, Rung Auto fills within 0.3 percentage points of the table; with a 20-slot delay, 0.6–1.0 percentage points more. Its SOL ceiling, the most a sandwich bot could have taken, is 16–22% of the table's: an upper bound, not money taken. Curves come from CoinGecko trade rows alone; pools need CoinGecko rows and pool balances, one on-chain constant per pool and Pump's public fee table. Mayhem pools are excluded.

  Side by side with our own decoded blocks, November, three windows together:

  | November, all three windows | Fill difference vs. GMGN's table (percentage points) | Ceiling ratio (share of GMGN's) |
  |---|---|---|
  | Rebuilt from CoinGecko data | −0.10 | 0.162 |
  | Decoded Solana blocks, same script | 0.00 | 0.166 |

  Across the twelve cells we compared, the two replays are at most 0.13 percentage points and 0.011 in ratio apart.
- **The starting table the product ships with is built from CoinGecko data.** When a token has fewer than 8 effective recent buys, a pooled starting table is mixed in with a small weight. That table is built from the CoinGecko trade rows of our 22 Nov window (curves from the rows alone; pools also need pool balances, one on-chain constant per pool and Pump's public fee table). On the fresh 8 Dec window (out of sample, 23,976 buys) it fills exactly the same buys as the table built from decoded blocks, with the same room for bots (ratio 0.214 against 0.217; measured with a flat 50% max slippage). It is in play for 10–12% of buys.
- **What CoinGecko caught that we missed.** CoinGecko listed 99.3–99.8% of the chain's trades, and it correctly listed PumpSwap `multi_hop_swap` trades that our own chain decoder did not recognise.
- **Replay page.** Any pump.fun token's last buys, from CoinGecko pool trades, re-checked under Rung Auto and under GMGN's table. No wallet and no key needed.
- **Usage and key handling.** About 12,200 credits (2.4% of the quota) used for all measurements. The key lives on the server and is sent in a request header, never in a URL; the repository has only `.env.example`. "Data by CoinGecko API" appears wherever the data is shown.

**Which number comes from where**

| Number | Source | Live from CoinGecko? |
|---|---|---|
| The three levels you see before you sign | the token's recent trades from CoinGecko's onchain API (recent pool trades); live price read from Solana | trade history yes; live price no (Solana) |
| Starting table for tokens with few recent buys | built from the CoinGecko trade rows of the 22 Nov window (curves from rows alone; pools also need pool balances, one on-chain constant per pool and Pump's public fee table) | built from CoinGecko data, plus one on-chain constant per pool |
| Young-curve check (first 600 s) | Solana | no |
| The 1.25% size note | reserve + formula (bot profit ≈ τ·a·(1 + a/S)); on the live site the reserve is read from Solana; on the replay page the pool constant is read from Solana too | no (Solana) |
| Replay page | CoinGecko pool trades, re-checked under two rules | yes |
| November table, row 1 (125,609 buys) | Solana blocks of 20–22 Nov 2026, decoded by us | no |
| November table, row 2 | CoinGecko `trades/range` rows; for pools also pool balances from Solana vaults, one on-chain constant per pool and Pump's public fee table | trade rows yes (historical); pool balances and constant no |
| December row (about 24,000 buys) | CoinGecko megafilter + new pools + `trades/range` rows and CoinGecko pool composition; for pools also one on-chain constant per pool and Pump's public fee table | yes (historical), plus one on-chain constant per pool |
| Trade-list lag (median 11.1 s) | our 30-minute measurement, 13 pools; the WebSocket stream measured a median 5.3 s (31,983 trades) but is not used in the product | measured on CoinGecko |
| GMGN's table | 20 readings of GMGN's buy panel, 5 Dec 2026 | no |
| Sandwich counts (6,850,144; $29.7M) | Bitquery | no |

The percentiles were chosen on the training day; the fixed product values 0.85 / 0.95 / 0.995 gave the same result on all three windows.

## How Solana is used

- **The Rung program on mainnet**, [`Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio`](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio), buys on pump.fun bonding curves and PumpSwap pools by CPI.
- **Upgrade at the same address, from 1 Dec:** `record_reference`, `set_level`, `close_reference`, `buy_direct`. Deployed to mainnet on 9 Dec 2026 at 19:42 UTC (slot 479,517,999); same address, same upgrade authority. The program on chain is byte for byte the tested build: 319,088 bytes, SBPF v3, sha256 `fb528ed72287f7a8eb0fc18ff1c9c35ad6c7fc628d6dda70bb45e42dec7a721b`. A fresh clone gives the same hash with `cargo build-sbf --arch v3 --tools-version v1.58`. The classic vault flow and its orders are unchanged.
- **One signature, straight from your wallet.** The buyer signs one transaction in which they are the buyer; the three levels and the max slippage are inside it. No vault, no approval, no session key: the program holds no money and keeps no order account. Worst-case transaction size: 1,193 bytes.
- **The level comes from the reference record, not from time.** A one-time key on the device authorises a "record reference" transaction (the program reads the reserves itself) and, when the price really passes a level, a "raise level" transaction, sent on its own before the buy. A relayer pays their fees but cannot raise the level on its own. The level only goes up; waiting widens nothing; the buy fills at a raised level only once the chain shows that level; the record cannot be used in its own slot; "cancel" ends the buy. Raising the level is shown on devnet, in mainnet-fork runs and once on mainnet (next item).
- **Jito bundles.** The app resends the same signed transaction as a Jito bundle, so a buy whose limit does not hold is not included; it can land only once. Not claimed: sandwich reduction by Jito.
- **Fee field.** In the program, rate 0: free during the hackathon.
- **Mainnet buys with the new flow.** 9 Dec 2026: one signature from a Phantom wallet, no vault, no approval; a PumpSwap pool, 0.01 SOL, filled at the first level: [transaction](https://explorer.solana.com/tx/2LnC6GvEeWdRprqAukk6nvA6eQ7QMEpp32S8iWR8B8AXD3abKE4xCQ6wRAi2TuQaG5uBfFxF2ErgUFzfNiLTmQ3r). Phantom showed it as a plain swap: SOL out, tokens in, no warning. 10 Dec 2026: a 0.01 SOL buy that needed the second level. The reference record was written at slot 479,714,393, the device raised the level, and the buy filled at the second level (3%) at slot 479,714,443, 1.17% below the quoted amount: [transaction](https://explorer.solana.com/tx/662MWR9mfoaDks2dxWUL1acUYHyombVweY2FUiAsHVu4z1vAwW8idYF97txC7v67SMyoqZewgooQrZ6ZXQS7rVfU). For this test the levels were set by hand (0.01% / 3% / 6%) so that a raise was needed; it shows the raise path on mainnet, not the Auto ladder. 10 Dec 2026, Solflare: 0.01 SOL on a PumpSwap pool, filled at the first level (1.64%) four slots after its reference record was written, with exactly the quoted tokens: [transaction](https://explorer.solana.com/tx/2PPuHFSxw64SeRCc9nJJakUkJdzFkFTBCrJw6U5fULJ8YtLmHHUk43HPxZLoXiNMWWjF24NwmPKJXd1uWdxtDXpw). Solflare raised the priority fee and added no instruction. 10 Dec 2026, from the live site ([rungbot.xyz/buy](https://rungbot.xyz/buy)), Solflare: two 0.01 SOL buys of a PumpSwap pool token, each filled at the first level (0.5%) of a ladder measured from that token's last 600 trades on CoinGecko, four and five slots after the reference record: [transaction](https://explorer.solana.com/tx/4rKx2MeZRuw7qbAxY3FfAD4aK9W6AaZ955BFEAAexWtjeftJHNewm9C5wj2QvBh75NpHwY9tHN5CsCrgwdCkcBCQ), [transaction](https://explorer.solana.com/tx/4AvQr3nWAJD3oyS89Ws43cVjiwBPgMEPS5HS8VATn2q36L4mqyabms2VJPxx3fXq5uYkZgizr4QkQNKhgPyt5het). Five buys on three tokens: a demonstration, not a statistic.
- **Mainnet-fork runs** (a local copy of mainnet with the real pump.fun and PumpSwap programs, 0.01 SOL each): a curve buy and a pool buy filled at the first level with the tokens shown; with the price pushed 2% after the reference record, the first level refused, the device opened the next level and the buy filled there; with a push beyond the max slippage nothing was sent and the user paid 0; a buy signed before a cancel simulated as `OrderCancelled`. These runs have no other traders, no delay and no Jito; the price push was tried on a curve.
- **Attack tests** in a local test VM (LiteSVM) against the real pump.fun and PumpSwap programs dumped from mainnet: seven scenarios, in [docs/ATTACKS.md](docs/ATTACKS.md).
- **Tests:** 310 Rust tests of the program (7 of them attack tests), 316 client tests, 213 service tests, 19 web tests.

How the direct buy works, instruction by instruction: [docs/TECHNICAL.md](docs/TECHNICAL.md#the-direct-buy-one-signature-nothing-deposited). The site's backend (relayer rules, ladder, replay, CoinGecko budget): [service/README.md](service/README.md).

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

**The full app (website, ladder service, relayer).** The same commands; the buy page is http://localhost:3000/buy. For buying on mainnet, replace `RUNG_RELAYER_EPHEMERAL` with a relayer key of your own (`RUNG_RELAYER_KEYPAIR`, a small wallet that pays the fees of the reference record; about 0.000015 SOL per buy). On devnet, set `RUNG_NETWORK=devnet` and leave `RUNG_RPC_URL` empty. Every variable, with its default, is in [`web/.env.example`](web/.env.example); no real value is in the repository. The backend also runs on its own as one Node server: [service/README.md](service/README.md#run-it-for-devnet).

**Tests.** Toolchain versions: [docs/TECHNICAL.md](docs/TECHNICAL.md#setup).

```bash
cargo build-sbf --arch v3 --tools-version v1.58 && cargo +stable test -p rung   # 310 Rust tests of the program (LiteSVM)
(cd client && npm ci && npm test)       # 316 client tests
(cd service && npm ci && npm test)      # 213 service tests
(cd web && npm ci && npm test)          # 19 web tests
```

**Security.** Unaudited; use small amounts. The new code went through independent read-only reviews; the issues they found are fixed, and two of them are scenarios in [docs/ATTACKS.md](docs/ATTACKS.md).

## Rung before 1 Dec 2026

**Rung — stop guessing slippage. Stop feeding sandwich bots.**

> **2nd place overall** at the Dev3pack Global Hackathon (Nov 27–29, 2026), out of 551 projects from 73 countries, and 2nd in the Türkiye track ([results](https://app.dev3pack.xyz/hackathon/projects)).

**Rung is an on-chain order program and Android app that finds the lowest slippage that fills, for people who buy pump.fun and PumpSwap tokens by hand on Solana.**

On Solana, set slippage too wide and a sandwich bot takes the gap; set it too tight and your buy fails. Rung finds the lowest slippage that fills: it tries 1% first, climbs only to your cap, and buys once. One approval.

Your wallet signs one order; the SOL waits in a vault that only the program can move; a one-time key made on your phone sends the tries and cannot take anything out of the vault; the program allows one buy and sends the SOL back if nothing fills. 1% is the first rung of Tight; Normal starts at 2%, Fast at 5%, Launch at 10%, and you can set your own rungs.

- 2 out of 3 manual buys set more than 5× the slippage they needed (median typed 20%, needed 1.1%).
- 1 in 4 manual buys had no slippage protection at all.
- On established tokens, 97% of buys fill on the first 1% try.

*Our measurement: 3 windows, 232,770 buys, Nov 2026 ([samples and method](docs/NUMBERS.md)).*

| | |
|---|---|
| Demo video | [YouTube, 2:38](https://youtu.be/rLzjiFoalLM) |
| Live demo | [rungbot.xyz](https://rungbot.xyz/): replays three real mainnet orders, with a live counter of the program's events |
| Program ID | [`Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio`](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio) on Solana mainnet; the same address and build on [devnet](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio?cluster=devnet) |
| Android app | [APK, release v0.1.0](https://github.com/PRU-Blockchain/rung/releases/tag/v0.1.0) (mainnet build) |
| On mainnet so far | 23 orders, 20 bought, 3 not bought with the SOL returned, no double buy: [every order with its transactions](docs/RUNS.md#all-23-mainnet-orders) |
| Integrates | pump.fun bonding curves and PumpSwap pools (calls from the program), Mobile Wallet Adapter, Pyth, Jito bundles |
| Team | [Buğra Yavaşcan](https://github.com/mryavascann) and [Marwa İpek](https://github.com/mrvipek259-ui), PRU Blockchain |
| On X | [@rung_sol](https://x.com/rung_sol) |
| Event and license | Dev3pack Global Hackathon, Nov 27–29, 2026: [2nd place overall](https://app.dev3pack.xyz/hackathon/projects), 2nd in Türkiye · [MIT](LICENSE) |

<p align="center"><a href="https://youtu.be/rLzjiFoalLM"><img src="docs/shots/video-cover.png" width="640" alt="Rung demo video on YouTube, 2 minutes 38 seconds"></a><br><a href="https://youtu.be/rLzjiFoalLM">▶ Watch the video (2:38)</a></p>

<p align="center">
  <img src="docs/shots/app-34-buy-mainnet.png" width="250" alt="Rung buy screen on mainnet: Buy and Sell tabs, the token Catecoin, the mode Tight 1% to 2% to 3%, the amount 0.01 SOL, the max fee line and the Buy once button">
  <img src="docs/shots/app-25-climb-dark.png" width="250" alt="Rung ladder: try 1% missed, try 2% bought 1.49% above the price you saw, try 3% not needed">
  <img src="docs/shots/app-35-history-mainnet.png" width="250" alt="Rung history: a mainnet buy of Catecoin on its PumpSwap pool, Tight mode, filled on the 1% try, with the price seen, the price paid, the fees and links to the approval, the try and the fee return">
</p>

*The Android app: the buy screen on mainnet; the ladder climbing (the 1% try missed, the 2% try bought); a mainnet buy in the app's history, each step linked to its transaction ([the same order in the table below](#it-runs-on-mainnet)).*

## Check it in two minutes

1. **Open [rungbot.xyz](https://rungbot.xyz/).** The phone on the page replays three real mainnet orders step by step, each step linked to its transaction. Under "Technical details" a counter is computed from the program's mainnet events.
2. **Watch a ladder climb on mainnet.** One [order](https://explorer.solana.com/tx/3cvQRfmNxPJ1vh8ckz8jPBzYDq6xFtwboxZcn5Rr9q49XFEaNrHdLBdZgi3ar86odTUGqtVPm2M9bzt7hknH1rKp), signed once by the wallet. The 1%, 2% and 3% tries failed as the price ran; the [5% try bought](https://explorer.solana.com/tx/4W4dfEsypHZWpqMaCBq2PZDe2pVcVW3fkUxvtUsFWwurzfHvA3Tnen2pejFHvEmzDBz9oKKu2SQXwM9NEHsikJ3m), 3.83% above the price seen when the order was sent. The order allowed up to 8%.
3. **Watch an order that refuses to buy.** By the time this [order](https://explorer.solana.com/tx/4A7ztAKgT1y32ajVq3fciAdzTXE9hokaRNTPKaiw1SUXfCChFtyo9nfqLRNwc6LGDy9zN5gV2uGP7pK2HYmCWoAD) landed, the price was 8.4% above the price seen and the cap was 3%. Three tries failed, the [refund](https://explorer.solana.com/tx/4wQ8yDtGHnN79RfW1RopfpvPqqQxG3gnPrG33HzjgKBg7Lzcqt2bAmpAfH1TbSPHsj4Fwi5i8Y4TGsKnaaLeFprn) returned the SOL, and the wallet ended 0.00003325 SOL lower: the "max fee" the script printed before the order, to the lamport.
4. **Try the app.** Install the [APK](https://github.com/PRU-Blockchain/rung/releases/download/v0.1.0/rung-0.1.0-mainnet.apk) on an Android phone (64-bit ARM) that has Solflare or Phantom, paste a pump.fun token address, pick a mode, approve once. The APK is signed with Rung's release key. It is the mainnet build and uses real SOL; an order can be as small as 0.001 SOL.
5. **No phone at hand?** [Run the ladder from the command line](#run-the-classic-ladder-yourself) with `--dry-run`: it prints the plan and sends nothing.

## The problem

Every manual buy on a memecoin asks for one number, the slippage, and both ways of getting it wrong cost money.

*Slippage* is the most you accept paying above the price you saw; if the price moves past it, the buy fails and only the fee is spent.

A *sandwich bot* buys right before you, pushes the price up to your slippage limit, and sells right after you: it can take at most your slippage.

**Too wide.** A sandwich bot can push the price up to your limit and take the gap. Bitquery counted 6,850,144 sandwiches on Solana between Oct 30, 2025 and Oct 7, 2026, $29.7M gross, 96% of them on pump.fun curves and PumpSwap; the daily count grew fifteen-fold in ten months, from about 3,400 a day in late 2025 to about 51,900 a day in September 2026. In our replay of 661 real buys on four established pools, a single buy at 3% slippage left sandwich bots up to 21.8 SOL to take in the block where the buy fills; the same buys through Rung's Tight ladder left 4.7 SOL, and every buy still filled ([the replay](#measured-on-real-trades)). Yet in our measurement, manual-like buys of $5–500 typed a median of 20.0% when they needed 1.10%, and 26.8% of manual-like buys had no protection at all. The settings screens of Axiom and Photon come set to 20% for buys (our own reading).

**Too tight.** The price moves past your limit, the buy fails and you still pay the fee: a median of $0.00041 for a failed slippage try across all buys, $0.016 for manual-like buys. Then you guess again.

**One real buy, Nov 24, 2026.** A 9 SOL buy that accepted almost any price (its limit was 400%) was pushed 131% and overpaid 4.80 SOL: [front-run](https://explorer.solana.com/tx/LJBrN4DJuzmpivdNPqDuw4k4bsFw4PdzoWJxS8nhZbrJFLTFWr9roR7WNBuUuGCdH7wapkZ7eFmhcoGyAAvKfWR), [victim](https://explorer.solana.com/tx/4xq195R48RW66BNwQUqrRPjHNGwoLLvFRCLEm7b1wdwpb7NohDmvtExJ3uVKxiU6sgLADy1JQsUbDChNBAg86M6w), [back-run](https://explorer.solana.com/tx/2u2UJLBpWQsfkqbnAYK2Ys6CiU1VgtT4oBhrKut2VJzpQaZfVzNTdUJy3TJ5hmbSNLgBuWKMh7j1pC19SMMEtgbB). Replayed with Rung Tight, that order does not buy and the SOL comes back.

You have to pick that number before the buy. Rung does not ask for it: it starts at the tightest rung and climbs only as far as you allow.

## What Rung does

1. *No guessing.* Even if you don't know what to type, you buy at the right slippage: Rung starts tightest and climbs only as needed.
2. *Sandwich protection.* An attacker can take at most your cap, and on Rung the first try starts at 1%; even for brand-new tokens, Launch mode starts at 10%, not 20–30%.
3. *You don't overpay.* If the price jumped above your cap, Rung doesn't buy; if it buys, you pay at most your cap above the price you saw.
4. *One approval, one buy.* Every try is covered by one wallet approval; the program allows at most one buy; if nothing fills, your SOL comes back.

| mode | rungs | for | fills (3 windows) |
|---|---|---|---|
| Tight | 1% → 2% → 3% | established tokens | 98.7–99.4% |
| Normal | 2% → 3% → 5% | established tokens, everyday buys | 99.3–99.7% |
| Fast | 5% → 10% → 15% | most-traded, fast-moving pools | 99.2–100% |
| Launch | 10% → 20% → 30% | a token's first two minutes | 93.6–95.2% |
| Custom | you choose 1–5 rungs and the cap | | |

At launch, Tight fills 80–81% of buys; the rest are buys where the price ran above 3%. Rung shows them as *not bought, your SOL is back*. If you must get in at launch, pick Launch.

The app sells the same way: one approval, the tightest try first.

## How Rung is different

**In one sentence: other tools estimate one slippage number, and when the estimate is wrong the buy fails or overpays; Rung does not guess: it tries the tightest step first and climbs, step by step, under one approval, and its on-chain program enforces the cap and the single buy.**

- **Today's tools pick one number.** Wallets and trading terminals ask the buyer for it; the settings screens of Axiom and Photon come set to 20% for buys (our own reading). Jupiter's slippage estimator (RTSE) estimates one number when the order is built and writes it into the transaction; for memecoins its documentation suggests a fixed, wider value ([Jupiter docs](https://developers.jup.ag/docs/swap/advanced/slippage)). One number, one transaction.
- **A wrong number costs either way.** Too tight, and the transaction fails: the buyer misses the buy and has to start again by hand. Too wide, and a sandwich bot can take the gap.
- **Rung does not stop at the first miss.** The next step is already covered by the same approval and goes out a few slots later: 1%, then 2%, then 3%, up to the cap the buyer chose. It buys at the first step that fills, and only once.
- **The rules are on chain.** One approval writes the ladder into the program (steps, cap, amount, the price you saw); a one-time key may only try those steps in order; the program refuses a second buy and returns the SOL if no step fills. Any wallet, Telegram bot or terminal can offer the same ladder without asking its users to trust a server.

## What works today

Everything in this table is in the repository and has run on mainnet or in the tests named. What is planned is under [Roadmap](#roadmap), not here.

| what Rung does | where it is in the code | proof |
|---|---|---|
| One wallet approval opens an order: rungs, cap, amount, the price seen, a one-time session key | [`open_order.rs`](programs/rung/src/instructions/open_order.rs), [`state.rs`](programs/rung/src/state.rs) | [`open_order_limits.rs`](programs/rung/tests/open_order_limits.rs) (28 tests); [a mainnet order](https://explorer.solana.com/tx/3cvQRfmNxPJ1vh8ckz8jPBzYDq6xFtwboxZcn5Rr9q49XFEaNrHdLBdZgi3ar86odTUGqtVPm2M9bzt7hknH1rKp) |
| The tries are signed by the session key; only the key named in the order may try, only when a rung is due, never above the cap | [`try_rung.rs`](programs/rung/src/instructions/try_rung.rs) (`RungAboveCap`, `RungNotDue`, `OrderExpired`) | [`security.rs`](programs/rung/tests/security.rs) (32 tests), [`scenarios.rs`](programs/rung/tests/scenarios.rs) (21 tests) |
| At most one buy per order | [`try_rung.rs`](programs/rung/src/instructions/try_rung.rs) (`OrderFilled`) | `scenarios.rs`; 23 mainnet orders, no double buy ([counter](https://rungbot.xyz/)) |
| The cap is measured from the price you saw; the ladder starts from the price the program reads | [`math.rs`](programs/rung/src/math.rs) | [`two_references.rs`](programs/rung/tests/two_references.rs) |
| The program measures what the buy returned and what it spent | [`try_rung.rs`](programs/rung/src/instructions/try_rung.rs) | [`review_fixes.rs`](programs/rung/tests/review_fixes.rs), [`review2_extras.rs`](programs/rung/tests/review2_extras.rs) |
| Nothing filled: the SOL comes back (`refund`, open to anyone after expiry); `cancel` by the user | [`refund.rs`](programs/rung/src/instructions/refund.rs), [`cancel.rs`](programs/rung/src/instructions/cancel.rs), [`vault.rs`](programs/rung/src/vault.rs) | `scenarios.rs`; [a mainnet refund](https://explorer.solana.com/tx/4wQ8yDtGHnN79RfW1RopfpvPqqQxG3gnPrG33HzjgKBg7Lzcqt2bAmpAfH1TbSPHsj4Fwi5i8Y4TGsKnaaLeFprn) |
| Buys on pump.fun bonding curves (`buy_exact_quote_in_v3`) | [`venue.rs`](programs/rung/src/venue.rs) | [`real_pump.rs`](programs/rung/tests/real_pump.rs) (the real program, dumped from mainnet); [a mainnet buy](https://explorer.solana.com/tx/GY6Y2LdzeJj1Zch3XFuTuXvvPVKroEGFAR2ZFqjEcsaCpCRuqHs8JAMuE1Fr2Tigrk1PQht6DH6L4KVgRRWwzQM) |
| Buys on PumpSwap pools (`buy_exact_quote_in_v2`), SPL Token and Token-2022 mints | [`pump_swap.rs`](programs/rung/src/pump_swap.rs) | [`real_pumpswap.rs`](programs/rung/tests/real_pumpswap.rs), [`pumpswap_security.rs`](programs/rung/tests/pumpswap_security.rs) (38 tests), [`token_2022.rs`](programs/rung/tests/token_2022.rs); [a mainnet buy](https://explorer.solana.com/tx/2ZNEtvVpsiTVdcpgxoiBXBnTeknSoo1VhMwCmjhw4vHd4w7cCfP75BuQw74yf2buTXfhBKcXY7qQwYJyWj4kNt5U) |
| Limits: 0.001 to 0.5 SOL per order, at most 5 rungs, cap at most 30%, one open order per user | [`constants.rs`](programs/rung/src/constants.rs) | `open_order_limits.rs` |
| Events (`OrderOpened`, `OrderFilled`, `OrderRefunded`) and the live counter computed from them | [`events.rs`](programs/rung/src/events.rs), [`web/lib/counter.ts`](web/lib/counter.ts), [`web/lib/rung-events.ts`](web/lib/rung-events.ts) | [`events.rs` tests](programs/rung/tests/events.rs); [rungbot.xyz](https://rungbot.xyz/) |
| Five modes: Tight, Normal, Fast, Launch, and Custom with 1 to 5 rungs | [`client/src/constants.ts`](client/src/constants.ts) (`MODES`), [`CustomRungs.tsx`](app/src/screens/CustomRungs.tsx) | `client/test/` (240 tests) |
| The client builds every instruction, quotes both venues and sends the rungs | [`instructions.ts`](client/src/instructions.ts), [`quote.ts`](client/src/quote.ts), [`ladder.ts`](client/src/ladder.ts) | `client/test/`, with byte-for-byte vectors from the Rust program |
| "Max fee" shown before the approval | [`budget.ts`](client/src/budget.ts), [`plan.ts`](app/src/flow/plan.ts) | a mainnet order that did not buy cost exactly the printed maximum ([run](docs/RUNS.md#mainnet-runs)) |
| Android app: paste a token, pick a mode, approve once in Phantom or Solflare (Mobile Wallet Adapter), live ladder, receipt | [`BuyScreen.tsx`](app/src/screens/BuyScreen.tsx), [`buy.ts`](app/src/flow/buy.ts), [`LadderScreen.tsx`](app/src/screens/LadderScreen.tsx), [`useMobileWallet.tsx`](app/src/utils/useMobileWallet.tsx) | 8 mainnet orders from the app ([list](docs/RUNS.md#all-23-mainnet-orders)); the [APK](https://github.com/PRU-Blockchain/rung/releases/tag/v0.1.0) |
| The session key lives in the phone's secure storage and is deleted after the order | [`session.ts`](app/src/flow/session.ts) (`expo-secure-store`) | |
| Not bought: the screen says so, the SOL is back, and Retry lets you pick the mode for the next order | [`NotBoughtScreen.tsx`](app/src/screens/NotBoughtScreen.tsx) | [`app-not-bought.test.ts`](client/test/app-not-bought.test.ts); [a mainnet order that did not buy](https://explorer.solana.com/tx/3TwNgYxMbfwkTWGnn3q595BbTkiudwKCuJzDi9xP4N4h1pfqVxq4f2jXzn4WCY9hEuSALuNhvthGtpRPXmaG7xfu) and [its retry in Launch mode](https://explorer.solana.com/tx/441CRFvUFLeKdtVnnccT1oNbn3XWZ6QuxsTD4L92uL86JKtuaAhQdeiyVnChX7kr4u16LmknZ5fVaMMwBaHRjo6a) |
| Selling from the app with the same ladder: one approval signs one sale per rung, the app sends the tightest and the next only if it missed. The order program is used for buys; sales go straight to pump.fun or PumpSwap | [`sell.ts`](app/src/flow/sell.ts), [`sellLadder.ts`](app/src/screens/sellLadder.ts) | [`app-sell-ladder.test.ts`](client/test/app-sell-ladder.test.ts), [`app-sell.test.ts`](client/test/app-sell.test.ts) |
| History that opens offline; the dollar value from Pyth's SOL/USD account | [`history.ts`](app/src/flow/history.ts), [`usd.ts`](client/src/usd.ts) | |
| The ladder from the command line, also through Jito bundles | [`scripts/ladder.ts`](scripts/ladder.ts), [`jito.ts`](client/src/jito.ts) | 15 mainnet orders from the script, two of them through Jito |
| The wallets verify the app's identity | [`assetlinks.json`](web/app/.well-known/assetlinks.json/route.ts) | [served here](https://rungbot.xyz/.well-known/assetlinks.json) |

### How it is tested

- **226 Rust tests** (counted Nov 28, 2026; 310 now, with the direct buy) load the program into LiteSVM. 17 of them run it against the real pump.fun and PumpSwap programs, dumped from mainnet by two scripts in `scripts/`; the others use stand-ins for the two venues ([`test-programs/`](test-programs/), test code only, never deployed).
- **240 client tests** (316 now), with byte-for-byte vectors from the Rust program.
- **23 orders on mainnet.** The phone on [rungbot.xyz](https://rungbot.xyz/) replays three of them step by step, each step linked to its transaction, next to a live counter of the program's events.
- **Devnet runs**, where the price can be moved on purpose to make a ladder climb or stop, are in [docs/RUNS.md](docs/RUNS.md#devnet-runs).

### The parts

| part | state |
|---|---|
| On-chain order program (`programs/rung/`) | on mainnet and devnet, same build, verified byte for byte after the deploy. Upgraded on Dec 9, 2026 with the direct buy. A fresh clone builds the binary that runs on mainnet: `cargo build-sbf --arch v3 --tools-version v1.58` gives `target/deploy/rung.so` with sha256 `fb528ed72287f7a8eb0fc18ff1c9c35ad6c7fc628d6dda70bb45e42dec7a721b`, the hash of the program read back from mainnet ([how it was compared](docs/TECHNICAL.md#deploy-rehearsal)). Buys on pump.fun bonding curves and on PumpSwap pools |
| Android app (`app/`) | works on mainnet on an Android 16 phone with Solflare, and on an Android 15 emulator: paste a token (also from a copied link), pick a mode, one wallet approval, live ladder, receipt, not-bought screen with a retry in the mode you pick, selling with the same ladder, history that opens offline |
| APK | [release v0.1.0](https://github.com/PRU-Blockchain/rung/releases/tag/v0.1.0): the mainnet build, signed with Rung's release key |
| Demo video | [on YouTube](https://youtu.be/rLzjiFoalLM), 2 minutes 38 seconds |
| Web page (`web/`) | live at https://rungbot.xyz/; the phone on the first screen replays three real mainnet orders of Nov 24, 2026, step by step; the counter is computed live from the program's mainnet events |
| TypeScript client (`client/`) and command-line script (`scripts/ladder.ts`) | build every instruction and run the ladder on devnet, on a local fork of mainnet and on mainnet |
| Tests | 226 Rust tests of the program and 240 client tests. 17 of the Rust tests run the program against the real pump.fun and PumpSwap programs, dumped from mainnet by two scripts in `scripts/`; further runs were made on a local fork of mainnet |
| Measurement scripts (`measure/`) | in the repository, with the tables they produced |

## It runs on mainnet

The program has been on Solana mainnet since Nov 24, 2026, at [`Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio`](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio) (the same address and the same build on devnet). It buys on pump.fun bonding curves and on a token's own PumpSwap pool.

Counted Nov 28, 2026 (the [page's counter](https://rungbot.xyz/) is live): **23 orders, 20 bought, 3 not bought, no double buy.** Fifteen orders went through the command-line script (13 bought) and eight through the Android app (7 bought, five of them on a real phone). Every order is the team's own test buy.

| what | outcome | paid vs. price seen |
|---|---|---|
| First buy, a PumpSwap pool, Tight | [1% try filled](https://explorer.solana.com/tx/2ZNEtvVpsiTVdcpgxoiBXBnTeknSoo1VhMwCmjhw4vHd4w7cCfP75BuQw74yf2buTXfhBKcXY7qQwYJyWj4kNt5U); Rung's fees 0.0000163 SOL | +0.00% |
| A pump.fun bonding curve, Tight | [1% try filled](https://explorer.solana.com/tx/GY6Y2LdzeJj1Zch3XFuTuXvvPVKroEGFAR2ZFqjEcsaCpCRuqHs8JAMuE1Fr2Tigrk1PQht6DH6L4KVgRRWwzQM) | +0.91% |
| A curve in its launch rush, five rungs up to 8% | 1%, 2%, 3% failed, [5% try filled](https://explorer.solana.com/tx/4W4dfEsypHZWpqMaCBq2PZDe2pVcVW3fkUxvtUsFWwurzfHvA3Tnen2pejFHvEmzDBz9oKKu2SQXwM9NEHsikJ3m) | +3.83% |
| A curve in its launch rush, Launch | [10% try filled](https://explorer.solana.com/tx/4QwNntuxY34rrZsd2obKp4NJrg1P7pnV3Wau825N3VtHpM1Pe3MdTW5astdrhqgNbbboyF5xwX7JZHZBQmmXzhxo); the order allowed up to 30% | +1.42% |
| A curve in its launch rush, Tight | price 8.4% above the price seen, cap 3%: three tries failed, [SOL refunded](https://explorer.solana.com/tx/4wQ8yDtGHnN79RfW1RopfpvPqqQxG3gnPrG33HzjgKBg7Lzcqt2bAmpAfH1TbSPHsj4Fwi5i8Y4TGsKnaaLeFprn) | not bought; cost 0.00003325 SOL |
| From the Android app, Phantom, Tight | [one approval](https://explorer.solana.com/tx/3qYNS2XSrWBWy8bv6GP8Lo34a98p2dQaRCHPqefiCovftyHifJ931Ay8dXi7x9UST1iLXTZUtfcVySvvvtYNcnrz), [1% try filled](https://explorer.solana.com/tx/3HAtsqWmr2gXKd6ywpYiWmJEiM7vej3gS7hwkALfCN955VB8AeXk7CtResvk6zyrDbvRdy5oY3CZ8xfSRkUsD6b3) two slots later | +0.01% |

Each failed try cost 6,000 lamports (a try on a bonding curve; 6,300 on a PumpSwap pool). On mainnet nobody on our side moved the price (the script refuses its price-moving test aid there); these are the trades of other people. <a id="mainnet-runs"></a><a id="devnet-runs"></a>All 23 mainnet orders with their transactions, and the devnet runs: [docs/RUNS.md](docs/RUNS.md).

## Measured on real trades

On Nov 24, 2026 we replayed 6,454 real mainnet buys. For each one: with the same SOL at the same moment, what would a single buy with a fixed slippage have done, and what would a Rung ladder have done?

*Fill* is the share of buys that would have bought. *Room* is the most a sandwich bot could take in the block where the buy fills, added up over all buys: a ceiling, not money that was taken.

| | fill | room |
|---|---|---|
| **Hyped launch** (first 60 seconds of the day's 11 busiest launches, 4,262 buys) | | |
| one buy at 20% | 92.9% | 323 SOL |
| Rung Launch 10 → 20 → 30% | 88.4% | 140 SOL |
| **Volatile, not the launch** (12 curves, 1,531 buys) | | |
| one buy at 20% | 94.3% | 125 SOL |
| Rung Launch 10 → 20 → 30% | 93.0% | 43.5 SOL |
| **Calm** (4 established pools, 661 buys) | | |
| one buy at 3% | 100% | 21.8 SOL |
| Rung Tight 1 → 2 → 3% | 100% | 4.7 SOL |

What buyers typed in the same windows: at launches a median of 13.3%, and 59% of buys had no limit at all; in the volatile windows 73% typed 20% or more.

- On a typical buy the price doesn't change; Rung makes the difference during attacks and spikes.
- Sandwich numbers are Bitquery's; our measurement shows the gap between the slippage typed and the slippage needed.
- Measured on three 13-minute windows from the week of Nov 19–22, 2026, 232,770 buys; 'manual buy' is a behaviour rule (at most three transactions in the window, one per block, no custom program).

Every figure with its sample size and caveat, our own measurement kept apart from other people's: [docs/NUMBERS.md](docs/NUMBERS.md). The scripts are in [`measure/`](measure/README.md), the replay report in [`measure/replay/results/replay-2026-11-24.md`](measure/replay/results/replay-2026-11-24.md).

## Who it is for

**People who buy memecoins by hand.** They paste a token address, pick a mode and approve once. They do not have to type a slippage number.

**Other apps.** The Android app is the showcase; the product is the on-chain program behind it. Wallets, Telegram bots and trading terminals can give their users the same ladder without writing an on-chain program of their own. The program is live on mainnet, the code is open, and the TypeScript client in the repository builds every instruction. Want it in your product? Write to us on X: [@rung_sol](https://x.com/rung_sol)

**Business model.** Rung earns a small share of every filled buy: buys made in our own app, and buys made in any Telegram bot, wallet or terminal that plugs Rung in. No fill, no fee. For comparison: pump.fun's own app takes a 0.45% platform fee per trade, on top of the venue's trading fee ([its fee page](https://pump.fun/docs/fees)). During the hackathon the share is zero; switching it on is the first item of the [roadmap](#roadmap).

## Roadmap

The next three months, in this order:


- **A fee field in the program.** A small share of a buy that fills, nothing from a buy that does not. This is what turns the business model on.
- **A kit for other interfaces.** Small wallets, Telegram bots and trading terminals can offer the ladder without writing and auditing a program of their own. The TypeScript client in [`client/`](client/) already builds every instruction; planned are a published package and a short guide.
- **The Solana dApp Store.** Rung is a native Android app; listing it there is the first place to meet buyers on mobile.
- **A bolder ladder** for buyers who want to be sure to buy. Today the program caps a ladder at 30%. In the [replay](measure/replay/results/replay-2026-11-24.md), 15 → 25 → 35 → 50% filled as often as one buy at 25% (launches: 95.0% against 94.8%) with about half the room in the block where it fills (191 against 390 SOL). It needs a program change.

## Why we built this

> When I was buying memecoins I got sandwiched a lot. Chasing coins at launch, I had no idea how to set slippage; so that I would not miss the token I typed something like 50%, and many times I bought far too high.
>
> I did not realise it at the time. But when the chance to build something on Solana came up, the first thing I thought was: could I solve this? So that is what I went for.
>
> We know this is a problem that can really be solved. And we want to solve it.
>
> — Buğra Yavaşcan

## Why Solana

The problem, the users and the money are here. This is where the hyped tokens launch: 96% of the sandwiches Bitquery counted on Solana were on pump.fun curves and PumpSwap. Both properties that make the ladder practical are here too: the result of a try is known in under a second, and a try that misses is cheap (its base is $0.0004).

Supporting number: over three years, sandwiches in the "protected" flow numbered 28.0M on Solana, 30,607 on Ethereum and 1,889 on Base (arXiv 2609.28115, a preprint that uses Bitquery's method).

What the code uses on Solana:

- **An Anchor program** with four instructions (`open_order`, `try_rung`, `refund`, `cancel`), one vault per user at a program-derived address, and events (`OrderOpened`, `OrderFilled`, `OrderRefunded`) the web counter is computed from.
- **Calls into pump.fun and PumpSwap** from the program (`buy_exact_quote_in_v3`, `buy_exact_quote_in_v2`), with the vault as the buyer, for Token-2022 and SPL Token mints. Both program addresses are fixed in the program; any other buy program is rejected.
- **Mobile Wallet Adapter** in the Android app, with the app's identity verified by the wallets through [`assetlinks.json`](https://rungbot.xyz/.well-known/assetlinks.json). Buys filled with Phantom, Solflare and Solana Mobile's mock wallet.
- **A one-time session key** per order that can only try that order's rungs or refund it.
- **Pyth's SOL/USD price account**, read by the app for the dollar value on the buy screen.
- **Jito bundles** in the command-line script (`--jito`): each try goes to Jito's block engine as a bundle of one transaction. Two mainnet buys so far.

## Architecture

```mermaid
flowchart LR
    U([Buyer]) --> APP["Android app<br/>app/"]
    CLI["Command-line script<br/>scripts/ladder.ts"]
    APP --- CL["TypeScript client<br/>client/"]
    CLI --- CL
    APP -- "Mobile Wallet Adapter:<br/>one approval" --> W["Wallet<br/>Phantom, Solflare"]
    W -- "open_order" --> P["Rung program<br/>programs/rung/"]
    CL -- "try_rung, refund<br/>signed by the one-time session key" --> P
    P <--> V[("Vault PDA<br/>one per user")]
    P -- "CPI buy_exact_quote_in_v3" --> PF["pump.fun<br/>bonding curve"]
    P -- "CPI buy_exact_quote_in_v2" --> PS["PumpSwap<br/>pool"]
    P -. "events" .-> WEB["Web page and counter<br/>web/"]
```

One order, step by step:

```mermaid
sequenceDiagram
    actor U as You
    participant A as Rung app
    participant W as Wallet
    participant P as Rung program
    participant V as Vault (PDA)
    participant F as pump.fun curve

    A->>F: read the curve: the price you saw, tokens expected
    A->>A: make a one-time session key, keep it in secure storage
    A->>U: If no rung fills, max fee: X SOL + approval fee set by your wallet
    U->>W: approve once
    W->>P: open_order (signed by your wallet, the only signature you give)
    P->>F: read the price again (start of the ladder)
    P->>V: amount + rent reserve go into the vault
    P->>A: small fee budget goes to the session key
    loop each rung when it is due, signed by the session key
        A->>P: try_rung(i)
        P->>P: check the rules again
        P->>F: buy_exact_quote_in_v3, vault is the buyer, min tokens set by the program
        alt price inside the rung
            F-->>V: tokens
            P->>U: tokens and leftover SOL, order filled
        else price above the rung
            F-->>P: fails, the whole try is undone, order stays open
        end
    end
    opt nothing filled
        A->>P: refund (or anyone after expiry)
        P->>U: all SOL back
    end
```

1. **Quote.** The app reads the pump.fun bonding curve and shows the price you saw and how many tokens your amount buys now.
2. **One approval.** The app makes a one-time session key for this buy and keeps it in the phone's secure storage (`expo-secure-store`). Your wallet then signs one transaction, `open_order`. It writes the order on chain (rungs, cap, amount, the tokens you expect at the price you saw, timing, the session key), moves the amount and a small rent reserve into a vault the program controls (a program-derived address per user; one open order per user), and sends the session key a small fee budget for the tries.
3. **The rungs.** The session key sends one `try_rung` per rung as it becomes due (4 slots apart in the devnet runs). The program buys through pump.fun's `buy_exact_quote_in_v3` with the vault as the buyer. If the price is above the rung, pump fails the transaction, nothing moves, the order stays open and only that try's fee is spent.
4. **Filled or refunded.** On a fill the tokens go to your token account and the SOL that was not spent goes back to your wallet, in the same transaction; the order is marked filled and every later try is rejected (`OrderFilled`). If no rung fills, the session key calls `refund` (anyone may call it once the order has expired) and the vault's SOL and the order account's rent go back to you. You can also `cancel` with your own wallet, which is a second approval. Afterwards the app sends what is left of the fee budget back to your wallet and deletes the session key.

### How does one approval cover every try?

Your wallet signs only the transaction that writes the order and its rules on chain. The tries are sent by the one-time session key tied to that order, and the program checks the rules again on every try:

- the signer is the session key written in the order;
- the order is still open and has not bought yet (at most one buy per order);
- the rung exists in the order, so it is not above the cap;
- the rung is due (`start slot + rung × window`) and the order has not expired;
- the fewest tokens the buy may return is computed by the program from the order, not by the key.

The session key cannot loosen any of these, cannot move the vault's SOL anywhere but to you, and holds only the fee budget.

**Two references.** The fewest tokens a rung may buy is the stricter of two limits: (1) the cap measured from the price you saw when you tapped Buy, so no buy is ever more than your cap above that price; (2) the rung measured from the price the program read from the curve when the order landed on chain, which is where the ladder starts.

**The program measures the buy itself.** After pump returns, the program checks the increase in the vault's token account against the rung's minimum, and checks that the SOL that left the vault is at most the order amount plus a small rent allowance (0.0025 SOL). It does not take pump's word for either.

**Fees.** Before you approve, the app shows **"If no rung fills, max fee: X SOL"**. On a bonding curve each try costs 6,000 lamports whether it buys or not, so three rungs cost at most 18,000 lamports (0.000018 SOL). The number on the buy screen also covers the refund and the return of unused fees: 0.00002825 SOL for three rungs on a curve, 0.00002915 SOL on a PumpSwap pool. The command-line script signs the order itself, so its number adds that transaction's fee: 0.00003325 SOL in the mainnet run above. The formula, and what each wallet adds to the approval, are in [docs/TECHNICAL.md](docs/TECHNICAL.md#fees).

## Security

**unaudited, use small amounts.** The program went through two separate code reviews; neither reported a critical or high finding, and the fixes they led to are covered by tests ([`review_fixes.rs`](programs/rung/tests/review_fixes.rs), [`review2_extras.rs`](programs/rung/tests/review2_extras.rs)).

| | |
|---|---|
| Your SOL waits in a vault only the program can move | It can leave in two ways only: into the one buy you approved, or back to your wallet |
| The phone turns off or the app closes | Once the order expires, `refund` returns the SOL to you. Anyone may call it; the app calls it when it opens again |
| The one-time key | It can only try this order's rungs, only when a rung is due and only up to your cap. The tokens go to you; the key cannot withdraw from the vault or loosen the rules, and it never holds more than the fee budget (at most 0.002 SOL) |
| Limits built into the program | 0.001 to 0.5 SOL per order, one open order per user, a cap of at most 30%, and only pump.fun and PumpSwap as buy programs |
| Upgrade authority | Held by the team (the wallet that deployed the program) |

- Rung does not chase the price: when the price runs past your cap it does not buy and the SOL comes back. A buyer who must get in picks Launch or a wider custom ladder.
- Works with pump.fun bonding curves and a token's own (canonical) PumpSwap pool, for SPL Token and Token-2022 mints.
- Used on an Android 16 phone with Solflare and on the Android emulator with Phantom.

The full reference: [docs/TECHNICAL.md](docs/TECHNICAL.md#security-and-limits).

## Before the event and during it

The event runs Nov 27–29, 2026. The line is commit [`b48b0fb`](https://github.com/PRU-Blockchain/rung/commit/b48b0fb) (Nov 27, 00:45 UTC+3), the last one before our first working session of Nov 27: everything up to it was done before the event, the commits after it during the event days.

**Before** (the measurement on Nov 22; the repository from Nov 23 up to that commit): the measurement of 232,770 buys; the order program and its tests; the deploy to mainnet on Nov 24 and the first mainnet runs; the replay of 6,454 real buys; the Android app on the emulator, with its first mainnet buys; the web page with the counter; the domain and the wallets' verification of the app.

**During (from Nov 27):**

- selling with the same ladder, and Buy | Sell tabs in the app;
- a new not-bought screen, with a retry in the mode you pick;
- the token address pasted with one tap, also from a copied link; the buy screen opens with the last amount and mode;
- custom rungs typed in boxes with the app's own keypad;
- a smaller deposit: the rent of accounts that already exist is no longer sent with the order, and the buy screen shows the number the wallet will show;
- wallet fixes: instant disconnect, a clear message for a wrong account, a balance check after connecting;
- the signed release and the published APK (v0.1.0), and the first buys, a not-bought order with its retry, and a sale on a real phone;
- on the web page: the demo phone follows the app's screens, "Technical details", "Build Rung into your app";
- the demo video (Nov 28).

## Run the classic ladder yourself

<a id="tests"></a><a id="setup"></a>

Toolchain versions and setup: [docs/TECHNICAL.md](docs/TECHNICAL.md#setup).

The test commands and today's counts are in [Run it yourself](#run-it-yourself) above. To run the tests against the real pump.fun and PumpSwap programs, dump them first (read-only mainnet snapshots): `node scripts/fetch-pump-fixtures.mjs && node scripts/fetch-pumpswap-fixtures.mjs`. The client tests do not need a build (the program's IDL is committed in [`idl/rung.json`](idl/rung.json)).

The ladder from the command line (it uses the client's `npm install` from above), on devnet unless told otherwise:

```bash
client/node_modules/.bin/tsx scripts/ladder.ts --find-mint
client/node_modules/.bin/tsx scripts/ladder.ts --mint <MINT> --amount 0.01 --mode tight --dry-run
```

Drop `--dry-run` to send real devnet transactions from a devnet keypair you fund yourself. The script refuses mainnet unless it is told `--mainnet`, and then its rules are tighter: [docs/RUNS.md](docs/RUNS.md#command-line-devnet-unless-told-otherwise).

| path | what |
|---|---|
| `programs/rung/` | the order program and its tests |
| `client/` | TypeScript client: addresses, instruction builders, quote, fee budget, the sender that tries the rungs |
| `idl/` | the program's IDL (`rung.json`), for anyone building against the program |
| `app/` | Android app (React Native + Expo); building it from source: [`app/README.md`](app/README.md) |
| `web/` | the web page (Next.js, on Vercel) |
| `measure/` | the scripts behind the measured numbers and their results |
| `docs/` | [runs](docs/RUNS.md), [numbers](docs/NUMBERS.md), [technical reference](docs/TECHNICAL.md) (fees, wallets, addresses, toolchain versions, tests against the real programs and a mainnet fork); [pump.fun and PumpSwap interface notes](docs/PUMP-INTERFACE.md) |

## Sources

- Bitquery, Solana sandwich attacks: https://bitquery.io/investigations/solana-sandwich-attacks
- CryptoSlate on Bitquery's estimate: https://cryptoslate.com/solana-sandwich-bots-took-29-7-million-before-costs-bitquery-estimates/
- TokenPost: https://www.tokenpost.com/news/technology/24728
- arXiv 2609.28115 (preprint): https://arxiv.org/abs/2609.28115
- Jupiter, slippage: https://developers.jup.ag/docs/swap/advanced/slippage
- OKX DEX FAQs: https://web3.okx.com/help/okx-dex-faqs
- pump.fun public docs and IDL: https://github.com/pump-fun/pump-public-docs
- pump.fun fees: https://pump.fun/docs/fees

## License

MIT. See [LICENSE](LICENSE).
