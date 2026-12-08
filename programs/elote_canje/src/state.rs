use anchor_lang::prelude::*;

/// The gacha's own maximum.
pub const MAX_TIERS: usize = 6;

#[constant]
pub const MESA_SEED: &[u8] = b"mesa";
#[constant]
pub const ACTIVO_SEED: &[u8] = b"activo";
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";
#[constant]
pub const RECIBO_SEED: &[u8] = b"recibo";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default)]
pub enum TierKind {
    #[default]
    Unset,
    /// A bottle or another product. `value`: its reference value in USDC base units.
    Physical { value: u64 },
    /// A fixed raw amount of a token.
    Fungible { mint: Pubkey, amount: u64 },
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default)]
pub struct Tier {
    /// The machine's cap for this tier, copied by `armar`.
    pub cap: u32,
    /// Vouchers of this tier settled at the desk, by any exit.
    pub settled: u32,
    pub kind: TierKind,
}

/// The rates and the sale window. Frozen by `armar`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct Terms {
    pub vender_bps: u16,
    pub cambiar_bps: u16,
    /// Seconds after `Pull.fulfilled_at` during which `vender` is open.
    pub window_secs: u32,
}

/// The desk of one gacha machine: `["mesa", machine]`. Owns the vaults.
#[account]
#[derive(InitSpace)]
pub struct Mesa {
    /// The machine's authority.
    pub authority: Pubkey,
    pub feeder: Pubkey,
    pub machine: Pubkey,
    /// The machine's Core collection.
    pub collection: Pubkey,
    pub usdc_mint: Pubkey,
    pub terms: Terms,
    pub armed: bool,
    /// Stops `vender` and `cambiar`, never `cobrar`.
    pub paused: bool,
    pub tier_count: u8,
    pub bump: u8,
    pub tiers: [Tier; MAX_TIERS],
}

/// The price limits of an asset. The authority may change them at any time; no promised payment
/// depends on them.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct Limits {
    /// Whether `cambiar` may pay with this asset.
    pub active: bool,
    pub min_price: u64,
    pub max_price: u64,
    /// The largest move in an hour, in basis points of the price the band is anchored to. The band
    /// widens by as much for every further hour without a post it accepts: `price::within_band`.
    pub max_jump_bps: u16,
    pub max_age_secs: u32,
    /// The market liquidity, in whole USD, below which `cambiar` refuses. 0: no floor.
    pub min_liquidity_usd: u64,
    /// The largest gap between price and reference price, in basis points. 0: not checked.
    pub max_premium_bps: u16,
}

/// What the feeder posts. Both prices are USD per 10^decimals RAW units, times 10^-expo: for a
/// scaled mint, the market price of one displayed token times the multiplier.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default)]
pub struct Price {
    pub price: u64,
    /// A stock's own market price, same unit. 0: none.
    pub reference: u64,
    pub liquidity_usd: u64,
    /// When the source observed the price (unix seconds).
    pub observed_at: i64,
    /// The f64 bits of the mint's multiplier that `price` includes; those of 1.0 for a mint without one.
    pub multiplier_bits: u64,
}

/// A token of the desk, USDC included: `["activo", mesa, mint]`. Its vault is `["vault", activo]`.
#[account]
#[derive(InitSpace)]
pub struct Activo {
    pub mesa: Pubkey,
    pub mint: Pubkey,
    /// The mainnet mint this one stands for (itself on mainnet).
    pub mirrors: Pubkey,
    pub vault: Pubkey,
    /// Raw units promised to vouchers. Free inventory is always `vault.amount - reserved`.
    pub reserved: u64,
    pub decimals: u8,
    /// The exponent of every price of this asset, fixed at registration (-15 to 0).
    pub expo: i8,
    pub bump: u8,
    pub limits: Limits,
    /// `price.price == 0`: none posted since the limits last changed.
    pub price: Price,
    /// The price the band is measured from, and the chain's time when it was set. Replaced by the
    /// first post an hour later, so posting often does not walk the price any faster.
    pub anchor_price: u64,
    pub anchor_at: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum Exit {
    Cobrar,
    Vender,
    Cambiar,
}

/// One settled voucher: `["recibo", asset]`. Never closed, so an asset settles once, ever.
#[account]
#[derive(InitSpace)]
pub struct Recibo {
    pub mesa: Pubkey,
    pub asset: Pubkey,
    pub owner: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub settled_at: i64,
    pub tier: u8,
    pub exit: Exit,
    pub bump: u8,
}

#[event]
pub struct Settled {
    pub mesa: Pubkey,
    pub asset: Pubkey,
    pub owner: Pubkey,
    pub tier: u8,
    pub exit: Exit,
    pub mint: Pubkey,
    pub amount: u64,
}

#[event]
pub struct Armed {
    pub mesa: Pubkey,
    pub machine: Pubkey,
}

#[event]
pub struct PricePosted {
    pub activo: Pubkey,
    pub mint: Pubkey,
    pub price: Price,
}

#[event]
pub struct PauseSet {
    pub mesa: Pubkey,
    pub paused: bool,
}

#[event]
pub struct Withdrawn {
    pub mesa: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
}
