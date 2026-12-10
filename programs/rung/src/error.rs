use anchor_lang::prelude::*;

#[error_code]
pub enum RungError {
    // --- open_order: input limits ---
    #[msg("An order needs between 1 and 5 rungs")]
    InvalidRungCount,
    #[msg("Rungs must be above zero and strictly increasing")]
    RungsNotIncreasing,
    #[msg("The last rung (the cap) is above the highest cap the program allows")]
    CapTooHigh,
    #[msg("Order amount is below the minimum")]
    AmountTooSmall,
    #[msg("Order amount is above the per-order limit")]
    AmountAboveLimit,
    #[msg("Rent reserve is above the limit")]
    RentReserveAboveLimit,
    #[msg("Fee budget for the session key is above the limit")]
    FeeBudgetAboveLimit,
    #[msg("Window between rungs is out of range")]
    InvalidWindow,
    #[msg("Order lifetime is out of range")]
    InvalidLifetime,
    #[msg("Expected token amount must be above zero")]
    InvalidExpectedTokens,
    #[msg("This user already has an open order")]
    OrderAlreadyOpen,

    // --- try_rung: the rules the session key cannot loosen ---
    #[msg("Only the session key of this order may try a rung")]
    WrongSessionKey,
    #[msg("Order is already filled: at most one buy per order")]
    OrderFilled,
    #[msg("Order is not open")]
    OrderNotOpen,
    #[msg("This rung is above the cap of the order")]
    RungAboveCap,
    #[msg("This rung is not due yet")]
    RungNotDue,
    #[msg("Order has expired")]
    OrderExpired,
    #[msg("The buy returned fewer tokens than the rung allows")]
    BoughtLessThanMinimum,

    // --- refund / cancel ---
    #[msg("Order has not expired yet: until then only the session key may refund it; the user can cancel")]
    OrderNotExpired,
    #[msg("Only the user of this order may cancel it")]
    WrongUser,

    // --- accounts ---
    #[msg("Account does not match the order")]
    AccountMismatch,
    #[msg("Buy program is not the expected pump program")]
    WrongBuyProgram,
    #[msg("Venue account could not be read")]
    InvalidVenueAccount,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("This kind of pool is not supported")]
    VenueNotSupported,
    #[msg("The bonding curve is complete; the token trades in a pool now")]
    CurveComplete,
    #[msg("The buy took more SOL from the vault than the order allows")]
    BuyTookTooMuchSol,
    #[msg("Fee budget would leave the new session key below rent exemption")]
    FeeBudgetBelowRent,

    // --- direct ladder (appended; the codes above do not move) ---
    #[msg("valid_until_slot must not be before sign_slot nor more than 300 slots after it")]
    DirectLifetimeTooLong,
    #[msg("sign_slot is in the future")]
    SignSlotInFuture,
    #[msg("The order was cancelled by its reference key")]
    OrderCancelled,
    #[msg("A level may only go up, to 1, 2 or 255; a record starts at 0 or 255")]
    InvalidLevel,
    #[msg("Cap and rungs must be 1..=10000 basis points and rungs non-decreasing")]
    InvalidRungBps,
    #[msg("Fee rate is not the program's direct fee rate")]
    WrongDirectFee,
    #[msg("The seen reserves give no tokens for the amount")]
    InvalidSeenReserves,
    #[msg("Reference record is not old enough to close")]
    ReferenceNotExpired,
    #[msg("Fee recipient is not the program's fee recipient")]
    WrongFeeRecipient,
}
