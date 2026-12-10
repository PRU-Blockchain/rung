use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::invoke,
    },
    system_program::{self, Transfer},
};
use anchor_spl::{
    associated_token::{self, get_associated_token_address_with_program_id, AssociatedToken, Create},
    token_interface::{Mint, TokenInterface},
};

use crate::{
    constants::*,
    direct::{check_direct_args, check_seen_quote, direct_fee, direct_min_tokens, direct_temp_wsol, read_reference, Reference},
    error::RungError,
    events::DirectFilled,
    instructions::open_order::{curve_start_reserves, pool_start_reserves},
    pump_swap::{
        check_pool_buy_accounts, BUY_EXACT_QUOTE_IN_V2_DISCRIMINATOR, POOL_BUY_USER,
        POOL_BUY_USER_QUOTE_TOKEN_ACCOUNT, PUMP_SWAP_PROGRAM_ID,
    },
    state::{DirectBuyArgs, ReferenceRecord, Venue},
    venue::{
        check_curve_buy_accounts, CurveReserves, BUY_EXACT_QUOTE_IN_V3_DISCRIMINATOR, CURVE_BUY_USER,
        CURVE_BUY_USER_VOLUME_ACCUMULATOR, PUMP_PROGRAM_ID,
    },
};

// ---------------------------------------------------------------------------
// record_reference
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct RecordReference<'info> {
    /// One-time key generated in the app. Authorises; pays nothing.
    pub ref_key: Signer<'info>,

    /// Pays the fee and the record's rent; gets the rent back on close.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// One record per ref_key: `init` fails if it exists.
    #[account(
        init,
        payer = payer,
        space = 8 + ReferenceRecord::INIT_SPACE,
        seeds = [REFERENCE_SEED, ref_key.key().as_ref()],
        bump
    )]
    pub reference: Account<'info, ReferenceRecord>,

    pub mint: InterfaceAccount<'info, Mint>,

    /// CHECK: the venue's price account: the bonding curve of `mint`, or its
    /// canonical PumpSwap pool; verified as `open_order` verifies it.
    pub venue_state: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
    // Remaining accounts, PumpSwap only: the pool's base and quote token
    // accounts, in that order (as for `open_order`).
}

pub fn handle_record_reference(ctx: Context<RecordReference>, venue: Venue, initial_level: u8) -> Result<()> {
    require!(initial_level == 0 || initial_level == LEVEL_CANCELLED, RungError::InvalidLevel);
    // The same reads and checks as `open_order`'s start reference.
    let mint = ctx.accounts.mint.key();
    let reserves = match venue {
        Venue::Curve => curve_start_reserves(&ctx.accounts.venue_state, &mint)?,
        Venue::PumpSwap => pool_start_reserves(
            &ctx.accounts.venue_state,
            ctx.remaining_accounts,
            &mint,
            ctx.accounts.mint.to_account_info().owner,
        )?,
    };
    let slot = Clock::get()?.slot;
    let record = &mut ctx.accounts.reference;
    record.mint = mint;
    record.venue = venue;
    record.quote_reserve = reserves.virtual_quote_reserves;
    record.base_reserve = reserves.virtual_token_reserves;
    record.slot = slot;
    record.level = initial_level;
    record.level_slot = slot;
    record.payer = ctx.accounts.payer.key();
    record.bump = ctx.bumps.reference;
    Ok(())
}

// ---------------------------------------------------------------------------
// set_level
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct SetLevel<'info> {
    /// The record's one-time key. Only it can raise the level.
    pub ref_key: Signer<'info>,

    /// Pays the fee only.
    pub payer: Signer<'info>,

    #[account(mut, seeds = [REFERENCE_SEED, ref_key.key().as_ref()], bump = reference.bump)]
    pub reference: Account<'info, ReferenceRecord>,
}

pub fn handle_set_level(ctx: Context<SetLevel>, new_level: u8) -> Result<()> {
    let record = &mut ctx.accounts.reference;
    require!(
        matches!(new_level, 1 | 2 | LEVEL_CANCELLED) && new_level > record.level,
        RungError::InvalidLevel
    );
    record.level = new_level;
    record.level_slot = Clock::get()?.slot;
    Ok(())
}

// ---------------------------------------------------------------------------
// close_reference
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct CloseReference<'info> {
    /// Closed here; its rent goes to the payer written in it, and to no one else.
    #[account(mut, close = payer, has_one = payer @ RungError::AccountMismatch)]
    pub reference: Account<'info, ReferenceRecord>,

    /// CHECK: the record's payer (`has_one`); only receives lamports.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

pub fn handle_close_reference(ctx: Context<CloseReference>) -> Result<()> {
    // Not before every buy this record can affect has expired, counted from
    // the later of its slot and its last level change (a cancel written on an
    // older record of a reused ref_key included): see
    // `REFERENCE_LIFETIME_SLOTS` (constants.rs).
    let record = &ctx.accounts.reference;
    let opens = record
        .slot
        .max(record.level_slot)
        .checked_add(REFERENCE_LIFETIME_SLOTS)
        .ok_or(RungError::MathOverflow)?;
    require!(Clock::get()?.slot >= opens, RungError::ReferenceNotExpired);
    // `close = payer` returns the rent to the stored payer.
    Ok(())
}

// ---------------------------------------------------------------------------
// buy_direct
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct BuyDirect<'info> {
    /// The buyer and fee payer. Signs the buy itself.
    #[account(mut)]
    pub user: Signer<'info>,

    pub mint: InterfaceAccount<'info, Mint>,

    /// CHECK: the user's associated token account for `mint`; created if
    /// missing (paid by the user); address verified in the handler.
    #[account(mut)]
    pub user_token_account: UncheckedAccount<'info>,

    /// CHECK: the reference record of `args.ref_key`, or anything else (then
    /// the buy falls back to rung 0 against the seen price). Read only, never
    /// trusted: see `direct::read_reference`.
    pub reference: UncheckedAccount<'info>,

    /// CHECK: the program's fee recipient, fixed by address. Read-only while
    /// the rate is 0, so that buys do not write-lock one shared account.
    #[account(address = FEE_RECIPIENT @ RungError::WrongFeeRecipient)]
    pub fee_recipient: UncheckedAccount<'info>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    // Remaining accounts: the venue's buy instruction accounts, in its order,
    // with the user as the buyer.
}

pub fn handle_buy_direct<'info>(ctx: Context<'info, BuyDirect<'info>>, args: DirectBuyArgs) -> Result<()> {
    // --- The rules on the signed arguments. ---
    let slot = Clock::get()?.slot;
    check_direct_args(&args, slot)?;
    check_seen_quote(&args)?;

    // --- The reference: a fresh record of the ref_key gives the reserves and
    // the rung (its level); none gives rung 0 against the seen reserves; a
    // cancelled one fails the buy. ---
    let user = ctx.accounts.user.key();
    let mint = ctx.accounts.mint.key();
    let reference_info = ctx.accounts.reference.to_account_info();
    let reference = read_reference(
        reference_info.owner,
        reference_info.key,
        &reference_info.try_borrow_data()?,
        &crate::ID,
        &args.ref_key,
        &mint,
        args.venue,
        args.sign_slot,
        slot,
    );
    let (reference_reserves, rung_index, reference_slot) = match reference {
        Reference::Cancelled => return err!(RungError::OrderCancelled),
        Reference::Fallback => (
            CurveReserves {
                virtual_quote_reserves: args.seen_quote_reserve,
                virtual_token_reserves: args.seen_base_reserve,
                complete: false,
            },
            0u8,
            0u64,
        ),
        Reference::Use { reserves, slot, level } => (reserves, level, slot),
    };
    let min_tokens_out = direct_min_tokens(&args, &reference_reserves, rung_index)?;

    // --- The accounts the tokens and the SOL pass through: the classic checks
    // with the user as the buyer. ---
    let token_program = ctx.accounts.token_program.key();
    let user_token_account = ctx.accounts.user_token_account.key();
    require_keys_eq!(
        user_token_account,
        get_associated_token_address_with_program_id(&user, &mint, &token_program),
        RungError::AccountMismatch
    );
    let buy_accounts = ctx.remaining_accounts;
    match args.venue {
        Venue::Curve => check_curve_buy_accounts(buy_accounts, &mint, &token_program, &user, &user_token_account)?,
        Venue::PumpSwap => check_pool_buy_accounts(
            buy_accounts,
            &mint,
            &token_program,
            &user,
            &user_token_account,
            // The order's own temporary wrapped-SOL account (one per ref_key).
            &direct_temp_wsol(&user, &args.ref_key)?,
        )?,
    }

    // --- The user's token account, paid by the user if missing. ---
    associated_token::create_idempotent(CpiContext::new(
        ctx.accounts.associated_token_program.key(),
        Create {
            payer: ctx.accounts.user.to_account_info(),
            associated_token: ctx.accounts.user_token_account.to_account_info(),
            authority: ctx.accounts.user.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        },
    ))?;

    // --- The buy, signed by the user. If the price is outside
    // `min_tokens_out`, the venue fails the whole transaction. Afterwards the
    // program measures what arrived and what left, around the venue's buy only
    // (the user's token account rent above is outside that allowance). ---
    let amount = args.amount;
    let user_info = ctx.accounts.user.to_account_info();
    let tokens_before = token_amount(&ctx.accounts.user_token_account)?;
    let lamports_spent = match args.venue {
        Venue::Curve => {
            let accumulator = &buy_accounts[CURVE_BUY_USER_VOLUME_ACCUMULATOR];
            let user_before = user_info.lamports();
            let accumulator_before = accumulator.lamports();
            invoke_buy(
                PUMP_PROGRAM_ID,
                &BUY_EXACT_QUOTE_IN_V3_DISCRIMINATOR,
                buy_accounts,
                CURVE_BUY_USER,
                amount,
                min_tokens_out,
                true,
            )?;
            let lamports_taken = user_before.saturating_sub(user_info.lamports());
            require!(
                lamports_taken <= amount.saturating_add(MAX_BUY_RENT_LAMPORTS),
                RungError::BuyTookTooMuchSol
            );
            let accumulator_rent = accumulator.lamports().saturating_sub(accumulator_before);
            lamports_taken.saturating_sub(accumulator_rent)
        }
        Venue::PumpSwap => {
            let wsol_account = &buy_accounts[POOL_BUY_USER_QUOTE_TOKEN_ACCOUNT];
            let wsol_before = token_amount(wsol_account)?;
            let user_before = user_info.lamports();
            invoke_buy(
                PUMP_SWAP_PROGRAM_ID,
                &BUY_EXACT_QUOTE_IN_V2_DISCRIMINATOR,
                buy_accounts,
                POOL_BUY_USER,
                amount,
                min_tokens_out,
                false,
            )?;
            let wsol_spent = wsol_before.saturating_sub(token_amount(wsol_account)?);
            let lamports_taken = user_before.saturating_sub(user_info.lamports());
            require!(
                wsol_spent <= amount && lamports_taken <= MAX_BUY_RENT_LAMPORTS,
                RungError::BuyTookTooMuchSol
            );
            wsol_spent
        }
    };
    let tokens_bought = token_amount(&ctx.accounts.user_token_account)?.saturating_sub(tokens_before);
    require!(tokens_bought >= min_tokens_out, RungError::BoughtLessThanMinimum);

    // --- The fee (rate 0: nothing moves). ---
    let fee_lamports = direct_fee(lamports_spent, args.fee_bps)?;
    if fee_lamports > 0 {
        system_program::transfer(
            CpiContext::new(
                system_program::ID,
                Transfer {
                    from: user_info.clone(),
                    to: ctx.accounts.fee_recipient.to_account_info(),
                },
            ),
            fee_lamports,
        )?;
    }

    emit!(DirectFilled {
        user,
        mint,
        venue: args.venue,
        amount,
        tokens_bought,
        lamports_spent,
        rung_index,
        rung_bps: args.rungs_bps[rung_index as usize],
        min_tokens_out,
        reference_slot,
        expected_tokens_seen: args.expected_tokens_seen,
        cap_bps: args.cap_bps,
        fee_lamports,
        slot,
    });
    Ok(())
}

/// Calls the venue's buy (`buy_exact_quote_in_v3` on pump, `_v2` on
/// PumpSwap): spend `lamports`, receive at least `min_tokens_out`. The buyer is
/// the user, who signed the transaction; no account gets signer rights from
/// the program.
fn invoke_buy(
    program_id: Pubkey,
    discriminator: &[u8; 8],
    accounts: &[AccountInfo],
    buyer_index: usize,
    lamports: u64,
    min_tokens_out: u64,
    partial_fill_flag: bool,
) -> Result<()> {
    let metas = accounts
        .iter()
        .enumerate()
        .map(|(index, account)| AccountMeta {
            pubkey: account.key(),
            is_signer: index == buyer_index,
            is_writable: account.is_writable,
        })
        .collect();
    let mut data = Vec::with_capacity(8 + 8 + 8 + 1);
    data.extend_from_slice(discriminator);
    data.extend_from_slice(&lamports.to_le_bytes());
    data.extend_from_slice(&min_tokens_out.to_le_bytes());
    if partial_fill_flag {
        // pump's `partial_fill: OptionBool` = false.
        data.push(0);
    }
    invoke(&Instruction { program_id, accounts: metas, data }, accounts)?;
    Ok(())
}

/// Reads the balance of a token account: bytes 64..72 in both token programs.
fn token_amount(token_account: &AccountInfo) -> Result<u64> {
    let data = token_account.try_borrow_data()?;
    require!(data.len() >= 72, RungError::AccountMismatch);
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[64..72]);
    Ok(u64::from_le_bytes(bytes))
}
