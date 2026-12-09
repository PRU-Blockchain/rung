use anchor_lang::prelude::*;

/// Seed of the per-user order account.
#[constant]
pub const ORDER_SEED: &[u8] = b"order";

/// Seed of the per-user vault: a system-owned account with no data that holds
/// the SOL of the open order and that the program signs for.
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";

/// An order has between 1 and 5 rungs.
pub const MAX_RUNGS: usize = 5;

/// 100% in basis points.
pub const BPS_DENOMINATOR: u64 = 10_000;

/// The highest cap an order may set: 30%, the cap of Launch mode. The cap is
/// also the most a sandwich around the buy can take, so it is kept low.
pub const MAX_CAP_BPS: u16 = 3_000;

/// The quote with fees that the client supplies may be at most this far below
/// its fee-free quote: 10%. (Pump's fee was 1.25% in November 2026.) Without
/// this band a faulty client could sign away the protection unnoticed.
pub const MAX_VENUE_FEE_BPS: u64 = 1_000;

/// Most SOL the buy may take from the vault on top of the order amount: the
/// rent of the buyer's volume account that pump creates on a first buy, with
/// some room. Checked after the buy, whatever the called program did.
pub const MAX_BUY_RENT_LAMPORTS: u64 = 2_500_000;

/// Most SOL one order may spend: 0.5 SOL. The program is unaudited; large
/// amounts must not sit in it. Raising this is a team decision.
pub const MAX_ORDER_LAMPORTS: u64 = 500_000_000;

/// Least SOL one order may spend: 0.001 SOL.
pub const MIN_ORDER_LAMPORTS: u64 = 1_000_000;

/// Most SOL the vault may hold on top of the order amount to pay the rent of
/// accounts the buy creates. Everything unspent goes back to the user.
pub const MAX_RENT_RESERVE_LAMPORTS: u64 = 10_000_000;

/// Most SOL an order may hand to the session key for transaction fees.
/// This is all a stolen session key can ever spend.
pub const MAX_FEE_BUDGET_LAMPORTS: u64 = 2_000_000;

/// Slots between two rungs becoming due.
pub const MIN_WINDOW_SLOTS: u64 = 1;
pub const MAX_WINDOW_SLOTS: u64 = 16;

/// How long an order may stay open, in slots (about 64 s at 214 ms per slot).
pub const MAX_LIFETIME_SLOTS: u64 = 300;

// --- Direct ladder: `record_reference`, `close_reference`, `buy_direct`. The
// user's own transaction buys; the program holds no funds and no approvals.

/// Seed of a reference record: `["ref", ref_key]`.
#[constant]
pub const REFERENCE_SEED: &[u8] = b"ref";

/// The level that cancels a direct buy. Final.
pub const LEVEL_CANCELLED: u8 = 255;

/// A direct buy may stay valid at most this many slots after it was signed
/// (about 64 s at 214 ms per slot).
pub const MAX_DIRECT_LIFETIME_SLOTS: u64 = 300;

/// A reference record may be closed this many slots after the later of its
/// slot and its last level change (`max(record.slot, record.level_slot)`).
///
/// Invariant: a record outlives every buy it can affect, and a level written
/// while a buy is valid outlives that buy. A record counts for a buy (gives
/// its reserves and level) only if it was written at or after the buy's
/// `sign_slot`, and the buy is valid until at most `sign_slot +
/// MAX_DIRECT_LIFETIME_SLOTS`. A level (a cancel included) written in a slot
/// `c` in which the buy is valid has `c >= sign_slot`. Either way the record
/// can first be closed at `max(record.slot, level_slot) +
/// REFERENCE_LIFETIME_SLOTS >= sign_slot + REFERENCE_LIFETIME_SLOTS >
/// sign_slot + MAX_DIRECT_LIFETIME_SLOTS`: after the buy has expired. This
/// also covers a cancel written on an OLDER record (a reused ref_key), whose
/// own slot is before `sign_slot`. Without this, closing the record (anyone
/// may) would turn a cancelled buy back into a fallback buy, and a record-set
/// limit back into the looser one against the seen price. The 32 extra slots
/// are a margin, not needed by the arithmetic.
pub const REFERENCE_LIFETIME_SLOTS: u64 = MAX_DIRECT_LIFETIME_SLOTS + 32;

const _: () = assert!(REFERENCE_LIFETIME_SLOTS > MAX_DIRECT_LIFETIME_SLOTS);

/// Highest cap and rung of a direct buy: 100%.
pub const MAX_DIRECT_BPS: u16 = 10_000;

/// The fee a direct buy pays, in basis points of the lamports it spent. The
/// signed arguments must carry exactly this rate.
pub const DIRECT_FEE_BPS: u16 = 0;

/// Bytes of the ref_key that make the seed (under the user, owner SPL Token)
/// of the temporary wrapped-SOL account a direct PumpSwap buy pays from: their
/// lowercase hex, 32 ASCII characters (`direct::direct_wsol_seed`). One address
/// per order: nobody can block a user's pool buys by funding one fixed address
/// in advance. The client creates the account before `buy_direct` and closes
/// it after, in the same transaction.
pub const DIRECT_WSOL_SEED_KEY_BYTES: usize = 16;

/// Where the direct fee goes. PROVISIONAL: the owner must confirm this
/// address before mainnet. With `DIRECT_FEE_BPS` at 0 no lamports move.
pub const FEE_RECIPIENT: Pubkey = pubkey!("9yWQH6bDLpwWNmD6UeQvWshfrRmufv8EHf6zWety9dCL");
