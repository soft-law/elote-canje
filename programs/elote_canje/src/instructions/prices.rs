use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::{
    errors::CanjeError,
    mint,
    price::{within_band, within_bps, BAND_PERIOD_SECS},
    state::*,
};

/// How far ahead of the chain's clock the source's may run.
const MAX_CLOCK_SKEW_SECS: i64 = 60;

#[derive(Accounts)]
pub struct ConfigurarActivo<'info> {
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, has_one = mesa)]
    pub activo: Box<Account<'info, Activo>>,
}

/// Replaces an asset's limits and drops its price, so the next post is held to the bounds and not to
/// the band around an old price.
pub fn configurar_activo(ctx: Context<ConfigurarActivo>, limits: Limits) -> Result<()> {
    limits.validate()?;
    let activo = &mut ctx.accounts.activo;
    activo.limits = limits;
    activo.price.price = 0;
    Ok(())
}

#[derive(Accounts)]
pub struct PostPrice<'info> {
    pub feeder: Signer<'info>,
    #[account(has_one = feeder @ CanjeError::NotFeeder)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, has_one = mesa, has_one = mint)]
    pub activo: Box<Account<'info, Activo>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
}

pub fn post_price(ctx: Context<PostPrice>, mut price: Price) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let activo = &mut ctx.accounts.activo;
    let (limits, last) = (activo.limits, activo.price);
    require!((limits.min_price..=limits.max_price).contains(&price.price), CanjeError::PriceOutOfBounds);
    let anchor_age = now.saturating_sub(activo.anchor_at);
    require!(
        last.price == 0 || within_band(activo.anchor_price, price.price, limits.max_jump_bps, anchor_age),
        CanjeError::PriceJump
    );
    require!(price.observed_at <= now.saturating_add(MAX_CLOCK_SKEW_SECS), CanjeError::PriceTime);
    price.observed_at = price.observed_at.min(now);
    require!(price.observed_at > last.observed_at && price.is_fresh(&limits, now), CanjeError::PriceTime);
    require!(
        price.multiplier_bits == mint::multiplier_bits(&ctx.accounts.mint.to_account_info(), now)?,
        CanjeError::MultiplierMismatch
    );
    if last.price == 0 || anchor_age >= BAND_PERIOD_SECS {
        activo.anchor_price = price.price;
        activo.anchor_at = now;
    }
    activo.price = price;
    emit!(PricePosted { activo: activo.key(), mint: activo.mint, price });
    Ok(())
}

impl Price {
    fn is_fresh(&self, limits: &Limits, now: i64) -> bool {
        now.saturating_sub(self.observed_at) <= i64::from(limits.max_age_secs)
    }
}

impl Activo {
    /// The posted price, if `cambiar` may use it now.
    pub fn usable_price(&self, mint: &AccountInfo, now: i64) -> Result<u64> {
        let (p, l) = (&self.price, &self.limits);
        require!(l.active, CanjeError::AssetInactive);
        require!(p.price > 0 && p.is_fresh(l, now), CanjeError::StalePrice);
        require!(p.multiplier_bits == mint::multiplier_bits(mint, now)?, CanjeError::MultiplierMismatch);
        require!(p.liquidity_usd >= l.min_liquidity_usd, CanjeError::LowLiquidity);
        require!(
            l.max_premium_bps == 0 || within_bps(p.reference, p.price, l.max_premium_bps.into()),
            CanjeError::PremiumTooHigh
        );
        Ok(p.price)
    }
}
