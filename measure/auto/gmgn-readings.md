# GMGN's "Auto" slippage: 20 readings, 5 Dec 2026

"GMGN's Auto" in the measurements is the slippage that GMGN's buy panel shows as "Slippage: Auto X%", used as one try.
It was read on 5 Dec 2026, 09:43–09:55 UTC, on 20 token pages (`gmgn.ai/sol/token/<mint>`): the settings row of the buy
panel was opened and the value read from the page text. No wallet was connected and no buy was made. The tokens came from
GMGN's own "New pair" and "Picks" lists (JUP and Bonk by their known addresses).

## The readings

As shown on the page; "Pool" is the page's "Liq" figure.

| Token | Age | Market cap | Pool ("Liq") | Auto |
|---|---|---|---|---|
| FERSPE | 53 s | $29.8K | 4.2K | 30.0% |
| SpaceX | 2 min | $1.6K | 3.5K | 30.0% |
| $CAT | 2 min | $1.7K | 3.5K | 30.0% |
| QCAT | 3 min | $560K | 1.0K | 30.0% |
| SOOTS | 3 min | $99 | 3.4K | 30.0% |
| NO | 2 h | $160K | 31.8K | 30.0% |
| bro | 7 h | $146K | 32.6K | 30.0% |
| P=NIS | 9 h | $709K | 64.8K | 30.0% |
| Warren | 3 days | $208K | 58K | 30.0% |
| MoonBoy | 7 days | $421K | 76.4K | 30.0% |
| NIO | 44 days | $1.02M | 117.4K | 9.5% |
| Pois | 436 days | $1.75M | 119.2K | 9.5% |
| CLAUDIA | 59 days | $8.08M | 409.7K | 9.5% |
| MASK | 72 days | $11.7M | 420K | 5.5% |
| ANSEM | 171 days | $15.2M | 621K | 5.5% |
| CATE | 131 days | $16.5M | 1.2M | 5.5% |
| STONK | 89 days | $34.0M | 757K | 5.5% |
| USELESS | 573 days | $70.5M | 2.1M | 2.5% |
| Bonk | 1,457 days | $154M | 102.7K | 2.5% |
| JUP | 89 days (as shown) | $1.28B | 381K | 2.5% |

## The four-step table derived from them

All 20 readings fit four steps by market cap; age does not explain them (Pois, 436 days: 9.5%; MASK, 72 days: 5.5%).

| Market cap | Auto slippage |
|---|---|
| below about $1M | 30% |
| $1M to $10M | 9.5% |
| $10M up to a threshold between $34M and $70.5M | 5.5% |
| above that threshold | 2.5% |

The readings leave three gaps in which the exact step edge is not seen: $709K–$1.02M, $8.08M–$11.7M and $34.0M–$70.5M.

## How the replays use it

The replay scripts apply this table as `mcapTol` (in `scripts/olcu-ek22-tavan.mjs`, `scripts/cgk4-replay.mjs` and
`scripts/olcu-verify-fresh.mjs`): 30% below $1M, 9.5% below $10M, 5.5% below $50M, 2.5% from $50M up. $50M is the
edge chosen inside the $34.0M–$70.5M gap. The market cap of a buy is its seen price × 1,000,000,000 tokens × the
window's SOL/USD price (`measure/windows.json` for November; for 8 Dec, from the window's CoinGecko data, see `--dir`
in `scripts/cgk4-replay.mjs`). The one try is signed at the seen price, lands 3 slots after the approval and fills if
the landing price is within the table's slippage.
