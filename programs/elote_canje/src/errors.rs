use anchor_lang::prelude::*;

#[error_code]
pub enum CanjeError {
    #[msg("Not the machine's (or the desk's) authority")]
    NotAuthority,
    #[msg("Not the desk's price feeder")]
    NotFeeder,
    #[msg("Not a machine of the gacha program, or not laid out as expected")]
    InvalidMachine,
    #[msg("Not a pull of the gacha program (a pull still delegated to the rollup is not)")]
    InvalidPull,
    #[msg("The pull belongs to another machine")]
    WrongMachine,
    #[msg("That prize of the pull has not been claimed")]
    NotClaimed,
    #[msg("Not the voucher of that pull and index")]
    WrongAsset,
    #[msg("The signer does not own the voucher")]
    NotVoucherOwner,
    #[msg("The machine is still a draft: its tiers can change")]
    MachineIsDraft,
    #[msg("The desk is armed: its tiers and rates are frozen")]
    AlreadyArmed,
    #[msg("The desk is not armed")]
    NotArmed,
    #[msg("The desk is paused")]
    Paused,
    #[msg("Invalid tier")]
    InvalidTier,
    #[msg("A tier of the machine has no terms")]
    TierNotConfigured,
    #[msg("A promised asset is missing, repeated or of another desk")]
    WrongAssetList,
    #[msg("The vault holds less than what is reserved")]
    ReserveShort,
    #[msg("This exit does not apply to this kind of voucher")]
    WrongKind,
    #[msg("The asset is not the one this exit pays")]
    WrongMint,
    #[msg("The window to sell this voucher has closed")]
    WindowClosed,
    #[msg("Every unit of this tier is already settled")]
    TierSettled,
    #[msg("Invalid rates, window, bounds or exponent")]
    InvalidConfig,
    #[msg("The mint has an extension or a setting the desk does not accept")]
    MintNotAllowed,
    #[msg("The price is outside the asset's bounds")]
    PriceOutOfBounds,
    #[msg("The price moved more than the asset's largest jump")]
    PriceJump,
    #[msg("The price's time is in the future, too old, or not after the last one")]
    PriceTime,
    #[msg("The asset has no fresh price")]
    StalePrice,
    #[msg("The asset is not active")]
    AssetInactive,
    #[msg("The mint's multiplier is not the one the price was computed with")]
    MultiplierMismatch,
    #[msg("The asset's market liquidity is below the floor")]
    LowLiquidity,
    #[msg("The asset trades too far from its reference price")]
    PremiumTooHigh,
    #[msg("Not enough free inventory")]
    NotEnoughFree,
    #[msg("The exit pays less than min_out")]
    BelowMinOut,
    #[msg("The amount is zero")]
    ZeroAmount,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("The faucet already served this wallet: try again later")]
    FaucetCooldown,
    // Points. New codes go last: existing clients decode the ones above by number.
    #[msg("Points are switched off at this desk")]
    PuntosApagados,
    #[msg("Not enough points")]
    PuntosInsuficientes,
    #[msg("Only a product swapped with vender or cambiar earns points")]
    NoAcredita,
    #[msg("The swap is older than the points")]
    AntesDePuntos,
    #[msg("The points' budget is spent")]
    TopeRespaldo,
    #[msg("A boost is already waiting for the next swap")]
    BoostActivo,
    #[msg("A pack is 1, 3 or 5")]
    TiroInvalido,
    #[msg("The pull did not cost exactly what the points paid")]
    TiroNoPagado,
    #[msg("This voucher's reserve is not free to release: it was paid, or it can still be sold")]
    NadaQueLiberar,
}
