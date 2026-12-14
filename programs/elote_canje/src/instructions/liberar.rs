//! `liberar`: frees the reserve of a voucher that can no longer claim it. Anyone may send it.
//!
//! A voucher's reserve is freed exactly once: by `cobrar`, by `vender`, by a `cambiar` inside the
//! sale window, or here. `cambiar` does not see the marker, so after the window it frees nothing
//! and this is the only way.

use anchor_lang::prelude::*;

use crate::{core_asset, errors::CanjeError, gacha, price::usdc_out, state::*};

#[derive(Accounts)]
pub struct InitEra<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Era::INIT_SPACE, seeds = [ERA_SEED], bump)]
    pub era: Account<'info, Era>,
    pub system_program: Program<'info, System>,
}

/// Once, right after the build with `liberar` is deployed. Anyone: it only records the time.
pub fn init_era(ctx: Context<InitEra>) -> Result<()> {
    ctx.accounts.era.desde = Clock::get()?.unix_timestamp;
    Ok(())
}

#[derive(Accounts)]
pub struct Liberar<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(seeds = [ERA_SEED], bump)]
    pub era: Account<'info, Era>,
    /// CHECK: owner, discriminator, length and machine in `gacha::read_voucher`.
    pub pull: UncheckedAccount<'info>,
    /// CHECK: address in `gacha::read_voucher`; read only to see whether it was burned.
    pub asset: UncheckedAccount<'info>,
    /// CHECK: the voucher's receipt address; it holds a `Recibo` only if the desk settled it.
    #[account(seeds = [RECIBO_SEED, asset.key().as_ref()], bump)]
    pub recibo: UncheckedAccount<'info>,
    /// Never closed, so a voucher's reserve is freed here once, ever.
    #[account(init, payer = payer, space = 8 + Liberado::INIT_SPACE, seeds = [LIBERADO_SEED, asset.key().as_ref()], bump)]
    pub liberado: Account<'info, Liberado>,
    /// The asset the voucher's reserve is in: USDC for a product, the token for a token voucher.
    #[account(mut, has_one = mesa)]
    pub activo: Box<Account<'info, Activo>>,
    pub system_program: Program<'info, System>,
}

pub fn liberar(ctx: Context<Liberar>, index: u8) -> Result<()> {
    let a = ctx.accounts;
    require!(a.mesa.armed, CanjeError::NotArmed);
    let voucher = gacha::read_voucher(&a.pull, &a.mesa.machine, a.asset.key, index)?;
    require!(voucher.tier < a.mesa.tier_count, CanjeError::InvalidTier);
    let recibo = if *a.recibo.owner == crate::ID {
        Some(Recibo::try_deserialize(&mut &a.recibo.try_borrow_data()?[..])?)
    } else {
        None
    };
    // Burned with no receipt: redeemed at the gacha, or burned in Core directly. No exit can follow.
    let gone = recibo.is_none() && core_asset::is_burned(&a.asset);

    let (mint, amount) = match a.mesa.tiers[usize::from(voucher.tier)].kind {
        TierKind::Unset => return err!(CanjeError::InvalidTier),
        TierKind::Fungible { mint, amount } => {
            require!(gone, CanjeError::NadaQueLiberar);
            (mint, amount)
        }
        TierKind::Physical { value } => {
            let closes = voucher.fulfilled_at.saturating_add(i64::from(a.mesa.terms.window_secs));
            match &recibo {
                // A `cambiar` after the window, by a build that frees nothing then.
                Some(r) => require!(
                    r.exit == Exit::Cambiar && r.settled_at > closes && r.settled_at >= a.era.desde,
                    CanjeError::NadaQueLiberar
                ),
                None => require!(gone || Clock::get()?.unix_timestamp > closes, CanjeError::NadaQueLiberar),
            }
            (a.mesa.usdc_mint, usdc_out(value, a.mesa.terms.vender_bps).ok_or(CanjeError::MathOverflow)?)
        }
    };
    require_keys_eq!(a.activo.mint, mint, CanjeError::WrongMint);
    a.activo.reserved = a.activo.reserved.checked_sub(amount).ok_or(CanjeError::MathOverflow)?;
    if gone {
        // The unit left the machine for good; a live voucher is counted when it settles.
        let t = &mut a.mesa.tiers[usize::from(voucher.tier)];
        require!(t.settled < t.cap, CanjeError::TierSettled);
        t.settled += 1;
    }
    emit!(ReservaLiberada { mesa: a.mesa.key(), asset: a.asset.key(), tier: voucher.tier, mint, amount });
    Ok(())
}
