//! Points. A player earns them when she swaps a product prize (`vender` or `cambiar`) and spends
//! them on pulls of the same machine or on a boost. They never leave the program and are never paid
//! out: they are not tokens.
//!
//! Every point is backed by `usdc_por_punto` of the desk's USDC from the moment it is credited: that
//! USDC is counted in the USDC `Activo::reserved`, so `retirar` and `cambiar` cannot touch it. It is
//! released when the point is spent, and a pull bought with points pays exactly what it released.
//! So: USDC `reserved` = what unsettled vouchers are owed + `PuntosMesa::respaldo`.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::{
    errors::CanjeError,
    gacha::{self, GACHA_ID, PACK_COUNTS},
    price::{usdc_out, BPS},
    state::*,
};

use super::exits::pay;

impl ConfigPuntos {
    fn validate(&self) -> Result<()> {
        let bps = 0..=10_000;
        require!(
            bps.contains(&self.vender_bps) && bps.contains(&self.cambiar_bps) && self.puntos_por_tiro > 0 && self.costo_boost > 0,
            CanjeError::InvalidConfig
        );
        Ok(())
    }
}

impl PuntosMesa {
    fn usdc(&self, puntos: u64) -> Result<u64> {
        Ok(puntos.checked_mul(self.usdc_por_punto).ok_or(CanjeError::MathOverflow)?)
    }

    /// Spends `puntos` of `p` and releases their backing from `respaldo` and the USDC reserve.
    /// Returns the USDC released.
    fn gastar(&mut self, p: &mut Puntos, usdc: &mut Activo, puntos: u64) -> Result<u64> {
        require!(p.saldo >= puntos, CanjeError::PuntosInsuficientes);
        let monto = self.usdc(puntos)?;
        p.saldo -= puntos;
        p.gastados = p.gastados.checked_add(puntos).ok_or(CanjeError::MathOverflow)?;
        self.gastados = self.gastados.checked_add(puntos).ok_or(CanjeError::MathOverflow)?;
        self.respaldo = self.respaldo.checked_sub(monto).ok_or(CanjeError::MathOverflow)?;
        usdc.reserved = usdc.reserved.checked_sub(monto).ok_or(CanjeError::MathOverflow)?;
        Ok(monto)
    }
}

/// Points a receipt earns: `value x bps / 10_000 / usdc_por_punto`, rounded down. With the boost,
/// twice that, but never more than 2/3 of the spread the desk kept on the swap (and never less than
/// without the boost).
pub fn puntos_de(value: u64, exit_bps: u16, puntos_bps: u16, usdc_por_punto: u64, boost: bool) -> Option<u64> {
    let por = u128::from(usdc_por_punto);
    let base = u128::from(value) * u128::from(puntos_bps) / BPS / por;
    if !boost {
        return base.try_into().ok();
    }
    let spread = u128::from(value).checked_sub(u128::from(usdc_out(value, exit_bps)?))?;
    let tope = spread * u128::from(BOOST_TOPE_NUM) / u128::from(BOOST_TOPE_DEN) / por;
    (base * 2).min(tope.max(base)).try_into().ok()
}

// ---------- the authority ----------

#[derive(Accounts)]
pub struct InitPuntos<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(init, payer = authority, space = 8 + PuntosMesa::INIT_SPACE, seeds = [PUNTOS_SEED, mesa.key().as_ref()], bump)]
    pub puntos_mesa: Box<Account<'info, PuntosMesa>>,
    pub system_program: Program<'info, System>,
}

/// Opens points at a desk. Only receipts settled from now on earn.
pub fn init_puntos(ctx: Context<InitPuntos>, usdc_por_punto: u64, config: ConfigPuntos) -> Result<()> {
    require!(usdc_por_punto > 0, CanjeError::InvalidConfig);
    config.validate()?;
    ctx.accounts.puntos_mesa.set_inner(PuntosMesa {
        mesa: ctx.accounts.mesa.key(),
        usdc_por_punto,
        config,
        respaldo: 0,
        emitidos: 0,
        gastados: 0,
        desde: Clock::get()?.unix_timestamp,
        bump: ctx.bumps.puntos_mesa,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ConfigurarPuntos<'info> {
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, has_one = mesa, seeds = [PUNTOS_SEED, mesa.key().as_ref()], bump = puntos_mesa.bump)]
    pub puntos_mesa: Box<Account<'info, PuntosMesa>>,
}

/// Rates, prices, budget and the switch. Neither the value of a point nor any balance. A budget below
/// what already backs points only stops new credits.
pub fn configurar_puntos(ctx: Context<ConfigurarPuntos>, config: ConfigPuntos) -> Result<()> {
    config.validate()?;
    ctx.accounts.puntos_mesa.config = config;
    Ok(())
}

// ---------- earning ----------

#[derive(Accounts)]
pub struct Acreditar<'info> {
    /// Anyone: pays the rent of the marker (and of the player's points the first time). The points
    /// always go to the receipt's owner.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, has_one = mesa, seeds = [PUNTOS_SEED, mesa.key().as_ref()], bump = puntos_mesa.bump)]
    pub puntos_mesa: Box<Account<'info, PuntosMesa>>,
    /// Only this program writes receipts, at `["recibo", asset]`.
    #[account(has_one = mesa)]
    pub recibo: Box<Account<'info, Recibo>>,
    #[account(init, payer = payer, space = 8 + Acreditado::INIT_SPACE, seeds = [ACREDITADO_SEED, recibo.key().as_ref()], bump)]
    pub acreditado: Box<Account<'info, Acreditado>>,
    #[account(
        init_if_needed, payer = payer, space = 8 + Puntos::INIT_SPACE,
        seeds = [PUNTOS_SEED, mesa.key().as_ref(), recibo.owner.as_ref()], bump
    )]
    pub puntos: Box<Account<'info, Puntos>>,
    #[account(mut, has_one = mesa, has_one = vault, constraint = usdc_activo.mint == mesa.usdc_mint @ CanjeError::WrongMint)]
    pub usdc_activo: Box<Account<'info, Activo>>,
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub system_program: Program<'info, System>,
}

/// Credits the points of one receipt, once, to its owner, out of the desk's free USDC. Refused, at no
/// cost, if the free USDC or the budget cannot back them; it can be sent again after `fondear`.
pub fn acreditar(ctx: Context<Acreditar>) -> Result<()> {
    let a = ctx.accounts;
    let pm = &mut a.puntos_mesa;
    require!(pm.config.activo, CanjeError::PuntosApagados);
    let r = &a.recibo;
    require!(r.settled_at >= pm.desde, CanjeError::AntesDePuntos);
    let (exit_bps, puntos_bps) = match r.exit {
        Exit::Vender => (a.mesa.terms.vender_bps, pm.config.vender_bps),
        Exit::Cambiar => (a.mesa.terms.cambiar_bps, pm.config.cambiar_bps),
        Exit::Cobrar => return err!(CanjeError::NoAcredita),
    };
    let tier = a.mesa.tiers.get(usize::from(r.tier)).ok_or(CanjeError::InvalidTier)?;
    let TierKind::Physical { value } = tier.kind else { return err!(CanjeError::NoAcredita) };

    let p = &mut a.puntos;
    if p.player == Pubkey::default() {
        p.mesa = a.mesa.key();
        p.player = r.owner;
        p.bump = ctx.bumps.puntos;
    }
    // Only her own credit spends her boost: anyone may credit her receipts, but not choose which one
    // the boost she paid for lands on.
    let boost = p.boost == 1 && a.payer.key() == r.owner;
    let puntos = puntos_de(value, exit_bps, puntos_bps, pm.usdc_por_punto, boost).ok_or(CanjeError::MathOverflow)?;
    require!(puntos > 0, CanjeError::ZeroAmount);
    let monto = pm.usdc(puntos)?;
    require!(monto <= a.usdc_activo.free(&a.vault), CanjeError::NotEnoughFree);
    let respaldo = pm.respaldo.checked_add(monto).ok_or(CanjeError::MathOverflow)?;
    require!(respaldo <= pm.config.tope_respaldo, CanjeError::TopeRespaldo);

    pm.respaldo = respaldo;
    pm.emitidos = pm.emitidos.checked_add(puntos).ok_or(CanjeError::MathOverflow)?;
    a.usdc_activo.reserved = a.usdc_activo.reserved.checked_add(monto).ok_or(CanjeError::MathOverflow)?;
    p.saldo = p.saldo.checked_add(puntos).ok_or(CanjeError::MathOverflow)?;
    p.ganados = p.ganados.checked_add(puntos).ok_or(CanjeError::MathOverflow)?;
    if boost {
        p.boost = 0;
    }
    emit!(PuntosAcreditados { mesa: a.mesa.key(), player: r.owner, recibo: r.key(), puntos, boost });
    Ok(())
}

// ---------- spending ----------

/// The player's points, the desk's points and the USDC reserve they live in.
#[derive(Accounts)]
pub struct ComprarBoost<'info> {
    pub player: Signer<'info>,
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, has_one = mesa, seeds = [PUNTOS_SEED, mesa.key().as_ref()], bump = puntos_mesa.bump)]
    pub puntos_mesa: Box<Account<'info, PuntosMesa>>,
    #[account(mut, has_one = mesa, has_one = player, seeds = [PUNTOS_SEED, mesa.key().as_ref(), player.key().as_ref()], bump = puntos.bump)]
    pub puntos: Box<Account<'info, Puntos>>,
    #[account(mut, has_one = mesa, constraint = usdc_activo.mint == mesa.usdc_mint @ CanjeError::WrongMint)]
    pub usdc_activo: Box<Account<'info, Activo>>,
}

/// "Double points on the next swap she credits herself". One at a time. Its points' backing becomes free USDC.
pub fn comprar_boost(ctx: Context<ComprarBoost>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.puntos_mesa.config.activo, CanjeError::PuntosApagados);
    require!(a.puntos.boost == 0, CanjeError::BoostActivo);
    let costo = a.puntos_mesa.config.costo_boost;
    a.puntos_mesa.gastar(&mut a.puntos, &mut a.usdc_activo, costo)?;
    a.puntos.boost = 1;
    emit!(PuntosGastados { mesa: a.mesa.key(), player: a.player.key(), puntos: costo, tiros: 0 });
    Ok(())
}

#[derive(Accounts)]
pub struct TirarConPuntos<'info> {
    /// She signs the gacha's `buy_pull` too: the pull, its rent and its prizes are hers.
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(has_one = machine @ CanjeError::WrongMachine)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, has_one = mesa, seeds = [PUNTOS_SEED, mesa.key().as_ref()], bump = puntos_mesa.bump)]
    pub puntos_mesa: Box<Account<'info, PuntosMesa>>,
    #[account(mut, has_one = mesa, has_one = player, seeds = [PUNTOS_SEED, mesa.key().as_ref(), player.key().as_ref()], bump = puntos.bump)]
    pub puntos: Box<Account<'info, Puntos>>,
    #[account(mut, has_one = mesa, has_one = mint, has_one = vault, constraint = usdc_activo.mint == mesa.usdc_mint @ CanjeError::WrongMint)]
    pub usdc_activo: Box<Account<'info, Activo>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Where the desk pays the ticket and the gacha takes it from.
    #[account(mut, token::mint = mint, token::authority = player, token::token_program = token_program)]
    pub player_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: the desk's machine; the gacha checks the rest.
    #[account(mut)]
    pub machine: UncheckedAccount<'info>,
    /// CHECK: the gacha's `["player", machine, player]`, created or checked by the gacha.
    #[account(mut)]
    pub player_state: UncheckedAccount<'info>,
    /// CHECK: the gacha's new pull, created by the gacha.
    #[account(mut)]
    pub pull: UncheckedAccount<'info>,
    /// CHECK: the machine's seller, checked by the gacha.
    #[account(mut)]
    pub seller: UncheckedAccount<'info>,
    /// CHECK: the seller's USDC account, checked by the gacha.
    #[account(mut)]
    pub seller_usdc: UncheckedAccount<'info>,
    /// CHECK: by address.
    #[account(address = GACHA_ID)]
    pub gacha_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

/// A pack of `count` pulls paid with points: the desk pays the ticket to her USDC account, and the
/// gacha's own `buy_pull` takes it from there in the same instruction. Her balance must end where it
/// started, so the whole amount went to the ticket; a pull at another price, a live pull or any
/// other refusal of the gacha undoes everything, points included.
pub fn tirar_con_puntos(ctx: Context<TirarConPuntos>, count: u8) -> Result<()> {
    let a = ctx.accounts;
    require!(PACK_COUNTS.contains(&count), CanjeError::TiroInvalido);
    require!(a.puntos_mesa.config.activo, CanjeError::PuntosApagados);
    let puntos = a.puntos_mesa.config.puntos_por_tiro.checked_mul(u64::from(count)).ok_or(CanjeError::MathOverflow)?;
    let monto = a.puntos_mesa.gastar(&mut a.puntos, &mut a.usdc_activo, puntos)?;

    let antes = a.player_usdc.amount;
    pay(&a.mesa, &a.vault, &a.mint, &a.player_usdc, &a.token_program, monto)?;
    gacha::buy_pull(
        gacha::BuyPull {
            player: &a.player.to_account_info(),
            machine: &a.machine.to_account_info(),
            player_state: &a.player_state.to_account_info(),
            pull: &a.pull.to_account_info(),
            seller: &a.seller.to_account_info(),
            system_program: &a.system_program.to_account_info(),
            player_usdc: &a.player_usdc.to_account_info(),
            seller_usdc: &a.seller_usdc.to_account_info(),
            usdc_mint: &a.mint.to_account_info(),
            token_program: &a.token_program.to_account_info(),
        },
        count,
        monto,
    )?;
    a.player_usdc.reload()?;
    require!(a.player_usdc.amount == antes, CanjeError::TiroNoPagado);
    a.usdc_activo.require_backed(&mut a.vault)?;
    emit!(PuntosGastados { mesa: a.mesa.key(), player: a.player.key(), puntos, tiros: count });
    Ok(())
}
