//! The direct ladder: the pieces `record_reference`, `set_level`,
//! `close_reference` and `buy_direct` share. Pure functions; the handlers are
//! in `instructions/direct.rs`.
//!
//! The user signs one transaction that carries the whole ladder (three rungs
//! and a cap) and is the buyer in it. The app submits the same signed
//! transaction again and again until it lands or expires. The rung does NOT
//! widen with time (a held copy of the transaction must not get looser by
//! waiting): it is the `level` of a fresh reference record, which only the
//! app's one-time `ref_key` can raise (`set_level`), and only upwards.
//!
//! - A usable record (this program's, at `["ref", ref_key]`, same mint and
//!   venue, written at or after `sign_slot` and in an EARLIER slot than the
//!   buy, level 0..=2) gives the reference reserves and the rung `level`.
//! - Level 255 on the ref_key's record cancels: the buy fails, whatever else.
//! - Anything else falls back: rung 0 against the reserves the user saw.
//!
//! A record may be closed only `REFERENCE_LIFETIME_SLOTS` after the later of
//! its slot and its last level change (`level_slot`), and
//! `REFERENCE_LIFETIME_SLOTS > MAX_DIRECT_LIFETIME_SLOTS` (see constants.rs).
//! So a record that counts for a buy, and any level written while the buy is
//! valid, outlive the buy: a cancel stays a cancel and a record-set limit
//! stays as tight for the whole life of the buy. The cancel does not ask for
//! `record.slot >= sign_slot`: a cancel written on an older record (only
//! possible with a reused ref_key; the app uses one ref_key per order) still
//! cancels, and because the close counts from the cancel's own slot, nobody
//! can undo it by closing the record while the buy is valid. Requiring the
//! slot would let that buy fill at once. Only the ref_key can write a cancel,
//! so this lets no one else block a buy.
//!
//! The seen quote must come from the seen reserves (`check_seen_quote`):
//! `expected_tokens_seen` lies at most `MAX_VENUE_FEE_BPS` below the fee-free
//! quote of the seen reserves and never above it, the band `open_order` puts
//! between its two quotes.
//!
//! What the rungs do NOT protect against: a relayer, or a leader holding
//! several slots in a row, that moves the price after the user signed and
//! before the record is written. The record then captures the moved price and
//! the rungs measure from it; only the cap, measured against the price the
//! user saw, still holds. The cap is the most the user can lose to such a move.
//!
//! "Took too much SOL" (`BuyTookTooMuchSol`) is measured around the venue's
//! buy only. The rent of the user's token account, which this program creates
//! before the buy when it is missing (and which stays the user's), is outside
//! that allowance.
//!
//! The fewest tokens the buy may return is the classic two-reference rule
//! (`math::min_tokens_for_rung`): never worse than the cap against the price
//! the user saw, and never worse than the rung against the reference price,
//! where the user's seen quote is scaled to the reference reserves with the
//! program's own fee-free quote. Whatever reference and level are used, the
//! result is never looser than the cap.

use anchor_lang::{prelude::*, Discriminator};

use crate::{
    constants::*,
    error::RungError,
    math::min_tokens_for_rung,
    pump_swap::SPL_TOKEN_PROGRAM_ID,
    state::{DirectBuyArgs, ReferenceRecord, Venue},
    venue::{raw_quote, CurveReserves},
};

/// Bytes of a reference record: discriminator + `ReferenceRecord::INIT_SPACE`.
pub const REFERENCE_RECORD_LEN: usize = 8 + 32 + 1 + 8 + 8 + 8 + 1 + 8 + 32 + 1;

/// What the account passed as the reference means for the buy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reference {
    /// No usable record: rung 0 against the seen reserves.
    Fallback,
    /// A usable record: its reserves, its slot, and the rung index (its level).
    Use { reserves: CurveReserves, slot: u64, level: u8 },
    /// The ref_key's record says cancelled: the buy must fail.
    Cancelled,
}

/// The rules on the signed arguments that do not need any account.
pub fn check_direct_args(args: &DirectBuyArgs, slot: u64) -> Result<()> {
    require!(slot <= args.valid_until_slot, RungError::OrderExpired);
    let lifetime = args
        .valid_until_slot
        .checked_sub(args.sign_slot)
        .ok_or(RungError::DirectLifetimeTooLong)?;
    require!(lifetime <= MAX_DIRECT_LIFETIME_SLOTS, RungError::DirectLifetimeTooLong);
    require!(args.sign_slot <= slot, RungError::SignSlotInFuture);
    let in_range = |bps: u16| (1..=MAX_DIRECT_BPS).contains(&bps);
    let [r0, r1, r2] = args.rungs_bps;
    require!(
        in_range(args.cap_bps) && in_range(r0) && in_range(r1) && in_range(r2) && r0 <= r1 && r1 <= r2,
        RungError::InvalidRungBps
    );
    require!(args.fee_bps == DIRECT_FEE_BPS, RungError::WrongDirectFee);
    require!(args.amount >= MIN_ORDER_LAMPORTS, RungError::AmountTooSmall);
    require!(args.expected_tokens_seen > 0, RungError::InvalidExpectedTokens);
    Ok(())
}

/// The seen quote must come from the seen reserves: `expected_tokens_seen`
/// (the venue's quote, fees included) may not exceed the fee-free quote of
/// `amount` at the seen reserves, nor be below it by more than
/// `MAX_VENUE_FEE_BPS`. The same band `open_order` puts between its two
/// quotes. Without it, seen reserves that over-state the quote would make
/// every rung measured against a record collapse to the cap.
pub fn check_seen_quote(args: &DirectBuyArgs) -> Result<()> {
    let seen = CurveReserves {
        virtual_token_reserves: args.seen_base_reserve,
        virtual_quote_reserves: args.seen_quote_reserve,
        complete: false,
    };
    let raw_seen = raw_quote(args.amount, &seen).map_err(|_| RungError::InvalidSeenReserves)?;
    require!(raw_seen > 0, RungError::InvalidSeenReserves);
    let quoted = args.expected_tokens_seen as u128;
    let raw_seen = raw_seen as u128;
    require!(
        quoted <= raw_seen
            && quoted * BPS_DENOMINATOR as u128 >= raw_seen * (BPS_DENOMINATOR - MAX_VENUE_FEE_BPS) as u128,
        RungError::InvalidExpectedTokens
    );
    Ok(())
}

/// Fewest tokens the buy may return, for rung `rung_index` and the reference
/// reserves `reference` (the seen reserves in fallback).
pub fn direct_min_tokens(args: &DirectBuyArgs, reference: &CurveReserves, rung_index: u8) -> Result<u64> {
    let rung_bps = *args.rungs_bps.get(rung_index as usize).ok_or(RungError::InvalidRungBps)?;
    let seen = CurveReserves {
        virtual_token_reserves: args.seen_base_reserve,
        virtual_quote_reserves: args.seen_quote_reserve,
        complete: false,
    };
    let raw_seen = raw_quote(args.amount, &seen).map_err(|_| RungError::InvalidSeenReserves)?;
    require!(raw_seen > 0, RungError::InvalidSeenReserves);
    // A reference that cannot be priced asks for nothing on the rung side:
    // the cap still holds.
    let raw_ref = raw_quote(args.amount, reference).unwrap_or(0);
    let expected_at_ref = (args.expected_tokens_seen as u128)
        .checked_mul(raw_ref as u128)
        .ok_or(RungError::MathOverflow)?
        / raw_seen as u128;
    let expected_at_ref = u64::try_from(expected_at_ref).map_err(|_| RungError::MathOverflow)?;
    min_tokens_for_rung(args.expected_tokens_seen, expected_at_ref, rung_bps, args.cap_bps)
}

/// The fee of a direct buy: `floor(lamports_spent * fee_bps / 10_000)`.
/// Rates above 100% are refused.
pub fn direct_fee(lamports_spent: u64, fee_bps: u16) -> Result<u64> {
    require!(fee_bps as u64 <= BPS_DENOMINATOR, RungError::WrongDirectFee);
    let fee = lamports_spent as u128 * fee_bps as u128 / BPS_DENOMINATOR as u128;
    u64::try_from(fee).map_err(|_| RungError::MathOverflow.into())
}

/// Seed of an order's temporary wrapped-SOL account: the lowercase hex of the
/// first `DIRECT_WSOL_SEED_KEY_BYTES` (16) bytes of `ref_key`, 32 ASCII
/// characters (the most `create_with_seed` takes). The client computes the
/// same (`client/src/direct.ts` `directWsolSeed`).
pub fn direct_wsol_seed(ref_key: &Pubkey) -> [u8; 2 * DIRECT_WSOL_SEED_KEY_BYTES] {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut seed = [0u8; 2 * DIRECT_WSOL_SEED_KEY_BYTES];
    for (i, b) in ref_key.as_ref()[..DIRECT_WSOL_SEED_KEY_BYTES].iter().enumerate() {
        seed[2 * i] = HEX[(b >> 4) as usize];
        seed[2 * i + 1] = HEX[(b & 0x0f) as usize];
    }
    seed
}

/// The temporary wrapped-SOL account a direct pool buy of `user` pays from:
/// `create_with_seed(user, direct_wsol_seed(ref_key), SPL Token)`.
pub fn direct_temp_wsol(user: &Pubkey, ref_key: &Pubkey) -> Result<Pubkey> {
    let seed = direct_wsol_seed(ref_key);
    let seed = core::str::from_utf8(&seed).map_err(|_| RungError::AccountMismatch)?;
    Pubkey::create_with_seed(user, seed, &SPL_TOKEN_PROGRAM_ID).map_err(|_| RungError::AccountMismatch.into())
}

/// Reads the account passed as the reference record (see the module docs).
#[allow(clippy::too_many_arguments)]
pub fn read_reference(
    owner: &Pubkey,
    address: &Pubkey,
    data: &[u8],
    program_id: &Pubkey,
    ref_key: &Pubkey,
    mint: &Pubkey,
    venue: Venue,
    sign_slot: u64,
    slot: u64,
) -> Reference {
    // Layout after the discriminator: mint 8..40, venue 40, quote 41..49,
    // base 49..57, slot 57..65, level 65, level_slot 66..74, payer 74..106,
    // bump 106.
    if owner != program_id || data.len() != REFERENCE_RECORD_LEN || data[..8] != *ReferenceRecord::DISCRIMINATOR {
        return Reference::Fallback;
    }
    let bump = data[106];
    match Pubkey::create_program_address(&[REFERENCE_SEED, ref_key.as_ref(), &[bump]], program_id) {
        Ok(expected) if expected == *address => {}
        _ => return Reference::Fallback,
    }
    let u64_at = |at: usize| u64::from_le_bytes(data[at..at + 8].try_into().unwrap());
    let level = data[65];
    // A cancel holds whatever the record's slot (see the module docs).
    if level == LEVEL_CANCELLED {
        return Reference::Cancelled;
    }
    let record_venue = match data[40] {
        0 => Venue::Curve,
        1 => Venue::PumpSwap,
        _ => return Reference::Fallback,
    };
    let record_slot = u64_at(57);
    let usable = level <= 2
        && data[8..40] == *mint.as_ref()
        && record_venue == venue
        && record_slot >= sign_slot
        && record_slot < slot;
    if !usable {
        return Reference::Fallback;
    }
    Reference::Use {
        reserves: CurveReserves {
            virtual_quote_reserves: u64_at(41),
            virtual_token_reserves: u64_at(49),
            complete: false,
        },
        slot: record_slot,
        level,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::min_tokens_at;

    fn args() -> DirectBuyArgs {
        DirectBuyArgs {
            venue: Venue::Curve,
            amount: 100_000_000,
            expected_tokens_seen: 3_000_000_000,
            seen_quote_reserve: 30_000_000_000,
            seen_base_reserve: 1_000_000_000_000,
            cap_bps: 1_000,
            rungs_bps: [100, 300, 500],
            sign_slot: 1_000,
            valid_until_slot: 1_150,
            ref_key: Pubkey::new_from_array([5; 32]),
            fee_bps: DIRECT_FEE_BPS,
        }
    }

    // --- the arguments ---------------------------------------------------

    fn refused(f: impl Fn(&mut DirectBuyArgs), slot: u64, e: RungError) {
        let mut a = args();
        f(&mut a);
        assert_eq!(check_direct_args(&a, slot).unwrap_err(), e.into());
    }

    #[test]
    fn valid_arguments_pass_from_sign_slot_to_valid_until() {
        check_direct_args(&args(), 1_000).unwrap();
        check_direct_args(&args(), 1_150).unwrap();
    }

    #[test]
    fn each_argument_rule_refuses() {
        refused(|_| {}, 1_151, RungError::OrderExpired);
        refused(|_| {}, 999, RungError::SignSlotInFuture);
        refused(|a| a.valid_until_slot = a.sign_slot + MAX_DIRECT_LIFETIME_SLOTS + 1, 1_000, RungError::DirectLifetimeTooLong);
        refused(|a| a.valid_until_slot = a.sign_slot + 301, 1_000, RungError::DirectLifetimeTooLong);
        refused(|a| a.valid_until_slot = a.sign_slot - 1, 999, RungError::DirectLifetimeTooLong);
        refused(|a| a.cap_bps = 0, 1_000, RungError::InvalidRungBps);
        refused(|a| a.cap_bps = 10_001, 1_000, RungError::InvalidRungBps);
        refused(|a| a.rungs_bps = [0, 300, 500], 1_000, RungError::InvalidRungBps);
        refused(|a| a.rungs_bps = [100, 300, 10_001], 1_000, RungError::InvalidRungBps);
        refused(|a| a.rungs_bps = [300, 100, 500], 1_000, RungError::InvalidRungBps);
        refused(|a| a.rungs_bps = [100, 500, 300], 1_000, RungError::InvalidRungBps);
        refused(|a| a.fee_bps = 1, 1_000, RungError::WrongDirectFee);
        refused(|a| a.amount = MIN_ORDER_LAMPORTS - 1, 1_000, RungError::AmountTooSmall);
        refused(|a| a.expected_tokens_seen = 0, 1_000, RungError::InvalidExpectedTokens);
    }

    #[test]
    fn the_seen_quote_must_lie_within_the_fee_band_of_the_seen_reserves() {
        check_seen_quote(&args()).unwrap();
        let raw = raw_quote(args().amount, &seen(&args())).unwrap();
        let lowest = (raw as u128 * (BPS_DENOMINATOR - MAX_VENUE_FEE_BPS) as u128).div_ceil(BPS_DENOMINATOR as u128) as u64;
        for expected in [raw, lowest, (raw + lowest) / 2] {
            let mut a = args();
            a.expected_tokens_seen = expected;
            check_seen_quote(&a).unwrap();
        }
        let refused_quote = |f: &dyn Fn(&mut DirectBuyArgs), e: RungError| {
            let mut a = args();
            f(&mut a);
            assert_eq!(check_seen_quote(&a).unwrap_err(), e.into());
        };
        refused_quote(&|a| a.expected_tokens_seen = raw + 1, RungError::InvalidExpectedTokens);
        refused_quote(&|a| a.expected_tokens_seen = lowest - 1, RungError::InvalidExpectedTokens);
        // Review 3, PoC 2: reserves that say twice the tokens of the quote shown.
        refused_quote(&|a| a.seen_base_reserve *= 2, RungError::InvalidExpectedTokens);
        refused_quote(&|a| a.seen_quote_reserve = u64::MAX, RungError::InvalidExpectedTokens);
        refused_quote(&|a| a.expected_tokens_seen = u64::MAX, RungError::InvalidExpectedTokens);
        refused_quote(&|a| a.seen_base_reserve = 0, RungError::InvalidSeenReserves);
    }

    #[test]
    fn equal_rungs_and_the_largest_values_pass() {
        let mut a = args();
        a.rungs_bps = [10_000, 10_000, 10_000];
        a.cap_bps = 10_000;
        a.amount = u64::MAX;
        a.valid_until_slot = a.sign_slot + MAX_DIRECT_LIFETIME_SLOTS;
        check_direct_args(&a, a.sign_slot).unwrap();
    }

    // --- the limit -------------------------------------------------------

    fn seen(a: &DirectBuyArgs) -> CurveReserves {
        CurveReserves { virtual_token_reserves: a.seen_base_reserve, virtual_quote_reserves: a.seen_quote_reserve, complete: false }
    }

    #[test]
    fn against_the_seen_reserves_it_is_the_classic_rule() {
        let a = args();
        for j in 0..3 {
            let got = direct_min_tokens(&a, &seen(&a), j).unwrap();
            let want = min_tokens_for_rung(a.expected_tokens_seen, a.expected_tokens_seen, a.rungs_bps[j as usize], a.cap_bps).unwrap();
            assert_eq!(got, want);
        }
    }

    #[test]
    fn a_cheaper_reference_tightens_and_a_dearer_one_is_held_by_the_cap() {
        let a = args();
        let cheaper = CurveReserves { virtual_quote_reserves: a.seen_quote_reserve * 98 / 100, ..seen(&a) };
        assert!(direct_min_tokens(&a, &cheaper, 0).unwrap() > direct_min_tokens(&a, &seen(&a), 0).unwrap());
        let dearer = CurveReserves { virtual_quote_reserves: a.seen_quote_reserve * 3 / 2, ..seen(&a) };
        assert_eq!(direct_min_tokens(&a, &dearer, 2).unwrap(), min_tokens_at(a.expected_tokens_seen, a.cap_bps).unwrap());
    }

    #[test]
    fn whatever_the_reference_and_level_the_limit_is_never_looser_than_the_cap() {
        let a = args();
        let cap_floor = min_tokens_at(a.expected_tokens_seen, a.cap_bps).unwrap();
        let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        };
        let mut checked = 0;
        for _ in 0..20_000 {
            let r = CurveReserves { virtual_token_reserves: next() >> (next() % 64), virtual_quote_reserves: next() >> (next() % 64), complete: false };
            for j in 0..3 {
                if let Ok(min) = direct_min_tokens(&a, &r, j) {
                    assert!(min >= cap_floor, "reference {r:?} rung {j}: {min} < cap floor {cap_floor}");
                    checked += 1;
                }
            }
        }
        assert!(checked > 50_000);
    }

    #[test]
    fn seen_reserves_that_give_no_tokens_are_refused_and_nothing_overflows() {
        let mut a = args();
        a.seen_base_reserve = 0;
        assert_eq!(direct_min_tokens(&a, &seen(&a), 0).unwrap_err(), RungError::InvalidSeenReserves.into());
        let mut a = args();
        a.amount = u64::MAX;
        a.expected_tokens_seen = u64::MAX;
        a.seen_quote_reserve = u64::MAX;
        a.seen_base_reserve = u64::MAX;
        let r = CurveReserves { virtual_token_reserves: u64::MAX, virtual_quote_reserves: 1, complete: false };
        let min = direct_min_tokens(&a, &r, 0);
        assert!(min.is_ok() || min.unwrap_err() == RungError::MathOverflow.into());
    }

    #[test]
    fn rung_index_out_of_range_is_refused() {
        let a = args();
        assert!(direct_min_tokens(&a, &seen(&a), 3).is_err());
    }

    #[test]
    fn the_wsol_seed_is_the_hex_of_the_ref_keys_first_16_bytes() {
        let k = Pubkey::new_from_array(core::array::from_fn(|i| (i * 17 + 3) as u8));
        assert_eq!(&direct_wsol_seed(&k), b"031425364758697a8b9cadbecfe0f102");
        assert_eq!(&direct_wsol_seed(&Pubkey::new_from_array([0xff; 32])), &[b'f'; 32]);
        let user = Pubkey::new_from_array([1; 32]);
        let other = Pubkey::new_from_array({
            let mut b = [5; 32];
            b[15] = 6;
            b
        });
        let a = direct_temp_wsol(&user, &K).unwrap();
        assert_eq!(a, Pubkey::create_with_seed(&user, "05050505050505050505050505050505", &SPL_TOKEN_PROGRAM_ID).unwrap());
        assert_ne!(a, direct_temp_wsol(&user, &other).unwrap(), "one address per order");
        assert_ne!(a, direct_temp_wsol(&Pubkey::new_from_array([2; 32]), &K).unwrap(), "and per user");
    }

    #[test]
    fn fee_rounds_down_and_refuses_more_than_one_hundred_percent() {
        assert_eq!(direct_fee(1_000_000_000, 0).unwrap(), 0);
        assert_eq!(direct_fee(1_000_000, 100).unwrap(), 10_000);
        assert_eq!(direct_fee(999, 100).unwrap(), 9);
        assert_eq!(direct_fee(100_000_000, 25).unwrap(), 250_000);
        assert_eq!(direct_fee(u64::MAX, 10_000).unwrap(), u64::MAX);
        assert!(direct_fee(1, 10_001).is_err());
    }

    // --- the reference ---------------------------------------------------

    const PROGRAM: Pubkey = crate::ID;
    const MINT: Pubkey = Pubkey::new_from_array([2; 32]);
    const K: Pubkey = Pubkey::new_from_array([5; 32]);

    fn record_bytes(ref_key: &Pubkey, mint: &Pubkey, venue: Venue, slot: u64, level: u8) -> (Pubkey, Vec<u8>) {
        let (address, bump) = Pubkey::find_program_address(&[REFERENCE_SEED, ref_key.as_ref()], &PROGRAM);
        let mut d = ReferenceRecord::DISCRIMINATOR.to_vec();
        d.extend_from_slice(mint.as_ref());
        d.push(venue as u8);
        d.extend_from_slice(&29_000_000_000u64.to_le_bytes());
        d.extend_from_slice(&1_000_000_000_000u64.to_le_bytes());
        d.extend_from_slice(&slot.to_le_bytes());
        d.push(level);
        d.extend_from_slice(&slot.to_le_bytes());
        d.extend_from_slice(&[7; 32]);
        d.push(bump);
        assert_eq!(d.len(), REFERENCE_RECORD_LEN);
        (address, d)
    }

    fn read(owner: &Pubkey, address: &Pubkey, d: &[u8], mint: &Pubkey, venue: Venue, sign: u64, slot: u64) -> Reference {
        read_reference(owner, address, d, &PROGRAM, &K, mint, venue, sign, slot)
    }

    #[test]
    fn a_valid_record_is_used_with_its_level() {
        for level in 0..=2u8 {
            let (address, data) = record_bytes(&K, &MINT, Venue::Curve, 1_002, level);
            match read(&PROGRAM, &address, &data, &MINT, Venue::Curve, 1_000, 1_003) {
                Reference::Use { reserves, slot, level: l } => {
                    assert_eq!((reserves.virtual_quote_reserves, reserves.virtual_token_reserves, slot, l), (29_000_000_000, 1_000_000_000_000, 1_002, level));
                }
                other => panic!("level {level}: {other:?}"),
            }
        }
        // Written exactly at sign_slot: fresh enough.
        let (address, data) = record_bytes(&K, &MINT, Venue::Curve, 1_000, 0);
        assert!(matches!(read(&PROGRAM, &address, &data, &MINT, Venue::Curve, 1_000, 1_001), Reference::Use { .. }));
    }

    #[test]
    fn a_record_from_the_same_slot_as_the_buy_is_not_used() {
        let (address, data) = record_bytes(&K, &MINT, Venue::Curve, 1_002, 2);
        assert_eq!(read(&PROGRAM, &address, &data, &MINT, Venue::Curve, 1_000, 1_002), Reference::Fallback);
        assert!(matches!(read(&PROGRAM, &address, &data, &MINT, Venue::Curve, 1_000, 1_003), Reference::Use { .. }));
    }

    #[test]
    fn level_255_cancels_whatever_else_the_record_says() {
        let (address, data) = record_bytes(&K, &MINT, Venue::Curve, 1_002, LEVEL_CANCELLED);
        let other = Pubkey::new_from_array([9; 32]);
        for (mint, venue, sign, slot) in [(MINT, Venue::Curve, 1_000, 1_003), (other, Venue::Curve, 1_000, 1_003), (MINT, Venue::PumpSwap, 1_000, 1_003), (MINT, Venue::Curve, 1_005, 1_006), (MINT, Venue::Curve, 1_000, 1_002)] {
            assert_eq!(read(&PROGRAM, &address, &data, &mint, venue, sign, slot), Reference::Cancelled);
        }
    }

    #[test]
    fn every_unusable_reference_falls_back() {
        let other = Pubkey::new_from_array([9; 32]);
        let (address, good) = record_bytes(&K, &MINT, Venue::Curve, 1_002, 1);
        let (other_address, other_record) = record_bytes(&other, &MINT, Venue::Curve, 1_002, 1);
        let (_, other_cancelled) = record_bytes(&other, &MINT, Venue::Curve, 1_002, LEVEL_CANCELLED);
        let fb = |r: Reference, what: &str| assert_eq!(r, Reference::Fallback, "{what}");
        fb(read(&Pubkey::default(), &address, &[], &MINT, Venue::Curve, 1_000, 1_003), "missing (system account)");
        fb(read(&other, &address, &good, &MINT, Venue::Curve, 1_000, 1_003), "owned by another program");
        fb(read(&PROGRAM, &address, &good, &other, Venue::Curve, 1_000, 1_003), "another mint");
        fb(read(&PROGRAM, &address, &good, &MINT, Venue::PumpSwap, 1_000, 1_003), "the other venue");
        fb(read(&PROGRAM, &address, &good, &MINT, Venue::Curve, 1_003, 1_004), "older than sign_slot");
        fb(read(&PROGRAM, &other_address, &other_record, &MINT, Venue::Curve, 1_000, 1_003), "another ref_key's record");
        fb(read(&PROGRAM, &other_address, &other_cancelled, &MINT, Venue::Curve, 1_000, 1_003), "another ref_key's CANCELLED record");
        let mut bad = good.clone();
        bad[0] ^= 1;
        fb(read(&PROGRAM, &address, &bad, &MINT, Venue::Curve, 1_000, 1_003), "wrong discriminator");
        fb(read(&PROGRAM, &address, &good[..100], &MINT, Venue::Curve, 1_000, 1_003), "short");
        let mut bad = good.clone();
        bad[40] = 7;
        fb(read(&PROGRAM, &address, &bad, &MINT, Venue::Curve, 1_000, 1_003), "venue byte out of range");
        let mut bad = good.clone();
        bad[65] = 3;
        fb(read(&PROGRAM, &address, &bad, &MINT, Venue::Curve, 1_000, 1_003), "level 3 (not a level)");
        let mut bad = good.clone();
        *bad.last_mut().unwrap() ^= 1;
        fb(read(&PROGRAM, &address, &bad, &MINT, Venue::Curve, 1_000, 1_003), "wrong bump");
        fb(read(&PROGRAM, &Pubkey::new_unique(), &good, &MINT, Venue::Curve, 1_000, 1_003), "wrong address");
    }
}
