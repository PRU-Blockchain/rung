//! `buy_direct` on the PumpSwap pool double: the order's temporary wrapped-SOL
//! account (one address per order, derived from the ref_key, so nobody can
//! block a user's pool buys by funding a fixed address in advance), every
//! account substitution on the pool path, cancellation on the pool, and the
//! program's own checks after the venue's buy (`BoughtLessThanMinimum`,
//! `BuyTookTooMuchSol`) against a venue that misbehaves. Each refusal checks
//! the error and that nothing but the user's fee moved.

mod common;
mod direct_support;

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::{instruction::Instruction, system_instruction},
};
use common::{amm::*, *};
use direct_support::*;
use rung::{error::RungError, events::DirectFilled, LEVEL_CANCELLED};
use solana_keypair::Keypair;
use solana_signer::Signer;

/// Everything a refused pool buy must leave untouched: the user's accounts
/// (`BuyState`) and the pool's two token accounts.
fn state(env: &AmmEnv, market: &Market, d: &Direct) -> (BuyState, Option<u64>, Option<u64>) {
    (BuyState::of(&env.svm, market, d), token_balance(&env.svm, &env.pool.base_token_account), token_balance(&env.svm, &env.pool.quote_token_account))
}

#[track_caller]
fn refused_with(env: &mut AmmEnv, market: &Market, d: &Direct, ixs: &[Instruction], code: u32) {
    let (before, base, quote) = state(env, market, d);
    let user = d.user.insecure_clone();
    let res = send(&mut env.svm, ixs, &user, &[]);
    assert_code(&res, code);
    assert_eq!(state(env, market, d), (before.user_paid(SIG_FEE), base, quote));
}

#[track_caller]
fn refused(env: &mut AmmEnv, market: &Market, d: &Direct, accounts: &BuyAccounts, code: u32) {
    let ixs = buy_tx_ixs(&env.svm, market, accounts, &d.args);
    refused_with(env, market, d, &ixs, code);
}

#[track_caller]
fn filled(env: &mut AmmEnv, market: &Market, d: &Direct) -> DirectFilled {
    let res = buy(&mut env.svm, market, d);
    assert_ok(&res);
    assert!(!exists(&env.svm, &temp_wsol(&d.user_key(), &d.args.ref_key)), "temporary account closed");
    events_of::<DirectFilled>(&res).remove(0)
}

/// Another order of the same user, quoted at the pool now.
fn another_order(env: &AmmEnv, market: &Market, d: &Direct) -> Direct {
    let ref_key = Keypair::new();
    let (base, quote) = env.amm_reserves();
    let args = args_at(market, AMOUNT, mock_amm_quote(AMOUNT, base, quote), (quote, base), env.slot(), &ref_key.pubkey());
    Direct { user: d.user.insecure_clone(), ref_key, args }
}

/// Sends `lamports` to `address` from a fresh stranger.
fn prefund(env: &mut AmmEnv, address: &Pubkey, lamports: u64) {
    let attacker = env.new_funded_keypair(1_000_000_000);
    assert_ok(&send(&mut env.svm, &[system_instruction::transfer(&attacker.pubkey(), address, lamports)], &attacker, &[]));
}

// --- the temporary wrapped-SOL account ------------------------------------------

#[test]
fn the_seed_is_32_hex_characters_of_the_ref_key() {
    let k = Pubkey::new_from_array(core::array::from_fn(|i| (i * 17 + 3) as u8));
    let seed = wsol_seed(&k);
    assert_eq!(seed, "031425364758697a8b9cadbecfe0f102");
    assert_eq!(seed.len(), 32, "the most create_with_seed takes");
}

#[test]
fn funding_the_old_fixed_address_no_longer_blocks_pool_buys() {
    let (mut env, market, d) = pool_direct(TOKEN);
    let user = d.user_key();
    let min = env.svm.minimum_balance_for_rent_exemption(0);
    prefund(&mut env, &old_fixed_temp_wsol(&user), min);
    let e = filled(&mut env, &market, &d);
    assert_eq!(e.tokens_bought, d.args.expected_tokens_seen);
    // And the next order too.
    let d2 = another_order(&env, &market, &d);
    filled(&mut env, &market, &d2);
}

#[test]
fn the_old_fixed_address_is_refused() {
    let (mut env, market, d) = pool_direct(TOKEN);
    let user = d.user_key();
    let old = old_fixed_temp_wsol(&user);
    let mut accounts = d.accounts(&market);
    accounts.remaining[6] = AccountMeta::new(old, false);
    let rent = env.svm.minimum_balance_for_rent_exemption(165);
    let mut ixs = vec![cu_limit_ix(CU_LIMIT)];
    ixs.extend(temp_wsol_open_ixs_with_seed(&user, OLD_FIXED_WSOL_SEED, AMOUNT, rent));
    ixs.push(accounts.ix(&d.args));
    ixs.push(close_account_ix(&old, &user, &user, &TOKEN));
    refused_with(&mut env, &market, &d, &ixs, rung_code(RungError::AccountMismatch));
}

#[test]
fn two_orders_use_two_addresses_and_funding_one_blocks_only_that_order() {
    let (mut env, market, d1) = pool_direct(TOKEN);
    let d2 = another_order(&env, &market, &d1);
    let user = d1.user_key();
    let (a1, a2) = (temp_wsol(&user, &d1.args.ref_key), temp_wsol(&user, &d2.args.ref_key));
    assert_ne!(a1, a2);
    assert_ne!(a1, old_fixed_temp_wsol(&user));
    // Whoever learns the first order's ref_key and the user can fund its
    // address; that order's createAccountWithSeed then fails (system error 0,
    // account already in use) and nothing moves. The least a stranger can
    // send to a fresh address is the rent-exempt minimum of an empty account
    // (the runtime rejects less), so each blocked order costs them that much...
    let min = env.svm.minimum_balance_for_rent_exemption(0);
    prefund(&mut env, &a1, min);
    let accounts = d1.accounts(&market);
    let ixs = buy_tx_ixs(&env.svm, &market, &accounts, &d1.args);
    let before = BuyState::of(&env.svm, &market, &d1);
    let res = send(&mut env.svm, &ixs, &d1.user.insecure_clone(), &[]);
    assert_code(&res, 0);
    assert_eq!(BuyState::of(&env.svm, &market, &d1), before.user_paid(SIG_FEE));
    // ...but the user's other orders are not affected.
    filled(&mut env, &market, &d2);
}

// --- account substitutions on the pool path ---------------------------------------

#[test]
fn every_pool_account_substitution_is_refused() {
    let (mut env, market, d) = pool_direct(TOKEN);
    let user = d.user_key();
    let stranger = Keypair::new().pubkey();
    let mint = market.mint();
    // A token account of the right mint that is not the pool's.
    let not_the_pools = Pubkey::new_unique();
    env.create_token_account(&not_the_pools, &mint, &stranger, POOL_BASE, TOKEN);
    let not_the_pools_wsol = Pubkey::new_unique();
    env.set_quote_account(&not_the_pools_wsol, &stranger, POOL_QUOTE);
    let pool = env.pool;
    let base = d.accounts(&market);
    let mismatch = rung_code(RungError::AccountMismatch);
    let at = |i: usize, meta: AccountMeta| {
        let mut a = base.clone();
        a.remaining[i] = meta;
        a
    };
    let cases: Vec<(&str, BuyAccounts, u32)> = vec![
        ("another pool", at(0, AccountMeta::new(Pubkey::new_unique(), false)), mismatch),
        ("another buyer", at(1, AccountMeta::new(stranger, false)), mismatch),
        ("another base mint", at(3, AccountMeta::new_readonly(WSOL, false)), mismatch),
        ("another quote mint", at(4, AccountMeta::new_readonly(mint, false)), mismatch),
        ("someone else's base token account", at(5, AccountMeta::new(ata(&stranger, &mint, &TOKEN), false)), mismatch),
        ("the user's own wrapped-SOL account as the quote account", at(6, AccountMeta::new(wsol_ata(&user), false)), mismatch),
        ("another order's temporary account", at(6, AccountMeta::new(temp_wsol(&user, &Pubkey::new_unique()), false)), mismatch),
        ("the old fixed temporary account", at(6, AccountMeta::new(old_fixed_temp_wsol(&user), false)), mismatch),
        ("Token-2022 as the base token program", at(9, AccountMeta::new_readonly(TOKEN_2022, false)), mismatch),
        ("Token-2022 as the quote token program", at(10, AccountMeta::new_readonly(TOKEN_2022, false)), mismatch),
        ("another buy program", at(16, AccountMeta::new_readonly(PUMP, false)), rung_code(RungError::WrongBuyProgram)),
        ("the other token program at the top", BuyAccounts { token_program: TOKEN_2022, ..base.clone() }, mismatch),
        // The pool's token accounts are not fixed by Rung: the venue checks them
        // against the pool account (PumpSwap does too: 6014 and 6015).
        // (Passing the pool's other token account twice is refused earlier, by
        // Anchor's duplicate-account check in the venue.)
        ("a base account of the mint that is not the pool's", at(7, AccountMeta::new(not_the_pools, false)), 6014),
        ("a wrapped-SOL account as the pool's base account", at(7, AccountMeta::new(not_the_pools_wsol, false)), 6014),
        ("a quote account that is not the pool's", at(8, AccountMeta::new(not_the_pools_wsol, false)), 6015),
        ("a token account of the mint as the pool's quote account", at(8, AccountMeta::new(not_the_pools, false)), 6015),
        ("the pool's quote account twice", at(7, AccountMeta::new(pool.quote_token_account, false)), 2040),
    ];
    for (what, accounts, code) in cases {
        println!("substituted {what}");
        refused(&mut env, &market, &d, &accounts, code);
    }
    filled(&mut env, &market, &d);
}

// --- cancellation on the pool ---------------------------------------------------------

#[test]
fn a_cancelled_pool_buy_fails_and_nothing_moves() {
    let (mut env, market, d) = pool_direct(TOKEN);
    let payer = env.new_funded_keypair(1_000_000_000);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, 0));
    let s = env.slot();
    env.warp(s + 1);
    assert_ok(&set_level(&mut env.svm, &d, &payer, 1));
    assert_ok(&set_level(&mut env.svm, &d, &payer, LEVEL_CANCELLED));
    let accounts = d.accounts(&market);
    refused(&mut env, &market, &d, &accounts, rung_code(RungError::OrderCancelled));
    env.warp(d.args.valid_until_slot);
    refused(&mut env, &market, &d, &accounts, rung_code(RungError::OrderCancelled));

    // Created cancelled: fails in the same slot already.
    let (mut env, market, d) = pool_direct(TOKEN);
    let payer = env.new_funded_keypair(1_000_000_000);
    assert_ok(&record(&mut env.svm, &market, &d, &payer, LEVEL_CANCELLED));
    let accounts = d.accounts(&market);
    refused(&mut env, &market, &d, &accounts, rung_code(RungError::OrderCancelled));
}

// --- the checks after the venue's buy --------------------------------------------------

#[test]
fn a_pool_that_delivers_too_few_tokens_is_caught() {
    let (mut env, market, d) = pool_direct(TOKEN);
    env.set_amm_cheat(1); // no slippage check, half the tokens
    let accounts = d.accounts(&market);
    refused(&mut env, &market, &d, &accounts, rung_code(RungError::BoughtLessThanMinimum));
}

#[test]
fn a_pool_that_takes_lamports_from_the_user_is_caught() {
    let (mut env, market, d) = pool_direct(TOKEN);
    // Full tokens, so only the SOL check can catch it: the buy takes the
    // accumulator's rent plus 2,000,000 lamports from the user.
    assert!(env.rent(mock_pump_amm::USER_VOLUME_ACCUMULATOR_LEN) + mock_pump_amm::OVERCHARGE_LAMPORTS > rung::MAX_BUY_RENT_LAMPORTS);
    env.set_amm_cheat(2);
    let accounts = d.accounts(&market);
    refused(&mut env, &market, &d, &accounts, rung_code(RungError::BuyTookTooMuchSol));
}

#[test]
fn a_pool_that_takes_more_wrapped_sol_than_the_amount_is_caught() {
    let (mut env, market, d) = pool_direct(TOKEN);
    // The temporary account holds more than the amount (as a faulty client
    // might fund it); the pool takes `OVERDRAW_WSOL` more than asked.
    env.set_amm_cheat(3);
    let user = d.user_key();
    let rent = env.svm.minimum_balance_for_rent_exemption(165);
    let accounts = d.accounts(&market);
    let mut ixs = vec![cu_limit_ix(CU_LIMIT)];
    ixs.extend(temp_wsol_open_ixs(&user, &d.args.ref_key, AMOUNT + mock_pump_amm::OVERDRAW_WSOL, rent));
    ixs.push(accounts.ix(&d.args));
    ixs.push(temp_wsol_close_ix(&user, &d.args.ref_key));
    refused_with(&mut env, &market, &d, &ixs, rung_code(RungError::BuyTookTooMuchSol));
}
