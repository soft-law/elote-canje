//! The three exits of a voucher. Each one burns the voucher, writes its receipt and pays, or does
//! nothing at all: a refused transfer (a paused mint, a frozen account) leaves the voucher intact.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

use crate::{
    core_asset::{self, MPL_CORE_ID},
    errors::CanjeError,
    gacha::{self, Voucher},
    price::{tokens_out, usdc_out},
    state::*,
};

impl Activo {
    /// What the vault holds above the reserve. Donations only ever add to it.
    pub fn free(&self, vault: &TokenAccount) -> u64 {
        vault.amount.saturating_sub(self.reserved)
    }

    /// After a transfer out: the vault still covers the reserve.
    pub fn require_backed(&self, vault: &mut InterfaceAccount<TokenAccount>) -> Result<()> {
        vault.reload()?;
        require!(vault.amount >= self.reserved, CanjeError::ReserveShort);
        Ok(())
    }

    fn release(&mut self, amount: u64) -> Result<()> {
        self.reserved = self.reserved.checked_sub(amount).ok_or(CanjeError::MathOverflow)?;
        Ok(())
    }
}

/// A transfer out of a vault, signed by the desk. `transfer_checked`: a pausable mint accepts no other.
pub fn pay<'info>(
    mesa: &Account<'info, Mesa>,
    vault: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    destination: &InterfaceAccount<'info, TokenAccount>,
    token_program: &Interface<'info, TokenInterface>,
    amount: u64,
) -> Result<()> {
    let accounts = TransferChecked {
        from: vault.to_account_info(),
        mint: mint.to_account_info(),
        to: destination.to_account_info(),
        authority: mesa.to_account_info(),
    };
    let seeds: &[&[u8]] = &[MESA_SEED, mesa.machine.as_ref(), &[mesa.bump]];
    token_interface::transfer_checked(CpiContext::new_with_signer(token_program.key(), accounts, &[seeds]), amount, mint.decimals)
}

/// `cobrar` and `vender`.
#[derive(Accounts)]
pub struct Salida<'info> {
    /// The voucher's current owner, who need not be the player who won it.
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = collection)]
    pub mesa: Box<Account<'info, Mesa>>,
    /// CHECK: owner, discriminator, length and machine in `gacha::read_voucher`.
    pub pull: UncheckedAccount<'info>,
    /// CHECK: address in `gacha::read_voucher`, owner in `core_asset::require_owner`.
    #[account(mut)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: the machine's collection, as stored in the desk.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,
    #[account(init, payer = owner, space = 8 + Recibo::INIT_SPACE, seeds = [RECIBO_SEED, asset.key().as_ref()], bump)]
    pub recibo: Box<Account<'info, Recibo>>,
    #[account(mut, has_one = mesa, has_one = mint, has_one = vault)]
    pub activo: Box<Account<'info, Activo>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: by address.
    #[account(address = MPL_CORE_ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Cambiar<'info> {
    /// The voucher's current owner, who need not be the player who won it.
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = collection)]
    pub mesa: Box<Account<'info, Mesa>>,
    /// CHECK: owner, discriminator, length and machine in `gacha::read_voucher`.
    pub pull: UncheckedAccount<'info>,
    /// CHECK: address in `gacha::read_voucher`, owner in `core_asset::require_owner`.
    #[account(mut)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: the machine's collection, as stored in the desk.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,
    #[account(init, payer = owner, space = 8 + Recibo::INIT_SPACE, seeds = [RECIBO_SEED, asset.key().as_ref()], bump)]
    pub recibo: Box<Account<'info, Recibo>>,
    /// The token the owner asks for.
    #[account(has_one = mesa, has_one = mint, has_one = vault, constraint = activo.mint != mesa.usdc_mint @ CanjeError::WrongMint)]
    pub activo: Box<Account<'info, Activo>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    /// USDC, where the voucher's `vender` reserve is released.
    #[account(mut, has_one = mesa, constraint = usdc_activo.mint == mesa.usdc_mint @ CanjeError::WrongMint)]
    pub usdc_activo: Box<Account<'info, Activo>>,
    /// CHECK: by address.
    #[account(address = MPL_CORE_ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

/// The checks every exit shares. Returns the voucher and what its tier is worth.
fn check(mesa: &Mesa, pull: &AccountInfo, asset: &AccountInfo, owner: &Pubkey, index: u8) -> Result<(Voucher, TierKind)> {
    require!(mesa.armed, CanjeError::NotArmed);
    let voucher = gacha::read_voucher(pull, &mesa.machine, asset.key, index)?;
    core_asset::require_owner(asset, owner)?;
    require!(voucher.tier < mesa.tier_count, CanjeError::InvalidTier);
    let kind = mesa.tiers[usize::from(voucher.tier)].kind;
    Ok((voucher, kind))
}

/// Counts the voucher as settled, fills its receipt and burns it.
#[allow(clippy::too_many_arguments)]
fn settle<'info>(
    mesa: &mut Account<'info, Mesa>,
    recibo: &mut Account<'info, Recibo>,
    recibo_bump: u8,
    owner: &Signer<'info>,
    asset: &AccountInfo<'info>,
    collection: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    tier: u8,
    exit: Exit,
    mint: Pubkey,
    amount: u64,
) -> Result<()> {
    let mesa_key = mesa.key();
    let t = &mut mesa.tiers[usize::from(tier)];
    require!(t.settled < t.cap, CanjeError::TierSettled);
    t.settled += 1;
    recibo.set_inner(Recibo {
        mesa: mesa_key,
        asset: asset.key(),
        owner: owner.key(),
        mint,
        amount,
        settled_at: Clock::get()?.unix_timestamp,
        tier,
        exit,
        bump: recibo_bump,
    });
    emit!(Settled { mesa: mesa_key, asset: asset.key(), owner: owner.key(), tier, exit, mint, amount });
    core_asset::burn(asset, collection, &owner.to_account_info(), system_program)
}

/// `cobrar` and `vender` after their own checks: pays out of the voucher's own reserve.
fn pay_reserved(a: &mut Salida, recibo_bump: u8, tier: u8, exit: Exit, amount: u64) -> Result<()> {
    a.activo.release(amount)?;
    settle(
        &mut a.mesa,
        &mut a.recibo,
        recibo_bump,
        &a.owner,
        &a.asset,
        &a.collection,
        &a.system_program,
        tier,
        exit,
        a.activo.mint,
        amount,
    )?;
    pay(&a.mesa, &a.vault, &a.mint, &a.destination, &a.token_program, amount)
}

/// A token voucher for its tokens. No expiry, and neither the pause nor an asset's switch stops it.
/// It does not check the reserve left behind: if an issuer took tokens from the vault, that would
/// work as a pause.
pub fn cobrar(ctx: Context<Salida>, index: u8) -> Result<()> {
    let a = ctx.accounts;
    let (voucher, kind) = check(&a.mesa, &a.pull, &a.asset, a.owner.key, index)?;
    let TierKind::Fungible { mint, amount } = kind else { return err!(CanjeError::WrongKind) };
    require_keys_eq!(a.activo.mint, mint, CanjeError::WrongMint);
    pay_reserved(a, ctx.bumps.recibo, voucher.tier, Exit::Cobrar, amount)
}

/// A product voucher for USDC, while its window is open.
/// The pause does not stop it: the amount is reserved and frozen, and a pause could run the window out.
pub fn vender(ctx: Context<Salida>, index: u8, min_out: u64) -> Result<()> {
    let a = ctx.accounts;
    let (voucher, kind) = check(&a.mesa, &a.pull, &a.asset, a.owner.key, index)?;
    let TierKind::Physical { value } = kind else { return err!(CanjeError::WrongKind) };
    require_keys_eq!(a.activo.mint, a.mesa.usdc_mint, CanjeError::WrongMint);
    let closes = voucher.fulfilled_at.saturating_add(i64::from(a.mesa.terms.window_secs));
    require!(Clock::get()?.unix_timestamp <= closes, CanjeError::WindowClosed);
    let amount = usdc_out(value, a.mesa.terms.vender_bps).ok_or(CanjeError::MathOverflow)?;
    require!(amount > 0, CanjeError::ZeroAmount);
    require!(amount >= min_out, CanjeError::BelowMinOut);
    pay_reserved(a, ctx.bumps.recibo, voucher.tier, Exit::Vender, amount)?;
    a.activo.require_backed(&mut a.vault)
}

/// A product voucher for a token at the posted price, out of free inventory. While its sale window
/// is open, the USDC reserved for the voucher becomes free; after it, only `liberar` frees it, once.
pub fn cambiar(ctx: Context<Cambiar>, index: u8, min_out: u64) -> Result<()> {
    let a = ctx.accounts;
    let (voucher, kind) = check(&a.mesa, &a.pull, &a.asset, a.owner.key, index)?;
    require!(!a.mesa.paused, CanjeError::Paused);
    let TierKind::Physical { value } = kind else { return err!(CanjeError::WrongKind) };
    let terms = a.mesa.terms;
    let price = a.activo.usable_price(&a.mint.to_account_info(), Clock::get()?.unix_timestamp)?;
    let amount = tokens_out(value, terms.cambiar_bps, price, a.activo.expo, a.activo.decimals).ok_or(CanjeError::MathOverflow)?;
    require!(amount > 0, CanjeError::ZeroAmount);
    require!(amount >= min_out, CanjeError::BelowMinOut);
    require!(amount <= a.activo.free(&a.vault), CanjeError::NotEnoughFree);
    if Clock::get()?.unix_timestamp <= voucher.fulfilled_at.saturating_add(i64::from(terms.window_secs)) {
        a.usdc_activo.release(usdc_out(value, terms.vender_bps).ok_or(CanjeError::MathOverflow)?)?;
    }
    settle(
        &mut a.mesa,
        &mut a.recibo,
        ctx.bumps.recibo,
        &a.owner,
        &a.asset,
        &a.collection,
        &a.system_program,
        voucher.tier,
        Exit::Cambiar,
        a.activo.mint,
        amount,
    )?;
    pay(&a.mesa, &a.vault, &a.mint, &a.destination, &a.token_program, amount)?;
    a.activo.require_backed(&mut a.vault)
}
