//! The faucet of TEST USDC. Compiled only with `devnet-grifo`; a mainnet build does not have it.

use anchor_lang::prelude::*;
use anchor_spl::{
    token::{Mint, Token, TokenAccount},
    token_interface::{mint_to_checked, MintToChecked},
};

use crate::{errors::CanjeError, price::USDC_DECIMALS};

#[constant]
pub const GRIFO_SEED: &[u8] = b"grifo";
/// 150 test USDC: ten pulls at 15.
#[constant]
pub const GRIFO_AMOUNT: u64 = 150_000_000;
#[constant]
pub const GRIFO_COOLDOWN_SECS: i64 = 8 * 3_600;

/// When a wallet last used the faucet of a mint: `["grifo", mint, player]`.
#[account]
#[derive(InitSpace)]
pub struct GrifoUso {
    pub last_at: i64,
}

#[derive(Accounts)]
pub struct Grifo<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    /// CHECK: the faucet's PDA, mint authority of the test USDC.
    #[account(seeds = [GRIFO_SEED], bump)]
    pub grifo: UncheckedAccount<'info>,
    /// Classic SPL Token: the gacha takes no other.
    #[account(mut, mint::authority = grifo, mint::decimals = USDC_DECIMALS)]
    pub mint: Box<Account<'info, Mint>>,
    /// Reuse is the point: an existing record only ever adds the cooldown check.
    #[account(
        init_if_needed, payer = player, space = 8 + GrifoUso::INIT_SPACE,
        seeds = [GRIFO_SEED, mint.key().as_ref(), player.key().as_ref()], bump
    )]
    pub uso: Box<Account<'info, GrifoUso>>,
    #[account(mut, token::mint = mint, token::authority = player)]
    pub destination: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn grifo(ctx: Context<Grifo>) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    require!(a.uso.last_at == 0 || now.saturating_sub(a.uso.last_at) >= GRIFO_COOLDOWN_SECS, CanjeError::FaucetCooldown);
    a.uso.last_at = now;
    let accounts = MintToChecked {
        mint: a.mint.to_account_info(),
        to: a.destination.to_account_info(),
        authority: a.grifo.to_account_info(),
    };
    let seeds: &[&[u8]] = &[GRIFO_SEED, &[ctx.bumps.grifo]];
    mint_to_checked(CpiContext::new_with_signer(a.token_program.key(), accounts, &[seeds]), GRIFO_AMOUNT, USDC_DECIMALS)
}
