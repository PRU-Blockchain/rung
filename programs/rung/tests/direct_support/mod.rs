//! Harness for the direct ladder (`record_reference`, `set_level`,
//! `close_reference`, `buy_direct`). Used next to `common` by the direct test
//! files (`mod common; mod direct_support;`), so the classic harness stays as
//! it is.
//!
//! The user's one buy transaction is built here the way the client builds it:
//! curve: [CU limit, buy_direct]; pool: [CU limit, createAccountWithSeed (the
//! order's temporary wrapped-SOL account, owner SPL Token), InitializeAccount3,
//! buy_direct, CloseAccount (owner = the user)]. SPL Token instructions are
//! packed by hand, as in `common`.
#![allow(dead_code)]

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::{clock::Clock, instruction::Instruction, system_instruction},
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use litesvm::{types::TransactionResult, LiteSVM};
use rung::{state::ReferenceRecord, DirectBuyArgs, Venue};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

use super::common::{amm::*, *};

pub mod real;

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

pub fn reference_pda(ref_key: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[rung::REFERENCE_SEED, ref_key.as_ref()], &rung::ID).0
}

/// Seed of an order's temporary wrapped-SOL account, computed here on its own
/// (not with the program's function): the lowercase hex of the ref_key's first
/// 16 bytes, 32 ASCII characters.
pub fn wsol_seed(ref_key: &Pubkey) -> String {
    ref_key.as_ref()[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// The temporary wrapped-SOL account a pool buy pays from: one per order,
/// `createWithSeed(user, wsol_seed(ref_key), SPL Token)`.
pub fn temp_wsol(user: &Pubkey, ref_key: &Pubkey) -> Pubkey {
    Pubkey::create_with_seed(user, &wsol_seed(ref_key), &TOKEN).unwrap()
}

/// The seed the first version used for every order of a user. Anyone could
/// fund its address in advance and block all of the user's pool buys.
pub const OLD_FIXED_WSOL_SEED: &str = "rung-direct-wsol";
pub fn old_fixed_temp_wsol(user: &Pubkey) -> Pubkey {
    Pubkey::create_with_seed(user, OLD_FIXED_WSOL_SEED, &TOKEN).unwrap()
}

pub const TOKEN_ACCOUNT_LEN: u64 = 165;

// ---------------------------------------------------------------------------
// Markets: where the buy happens, and its 17 accounts for a given buyer
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub enum Market {
    Curve { mint: Pubkey, token_program: Pubkey, buyback: Pubkey },
    Pool { mint: Pubkey, token_program: Pubkey, pool: AmmPool, buyback_wsol: Pubkey },
}

impl Market {
    pub fn curve(env: &Env) -> Self {
        Market::Curve { mint: env.mint, token_program: env.token_program, buyback: BUYBACK_RECIPIENT }
    }
    pub fn pool(env: &AmmEnv) -> Self {
        Market::Pool { mint: env.mint, token_program: env.token_program, pool: env.pool, buyback_wsol: buyback_wsol_account() }
    }
    pub fn venue(&self) -> Venue {
        match self {
            Market::Curve { .. } => Venue::Curve,
            Market::Pool { .. } => Venue::PumpSwap,
        }
    }
    pub fn mint(&self) -> Pubkey {
        match self {
            Market::Curve { mint, .. } | Market::Pool { mint, .. } => *mint,
        }
    }
    pub fn token_program(&self) -> Pubkey {
        match self {
            Market::Curve { token_program, .. } | Market::Pool { token_program, .. } => *token_program,
        }
    }
    /// The venue's 17 buy accounts with `buyer` as the buyer (not marked as a
    /// signer here; the buyer signs the transaction). For a pool, the quote
    /// account is the buyer's temporary wrapped-SOL account of this order.
    pub fn buy_metas(&self, buyer: &Pubkey, ref_key: &Pubkey) -> Vec<AccountMeta> {
        match self {
            Market::Curve { mint, token_program, buyback } => {
                let mut m = buy_accounts(buyer, mint, token_program, false);
                m[13] = AccountMeta::new(*buyback, false);
                m
            }
            Market::Pool { mint, token_program, pool, buyback_wsol } => {
                let mut m = amm_buy_accounts(buyer, mint, token_program, pool, buyback_wsol, false);
                m[6] = AccountMeta::new(temp_wsol(buyer, ref_key), false);
                m
            }
        }
    }
    pub fn accumulator(&self, buyer: &Pubkey) -> Pubkey {
        match self {
            Market::Curve { .. } => accumulator_pda(buyer),
            Market::Pool { .. } => amm_accumulator_pda(buyer),
        }
    }
    /// `record_reference`'s venue account and remaining accounts.
    pub fn venue_accounts(&self) -> (Pubkey, Vec<AccountMeta>) {
        match self {
            Market::Curve { mint, .. } => (curve_pda(mint), vec![]),
            Market::Pool { pool, .. } => (
                pool.address,
                vec![AccountMeta::new_readonly(pool.base_token_account, false), AccountMeta::new_readonly(pool.quote_token_account, false)],
            ),
        }
    }
    /// (quote, base) reserves now, in the program's convention.
    pub fn reserves(&self, svm: &LiteSVM) -> (u64, u64) {
        match self {
            Market::Curve { mint, .. } => {
                let r = rung::venue::parse_curve_reserves(&svm.get_account(&curve_pda(mint)).unwrap().data).unwrap();
                (r.virtual_quote_reserves, r.virtual_token_reserves)
            }
            Market::Pool { pool, .. } => {
                let p = rung::pump_swap::parse_pool(&svm.get_account(&pool.address).unwrap().data).unwrap();
                let base = token_amount(&svm.get_account(&pool.base_token_account).unwrap().data);
                let quote = token_amount(&svm.get_account(&pool.quote_token_account).unwrap().data);
                let r = rung::pump_swap::pool_reserves(&p, base, quote).unwrap();
                (r.virtual_quote_reserves, r.virtual_token_reserves)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// SPL Token instructions (packed by hand)
// ---------------------------------------------------------------------------

pub fn init_account3_ix(account: &Pubkey, mint: &Pubkey, owner: &Pubkey, token_program: &Pubkey) -> Instruction {
    let mut data = vec![18u8];
    data.extend_from_slice(owner.as_ref());
    Instruction {
        program_id: *token_program,
        accounts: vec![AccountMeta::new(*account, false), AccountMeta::new_readonly(*mint, false)],
        data,
    }
}

/// The pool path's wrapped SOL: a temporary account at
/// `createWithSeed(user, wsol_seed(ref_key), SPL Token)` holding `amount`
/// (plus its rent), created before the buy and closed to the user after it.
pub fn temp_wsol_open_ixs(user: &Pubkey, ref_key: &Pubkey, amount: u64, rent: u64) -> Vec<Instruction> {
    temp_wsol_open_ixs_with_seed(user, &wsol_seed(ref_key), amount, rent)
}
pub fn temp_wsol_open_ixs_with_seed(user: &Pubkey, seed: &str, amount: u64, rent: u64) -> Vec<Instruction> {
    let temp = Pubkey::create_with_seed(user, seed, &TOKEN).unwrap();
    let mut create = system_instruction::create_account_with_seed(user, &temp, user, seed, amount + rent, TOKEN_ACCOUNT_LEN, &TOKEN);
    // As web3.js builds it: the base account is left out when it is the payer.
    create.accounts.truncate(2);
    vec![create, init_account3_ix(&temp, &WSOL, user, &TOKEN)]
}
pub fn temp_wsol_close_ix(user: &Pubkey, ref_key: &Pubkey) -> Instruction {
    close_account_ix(&temp_wsol(user, ref_key), user, user, &TOKEN)
}

// ---------------------------------------------------------------------------
// Rung's direct instructions
// ---------------------------------------------------------------------------

pub fn record_ix(ref_key: &Pubkey, payer: &Pubkey, market: &Market, initial_level: u8) -> Instruction {
    let (venue_state, remaining) = market.venue_accounts();
    record_ix_with(ref_key, payer, &market.mint(), &venue_state, &remaining, market.venue(), initial_level)
}

pub fn record_ix_with(
    ref_key: &Pubkey,
    payer: &Pubkey,
    mint: &Pubkey,
    venue_state: &Pubkey,
    remaining: &[AccountMeta],
    venue: Venue,
    initial_level: u8,
) -> Instruction {
    let mut accounts = rung::accounts::RecordReference {
        ref_key: *ref_key,
        payer: *payer,
        reference: reference_pda(ref_key),
        mint: *mint,
        venue_state: *venue_state,
        system_program: SYSTEM,
    }
    .to_account_metas(None);
    accounts.extend_from_slice(remaining);
    Instruction { program_id: rung::ID, accounts, data: rung::instruction::RecordReference { venue, initial_level }.data() }
}

pub fn set_level_ix(ref_key: &Pubkey, payer: &Pubkey, reference: &Pubkey, new_level: u8) -> Instruction {
    Instruction {
        program_id: rung::ID,
        accounts: rung::accounts::SetLevel { ref_key: *ref_key, payer: *payer, reference: *reference }.to_account_metas(None),
        data: rung::instruction::SetLevel { new_level }.data(),
    }
}

pub fn close_reference_ix(reference: &Pubkey, payer: &Pubkey) -> Instruction {
    Instruction {
        program_id: rung::ID,
        accounts: rung::accounts::CloseReference { reference: *reference, payer: *payer }.to_account_metas(None),
        data: rung::instruction::CloseReference {}.data(),
    }
}

/// Every account of `buy_direct`, so a test can swap any of them.
#[derive(Clone, Debug)]
pub struct BuyAccounts {
    pub user: Pubkey,
    pub mint: Pubkey,
    pub user_token_account: Pubkey,
    pub reference: Pubkey,
    pub fee_recipient: Pubkey,
    pub token_program: Pubkey,
    pub associated_token_program: Pubkey,
    pub system_program: Pubkey,
    pub remaining: Vec<AccountMeta>,
}

impl BuyAccounts {
    pub fn new(user: &Pubkey, market: &Market, ref_key: &Pubkey) -> Self {
        let (mint, tp) = (market.mint(), market.token_program());
        BuyAccounts {
            user: *user,
            mint,
            user_token_account: ata(user, &mint, &tp),
            reference: reference_pda(ref_key),
            fee_recipient: rung::FEE_RECIPIENT,
            token_program: tp,
            associated_token_program: ATA_PROGRAM,
            system_program: SYSTEM,
            remaining: market.buy_metas(user, ref_key),
        }
    }
    pub fn ix(&self, args: &DirectBuyArgs) -> Instruction {
        let mut accounts = rung::accounts::BuyDirect {
            user: self.user,
            mint: self.mint,
            user_token_account: self.user_token_account,
            reference: self.reference,
            fee_recipient: self.fee_recipient,
            token_program: self.token_program,
            associated_token_program: self.associated_token_program,
            system_program: self.system_program,
        }
        .to_account_metas(None);
        accounts.extend(self.remaining.iter().cloned());
        Instruction { program_id: rung::ID, accounts, data: rung::instruction::BuyDirect { args: args.clone() }.data() }
    }
}

/// The user's whole buy transaction (without the fee payer's signature).
pub fn buy_tx_ixs(svm: &LiteSVM, market: &Market, accounts: &BuyAccounts, args: &DirectBuyArgs) -> Vec<Instruction> {
    let mut ixs = vec![cu_limit_ix(CU_LIMIT)];
    let pool = matches!(market, Market::Pool { .. });
    if pool {
        ixs.extend(temp_wsol_open_ixs(&accounts.user, &args.ref_key, args.amount, svm.minimum_balance_for_rent_exemption(165)));
    }
    ixs.push(accounts.ix(args));
    if pool {
        ixs.push(temp_wsol_close_ix(&accounts.user, &args.ref_key));
    }
    ixs
}

// ---------------------------------------------------------------------------
// One direct buy
// ---------------------------------------------------------------------------

/// The user, the app's one-time key, and the signed arguments.
pub struct Direct {
    pub user: Keypair,
    pub ref_key: Keypair,
    pub args: DirectBuyArgs,
}

impl Direct {
    pub fn user_key(&self) -> Pubkey {
        self.user.pubkey()
    }
    pub fn reference(&self) -> Pubkey {
        reference_pda(&self.ref_key.pubkey())
    }
    pub fn accounts(&self, market: &Market) -> BuyAccounts {
        BuyAccounts::new(&self.user.pubkey(), market, &self.ref_key.pubkey())
    }
    pub fn cap_floor(&self) -> u64 {
        rung::math::min_tokens_at(self.args.expected_tokens_seen, self.args.cap_bps).unwrap()
    }
}

pub fn slot_of(svm: &LiteSVM) -> u64 {
    svm.get_sysvar::<Clock>().slot
}

/// Arguments as the app would sign them now: the quote `seen` for `amount` at
/// the reserves `(quote, base)`, cap 10%, rungs 1% / 3% / 5%, valid 150 slots.
pub fn args_at(market: &Market, amount: u64, seen: u64, reserves: (u64, u64), sign_slot: u64, ref_key: &Pubkey) -> DirectBuyArgs {
    DirectBuyArgs {
        venue: market.venue(),
        amount,
        expected_tokens_seen: seen,
        seen_quote_reserve: reserves.0,
        seen_base_reserve: reserves.1,
        cap_bps: 1_000,
        rungs_bps: [100, 300, 500],
        sign_slot,
        valid_until_slot: sign_slot + 150,
        ref_key: *ref_key,
        fee_bps: rung::DIRECT_FEE_BPS,
    }
}

/// The curve double, a fresh funded user and arguments quoted at the curve now.
pub fn curve_direct(token_program: Pubkey) -> (Env, Market, Direct) {
    let mut env = Env::with_token_program(token_program);
    ensure_wsol_mint(&mut env);
    let market = Market::curve(&env);
    let user = env.new_funded_keypair(USER_AIRDROP);
    let ref_key = Keypair::new();
    let (vt, vq) = env.reserves();
    let args = args_at(&market, AMOUNT, mock_quote(AMOUNT, vt, vq), (vq, vt), env.slot(), &ref_key.pubkey());
    (env, market, Direct { user, ref_key, args })
}

/// The pool double, likewise.
pub fn pool_direct(token_program: Pubkey) -> (AmmEnv, Market, Direct) {
    let mut env = AmmEnv::with_token_program(token_program);
    let market = Market::pool(&env);
    let user = env.new_funded_keypair(USER_AIRDROP);
    let ref_key = Keypair::new();
    let (base, quote) = env.amm_reserves();
    let args = args_at(&market, AMOUNT, mock_amm_quote(AMOUNT, base, quote), (quote, base), env.slot(), &ref_key.pubkey());
    (env, market, Direct { user, ref_key, args })
}

pub fn ensure_wsol_mint(env: &mut Env) {
    if env.svm.get_account(&WSOL).map(|a| a.lamports > 0).unwrap_or(false) {
        return;
    }
    let lamports = env.rent(82);
    env.put(&WSOL, &TOKEN, pack_mint(9, 0), lamports);
}

// ---------------------------------------------------------------------------
// Sending and reading
// ---------------------------------------------------------------------------

pub fn send(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, others: &[&Keypair]) -> TransactionResult {
    svm.expire_blockhash();
    let mut signers: Vec<&Keypair> = vec![payer];
    signers.extend_from_slice(others);
    let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &signers, svm.latest_blockhash());
    svm.send_transaction(tx)
}

/// The user's buy, as signed (the same content whatever the slot).
pub fn buy(svm: &mut LiteSVM, market: &Market, d: &Direct) -> TransactionResult {
    let accounts = d.accounts(market);
    buy_with(svm, market, d, &accounts, &d.args.clone())
}

pub fn buy_with(svm: &mut LiteSVM, market: &Market, d: &Direct, accounts: &BuyAccounts, args: &DirectBuyArgs) -> TransactionResult {
    let ixs = buy_tx_ixs(svm, market, accounts, args);
    let user = d.user.insecure_clone();
    send(svm, &ixs, &user, &[])
}

/// `record_reference` for `d.ref_key`, paid by `payer`.
pub fn record(svm: &mut LiteSVM, market: &Market, d: &Direct, payer: &Keypair, initial_level: u8) -> TransactionResult {
    let ix = record_ix(&d.ref_key.pubkey(), &payer.pubkey(), market, initial_level);
    let ref_key = d.ref_key.insecure_clone();
    send(svm, &[ix], payer, &[&ref_key])
}

pub fn set_level(svm: &mut LiteSVM, d: &Direct, payer: &Keypair, level: u8) -> TransactionResult {
    let ix = set_level_ix(&d.ref_key.pubkey(), &payer.pubkey(), &d.reference(), level);
    let ref_key = d.ref_key.insecure_clone();
    send(svm, &[ix], payer, &[&ref_key])
}

pub fn reference_record(svm: &LiteSVM, address: &Pubkey) -> Option<ReferenceRecord> {
    svm.get_account(address)
        .filter(|a| a.lamports > 0 && a.owner == rung::ID)
        .map(|a| ReferenceRecord::try_deserialize(&mut a.data.as_slice()).expect("record decodes"))
}

pub fn balance(svm: &LiteSVM, a: &Pubkey) -> u64 {
    svm.get_balance(a).unwrap_or(0)
}
pub fn exists(svm: &LiteSVM, a: &Pubkey) -> bool {
    svm.get_account(a).map(|x| x.lamports > 0).unwrap_or(false)
}
pub fn raw(svm: &LiteSVM, a: &Pubkey) -> Option<(u64, Vec<u8>, Pubkey)> {
    svm.get_account(a).filter(|x| x.lamports > 0).map(|x| (x.lamports, x.data, x.owner))
}
pub fn token_balance(svm: &LiteSVM, a: &Pubkey) -> Option<u64> {
    svm.get_account(a).filter(|x| x.lamports > 0 && x.data.len() >= 165).map(|x| token_amount(&x.data))
}
pub fn cu_of(res: &TransactionResult) -> u64 {
    match res {
        Ok(m) => m.compute_units_consumed,
        Err(f) => f.meta.compute_units_consumed,
    }
}
/// Compute units of Rung's own top-level instruction in `res`.
pub fn rung_cu(res: &TransactionResult) -> u64 {
    let logs = match res {
        Ok(m) => &m.logs,
        Err(f) => &f.meta.logs,
    };
    let prefix = format!("Program {} consumed ", rung::ID);
    let line = logs.iter().find(|l| l.starts_with(&prefix)).expect("rung line");
    line[prefix.len()..].split(' ').next().unwrap().parse().unwrap()
}
pub fn events_of<T: anchor_lang::AnchorDeserialize + anchor_lang::Discriminator>(res: &TransactionResult) -> Vec<T> {
    events::<T>(&res.as_ref().expect("transaction succeeded").logs)
}

/// Everything a refused buy must leave untouched.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BuyState {
    pub user: u64,
    pub user_ata: Option<(u64, Vec<u8>, Pubkey)>,
    pub user_wsol: Option<(u64, Vec<u8>, Pubkey)>,
    pub temp_wsol: Option<(u64, Vec<u8>, Pubkey)>,
    pub accumulator: Option<(u64, Vec<u8>, Pubkey)>,
    pub reference: Option<(u64, Vec<u8>, Pubkey)>,
    pub curve: Option<(u64, Vec<u8>, Pubkey)>,
    pub fee_recipient: u64,
}

impl BuyState {
    pub fn of(svm: &LiteSVM, market: &Market, d: &Direct) -> Self {
        let user = d.user_key();
        BuyState {
            user: balance(svm, &user),
            user_ata: raw(svm, &ata(&user, &market.mint(), &market.token_program())),
            user_wsol: raw(svm, &wsol_ata(&user)),
            temp_wsol: raw(svm, &temp_wsol(&user, &d.args.ref_key)),
            accumulator: raw(svm, &market.accumulator(&user)),
            reference: raw(svm, &d.reference()),
            curve: raw(svm, &curve_pda(&market.mint())),
            fee_recipient: balance(svm, &rung::FEE_RECIPIENT),
        }
    }
    /// The same after the user paid one signature's fee.
    pub fn user_paid(&self, fee: u64) -> Self {
        let mut s = self.clone();
        s.user -= fee;
        s
    }
}

/// Mainnet-like and devnet-like rent (see the sealed work): 2,540 and 1,287
/// lamports per byte-year, threshold 2. LiteSVM's default is 6,960.
#[allow(deprecated)]
pub fn rent_with(lamports_per_byte_year: u64) -> solana_rent::Rent {
    // Same 17 sysvar bytes as before: the threshold is the f64 2.0 in its wire form.
    solana_rent::Rent { lamports_per_byte: lamports_per_byte_year, exemption_threshold: 2.0f64.to_le_bytes(), burn_percent: 50 }
}
pub const MAINNET_LIKE_LAMPORTS_PER_BYTE_YEAR: u64 = 2_540;
pub const DEVNET_LIKE_LAMPORTS_PER_BYTE_YEAR: u64 = 1_287;
