# pump / PumpSwap interface reference ("fixed SOL → at least N tokens" buy via CPI)

- **Source:** https://github.com/pump-fun/pump-public-docs, commit `bc35796152027d2744ca02066d305438e34b67e7`
  (2026-11-20T21:34:02Z, "docs: protocol fee recipient rotation, 8 new fee recipients for pump and PumpSwap, cut off November 25").
- **Extraction date:** 2026-11-23.
- **Warning:** This file was extracted from the source on 2026-11-23. **Compare it against the current IDL again before writing code.**
- Rule: addresses, orders, seeds, codes and versions are exactly as written in the source. Anything that is not in the source is marked "not in the source".
  Lines labelled "Outside the source" are general Solana knowledge, not pump documentation.
- Flags: W = writable, S = signer, OPT = optional. In the IDL, no buy instruction has an `optional` account.
  The order in the account lists is 0-based; citations such as "BUY.md #16", "TRADE_V3 #9" use the document's own 1-based numbering.
## 0. Addresses
| What | Address | Source |
|---|---|---|
| pump program | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` | `idl/pump.json` `address` |
| PumpSwap program | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` | `idl/pump_amm.json` `address` |
| Pump Fees program | `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ` | IDL `fee_program.address` |
| pump `Global` | `4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf` (`["global"]`) | PUMP_PROGRAM_README |
| PumpSwap `GlobalConfig` | `ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw` (`["global_config"]`) | PUMP_SWAP_README, PUMP_SWAP_TRADE_V2 |
| pump `fee_config` | `8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt` | TRADE_V3 |
| PumpSwap `fee_config` | `5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx` | PUMP_SWAP_TRADE_V2 |
| Token-2022 | `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` | BUY.md, TRADE_V3 |
| Associated Token Program | `ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL` | IDL |
| Wrapped SOL mint | `So11111111111111111111111111111111111111112` | README, TRADE_V3 |

IDL `metadata`: both IDLs have `"version":"0.1.0","spec":"0.1.0"` (no other information about the program version is in the source).
PDA seed notation: `"text"` = constant bytes (ASCII), `acc:x` = the key of account x, `prog=` = the program it is derived under
(if not written, the instruction's own program). The 32-byte constant in the `fee_config` seed, converted to base58, is
`6EF8rr…F6P` for pump and `pAMMBa…XEA` for PumpSwap (i.e. `[b"fee_config", <program_id>]`, `prog=` Pump Fees).
## A. pump (bonding curve) buy instructions
| Instruction | Discriminator (dec) | hex | Arguments (in order) | Account count |
|---|---|---|---|---|
| `buy` | `[102,6,61,18,1,218,235,234]` | `66063d1201daebea` | `amount: u64`, `max_sol_cost: u64`, `track_volume: OptionBool`, `partial_fill: OptionBool` | 16 |
| `buy_exact_sol_in` | `[56,252,116,8,158,223,205,95]` | `38fc74089edfcd5f` | `spendable_sol_in: u64`, `min_tokens_out: u64`, `track_volume: OptionBool`, `partial_fill: OptionBool` | 16 |
| `buy_v2` | `[184,23,238,97,103,197,211,61]` | `b817ee6167c5d33d` | `amount: u64`, `max_sol_cost: u64`, `partial_fill: OptionBool` | 27 |
| `buy_exact_quote_in_v2` | `[194,171,28,70,104,77,91,47]` | `c2ab1c46684d5b2f` | `spendable_quote_in: u64`, `min_tokens_out: u64`, `partial_fill: OptionBool` | 27 |
| `buy_v3` | `[7,5,29,196,245,23,101,80]` | `07051dc4f5176550` | `amount: u64`, `max_sol_cost: u64`, `partial_fill: OptionBool` | 17 |
| `buy_exact_quote_in_v3` | `[225,247,80,30,213,179,132,136]` | `e1f7501ed5b38488` | `spendable_quote_in: u64`, `min_tokens_out: u64`, `partial_fill: OptionBool` | 17 |

`OptionBool` in the IDL is `{"kind":"struct","fields":["bool"]}`. TRADE_V3: `partial_fill` "May be left off the end of the instruction data."
There is **no** instruction named `buy_exact_sol_in_v2`; in v2/v3 the "exact in" counterpart is `buy_exact_quote_in_v*`.
### A1. `buy` and `buy_exact_sol_in` (same 16 accounts)
Order (0-based; `[flag]`; PDA seed):
0 `global` [-] `["global"]` · 1 `fee_recipient` [W] · 2 `mint` [-] · 3 `bonding_curve` [W] `["bonding-curve", acc:mint]` ·
4 `associated_bonding_curve` [W] `[acc:bonding_curve, acc:token_program, acc:mint]` prog=ATA ·
5 `associated_user` [W] **no seed** · 6 `user` [**W S**] · 7 `system_program` [-] `1111…1111` ·
8 `token_program` [-] **no fixed address** · 9 `creator_vault` [W] `["creator-vault", acc:bonding_curve.creator]` ·
10 `event_authority` [-] `["__event_authority"]` · 11 `program` [-] `6EF8rr…F6P` ·
12 `global_volume_accumulator` [-] `["global_volume_accumulator"]` · 13 `user_volume_accumulator` [W] `["user_volume_accumulator", acc:user]` ·
14 `fee_config` [-] `["fee_config", <pump id>]` prog=`acc:fee_program` · 15 `fee_program` [-] `pfeeUx…VjZ`

IDL `docs` — `buy`: "Buys tokens from a bonding curve." `buy_exact_sol_in` (verbatim):
```text
Given a budget of spendable SOL, buy at least min_tokens_out tokens.
Fees are deducted from spendable_sol_in.

# Quote formulas
Where:
- total_fee_bps = protocol_fee_bps + creator_fee_bps (creator_fee_bps is 0 if no creator)
- floor(a/b) = a / b (integer division)
- ceil(a/b) = (a + b - 1) / b

SOL → tokens quote
To calculate tokens_out for a given spendable_sol_in:
1. net_sol = floor(spendable_sol_in * 10_000 / (10_000 + total_fee_bps))
2. fees = ceil(net_sol * protocol_fee_bps / 10_000) + ceil(net_sol * creator_fee_bps / 10_000) (creator_fee_bps is 0 if no creator)
3. if net_sol + fees > spendable_sol_in: net_sol = net_sol - (net_sol + fees - spendable_sol_in)
4. tokens_out = floor((net_sol - 1) * virtual_token_reserves / (virtual_sol_reserves + net_sol - 1))

Reverse quote (tokens → SOL)
To calculate spendable_sol_in for a desired number of tokens:
1. net_sol = ceil(tokens * virtual_sol_reserves / (virtual_token_reserves - tokens)) + 1
2. spendable_sol_in = ceil(net_sol * (10_000 + total_fee_bps) / 10_000)

Rent
Separately make sure the instruction's payer has enough SOL to cover rent for:
- creator_vault: rent.minimum_balance(0)
- user_volume_accumulator: rent.minimum_balance(UserVolumeAccumulator::LEN)
```
**Hidden extra accounts (caution):** `docs/BREAKING_FEE_RECIPIENT.md` (28 April upgrade): "Add any one of the 8 new fee
recipients at the end of the buy and sell instructions." / "This new account should be added AFTER the bonding-curve-v2
account" / "Buy instructions should have 18 accounts in total". So the old `buy` = 16 IDL accounts + `bonding_curve_v2` +
buyback recipient = 18. The **seeds of the `bonding_curve_v2` account are not in the source** (it is named only in error 6074 `InvalidBondingCurveV2`
and in the `sell` docs). This makes the old `buy`/`buy_exact_sol_in` risky for CPI.
### A2. `buy_v2` and `buy_exact_quote_in_v2` (same 27 accounts)
("ATA(o,tp,m)" = `[acc:o, acc:tp, acc:m]` prog=ATA program)
0 `global` [-] `["global"]` · 1 `base_mint` [-] · 2 `quote_mint` [-] (SOL pair: WSOL mint) · 3 `base_token_program` [-] not fixed ·
4 `quote_token_program` [-] not fixed · 5 `associated_token_program` [-] `ATokenGP…8knL` · 6 `fee_recipient` [W] ·
7 `associated_quote_fee_recipient` [W] ATA(fee_recipient, quote_token_program, quote_mint) · 8 `buyback_fee_recipient` [W] ·
9 `associated_quote_buyback_fee_recipient` [W] ATA(buyback_fee_recipient, quote_token_program, quote_mint) ·
10 `bonding_curve` [W] `["bonding-curve", acc:base_mint]` · 11 `associated_base_bonding_curve` [W] ATA(bonding_curve, base_token_program, base_mint) ·
12 `associated_quote_bonding_curve` [W] ATA(bonding_curve, quote_token_program, quote_mint) · 13 `user` [**W S**] ·
14 `associated_base_user` [W] **no seed** · 15 `associated_quote_user` [W] no seed ·
16 `creator_vault` [W] `["creator-vault", acc:bonding_curve.creator]` · 17 `associated_creator_vault` [W] ATA(creator_vault, quote_token_program, quote_mint) ·
18 `sharing_config` [-] `["sharing-config", acc:base_mint]` prog=`pfeeUx…VjZ` · 19 `global_volume_accumulator` [-] `["global_volume_accumulator"]` ·
20 `user_volume_accumulator` [W] `["user_volume_accumulator", acc:user]` · 21 `associated_user_volume_accumulator` [W] ATA(user_volume_accumulator, quote_token_program, quote_mint) ·
22 `fee_config` [-] `["fee_config", <pump id>]` prog=`acc:fee_program` · 23 `fee_program` [-] `pfeeUx…VjZ` · 24 `system_program` [-] ·
25 `event_authority` [-] `["__event_authority"]` · 26 `program` [-] `6EF8rr…F6P`

IDL account docs: #15 "canonical SPL associated-token PDA. Validated in handlers via `validate_user_quote_token_account`
for non-legacy mints; ignored for legacy (SOL) trades."; #18 "...the account is intentionally not deserialized here
because it may be uninitialized for mints that have not created a fee sharing config..."

The IDL has no instruction-level `docs` for the v2 instructions. BUY.md v2 SOL costs: #8 "ATA rent if missing", #11
"Rent top-up to make the account data length 115 bytes if it is smaller", #17 "Rent-exempt top-up if needed", #18 "ATA
rent if missing", #21 "Rent for 137-byte account if missing: 0.0018444 SOL", #22 "ATA rent if missing".
README (SOL pairs): "the following accounts are only Anchor seed constrained to the quote mint and do not need to be
initialized for the instruction to work: `associated_quote_fee_recipient`, `associated_quote_buyback_fee_recipient`,
`associated_quote_bonding_curve`, `associated_quote_user`, `associated_creator_vault`, `associated_user_volume_accumulator`".
### A3. `buy_v3` and `buy_exact_quote_in_v3` (same 17 accounts)
(in parentheses: quotes from the TRADE_V3 table)
0 `global` [-] `["global"]` · 1 `base_mint` [-] · 2 `quote_mint` [-] ("For SOL-paired coins pass wrapped SOL") ·
3 `base_token_program` [-] not fixed ("Token-2022 (…) for `create_v2` coins, SPL Token for older coins.") ·
4 `quote_token_program` [-] not fixed ("SPL Token for wrapped SOL and USDC.") ·
5 `bonding_curve` [W] `["bonding-curve", acc:base_mint]` ("Small rent top-up if the account still has an older, shorter layout. Paid by `user`.") ·
6 `associated_base_bonding_curve` [W] ATA(bonding_curve, base_token_program, base_mint) ·
7 `associated_quote_bonding_curve` [W] ATA(bonding_curve, quote_token_program, quote_mint) (for a SOL pair "it is not used and does not need to exist") ·
8 `user` [**W S**] ("Transaction signer and trader.") ·
9 `associated_base_user` [W] **no seed** ("User's token account for `base_mint`. **Must exist.** The trade does not create it.") ·
10 `associated_quote_user` [W] no seed (for a SOL pair "pass the user's wrapped SOL ATA address; it is not used and does not need to exist.") ·
11 `user_volume_accumulator` [W] `["user_volume_accumulator", acc:user]` ("Created if missing, paid by `user`." / "Rent for a 137-byte account if missing: 0.0018444 SOL") ·
12 `fee_config` [-] `["fee_config", <pump id>]` prog=`pfeeUx…VjZ` (fixed; address `8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt`) ·
13 `buyback_fee_recipient` [W] (for a SOL pair, one of the 8 buyback wallets; "Never created by the trade. **Must exist.**") ·
14 `system_program` [-] `11111111111111111111111111111111` · 15 `event_authority` [-] `["__event_authority"]` ·
16 `program` [-] `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`

In v3, `fee_recipient`, `creator_vault`, `fee_program`, `global_volume_accumulator`, `sharing_config` are **absent**: fees
stay on the curve (`BondingCurve.protocol_fees`, `creator_fee`) and are paid out later with `sweep_*`.
## B. PumpSwap (AMM) buy instructions
| Instruction | Discriminator | hex | Arguments | Accounts |
|---|---|---|---|---|
| `buy` | `[102,6,61,18,1,218,235,234]` | `66063d1201daebea` | `base_amount_out: u64`, `max_quote_amount_in: u64`, `track_volume: OptionBool` | 23 |
| `buy_exact_quote_in` | `[198,46,21,82,180,217,232,112]` | `c62e1552b4d9e870` | `spendable_quote_in: u64`, `min_base_amount_out: u64`, `track_volume: OptionBool` | 23 |
| `buy_v2` | `[184,23,238,97,103,197,211,61]` | `b817ee6167c5d33d` | `base_amount_out: u64`, `max_quote_amount_in: u64` | 17 |
| `buy_exact_quote_in_v2` | `[194,171,28,70,104,77,91,47]` | `c2ab1c46684d5b2f` | `spendable_quote_in: u64`, `min_base_amount_out: u64` | 17 |

(The discriminators are the same bytes as pump's; they are told apart by the program ID.)
### B1. `buy` and `buy_exact_quote_in` (same 23 accounts)
0 `pool` [W] · 1 `user` [**W S**] · 2 `global_config` [-] · 3 `base_mint` [-] rel=pool · 4 `quote_mint` [-] rel=pool ·
5 `user_base_token_account` [W] no seed · 6 `user_quote_token_account` [W] no seed · 7 `pool_base_token_account` [W] rel=pool ·
8 `pool_quote_token_account` [W] rel=pool · 9 `protocol_fee_recipient` [-] ·
10 `protocol_fee_recipient_token_account` [W] ATA(protocol_fee_recipient, quote_token_program, quote_mint) ·
11 `base_token_program` [-] not fixed · 12 `quote_token_program` [-] not fixed · 13 `system_program` [-] ·
14 `associated_token_program` [-] `ATokenGP…8knL` · 15 `event_authority` [-] `["__event_authority"]` · 16 `program` [-] `pAMMBa…XEA` ·
17 `coin_creator_vault_ata` [W] ATA(coin_creator_vault_authority, quote_token_program, quote_mint) ·
18 `coin_creator_vault_authority` [-] `["creator_vault", acc:pool.coin_creator]` · 19 `global_volume_accumulator` [-] `["global_volume_accumulator"]` ·
20 `user_volume_accumulator` [W] `["user_volume_accumulator", acc:user]` · 21 `fee_config` [-] `["fee_config", <pump_amm id>]` prog=`acc:fee_program` ·
22 `fee_program` [-] `pfeeUx…VjZ`

IDL `docs` — `buy`: "For cashback coins, optionally pass user_volume_accumulator_wsol_ata as remaining_accounts[0]. If
provided and valid, the ATA will be initialized if needed." `buy_exact_quote_in` (verbatim):
```text
Given a budget of spendable_quote_in, buy at least min_base_amount_out
Fees will be deducted from spendable_quote_in

f(quote) = tokens, where tokens >= min_base_amount_out

Make sure the payer has enough SOL to cover creation of the following accounts (unless already created):
- protocol_fee_recipient_token_account: rent.minimum_balance(TokenAccount::LEN)
- coin_creator_vault_ata: rent.minimum_balance(TokenAccount::LEN)
- user_volume_accumulator: rent.minimum_balance(UserVolumeAccumulator::LEN)

For cashback coins, optionally pass user_volume_accumulator_wsol_ata as remaining_accounts[0].
If provided and valid, the ATA will be initialized if needed.
```
BREAKING_FEE_RECIPIENT (AMM): "Add 2 new accounts in this order at the end: One of the 8 fee recipients. ( Second last
account, readonly) / Quote mint ATA for fee recipient. ( Last account, mutable )" and "These 2 new accounts should be
added AFTER the pool-v2 account". The **seeds of `pool_v2` are not in the source** (only error 6062 `InvalidPoolV2`).
### B2. `buy_v2` and `buy_exact_quote_in_v2` (same 17 accounts, "no remaining accounts")
0 `pool` [W] ("Small rent top-up if … older, shorter layout. Paid by `user`.") · 1 `user` [**W S**] ("Transaction signer and trader.") ·
2 `global_config` [-] (`ADyA8h…JKqw`) · 3 `base_mint` [-] rel=pool · 4 `quote_mint` [-] rel=pool (WSOL in a SOL pool) ·
5 `user_base_token_account` [W] no seed ("**Must exist.** The trade does not create it.") ·
6 `user_quote_token_account` [W] no seed ("For SOL pools this is a wrapped SOL account. **Must exist.**") ·
7 `pool_base_token_account` [W] rel=pool · 8 `pool_quote_token_account` [W] rel=pool · 9 `base_token_program` [-] not fixed ·
10 `quote_token_program` [-] not fixed · 11 `system_program` [-] ·
12 `user_volume_accumulator` [W] `["user_volume_accumulator", acc:user]` ("Created if missing, paid by `user`.") ·
13 `fee_config` [-] `["fee_config", <pump_amm id>]` prog=`pfeeUx…VjZ` (`5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx`) ·
14 `buyback_fee_recipient` [W] (the buyback wallet's `quote_mint` ATA; "Never created by the trade. **Must exist.**") ·
15 `event_authority` [-] `["__event_authority"]` · 16 `program` [-] `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`

Pool PDA (PUMP_SWAP_README): `["pool", index, creator, baseMint, quoteMint]`; the IDL buy instruction has no seed for `pool`.
## C. Which instruction?
**The source contains no single "use this one for CPI" recommendation.** Statements found:

- README (v2 announcement): "We are moving to this new unified interface and would urge all integrations to switch to these
  instructions to future proof their setup." (old `buy` → `buy_v2`/`buy_exact_quote_in_v2`)
- BUY.md: "**New, smaller version:** `buy_v3` and `buy_exact_quote_in_v3` do the same buy with 17 accounts instead of 27.
  … `buy_v2` keeps working unchanged."
- TRADE_V3: "Use them for any coin paired with SOL, USDC or a pump coin. Mayhem coins work too. Cashback coins are the one
  exception: a v3 trade on a cashback coin fails with `CashbackCoinNotSupported` (6094), so keep using v2 for those." /
  "The v2 and legacy instructions keep working unchanged."
- The CPI_README example is written around `buy_v2` ("For CPI into pump's `buy_v2`, `sell_v2`, or any other pump instruction").
- No buy instruction carries a "deprecated" note. What is deprecated: cashback mode (new coins cannot be created), `withdraw`.

| | `buy_exact_sol_in` | `buy_exact_quote_in_v2` | `buy_exact_quote_in_v3` |
|---|---|---|---|
| IDL accounts | 16 (+ 2 extra remaining per the docs, seeds unknown) | 27 | 17 |
| `fee_recipient` required | yes (affected by the 25 November rotation) | yes | no |
| `creator_vault` (rent) | yes, `rent.minimum_balance(0)` | yes + ATA | no |
| `user_volume_accumulator` (rent, paid by user) | yes | yes | yes |
| buyback recipient | remaining (BREAKING) | #8/#9 | #13, must exist |
| Cashback coin | works | works | **fails with 6094** |
| Mayhem coin | `partial_fill` | `partial_fill` (needs a reserved fee recipient) | works, `partial_fill` only in mayhem |
| Large buy that completes the curve | `NotEnoughTokensToBuy` / `partial_fill` | same | synthetic migration (continues at the pool price) |
| Where the fee goes | paid immediately | paid immediately | stays on the curve, sweep |

The decision is yours; the source says all three work. (v2 mayhem: "choose one of the reserved fee recipients as `feeRecipient`".)
## D. Buyer (user) = vault PDA
The source contains **no statement at all** saying "user can / cannot be a PDA". The documents define `user` as "Transaction signer and trader"
(TRADE_V3 #9, PUMP_SWAP_TRADE_V2 #2); the IDL has only `signer: true, writable: true`.

1. **Is `user` W+S?** Yes, in every buy instruction examined (`buy`/`buy_exact_sol_in` #6, v2 #13, v3 #8, AMM #1).
   **How the SOL is pulled:** the source has no "system transfer" wording. Only: README "Trading and transfer will
   continue to happen with native SOL for these coins"; BUY.md #16 "native SOL is used for the transfer". On the AMM side
   SOL is not native: `user_quote_token_account` "For SOL pools this is a wrapped SOL account. **Must exist.**"
   → PumpSwap needs a funded WSOL token account owned by the vault PDA.
   *Outside the source:* an account used as `from` with the system program must be system-owned and hold no data; our vault recipe satisfies this.
2. **Constraint on `associated_user` / `associated_base_user`:** the IDL has **no seed/relation**, only W. Whether the handler checks
   mint/owner, and whether it must be an ATA, is **not in the source**. The name and BUY.md #15 ("User's associated
   token account for `base_mint`, using `base_token_program`") imply that an ATA is expected. The quote side is explicit:
   "canonical SPL associated-token PDA. Validated in handlers…". **Is it created:** no — TRADE_V3 "**Must exist.** The
   trade does not create it."; PumpSwap v2 is the same. Rust SDK `buy_v2_instructions` "prepends the user's base/quote ATA
   creates" (i.e. the ATA has to be created beforehand with a separate instruction). Safe path: `ATA(owner = vault PDA, mint, base_token_program)`.
3. **Accounts whose rent `user` pays:** `user_volume_accumulator` (every version; "Created if missing, paid by `user`",
   "Rent for a 137-byte account if missing: 0.0018444 SOL") · `creator_vault` (`buy`/`buy_exact_sol_in`
   "rent.minimum_balance(0)", v2 "Rent-exempt top-up if needed", absent in v3) · `bonding_curve` top-up (v2 "115 bytes if
   it is smaller", v3 "Paid by `user`") · v2 ATAs "ATA rent if missing" (not needed for a SOL pair according to the README) ·
   AMM v1: `protocol_fee_recipient_token_account`, `coin_creator_vault_ata`, `user_volume_accumulator` (B1 quote).
   The document notes are quoted verbatim in A1 ("Separately make sure the instruction's payer has enough SOL to cover rent for: …") and B1.
   Error: 6040 `BuyNotEnoughSolToCoverRent`. *Outside the source:* these account creations need `user`'s signature inside the CPI; with `invoke_signed`
   the signing authority carries over to inner CPIs. The vault must hold SOL equal to the buy amount + these rents + its own rent exemption.
4. **`user_volume_accumulator`:** seed `["user_volume_accumulator", user]` — tied to the buyer, a separate PDA in pump and in PumpSwap
   ("They share a seed `"user_volume_accumulator"` with the program ID being the only difference", CASHBACK README).
   There is a separate instruction: `init_user_volume_accumulator` (in both programs), disc `[94,6,202,115,255,96,232,183]`, no arguments,
   accounts: `payer` [W S], `user` [-], `user_volume_accumulator` [W] `["user_volume_accumulator", acc:user]`,
   `system_program`, `event_authority`, `program`. → **the payer can differ from `user`, and `user` does not sign**
   (according to the IDL flags). If it is created in advance, this rent is not charged during the buy. Closing: `close_user_volume_accumulator` (4 accounts) exists.
5. **CPI guide (CPI_README.md) — verbatim:**
```rust
use anchor_lang::prelude::*;

declare_id!("7enkT8uLQrwKYSRMrazjr1YZPT7unToAtwdLMWa2QLYY");
declare_program!(pump);

#[program]
pub mod example_cpi_program {
    use super::*;

    pub fn buy_v2(ctx: Context<BuyV2>, amount: u64, max_sol_cost: u64) -> Result<()> {
        pump::cpi::buy_v2(
            CpiContext::new(
                ctx.accounts.program.to_account_info(),
                pump::cpi::accounts::BuyV2 {
                    global: ctx.accounts.global.to_account_info(),
                    // ... all pump BuyV2 accounts, same order ...
                    program: ctx.accounts.program.to_account_info(),
                },
            ),
            amount,
            max_sol_cost,
        )?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct BuyV2<'info> {
    /// CHECK: passed straight to pump
    pub global: UncheckedAccount<'info>,
    // ... fields in the same order as pump::cpi::accounts::BuyV2 ...
    #[account(mut)]
    pub user: Signer<'info>,
    // ...
    /// CHECK: pump program; CPI target
    pub program: UncheckedAccount<'info>,
}
```
```rust
use pump_rust_client::state::BondingCurve;

#[derive(Accounts)]
pub struct BuyV2<'info> {
    // ...
    pub bonding_curve: Account<'info, BondingCurve>,
    // ...
}
```
```toml
[features]
idl-build = [
    "anchor-lang/idl-build",
    "anchor-spl/idl-build",
    "pump-rust-client/idl-build",
]

[dependencies]
pump-rust-client = { version = "...", path = "..." }
```
   Guide rules: "Your wrapper's `Accounts` struct must mirror pump's `BuyV2` account order exactly"; for a typed account
   "import the type from `pump_rust_client::state`, **not** from `declare_program!(pump)`'s generated
   `pump::accounts` module"; "`pump_rust_client::state` types are wrapped in `AccountWrapper`, which zero-pads short
   buffers so older on-chain accounts (e.g. pre-existing `BondingCurve`s) still deserialize. The raw IDL type does not,
   and will fail on legacy accounts." Source code: `src/account_wrapper.rs`.
   Note: the example has `user: Signer` — in our case `user` is the vault PDA, so it cannot be a signer of the outer instruction; `UncheckedAccount`
   + `CpiContext::new_with_signer` is needed (*outside the source*; the guide has no PDA example).
6. **`pump_rust_client`:** `pump-rust-client` on crates.io. The documents say 0.4.1 (README, TRADE_V3); the latest on crates.io is
   **0.5.0** (2026-10-19; 0.4.1 2026-10-13). License MIT, `rust_version` 1.89, edition 2021, `repository` field empty
   (no git repository found). Dependencies (same for 0.5.0 and 0.4.1): `anchor-lang >=0.31, <2` (features `event-cpi,
   init-if-needed, allow-missing-optionals`), `anchor-spl >=0.31, <2`, `solana-program >=2.1.21` (no upper bound),
   optional `solana-sdk`/`solana-client >=2.1.21, <3`, `spl-token =7.0.0`, `spl-token-2022 =6.0.0`. Features:
   `idl-build = ["anchor-lang/idl-build","anchor-spl/idl-build"]`, `client`, `local-validator`. Anchor 1.1.2 is within the range
   (`<2`); resolution compatibility with solana 3.x must be verified by compiling.
## E. Account layouts (IDL `types`, in order) and discriminators
| Account | Discriminator | Fields |
|---|---|---|
| `BondingCurve` (pump) | `[23,183,248,55,96,216,172,96]` | `virtual_token_reserves u64, virtual_quote_reserves u64, real_token_reserves u64, real_quote_reserves u64, token_total_supply u64, complete bool, creator pubkey, is_mayhem_mode bool, is_cashback_coin bool, quote_mint pubkey, creator_fee_bps u64, can_edit_creator_fee bool, is_holder_reward bool, creator_fee u64, protocol_fees u64, depth u8, initial_virtual_quote_reserves u64, post_complete_base_out u64, post_complete_quote_in u64` |
| `Global` (pump) | `[167,232,232,177,200,108,114,127]` | `initialized bool, authority pubkey, fee_recipient pubkey, initial_virtual_token_reserves u64, initial_virtual_sol_reserves u64, initial_real_token_reserves u64, token_total_supply u64, fee_basis_points u64, withdraw_authority pubkey, enable_migrate bool, pool_migration_fee u64, creator_fee_basis_points u64, fee_recipients [pubkey;7], set_creator_authority pubkey, admin_set_creator_authority pubkey, create_v2_enabled bool, whitelist_pda pubkey, reserved_fee_recipient pubkey, mayhem_mode_enabled bool, reserved_fee_recipients [pubkey;7], is_cashback_enabled bool, buyback_fee_recipients [pubkey;8], buyback_basis_points u64, initial_virtual_quote_reserves u64, whitelisted_quote_mints [pubkey;1], creator_fee_configurable bool, max_configurable_creator_fee_bps u64, holder_reward_claim_authority pubkey, is_holder_reward_enabled bool, max_curve_depth u8` |
| `FeeConfig` (Pump Fees; same in both IDLs) | `[143,52,146,187,219,123,76,155]` | `bump u8, admin pubkey, flat_fees Fees, fee_tiers Vec<FeeTier>, stable_fee_tiers Vec<FeeTier>, exotic_flat_fees Fees` — `Fees{lp_fee_bps u64, protocol_fee_bps u64, creator_fee_bps u64}`, `FeeTier{market_cap_lamports_threshold u128, fees Fees}` |
| `UserVolumeAccumulator` (pump) | `[86,255,112,14,102,53,154,250]` | `user pubkey, needs_claim bool, total_unclaimed_tokens u64, total_claimed_tokens u64, current_sol_volume u64, last_update_timestamp i64, has_total_claimed_tokens bool, cashback_earned u64, total_cashback_claimed u64, stable_cashback_earned u64, total_stable_cashback_claimed u64` |
| `UserVolumeAccumulator` (AMM) | same | the first 9 fields of the pump one (the two `stable_*` fields are absent) |
| `GlobalVolumeAccumulator` | `[202,42,246,43,142,190,30,255]` | `start_time i64, end_time i64, seconds_in_a_day i64, mint pubkey, total_token_supply [u64;30], sol_volumes [u64;30]` |
| `Pool` (AMM) | `[241,154,109,4,17,177,109,188]` | `pool_bump u8, index u16, creator pubkey, base_mint pubkey, quote_mint pubkey, lp_mint pubkey, pool_base_token_account pubkey, pool_quote_token_account pubkey, lp_supply u64, coin_creator pubkey, is_mayhem_mode bool, is_cashback_coin bool, virtual_quote_reserves i128, creator_fee_bps u64, can_edit_creator_fee bool, is_holder_reward bool, protocol_fees u64, creator_fees u64` |
| `GlobalConfig` (AMM) | `[149,8,156,202,160,252,176,217]` | `admin pubkey, lp_fee_basis_points u64, protocol_fee_basis_points u64, disable_flags u8, protocol_fee_recipients [pubkey;8], coin_creator_fee_basis_points u64, admin_set_coin_creator_authority pubkey, whitelist_pda pubkey, reserved_fee_recipient pubkey, mayhem_mode_enabled bool, reserved_fee_recipients [pubkey;7], is_cashback_enabled bool, buyback_fee_recipients [pubkey;8], buyback_basis_points u64, boost_authority pubkey, boost_enabled bool, creator_fee_configurable bool, max_configurable_creator_fee_bps u64` |

Short (old) accounts: "accounts written before a field existed are shorter; read the missing trailing fields as `0` /
`false` / `Pubkey::default()`" (PUMP_PROGRAM_README). `BondingCurve.quote_mint` is `Pubkey::default()` for SOL pairs.
**For the price:** curve → `virtual_token_reserves`, `virtual_quote_reserves` (README: "Renamed `virtual_sol_reserves` to
`virtual_quote_reserves`"; the `buy_exact_sol_in` docs still use the old name), `real_token_reserves`, `complete`.
AMM → `pool_base_token_account.amount` and `effective_quote_reserves = pool_quote_token_account.amount +
Pool::virtual_quote_reserves` (`i128`, "can be **negative**"; README note of 30 September).
## F. Fees and quoting
- Fee source: FEE_PROGRAM_README — if `feeConfig != null`, from `fee_tiers` by market cap (`calculateFeeTier`),
  otherwise pump `global.feeBasisPoints` / `global.creatorFeeBasisPoints`, AMM `lpFeeBasisPoints` /
  `protocolFeeBasisPoints` / `coinCreatorFeeBasisPoints`. On the AMM, a non-canonical pool → `feeConfig.flatFees`.
  Curve market cap: `virtualSolReserves * mintSupply / virtualTokenReserves`; pool: `quoteReserve * baseMintSupply / baseReserve`.
  v3/AMM v2: "The fee schedule is read from the Pump Fees `fee_config` account directly."
- Basis points: the tier values are **not in the source as text** (only in the `docs/fees.png` image). Old examples:
  pump `fee_basis_points == 100 bps`, `creator_fee` "set to `0`" (PUMP_PROGRAM_README); AMM "`lp_fee_basis_points == 20
  bps` and `protocol_fee_basis_points == 5 bps`" (PUMP_SWAP_README). These are not the current tiers; read `FeeConfig` from the chain.
- Buyback share: `Global.buyback_basis_points` / `GlobalConfig.buyback_basis_points`; in v3 and AMM v2 "still paid in the trade".
- Curve SOL→token formula: the `buy_exact_sol_in` docs in A1. For a v3 buy that goes past the curve, SYNTHETIC_MIGRATION:
  `out = floor((in - 1) * pool_base / (pool_quote + in - 1))`, `pool_base = associated_base_bonding_curve.amount - remaining`,
  `pool_quote = real_quote_reserves + curve_quote - Global.pool_migration_fee` (SOL pair). "The bonding curve fee schedule applies to each part separately."
- AMM: the source has **no** explicit SOL→token formula; only "`f(quote) = tokens, where tokens >= min_base_amount_out`" and
  "Price against the effective quote reserves". SDK functions: Rust `buy_quote_bonding_curve_v3_sol_in`,
  `buy_quote_bonding_curve_v3_token_out`; TS `getBuyV3TokenAmountFromQuoteAmount`.
## G. Errors (relevant ones)
**pump:** 6002 `TooMuchSolRequired` "slippage: Too much SOL required to buy the given amount of tokens." ·
6005 `BondingCurveComplete` "The bonding curve has completed and liquidity migrated to raydium." · 6020 `BuyZeroAmount` "Buy zero amount" ·
6021 `NotEnoughTokensToBuy` "Not enough tokens to buy" · 6040 `BuyNotEnoughSolToCoverRent` "Buy: Not enough SOL to cover for rent exemption." ·
6042 `BuySlippageBelowMinTokensOut` "Slippage: Would buy less tokens than expected min_tokens_out" · 6048 `MayhemModeDisabled` (no message) ·
6061 `WrongBuybackFeeRecipientsCount` "buyback fee recipients require exactly 8 remaining accounts (or none)" ·
6072 `MissingCashbackAccounts` "Cashback trade is missing the required remaining accounts" ·
6074 `InvalidBondingCurveV2` "bonding_curve_v2 remaining account is missing or invalid" ·
6094 `CashbackCoinNotSupported` "v3 trades do not support cashback coins; use the v2 instructions" ·
6097 `FeeConfigTooShort` "The fee config account is shorter than its initialize size" ·
6107 `QuoteCurveAwaitingMigration` "A quote-chain coin's curve is complete but not yet migrated; retry once migrate_v2 creates its pool"

**AMM:** 6004 `ExceededSlippage` (no message) · 6020 `DisabledBuy` (no message) ·
6039 `BuyNotEnoughQuoteTokensToCoverFees` "buy: Not enough quote tokens to cover for fees." ·
6040 `BuySlippageBelowMinBaseAmountOut` "buy: slippage - would buy less tokens than expected min_base_amount_out" ·
6041 `MayhemModeDisabled` (no message) · 6059 `MissingCashbackAccounts` "Cashback trade is missing the required remaining accounts" ·
6062 `InvalidPoolV2` "pool_v2 remaining account is missing or invalid" ·
6079 `CashbackCoinNotSupported` "v2 trades do not support cashback coins; use the v1 instructions" ·
6080 `MayhemPoolNotSupported` "v2 trades do not support mayhem-mode pools; use the v1 instructions" ·
6083 `FeeConfigTooShort` "The fee config account is shorter than its initialize size"

Contradiction: PUMP_SWAP_TRADE_V2 says "Mayhem pools work too", while AMM error 6080 says "v2 trades do not support mayhem-mode pools".
Also, the AMM has no "rent not covered" error; pump has only 6040.
## H. Token program
- TRADE_V3 #4: "Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) for `create_v2` coins, SPL Token for older coins."
  BUY.md #4: "For `create_v2` coins this is Token-2022". IDL `create_v2` docs: "Creates a new spl-22 coin and bonding curve."
- BUY.md (TS): "For legacy coins where the base mint uses the legacy SPL Token Program, pass `TOKEN_PROGRAM_ID` as both
  the base `tokenProgram` and `quoteTokenProgram`."
- In the buy instructions, `token_program` / `base_token_program` / `quote_token_program` are **not fixed addresses** (no
  `address` in the IDL) → they must be chosen at runtime from the mint's owner; they also enter the ATA derivation.
- PUMP_PROGRAM_README still says "creating SPL coins" (old text).
## I. Difference from the 22 November copy
`pump.json`, `pump_amm.json`, `CPI_README.md`, `PUMP_PROGRAM_README.md`, `PUMP_SWAP_README.md`, `FAQ.md`: **byte-for-byte
identical** (`cmp`). **No** change in the instruction/account lists. Files that were read but were not in the 22 November copy:
TRADE_V3, BUY, PUMP_SWAP_TRADE_V2, SYNTHETIC_MIGRATION, FEE_RECIPIENTS, FEE_RECIPIENT_ROTATION, BREAKING_FEE_RECIPIENT, main README.
## J. Additional warnings
- **25 November fee recipient rotation:** "After **November 25**, only the 8 new ones work." The new list is in the README
  (`2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp`, `DrcDxWxLi3i7Yd7cTyCyd44DE7pwS9BvFxSsPx1c7XTv`,
  `EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm`, `Fso3Ggq2Um1pQT6Uzq8wDicgRh62vANYZUT8uqJd2fXh`,
  `BWNNnhN6id5j71h5wfkzmXjnV2fgF9zA61FqGJJjnakw`, `Eh7hTLi6iMbT55jAEYVgtN5QaSb6z9Ytzwxs2LGG5qg4`,
  `3Mqk6qHEj7r3TFNFYjCP85a5venbp2mefYQTSKVVchBC`, `A3cm36KqisUXVTSRCK6VQ7kvXLene4gsbQedhcd5MujQ`).
  Buyback recipients (for v3 #13, FEE_RECIPIENTS): `5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD`, `9M4giFFMxmFGXtc3feFzRai56WbBqehoSeRE5GK7gf7`,
  `GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL`, `3BpXnfJaUTiwXnJNe7Ej1rcbzqTTQUvLShZaWazebsVR`, `5cjcW9wExnJJiqgLjq7DEG75Pm6JBgE1hNv4B2vHXUW6`,
  `EHAAiTxcdDwQ3U4bU6YcMsQGaekdzLS3B5SmYo46kJtL`, `5eHhjP8JaYkz83CWwvGU2uMUXefd3AazWGx4gpcuEEYD`, `A7hAgCzFw14fejgCp387JUJRMNyz4j89JKnhtKU8piqW`.
  The "Normal Fee Recipients" table in `docs/FEE_RECIPIENTS.md` still shows the **old** addresses. The reserved and buyback
  lists do not change. v3 / AMM v2 do not take a `fee_recipient`, so they are not affected; `buy`, `buy_exact_sol_in`, `buy_v2`, AMM v1 are affected.
- FAQ: for CU, "it is recommended to use a static big enough CU limit like `100_000`" (the BUY.md Rust example uses 400_000).
- Not in the source: the handler checks on `associated_user`, the `bonding_curve_v2` / `pool_v2` seeds, any note about a PDA
  buyer, the text of the current fee tiers, the number `UserVolumeAccumulator::LEN` (only "137-byte").
## K. Verified for the PumpSwap buy
- **Date/source:** 2026-11-23. `pump-public-docs` `bc35796` (same as above; the latest commit on GitHub). Experiment: the real PumpSwap
  binary (`solana program dump`, 10,485,715 bytes) + a copy of mainnet accounts, inside LiteSVM (`programs/rung/tests/real_pumpswap.rs`;
  fixture `scripts/fetch-pumpswap-fixtures.mjs`). Source transaction
  `48MSMXM7p8aYBXomNtDL1mpY51bZCtRsYt942FiCoCa4jvXauCao3LqEcXjEuuafKXe1SksGP3eo5x84Kd5j2cuF` (slot 473074709, `buy_exact_quote_in_v2`),
  mint `76fFhcA142kf9gdg11ahYTmEiZnPXokxJkcF1axupump` (Token-2022), account copy at slot 473075789. "Experiment" lines are not documentation;
  they are the behavior of that binary at that time.
### K1. Canonical pool derivation
- `pool_authority = PDA(["pool-authority", mint], 6EF8rr…F6P)`: the `pool_authority` seeds of pump IDL `migrate` #10 and `migrate_v2` #11
  (no `program` field → under pump's own program).
- `pool = PDA(["pool", [0,0], pool_authority, base_mint, quote_mint], pAMMBa…XEA)`: the seeds of `migrate` #9 / `migrate_v2` #10
  (`[0,0]` = index 0, u16 LE; `program` = `pump_amm`). In `migrate`, `quote_mint` = `wsol_mint` (`So111…112`).
  PUMP_SWAP_README: "pools created using Pump program `migrate` instruction use a `CANONONICAL_POOL_INDEX == 0`".
  FEE_PROGRAM_README: `isPumpPool(baseMint, poolCreator) = pumpPoolAuthorityPda(baseMint) == pool.creator` (not `coin_creator`).
- The pool's token accounts (`migrate_v2` #17/#18): `pool_base_token_account = ATA(pool, base_token_program, base_mint)`,
  `pool_quote_token_account = ATA(pool, quote_token_program, quote_mint)`; both are recorded in the `Pool` account.
- **Proof (mainnet, getAccountInfo):** mint `76fF…pump` → `pool_authority` `EBTqQ1g8NSPXorW6HcerzQABkdRmqrXXwMBLgSq3VRiX` →
  derived pool `C4E4jTqFXTsCYD2UvRTXmSDDjrMuLZtwrnxNJo9XYUJr` = the `pool` in the transaction; owner `pAMMBa…XEA`, discriminator `Pool`,
  `creator` = `EBTq…VRiX`, `index` = 0, `quote_mint` = WSOL, length 301 bytes (current layout 287 bytes; the excess is `extend_account`).
  The same derivation is tested with fixed values in `tests/mock_pump_amm.rs` `canonical_pool_derivation_matches_the_mainnet_pool`.
- Other PDAs (matched the fixture in the experiment): `global_config` `["global_config"]` (pAMM) = `ADyA8h…JKqw`; `fee_config`
  `["fee_config", pAMM id]` (Pump Fees) = `5PHirr…Tjx`; `event_authority` `["__event_authority"]` (pAMM) =
  `GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR`; `user_volume_accumulator` `["user_volume_accumulator", user]` (pAMM).
### K2. `buy_exact_quote_in_v2`: arguments and 17 accounts (who supplies each in the Rung design)
The arguments are only `spendable_quote_in: u64`, `min_base_amount_out: u64` (IDL; **no** `track_volume`). The data is 24 bytes; the mainnet
transaction's data is also 24 bytes (`c2ab1c46684d5b2f` + 2×u64). Flags are from the IDL.

| # | Account | Flag | In Rung |
|---|---|---|---|
| 0 | `pool` | W | fixed by the program: `canonical_pool(order.mint)` |
| 1 | `user` | W S | fixed by the program: the vault PDA (`invoke_signed`) |
| 2 | `global_config` | - | supplied by the session key; PumpSwap verifies it |
| 3 | `base_mint` | - | fixed by the program: `order.mint` (IDL `relations: pool`) |
| 4 | `quote_mint` | - | fixed by the program: WSOL (IDL `relations: pool`) |
| 5 | `user_base_token_account` | W | fixed by the program: `ATA(vault, token_program, mint)` = `vault_token_account` |
| 6 | `user_quote_token_account` | W | fixed by the program: `ATA(vault, SPL Token, WSOL)`; the program creates, funds and closes it |
| 7 | `pool_base_token_account` | W | supplied by the session key; PumpSwap compares it with `Pool` (`relations`) |
| 8 | `pool_quote_token_account` | W | supplied by the session key; same |
| 9 | `base_token_program` | - | fixed by the program: the `token_program` account |
| 10 | `quote_token_program` | - | fixed by Rung: SPL Token (because it is called with the vault's signature, no other program is accepted) |
| 11 | `system_program` | - | fixed address in the IDL |
| 12 | `user_volume_accumulator` | W | supplied by the session key; PumpSwap verifies it by seed (`user` = vault) |
| 13 | `fee_config` | - | supplied by the session key; fixed seed in the IDL |
| 14 | `buyback_fee_recipient` | W | supplied by the session key; the WSOL account of one of the 8 listed wallets |
| 15 | `event_authority` | - | supplied by the session key; verified by seed |
| 16 | `program` | - | fixed by the program: `pAMMBa…XEA` (`WrongBuyProgram`) |
### K3. Experiment results (real PumpSwap binary)
- **SOL is required as WSOL:** a plain wallet created its WSOL ATA, transferred `amount`, wrapped it with `sync_native`, then bought: the WSOL account
  decreased by exactly `spendable_quote_in` (`amount = 0`, only its rent remained). `quote_amount_in` in the event = the amount spent (T1).
- **`user_volume_accumulator`:** created during the buy if missing, owned by PumpSwap, **137 bytes**, rent paid **by `user`** (T1: 1,346,200 lamports,
  at mainnet rent). In Rung `user` = vault → the vault pays.
- **`pool` rent top-up:** no payment for a pool at the current length. When the pool was truncated to 261 bytes, the buy grew it to 287 bytes and `user`
  paid the difference (132,080 lamports) (T9). Today's mainnet pool is 301 bytes; an extra cost for the vault only with old pools.
- **`buyback_fee_recipient`:** a listed wallet's non-existent WSOL ATA → **6027** `AccountTypeNotSupported`; the WSOL account of a wallet not on
  the list → **6053** `BuybackFeeRecipientNotAuthorized` (T8). "Must exist" and "one of the 8 on the list" are correct.
- **ATA requirement:** PumpSwap accepted both a non-ATA WSOL account of the buyer (owned by the buyer) and a non-ATA base account
  (T7). That [5]/[6] are ATAs is **Rung's rule, not PumpSwap's** (to pin the address).
- **Slippage error:** `min_base_amount_out` = quoted amount + 1 → **6040** (`0x1798`, `BuySlippageBelowMinBaseAmountOut`), the WSOL stays
  where it is; = quoted amount → passes, exactly that many tokens (T5).
- **Transaction size:** CU limit + `try_rung` (10 fixed + 17 accounts, Token-2022 mint) legacy transaction **917 bytes / 24 keys**
  (limit 1232; T4 measures it). No address lookup table (ALT) is needed. A plain wallet's ATA + wrap + buy transaction is 108,349 CU.
- **Is Rung's vault accepted as `user`:** **not yet verified** (T2; once Rung's PumpSwap body is written).
### K4. Fees (AMM `fee_config`)
- On a canonical pool the rates come from `fee_config.fee_tiers`, by market cap (`calculateFeeTier`); market cap is
  `effective_quote_reserves * mint_supply / base_reserve` (FEE_PROGRAM_README `poolMarketCap`; in the experiment it matched using the effective reserve).
  Non-canonical pool → `flat_fees` (in this copy lp 25 / protocol 5 / creator 0).
- Tiers in this copy (lp/protocol/creator bps): `< 420 SOL` 2/93/30 (=125); `≥ 420 SOL` 20/5/95 (=120); after that the creator share
  falls tier by tier through 90…5 (`≥ 98,240 SOL` 20/5/5 = 30). 25 tiers; `stable_fee_tiers` is separate (its use is not in the source).
- **What matched in the real buy:** market cap 1,098.55 SOL → tier 20/5/95 = **120 bps total**; the `BuyEvent` bps are exactly these.
  `buyback_fee = protocol_fee × GlobalConfig.buyback_basis_points (5000) / 10,000` → taken **out of** the protocol fee, not added on top.
  For a 0.1 SOL buy: lp 197,629 + protocol 49,408 + creator 938,736 = 1,185,773 lamports; `cashback` 0.
### K5. Quote formula (matches the experiment exactly)
Effective reserves: `base = pool_base_token_account.amount`, `quote = pool_quote_token_account.amount + Pool.virtual_quote_reserves`
(i128; in this pool **+17,584,390,927**, positive). The steps are the same as pump A1, with three fees:
1. `net = floor(s * 10_000 / (10_000 + lp + protocol + creator))`
2. `fees = ceil(net*lp/10_000) + ceil(net*protocol/10_000) + ceil(net*creator/10_000)`; if `net + fees > s` then `net -= net + fees - s`
3. `out = floor((net - 1) * base / (quote + net - 1))`

In the experiment `out = 85,649,916,388` (difference 0); in the event `user_quote_amount_in = net = 98,814,227`,
`quote_amount_in_with_lp_fee = net + lp_fee`. **Difference from Rung's `raw_quote`:** the fee-free constant product
`amount*base/(quote+amount)` = 86,677,037,219 → the real buy yields **118.5 bps** less (fee 120 bps + `net-1`). Because Rung uses only
the ratio of two moments (as on the curve), the fee cancels out. The test double uses a single fee (120 bps): within 1 ppm of reality.
### K6. Mayhem and cashback
- The documents contradict each other: PUMP_SWAP_TRADE_V2 "Mayhem pools work too", IDL error 6080 "v2 trades do not support mayhem-mode pools".
- **Experiment (T6, by flipping the flag on the copied pool):** `is_mayhem_mode = true` → the v2 buy **passed** (6080 was not thrown;
  `buyback_fee_basis_points` became 0). `is_cashback_coin = true` → **6079** `CashbackCoinNotSupported`. Caveat: only the flag
  was flipped; a real mayhem pool may have other differences. None of the 3 v2 buys scanned was on a mayhem/cashback pool.
- On a cashback pool `try_rung` can never fill (every attempt gives 6079).
### K7. Rent-paying accounts and amounts (mainnet rent, at copy time: 165 bytes = 1,488,440 lamports)

| Account | Who creates it | Who pays | Amount | At the end |
|---|---|---|---|---|
| the user's base ATA | Rung | vault | SPL 165 B: 1,488,440 · Token-2022 170 B: 1,513,840 | stays (the user's) |
| the vault's base ATA | Rung | vault | same | Rung closes it, returns to the vault |
| the vault's WSOL ATA | Rung | vault | 1,488,440 | Rung closes it, returns to the vault |
| `user_volume_accumulator` (the vault's) | PumpSwap | `user` = vault | 137 B: 1,346,200 | stays (at PumpSwap) |
| `pool` top-up | PumpSwap | `user` = vault | only on a short pool (261→287: 132,080) | in the pool |
| `buyback_fee_recipient` | not created | - | - | must exist |

Peak rent leaving the vault (Token-2022): 1,513,840×2 + 1,488,440 + 1,346,200 = 5,862,320 lamports; two of these come back. LiteSVM's
default rent is different (165 B = 2,039,280); the tests that use doubles run with those numbers.
