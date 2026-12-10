//! Loads the mainnet fixtures of `real_pump.rs` and `real_pumpswap.rs` (the
//! real pump.fun and PumpSwap executables and a snapshot of one curve or
//! pool) into a fresh LiteSVM with Rung. Same steps as those files' loaders,
//! kept here so the classic test files stay untouched. `None` (with a notice)
//! when the git-ignored fixtures are missing.
#![allow(dead_code)]

use std::path::PathBuf;

use anchor_lang::{
    prelude::Pubkey,
    pubkey,
    solana_program::clock::Clock,
};
use solana_rent::Rent;
use base64::Engine;
use litesvm::LiteSVM;
use solana_account::Account;

use crate::common::{amm::*, *};
use super::Market;

const NATIVE_LOADER: Pubkey = pubkey!("NativeLoader1111111111111111111111111111111");
const SYSVAR_OWNER: Pubkey = pubkey!("Sysvar1111111111111111111111111111111111111");
const PUMP_FEES_ID: Pubkey = pubkey!("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
const SLOTS_PER_EPOCH: u64 = 432_000;

pub fn fixture_dir(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

fn b64(s: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(s).expect("base64")
}
fn pk(s: &str) -> Pubkey {
    s.parse().expect("pubkey")
}
fn u64_at(d: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}
fn elf_len(bytes: &[u8]) -> usize {
    let shoff = u64_at(bytes, 0x28) as usize;
    let shentsize = u16::from_le_bytes([bytes[0x3a], bytes[0x3b]]) as usize;
    let shnum = u16::from_le_bytes([bytes[0x3c], bytes[0x3d]]) as usize;
    (shoff + shentsize * shnum).min(bytes.len())
}
fn add_program(svm: &mut LiteSVM, id: Pubkey, bytes: &[u8]) {
    if svm.add_program(id, bytes).is_err() {
        svm.add_program(id, &bytes[..elf_len(bytes)]).expect("program loads");
    }
}

/// The snapshot's accounts as JSON, or `None` when the fixture is missing.
pub fn fixture_json(name: &str) -> Option<serde_json::Value> {
    let path = fixture_dir(name).join("accounts.json");
    if !path.exists() {
        eprintln!("fixtures missing: {} not found; skipping", path.display());
        return None;
    }
    Some(serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap())
}

/// The account `address` as it is in the snapshot.
pub fn fixture_account(json: &serde_json::Value, address: &Pubkey) -> Option<Account> {
    json["accounts"].as_array().unwrap().iter().find(|a| a["address"] == address.to_string() && a["exists"] == true).map(|a| Account {
        lamports: a["lamports"].as_u64().unwrap(),
        data: b64(a["data"].as_str().unwrap()),
        owner: pk(a["owner"].as_str().unwrap()),
        executable: a["executable"] == true,
        rent_epoch: 0,
    })
}

pub struct RealEnv {
    pub svm: LiteSVM,
    pub market: Market,
}

/// `"pump"` (bonding curve) or `"pumpswap"` (pool).
pub fn load(name: &str) -> Option<RealEnv> {
    let dir = fixture_dir(name);
    let so = if name == "pump" { "pump.so" } else { "pump_amm.so" };
    if !dir.join(so).exists() {
        eprintln!("fixtures missing: {} not found; skipping", dir.join(so).display());
        return None;
    }
    let json = fixture_json(name)?;
    let slot = json["accounts_slot"].as_u64().unwrap();
    let block_time = json["block_time"].as_i64().unwrap_or_else(|| json["source"]["block_time"].as_i64().unwrap());
    let buy: Vec<Pubkey> = json["buy_accounts"].as_array().unwrap().iter().map(|a| pk(a["address"].as_str().unwrap())).collect();
    assert_eq!(buy.len(), 17);

    let mut svm = LiteSVM::new().with_log_bytes_limit(None);
    for a in json["accounts"].as_array().unwrap() {
        if a["address"] == "SysvarRent111111111111111111111111111111111" && a["exists"] == true {
            let d = b64(a["data"].as_str().unwrap());
            #[allow(deprecated)]
            let rent = Rent {
                lamports_per_byte: u64_at(&d, 0),
                exemption_threshold: d[8..16].try_into().unwrap(),
                burn_percent: d[16],
            };
            svm.set_sysvar(&rent);
        }
    }
    svm.warp_to_slot(slot);
    let epoch = slot / SLOTS_PER_EPOCH;
    svm.set_sysvar(&Clock { slot, epoch_start_timestamp: block_time, epoch, leader_schedule_epoch: epoch + 1, unix_timestamp: block_time });

    let rung_so = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/rung.so");
    svm.add_program_from_file(rung::ID, &rung_so).unwrap();
    let bytes = std::fs::read(dir.join(so)).unwrap();
    add_program(&mut svm, if name == "pump" { PUMP } else { PUMP_SWAP }, &bytes);
    let fees = dir.join("pump_fees.so");
    if fees.exists() {
        add_program(&mut svm, PUMP_FEES_ID, &std::fs::read(&fees).unwrap());
    }
    for a in json["accounts"].as_array().unwrap() {
        if a["exists"] != true || a["executable"] == true {
            continue;
        }
        let owner = pk(a["owner"].as_str().unwrap());
        if owner == NATIVE_LOADER || owner == SYSVAR_OWNER {
            continue;
        }
        svm.set_account(
            pk(a["address"].as_str().unwrap()),
            Account {
                lamports: a["lamports"].as_u64().unwrap(),
                data: b64(a["data"].as_str().unwrap()),
                owner,
                executable: false,
                rent_epoch: a["rent_epoch"].as_str().and_then(|s| s.parse().ok()).unwrap_or(u64::MAX),
            },
        )
        .unwrap();
    }

    let market = if name == "pump" {
        assert_eq!(buy[5], curve_pda(&buy[1]));
        Market::Curve { mint: buy[1], token_program: buy[3], buyback: buy[13] }
    } else {
        let mint = buy[3];
        assert_eq!(buy[0], canonical_pool(&mint));
        Market::Pool {
            mint,
            token_program: buy[9],
            pool: AmmPool { address: buy[0], base_token_account: buy[7], quote_token_account: buy[8] },
            buyback_wsol: buy[14],
        }
    };
    Some(RealEnv { svm, market })
}
