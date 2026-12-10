//! `buy_direct` on the curve double: fallback (no record) at rung 0 only, a
//! held transaction that cannot widen by waiting, levels that widen exactly
//! to rungs 1 and 2, the fresh reference, cancelled orders, every record that
//! must be ignored, the cap that always binds, argument and account refusals,
//! and a classic order of the same user. Each refusal checks the error and
//! that nothing but the user's fee moved.

mod common;
mod direct_support;

use anchor_lang::prelude::{AccountMeta, Pubkey};
use common::{amm::mock_amm_quote, *};
use direct_support::*;
use rung::{error::RungError, events::DirectFilled, math::{min_tokens_at, min_tokens_for_rung}, state::OrderStatus, LEVEL_CANCELLED};
use solana_keypair::Keypair;
use solana_signer::Signer;

fn price_up(env: &mut Env, bps: u64) {
    env.set_price(VIRTUAL_TOKEN, quote_reserves_up(VIRTUAL_QUOTE, bps));
}

/// Sends the user's buy, expects `code`, checks that only the fee moved.
#[track_caller]
fn assert_buy_refused(env: &mut Env, market: &Market, d: &Direct, accounts: &BuyAccounts, args: &rung::DirectBuyArgs, code: u32) {
    let before = BuyState::of(&env.svm, market, d);
    let res = buy_with(&mut env.svm, market, d, accounts, args);
    assert_code(&res, code);
    assert_eq!(BuyState::of(&env.svm, market, d), before.user_paid(SIG_FEE));
}

#[track_caller]
fn refuse(env: &mut Env, market: &Market, d: &Direct, code: u32) {
    let accounts = d.accounts(market);
    let args = d.args.clone();
    assert_buy_refused(env, market, d, &accounts, &args, code);
}

#[track_caller]
fn filled(env: &mut Env, market: &Market, d: &Direct) -> DirectFilled {
    let res = buy(&mut env.svm, market, d);
    assert_ok(&res);
    events_of::<DirectFilled>(&res).remove(0)
}

/// The floor the program must use for rung `j` against reference reserves `(q, b)`.
fn floor_against(d: &Direct, j: usize, reference: (u64, u64)) -> u64 {
    let raw = |q: u64, b: u64| (d.args.amount as u128 * b as u128 / (q as u128 + d.args.amount as u128)) as u128;
    let raw_seen = raw(d.args.seen_quote_reserve, d.args.seen_base_reserve);
    let at_ref = (d.args.expected_tokens_seen as u128 * raw(reference.0, reference.1) / raw_seen) as u64;
    min_tokens_for_rung(d.args.expected_tokens_seen, at_ref, d.args.rungs_bps[j], d.args.cap_bps).unwrap()
}

fn seen(d: &Direct) -> (u64, u64) {
    (d.args.seen_quote_reserve, d.args.seen_base_reserve)
}

fn relayer(env: &mut Env) -> Keypair {
    env.new_funded_keypair(1_000_000_000)
}

// --- fallback: no record -----------------------------------------------------

#[test]
fn without_a_record_it_fills_at_rung_0_against_the_seen_price() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let e = filled(&mut env, &market, &d);
    assert_eq!((e.rung_index, e.rung_bps, e.reference_slot), (0, 100, 0));
    assert_eq!(e.min_tokens_out, floor_against(&d, 0, seen(&d)));
    assert_eq!(e.tokens_bought, d.args.expected_tokens_seen);
    assert_eq!((e.amount, e.lamports_spent, e.fee_lamports, e.cap_bps), (AMOUNT, AMOUNT, 0, 1_000));
    assert_eq!((e.user, e.mint, e.venue, e.slot), (d.user_key(), market.mint(), rung::Venue::Curve, env.slot()));
}

#[test]
fn without_a_record_a_price_outside_rung_0_fails_and_nothing_moves() {
    let (mut env, market, d) = curve_direct(TOKEN);
    price_up(&mut env, 200);
    refuse(&mut env, &market, &d, PUMP_SLIPPAGE);
}

#[test]
fn a_held_transaction_cannot_get_a_wider_rung_by_waiting() {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.valid_until_slot = d.args.sign_slot + rung::MAX_DIRECT_LIFETIME_SLOTS;
    let sign = d.args.sign_slot;
    price_up(&mut env, 200); // inside rung 1 (3%), outside rung 0 (1%)
    for wait in [0, 5, 20, 200, rung::MAX_DIRECT_LIFETIME_SLOTS] {
        env.warp(sign + wait);
        refuse(&mut env, &market, &d, PUMP_SLIPPAGE);
    }
    // Even at the last valid slot the limit is still rung 0's.
    env.set_price(VIRTUAL_TOKEN, VIRTUAL_QUOTE);
    let e = filled(&mut env, &market, &d);
    assert_eq!((e.rung_index, e.min_tokens_out), (0, floor_against(&d, 0, seen(&d))));
}

// --- with a record: levels ----------------------------------------------------

/// A record written now (at the seen price), then one slot later.
fn with_record(env: &mut Env, market: &Market, d: &Direct) -> Keypair {
    let payer = relayer(env);
    assert_ok(&record(&mut env.svm, market, d, &payer, 0));
    env.warp(env.slot() + 1);
    payer
}

#[test]
fn level_0_1_and_2_use_exactly_rungs_0_1_and_2() {
    for (level, up_bps, rung) in [(0u8, 50u64, 100u16), (1, 200, 300), (2, 400, 500)] {
        let (mut env, market, d) = curve_direct(TOKEN);
        let payer = with_record(&mut env, &market, &d);
        let record_slot = reference_record(&env.svm, &d.reference()).unwrap().slot;
        if level > 0 {
            assert_ok(&set_level(&mut env.svm, &d, &payer, level));
        }
        // One level lower is not enough for this move (except at level 0).
        price_up(&mut env, up_bps);
        if level > 0 {
            let (mut env2, market2, d2) = curve_direct(TOKEN);
            let payer2 = with_record(&mut env2, &market2, &d2);
            if level > 1 {
                assert_ok(&set_level(&mut env2.svm, &d2, &payer2, level - 1));
            }
            price_up(&mut env2, up_bps);
            refuse(&mut env2, &market2, &d2, PUMP_SLIPPAGE);
        }
        let e = filled(&mut env, &market, &d);
        assert_eq!((e.rung_index, e.rung_bps, e.reference_slot), (level, rung, record_slot));
        assert_eq!(e.min_tokens_out, floor_against(&d, level as usize, seen(&d)));
    }
}

#[test]
fn set_level_and_buy_in_the_same_slot_work() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = with_record(&mut env, &market, &d);
    price_up(&mut env, 200);
    let slot = env.slot();
    assert_ok(&set_level(&mut env.svm, &d, &payer, 1));
    let e = filled(&mut env, &market, &d);
    assert_eq!((env.slot(), e.rung_index), (slot, 1));
}

#[test]
fn a_record_from_the_same_slot_as_the_buy_is_not_used_and_one_slot_later_it_is() {
    let (mut env, market, d) = curve_direct(TOKEN);
    // The price rose 4% after the user signed; the record captures it.
    price_up(&mut env, 400);
    let payer = relayer(&mut env);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, 0));
    // Same slot: fallback (rung 0 against the seen price) fails.
    refuse(&mut env, &market, &d, PUMP_SLIPPAGE);
    // Even raised to level 2 in that slot, the record is not used yet.
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    refuse(&mut env, &market, &d, PUMP_SLIPPAGE);
    env.warp(env.slot() + 1);
    let e = filled(&mut env, &market, &d);
    assert_eq!(e.rung_index, 2);
}

#[test]
fn a_fresh_reference_moves_the_ladder_and_the_cap_still_stops_a_bigger_move() {
    let (mut env, market, d) = curve_direct(TOKEN);
    // Price +4% between the user's quote and the record: rung 0 (1%) against
    // the record fills; against the seen price it would not.
    price_up(&mut env, 400);
    let _payer = with_record(&mut env, &market, &d);
    let r = reference_record(&env.svm, &d.reference()).unwrap();
    let e = filled(&mut env, &market, &d);
    assert_eq!((e.rung_index, e.reference_slot), (0, r.slot));
    assert_eq!(e.min_tokens_out, floor_against(&d, 0, (r.quote_reserve, r.base_reserve)));
    assert!(e.min_tokens_out < floor_against(&d, 0, seen(&d)));

    // Price +12% at the record: the rung would allow it, the 10% cap does not.
    let (mut env, market, d) = curve_direct(TOKEN);
    price_up(&mut env, 1_200);
    let payer = with_record(&mut env, &market, &d);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    refuse(&mut env, &market, &d, PUMP_SLIPPAGE);
}

#[test]
fn the_cap_binds_when_a_rung_would_allow_more() {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.rungs_bps = [100, 300, 5_000];
    let payer = with_record(&mut env, &market, &d);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    price_up(&mut env, 700);
    let e = filled(&mut env, &market, &d);
    assert_eq!(e.min_tokens_out, d.cap_floor(), "the 50% rung is looser; the cap holds");
}

#[test]
fn whatever_record_and_level_the_limit_is_never_looser_than_the_cap() {
    // Records at prices from 30% below to 60% above the seen one, every level:
    // a price 11% above the seen one (beyond the 10% cap) never fills.
    for record_bps in [0i64, -3_000, 500, 2_000, 6_000] {
        for level in [0u8, 1, 2] {
            let (mut env, market, mut d) = curve_direct(TOKEN);
            d.args.rungs_bps = [5_000, 8_000, 10_000];
            let q = (VIRTUAL_QUOTE as i128 * (10_000 + record_bps as i128) / 10_000) as u64;
            env.set_price(VIRTUAL_TOKEN, q);
            let payer = with_record(&mut env, &market, &d);
            if level > 0 {
                assert_ok(&set_level(&mut env.svm, &d, &payer, level));
            }
            price_up(&mut env, 1_100);
            refuse(&mut env, &market, &d, PUMP_SLIPPAGE);
        }
    }
}

// --- records that must be ignored, and the one that cancels -------------------

/// The price rose 4% and a record of that price exists somewhere, but it must
/// not be used: the buy behaves as without a record (fails at rung 0 against
/// the seen price), and at the seen price it still fills.
fn ignored(env: &mut Env, market: &Market, d: &Direct, accounts: &BuyAccounts) {
    let args = d.args.clone();
    assert_buy_refused(env, market, d, accounts, &args, PUMP_SLIPPAGE);
    env.set_price(VIRTUAL_TOKEN, VIRTUAL_QUOTE);
    let res = buy_with(&mut env.svm, market, d, accounts, &args);
    assert_ok(&res);
    let e = events_of::<DirectFilled>(&res).remove(0);
    assert_eq!((e.rung_index, e.reference_slot), (0, 0));
}

#[test]
fn a_record_for_another_mint_is_ignored() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let other = Pubkey::new_unique();
    env.create_mint(&other, TOKEN);
    env.create_curve(&other, VIRTUAL_TOKEN, quote_reserves_up(VIRTUAL_QUOTE, 400), false);
    let other_market = Market::Curve { mint: other, token_program: TOKEN, buyback: BUYBACK_RECIPIENT };
    let payer = with_record(&mut env, &other_market, &d);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    price_up(&mut env, 400);
    let accounts = d.accounts(&market);
    ignored(&mut env, &market, &d, &accounts);
}

#[test]
fn a_record_older_than_the_signature_is_ignored() {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    price_up(&mut env, 400);
    let payer = with_record(&mut env, &market, &d);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    d.args.sign_slot = env.slot();
    d.args.valid_until_slot = d.args.sign_slot + 150;
    let accounts = d.accounts(&market);
    ignored(&mut env, &market, &d, &accounts);
}

#[test]
fn a_record_of_the_other_venue_is_ignored() {
    // The AMM harness has both the curve and the canonical pool for one mint.
    let mut amm = common::amm::AmmEnv::new();
    ensure_wsol_mint(&mut amm.env);
    let curve = Market::curve(&amm.env);
    let pool = Market::pool(&amm);
    let user = amm.env.new_funded_keypair(USER_AIRDROP);
    let ref_key = Keypair::new();
    let (vt, vq) = amm.env.reserves();
    let args = args_at(&curve, AMOUNT, mock_quote(AMOUNT, vt, vq), (vq, vt), amm.env.slot(), &ref_key.pubkey());
    let d = Direct { user, ref_key, args };
    let payer = amm.env.new_funded_keypair(1_000_000_000);
    assert_ok(&record(&mut amm.env.svm, &pool, &d, &payer, 0));
    amm.env.warp(amm.env.slot() + 1);
    assert_ok(&set_level(&mut amm.env.svm, &d, &payer, 2));
    price_up(&mut amm.env, 400);
    let accounts = d.accounts(&curve);
    ignored(&mut amm.env, &curve, &d, &accounts);
}

#[test]
fn an_account_of_another_program_or_another_ref_keys_record_is_ignored() {
    // Another ref_key's valid level-2 record, passed for this buy.
    let (mut env, market, d) = curve_direct(TOKEN);
    price_up(&mut env, 400);
    let other = Direct { user: Keypair::new(), ref_key: Keypair::new(), args: d.args.clone() };
    let payer = with_record(&mut env, &market, &other);
    assert_ok(&set_level(&mut env.svm, &other, &payer, 2));
    let mut accounts = d.accounts(&market);
    accounts.reference = other.reference();
    ignored(&mut env, &market, &d, &accounts);

    // The same bytes at the right address, owned by another program.
    let (mut env, market, d) = curve_direct(TOKEN);
    price_up(&mut env, 400);
    let payer = with_record(&mut env, &market, &d);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    let mut account = env.svm.get_account(&d.reference()).unwrap();
    account.owner = PUMP;
    env.svm.set_account(d.reference(), account).unwrap();
    let accounts = d.accounts(&market);
    ignored(&mut env, &market, &d, &accounts);

    // Garbage, or another program's account, passed as the reference.
    let (mut env, market, d) = curve_direct(TOKEN);
    price_up(&mut env, 400);
    for reference in [curve_pda(&market.mint()), rung::FEE_RECIPIENT, Pubkey::new_unique()] {
        let mut accounts = d.accounts(&market);
        accounts.reference = reference;
        let args = d.args.clone();
        assert_buy_refused(&mut env, &market, &d, &accounts, &args, PUMP_SLIPPAGE);
    }
}

#[test]
fn a_cancelled_record_makes_the_buy_fail_for_good() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = with_record(&mut env, &market, &d);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 1));
    assert_ok(&set_level(&mut env.svm, &d, &payer, LEVEL_CANCELLED));
    // At the seen price, which would fill without the record.
    refuse(&mut env, &market, &d, rung_code(RungError::OrderCancelled));
    assert_rung_err(&set_level(&mut env.svm, &d, &payer, 2), RungError::InvalidLevel);
    // Even in the slot of the cancel and with a record that is otherwise unusable.
    env.warp(env.slot() + 50);
    refuse(&mut env, &market, &d, rung_code(RungError::OrderCancelled));
}

#[test]
fn a_record_created_cancelled_makes_the_buy_fail() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = relayer(&mut env);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, LEVEL_CANCELLED));
    // Same slot as the record, too: cancelling needs no wait.
    refuse(&mut env, &market, &d, rung_code(RungError::OrderCancelled));
    env.warp(env.slot() + 1);
    refuse(&mut env, &market, &d, rung_code(RungError::OrderCancelled));
}

// --- arguments ------------------------------------------------------------------

#[track_caller]
fn refuse_args(f: impl Fn(&mut rung::DirectBuyArgs), code: u32) {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    f(&mut d.args);
    refuse(&mut env, &market, &d, code);
}

#[test]
fn expired_future_and_too_long_signatures_are_refused() {
    let (mut env, market, d) = curve_direct(TOKEN);
    env.warp(d.args.valid_until_slot + 1);
    refuse(&mut env, &market, &d, rung_code(RungError::OrderExpired));
    env.warp(d.args.valid_until_slot);
    assert_ok(&buy(&mut env.svm, &market, &d));

    refuse_args(|a| a.sign_slot += 1, rung_code(RungError::SignSlotInFuture));
    let too_long = rung_code(RungError::DirectLifetimeTooLong);
    refuse_args(|a| a.valid_until_slot = a.sign_slot + rung::MAX_DIRECT_LIFETIME_SLOTS + 1, too_long);
    // The longest lifetime is 300 slots: 301 and the old 600 are refused.
    refuse_args(|a| a.valid_until_slot = a.sign_slot + 301, too_long);
    refuse_args(|a| a.valid_until_slot = a.sign_slot + 600, too_long);
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.valid_until_slot = d.args.sign_slot + rung::MAX_DIRECT_LIFETIME_SLOTS;
    assert_ok(&buy(&mut env.svm, &market, &d));
}

#[test]
fn rungs_cap_fee_amount_and_quotes_out_of_range_are_refused() {
    let bps = rung_code(RungError::InvalidRungBps);
    refuse_args(|a| a.rungs_bps = [300, 100, 500], bps);
    refuse_args(|a| a.rungs_bps = [0, 100, 500], bps);
    refuse_args(|a| a.rungs_bps = [100, 300, 10_001], bps);
    refuse_args(|a| a.cap_bps = 0, bps);
    refuse_args(|a| a.cap_bps = 10_001, bps);
    refuse_args(|a| a.fee_bps = 1, rung_code(RungError::WrongDirectFee));
    refuse_args(|a| a.amount = rung::MIN_ORDER_LAMPORTS - 1, rung_code(RungError::AmountTooSmall));
    refuse_args(|a| a.expected_tokens_seen = 0, rung_code(RungError::InvalidExpectedTokens));
    refuse_args(|a| a.seen_base_reserve = 0, rung_code(RungError::InvalidSeenReserves));
    // Review 3: seen reserves whose fee-free quote does not match the seen
    // quote are refused, also in fallback (an absurd quote reserve used to
    // cancel out there and fill).
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.seen_quote_reserve = u64::MAX;
    refuse(&mut env, &market, &d, rung_code(RungError::InvalidExpectedTokens));
}

// --- the seen reserves must give the seen quote -----------------------------------
//
// As in `open_order`: `expected_tokens_seen` may not exceed the fee-free quote
// of `amount` at the seen reserves, nor be below it by more than
// `MAX_VENUE_FEE_BPS`. Review 3, PoC 2: seen reserves that over-state the
// quote made every rung collapse to the cap once a record existed.

fn raw_seen(a: &rung::DirectBuyArgs) -> u64 {
    (a.amount as u128 * a.seen_base_reserve as u128 / (a.seen_quote_reserve as u128 + a.amount as u128)) as u64
}

#[test]
fn seen_reserves_that_overstate_the_quote_are_refused_and_consistent_ones_behave_as_before() {
    for consistent in [true, false] {
        let (mut env, market, mut d) = curve_direct(TOKEN);
        d.args.valid_until_slot = d.args.sign_slot + 100;
        if !consistent {
            // Seen reserves saying twice as many tokens as the quote shown.
            d.args.seen_base_reserve *= 2;
        }
        let payer = relayer(&mut env);
        assert_ok(&record(&mut env.svm, &market, &d, &payer, 0)); // at the seen price
        env.warp(env.slot() + 1);
        // The price is pushed 8% (rung 0 = 1%, cap = 10%).
        env.set_price(VIRTUAL_TOKEN, VIRTUAL_QUOTE * 108 / 100);
        let code = if consistent { PUMP_SLIPPAGE } else { rung_code(RungError::InvalidExpectedTokens) };
        refuse(&mut env, &market, &d, code);
        if !consistent {
            // Not even at the seen price: the arguments themselves are refused.
            env.set_price(VIRTUAL_TOKEN, VIRTUAL_QUOTE);
            refuse(&mut env, &market, &d, code);
        }
    }
}

#[test]
fn the_seen_quote_must_lie_within_the_fee_band_of_the_seen_reserves_on_both_venues() {
    let invalid = rung_code(RungError::InvalidExpectedTokens);
    // Curve: the edges of the band, then outside it on each side.
    let (_, _, d) = curve_direct(TOKEN);
    let raw = raw_seen(&d.args);
    assert!(d.args.expected_tokens_seen <= raw, "the harness quote is inside the band");
    let lowest = (raw as u128 * (10_000 - rung::MAX_VENUE_FEE_BPS) as u128).div_ceil(10_000) as u64;
    for (expected, ok) in [(raw, true), (lowest, true), (raw + 1, false), (lowest - 1, false), (raw / 2, false)] {
        let (mut env, market, mut d) = curve_direct(TOKEN);
        d.args.expected_tokens_seen = expected;
        d.args.cap_bps = 10_000;
        d.args.rungs_bps = [10_000, 10_000, 10_000];
        let res = buy(&mut env.svm, &market, &d);
        if ok {
            assert_ok(&res);
        } else {
            assert_code(&res, invalid);
        }
    }
    // Pool (effective reserves, with negative and positive virtual quote reserves).
    for virtual_quote in [0i128, -5_000_000_000, 7_000_000_000] {
        for consistent in [true, false] {
            let (mut env, market, mut d) = pool_direct(TOKEN);
            env.set_virtual_quote_reserves(virtual_quote);
            let (base, quote) = env.amm_reserves();
            d.args = args_at(&market, AMOUNT, mock_amm_quote(AMOUNT, base, quote), (quote, base), env.slot(), &d.ref_key.pubkey());
            if !consistent {
                d.args.seen_base_reserve *= 2;
            }
            let res = buy(&mut env.svm, &market, &d);
            if consistent {
                assert_ok(&res);
            } else {
                assert_code(&res, invalid);
            }
        }
    }
}

#[test]
fn a_rung_and_cap_of_one_hundred_percent_are_accepted() {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.rungs_bps = [10_000, 10_000, 10_000];
    d.args.cap_bps = 10_000;
    assert_ok(&buy(&mut env.svm, &market, &d));
}

#[test]
fn u64_max_amounts_fail_cleanly() {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.amount = u64::MAX;
    let before = BuyState::of(&env.svm, &market, &d);
    let res = buy(&mut env.svm, &market, &d);
    assert!(res.is_err());
    assert_eq!(BuyState::of(&env.svm, &market, &d), before.user_paid(SIG_FEE));
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.expected_tokens_seen = u64::MAX;
    // Review 3: refused by the program's seen-quote check before the venue is called.
    refuse(&mut env, &market, &d, rung_code(RungError::InvalidExpectedTokens));
}

// --- the checks after the venue's buy ------------------------------------------------

#[test]
fn a_curve_that_delivers_too_few_tokens_is_caught() {
    let (mut env, market, d) = curve_direct(TOKEN);
    env.set_cheat(true); // no slippage check, half the tokens
    refuse(&mut env, &market, &d, rung_code(RungError::BoughtLessThanMinimum));
}

#[test]
fn a_curve_that_takes_more_sol_than_the_amount_and_rent_is_caught() {
    let (mut env, market, d) = curve_direct(TOKEN);
    // Full tokens, so only the SOL check can catch it: on a first buy the
    // curve takes the amount, the accumulator's rent and 2,000,000 more.
    assert!(env.rent(mock_pump::USER_VOLUME_ACCUMULATOR_LEN) + mock_pump::OVERCHARGE_LAMPORTS > rung::MAX_BUY_RENT_LAMPORTS);
    let rent = env.rent(1);
    env.put(&global_pda(), &PUMP, vec![2], rent);
    refuse(&mut env, &market, &d, rung_code(RungError::BuyTookTooMuchSol));
}

// --- accounts ---------------------------------------------------------------------

#[test]
fn every_account_substitution_is_refused() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let stranger = Keypair::new().pubkey();
    // Another token with its own curve.
    let other = Pubkey::new_unique();
    env.create_mint(&other, TOKEN);
    env.create_curve(&other, VIRTUAL_TOKEN, VIRTUAL_QUOTE, false);
    let other_market = Market::Curve { mint: other, token_program: TOKEN, buyback: BUYBACK_RECIPIENT };
    let base = d.accounts(&market);
    let mismatch = rung_code(RungError::AccountMismatch);
    let cases: Vec<(&str, BuyAccounts, u32)> = vec![
        ("someone else's token account", BuyAccounts { user_token_account: ata(&stranger, &market.mint(), &TOKEN), ..base.clone() }, mismatch),
        ("another mint", BuyAccounts { mint: other, ..base.clone() }, mismatch),
        ("another fee recipient", BuyAccounts { fee_recipient: stranger, ..base.clone() }, rung_code(RungError::WrongFeeRecipient)),
        ("venue accounts of another token", BuyAccounts { remaining: other_market.buy_metas(&d.user_key(), &d.args.ref_key), ..base.clone() }, mismatch),
        ("another buyer", { let mut a = base.clone(); a.remaining[8] = AccountMeta::new(stranger, false); a }, mismatch),
        ("another buyer token account", { let mut a = base.clone(); a.remaining[9] = AccountMeta::new(ata(&stranger, &market.mint(), &TOKEN), false); a }, mismatch),
        ("another buy program", { let mut a = base.clone(); a.remaining[16] = AccountMeta::new_readonly(TOKEN, false); a }, rung_code(RungError::WrongBuyProgram)),
        ("the other token program", BuyAccounts { token_program: TOKEN_2022, ..base.clone() }, mismatch),
    ];
    let args = d.args.clone();
    for (what, accounts, code) in cases {
        println!("substituted {what}");
        assert_buy_refused(&mut env, &market, &d, &accounts, &args, code);
    }
    // The honest buy still fills.
    assert_ok(&buy(&mut env.svm, &market, &d));
}

#[test]
fn a_classic_order_of_the_same_user_is_unaffected_both_ways() {
    let (mut env, market, _) = curve_direct(TOKEN);
    let user = env.user.insecure_clone();
    env.open_default();
    let (vt, vq) = env.reserves();
    let ref_key = Keypair::new();
    let d = Direct { user: user.insecure_clone(), ref_key, args: args_at(&market, AMOUNT, mock_quote(AMOUNT, vt, vq), (vq, vt), env.slot(), &Pubkey::default()) };
    let classic = env.state();
    let vault_ata = raw(&env.svm, &env.vault_ata(&user.pubkey()));
    assert_ok(&buy(&mut env.svm, &market, &d));
    let after = env.state();
    assert_eq!((after.order, after.vault_lamports), (classic.order, classic.vault_lamports));
    assert_eq!(raw(&env.svm, &env.vault_ata(&user.pubkey())), vault_ata);
    // The classic order still fills (rung 1 after the direct buy moved the price).
    let order = env.order(&user.pubkey()).unwrap();
    env.warp(order.start_slot + WINDOW);
    assert_ok(&env.try_rung(1));
    assert_eq!(env.order(&user.pubkey()).unwrap().status, OrderStatus::Filled);
    // And a direct buy after the classic fill.
    let (vt, vq) = env.reserves();
    let d2 = Direct { user, ref_key: Keypair::new(), args: args_at(&market, AMOUNT, mock_quote(AMOUNT, vt, vq), (vq, vt), env.slot(), &Pubkey::default()) };
    let order_after = raw(&env.svm, &order_pda(&d2.user_key()));
    assert_ok(&buy(&mut env.svm, &market, &d2));
    assert_eq!(raw(&env.svm, &order_pda(&d2.user_key())), order_after);
    let _ = min_tokens_at(1, 1);
}
