//! Harness for `tests/attacks.rs`: "we attacked our own orders".
//!
//! Everything runs against the REAL pump.fun and PumpSwap programs dumped from
//! mainnet (the git-ignored fixtures of `real_pump.rs` / `real_pumpswap.rs`,
//! loaded by `direct_support::real`), in a local LiteSVM with no other traders.
//!
//! - The victim buys either with Rung's direct ladder (`buy_direct`, one signed
//!   transaction, a relayer-paid record, levels raised only by its device) or
//!   with one plain venue buy and a single slippage limit (the baseline).
//! - The attacker is a plain wallet that buys and sells on the venue with the
//!   venue's own instructions (`buy_exact_quote_in_v3` / `sell_v3` on the curve,
//!   `buy_exact_quote_in_v2` / `sell_v2` on the pool) and pays the venue's real
//!   fees. Its profit is the change of its SOL balance as the VM charged it
//!   (venue fees and signature fees included).
//! - Transactions are sent with bundle semantics: one that would fail is not
//!   included and costs nothing (`send_if_ok`), as on a Jito-like road.
#![allow(dead_code)]

use std::{fs, io::Write, path::PathBuf};

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::instruction::Instruction,
};
use litesvm::{types::TransactionMetadata, LiteSVM};
use rung::{events::DirectFilled, venue::CurveReserves, DirectBuyArgs, Venue};
use serde_json::{json, Value};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

use crate::common::{amm::*, *};
use crate::direct_support::{self as ds, Direct, Market};

pub const SOL: u64 = 1_000_000_000;
/// pump `sell_v3` and PumpSwap `sell_v2` (client/src/constants.ts; same 17
/// accounts as the v3 / v2 buy; data: tokens in, minimum lamports out).
pub const SELL_V3: [u8; 8] = [28, 146, 222, 119, 38, 196, 105, 213];
pub const SELL_V2: [u8; 8] = [93, 246, 130, 60, 231, 233, 64, 178];
/// The most the attacker may put into its trades (front-run and inventory).
pub const ATTACKER_BUDGET: u64 = 100 * SOL;
/// The victim's order lifetime (slots after sign_slot).
pub const LIFETIME_SLOTS: u64 = 150;

pub fn sol(lamports: i128) -> f64 {
    lamports as f64 / SOL as f64
}

// ---------------------------------------------------------------------------
// Rules: the order type under test and the baselines
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rule {
    /// Rung direct ladder: three rungs and a cap (bps).
    Ladder { name: &'static str, rungs: [u16; 3], cap: u16 },
    /// One plain venue buy with a single slippage limit (bps above the quote).
    Plain { name: &'static str, slippage_bps: u16 },
}

impl Rule {
    pub fn name(&self) -> &'static str {
        match self {
            Rule::Ladder { name, .. } | Rule::Plain { name, .. } => name,
        }
    }
    pub fn is_ladder(&self) -> bool {
        matches!(self, Rule::Ladder { .. })
    }
    pub fn describe(&self) -> Value {
        match self {
            Rule::Ladder { name, rungs, cap } => json!({"rule": name, "kind": "rung-direct-ladder", "rungs_bps": rungs, "cap_bps": cap}),
            Rule::Plain { name, slippage_bps } => json!({"rule": name, "kind": "plain-buy", "slippage_bps": slippage_bps}),
        }
    }
}

// The cap is the one the service suggests for the ladder (service/src/ladder/cap.ts): 50% on a young curve, else twice the
// last level, at least 15% and at most 30%. For 1/3/6% that is 15%.
pub const TYPICAL: Rule = Rule::Ladder { name: "A typical 1/3/6% cap 15%", rungs: [100, 300, 600], cap: 1_500 };
pub const YOUNG: Rule = Rule::Ladder { name: "A young-curve 15/40/75% cap 50%", rungs: [1_500, 4_000, 7_500], cap: 5_000 };
pub const B15: Rule = Rule::Plain { name: "B15 plain 15%", slippage_bps: 1_500 };

/// The popular trading app's market-cap table: 30% below $1M, 9.5% below
/// $10M, 5.5% below $50M, 2.5% above.
pub fn tier_bps(market_cap_usd: f64) -> u16 {
    if market_cap_usd < 1e6 {
        3_000
    } else if market_cap_usd < 1e7 {
        950
    } else if market_cap_usd < 5e7 {
        550
    } else {
        250
    }
}

pub fn tier_rule(bps: u16) -> Rule {
    match bps {
        3_000 => Rule::Plain { name: "B tier 30% (<$1M)", slippage_bps: 3_000 },
        950 => Rule::Plain { name: "B tier 9.5% (<$10M)", slippage_bps: 950 },
        550 => Rule::Plain { name: "B tier 5.5% (<$50M)", slippage_bps: 550 },
        _ => Rule::Plain { name: "B tier 2.5% (>=$50M)", slippage_bps: 250 },
    }
}

// ---------------------------------------------------------------------------
// The world: a VM with the real venue, cloned for every trial
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct World {
    pub svm: LiteSVM,
    pub market: Market,
}

impl World {
    pub fn slot(&self) -> u64 {
        ds::slot_of(&self.svm)
    }
    pub fn warp(&mut self, slot: u64) {
        self.svm.warp_to_slot(slot);
    }
    /// (quote, base) reserves now, in the program's convention.
    pub fn reserves(&self) -> (u64, u64) {
        self.market.reserves(&self.svm)
    }
    pub fn lamports(&self, a: &Pubkey) -> u64 {
        ds::balance(&self.svm, a)
    }
    pub fn tokens_of(&self, owner: &Pubkey) -> u64 {
        ds::token_balance(&self.svm, &ata(owner, &self.market.mint(), &self.market.token_program())).unwrap_or(0)
    }
    pub fn venue_name(&self) -> &'static str {
        match self.market {
            Market::Curve { .. } => "pump.fun bonding curve",
            Market::Pool { .. } => "PumpSwap pool",
        }
    }
}

/// Sends `ixs` only if a simulation in the current state succeeds; otherwise
/// nothing is included and nothing is paid (bundle semantics).
pub fn send_if_ok(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, others: &[&Keypair]) -> Result<TransactionMetadata, String> {
    svm.expire_blockhash();
    let mut signers: Vec<&Keypair> = vec![payer];
    signers.extend_from_slice(others);
    let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &signers, svm.latest_blockhash());
    if let Err(f) = svm.simulate_transaction(tx.clone()) {
        return Err(format!("{:?}", f.err));
    }
    svm.send_transaction(tx).map_err(|f| format!("{:?}", f.err))
}

// ---------------------------------------------------------------------------
// Plain venue trades (the attacker, and the baseline victim)
// ---------------------------------------------------------------------------

fn curve_ix(market: &Market, me: &Pubkey, disc: &[u8; 8], a: u64, b: u64, flag: bool) -> Instruction {
    let mut metas = market.buy_metas(me, &Pubkey::default());
    metas[8].is_signer = true;
    let mut data = disc.to_vec();
    data.extend_from_slice(&a.to_le_bytes());
    data.extend_from_slice(&b.to_le_bytes());
    if flag {
        data.push(0); // partial_fill: false
    }
    Instruction { program_id: PUMP, accounts: metas, data }
}

fn pool_metas(market: &Market, me: &Pubkey) -> Vec<AccountMeta> {
    match market {
        Market::Pool { mint, token_program, pool, buyback_wsol } => amm_buy_accounts(me, mint, token_program, pool, buyback_wsol, true),
        _ => unreachable!(),
    }
}

/// A plain wallet's buy of `lamports` worth, at least `min_out` tokens. On the
/// pool the SOL is wrapped just for the buy and the leftover unwrapped after.
pub fn plain_buy_ixs(market: &Market, me: &Pubkey, lamports: u64, min_out: u64) -> Vec<Instruction> {
    let (mint, tp) = (market.mint(), market.token_program());
    let mut ixs = vec![cu_limit_ix(CU_LIMIT), create_ata_ix(me, me, &mint, &tp)];
    match market {
        Market::Curve { .. } => ixs.push(curve_ix(market, me, &rung::venue::BUY_EXACT_QUOTE_IN_V3_DISCRIMINATOR, lamports, min_out, true)),
        Market::Pool { .. } => {
            ixs.extend(wrap_sol_ixs(me, lamports));
            ixs.push(Instruction { program_id: PUMP_SWAP, accounts: pool_metas(market, me), data: amm_buy_data(lamports, min_out) });
            ixs.push(close_account_ix(&wsol_ata(me), me, me, &TOKEN));
        }
    }
    ixs
}

/// A plain wallet's sell of `tokens`, at least `min_out` lamports. On the pool
/// the wrapped SOL received is unwrapped in the same transaction.
pub fn plain_sell_ixs(market: &Market, me: &Pubkey, tokens: u64, min_out: u64) -> Vec<Instruction> {
    let mut ixs = vec![cu_limit_ix(CU_LIMIT)];
    match market {
        Market::Curve { .. } => ixs.push(curve_ix(market, me, &SELL_V3, tokens, min_out, false)),
        Market::Pool { .. } => {
            ixs.push(create_ata_ix(me, me, &WSOL, &TOKEN));
            let mut data = SELL_V2.to_vec();
            data.extend_from_slice(&tokens.to_le_bytes());
            data.extend_from_slice(&min_out.to_le_bytes());
            ixs.push(Instruction { program_id: PUMP_SWAP, accounts: pool_metas(market, me), data });
            ixs.push(close_account_ix(&wsol_ata(me), me, me, &TOKEN));
        }
    }
    ixs
}

/// Tokens a plain buy of `lamports` by `buyer` returns now (simulated, fees
/// included): the quote the victim's app shows.
pub fn quote(w: &World, buyer: &Keypair, lamports: u64) -> u64 {
    let me = buyer.pubkey();
    let ixs = plain_buy_ixs(&w.market, &me, lamports, 1);
    let tx = Transaction::new_signed_with_payer(&ixs, Some(&me), &[buyer], w.svm.latest_blockhash());
    let sim = w.svm.simulate_transaction(tx).unwrap_or_else(|e| panic!("quote failed: {:?}\n{}", e.err, e.meta.pretty_logs()));
    let a = ata(&me, &w.market.mint(), &w.market.token_program());
    let acc = sim.post_accounts.iter().find(|(x, _)| *x == a).expect("token account in post accounts");
    token_amount(&solana_account::Account::from(acc.1.clone()).data) - w.tokens_of(&me)
}

pub struct Attacker {
    pub kp: Keypair,
}

impl Attacker {
    pub fn key(&self) -> Pubkey {
        self.kp.pubkey()
    }
    pub fn buy(&self, w: &mut World, lamports: u64) -> Result<(), String> {
        let ixs = plain_buy_ixs(&w.market, &self.key(), lamports, 1);
        send_if_ok(&mut w.svm, &ixs, &self.kp, &[]).map(|_| ())
    }
    pub fn sell(&self, w: &mut World, tokens: u64) -> Result<(), String> {
        if tokens == 0 {
            return Ok(());
        }
        let ixs = plain_sell_ixs(&w.market, &self.key(), tokens, 1);
        send_if_ok(&mut w.svm, &ixs, &self.kp, &[]).map(|_| ())
    }
    pub fn tokens(&self, w: &World) -> u64 {
        w.tokens_of(&self.key())
    }
    pub fn sell_all(&self, w: &mut World) -> Result<(), String> {
        let t = self.tokens(w);
        self.sell(w, t)
    }
    pub fn lamports(&self, w: &World) -> u64 {
        w.lamports(&self.key())
    }
}

// ---------------------------------------------------------------------------
// A venue, prepared
// ---------------------------------------------------------------------------

pub struct Site {
    pub name: &'static str,
    pub world: World,
    pub attacker: Attacker,
    pub relayer: Keypair,
    pub info: Value,
    /// The market-cap table's tier(s) for this token (see `venue`).
    pub tiers: Vec<Rule>,
}

/// Loads the fixture `name` ("pump" or "pumpswap"), funds an attacker
/// (budget plus 10 SOL for fees) and a relayer, and lets the attacker trade
/// once (0.001 SOL in and out) so that its token account and venue volume
/// account exist before anything is measured. `None` when the fixtures are
/// missing (the caller skips).
pub fn venue(name: &'static str) -> Option<Site> {
    let env = ds::real::load(name)?;
    let mut world = World { svm: env.svm, market: env.market };
    let attacker = Attacker { kp: Keypair::new() };
    world.svm.airdrop(&attacker.key(), ATTACKER_BUDGET + 10 * SOL).unwrap();
    let relayer = Keypair::new();
    world.svm.airdrop(&relayer.pubkey(), 10 * SOL).unwrap();
    attacker.buy(&mut world, SOL / 1_000).expect("warm-up buy");
    attacker.sell_all(&mut world).expect("warm-up sell");

    // What the fixture is: reserves, market cap in SOL, the measured cost of a
    // 1 SOL round trip (venue fees, both ways, and two signatures).
    let (quote_r, base_r) = world.reserves();
    let mint = world.svm.get_account(&world.market.mint()).unwrap();
    let supply = u64::from_le_bytes(mint.data[36..44].try_into().unwrap());
    let decimals = mint.data[44];
    let mcap_lamports = supply as u128 * quote_r as u128 / base_r as u128;
    let mcap_sol = mcap_lamports as f64 / SOL as f64;
    let mut probe = world.clone();
    let l0 = attacker.lamports(&probe);
    attacker.buy(&mut probe, SOL).unwrap();
    attacker.sell_all(&mut probe).unwrap();
    let round_trip = l0 as i128 - attacker.lamports(&probe) as i128;
    // The table's tier depends on the SOL price, which the fixture does not
    // carry: the tiers the token falls in for SOL between $50 and $2,000 are
    // all run, the lowest-price one first (the primary baseline).
    let usd_to_cross = 1e6 / mcap_sol;
    let mut tiers = vec![tier_rule(tier_bps(mcap_sol * 50.0))];
    let high = tier_rule(tier_bps(mcap_sol * 2_000.0));
    if high != tiers[0] {
        tiers.push(high);
    }
    let info = json!({
        "venue": world.venue_name(),
        "fixture": name,
        "mint": world.market.mint().to_string(),
        "slot": world.slot(),
        "quote_reserve_lamports": quote_r,
        "base_reserve": base_r,
        "token_supply": supply,
        "token_decimals": decimals,
        "market_cap_sol": mcap_sol,
        "market_cap_tiers_for_sol_50_to_2000_usd": tiers.iter().map(|t| t.name()).collect::<Vec<_>>(),
        "below_1m_usd_while_sol_usd_below": usd_to_cross,
        "round_trip_1_sol_cost_lamports": round_trip,
        "round_trip_1_sol_cost_pct": round_trip as f64 / SOL as f64 * 100.0,
        "rent_exempt_min_0_bytes": world.svm.minimum_balance_for_rent_exemption(0),
    });
    Some(Site { name, world, attacker, relayer, info, tiers })
}

impl Site {
    /// Every rule a scenario compares: the two ladders, the table's tier(s),
    /// and the hand-picked 15%.
    pub fn rules(&self) -> Vec<Rule> {
        let mut r = vec![TYPICAL, YOUNG];
        r.extend(self.tiers.iter().copied());
        r.push(B15);
        r
    }
    pub fn ladders(&self) -> Vec<Rule> {
        vec![TYPICAL, YOUNG]
    }
    pub fn plains(&self) -> Vec<Rule> {
        self.rules().into_iter().filter(|r| !r.is_ladder()).collect()
    }
    /// A victim of `rule` for `amount` signing now on a copy of the venue,
    /// at slot s0. With `record` (ladders only) the relayer's record is
    /// written in s0 at the price of the moment. The copy is left at s0.
    pub fn signed(&self, rule: Rule, amount: u64, record: bool) -> (World, Victim) {
        let mut w = self.world.clone();
        let v = Victim::sign(&mut w, rule, amount);
        if record && rule.is_ladder() {
            v.record(&mut w, &self.relayer);
        }
        (w, v)
    }
    pub fn row(&self, v: &Victim, size: &str) -> Value {
        let mut r = victim_json(v, size);
        r["venue"] = json!(self.world.venue_name());
        r["fixture"] = json!(self.name);
        r["rule"] = v.rule.describe();
        r
    }
}

/// Smallest `x` in [0, hi] for which `p(x)` holds (assumed monotone; `p(hi)`
/// must hold), to `tol` lamports.
pub fn bisect_first(hi: u64, tol: u64, p: &dyn Fn(u64) -> bool) -> u64 {
    if p(0) {
        return 0;
    }
    let (mut lo, mut hi) = (0u64, hi);
    while hi - lo > tol {
        let mid = lo + (hi - lo) / 2;
        if p(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    hi
}

/// The device's decision after the attacker bought `x` in a copy of `w`.
pub fn decision_after(w: &World, atk: &Attacker, v: &Victim, x: u64) -> Decision {
    let mut w = w.clone();
    if x > 0 && atk.buy(&mut w, x).is_err() {
        return Decision::Wait("push refused");
    }
    device(&w, v)
}

/// The level a decision asks for (3 for any wait).
pub fn needed(d: Decision) -> u8 {
    match d {
        Decision::Buy(l) | Decision::Raise(l) => l,
        Decision::Wait(_) => 3,
    }
}

/// Victim sizes: 0.05 SOL, and 1.5% of the venue's quote-side reserve
/// (rounded down to 0.001 SOL).
pub fn victim_sizes(w: &World) -> Vec<(&'static str, u64)> {
    let large = w.reserves().0 * 15 / 1_000 / 1_000_000 * 1_000_000;
    vec![("small", SOL / 20), ("large", large)]
}

// ---------------------------------------------------------------------------
// The victim
// ---------------------------------------------------------------------------

pub struct Victim {
    pub user: Keypair,
    pub ref_key: Keypair,
    pub rule: Rule,
    pub amount: u64,
    /// The quote the app showed (fees included) and the reserves it came from.
    pub seen: u64,
    pub seen_reserves: (u64, u64),
    pub sign_slot: u64,
}

impl Victim {
    /// A funded victim signing now: the quote and reserves of this moment,
    /// sign_slot = now, valid for `LIFETIME_SLOTS`.
    pub fn sign(w: &mut World, rule: Rule, amount: u64) -> Self {
        let user = Keypair::new();
        w.svm.airdrop(&user.pubkey(), amount + 2 * SOL).unwrap();
        let seen = quote(w, &user, amount);
        Victim { user, ref_key: Keypair::new(), rule, amount, seen, seen_reserves: w.reserves(), sign_slot: w.slot() }
    }
    pub fn args(&self, venue: Venue) -> DirectBuyArgs {
        let (rungs, cap) = match self.rule {
            Rule::Ladder { rungs, cap, .. } => (rungs, cap),
            Rule::Plain { slippage_bps, .. } => ([slippage_bps; 3], slippage_bps),
        };
        DirectBuyArgs {
            venue,
            amount: self.amount,
            expected_tokens_seen: self.seen,
            seen_quote_reserve: self.seen_reserves.0,
            seen_base_reserve: self.seen_reserves.1,
            cap_bps: cap,
            rungs_bps: rungs,
            sign_slot: self.sign_slot,
            valid_until_slot: self.sign_slot + LIFETIME_SLOTS,
            ref_key: self.ref_key.pubkey(),
            fee_bps: rung::DIRECT_FEE_BPS,
        }
    }
    pub fn valid_until(&self) -> u64 {
        self.sign_slot + LIFETIME_SLOTS
    }
    pub fn direct(&self, market: &Market) -> Direct {
        Direct { user: self.user.insecure_clone(), ref_key: self.ref_key.insecure_clone(), args: self.args(market.venue()) }
    }
    /// The cap floor (ladder) or the single limit (plain): the fewest tokens
    /// the victim may ever receive.
    pub fn floor(&self) -> u64 {
        let bps = match self.rule {
            Rule::Ladder { cap, .. } => cap,
            Rule::Plain { slippage_bps, .. } => slippage_bps,
        };
        rung::math::min_tokens_at(self.seen, bps).unwrap()
    }
    /// The relayer's record (level 0) for this order, now.
    pub fn record(&self, w: &mut World, relayer: &Keypair) {
        let d = self.direct(&w.market);
        let market = w.market.clone();
        let r = ds::record(&mut w.svm, &market, &d, relayer, 0);
        assert_ok(&r);
    }
    pub fn set_level(&self, w: &mut World, relayer: &Keypair, level: u8) -> Result<(), String> {
        let d = self.direct(&w.market);
        ds::set_level(&mut w.svm, &d, relayer, level).map(|_| ()).map_err(|f| format!("{:?}", f.err))
    }
}

/// The victim's buy as it landed (or not).
#[derive(Clone, Debug, Default)]
pub struct Fill {
    pub filled: bool,
    pub tokens: u64,
    pub level: Option<u8>,
    pub min_out: u64,
    pub reference_slot: Option<u64>,
    pub slot: u64,
    pub err: Option<String>,
}

/// The victim's buy now: Rung's `buy_direct` transaction as the client builds
/// it, or the plain buy with `min_out = quote / (1 + slippage)`. Bundle
/// semantics: a buy that would fail is not included.
pub fn victim_buy(w: &mut World, v: &Victim) -> Fill {
    let t0 = w.tokens_of(&v.user.pubkey());
    let slot = w.slot();
    match v.rule {
        Rule::Ladder { .. } => {
            let d = v.direct(&w.market);
            let accounts = d.accounts(&w.market);
            let ixs = ds::buy_tx_ixs(&w.svm, &w.market, &accounts, &d.args);
            match send_if_ok(&mut w.svm, &ixs, &v.user, &[]) {
                Ok(meta) => {
                    let e = events::<DirectFilled>(&meta.logs).remove(0);
                    let tokens = w.tokens_of(&v.user.pubkey()) - t0;
                    assert_eq!(tokens, e.tokens_bought);
                    Fill { filled: true, tokens, level: Some(e.rung_index), min_out: e.min_tokens_out, reference_slot: Some(e.reference_slot), slot, err: None }
                }
                Err(err) => Fill { filled: false, slot, err: Some(err), ..Default::default() },
            }
        }
        Rule::Plain { .. } => {
            let min_out = v.floor();
            let ixs = plain_buy_ixs(&w.market, &v.user.pubkey(), v.amount, min_out);
            match send_if_ok(&mut w.svm, &ixs, &v.user, &[]) {
                Ok(_) => Fill { filled: true, tokens: w.tokens_of(&v.user.pubkey()) - t0, level: None, min_out, reference_slot: None, slot, err: None },
                Err(err) => Fill { filled: false, min_out, slot, err: Some(err), ..Default::default() },
            }
        }
    }
}

/// The safety facts every fill must satisfy, whatever the attacker did.
#[track_caller]
pub fn assert_safe(v: &Victim, f: &Fill) {
    if !f.filled {
        return;
    }
    assert!(f.tokens >= f.min_out, "tokens {} below the limit {}", f.tokens, f.min_out);
    assert!(f.tokens >= v.floor(), "tokens {} below the cap floor {}", f.tokens, v.floor());
    if v.rule.is_ladder() {
        assert!(f.min_out >= v.floor(), "a limit looser than the cap: {} < {}", f.min_out, v.floor());
        if let Some(rs) = f.reference_slot {
            assert!(rs == 0 || rs < f.slot, "a record from the buy's own slot was used");
            assert!(rs == 0 || rs >= v.sign_slot, "a record older than sign_slot was used");
        }
    }
}

// ---------------------------------------------------------------------------
// The device: `client/src/directSender.ts` `decideLevel`, in Rust
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Buy(u8),
    Raise(u8),
    Wait(&'static str),
}

fn reserves_of(r: (u64, u64)) -> CurveReserves {
    CurveReserves { virtual_quote_reserves: r.0, virtual_token_reserves: r.1, complete: false }
}

/// `estimateTokensNow`: the seen quote scaled by the fee-free quote now.
pub fn tokens_now(args: &DirectBuyArgs, now: (u64, u64)) -> u64 {
    let raw_seen = rung::venue::raw_quote(args.amount, &reserves_of((args.seen_quote_reserve, args.seen_base_reserve))).unwrap();
    let raw_now = rung::venue::raw_quote(args.amount, &reserves_of(now)).unwrap_or(0);
    (args.expected_tokens_seen as u128 * raw_now as u128 / raw_seen as u128) as u64
}

/// What the program will use for a buy landing at `slot` (`programReference`):
/// `None` = fallback, `Some((reserves, level))` = a usable record. A cancel is
/// reported as `Err`.
pub fn program_reference(w: &World, v: &Victim, slot: u64) -> Result<Option<((u64, u64), u8)>, ()> {
    let d = v.direct(&w.market);
    let Some(r) = ds::reference_record(&w.svm, &d.reference()) else { return Ok(None) };
    if r.level == rung::LEVEL_CANCELLED {
        return Err(());
    }
    let usable = r.level <= 2 && r.mint == w.market.mint() && r.venue == w.market.venue() && r.slot >= v.sign_slot && r.slot < slot;
    Ok(usable.then_some(((r.quote_reserve, r.base_reserve), r.level)))
}

/// The program's limit for a reference (`directLimit`).
pub fn limit(args: &DirectBuyArgs, reference: Option<((u64, u64), u8)>) -> Option<u64> {
    let (reserves, level) = reference.unwrap_or(((args.seen_quote_reserve, args.seen_base_reserve), 0));
    rung::direct::direct_min_tokens(args, &reserves_of(reserves), level).ok()
}

/// `decideLevel`: the smallest level from the open one up to 2 whose limit
/// admits the price now; raise only with a confirmed, usable record.
pub fn decide(args: &DirectBuyArgs, reference: Option<((u64, u64), u8)>, now: u64, may_raise: bool) -> Decision {
    let cap_floor = rung::math::min_tokens_at(args.expected_tokens_seen, args.cap_bps).unwrap();
    if now < cap_floor {
        return Decision::Wait("beyond-cap");
    }
    let Some((reserves, open)) = reference else {
        return match limit(args, None) {
            Some(l) if now >= l => Decision::Buy(0),
            _ => Decision::Wait("beyond-open-level"),
        };
    };
    for level in open..=2 {
        let Some(l) = limit(args, Some((reserves, level))) else { continue };
        if now < l {
            continue;
        }
        if level == open {
            return Decision::Buy(level);
        }
        return if may_raise { Decision::Raise(level) } else { Decision::Wait("beyond-open-level") };
    }
    Decision::Wait("beyond-rung-2")
}

/// The device's decision in `w` now (the record counts as confirmed once it
/// is usable).
pub fn device(w: &World, v: &Victim) -> Decision {
    let args = v.args(w.market.venue());
    match program_reference(w, v, w.slot()) {
        Err(()) => Decision::Wait("cancelled"),
        Ok(reference) => decide(&args, reference, tokens_now(&args, w.reserves()), reference.is_some()),
    }
}

// ---------------------------------------------------------------------------
// Outcomes and the attacker's search
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default)]
pub struct Outcome {
    /// The attacker's front-run size (lamports) this outcome is for.
    pub x: u64,
    /// The attacker's trades could all be made.
    pub feasible: bool,
    pub fill: Fill,
    /// Change of the attacker's SOL (venue and signature fees included),
    /// relative to the scenario's own no-victim reference where it has one.
    pub profit: i128,
    pub note: String,
}

impl Outcome {
    pub fn filled(&self) -> bool {
        self.feasible && self.fill.filled
    }
    pub fn infeasible(x: u64, why: String) -> Self {
        Outcome { x, feasible: false, note: why, ..Default::default() }
    }
}

/// The attacker's back-run: sells every token it holds. An attacker that
/// cannot sell (for example a front-run that completed the curve, which then
/// refuses sells) is stuck: the trial is infeasible.
pub fn exit(w: &mut World, atk: &Attacker, x: u64, l0: u64, fill: Fill, note: &str) -> Outcome {
    if let Err(e) = atk.sell_all(w) {
        return Outcome::infeasible(x, format!("attacker cannot sell: {e}"));
    }
    Outcome { x, feasible: true, fill, profit: atk.lamports(w) as i128 - l0 as i128, note: note.to_string() }
}

/// The classic sandwich in one slot: the attacker buys `x`, the victim's buy
/// lands, the attacker sells everything.
pub fn sandwich(w0: &World, atk: &Attacker, v: &Victim, x: u64) -> Outcome {
    sandwich_from(w0, atk, v, atk.lamports(w0), x)
}

/// The same from a state where the attacker may already hold tokens (an
/// earlier push or inventory); its profit is measured against `l0`.
pub fn sandwich_from(w0: &World, atk: &Attacker, v: &Victim, l0: u64, x: u64) -> Outcome {
    let mut w = w0.clone();
    if x > 0 {
        if let Err(e) = atk.buy(&mut w, x) {
            return Outcome::infeasible(x, format!("front-run refused: {e}"));
        }
    }
    let fill = victim_buy(&mut w, v);
    assert_safe(v, &fill);
    exit(&mut w, atk, x, l0, fill, "")
}

#[derive(Clone, Debug)]
pub struct Search {
    pub no_attack: Outcome,
    /// The largest front-run (up to the budget) with which the victim still fills.
    pub x_max: u64,
    pub at_max: Outcome,
    /// The most profitable front-run among those tried (x > 0, victim filled).
    pub best: Outcome,
    pub evals: usize,
}

/// The attacker's search over its front-run size `x`: bisection for the
/// largest `x` in [0, budget] with which the victim still fills (to 0.05% of
/// it, at least 10,000 lamports), then a grid of 20 even steps up to it, then
/// six rounds of golden-section search within one step of the best grid
/// point; the best is the most profitable trial with x > 0.
pub fn search(budget: u64, f: &dyn Fn(u64) -> Outcome) -> Search {
    let no_attack = f(0);
    let mut evals = 1;
    if !no_attack.filled() {
        // Not even x = 0 fills (for example after an earlier push): nothing to search.
        return Search { x_max: 0, at_max: no_attack.clone(), best: no_attack.clone(), no_attack, evals };
    }
    let top = f(budget);
    evals += 1;
    let (x_max, at_max) = if top.filled() {
        (budget, top)
    } else {
        let (mut lo, mut hi) = (0u64, budget);
        let mut at_lo = no_attack.clone();
        while hi - lo > (lo / 2_000).max(10_000) {
            let mid = lo + (hi - lo) / 2;
            let o = f(mid);
            evals += 1;
            if o.filled() {
                lo = mid;
                at_lo = o;
            } else {
                hi = mid;
            }
        }
        (lo, at_lo)
    };
    let mut best = at_max.clone();
    let better = |o: &Outcome, best: &Outcome| o.filled() && o.x > 0 && (o.profit > best.profit || !best.filled() || best.x == 0);
    let step = x_max / 20;
    for k in 1..20u64 {
        let o = f(step * k);
        evals += 1;
        if better(&o, &best) {
            best = o;
        }
    }
    // Golden-section refinement in one grid step around the best grid point.
    if step > 0 {
        let (mut a, mut b) = (best.x.saturating_sub(step).max(1), (best.x + step).min(x_max));
        let r = 0.618_033_988_75_f64;
        for _ in 0..6 {
            let c = b - ((b - a) as f64 * r) as u64;
            let d = a + ((b - a) as f64 * r) as u64;
            let (oc, od) = (f(c), f(d));
            evals += 2;
            let pc = if oc.filled() { oc.profit } else { i128::MIN };
            let pd = if od.filled() { od.profit } else { i128::MIN };
            for o in [oc, od] {
                if better(&o, &best) {
                    best = o;
                }
            }
            if pc >= pd {
                b = d;
            } else {
                a = c;
            }
        }
    }
    Search { no_attack, x_max, at_max, best, evals }
}

/// Overpayment against the no-attack outcome: SOL terms (lamports) and percent.
pub fn overpay(amount: u64, t0: u64, t: u64) -> (i128, f64) {
    let lost = t0 as i128 - t as i128;
    (amount as i128 * lost / t0 as i128, lost as f64 / t0 as f64 * 100.0)
}

/// One machine-readable row for an outcome.
pub fn outcome_json(v: &Victim, no_attack: &Fill, o: &Outcome) -> Value {
    let (op, op_pct) = if o.fill.filled { overpay(v.amount, no_attack.tokens, o.fill.tokens) } else { (0, 0.0) };
    json!({
        "front_run_lamports": o.x,
        "front_run_sol": sol(o.x as i128),
        "victim_filled": o.fill.filled,
        "victim_level": o.fill.level,
        "victim_tokens": o.fill.tokens,
        "victim_min_out": o.fill.min_out,
        "victim_reference_slot": o.fill.reference_slot,
        "victim_fill_slot": o.fill.slot,
        "victim_overpaid_lamports": op,
        "victim_overpaid_sol": sol(op),
        "victim_overpaid_pct": op_pct,
        "attacker_profit_lamports": o.profit,
        "attacker_profit_sol": sol(o.profit),
        "victim_error": o.fill.err,
        "note": o.note,
    })
}

/// A search as JSON; overpayment is measured against `baseline`, the
/// victim's buy with no attacker at all.
pub fn search_json(v: &Victim, s: &Search, baseline: &Fill) -> Value {
    json!({
        "victim_tokens_no_attack": baseline.tokens,
        "victim_level_no_attack": baseline.level,
        "x_max_lamports": s.x_max,
        "x_max_sol": sol(s.x_max as i128),
        "x_max_is_budget": s.x_max == ATTACKER_BUDGET,
        "front_run_zero": outcome_json(v, baseline, &s.no_attack),
        "best": outcome_json(v, baseline, &s.best),
        "at_x_max": outcome_json(v, baseline, &s.at_max),
        "attack_pays": s.best.filled() && s.best.profit > 0,
        "evals": s.evals,
    })
}

/// The victim's buy with no attacker: a copy of `w` right after signing.
pub fn honest_fill(w: &World, v: &Victim) -> Fill {
    let mut c = w.clone();
    let f = victim_buy(&mut c, v);
    assert!(f.filled, "the victim fills without an attack: {:?}", f.err);
    f
}

// ---------------------------------------------------------------------------
// Reports: JSON lines on stdout and in target/attacks/<scenario>.jsonl
// ---------------------------------------------------------------------------

pub struct Report {
    path: PathBuf,
    scenario: &'static str,
}

impl Report {
    pub fn new(scenario: &'static str) -> Self {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/attacks");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{scenario}.jsonl"));
        fs::write(&path, "").unwrap();
        Report { path, scenario }
    }
    pub fn emit(&self, mut row: Value) {
        row["scenario"] = json!(self.scenario);
        let line = row.to_string();
        println!("ATTACK_JSON {line}");
        let mut f = fs::OpenOptions::new().append(true).open(&self.path).unwrap();
        writeln!(f, "{line}").unwrap();
    }
}

pub fn victim_json(v: &Victim, size: &str) -> Value {
    json!({
        "size": size,
        "amount_lamports": v.amount,
        "amount_sol": sol(v.amount as i128),
        "seen_tokens": v.seen,
        "floor_tokens": v.floor(),
        "sign_slot": v.sign_slot,
        "valid_until_slot": v.valid_until(),
    })
}
