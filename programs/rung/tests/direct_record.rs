//! `record_reference`, `set_level` and `close_reference`: what a record stores
//! (the reserves the classic quote path reads), who may write and raise it,
//! and where its rent goes.

mod common;
mod direct_support;

use anchor_lang::{error::ErrorCode as AnchorError, prelude::Pubkey, solana_program::instruction::Instruction};
use common::*;
use direct_support::*;
use litesvm::LiteSVM;
use rung::{error::RungError, LEVEL_CANCELLED};
use solana_keypair::Keypair;
use solana_signer::Signer;

fn relayer(svm: &mut LiteSVM) -> Keypair {
    let k = Keypair::new();
    svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
    k
}

/// Records on `market`, checks the stored fields against what the classic
/// quote path reads, and that the payer paid exactly the fee and the rent.
fn records_what_the_classic_path_reads(svm: &mut LiteSVM, market: &Market) {
    let payer = relayer(svm);
    let ref_key = Keypair::new();
    let d = Direct { user: Keypair::new(), ref_key, args: args_at(market, AMOUNT, 1, (1, 1), 0, &Pubkey::default()) };
    let p0 = balance(svm, &payer.pubkey());
    assert_ok(&record(svm, market, &d, &payer, 0));
    let slot = slot_of(svm);
    let r = reference_record(svm, &d.reference()).expect("record");
    let (quote, base) = market.reserves(svm);
    assert_eq!((r.mint, r.venue, r.quote_reserve, r.base_reserve, r.slot, r.level, r.level_slot, r.payer), (market.mint(), market.venue(), quote, base, slot, 0, slot, payer.pubkey()));
    let rent = balance(svm, &d.reference());
    assert_eq!(rent, svm.minimum_balance_for_rent_exemption(rung::direct::REFERENCE_RECORD_LEN));
    // Two signatures (payer and ref_key), paid by the payer; the ref_key pays nothing.
    assert_eq!(p0 - balance(svm, &payer.pubkey()), 2 * SIG_FEE + rent);
    assert_eq!(balance(svm, &d.ref_key.pubkey()), 0);
}

#[test]
fn record_stores_the_reserves_on_the_curve_and_pool_doubles() {
    let (mut env, market, _) = curve_direct(TOKEN);
    records_what_the_classic_path_reads(&mut env.svm, &market);
    let (mut env, market, _) = pool_direct(TOKEN);
    // A pool with virtual quote reserves: they are part of the stored quote reserve.
    env.set_virtual_quote_reserves(-5_000_000_000);
    records_what_the_classic_path_reads(&mut env.svm, &market);
    env.set_virtual_quote_reserves(7_000_000_000);
    records_what_the_classic_path_reads(&mut env.svm, &market);
}

#[test]
fn record_stores_the_reserves_on_the_real_programs() {
    for name in ["pump", "pumpswap"] {
        let Some(mut env) = direct_support::real::load(name) else { continue };
        let market = env.market.clone();
        records_what_the_classic_path_reads(&mut env.svm, &market);
    }
}

#[test]
fn a_second_record_for_the_same_ref_key_is_refused() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = relayer(&mut env.svm);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, 0));
    let before = raw(&env.svm, &d.reference());
    env.warp(env.slot() + 1);
    assert_code(&record(&mut env.svm, &market, &d, &payer, 0), 0); // system: AccountAlreadyInUse
    assert_eq!(raw(&env.svm, &d.reference()), before);
}

#[test]
fn record_needs_the_ref_key_signature() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = relayer(&mut env.svm);
    let mut ix = record_ix(&d.ref_key.pubkey(), &payer.pubkey(), &market, 0);
    ix.accounts[0].is_signer = false;
    assert_anchor_err(&send(&mut env.svm, &[ix], &payer, &[]), AnchorError::AccountNotSigner);
    assert!(!exists(&env.svm, &d.reference()));
}

#[test]
fn record_refuses_a_wrong_venue_account() {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = relayer(&mut env.svm);
    // Another token's curve.
    let other = Pubkey::new_unique();
    env.create_mint(&other, TOKEN);
    env.create_curve(&other, VIRTUAL_TOKEN, VIRTUAL_QUOTE, false);
    let ref_key = d.ref_key.insecure_clone();
    for (venue_state, venue) in [(curve_pda(&other), rung::Venue::Curve), (Pubkey::new_unique(), rung::Venue::Curve), (curve_pda(&market.mint()), rung::Venue::PumpSwap)] {
        let ix = record_ix_with(&ref_key.pubkey(), &payer.pubkey(), &market.mint(), &venue_state, &[], venue, 0);
        assert_rung_err(&send(&mut env.svm, &[ix], &payer, &[&ref_key]), RungError::InvalidVenueAccount);
    }
    // A completed curve.
    env.create_curve(&market.mint(), VIRTUAL_TOKEN, VIRTUAL_QUOTE, true);
    assert_rung_err(&record(&mut env.svm, &market, &d, &payer, 0), RungError::CurveComplete);
    assert!(!exists(&env.svm, &d.reference()));
}

#[test]
fn record_takes_level_0_or_255_and_nothing_else() {
    for (level, ok) in [(0u8, true), (LEVEL_CANCELLED, true), (1, false), (2, false), (3, false), (254, false)] {
        let (mut env, market, d) = curve_direct(TOKEN);
        let payer = relayer(&mut env.svm);
        let res = record(&mut env.svm, &market, &d, &payer, level);
        if ok {
            assert_ok(&res);
            assert_eq!(reference_record(&env.svm, &d.reference()).unwrap().level, level);
        } else {
            assert_rung_err(&res, RungError::InvalidLevel);
        }
    }
}

// --- set_level --------------------------------------------------------------

fn recorded() -> (Env, Market, Direct, Keypair) {
    let (mut env, market, d) = curve_direct(TOKEN);
    let payer = relayer(&mut env.svm);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, 0));
    (env, market, d, payer)
}

#[test]
fn levels_go_up_one_way_and_255_is_final() {
    let (mut env, _, d, payer) = recorded();
    let rent = balance(&env.svm, &d.reference());
    for level in [1u8, 2, LEVEL_CANCELLED] {
        env.warp(env.slot() + 1);
        let p = balance(&env.svm, &payer.pubkey());
        assert_ok(&set_level(&mut env.svm, &d, &payer, level));
        let r = reference_record(&env.svm, &d.reference()).unwrap();
        assert_eq!((r.level, r.level_slot), (level, env.slot()));
        assert_eq!(p - balance(&env.svm, &payer.pubkey()), 2 * SIG_FEE, "the fee only, no rent");
        assert_eq!(balance(&env.svm, &d.reference()), rent);
    }
    for level in [0u8, 1, 2, 3, LEVEL_CANCELLED] {
        assert_rung_err(&set_level(&mut env.svm, &d, &payer, level), RungError::InvalidLevel);
    }
    assert_eq!(reference_record(&env.svm, &d.reference()).unwrap().level, LEVEL_CANCELLED);
}

#[test]
fn a_level_may_skip_but_not_go_down_or_stay() {
    let (mut env, _, d, payer) = recorded();
    assert_rung_err(&set_level(&mut env.svm, &d, &payer, 0), RungError::InvalidLevel);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 2));
    assert_rung_err(&set_level(&mut env.svm, &d, &payer, 2), RungError::InvalidLevel);
    assert_rung_err(&set_level(&mut env.svm, &d, &payer, 1), RungError::InvalidLevel);
    // 3..=254 are not levels.
    for level in [3u8, 100, 254] {
        assert_rung_err(&set_level(&mut env.svm, &d, &payer, level), RungError::InvalidLevel);
    }
}

#[test]
fn set_level_needs_the_ref_keys_signature() {
    let (mut env, _, d, payer) = recorded();
    let before = raw(&env.svm, &d.reference());
    // The payer alone: the ref_key account marked as not signing.
    let mut ix = set_level_ix(&d.ref_key.pubkey(), &payer.pubkey(), &d.reference(), 1);
    ix.accounts[0].is_signer = false;
    assert_anchor_err(&send(&mut env.svm, &[ix], &payer, &[]), AnchorError::AccountNotSigner);
    // The payer posing as the ref_key: seeds of the record do not match.
    let ix = set_level_ix(&payer.pubkey(), &payer.pubkey(), &d.reference(), 1);
    assert_anchor_err(&send(&mut env.svm, &[ix], &payer, &[]), AnchorError::ConstraintSeeds);
    // Another ref_key's signature on this record.
    let other = Keypair::new();
    let ix = set_level_ix(&other.pubkey(), &payer.pubkey(), &d.reference(), 1);
    assert_anchor_err(&send(&mut env.svm, &[ix], &payer, &[&other]), AnchorError::ConstraintSeeds);
    assert_eq!(raw(&env.svm, &d.reference()), before);
}

#[test]
fn set_level_needs_an_existing_record() {
    let (mut env, _, d) = curve_direct(TOKEN);
    let payer = relayer(&mut env.svm);
    assert_anchor_err(&set_level(&mut env.svm, &d, &payer, 1), AnchorError::AccountNotInitialized);
    // A record of another ref_key passed for this one.
    let (env2_market, other) = (Market::curve(&env), Direct { user: Keypair::new(), ref_key: Keypair::new(), args: d.args.clone() });
    assert_ok(&record(&mut env.svm, &env2_market, &other, &payer, 0));
    let ix = set_level_ix(&d.ref_key.pubkey(), &payer.pubkey(), &other.reference(), 1);
    let ref_key = d.ref_key.insecure_clone();
    assert_anchor_err(&send(&mut env.svm, &[ix], &payer, &[&ref_key]), AnchorError::ConstraintSeeds);
    assert_eq!(reference_record(&env.svm, &other.reference()).unwrap().level, 0);
}

// --- close_reference ---------------------------------------------------------

#[test]
fn close_before_the_record_lifetime_is_refused_and_after_pays_the_stored_payer_only() {
    let (mut env, _, d, payer) = recorded();
    let written = reference_record(&env.svm, &d.reference()).unwrap().slot;
    let rent = balance(&env.svm, &d.reference());
    let stranger = relayer(&mut env.svm);
    env.warp(written + rung::REFERENCE_LIFETIME_SLOTS - 1);
    let ix = close_reference_ix(&d.reference(), &payer.pubkey());
    assert_rung_err(&send(&mut env.svm, &[ix.clone()], &stranger, &[]), RungError::ReferenceNotExpired);
    env.warp(written + rung::REFERENCE_LIFETIME_SLOTS);
    // The rent may not go to the caller, nor to anyone but the stored payer.
    for wrong in [stranger.pubkey(), Pubkey::new_unique()] {
        let bad = close_reference_ix(&d.reference(), &wrong);
        assert_rung_err(&send(&mut env.svm, &[bad], &stranger, &[]), RungError::AccountMismatch);
    }
    let (p, s) = (balance(&env.svm, &payer.pubkey()), balance(&env.svm, &stranger.pubkey()));
    assert_ok(&send(&mut env.svm, &[ix], &stranger, &[]));
    assert_eq!(balance(&env.svm, &payer.pubkey()), p + rent);
    assert_eq!(balance(&env.svm, &stranger.pubkey()), s - SIG_FEE);
    assert!(!exists(&env.svm, &d.reference()));
}

#[test]
fn close_works_at_every_level_and_the_delay_counts_from_the_record() {
    let (mut env, _, d, payer) = recorded();
    let written = reference_record(&env.svm, &d.reference()).unwrap().slot;
    env.warp(written + 250);
    assert_ok(&set_level(&mut env.svm, &d, &payer, LEVEL_CANCELLED));
    env.warp(written + rung::REFERENCE_LIFETIME_SLOTS);
    let ix: Instruction = close_reference_ix(&d.reference(), &payer.pubkey());
    let caller = relayer(&mut env.svm);
    assert_ok(&send(&mut env.svm, &[ix], &caller, &[]));
}

// --- a record outlives every buy it can affect --------------------------------
//
// A buy is affected by a record of its ref_key written at or after its
// `sign_slot`. Such a record cannot be closed before the buy has expired, so
// closing it can neither undo a cancellation nor loosen the limit it set.

/// The worst case: a buy signed for the longest lifetime, its record written
/// in the slot it was signed (the earliest record that counts), by a relayer.
fn longest_buy_with_a_record_at_its_sign_slot() -> (Env, Market, Direct, Keypair, u64) {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.valid_until_slot = d.args.sign_slot + rung::MAX_DIRECT_LIFETIME_SLOTS;
    let payer = relayer(&mut env.svm);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, 0));
    let written = reference_record(&env.svm, &d.reference()).unwrap().slot;
    assert_eq!(written, d.args.sign_slot);
    (env, market, d, payer, written)
}

/// Slots at which a stranger tries to close the record while the buy is valid:
/// right after it was written, around the old 300-slot opening, and the last
/// slots of the buy.
fn slots_while_the_buy_is_valid(d: &Direct, written: u64) -> Vec<u64> {
    let last = d.args.valid_until_slot;
    let mut slots = vec![written + 1, written + 299, written + 300, written + 301, last - 1, last];
    slots.retain(|s| *s <= last);
    slots.sort_unstable();
    slots.dedup();
    slots
}

#[test]
fn lifetimes_hold_the_invariant() {
    assert_eq!(rung::MAX_DIRECT_LIFETIME_SLOTS, 300);
    assert_eq!(rung::REFERENCE_LIFETIME_SLOTS, rung::MAX_DIRECT_LIFETIME_SLOTS + 32);
}

#[test]
fn a_cancelled_buy_cannot_be_revived_by_closing_the_record() {
    let (mut env, market, d, payer, written) = longest_buy_with_a_record_at_its_sign_slot();
    env.warp(written + 1);
    assert_ok(&set_level(&mut env.svm, &d, &payer, LEVEL_CANCELLED));
    let stranger = relayer(&mut env.svm);
    for slot in slots_while_the_buy_is_valid(&d, written) {
        env.warp(slot);
        let close = close_reference_ix(&d.reference(), &payer.pubkey());
        assert_rung_err(&send(&mut env.svm, &[close], &stranger, &[]), RungError::ReferenceNotExpired);
        assert!(exists(&env.svm, &d.reference()), "slot {slot}: the record is still there");
        // At the seen price, which would fill without the record.
        assert_rung_err(&buy(&mut env.svm, &market, &d), RungError::OrderCancelled);
    }
    // Past its last slot the buy has expired; only then may the record go.
    env.warp(d.args.valid_until_slot + 1);
    assert_rung_err(&buy(&mut env.svm, &market, &d), RungError::OrderExpired);
}

#[test]
fn a_tighter_record_cannot_be_loosened_by_closing_it() {
    let (mut env, market, mut d) = curve_direct(TOKEN);
    d.args.valid_until_slot = d.args.sign_slot + rung::MAX_DIRECT_LIFETIME_SLOTS;
    // The price fell 10% after the user signed; the record captures it, so
    // rung 0 is measured against the cheaper price.
    env.set_price(VIRTUAL_TOKEN, VIRTUAL_QUOTE * 90 / 100);
    let payer = relayer(&mut env.svm);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, 0));
    let written = reference_record(&env.svm, &d.reference()).unwrap().slot;
    // Back at the seen price: fine in fallback, too dear for the record.
    env.set_price(VIRTUAL_TOKEN, VIRTUAL_QUOTE);
    let stranger = relayer(&mut env.svm);
    for slot in slots_while_the_buy_is_valid(&d, written) {
        env.warp(slot);
        let close = close_reference_ix(&d.reference(), &payer.pubkey());
        assert_rung_err(&send(&mut env.svm, &[close], &stranger, &[]), RungError::ReferenceNotExpired);
        assert_code(&buy(&mut env.svm, &market, &d), PUMP_SLIPPAGE);
    }
}

#[test]
fn after_the_longest_buy_has_expired_the_close_works_and_pays_the_stored_payer() {
    let (mut env, market, d, payer, written) = longest_buy_with_a_record_at_its_sign_slot();
    let opens = written + rung::REFERENCE_LIFETIME_SLOTS;
    assert!(opens > d.args.valid_until_slot, "the record must outlive the buy");
    let rent = balance(&env.svm, &d.reference());
    let stranger = relayer(&mut env.svm);
    let close = close_reference_ix(&d.reference(), &payer.pubkey());
    env.warp(opens - 1);
    assert_rung_err(&send(&mut env.svm, &[close.clone()], &stranger, &[]), RungError::ReferenceNotExpired);
    env.warp(opens);
    assert_rung_err(&buy(&mut env.svm, &market, &d), RungError::OrderExpired);
    let (p, s) = (balance(&env.svm, &payer.pubkey()), balance(&env.svm, &stranger.pubkey()));
    assert_ok(&send(&mut env.svm, &[close], &stranger, &[]));
    assert_eq!(balance(&env.svm, &payer.pubkey()), p + rent, "the rent goes to the stored payer");
    assert_eq!(balance(&env.svm, &stranger.pubkey()), s - SIG_FEE, "the caller gets nothing");
    assert!(!exists(&env.svm, &d.reference()));
}
