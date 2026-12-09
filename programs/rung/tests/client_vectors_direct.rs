//! Test vectors of the direct ladder for the TypeScript client
//! (`client/test/vectors-direct.json`): the instructions of the user's buy
//! transaction (curve and pool, SPL Token and Token-2022 targets, two rent
//! values), the record, level and close instructions, PDAs, transaction sizes,
//! a decoded `ReferenceRecord`, and real logs and errors from runs against the
//! doubles. Inputs are fixed, so the file only changes when the program or the
//! helpers change. `client/test/direct.test.ts` checks the client against it.

mod common;
mod direct_support;

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::{instruction::Instruction, system_instruction},
};
use common::{amm::*, *};
use direct_support::*;
use litesvm::{types::TransactionResult, LiteSVM};
use rung::{events::DirectFilled, DirectBuyArgs, LEVEL_CANCELLED};
use serde_json::{json, Value};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn ix_json(ix: &Instruction) -> Value {
    let metas: Vec<Value> = ix
        .accounts
        .iter()
        .map(|m| json!({ "pubkey": m.pubkey.to_string(), "is_signer": m.is_signer, "is_writable": m.is_writable }))
        .collect();
    json!({ "program_id": ix.program_id.to_string(), "data": hex(&ix.data), "accounts": metas })
}
fn key(byte: u8) -> Pubkey {
    Pubkey::new_from_array([byte; 32])
}
fn legacy_tx_size(ixs: &[Instruction], payer: &Pubkey, signers: usize) -> usize {
    let compact = |n: usize| if n < 0x80 { 1 } else if n < 0x4000 { 2 } else { 3 };
    let m = Message::new(ixs, Some(payer));
    let keys = m.account_keys.len();
    let mut size = compact(signers) + 64 * signers + 3 + compact(keys) + 32 * keys + 32 + compact(m.instructions.len());
    for ix in &m.instructions {
        size += 1 + compact(ix.accounts.len()) + ix.accounts.len() + compact(ix.data.len()) + ix.data.len();
    }
    size
}
fn cu_price_ix(micro_lamports: u64) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&micro_lamports.to_le_bytes());
    Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data }
}
const JITO_TIP_ACCOUNT: &str = "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5";
const JITO_DONT_FRONT: &str = "jitodontfront111111111111111111111111111111";
fn jito_tip_ix(from: &Pubkey) -> Instruction {
    let mut ix = system_instruction::transfer(from, &JITO_TIP_ACCOUNT.parse().unwrap(), 1_000);
    ix.accounts.push(AccountMeta::new_readonly(JITO_DONT_FRONT.parse().unwrap(), false));
    ix
}

fn args_json(a: &DirectBuyArgs) -> Value {
    json!({
        "venue": format!("{:?}", a.venue), "amount": a.amount.to_string(), "expected_tokens_seen": a.expected_tokens_seen.to_string(),
        "seen_quote_reserve": a.seen_quote_reserve.to_string(), "seen_base_reserve": a.seen_base_reserve.to_string(),
        "cap_bps": a.cap_bps, "rungs_bps": a.rungs_bps.to_vec(), "sign_slot": a.sign_slot.to_string(),
        "valid_until_slot": a.valid_until_slot.to_string(), "ref_key": a.ref_key.to_string(), "fee_bps": a.fee_bps,
    })
}

fn logs_of(res: &TransactionResult) -> Vec<String> {
    match res {
        Ok(m) => m.logs.clone(),
        Err(f) => f.meta.logs.clone(),
    }
}
fn events_json(logs: &[String]) -> Value {
    events::<DirectFilled>(logs)
        .iter()
        .map(|e| {
            json!({
                "name": "DirectFilled", "user": e.user.to_string(), "mint": e.mint.to_string(), "venue": format!("{:?}", e.venue),
                "amount": e.amount.to_string(), "tokensBought": e.tokens_bought.to_string(), "lamportsSpent": e.lamports_spent.to_string(),
                "rungIndex": e.rung_index, "rungBps": e.rung_bps, "minTokensOut": e.min_tokens_out.to_string(),
                "referenceSlot": e.reference_slot.to_string(), "expectedTokensSeen": e.expected_tokens_seen.to_string(),
                "capBps": e.cap_bps, "feeLamports": e.fee_lamports.to_string(), "slot": e.slot.to_string(),
            })
        })
        .collect()
}
fn log_case(name: &str, res: &TransactionResult) -> Value {
    let logs = logs_of(res);
    json!({ "name": name, "logs": logs, "events": events_json(&logs) })
}
fn error_case(name: &str, res: &TransactionResult, program: &Pubkey, code: u32, kind: &str, program_ids: &[Pubkey]) -> Value {
    assert_code(res, code);
    let (index, c) = match &res.as_ref().unwrap_err().err {
        solana_transaction_error::TransactionError::InstructionError(i, anchor_lang::solana_program::instruction::error::InstructionError::Custom(c)) => (*i, *c),
        other => panic!("{other:?}"),
    };
    json!({
        "name": name, "err": { "InstructionError": [index, { "Custom": c }] }, "logs": logs_of(res),
        "program_ids": program_ids.iter().map(|p| p.to_string()).collect::<Vec<_>>(),
        "expected": { "program": program.to_string(), "code": code, "kind": kind },
    })
}

/// Curve double with a fixed user, ref_key and mint (logs carry them).
fn fixed_curve(seed: u8) -> (Env, Market, Direct) {
    let mut env = Env::new();
    ensure_wsol_mint(&mut env);
    let mint = key(seed + 2);
    env.create_mint(&mint, TOKEN);
    env.create_curve(&mint, VIRTUAL_TOKEN, VIRTUAL_QUOTE, false);
    env.mint = mint;
    let market = Market::curve(&env);
    let user = Keypair::new_from_array([seed; 32]);
    env.svm.airdrop(&user.pubkey(), USER_AIRDROP).unwrap();
    let ref_key = Keypair::new_from_array([seed + 1; 32]);
    let args = args_at(&market, AMOUNT, mock_quote(AMOUNT, VIRTUAL_TOKEN, VIRTUAL_QUOTE), (VIRTUAL_QUOTE, VIRTUAL_TOKEN), env.slot(), &ref_key.pubkey());
    (env, market, Direct { user, ref_key, args })
}

fn fixed_pool(seed: u8) -> (AmmEnv, Market, Direct) {
    let mut amm = AmmEnv::new();
    let mint = key(seed + 2);
    amm.env.create_mint(&mint, TOKEN);
    amm.env.mint = mint;
    amm.pool = amm.create_pool(&mint, 0, &pool_authority_pda(&mint), &WSOL, POOL_BASE, POOL_QUOTE, 0);
    let market = Market::pool(&amm);
    let user = Keypair::new_from_array([seed; 32]);
    amm.env.svm.airdrop(&user.pubkey(), USER_AIRDROP).unwrap();
    let ref_key = Keypair::new_from_array([seed + 1; 32]);
    let args = args_at(&market, AMOUNT, mock_amm_quote(AMOUNT, POOL_BASE, POOL_QUOTE), (POOL_QUOTE, POOL_BASE), amm.env.slot(), &ref_key.pubkey());
    (amm, market, Direct { user, ref_key, args })
}

fn pool_for(mint: &Pubkey, tp: Pubkey) -> Market {
    let address = canonical_pool(mint);
    Market::Pool {
        mint: *mint,
        token_program: tp,
        pool: AmmPool { address, base_token_account: ata(&address, mint, &tp), quote_token_account: ata(&address, &WSOL, &TOKEN) },
        buyback_wsol: buyback_wsol_account(),
    }
}

#[test]
fn write_direct_client_vectors() {
    let (user, ref_key, payer, mint) = (key(1), key(2), key(3), key(4));
    let curve_args = |tp_market: &Market| DirectBuyArgs {
        venue: tp_market.venue(),
        amount: 100_000_000,
        expected_tokens_seen: 3_456_789_012_345,
        seen_quote_reserve: 30_000_000_000,
        seen_base_reserve: 1_073_000_000_000_000,
        cap_bps: 1_500,
        rungs_bps: [100, 300, 700],
        sign_slot: 470_000_000,
        valid_until_slot: 470_000_150,
        ref_key,
        fee_bps: 0,
    };
    // --- The user's buy transaction on four markets, two rents ---------------------
    let svm_default = LiteSVM::new();
    let mut svm_mainnet = LiteSVM::new();
    svm_mainnet.set_sysvar(&rent_with(MAINNET_LIKE_LAMPORTS_PER_BYTE_YEAR));
    let markets: Vec<(&str, Market)> = vec![
        ("curve_spl", Market::Curve { mint, token_program: TOKEN, buyback: BUYBACK_RECIPIENT }),
        ("curve_2022", Market::Curve { mint, token_program: TOKEN_2022, buyback: BUYBACK_RECIPIENT }),
        ("pool_spl", pool_for(&mint, TOKEN)),
        ("pool_2022", pool_for(&mint, TOKEN_2022)),
    ];
    let mut buys = serde_json::Map::new();
    for (name, market) in &markets {
        let args = curve_args(market);
        let accounts = BuyAccounts::new(&user, market, &ref_key);
        let mut by_rent = Vec::new();
        for svm in [&svm_default, &svm_mainnet] {
            let token_account_rent = svm.minimum_balance_for_rent_exemption(165);
            let ixs = buy_tx_ixs(svm, market, &accounts, &args);
            // As the client builds it: CU limit, CU price, ..., Jito tip last.
            let mut full = ixs.clone();
            full.insert(1, cu_price_ix(1));
            full.push(jito_tip_ix(&user));
            by_rent.push(json!({
                "token_account_rent": token_account_rent.to_string(),
                "instructions": full.iter().map(ix_json).collect::<Vec<_>>(),
                "size": legacy_tx_size(&full, &user, 1),
            }));
        }
        buys.insert(name.to_string(), json!({ "args": args_json(&args), "by_rent": by_rent }));
    }

    // --- Record, level, close ------------------------------------------------------
    let reference = reference_pda(&ref_key);
    let record_curve = record_ix(&ref_key, &payer, &markets[0].1, 0);
    let record_pool = record_ix(&ref_key, &payer, &markets[2].1, LEVEL_CANCELLED);
    let records = json!({
        "curve_level_0": { "instruction": ix_json(&record_curve), "size": legacy_tx_size(&[record_curve.clone()], &payer, 2) },
        "pool_level_255": { "instruction": ix_json(&record_pool), "size": legacy_tx_size(&[record_pool.clone()], &payer, 2) },
        "set_level_2": ix_json(&set_level_ix(&ref_key, &payer, &reference, 2)),
        "close": ix_json(&close_reference_ix(&reference, &payer)),
    });
    // The temporary wrapped-SOL account of an order, from the program's own
    // functions (and checked against the harness's independent ones).
    let wsol_seeds: Vec<Value> = [(user, ref_key), (key(1), Pubkey::new_from_array(core::array::from_fn(|i| (i * 17 + 3) as u8))), (key(9), key(0xff)), (key(9), key(0))]
        .iter()
        .map(|(u, k)| {
            let seed = rung::direct::direct_wsol_seed(k);
            let seed = std::str::from_utf8(&seed).unwrap().to_string();
            let address = rung::direct::direct_temp_wsol(u, k).unwrap();
            assert_eq!((seed.clone(), address), (wsol_seed(k), temp_wsol(u, k)));
            json!({ "user": u.to_string(), "ref_key": k.to_string(), "seed": seed, "address": address.to_string() })
        })
        .collect();
    let pdas = json!({
        "reference": reference.to_string(),
        "temp_wsol": rung::direct::direct_temp_wsol(&user, &ref_key).unwrap().to_string(),
        "old_fixed_temp_wsol": old_fixed_temp_wsol(&user).to_string(),
        "wsol_seeds": wsol_seeds,
        "user_ata_spl": ata(&user, &mint, &TOKEN).to_string(),
        "user_ata_2022": ata(&user, &mint, &TOKEN_2022).to_string(),
        "canonical_pool": canonical_pool(&mint).to_string(),
    });

    // --- Math: the limit the program computes ---------------------------------------
    let args = curve_args(&markets[0].1);
    let limits: Vec<Value> = [
        (args.seen_quote_reserve, args.seen_base_reserve, 0u8),
        (args.seen_quote_reserve * 98 / 100, args.seen_base_reserve, 0),
        (args.seen_quote_reserve * 103 / 100, args.seen_base_reserve, 1),
        (args.seen_quote_reserve * 3 / 2, args.seen_base_reserve, 2),
        (1, u64::MAX, 2),
        (u64::MAX, 1, 0),
    ]
    .iter()
    .map(|&(q, b, level)| {
        let r = rung::venue::CurveReserves { virtual_quote_reserves: q, virtual_token_reserves: b, complete: false };
        json!({
            "reference_quote": q.to_string(), "reference_base": b.to_string(), "rung_index": level,
            "min_tokens_out": rung::direct::direct_min_tokens(&args, &r, level).map(|m| m.to_string()).unwrap_or_else(|_| "error".into()),
        })
    })
    .collect();

    // --- Runs against the doubles ----------------------------------------------------
    let (mut a, market_a, da) = fixed_curve(10);
    let filled_fallback = buy(&mut a.svm, &market_a, &da);
    assert_ok(&filled_fallback);

    let (mut b, market_b, db) = fixed_pool(20);
    let payer_b = Keypair::new_from_array([23; 32]);
    b.env.svm.airdrop(&payer_b.pubkey(), 1_000_000_000).unwrap();
    let recorded = record(&mut b.env.svm, &market_b, &db, &payer_b, 0);
    assert_ok(&recorded);
    let record_account = b.env.svm.get_account(&db.reference()).unwrap();
    let r = reference_record(&b.env.svm, &db.reference()).unwrap();
    let account = json!({
        "data": hex(&record_account.data),
        "decoded": {
            "mint": r.mint.to_string(), "venue": format!("{:?}", r.venue), "quoteReserve": r.quote_reserve.to_string(),
            "baseReserve": r.base_reserve.to_string(), "slot": r.slot.to_string(), "level": r.level,
            "levelSlot": r.level_slot.to_string(), "payer": r.payer.to_string(), "bump": r.bump,
        },
    });
    let s = b.env.slot();
    b.env.warp(s + 1);
    assert_ok(&set_level(&mut b.env.svm, &db, &payer_b, 1));
    let filled_pool = buy(&mut b.env.svm, &market_b, &db);
    assert_ok(&filled_pool);

    let (mut c, market_c, dc) = fixed_curve(30);
    let payer_c = Keypair::new_from_array([33; 32]);
    c.svm.airdrop(&payer_c.pubkey(), 1_000_000_000).unwrap();
    assert_ok(&record(&mut c.svm, &market_c, &dc, &payer_c, LEVEL_CANCELLED));
    let cancelled = buy(&mut c.svm, &market_c, &dc);
    let (mut e, market_e, de) = fixed_curve(40);
    e.set_price(VIRTUAL_TOKEN, quote_reserves_up(VIRTUAL_QUOTE, 300));
    let slippage = buy(&mut e.svm, &market_e, &de);

    let program_ids = [COMPUTE_BUDGET, rung::ID];
    let out = json!({
        "about": "Written by programs/rung/tests/client_vectors_direct.rs; do not edit by hand.",
        "constants": {
            "fee_recipient": rung::FEE_RECIPIENT.to_string(), "direct_fee_bps": rung::DIRECT_FEE_BPS,
            "reference_record_len": rung::direct::REFERENCE_RECORD_LEN,
            "max_direct_lifetime_slots": rung::MAX_DIRECT_LIFETIME_SLOTS.to_string(), "reference_lifetime_slots": rung::REFERENCE_LIFETIME_SLOTS.to_string(),
            "direct_wsol_seed_key_bytes": rung::DIRECT_WSOL_SEED_KEY_BYTES,
            "jito_tip_account": JITO_TIP_ACCOUNT, "cu_limit": CU_LIMIT,
        },
        "inputs": { "user": user.to_string(), "ref_key": ref_key.to_string(), "payer": payer.to_string(), "mint": mint.to_string(), "buyback_recipient": BUYBACK_RECIPIENT.to_string(), "buyback_wsol": buyback_wsol_account().to_string() },
        "buys": buys,
        "records": records,
        "pdas": pdas,
        "limits": { "args": args_json(&args), "cases": limits },
        "account": account,
        "logs": [log_case("buy_direct_curve_fallback", &filled_fallback), log_case("buy_direct_pool_level_1", &filled_pool)],
        "errors": [
            error_case("order_cancelled", &cancelled, &rung::ID, rung_code(rung::error::RungError::OrderCancelled), "rung", &program_ids),
            error_case("pump_slippage", &slippage, &PUMP, PUMP_SLIPPAGE, "slippage", &program_ids),
        ],
    });
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../client/test/vectors-direct.json");
    std::fs::write(&path, serde_json::to_string_pretty(&out).unwrap() + "\n").unwrap();
}
