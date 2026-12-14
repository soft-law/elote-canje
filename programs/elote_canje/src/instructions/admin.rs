//! The authority's instructions, and `fondear`, which is anyone's.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

use crate::{
    errors::CanjeError,
    gacha, mint,
    price::{usdc_out, MAX_DECIMALS, MIN_EXPO, USDC_DECIMALS},
    state::*,
};

impl Terms {
    fn validate(&self) -> Result<()> {
        let bps = 1..=10_000;
        require!(
            bps.contains(&self.vender_bps) && bps.contains(&self.cambiar_bps) && self.window_secs > 0,
            CanjeError::InvalidConfig
        );
        Ok(())
    }
}

impl Limits {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.min_price > 0 && self.min_price <= self.max_price && self.max_jump_bps > 0 && self.max_age_secs > 0,
            CanjeError::InvalidConfig
        );
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitMesa<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: owner, discriminator and length in `gacha::read_machine`.
    pub machine: UncheckedAccount<'info>,
    #[account(mint::decimals = USDC_DECIMALS)]
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(init, payer = authority, space = 8 + Mesa::INIT_SPACE, seeds = [MESA_SEED, machine.key().as_ref()], bump)]
    pub mesa: Box<Account<'info, Mesa>>,
    pub system_program: Program<'info, System>,
}

/// Opens the desk of a machine. Only the machine's own authority, so nobody can take its address first.
pub fn init_mesa(ctx: Context<InitMesa>, feeder: Pubkey, terms: Terms) -> Result<()> {
    let machine = gacha::read_machine(&ctx.accounts.machine)?;
    require_keys_eq!(machine.authority, ctx.accounts.authority.key(), CanjeError::NotAuthority);
    terms.validate()?;
    ctx.accounts.mesa.set_inner(Mesa {
        authority: machine.authority,
        feeder,
        machine: ctx.accounts.machine.key(),
        collection: machine.collection,
        usdc_mint: ctx.accounts.usdc_mint.key(),
        terms,
        armed: false,
        paused: false,
        tier_count: 0,
        bump: ctx.bumps.mesa,
        tiers: [Tier::default(); MAX_TIERS],
    });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminMesa<'info> {
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
}

/// Changes the feeder (any time) or the terms (before arming).
pub fn configurar_mesa(ctx: Context<AdminMesa>, feeder: Option<Pubkey>, terms: Option<Terms>) -> Result<()> {
    let mesa = &mut ctx.accounts.mesa;
    if let Some(feeder) = feeder {
        mesa.feeder = feeder;
    }
    if let Some(terms) = terms {
        require!(!mesa.armed, CanjeError::AlreadyArmed);
        terms.validate()?;
        mesa.terms = terms;
    }
    Ok(())
}

/// What a voucher of tier `index` is worth. Before arming only.
pub fn set_tier(ctx: Context<AdminMesa>, index: u8, kind: TierKind) -> Result<()> {
    let mesa = &mut ctx.accounts.mesa;
    require!(!mesa.armed, CanjeError::AlreadyArmed);
    match kind {
        TierKind::Physical { value: 0 } | TierKind::Fungible { amount: 0, .. } => return err!(CanjeError::InvalidTier),
        _ => {}
    }
    mesa.tiers.get_mut(usize::from(index)).ok_or(CanjeError::InvalidTier)?.kind = kind;
    Ok(())
}

#[derive(Accounts)]
pub struct ProponerAutoridad<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(init, payer = authority, space = 8 + Traspaso::INIT_SPACE, seeds = [TRASPASO_SEED, mesa.key().as_ref()], bump)]
    pub traspaso: Account<'info, Traspaso>,
    pub system_program: Program<'info, System>,
}

/// First step: names the next authority. Nothing changes until that key signs `aceptar_autoridad`.
pub fn proponer_autoridad(ctx: Context<ProponerAutoridad>, nueva: Pubkey) -> Result<()> {
    require_keys_neq!(nueva, Pubkey::default(), CanjeError::InvalidConfig);
    ctx.accounts.traspaso.nueva = nueva;
    Ok(())
}

#[derive(Accounts)]
pub struct CancelarTraspaso<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mut, close = authority, seeds = [TRASPASO_SEED, mesa.key().as_ref()], bump)]
    pub traspaso: Account<'info, Traspaso>,
}

/// Withdraws the proposal; to name another key, cancel and propose again.
pub fn cancelar_traspaso(_ctx: Context<CancelarTraspaso>) -> Result<()> {
    Ok(())
}

#[derive(Accounts)]
pub struct AceptarAutoridad<'info> {
    pub nueva: Signer<'info>,
    #[account(mut)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(
        mut, close = anterior, seeds = [TRASPASO_SEED, mesa.key().as_ref()], bump,
        constraint = traspaso.nueva == nueva.key() @ CanjeError::NotAuthority
    )]
    pub traspaso: Account<'info, Traspaso>,
    /// CHECK: the authority that proposed, by address; it gets the proposal's rent back.
    #[account(mut, address = mesa.authority @ CanjeError::NotAuthority)]
    pub anterior: UncheckedAccount<'info>,
}

/// Second step, signed by the proposed key: it is the desk's authority from here on. The gacha
/// machine keeps its own authority.
pub fn aceptar_autoridad(ctx: Context<AceptarAutoridad>) -> Result<()> {
    let a = ctx.accounts;
    emit!(AutoridadCambiada { mesa: a.mesa.key(), anterior: a.mesa.authority, nueva: a.nueva.key() });
    a.mesa.authority = a.nueva.key();
    Ok(())
}

pub fn pausar(ctx: Context<AdminMesa>, paused: bool) -> Result<()> {
    ctx.accounts.mesa.paused = paused;
    emit!(PauseSet { mesa: ctx.accounts.mesa.key(), paused });
    Ok(())
}

#[derive(Accounts)]
pub struct RegistrarActivo<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = authority, space = 8 + Activo::INIT_SPACE,
        seeds = [ACTIVO_SEED, mesa.key().as_ref(), mint.key().as_ref()], bump
    )]
    pub activo: Box<Account<'info, Activo>>,
    /// Anchor sizes it from the mint's extensions.
    #[account(
        init, payer = authority, seeds = [VAULT_SEED, activo.key().as_ref()], bump,
        token::mint = mint, token::authority = mesa, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

/// Adds a token and its vault to the desk. USDC is registered like any other.
pub fn registrar_activo(ctx: Context<RegistrarActivo>, mirrors: Pubkey, expo: i8, limits: Limits) -> Result<()> {
    let a = ctx.accounts;
    mint::require_allowed(&a.mint.to_account_info())?;
    limits.validate()?;
    require!((MIN_EXPO..=0).contains(&expo) && a.mint.decimals <= MAX_DECIMALS, CanjeError::InvalidConfig);
    a.activo.set_inner(Activo {
        mesa: a.mesa.key(),
        mint: a.mint.key(),
        mirrors,
        vault: a.vault.key(),
        reserved: 0,
        decimals: a.mint.decimals,
        expo,
        bump: ctx.bumps.activo,
        limits,
        price: Price::default(),
        anchor_price: 0,
        anchor_at: 0,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Fondear<'info> {
    pub funder: Signer<'info>,
    #[account(has_one = mint, has_one = vault)]
    pub activo: Box<Account<'info, Activo>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint, token::token_program = token_program)]
    pub source: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Adds free inventory. A plain token transfer to the vault does the same.
pub fn fondear(ctx: Context<Fondear>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(amount > 0, CanjeError::ZeroAmount);
    let accounts = TransferChecked {
        from: a.source.to_account_info(),
        mint: a.mint.to_account_info(),
        to: a.vault.to_account_info(),
        authority: a.funder.to_account_info(),
    };
    token_interface::transfer_checked(CpiContext::new(a.token_program.key(), accounts), amount, a.mint.decimals)
}

#[derive(Accounts)]
pub struct Retirar<'info> {
    pub authority: Signer<'info>,
    #[account(has_one = authority @ CanjeError::NotAuthority)]
    pub mesa: Box<Account<'info, Mesa>>,
    #[account(has_one = mesa, has_one = mint, has_one = vault)]
    pub activo: Box<Account<'info, Activo>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Takes out free inventory, never what is reserved.
pub fn retirar(ctx: Context<Retirar>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(amount > 0, CanjeError::ZeroAmount);
    require!(amount <= a.activo.free(&a.vault), CanjeError::NotEnoughFree);
    super::exits::pay(&a.mesa, &a.vault, &a.mint, &a.destination, &a.token_program, amount)?;
    a.activo.require_backed(&mut a.vault)?;
    emit!(Withdrawn { mesa: a.mesa.key(), mint: a.mint.key(), amount });
    Ok(())
}

#[derive(Accounts)]
pub struct Armar<'info> {
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority @ CanjeError::NotAuthority, has_one = machine @ CanjeError::WrongMachine)]
    pub mesa: Box<Account<'info, Mesa>>,
    /// CHECK: the desk's machine; owner, discriminator and length in `gacha::read_machine`.
    pub machine: UncheckedAccount<'info>,
    // Remaining accounts: a pair (activo, writable; its vault) for each mint the tiers promise,
    // USDC included when there is a physical tier.
}

/// Reserves every unit the machine can still hand out and freezes the terms. The machine must have
/// left Draft, where its caps could still change: send the gacha's `open` and this in one transaction.
/// Units already redeemed at the gacha count as pending: more is reserved, never less.
pub fn armar<'info>(ctx: Context<'info, Armar<'info>>) -> Result<()> {
    let mesa_key = ctx.accounts.mesa.key();
    let mesa = &mut ctx.accounts.mesa;
    require!(!mesa.armed, CanjeError::AlreadyArmed);
    let machine = gacha::read_machine(&ctx.accounts.machine)?;
    require!(!machine.draft, CanjeError::MachineIsDraft);
    require!(machine.tier_count > 0, CanjeError::TierNotConfigured);

    let count = usize::from(machine.tier_count);
    let (usdc_mint, vender_bps) = (mesa.usdc_mint, mesa.terms.vender_bps);
    // (mint, raw units per voucher, vouchers) of each tier.
    let mut promised = Vec::with_capacity(count);
    for (tier, cap) in mesa.tiers.iter_mut().zip(machine.caps).take(count) {
        tier.cap = cap;
        promised.push(match tier.kind {
            TierKind::Unset => return err!(CanjeError::TierNotConfigured),
            TierKind::Physical { value } => (usdc_mint, usdc_out(value, vender_bps).ok_or(CanjeError::MathOverflow)?, cap),
            TierKind::Fungible { mint, amount } => (mint, amount, cap),
        });
    }

    require!(ctx.remaining_accounts.len() % 2 == 0, CanjeError::WrongAssetList);
    let mut covered = 0;
    let mut seen: Vec<Pubkey> = Vec::with_capacity(ctx.remaining_accounts.len() / 2);
    for pair in ctx.remaining_accounts.chunks_exact(2) {
        // `try_from` checks owner and discriminator; only `registrar_activo` creates these.
        let mut activo = Account::<Activo>::try_from(&pair[0])?;
        let vault = InterfaceAccount::<TokenAccount>::try_from(&pair[1])?;
        require!(
            activo.mesa == mesa_key && activo.vault == vault.key() && !seen.contains(&activo.mint),
            CanjeError::WrongAssetList
        );
        seen.push(activo.mint);
        let mut reserved = 0u64;
        for (_, unit, cap) in promised.iter().filter(|p| p.0 == activo.mint) {
            let total = unit.checked_mul(u64::from(*cap)).ok_or(CanjeError::MathOverflow)?;
            reserved = reserved.checked_add(total).ok_or(CanjeError::MathOverflow)?;
            covered += 1;
        }
        require!(vault.amount >= reserved, CanjeError::ReserveShort);
        activo.reserved = reserved;
        activo.exit(&crate::ID)?;
    }
    require!(covered == count, CanjeError::WrongAssetList);

    mesa.tier_count = machine.tier_count;
    mesa.armed = true;
    emit!(Armed { mesa: mesa_key, machine: mesa.machine });
    Ok(())
}
