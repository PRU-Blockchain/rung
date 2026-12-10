//! "We attacked our own orders": seven attack scenarios against the REAL
//! pump.fun and PumpSwap programs (mainnet dumps, `tests/fixtures/`), in a
//! local LiteSVM with no other traders. For each scenario the same victim
//! (same amount, same token state, same attacker budget and timing) buys
//! under:
//!  (A) Rung's direct ladder: "typical" 1/3/6% with a 15% cap and "young
//!      curve" 15/40/75% with a 50% cap (the caps the site suggests);
//!  (B) one plain venue buy with the market-cap table's slippage (30% below
//!      $1M, 9.5% below $10M; see `attack_support::venue` for the SOL price),
//!      and (B15) one plain buy at 15%.
//! Every test prints JSON lines (`ATTACK_JSON {...}`, run with
//! `-- --nocapture`) and writes them to `target/attacks/<scenario>.jsonl`;
//! `scripts/collect-attacks.mjs` merges them into `docs/attacks/results.json`.
//! The tests assert only the safety facts that must hold (a victim never gets
//! fewer tokens than its cap or limit allows, a cancelled buy never fills, a
//! record from the buy's own slot is never used, a held buy does not get
//! looser, a blocked pool buy moves nothing); the numbers are reported, not
//! asserted. See docs/ATTACKS.md. Without the fixtures every test skips.

mod attack_support;
mod common;
mod direct_support;

use anchor_lang::solana_program::system_instruction;
use attack_support::*;
use common::*;
use direct_support as ds;
use rung::{error::RungError, LEVEL_CANCELLED};
use serde_json::{json, Value};
use solana_signer::Signer;

const VENUES: [&str; 2] = ["pump", "pumpswap"];

fn sites() -> Vec<Site> {
    VENUES.iter().filter_map(|n| venue(n)).collect()
}

fn venue_row(rep: &Report, site: &Site) {
    rep.emit(json!({"kind": "venue", "info": site.info}));
}

/// Largest push (lamports, to 10,000) after which the device would still
/// buy: the victim's estimated tokens stay at or above the cap floor.
fn cap_push(w: &World, atk: &Attacker, v: &Victim) -> u64 {
    let args = v.args(w.market.venue());
    let floor = v.floor();
    let first_beyond = bisect_first(ATTACKER_BUDGET, 10_000, &|x| {
        let mut c = w.clone();
        if x > 0 && atk.buy(&mut c, x).is_err() {
            return true;
        }
        tokens_now(&args, c.reserves()) < floor
    });
    first_beyond.saturating_sub(10_000)
}

/// The smallest push in `w` after which the device needs level `level` or
/// more (3: it waits).
fn push_for(w: &World, atk: &Attacker, v: &Victim, level: u8) -> u64 {
    bisect_first(ATTACKER_BUDGET, 10_000, &|x| needed(decision_after(w, atk, v, x)) >= level)
}

// ---------------------------------------------------------------------------
// 1. Classic sandwich
// ---------------------------------------------------------------------------

/// The attacker buys right before the victim in the same slot, the victim's
/// buy lands, the attacker sells right after. The device decided at the
/// price at the start of the slot (level 0; the record was written in the
/// slot the victim signed).
#[test]
fn s1_classic_sandwich() {
    let rep = Report::new("s1_classic_sandwich");
    for site in sites() {
        venue_row(&rep, &site);
        for (size, amount) in victim_sizes(&site.world) {
            for rule in site.rules() {
                let (mut w, v) = site.signed(rule, amount, true);
                w.warp(v.sign_slot + 1);
                if rule.is_ladder() {
                    assert_eq!(device(&w, &v), Decision::Buy(0));
                }
                let base = honest_fill(&w, &v);
                let s = search(ATTACKER_BUDGET, &|x| sandwich(&w, &site.attacker, &v, x));
                if rule.is_ladder() {
                    assert_eq!(s.at_max.fill.level, Some(0), "a same-slot sandwich cannot open a level");
                }
                let mut row = site.row(&v, size);
                row["variant"] = json!("front-run, victim, back-run in one slot");
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 2. Push and hold
// ---------------------------------------------------------------------------

/// The attacker pushes by `x1` at the start of the slot after the record
/// (sign_slot + 1) and holds for `hold` slots. Each slot the device decides as
/// `decideLevel`; a raise is sent alone and lands at the start of the next
/// slot; when the open level admits the price the device sends the buy, the
/// attacker adds `x2` right before it and sells everything after it. If
/// nothing filled within the hold, the attacker sells and leaves; the device
/// then buys at the price it sees (the second value).
fn push_and_hold(w0: &World, site: &Site, v: &Victim, x1: u64, x2: u64, hold: u64) -> (Outcome, Option<Fill>) {
    let atk = &site.attacker;
    let mut w = w0.clone();
    let l0 = atk.lamports(&w);
    let start = v.sign_slot + 1;
    w.warp(start);
    if x1 > 0 {
        if let Err(e) = atk.buy(&mut w, x1) {
            return (Outcome::infeasible(x2, format!("push refused: {e}")), None);
        }
    }
    let mut pending: Option<u8> = None;
    let mut trace = Vec::new();
    for t in start..start + hold {
        if t > start {
            w.warp(t);
        }
        if let Some(l) = pending.take() {
            v.set_level(&mut w, &site.relayer, l).expect("set_level lands");
            trace.push(format!("slot +{}: set_level({l}) lands", t - v.sign_slot));
        }
        let d = device(&w, v);
        trace.push(format!("slot +{}: device {d:?}", t - v.sign_slot));
        match d {
            Decision::Buy(_) => {
                if x2 > 0 {
                    if let Err(e) = atk.buy(&mut w, x2) {
                        return (Outcome::infeasible(x2, format!("front-run refused: {e}")), None);
                    }
                }
                let fill = victim_buy(&mut w, v);
                assert_safe(v, &fill);
                let note = trace.join("; ");
                return (exit(&mut w, atk, x2, l0, fill, &note), None);
            }
            Decision::Raise(l) => pending = Some(l),
            Decision::Wait(_) => {}
        }
    }
    let o = exit(&mut w, atk, x2, l0, Fill::default(), &format!("{}; nothing filled: the attacker sells after {hold} slots", trace.join("; ")));
    if !o.feasible {
        return (o, None);
    }
    w.warp(start + hold);
    let after = match device(&w, v) {
        Decision::Buy(_) => {
            let f = victim_buy(&mut w, v);
            assert_safe(v, &f);
            Some(f)
        }
        _ => None,
    };
    (o, after)
}

#[test]
fn s2_push_and_hold() {
    let rep = Report::new("s2_push_and_hold");
    for site in sites() {
        venue_row(&rep, &site);
        let atk = &site.attacker;
        for (size, amount) in victim_sizes(&site.world) {
            for rule in site.ladders() {
                let (w, v) = site.signed(rule, amount, true);
                let mut at_start = w.clone();
                at_start.warp(v.sign_slot + 1);
                let base = honest_fill(&at_start, &v);
                for target in [1u8, 2] {
                    let x1 = push_for(&at_start, atk, &v, target);
                    let d = decision_after(&at_start, atk, &v, x1);
                    let mut row = site.row(&v, size);
                    row["variant"] = json!(format!("push so that the device opens level {target}, hold, back-run"));
                    row["push_lamports"] = json!(x1);
                    row["push_sol"] = json!(sol(x1 as i128));
                    row["device_after_push"] = json!(format!("{d:?}"));
                    if d != Decision::Raise(target) {
                        row["result"] = json!({"reachable": false, "why": "no push makes the device open exactly this level"});
                        rep.emit(row);
                        continue;
                    }
                    let s = search(ATTACKER_BUDGET - x1, &|x2| push_and_hold(&w, &site, &v, x1, x2, 3).0);
                    assert!(s.at_max.fill.level.unwrap_or(0) <= target);
                    row["result"] = search_json(&v, &s, &base);
                    // The same strategy held for N = 3, 7, 11 slots.
                    let mut holds = Vec::new();
                    for n in [3u64, 7, 11] {
                        let (o, _) = push_and_hold(&w, &site, &v, x1, s.best.x, n);
                        holds.push(json!({"hold_slots": n, "outcome": outcome_json(&v, &base, &o)}));
                    }
                    row["holds"] = json!(holds);
                    rep.emit(row);
                }
                // A push the device does not follow (beyond rung 2 or the cap): the
                // attacker holds N slots, gives up, then the victim buys.
                let x1 = push_for(&at_start, atk, &v, 3);
                for n in [3u64, 7, 11] {
                    let (o, after) = push_and_hold(&w, &site, &v, x1, 0, n);
                    let mut row = site.row(&v, size);
                    row["variant"] = json!("push beyond what the device follows, hold, give up");
                    row["push_lamports"] = json!(x1);
                    row["push_sol"] = json!(sol(x1 as i128));
                    row["hold_slots"] = json!(n);
                    row["attacker"] = outcome_json(&v, &base, &o);
                    row["victim_after"] = match &after {
                        Some(f) => {
                            let (op, pct) = overpay(v.amount, base.tokens, f.tokens);
                            json!({"filled": f.filled, "level": f.level, "tokens": f.tokens, "overpaid_lamports": op, "overpaid_pct": pct, "slot_offset": f.slot - v.sign_slot})
                        }
                        None => json!(null),
                    };
                    rep.emit(row);
                }
            }
            // (B): the same push right before the victim's single buy.
            for rule in site.plains() {
                let (mut w, v) = site.signed(rule, amount, false);
                w.warp(v.sign_slot + 1);
                let base = honest_fill(&w, &v);
                let s = search(ATTACKER_BUDGET, &|x| sandwich(&w, atk, &v, x));
                let mut row = site.row(&v, size);
                row["variant"] = json!("the same push right before the single buy, back-run");
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Sell into the rise
// ---------------------------------------------------------------------------

/// Inventory the attacker bought before the victim signed.
const INVENTORY: u64 = 5 * SOL;

/// The attacker holds tokens bought earlier (before the victim signed, so the
/// victim's quote includes that buy). x = 0: it sells them right after the
/// victim's buy (a pure back-run). x > 0: it also front-runs. Profit is
/// counted beyond the same sale with no victim.
#[test]
fn s3_sell_into_the_rise() {
    let rep = Report::new("s3_sell_into_the_rise");
    for site in sites() {
        venue_row(&rep, &site);
        let atk = &site.attacker;
        let mut stocked = site.world.clone();
        let l_before_inventory = atk.lamports(&stocked);
        atk.buy(&mut stocked, INVENTORY).expect("inventory buy");
        let inventory_tokens = atk.tokens(&stocked);
        stocked.warp(stocked.slot() + 1);
        for (size, amount) in victim_sizes(&site.world) {
            for rule in site.rules() {
                let mut w = stocked.clone();
                let v = Victim::sign(&mut w, rule, amount);
                if rule.is_ladder() {
                    v.record(&mut w, &site.relayer);
                }
                w.warp(v.sign_slot + 1);
                let base = honest_fill(&w, &v);
                let l0 = atk.lamports(&w);
                let no_victim_sale = {
                    let mut c = w.clone();
                    atk.sell_all(&mut c).expect("inventory sale");
                    atk.lamports(&c) - l0
                };
                let s = search(ATTACKER_BUDGET - INVENTORY, &|x| sandwich_from(&w, atk, &v, l0 + no_victim_sale, x));
                let mut row = site.row(&v, size);
                row["variant"] = json!("inventory sold right after the victim (x = 0), and with a front-run (x > 0)");
                row["inventory_lamports"] = json!(INVENTORY);
                row["inventory_tokens"] = json!(inventory_tokens);
                row["no_victim_sale_lamports"] = json!(no_victim_sale);
                row["inventory_round_trip_without_victim_lamports"] = json!(no_victim_sale as i128 - (l_before_inventory - l0) as i128);
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 4. A block leader holds the signed buy and lands it late
// ---------------------------------------------------------------------------

/// The push before the record: the attacker buys `x1` in the victim's signing
/// slot, then the relayer's record lands in that slot at the pushed price.
/// Returns the state and the attacker's lamports before the push.
fn pushed_record_state(site: &Site, w: &World, v: &Victim, x1: u64) -> Option<(World, u64)> {
    let mut w = w.clone();
    let l0 = site.attacker.lamports(&w);
    if x1 > 0 && site.attacker.buy(&mut w, x1).is_err() {
        return None;
    }
    v.record(&mut w, &site.relayer);
    Some((w, l0))
}

/// The best of a grid of pushes before the record (0, 10, 20, 35, 50, 65, 80,
/// 95 and 100% of the largest push the device still follows), each followed
/// by the full front-run search, the buy landing `land` slots after signing (1: the next
/// slot, as the device sends it; `LIFETIME_SLOTS`: its last valid slot, as a
/// leader holding it would land it). With `land == 1` a push after which the
/// device would not send the buy is skipped.
fn pushed_record_best(site: &Site, rule: Rule, amount: u64, land: u64) -> Value {
    let atk = &site.attacker;
    let (w, v) = site.signed(rule, amount, false);
    let base = honest_fill(&w, &v);
    let x1_cap = cap_push(&w, atk, &v);
    let mut tried = Vec::new();
    let mut best: Option<(i128, Value)> = None;
    for frac in [0u64, 10, 20, 35, 50, 65, 80, 95, 100] {
        let x1 = x1_cap / 100 * frac;
        let Some((mut pre, l0)) = pushed_record_state(site, &w, &v, x1) else { continue };
        pre.warp(v.sign_slot + land);
        let d = device(&pre, &v);
        if land == 1 && !matches!(d, Decision::Buy(_)) {
            tried.push(json!({"push_before_record_lamports": x1, "device_at_landing": format!("{d:?}"), "result": "the device does not send the buy"}));
            continue;
        }
        let s = search(ATTACKER_BUDGET - x1, &|x2| sandwich_from(&pre, atk, &v, l0, x2));
        for o in [&s.best, &s.at_max, &s.no_attack] {
            if o.fill.filled {
                assert!(o.fill.min_out >= v.floor(), "the cap holds whatever the record says");
            }
        }
        let r = json!({"push_before_record_lamports": x1, "push_before_record_sol": sol(x1 as i128), "device_at_landing": format!("{d:?}"), "result": search_json(&v, &s, &base)});
        tried.push(r.clone());
        let p = if s.best.filled() { s.best.profit } else { i128::MIN };
        if best.as_ref().map(|b| p > b.0).unwrap_or(true) {
            best = Some((p, r));
        }
    }
    json!({"largest_push_device_follows_lamports": x1_cap, "largest_push_device_follows_sol": sol(x1_cap as i128), "best": best.map(|b| b.1), "tried": tried, "victim_tokens_no_attack": base.tokens})
}

#[test]
fn s4_leader_holds_the_buy() {
    let rep = Report::new("s4_leader_holds_the_buy");
    for site in sites() {
        venue_row(&rep, &site);
        let atk = &site.attacker;
        for (size, amount) in victim_sizes(&site.world) {
            for rule in site.ladders() {
                // (a) No record exists (the leader keeps the relayer's record
                // out): the buy lands on the fallback, rung 0 against the seen price.
                let (mut w, v) = site.signed(rule, amount, false);
                let base = honest_fill(&w, &v);
                w.warp(v.valid_until());
                let s = search(ATTACKER_BUDGET, &|x| sandwich(&w, atk, &v, x));
                assert_eq!((s.at_max.fill.level, s.at_max.fill.reference_slot), (Some(0), Some(0)));
                let mut row = site.row(&v, size);
                row["variant"] = json!("4a: no record, buy landed at its last valid slot");
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);

                // (b) A record at level 0 at the price the user saw; the buy is
                // landed at its last valid slot. The limit did not widen.
                let (mut w, v) = site.signed(rule, amount, true);
                let base = honest_fill(&w, &v);
                let args = v.args(w.market.venue());
                let mut early = w.clone();
                early.warp(v.sign_slot + 1);
                let limit_early = limit(&args, program_reference(&early, &v, early.slot()).unwrap()).unwrap();
                w.warp(v.valid_until());
                let limit_late = limit(&args, program_reference(&w, &v, w.slot()).unwrap()).unwrap();
                assert_eq!(limit_early, limit_late, "a held buy does not get looser with time");
                let s = search(ATTACKER_BUDGET, &|x| sandwich(&w, atk, &v, x));
                assert_eq!(s.at_max.fill.min_out, limit_late);
                let mut row = site.row(&v, size);
                row["variant"] = json!("4b: record at level 0 at the seen price, buy landed at its last valid slot");
                row["limit_next_slot"] = json!(limit_early);
                row["limit_last_slot"] = json!(limit_late);
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);

                // (b') The leader pushes before the record, so the record captures
                // the pushed price; the buy lands at its last valid slot.
                let mut row = site.row(&v, size);
                row["variant"] = json!("4b': leader pushes before the record (record at the pushed price), buy landed at its last valid slot");
                row["result"] = pushed_record_best(&site, rule, amount, LIFETIME_SLOTS);
                rep.emit(row);

                // (c) The device has opened level 1: the leader pushed in the slot
                // after the record, the device raised, the leader holds the buy to
                // its last valid slot and lands it with its own trades around it.
                let (mut w, v) = site.signed(rule, amount, true);
                let base = honest_fill(&w, &v);
                w.warp(v.sign_slot + 1);
                let x1 = push_for(&w, atk, &v, 1);
                let d = decision_after(&w, atk, &v, x1);
                let mut row = site.row(&v, size);
                row["variant"] = json!("4c: the leader's push makes the device open level 1, buy landed at its last valid slot");
                row["push_lamports"] = json!(x1);
                row["push_sol"] = json!(sol(x1 as i128));
                row["device_after_push"] = json!(format!("{d:?}"));
                if d == Decision::Raise(1) {
                    let l0 = atk.lamports(&w);
                    atk.buy(&mut w, x1).unwrap();
                    w.warp(v.sign_slot + 2);
                    v.set_level(&mut w, &site.relayer, 1).unwrap();
                    w.warp(v.valid_until());
                    let s = search(ATTACKER_BUDGET - x1, &|x2| sandwich_from(&w, atk, &v, l0, x2));
                    assert!(s.at_max.fill.level.unwrap_or(1) <= 1);
                    row["result"] = search_json(&v, &s, &base);
                } else {
                    row["result"] = json!({"reachable": false});
                }
                rep.emit(row);
            }
            // (B): a held plain buy (valid as long as its blockhash) lands late,
            // with the leader's trades around it.
            for rule in site.plains() {
                let (mut w, v) = site.signed(rule, amount, false);
                let base = honest_fill(&w, &v);
                w.warp(v.sign_slot + LIFETIME_SLOTS);
                let s = search(ATTACKER_BUDGET, &|x| sandwich(&w, atk, &v, x));
                let mut row = site.row(&v, size);
                row["variant"] = json!("held plain buy landed late with the leader's trades around it");
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 5. Same-slot reference, and a pushed reference from the previous slot
// ---------------------------------------------------------------------------

#[test]
fn s5_same_slot_and_pushed_reference() {
    let rep = Report::new("s5_same_slot_and_pushed_reference");
    for site in sites() {
        venue_row(&rep, &site);
        let atk = &site.attacker;
        for (size, amount) in victim_sizes(&site.world) {
            for rule in site.ladders() {
                // (a) Push, record at the pushed price and the victim's buy, all in
                // one slot: the program does not use the record (fallback).
                let (w, v) = site.signed(rule, amount, false);
                let base = honest_fill(&w, &v);
                let x1_cap = cap_push(&w, atk, &v);
                let args = v.args(w.market.venue());
                let fallback_limit = limit(&args, None).unwrap();
                for frac in [0u64, 50, 100] {
                    let x1 = x1_cap / 100 * frac;
                    let (pre, l0) = pushed_record_state(&site, &w, &v, x1).expect("push");
                    let record = ds::reference_record(&pre.svm, &v.direct(&pre.market).reference()).unwrap();
                    assert_eq!(record.slot, pre.slot(), "record and buy in the same slot");
                    let f = |x2: u64| {
                        let o = sandwich_from(&pre, atk, &v, l0, x2);
                        if o.fill.filled {
                            assert_eq!((o.fill.reference_slot, o.fill.level, o.fill.min_out), (Some(0), Some(0), fallback_limit), "a same-slot record is never used");
                        }
                        o
                    };
                    let mut row = site.row(&v, size);
                    row["variant"] = json!("5a: push, record at the pushed price and buy in the same slot");
                    row["push_before_record_lamports"] = json!(x1);
                    row["push_before_record_sol"] = json!(sol(x1 as i128));
                    row["record_quote_reserve"] = json!(record.quote_reserve);
                    row["seen_quote_reserve"] = json!(v.seen_reserves.0);
                    row["fallback_limit"] = json!(fallback_limit);
                    let s = search(ATTACKER_BUDGET - x1, &f);
                    row["result"] = search_json(&v, &s, &base);
                    rep.emit(row);
                }

                // (b) The pushed record from the previous slot (allowed): the device
                // sees the pushed price at the record's level 0 and sends the buy.
                let mut row = site.row(&v, size);
                row["variant"] = json!("5b: push before the record in slot s, buy in slot s+1 (record usable)");
                row["result"] = pushed_record_best(&site, rule, amount, 1);
                rep.emit(row);
            }
            // (B): no reference to push; the attacker's best is the sandwich.
            for rule in site.plains() {
                let (mut w, v) = site.signed(rule, amount, false);
                let base = honest_fill(&w, &v);
                w.warp(v.sign_slot + 1);
                let s = search(ATTACKER_BUDGET, &|x| sandwich(&w, atk, &v, x));
                let mut row = site.row(&v, size);
                row["variant"] = json!("plain buy: no reference to push; the attacker's best is the sandwich");
                row["result"] = search_json(&v, &s, &base);
                rep.emit(row);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 6. Cancel revival
// ---------------------------------------------------------------------------

/// The victim cancels (level 255); the attacker tries, at slots across the
/// buy's validity, to close the record and land the cancelled buy.
#[test]
fn s6_cancel_revival() {
    let rep = Report::new("s6_cancel_revival");
    for site in sites() {
        venue_row(&rep, &site);
        let atk = &site.attacker;
        // (a) One ref_key per order, as the app does; cancel one slot after signing.
        // (b) Review 3, PoC 1: a reused ref_key whose older record is cancelled
        //     when a new buy (longest lifetime) is signed.
        for variant in ["a", "b"] {
            let (mut w, v) = site.signed(TYPICAL, SOL / 20, true);
            let mut d = v.direct(&w.market);
            let written = ds::reference_record(&w.svm, &d.reference()).unwrap().slot;
            let sign = if variant == "a" { v.sign_slot } else { written + 100 };
            d.args.sign_slot = sign;
            d.args.valid_until_slot = sign + if variant == "a" { LIFETIME_SLOTS } else { rung::MAX_DIRECT_LIFETIME_SLOTS };
            let cancel_slot = if variant == "a" { sign + 1 } else { sign };
            w.warp(cancel_slot);
            assert_ok(&ds::set_level(&mut w.svm, &d, &site.relayer, LEVEL_CANCELLED));
            let market = w.market.clone();
            let close = ds::close_reference_ix(&d.reference(), &site.relayer.pubkey());
            let last = d.args.valid_until_slot;
            let old_opening = written + rung::REFERENCE_LIFETIME_SLOTS;
            let mut slots = vec![cancel_slot, cancel_slot + 1, old_opening - 1, old_opening, (cancel_slot + last) / 2, last - 1, last];
            slots.retain(|s| *s >= cancel_slot && *s <= last);
            slots.sort_unstable();
            slots.dedup();
            let a0 = atk.lamports(&w);
            let mut attempts = Vec::new();
            for s in &slots {
                w.warp(*s);
                assert_rung_err(&ds::send(&mut w.svm, &[close.clone()], &atk.kp, &[]), RungError::ReferenceNotExpired);
                assert!(ds::exists(&w.svm, &d.reference()));
                assert_rung_err(&ds::buy(&mut w.svm, &market, &d), RungError::OrderCancelled);
                attempts.push(json!({"slot_offset": s - sign, "close": "ReferenceNotExpired", "buy": "OrderCancelled"}));
            }
            let attacker_fees = a0 - atk.lamports(&w);
            w.warp(last + 1);
            assert_rung_err(&ds::buy(&mut w.svm, &market, &d), RungError::OrderExpired);
            let opens = written.max(cancel_slot) + rung::REFERENCE_LIFETIME_SLOTS;
            assert!(opens > last);
            w.warp(opens - 1);
            assert_rung_err(&ds::send(&mut w.svm, &[close.clone()], &atk.kp, &[]), RungError::ReferenceNotExpired);
            w.warp(opens);
            let payer0 = w.lamports(&site.relayer.pubkey());
            let rent = w.lamports(&d.reference());
            assert_ok(&ds::send(&mut w.svm, &[close], &atk.kp, &[]));
            assert_eq!(w.lamports(&site.relayer.pubkey()), payer0 + rent, "the rent goes to the record's payer");
            rep.emit(json!({
                "venue": w.venue_name(),
                "fixture": site.name,
                "variant": if variant == "a" { "6a: one ref_key per order, cancelled one slot after signing" } else { "6b: reused ref_key, older record cancelled at the new buy's sign slot (Review 3, PoC 1)" },
                "record_slot_offset": written as i64 - sign as i64,
                "cancel_slot_offset": cancel_slot - sign,
                "valid_until_offset": last - sign,
                "close_under_the_old_rule_offset": old_opening as i64 - sign as i64,
                "attempts": attempts,
                "cancelled_buy_filled": false,
                "attacker_fees_lamports": attacker_fees,
                "close_opens_at_offset": opens - sign,
                "buy_expired_at_offset": last + 1 - sign,
                "slots_between_expiry_and_close": opens - (last + 1),
            }));
        }
    }
}

// ---------------------------------------------------------------------------
// 7. Pre-funding the temporary wrapped-SOL account of a pool buy
// ---------------------------------------------------------------------------

#[test]
fn s7_prefunded_temporary_account() {
    let rep = Report::new("s7_prefunded_temporary_account");
    let Some(site) = venue("pumpswap") else { return };
    venue_row(&rep, &site);
    let atk = &site.attacker;
    for (size, amount) in victim_sizes(&site.world) {
        let (mut w, v) = site.signed(TYPICAL, amount, true);
        w.warp(v.sign_slot + 1);
        let d = v.direct(&w.market);
        let market = w.market.clone();
        let user = v.user.pubkey();
        let temp = ds::temp_wsol(&user, &v.ref_key.pubkey());
        let base = honest_fill(&w, &v);
        // The attacker funds the order's temporary address with the least the
        // runtime accepts for a new account (the VM's rent-exempt minimum of 0 bytes).
        let min = w.svm.minimum_balance_for_rent_exemption(0);
        let a0 = atk.lamports(&w);
        let fund_fee = assert_ok(&ds::send(&mut w.svm, &[system_instruction::transfer(&atk.key(), &temp, min)], &atk.kp, &[])).fee;
        let attacker_cost = a0 - atk.lamports(&w);
        assert_eq!(attacker_cost, min + fund_fee);

        // On a bundle road the failing buy is not included.
        let bundle = victim_buy(&mut w.clone(), &v);
        assert!(!bundle.filled);
        // Sent as an ordinary transaction it lands as failed: only its fee moves.
        let before = ds::BuyState::of(&w.svm, &market, &d);
        let pool_before = w.reserves();
        let res = ds::buy(&mut w.svm, &market, &d);
        assert_code(&res, 0); // system program: the account already exists
        let fee = res.as_ref().unwrap_err().meta.fee;
        assert_eq!(ds::BuyState::of(&w.svm, &market, &d), before.user_paid(fee), "nothing but the fee moved");
        assert_eq!(w.reserves(), pool_before);

        // The lamports sit at an address derived from the user's key: the user
        // takes them with transfer_with_seed, and the same order then fills.
        let u0 = w.lamports(&user);
        let take = system_instruction::transfer_with_seed(&temp, &user, ds::wsol_seed(&v.ref_key.pubkey()), &TOKEN, &user, min);
        let take_fee = assert_ok(&ds::send(&mut w.svm, &[take], &v.user, &[])).fee;
        assert_eq!(w.lamports(&user), u0 + min - take_fee);
        assert!(!ds::exists(&w.svm, &temp));
        let later = victim_buy(&mut w, &v);
        assert!(later.filled, "the same order fills once the address is empty");
        assert_safe(&v, &later);

        rep.emit(json!({
            "venue": w.venue_name(),
            "fixture": site.name,
            "size": size,
            "amount_lamports": amount,
            "variant": "the attacker funds the order's temporary wrapped-SOL address before the buy",
            "rent_exempt_min_0_bytes": min,
            "attacker_cost_lamports": attacker_cost,
            "attacker_signature_fee_lamports": fund_fee,
            "victim_buy_on_bundle_road": {"filled": bundle.filled, "error": bundle.err},
            "victim_buy_as_plain_transaction": {"error": "system program custom error 0 (account already in use)", "victim_paid_lamports": fee, "anything_else_moved": false},
            "victim_recovers_lamports_with_transfer_with_seed": min,
            "victim_recovery_fee_lamports": take_fee,
            "same_order_fills_after_recovery": later.filled,
            "tokens_after_recovery": later.tokens,
            "tokens_no_attack": base.tokens,
            "curve_path": "no temporary account: not applicable",
        }));
    }
}
