//! `liberar`: a voucher's reserve is freed once, and only when no exit can still claim it.
mod common;
use common::*;

const BOTTLE_OUT: u64 = 21_250_000;
const WINDOW: i64 = TERMS.window_secs as i64;

/// The desk with prices, free tokens and the era recorded.
fn env() -> Env {
    let mut env = Env::new();
    env.init_era();
    env
}

#[test]
fn a_product_past_its_window_frees_its_usdc_once_and_can_still_be_exchanged() {
    let mut env = env();
    let (usdc, meme) = (env.usdc, env.meme);
    let (p, v) = env.winner(BOTTLE);
    let anyone = env.player();
    let reserved = env.reserved(&usdc);
    env.warp(WINDOW);
    refused(env.liberar(&anyone, &v, &usdc), E::NadaQueLiberar);
    env.warp(1);
    refused(env.liberar(&anyone, &v, &meme), E::WrongMint);
    env.liberar(&anyone, &v, &usdc).unwrap();
    assert_eq!(env.reserved(&usdc), reserved - BOTTLE_OUT);
    assert_eq!(env.state().tiers[usize::from(BOTTLE)].settled, 0, "the voucher is alive");
    assert!(env.liberar(&anyone, &v, &usdc).is_err(), "once");
    // The freed USDC is the authority's to take; not a unit more.
    let admin = env.admin.pubkey();
    env.admin_send(&[create_ata(&admin, &admin, &usdc), env.retirar_ix(&admin, &usdc, BOTTLE_OUT)]).unwrap();
    refused(env.admin_send(&[env.retirar_ix(&admin, &usdc, 1)]), E::NotEnoughFree);
    // The voucher still has its other exit, which frees nothing more.
    refused(env.vender(&p, &v, 0), E::WindowClosed);
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
    assert_eq!(env.reserved(&usdc), reserved - BOTTLE_OUT);
    assert_eq!(env.state().tiers[usize::from(BOTTLE)].settled, 1);
}

#[test]
fn a_late_cambiar_frees_nothing_until_liberar() {
    let mut env = env();
    let (usdc, meme) = (env.usdc, env.meme);
    let (p, v) = env.winner(BOTTLE);
    let reserved = env.reserved(&usdc);
    env.warp(WINDOW + 1);
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
    assert_eq!(env.reserved(&usdc), reserved);
    env.liberar(&p, &v, &usdc).unwrap();
    assert_eq!(env.reserved(&usdc), reserved - BOTTLE_OUT);
    assert_eq!(env.state().tiers[usize::from(BOTTLE)].settled, 1);
    assert!(env.liberar(&p, &v, &usdc).is_err(), "once");
}

#[test]
fn what_an_exit_already_freed_is_not_freed_again() {
    let mut env = env();
    let (usdc, meme) = (env.usdc, env.meme);
    let (p, sold) = env.winner(BOTTLE);
    let (q, swapped) = env.winner(BOTTLE);
    let (r, paid) = env.winner(MEME);
    env.vender(&p, &sold, 0).unwrap();
    env.cambiar(&q, &swapped, &meme, 0).unwrap();
    env.cobrar(&r, &paid, &meme).unwrap();
    env.warp(WINDOW + 1);
    refused(env.liberar(&p, &sold, &usdc), E::NadaQueLiberar);
    refused(env.liberar(&q, &swapped, &usdc), E::NadaQueLiberar);
    refused(env.liberar(&r, &paid, &meme), E::NadaQueLiberar);
}

#[test]
fn a_voucher_burned_at_the_gacha_frees_its_reserve_and_counts_as_settled() {
    let mut env = env();
    let (usdc, meme) = (env.usdc, env.meme);
    let (p, bottle) = env.winner(BOTTLE);
    let (q, token) = env.winner(MEME);
    let (usdc_before, meme_before) = (env.reserved(&usdc), env.reserved(&meme));
    // Alive, a token voucher never frees; a product not before its window closes.
    refused(env.liberar(&q, &token, &meme), E::NadaQueLiberar);
    refused(env.liberar(&p, &bottle, &usdc), E::NadaQueLiberar);
    env.send(&[gacha::redeem(&p.pubkey(), &env.machine, &bottle.pull, 0)], &[&p]).unwrap();
    env.send(&[gacha::redeem(&q.pubkey(), &env.machine, &token.pull, 0)], &[&q]).unwrap();
    // What `core_asset::is_burned` expects of the real Core binary.
    let left = env.svm.get_account(&bottle.asset).unwrap();
    assert_eq!((left.owner, left.data.as_slice()), (gacha::CORE_ID, &[0u8][..]));
    refused(env.liberar(&q, &token, &usdc), E::WrongMint);
    env.liberar(&q, &token, &meme).unwrap();
    env.liberar(&q, &bottle, &usdc).unwrap();
    assert_eq!(env.reserved(&meme), meme_before - MEME_AMOUNT);
    assert_eq!(env.reserved(&usdc), usdc_before - BOTTLE_OUT);
    let tiers = env.state().tiers;
    assert_eq!((tiers[usize::from(MEME)].settled, tiers[usize::from(BOTTLE)].settled), (1, 1));
    assert!(env.liberar(&q, &token, &meme).is_err(), "once");
}

#[test]
fn a_prize_not_claimed_yet_frees_nothing() {
    let mut env = env();
    let (usdc, meme) = (env.usdc, env.meme);
    let p = env.player();
    let vales = env.pack(&p, &[BOTTLE, MEME, MEME], 0);
    env.warp(WINDOW + 1);
    refused(env.liberar(&p, &vales[0], &usdc), E::NotClaimed);
    refused(env.liberar(&p, &vales[1], &meme), E::NotClaimed);
    // Claimed late, the token voucher is still paid in full.
    for i in 0..3 {
        env.send(&[gacha::claim(&p.pubkey(), &p.pubkey(), &env.machine, &vales[0].pull, i)], &[&p]).unwrap();
    }
    refused(env.liberar(&p, &vales[1], &meme), E::NadaQueLiberar);
    env.cobrar(&p, &vales[1], &meme).unwrap();
}

/// A `cambiar` receipt from before the era was written by a build that freed the reserve itself.
#[test]
fn a_late_cambiar_from_before_the_era_is_not_freed() {
    let mut env = Env::new();
    let (usdc, meme) = (env.usdc, env.meme);
    let (p, v) = env.winner(BOTTLE);
    env.warp(WINDOW + 1);
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
    assert!(env.liberar(&p, &v, &usdc).is_err(), "no era yet");
    env.warp(1);
    env.init_era();
    refused(env.liberar(&p, &v, &usdc), E::NadaQueLiberar);
}
