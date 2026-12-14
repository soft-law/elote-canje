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
#[constant]
pub const LIBERADO_SEED: &[u8] = b"liberado";
#[constant]
pub const ERA_SEED: &[u8] = b"era";
#[constant]
pub const TRASPASO_SEED: &[u8] = b"traspaso";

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
    /// Stops `cambiar` only.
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

/// A voucher whose reserve `liberar` freed: `["liberado", asset]`. Never closed.
#[account]
#[derive(InitSpace)]
pub struct Liberado {}

/// `["era"]`, one for the program: when the build with `liberar` went live. A `cambiar` receipt
/// older than this was written by a build that freed the reserve itself, whatever the window.
#[account]
#[derive(InitSpace)]
pub struct Era {
    pub desde: i64,
}

/// A proposed change of a desk's authority: `["traspaso", mesa]`. Closed when accepted or cancelled.
#[account]
#[derive(InitSpace)]
pub struct Traspaso {
    pub nueva: Pubkey,
}

#[event]
pub struct AutoridadCambiada {
    pub mesa: Pubkey,
    pub anterior: Pubkey,
    pub nueva: Pubkey,
}

#[event]
pub struct ReservaLiberada {
    pub mesa: Pubkey,
    pub asset: Pubkey,
    pub tier: u8,
    pub mint: Pubkey,
    pub amount: u64,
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

// ---------- points ----------

#[constant]
pub const PUNTOS_SEED: &[u8] = b"puntos";
#[constant]
pub const ACREDITADO_SEED: &[u8] = b"acreditado";
/// A boost pays at most this share of a swap's spread: points stay a part of what the desk keeps.
pub const BOOST_TOPE_NUM: u64 = 2;
pub const BOOST_TOPE_DEN: u64 = 3;

/// What the authority may change after `init_puntos`. Never the value of a point.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct ConfigPuntos {
    /// Points earned, in basis points of the prize's value, then divided by `usdc_por_punto`.
    pub vender_bps: u16,
    pub cambiar_bps: u16,
    /// Points one pull costs. Times `usdc_por_punto`, it must be the machine's ticket.
    pub puntos_por_tiro: u64,
    /// Points the boost "double points on the next credited swap" costs.
    pub costo_boost: u64,
    /// The most tUSDC that may back points at once.
    pub tope_respaldo: u64,
    /// Off: nothing is credited, bought or spent.
    pub activo: bool,
}

/// The points of one desk: `["puntos", mesa]`. Every point is backed by `usdc_por_punto` of the USDC
/// vault, counted in that `Activo::reserved`, from when it is credited until it is spent.
#[account]
#[derive(InitSpace)]
pub struct PuntosMesa {
    pub mesa: Pubkey,
    /// USDC base units behind one point. Fixed at init.
    pub usdc_por_punto: u64,
    pub config: ConfigPuntos,
    /// USDC reserved for points held now: (emitidos - gastados) x usdc_por_punto.
    pub respaldo: u64,
    pub emitidos: u64,
    pub gastados: u64,
    /// Only receipts settled at or after this time earn.
    pub desde: i64,
    pub bump: u8,
}

/// One player's points at a desk: `["puntos", mesa, player]`.
#[account]
#[derive(InitSpace)]
pub struct Puntos {
    pub mesa: Pubkey,
    pub player: Pubkey,
    pub saldo: u64,
    pub ganados: u64,
    pub gastados: u64,
    /// 1: the next credited swap pays double.
    pub boost: u8,
    pub bump: u8,
}

/// A receipt that earned its points: `["acreditado", recibo]`. Never closed, so a receipt earns once.
#[account]
#[derive(InitSpace)]
pub struct Acreditado {}

#[event]
pub struct PuntosAcreditados {
    pub mesa: Pubkey,
    pub player: Pubkey,
    pub recibo: Pubkey,
    pub puntos: u64,
    pub boost: bool,
}

#[event]
pub struct PuntosGastados {
    pub mesa: Pubkey,
    pub player: Pubkey,
    pub puntos: u64,
    /// Pulls bought; 0 for the boost.
    pub tiros: u8,
}
