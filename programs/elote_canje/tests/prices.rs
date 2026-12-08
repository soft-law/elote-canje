//! What a price must satisfy to be posted, and to be used by `cambiar`.
mod common;
use common::*;

const HOUR: i64 = 3_600;

#[test]
fn only_the_feeder_posts_and_only_inside_the_bounds() {
    let mut env = Env::new();
    let meme = env.meme;
    let thief = env.player();
    refused(env.send(&[env.post_ix(&thief.pubkey(), &meme, env.price(&meme, MEME_PRICE))], &[&thief]), E::NotFeeder);
    env.warp(1);
    env.admin_send(&[env.limits_ix(&meme, Limits { min_price: 1_000_000, max_price: 3_000_000, ..limits() })]).unwrap();
    for bad in [0, 999_999, 3_000_001] {
        refused(env.post(&meme, bad), E::PriceOutOfBounds);
    }
    env.post(&meme, 1_000_000).unwrap();
}

#[test]
fn posting_often_gains_one_step_an_hour_plus_one() {
    let mut env = Env::new();
    let meme = env.meme;
    let up = |p: u64| p / 10 * 13;
    env.warp(1);
    refused(env.post(&meme, up(MEME_PRICE) + 1), E::PriceJump);
    refused(env.post(&meme, MEME_PRICE / 10 * 7 - 1), E::PriceJump);
    env.post(&meme, up(MEME_PRICE)).unwrap();
    env.warp(60);
    refused(env.post(&meme, up(MEME_PRICE) + 1), E::PriceJump); // still measured from the anchor
    env.warp(HOUR);
    env.post(&meme, up(MEME_PRICE)).unwrap(); // re-anchors
    env.warp(1);
    env.post(&meme, up(up(MEME_PRICE))).unwrap();
}

/// A crash past the band is accepted hours later with no authority involved, always in bounds.
#[test]
fn a_real_move_past_the_band_recovers_alone_within_the_bounds() {
    let mut env = Env::new();
    let meme = env.meme;
    env.warp(1);
    env.admin_send(&[env.limits_ix(&meme, Limits { min_price: MEME_PRICE / 4, ..limits() })]).unwrap();
    env.post(&meme, MEME_PRICE).unwrap();
    let crash = MEME_PRICE / 2;
    let (p, v) = env.winner(BOTTLE);
    env.warp(2 * HOUR - 1);
    refused(env.post(&meme, crash), E::PriceJump);
    refused(env.cambiar(&p, &v, &meme, 0), E::StalePrice); // nothing is paid at the old price
    env.warp(1);
    env.post(&meme, crash).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
    env.warp(1_000 * HOUR);
    refused(env.post(&meme, MEME_PRICE / 4 - 1), E::PriceOutOfBounds);
}

#[test]
fn the_authority_can_drop_a_price_and_start_over() {
    let mut env = Env::new();
    let meme = env.meme;
    let (p, v) = env.winner(BOTTLE);
    env.warp(1);
    env.admin_send(&[env.limits_ix(&meme, limits())]).unwrap();
    refused(env.cambiar(&p, &v, &meme, 0), E::StalePrice);
    env.post(&meme, MEME_PRICE * 20).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
}

#[test]
fn the_time_of_a_price_moves_forward_and_is_never_the_future() {
    let mut env = Env::new();
    let meme = env.meme;
    env.warp(1_000);
    let now = env.now();
    let mut at = |t: i64| env.post_raw(&meme, Price { observed_at: t, ..env.price(&meme, MEME_PRICE) });
    refused(at(now + 61), E::PriceTime);
    refused(at(now - 601), E::PriceTime);
    refused(at(i64::MIN), E::PriceTime);
    at(now - 600).unwrap();
    refused(at(now - 600), E::PriceTime);
    at(now + 60).unwrap();
    assert_eq!(env.read::<desk::Activo>(&env.activo(&meme)).unwrap().price.observed_at, now, "clamped");
}

#[test]
fn cambiar_refuses_a_stale_price_and_an_inactive_asset() {
    let mut env = Env::new();
    let meme = env.meme;
    let (p, v) = env.winner(BOTTLE);
    env.warp(601);
    refused(env.cambiar(&p, &v, &meme, 0), E::StalePrice);
    env.admin_send(&[env.limits_ix(&meme, Limits { active: false, ..limits() })]).unwrap();
    env.post(&meme, MEME_PRICE).unwrap();
    refused(env.cambiar(&p, &v, &meme, 0), E::AssetInactive);
    env.admin_send(&[env.limits_ix(&meme, limits())]).unwrap();
    env.warp(1);
    env.post(&meme, MEME_PRICE).unwrap();
    env.warp(600);
    env.cambiar(&p, &v, &meme, 0).unwrap();
}

/// A split or a dividend changes the multiplier, at once or on a schedule: the old price stops working.
#[test]
fn a_changed_multiplier_stops_cambiar_until_the_next_price() {
    let mut env = Env::new();
    let stock = env.stock;
    let (p, v) = env.winner(BOTTLE);
    let at = env.now() + 100;
    env.set_multiplier(&stock, 2.5, at);
    env.warp(99);
    env.post(&stock, STOCK_PRICE).unwrap();
    env.warp(1);
    refused(env.cambiar(&p, &v, &stock, 0), E::MultiplierMismatch);
    refused(env.post(&stock, STOCK_PRICE), E::MultiplierMismatch);
    env.post_raw(&stock, Price { multiplier_bits: 2.5f64.to_bits(), ..env.price(&stock, STOCK_PRICE) }).unwrap();
    env.cambiar(&p, &v, &stock, 0).unwrap();
}

/// Off at zero (the default here, with liquidity 0 and no reference); on, they hold.
#[test]
fn the_liquidity_floor_and_the_premium_limit_are_optional() {
    let mut env = Env::new();
    let stock = env.stock;
    let (p, v) = env.winner(BOTTLE);
    env.admin_send(&[env.limits_ix(&stock, Limits { min_liquidity_usd: 1_000, max_premium_bps: 200, ..limits() })]).unwrap();
    for (liquidity_usd, reference, refusal) in [
        (999, STOCK_PRICE, Some(E::LowLiquidity)),
        (1_000, 0, Some(E::PremiumTooHigh)),
        (1_000, STOCK_PRICE / 100 * 103, Some(E::PremiumTooHigh)),
        (1_000, STOCK_PRICE / 100 * 97, Some(E::PremiumTooHigh)),
        (1_000, STOCK_PRICE / 100 * 101, None),
    ] {
        env.warp(1);
        env.post_raw(&stock, Price { liquidity_usd, reference, ..env.price(&stock, STOCK_PRICE) }).unwrap();
        match refusal {
            Some(e) => refused(env.cambiar(&p, &v, &stock, 0), e),
            None => drop(env.cambiar(&p, &v, &stock, 0).unwrap()),
        }
    }
}

/// The desk's multiplier is the one Token-2022 itself uses, at the second of the switch and around it.
#[test]
fn the_multiplier_switches_at_the_same_second_as_token_2022() {
    for (dt, m) in [(99, MULTIPLIER), (100, 2.5), (101, 2.5)] {
        let mut env = Env::new();
        let stock = env.stock;
        let at = env.now() + 100;
        env.set_multiplier(&stock, 2.5, at);
        env.warp(dt);
        let ui = anchor_spl::token_2022::spl_token_2022::instruction::amount_to_ui_amount(&TOKEN_2022, &stock.mint, 100_000_000)
            .unwrap();
        let r = env.admin_send(&[ui]).unwrap();
        assert_eq!(String::from_utf8(r.return_data.data).unwrap(), m.to_string());
        for x in [MULTIPLIER, 2.5] {
            let pr = Price { multiplier_bits: x.to_bits(), ..env.price(&stock, STOCK_PRICE) };
            assert_eq!(env.post_raw(&stock, pr).is_ok(), x == m, "{dt} {x}");
        }
    }
}
