<p align="center"><img src="web/public/rung-icon.png" width="84" alt="Rung icon: a ladder"></p>

# Rung — stop guessing slippage. Stop feeding sandwich bots.

**Rung is an on-chain order program and Android app that finds the lowest slippage that fills, for people who buy pump.fun and PumpSwap tokens by hand on Solana.**

On Solana, set slippage too wide and a sandwich bot takes the gap; set it too tight and your buy fails. Rung finds the lowest slippage that fills: it tries 1% first, climbs only to your cap, and buys once. One approval.

Your wallet signs one order; the SOL waits in a vault that only the program can move; a one-time key made on your phone sends the tries and cannot take anything out of the vault; the program allows one buy and sends the SOL back if nothing fills. 1% is the first rung of Tight; Normal starts at 2%, Fast at 5%, Launch at 10%, and you can set your own rungs.

- 2 out of 3 manual buys set more than 5× the slippage they needed (median typed 20%, needed 1.1%).
- 1 in 4 manual buys had no slippage protection at all.
- On established tokens, 97% of buys fill on the first 1% try.

*Our measurement: 3 windows, 232,770 buys, Nov 2026; what was typed is read from the chain, fills are simulated on those real buys ([samples and method](docs/NUMBERS.md)).*

| | |
|---|---|
| Demo video | [YouTube, 2:24](https://youtu.be/H-a8bBl0X3Y) |
| Live demo | [rungbot.xyz](https://rungbot.xyz/): replays three real mainnet orders, with a live counter of the program's events |
| Program ID | [`Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio`](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio) on Solana mainnet; the same address and build on [devnet](https://explorer.solana.com/address/Ej2bWTwgPULuni3RVS7Krg1cNYrm5Em5WqfMcUVJUhio?cluster=devnet) |
| Android app | [APK, release v0.1.0](https://github.com/PRU-Blockchain/rung/releases/tag/v0.1.0) (mainnet build) |
| On mainnet so far | 23 orders, 20 bought, 3 not bought with the SOL returned, no double buy: [every order with its transactions](docs/RUNS.md#all-23-mainnet-orders) |
| Integrates | pump.fun bonding curves and PumpSwap pools (calls from the program), Mobile Wallet Adapter, Pyth, Jito bundles |
| Team | [Buğra Yavaşcan](https://github.com/mryavascann) and [Marwa İpek](https://github.com/mrvipek259-ui), PRU Blockchain |
| Event and license | Dev3pack Global Hackathon, Nov 27–29, 2026 · [MIT](LICENSE) |

<p align="center"><a href="https://youtu.be/H-a8bBl0X3Y"><img src="docs/shots/video-cover.png" width="640" alt="Rung demo video on YouTube, 2 minutes 24 seconds"></a><br><a href="https://youtu.be/H-a8bBl0X3Y">▶ Watch the video (2:24)</a></p>

<p align="center">
  <img src="docs/shots/app-34-buy-mainnet.png" width="250" alt="Rung buy screen on mainnet: Buy and Sell tabs, the token Catecoin, the mode Tight 1% to 2% to 3%, the amount 0.01 SOL, the max fee line and the Buy once button">
  <img src="docs/shots/app-25-climb-dark.png" width="250" alt="Rung ladder: try 1% missed, try 2% bought 1.49% above the price you saw, try 3% not needed">
  <img src="docs/shots/app-35-history-mainnet.png" width="250" alt="Rung history: a mainnet buy of Catecoin on its PumpSwap pool, Tight mode, filled on the 1% try, with the price seen, the price paid, the fees and links to the approval, the try and the fee return">
</p>

*The Android app: the buy screen on mainnet; the ladder climbing (a devnet test order: the 1% try missed, the 2% try bought); a mainnet buy in the app's history, each step linked to its transaction ([the same order in the table below](#it-runs-on-mainnet)).*

## Check it in two minutes

1. **Open [rungbot.xyz](https://rungbot.xyz/).** The phone on the page replays three real mainnet orders step by step, each step linked to its transaction. Under "Technical details" a counter is computed from the program's mainnet events.
2. **Watch a ladder climb on mainnet.** One [order](https://explorer.solana.com/tx/3cvQRfmNxPJ1vh8ckz8jPBzYDq6xFtwboxZcn5Rr9q49XFEaNrHdLBdZgi3ar86odTUGqtVPm2M9bzt7hknH1rKp), signed once by the wallet. The 1%, 2% and 3% tries failed as the price ran; the [5% try bought](https://explorer.solana.com/tx/4W4dfEsypHZWpqMaCBq2PZDe2pVcVW3fkUxvtUsFWwurzfHvA3Tnen2pejFHvEmzDBz9oKKu2SQXwM9NEHsikJ3m), 3.83% above the price seen when the order was sent. The order allowed up to 8%.
3. **Watch an order that refuses to buy.** By the time this [order](https://explorer.solana.com/tx/4A7ztAKgT1y32ajVq3fciAdzTXE9hokaRNTPKaiw1SUXfCChFtyo9nfqLRNwc6LGDy9zN5gV2uGP7pK2HYmCWoAD) landed, the price was 8.4% above the price seen and the cap was 3%. Three tries failed, the [refund](https://explorer.solana.com/tx/4wQ8yDtGHnN79RfW1RopfpvPqqQxG3gnPrG33HzjgKBg7Lzcqt2bAmpAfH1TbSPHsj4Fwi5i8Y4TGsKnaaLeFprn) returned the SOL, and the wallet ended 0.00003325 SOL lower: the "max fee" the script printed before the order, to the lamport.
4. **Try the app.** Install the [APK](https://github.com/PRU-Blockchain/rung/releases/download/v0.1.0/rung-0.1.0-mainnet.apk) on an Android phone (64-bit ARM) that has Solflare or Phantom, paste a pump.fun token address, pick a mode, approve once. The APK is signed with Rung's release key. It is the mainnet build and uses real SOL; an order can be as small as 0.001 SOL.
5. **No phone at hand?** [Run the ladder from the command line](#run-it-yourself) with `--dry-run`: it prints the plan and sends nothing.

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

The app sells the same way: one approval, the tightest try first. (A sale is one approval that signs one sale per rung, sent straight to pump.fun or PumpSwap; the order program handles buys.)

## How Rung is different

**In one sentence: other tools pick one slippage number for you and send one transaction; Rung tries the tightest number first and climbs, and an on-chain program, not the app, enforces the cap and the single buy.**

Does this already exist on Solana? In what we read, no:

- **Wallets and trading terminals** ask for one number. The settings screens of Axiom and Photon come set to 20% for buys (our own reading), and in our measurement a quarter of manual buys had no protection at all.
- **Jupiter's slippage estimator (RTSE)** estimates one number when the order is built and writes it into the transaction; for memecoins its documentation suggests a fixed, wider value ([Jupiter docs](https://developers.jup.ag/docs/swap/advanced/slippage)). One number, one transaction.
- **Private sending** (Jito bundles, wallet "MEV protection") changes how a transaction travels, not the limit inside it. Rung can use it too (`--jito` in the script).

What is new in Rung is the order itself: one approval writes a ladder on chain (rungs, cap, amount, the price you saw), a one-time key may only try those rungs in order, and the program refuses a second buy and returns the SOL if no rung fills. Because the rules live in the program, any wallet, Telegram bot or terminal can offer the same ladder without asking its users to trust a server.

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

### Test doubles, recordings and test aids

So that nothing here is taken for more than it is:

- **Test doubles.** [`test-programs/`](test-programs/) holds stand-ins for pump.fun and PumpSwap that the Rust tests load into LiteSVM. They are never deployed. 17 of the 226 Rust tests run against the real pump.fun and PumpSwap programs instead, once two scripts in `scripts/` have dumped them from mainnet; in a clone without those dumps the 17 return at once.
- **A recording.** The phone on [rungbot.xyz](https://rungbot.xyz/) replays three mainnet orders of Nov 24, 2026; every step links to the real transaction. The counter under "Technical details" is live.
- **A test aid.** On devnet the script can move the price on purpose (`--push-pct`) to make a ladder climb or stop; the script refuses it on mainnet, and the devnet runs that used it are marked in [docs/RUNS.md](docs/RUNS.md#devnet-runs). The ladder screenshot at the top is such a devnet order.
- **A test wallet.** On devnet the emulator uses Solana Mobile's mock wallet; on mainnet the buys were approved in Phantom and Solflare.
- **Fixed on purpose.** The addresses of pump.fun and PumpSwap are constants in the program; any other buy program is rejected.
- **Every mainnet order so far is the team's own test buy.**

### The parts

| part | state |
|---|---|
| On-chain order program (`programs/rung/`) | on mainnet and devnet, same build, verified byte for byte after the deploy. A fresh clone builds the same binary: `anchor build` gives `target/deploy/rung.so` with sha256 `f29024e97072e82642f5bf0fc5b197b6fb0fd2e03f4c91b473b5827d35738acc`, the hash of the program read back from mainnet ([how it was compared](docs/TECHNICAL.md#deploy-rehearsal)). Buys on pump.fun bonding curves and on PumpSwap pools |
| Android app (`app/`) | works on mainnet on an Android 16 phone with Solflare, and on an Android 15 emulator: paste a token (also from a copied link), pick a mode, one wallet approval, live ladder, receipt, not-bought screen with a retry in the mode you pick, selling with the same ladder, history that opens offline |
| APK | [release v0.1.0](https://github.com/PRU-Blockchain/rung/releases/tag/v0.1.0): the mainnet build, signed with Rung's release key |
| Demo video | [on YouTube](https://youtu.be/H-a8bBl0X3Y), 2 minutes 24 seconds |
| Web page (`web/`) | live at https://rungbot.xyz/; the phone on the first screen replays three mainnet orders of Nov 24, 2026 (recorded, not live); the counter is computed from the program's mainnet events |
| TypeScript client (`client/`) and command-line script (`scripts/ladder.ts`) | build every instruction and run the ladder on devnet, on a local fork of mainnet and on mainnet |
| Tests | 226 Rust tests of the program and 240 client tests. 17 of the Rust tests run the program against the real pump.fun and PumpSwap programs, once two scripts in `scripts/` have dumped them from mainnet (without the dumps they return at once); further runs were made on a local fork of mainnet |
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

*Fill* is the share of buys that would have bought. *Room* is the most a sandwich bot could take in the block where the buy fills, added up over all buys: a ceiling, not money that was taken. A bot that also moves the price before the order opens can take up to the ladder's cap instead; the [report](measure/replay/results/replay-2026-11-24.md) gives that second reading for every row.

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

The first minute of the day's busiest launches is the hardest case: Tight fills 52.1% there (against 80–81% over the first two minutes of all launches in the three-window measurement), which is why the app suggests Launch on a young token.

What buyers typed in the same windows: at launches a median of 13.3%, and 59% of buys had no limit at all; in the volatile windows 73% typed 20% or more.

- On a typical buy the price doesn't change; Rung makes the difference during attacks and spikes.
- Sandwich numbers are Bitquery's; our measurement shows the gap between the slippage typed and the slippage needed.
- Measured on three 13-minute windows from the week of Nov 19–22, 2026, 232,770 buys; 'manual buy' is a behaviour rule (at most three transactions in the window, one per block, no custom program).

Every figure with its sample size and caveat, our own measurement kept apart from other people's: [docs/NUMBERS.md](docs/NUMBERS.md). The scripts are in [`measure/`](measure/README.md), the replay report in [`measure/replay/results/replay-2026-11-24.md`](measure/replay/results/replay-2026-11-24.md).

## Who it is for

**People who buy memecoins by hand.** They paste a token address, pick a mode and approve once. They do not have to type a slippage number.

**Other apps.** The Android app is the showcase; the product is the on-chain program behind it. Wallets, Telegram bots and trading terminals can give their users the same ladder without writing an on-chain program of their own. The program is live on mainnet, the code is open, and the TypeScript client in the repository builds every instruction. Want it in your product? Write to us on X: [@yavascan](https://x.com/yavascan)

**Business model (planned, not in the program yet).** Rung earns a small share of every filled buy: buys made in our own app, and buys made in any Telegram bot, wallet or terminal that plugs Rung in. No fill, no fee. For comparison: pump.fun's own app takes a 0.45% platform fee per trade, on top of the venue's trading fee ([its fee page](https://pump.fun/docs/fees)). Today the share is zero and the program has no fee field; adding it is the first item of the [roadmap](#roadmap).

## Roadmap

Not built yet. The next three months, in this order:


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

## Security and limits

**unaudited, use small amounts.** The program went through two code reviews by a separate AI code-review agent with read-only access; those are reviews, not an audit. Neither reported a critical or high finding, and what they changed is in the tests ([`review_fixes.rs`](programs/rung/tests/review_fixes.rs), [`review2_extras.rs`](programs/rung/tests/review2_extras.rs)).

| what happens | what follows |
|---|---|
| The phone turns off, the app crashes or is sent to the background, the session key is lost | Once the order expires, `refund` returns the SOL to you. Anyone may call it; the app calls it when it opens again. SOL and the order's rent can only go to your wallet |
| The session key is stolen | The thief can only call `try_rung` for this order, only when a rung is due and only up to your cap. Tokens still go to you; the key cannot withdraw from the vault and cannot loosen the rules. It can, however, trigger the buy at a bad price up to your cap. It can spend at most the fee budget on the key (0.002 SOL per order at most) |
| A bug in the program | The SOL in the vault is at risk. Limits: at most 0.5 SOL per order, one open order per user, tests, a small program |
| Upgrade authority | Held by the team (the wallet that deployed the program) |

- At most 0.5 SOL per order; at least 0.001 SOL. The highest cap any order can set is 30%.
- Rung does not chase the price: when the price runs past the cap it does not buy. A buyer who must get in picks Launch or a wider custom ladder.
- Tried on an Android 16 phone and on the Android emulator.
- Buys on pump.fun bonding curves and on a token's own (canonical) PumpSwap pool paired with SOL. Other pools and cashback pools: no.

The full table and what the two reviews changed: [docs/TECHNICAL.md](docs/TECHNICAL.md#security-and-limits).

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

## Run it yourself

<a id="tests"></a><a id="setup"></a>

Toolchain versions and setup: [docs/TECHNICAL.md](docs/TECHNICAL.md#setup).

```bash
anchor test                                  # 226 Rust tests of the program (LiteSVM)
(cd client && npm install && npm test)       # 240 client tests
```

Both were run in a fresh clone on Nov 28, 2026: every test passed. `cargo test` reports 226 for the program: 225 written tests and the one Anchor generates for the program ID. To run the 17 tests against the real pump.fun and PumpSwap programs, dump them first (read-only mainnet snapshots): `node scripts/fetch-pump-fixtures.mjs && node scripts/fetch-pumpswap-fixtures.mjs`. The client tests do not need a build (the program's IDL is committed in [`idl/rung.json`](idl/rung.json)).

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
