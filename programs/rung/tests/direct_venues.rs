//! The direct buy on every venue the suite has: the curve double, the pool
//! double (both with SPL Token and Token-2022 target mints), the real pump.fun
//! curve and the real PumpSwap pool (mainnet fixtures; their mints are
//! Token-2022). Each run checks the exact accounting. Also: the same path
//! under mainnet-like and devnet-like rent, wrapped SOL the user held before
//! (untouched), and the measurements (compute units, transaction sizes).
//! Run with `-- --nocapture` to see the numbers.

mod common;
mod direct_support;

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::{instruction::Instruction, system_instruction},
};
use common::{amm::*, *};
use direct_support::*;
use litesvm::LiteSVM;
use rung::events::DirectFilled;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

/// What one direct buy cost and measured (printed when run with --nocapture).
#[allow(dead_code)]
#[derive(Debug)]
struct Fill {
    tx_cu: u64,
    rung_cu: u64,
    tokens: u64,
    accumulator_rent: u64,
    user_ata_rent: u64,
}

/// Sends the user's buy and checks the exact accounting: the user's tokens
/// rose by `tokens_bought`; the user's SOL fell by the signature fee, the SOL
/// the buy spent and the rents of the accounts it created for good (the
/// user's token account, the venue's volume account of the user); the
/// temporary wrapped-SOL account is gone; the program holds nothing new and
/// writes nothing.
fn fill(svm: &mut LiteSVM, market: &Market, d: &Direct) -> Fill {
    let user = d.user_key();
    let (mint, tp) = (market.mint(), market.token_program());
    let user_ata = ata(&user, &mint, &tp);
    let accumulator = market.accumulator(&user);
    let u0 = balance(svm, &user);
    let tokens0 = token_balance(svm, &user_ata).unwrap_or(0);
    let ata_existed = exists(svm, &user_ata);
    let acc0 = balance(svm, &accumulator);
    let user_wsol0 = raw(svm, &wsol_ata(&user));
    let reference0 = raw(svm, &d.reference());
    let res = buy(svm, market, d);
    if let Err(f) = &res {
        panic!("buy failed: {:?}\n{}", f.err, f.meta.pretty_logs());
    }
    let e = events_of::<DirectFilled>(&res).remove(0);
    let user_ata_rent = if ata_existed { 0 } else { balance(svm, &user_ata) };
    let accumulator_rent = balance(svm, &accumulator) - acc0;
    assert!(e.tokens_bought >= e.min_tokens_out);
    assert_eq!(e.lamports_spent, d.args.amount);
    assert_eq!(token_balance(svm, &user_ata).unwrap(), tokens0 + e.tokens_bought);
    assert_eq!(u0 - balance(svm, &user), SIG_FEE + e.lamports_spent + user_ata_rent + accumulator_rent, "exact cost");
    assert!(!exists(svm, &temp_wsol(&user, &d.args.ref_key)), "temporary wrapped-SOL account closed");
    assert_eq!(raw(svm, &wsol_ata(&user)), user_wsol0, "the user's own wrapped SOL untouched");
    assert_eq!(raw(svm, &d.reference()), reference0, "the buy writes nothing");
    assert_eq!(balance(svm, &rung::FEE_RECIPIENT), 0);
    assert_eq!(e.fee_lamports, 0);
    Fill { tx_cu: cu_of(&res), rung_cu: rung_cu(&res), tokens: e.tokens_bought, accumulator_rent, user_ata_rent }
}

fn next(d: &Direct, svm: &LiteSVM, market: &Market, seen: u64) -> Direct {
    let reserves = market.reserves(svm);
    let ref_key = Keypair::new();
    let args = args_at(market, d.args.amount, seen, reserves, slot_of(svm), &ref_key.pubkey());
    Direct { user: d.user.insecure_clone(), ref_key, args }
}

// --- doubles -------------------------------------------------------------------

#[test]
fn mock_curve_spl_and_token_2022() {
    for tp in [TOKEN, TOKEN_2022] {
        let (mut env, market, d) = curve_direct(tp);
        let first = fill(&mut env.svm, &market, &d);
        assert_eq!(first.tokens, d.args.expected_tokens_seen);
        assert!(first.accumulator_rent > 0 && first.user_ata_rent > 0);
        let (vt, vq) = env.reserves();
        let d2 = next(&d, &env.svm, &market, mock_quote(AMOUNT, vt, vq));
        let later = fill(&mut env.svm, &market, &d2);
        assert_eq!((later.accumulator_rent, later.user_ata_rent), (0, 0));
        println!("mock curve {tp}: first {first:?} | later {later:?}");
    }
}

#[test]
fn mock_pool_spl_and_token_2022() {
    for tp in [TOKEN, TOKEN_2022] {
        let (mut env, market, d) = pool_direct(tp);
        let first = fill(&mut env.svm, &market, &d);
        assert_eq!(first.tokens, d.args.expected_tokens_seen);
        let (base, quote) = env.amm_reserves();
        let d2 = next(&d, &env.svm, &market, mock_amm_quote(AMOUNT, base, quote));
        let later = fill(&mut env.svm, &market, &d2);
        assert_eq!((later.accumulator_rent, later.user_ata_rent), (0, 0));
        println!("mock pool {tp}: first {first:?} | later {later:?}");
    }
}

#[test]
fn wrapped_sol_the_user_holds_is_untouched_by_a_pool_buy() {
    let (mut env, market, d) = pool_direct(TOKEN);
    let user = d.user.insecure_clone();
    let me = user.pubkey();
    assert_ok(&send(&mut env.svm, &wrap_sol_ixs(&me, 777_777_777), &user, &[]));
    let before = raw(&env.svm, &wsol_ata(&me));
    fill(&mut env.svm, &market, &d);
    assert_eq!(raw(&env.svm, &wsol_ata(&me)), before, "to the lamport");
}

#[test]
fn exact_accounting_holds_under_mainnet_like_and_devnet_like_rent() {
    for per_byte_year in [MAINNET_LIKE_LAMPORTS_PER_BYTE_YEAR, DEVNET_LIKE_LAMPORTS_PER_BYTE_YEAR] {
        let rent = rent_with(per_byte_year);
        let (mut env, market, d) = curve_direct(TOKEN);
        env.svm.set_sysvar(&rent);
        let f = fill(&mut env.svm, &market, &d);
        assert_eq!(f.user_ata_rent, env.rent(165));
        let (mut env, market, d) = pool_direct(TOKEN);
        env.svm.set_sysvar(&rent);
        let g = fill(&mut env.svm, &market, &d);
        assert_eq!(g.user_ata_rent, env.rent(165));
        // A record and its close under this rent too.
        let payer = env.new_funded_keypair(1_000_000_000);
        let d3 = next(&d, &env.svm, &market, 1);
        assert_ok(&record(&mut env.svm, &market, &d3, &payer, 0));
        assert_eq!(balance(&env.svm, &d3.reference()), env.rent(rung::direct::REFERENCE_RECORD_LEN));
        println!("rent {per_byte_year}/byte-year (token account {}): curve {f:?} | pool {g:?}", env.rent(165));
    }
}

// --- real programs (mainnet fixtures) ---------------------------------------------

/// Tokens a plain wallet's direct buy of `amount` returns now (simulated).
fn real_quote(svm: &mut LiteSVM, market: &Market, amount: u64) -> u64 {
    let w = Keypair::new();
    svm.airdrop(&w.pubkey(), 10_000_000_000).unwrap();
    let me = w.pubkey();
    let (mint, tp) = (market.mint(), market.token_program());
    let mut ixs = vec![cu_limit_ix(CU_LIMIT), create_ata_ix(&me, &me, &mint, &tp)];
    let buy = match market {
        Market::Curve { .. } => {
            let mut metas = market.buy_metas(&me, &Pubkey::default());
            metas[8].is_signer = true;
            let mut data = rung::venue::BUY_EXACT_QUOTE_IN_V3_DISCRIMINATOR.to_vec();
            data.extend_from_slice(&amount.to_le_bytes());
            data.extend_from_slice(&1u64.to_le_bytes());
            data.push(0);
            Instruction { program_id: PUMP, accounts: metas, data }
        }
        Market::Pool { pool, buyback_wsol, .. } => {
            let metas = amm_buy_accounts(&me, &mint, &tp, pool, buyback_wsol, true);
            ixs.extend(wrap_sol_ixs(&me, amount));
            Instruction { program_id: PUMP_SWAP, accounts: metas, data: amm_buy_data(amount, 1) }
        }
    };
    ixs.push(buy);
    svm.expire_blockhash();
    let tx = Transaction::new_signed_with_payer(&ixs, Some(&me), &[&w], svm.latest_blockhash());
    let sim = svm.simulate_transaction(tx).unwrap_or_else(|e| panic!("quote failed: {:?}\n{}", e.err, e.meta.pretty_logs()));
    let a = ata(&me, &mint, &tp);
    let acc = sim.post_accounts.iter().find(|(x, _)| *x == a).expect("ATA in post accounts");
    token_amount(&solana_account::Account::from(acc.1.clone()).data)
}

fn real(name: &str) {
    let Some(mut env) = direct_support::real::load(name) else { return };
    let market = env.market.clone();
    let svm = &mut env.svm;
    let quote = real_quote(svm, &market, AMOUNT);
    let user = Keypair::new();
    svm.airdrop(&user.pubkey(), USER_AIRDROP).unwrap();
    let ref_key = Keypair::new();
    let args = args_at(&market, AMOUNT, quote, market.reserves(svm), slot_of(svm), &ref_key.pubkey());
    let d = Direct { user, ref_key, args };
    let first = fill(svm, &market, &d);
    assert_eq!(first.tokens, quote, "the real program gives what a plain wallet gets");

    // With a record (relayer-paid), level 1, one slot later.
    let quote2 = real_quote(svm, &market, AMOUNT);
    let mut d2 = next(&d, svm, &market, quote2);
    d2.args.ref_key = d2.ref_key.pubkey();
    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    let rec = record(svm, &market, &d2, &payer, 0);
    let record_cu = rung_cu(&rec);
    assert_ok(&rec);
    let s = slot_of(svm);
    svm.warp_to_slot(s + 1);
    let lvl = set_level(svm, &d2, &payer, 1);
    let level_cu = rung_cu(&lvl);
    assert_ok(&lvl);
    let later = fill(svm, &market, &d2);
    assert_eq!(later.tokens, quote2);
    println!("real {name} ({}): first {first:?} | later (record, level 1) {later:?} | record_reference CU {record_cu} | set_level CU {level_cu}", market.token_program());

    // A price beyond the cap: the real program refuses, nothing moves.
    let quote3 = real_quote(svm, &market, AMOUNT);
    let d3 = next(&d, svm, &market, quote3 * 112 / 100);
    let before = BuyState::of(svm, &market, &d3);
    assert!(buy(svm, &market, &d3).is_err());
    assert_eq!(BuyState::of(svm, &market, &d3), before.user_paid(SIG_FEE));
}

#[test]
fn real_pump_curve() {
    real("pump");
}

#[test]
fn real_pumpswap_pool() {
    real("pumpswap");
}

// --- measurements ------------------------------------------------------------------

/// Serialized size of a legacy transaction with `signers` signatures, counted
/// from the wire format (compact-u16 lengths), and its number of account keys.
fn legacy_tx_size(ixs: &[Instruction], payer: &Pubkey, signers: usize) -> (usize, usize) {
    let compact = |n: usize| if n < 0x80 { 1 } else if n < 0x4000 { 2 } else { 3 };
    let m = Message::new(ixs, Some(payer));
    let keys = m.account_keys.len();
    let mut size = compact(signers) + 64 * signers;
    size += 3 + compact(keys) + 32 * keys + 32;
    size += compact(m.instructions.len());
    for ix in &m.instructions {
        size += 1 + compact(ix.accounts.len()) + ix.accounts.len() + compact(ix.data.len()) + ix.data.len();
    }
    (size, keys)
}

/// The client's Jito tip (jito.ts): a transfer plus the read-only "jitodontfront" marker.
fn jito_tip_ix(from: &Pubkey) -> Instruction {
    let tip: Pubkey = "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5".parse().unwrap();
    let mut ix = system_instruction::transfer(from, &tip, 1_000);
    ix.accounts.push(AccountMeta::new_readonly("jitodontfront111111111111111111111111111111".parse().unwrap(), false));
    ix
}

fn cu_price_ix(micro_lamports: u64) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&micro_lamports.to_le_bytes());
    Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data }
}

fn pool_market(tp: Pubkey) -> Market {
    let mint = Pubkey::new_unique();
    let address = canonical_pool(&mint);
    Market::Pool {
        mint,
        token_program: tp,
        pool: AmmPool { address, base_token_account: ata(&address, &mint, &tp), quote_token_account: ata(&address, &WSOL, &TOKEN) },
        buyback_wsol: buyback_wsol_account(),
    }
}

#[test]
fn transaction_sizes() {
    let svm = LiteSVM::new();
    let user = Pubkey::new_unique();
    let markets: Vec<(&str, Market)> = vec![
        ("curve SPL", Market::Curve { mint: Pubkey::new_unique(), token_program: TOKEN, buyback: BUYBACK_RECIPIENT }),
        ("curve Token-2022", Market::Curve { mint: Pubkey::new_unique(), token_program: TOKEN_2022, buyback: BUYBACK_RECIPIENT }),
        ("pool SPL", pool_market(TOKEN)),
        ("pool Token-2022", pool_market(TOKEN_2022)),
    ];
    for (what, market) in markets {
        let ref_key = Pubkey::new_unique();
        let args = args_at(&market, AMOUNT, 1_000, (1, 1), 1, &ref_key);
        let accounts = BuyAccounts::new(&user, &market, &ref_key);
        let mut ixs = buy_tx_ixs(&svm, &market, &accounts, &args);
        let (plain, keys) = legacy_tx_size(&ixs, &user, 1);
        ixs.insert(1, cu_price_ix(1));
        ixs.push(jito_tip_ix(&user));
        let (full, full_keys) = legacy_tx_size(&ixs, &user, 1);
        println!("SIZE buy {what}: {plain} bytes ({keys} keys); + CU price + Jito tip: {full} bytes ({full_keys} keys) (limit 1232)");
        assert!(full <= 1232, "{what}: {full} bytes");
        // Still one createAccountWithSeed on the pool path.
        let creates = ixs.iter().filter(|i| i.program_id == SYSTEM && i.data.first() == Some(&3)).count();
        assert_eq!(creates, usize::from(matches!(market, Market::Pool { .. })), "{what}");
    }
    let ref_key = Pubkey::new_unique();
    for (what, market) in [("curve", Market::Curve { mint: Pubkey::new_unique(), token_program: TOKEN, buyback: BUYBACK_RECIPIENT }), ("pool", pool_market(TOKEN))] {
        let ix = record_ix(&ref_key, &user, &market, 0);
        let (size, keys) = legacy_tx_size(&[ix], &user, 2);
        println!("SIZE record_reference {what}: {size} bytes ({keys} keys, 2 signatures)");
    }
    let (size, _) = legacy_tx_size(&[set_level_ix(&ref_key, &user, &reference_pda(&ref_key), 1)], &user, 2);
    println!("SIZE set_level: {size} bytes (2 signatures)");
}
