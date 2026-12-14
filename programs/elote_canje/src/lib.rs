//! elote_canje: the exchange desk of a gacha machine. A prize is a voucher (a Metaplex Core asset
//! the gacha mints at claim); the desk burns it and pays.
//!
//! - `cobrar`: a token voucher for its tokens. Never expires, never paused by the desk.
//! - `vender`: a product voucher for USDC, within a window.
//! - `cambiar`: a product voucher for a token of the free inventory, at the posted price.
//!
//! A product swapped with `vender` or `cambiar` earns points (`acreditar`), spent on pulls of the same
//! machine (`tirar_con_puntos`) or on a boost. See `instructions::puntos`.
//!
//! After every instruction of this program each vault holds at least its `Activo::reserved`, unless
//! the token's issuer took tokens from it.

// Each handler shares its name with its entry in `#[program]`.
#![allow(ambiguous_glob_reexports)]

use anchor_lang::prelude::*;

pub mod core_asset;
pub mod errors;
pub mod gacha;
pub mod instructions;
pub mod mint;
pub mod price;
pub mod state;

pub use instructions::*;
pub use state::*;

declare_id!("EA362KCPju8xNGGXER9L6XSrF1o1Zswm6UfQQsU4QqJm");

#[program]
pub mod elote_canje {
    use super::*;

    pub fn init_mesa(ctx: Context<InitMesa>, feeder: Pubkey, terms: Terms) -> Result<()> {
        instructions::admin::init_mesa(ctx, feeder, terms)
    }
    pub fn configurar_mesa(ctx: Context<AdminMesa>, feeder: Option<Pubkey>, terms: Option<Terms>) -> Result<()> {
        instructions::admin::configurar_mesa(ctx, feeder, terms)
    }
    pub fn set_tier(ctx: Context<AdminMesa>, index: u8, kind: TierKind) -> Result<()> {
        instructions::admin::set_tier(ctx, index, kind)
    }
    pub fn registrar_activo(ctx: Context<RegistrarActivo>, mirrors: Pubkey, expo: i8, limits: Limits) -> Result<()> {
        instructions::admin::registrar_activo(ctx, mirrors, expo, limits)
    }
    pub fn configurar_activo(ctx: Context<ConfigurarActivo>, limits: Limits) -> Result<()> {
        instructions::prices::configurar_activo(ctx, limits)
    }
    pub fn fondear(ctx: Context<Fondear>, amount: u64) -> Result<()> {
        instructions::admin::fondear(ctx, amount)
    }
    pub fn armar<'info>(ctx: Context<'info, Armar<'info>>) -> Result<()> {
        instructions::admin::armar(ctx)
    }
    pub fn post_price(ctx: Context<PostPrice>, price: Price) -> Result<()> {
        instructions::prices::post_price(ctx, price)
    }
    pub fn pausar(ctx: Context<AdminMesa>, paused: bool) -> Result<()> {
        instructions::admin::pausar(ctx, paused)
    }
    pub fn retirar(ctx: Context<Retirar>, amount: u64) -> Result<()> {
        instructions::admin::retirar(ctx, amount)
    }
    pub fn cobrar(ctx: Context<Salida>, index: u8) -> Result<()> {
        instructions::exits::cobrar(ctx, index)
    }
    pub fn vender(ctx: Context<Salida>, index: u8, min_out: u64) -> Result<()> {
        instructions::exits::vender(ctx, index, min_out)
    }
    pub fn cambiar(ctx: Context<Cambiar>, index: u8, min_out: u64) -> Result<()> {
        instructions::exits::cambiar(ctx, index, min_out)
    }
    pub fn proponer_autoridad(ctx: Context<ProponerAutoridad>, nueva: Pubkey) -> Result<()> {
        instructions::admin::proponer_autoridad(ctx, nueva)
    }
    pub fn cancelar_traspaso(ctx: Context<CancelarTraspaso>) -> Result<()> {
        instructions::admin::cancelar_traspaso(ctx)
    }
    pub fn aceptar_autoridad(ctx: Context<AceptarAutoridad>) -> Result<()> {
        instructions::admin::aceptar_autoridad(ctx)
    }
    pub fn init_era(ctx: Context<InitEra>) -> Result<()> {
        instructions::liberar::init_era(ctx)
    }
    pub fn liberar(ctx: Context<Liberar>, index: u8) -> Result<()> {
        instructions::liberar::liberar(ctx, index)
    }
    pub fn init_puntos(ctx: Context<InitPuntos>, usdc_por_punto: u64, config: ConfigPuntos) -> Result<()> {
        instructions::puntos::init_puntos(ctx, usdc_por_punto, config)
    }
    pub fn configurar_puntos(ctx: Context<ConfigurarPuntos>, config: ConfigPuntos) -> Result<()> {
        instructions::puntos::configurar_puntos(ctx, config)
    }
    pub fn acreditar(ctx: Context<Acreditar>) -> Result<()> {
        instructions::puntos::acreditar(ctx)
    }
    pub fn comprar_boost(ctx: Context<ComprarBoost>) -> Result<()> {
        instructions::puntos::comprar_boost(ctx)
    }
    pub fn tirar_con_puntos(ctx: Context<TirarConPuntos>, count: u8) -> Result<()> {
        instructions::puntos::tirar_con_puntos(ctx, count)
    }
    #[cfg(feature = "devnet-grifo")]
    pub fn grifo(ctx: Context<Grifo>) -> Result<()> {
        instructions::grifo::grifo(ctx)
    }
}
