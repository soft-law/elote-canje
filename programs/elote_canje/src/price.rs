//! Prices and payouts. Every payout rounds down, in the desk's favour. No float arithmetic.

pub const BPS: u128 = 10_000;
pub const USDC_DECIMALS: u8 = 6;
pub const MIN_EXPO: i8 = -15;
pub const MAX_DECIMALS: u8 = 12;
/// The period of `Limits::max_jump_bps`.
pub const BAND_PERIOD_SECS: i64 = 3_600;

/// Whether `value` is within `bps` basis points of `reference`.
pub fn within_bps(reference: u64, value: u64, bps: u64) -> bool {
    u128::from(reference.abs_diff(value)) * BPS <= u128::from(reference) * u128::from(bps)
}

/// Whether a post may move to `new`, `elapsed` seconds after the band's `anchor` was set:
/// `max_jump_bps` away from it during the first two hours, twice that in the third, and so on. A
/// real move beyond the band waits for the hours it needs instead of for the authority.
pub fn within_band(anchor: u64, new: u64, max_jump_bps: u16, elapsed: i64) -> bool {
    let periods = (elapsed / BAND_PERIOD_SECS).max(1) as u64;
    within_bps(anchor, new, periods.saturating_mul(u64::from(max_jump_bps)))
}

/// What `vender` pays, and what is reserved, for a product worth `value` USDC base units.
pub fn usdc_out(value: u64, bps: u16) -> Option<u64> {
    (u128::from(value) * u128::from(bps) / BPS).try_into().ok()
}

/// Raw token units worth `value` (USDC base units, one USDC taken as one USD) times `bps`, at
/// `price` x 10^expo USD per 10^decimals raw units. `None`: no price, or it does not fit.
pub fn tokens_out(value: u64, bps: u16, price: u64, expo: i8, decimals: u8) -> Option<u64> {
    // value / 10^6 * bps / 10^4 * 10^decimals / (price * 10^expo), in a single division.
    let shift = i32::from(decimals) - i32::from(expo) - i32::from(USDC_DECIMALS) - 4;
    let scale = 10u128.checked_pow(shift.unsigned_abs())?;
    let (up, down) = if shift >= 0 { (scale, 1) } else { (1, scale) };
    let numerator = u128::from(value).checked_mul(u128::from(bps))?.checked_mul(up)?;
    numerator.checked_div(u128::from(price).checked_mul(down)?)?.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bonk_sized_price_keeps_its_precision() {
        // 25 USDC x 88% = 22 USD at 0.0000019 USD, 5 decimals: 11,578,947.36842 tokens.
        assert_eq!(tokens_out(25_000_000, 8_800, 1_900_000, -12, 5), Some(1_157_894_736_842));
        // The same price with three more digits, and a price that only differs there.
        assert_eq!(tokens_out(25_000_000, 8_800, 1_900_000_000, -15, 5), Some(1_157_894_736_842));
        assert_eq!(tokens_out(25_000_000, 8_800, 1_900_123_456, -15, 5), Some(1_157_819_505_386));
    }

    #[test]
    fn a_stock_price_and_rounding_down() {
        // 75 USDC x 88% = 66 USD at 412.37 USD, 8 decimals: 0.160050440...
        assert_eq!(tokens_out(75_000_000, 8_800, 412_370_000_000_000, -12, 8), Some(16_005_044));
        assert_eq!(tokens_out(1, 1, 1, 0, 0), Some(0), "dust pays nothing");
        assert_eq!(tokens_out(3_000_000, 10_000, 2, 0, 0), Some(1), "1.5 tokens pay one");
        assert_eq!(usdc_out(15_000_000, 8_500), Some(12_750_000));
        assert_eq!(usdc_out(1, 9_999), Some(0));
        assert_eq!(usdc_out(u64::MAX, 10_000), Some(u64::MAX));
    }

    #[test]
    fn no_price_or_no_room_is_none_not_a_panic() {
        assert_eq!(tokens_out(1, 1, 0, -12, 5), None);
        assert_eq!(tokens_out(u64::MAX, 10_000, 1, MIN_EXPO, MAX_DECIMALS), None);
        // A million dollars at the extreme exponent and decimals still computes.
        assert!(tokens_out(1_000_000_000_000, 10_000, u64::MAX, MIN_EXPO, MAX_DECIMALS).is_some());
    }

    #[test]
    fn the_band_widens_by_the_hour_since_its_anchor() {
        for (hours, allowed) in [(-1, 1_300), (0, 1_300), (1, 1_300), (2, 1_600), (3, 1_900)] {
            assert!(within_band(1_000, allowed, 3_000, hours * BAND_PERIOD_SECS), "{hours}");
            assert!(!within_band(1_000, allowed + 1, 3_000, hours * BAND_PERIOD_SECS), "{hours}");
        }
        assert!(!within_band(1_000, 1_301, 3_000, 2 * BAND_PERIOD_SECS - 1));
        assert!(within_band(u64::MAX, 1, u16::MAX, i64::MAX), "no overflow");
    }

    #[test]
    fn the_band_is_inclusive_both_ways() {
        assert!(within_bps(1_000, 1_100, 1_000) && within_bps(1_000, 900, 1_000));
        assert!(!within_bps(1_000, 1_101, 1_000) && !within_bps(1_000, 899, 1_000));
        assert!(within_bps(u64::MAX, u64::MAX, u64::MAX));
    }
}
