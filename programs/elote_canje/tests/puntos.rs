//! Points: earned on product swaps, spent on pulls of the real gacha and on the boost.
mod common;
use common::*;

/// One bottle pays a pull at this rate: 25 USDC x 100% / 0.05 = 500 points.
const GENEROSO: ConfigPuntos = ConfigPuntos { vender_bps: 10_000, cambiar_bps: 10_000, ..PUNTOS };

/// A player with the points of `bottles` bottles from bottles sold at `config`'s rates (500 each at `GENEROSO`).
fn con_saldo(env: &mut Env, bottles: usize) -> Keypair {
    let p = env.player();
    for _ in 0..bottles {
        let v = env.pack(&p, &[BOTTLE], 1)[0];
        env.vender(&p, &v, 0).unwrap();
        env.acreditar(&p, &v).unwrap();
    }
    p
}

/// The go/no-go: the desk calls the gacha's own `buy_pull` with her signature passed through.
#[test]
fn tirar_con_puntos_buys_a_real_pull_of_hers_with_the_gachas_own_buy_pull() {
    let mut env = Env::tight();
    env.con_puntos(GENEROSO, 100 * USD);
    let p = con_saldo(&mut env, 1);
    let k = p.pubkey();
    assert_eq!(env.saldo(&k), 500);
    let seller_usdc = env.seller_usdc();
    let (hers, sellers, vault) = (env.holds(&k, &env.usdc), env.balance(&seller_usdc), env.balance(&env.vault(&env.usdc)));
    let nonce = env.next_nonce(&k);
    let sent = env.tirar(&p, 1).unwrap();
    println!("tirar_con_puntos with her token account's creation: {} compute units", sent.compute_units_consumed);
    assert!(sent.compute_units_consumed < 150_000);

    assert_eq!(env.saldo(&k), 200, "300 points a pull");
    assert_eq!(env.holds(&k, &env.usdc), hers, "her USDC went through to the ticket");
    assert_eq!(env.balance(&seller_usdc), sellers + 15 * USD, "the seller got the ticket");
    assert_eq!(env.balance(&env.vault(&env.usdc)), vault - 15 * USD, "from the desk");
    let pull = gacha::pull(&env.machine, &k, nonce);
    let d = env.svm.get_account(&pull).unwrap().data;
    assert_eq!((&d[40..72], d[80], d[171]), (&k.to_bytes()[..], 0, 1), "her pull, paid, one prize");

    // The rest is a paid pull's: draw, claim, and the prize is hers.
    let now = env.now();
    gacha::fulfil(&mut env.svm, &pull, &[MEZCAL], now);
    env.send(&[gacha::claim(&k, &k, &env.machine, &pull, 0)], &[&p]).unwrap();
    let v = Vale { pull, index: 0, asset: gacha::asset(&pull, 0) };
    assert!(env.intact(&v, &k));
    env.vender(&p, &v, 0).unwrap();
    env.acreditar(&p, &v).unwrap();
    assert_eq!(env.saldo(&k), 200 + 300, "15.000001 x 100% / 0.05, rounded down");
}

const IN_USE: u32 = 0; // the System program's AccountAlreadyInUse
const ADDRESS: u32 = 2012; // Anchor's ConstraintAddress
const LIVE_PULL: u32 = 6002; // the gacha's LivePullExists
const PRICE_ABOVE_MAX: u32 = 6018; // the gacha's PriceAboveMax

#[test]
fn the_approved_rates_one_point_per_usdc_sold_and_08_exchanged() {
    let mut env = Env::new();
    env.con_puntos(PUNTOS, 100 * USD);
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[BOTTLE, MEZCAL, BOTTLE], 3);
    env.vender(&p, &vales[0], 0).unwrap();
    env.acreditar(&p, &vales[0]).unwrap();
    assert_eq!(env.saldo(&k), 25, "25 USDC sold: 25 points");
    env.vender(&p, &vales[1], 0).unwrap();
    env.acreditar(&p, &vales[1]).unwrap();
    assert_eq!(env.saldo(&k), 25 + 15, "15.000001 USDC: 15, rounded down");
    let meme = env.meme;
    env.cambiar(&p, &vales[2], &meme, 0).unwrap();
    env.acreditar(&p, &vales[2]).unwrap();
    assert_eq!(env.saldo(&k), 40 + 20, "25 USDC exchanged: 20");
    let (pts, pm) = (env.puntos(&k).unwrap(), env.pm());
    assert_eq!((pts.mesa, pts.player, pts.ganados, pts.gastados, pts.boost), (env.mesa, k, 60, 0, 0));
    assert_eq!((pm.emitidos, pm.gastados, pm.respaldo, pm.desde), (60, 0, 3 * USD, NOW), "0.05 USDC behind each point");
}

#[test]
fn anyone_may_credit_and_the_points_go_to_the_receipts_owner() {
    let mut env = Env::tight();
    env.con_puntos(PUNTOS, 100 * USD);
    let (p, v) = env.winner(BOTTLE);
    env.vender(&p, &v, 0).unwrap();
    let stranger = env.player();
    let i = env.acreditar_ix(&stranger.pubkey(), &p.pubkey(), &v);
    env.send(&[i], &[&stranger]).unwrap();
    assert_eq!((env.saldo(&p.pubkey()), env.saldo(&stranger.pubkey())), (25, 0));
    // Her points' address with someone else's receipt: the seeds do not match.
    let (q, w) = env.winner(BOTTLE);
    env.vender(&q, &w, 0).unwrap();
    let mut i = env.acreditar_ix(&q.pubkey(), &q.pubkey(), &w);
    i.accounts[5].pubkey = env.puntos_de(&p.pubkey());
    assert_eq!(code(env.send(&[i], &[&q])), 2006, "ConstraintSeeds");
}

#[test]
fn a_receipt_credits_once() {
    let mut env = Env::tight();
    env.con_puntos(PUNTOS, 100 * USD);
    let (p, v) = env.winner(BOTTLE);
    env.vender(&p, &v, 0).unwrap();
    env.acreditar(&p, &v).unwrap();
    assert_eq!(code(env.acreditar(&p, &v)), IN_USE);
    let i = env.acreditar_ix(&p.pubkey(), &p.pubkey(), &v);
    let (q, w) = env.winner(BOTTLE);
    env.vender(&q, &w, 0).unwrap();
    let j = env.acreditar_ix(&q.pubkey(), &q.pubkey(), &w);
    assert_eq!(code(env.send(&[j.clone(), j], &[&q])), IN_USE, "not twice in one transaction either");
    assert_eq!(code(env.send(&[i], &[&p])), IN_USE);
    assert_eq!((env.saldo(&p.pubkey()), env.saldo(&q.pubkey())), (25, 0));
}

#[test]
fn token_vouchers_and_swaps_before_points_earn_nothing() {
    let mut env = Env::tight();
    let (early, before) = env.winner(BOTTLE);
    env.vender(&early, &before, 0).unwrap();
    env.warp(60);
    env.con_puntos(PUNTOS, 100 * USD);
    refused(env.acreditar(&early, &before), E::AntesDePuntos);
    let (p, v) = env.winner(MEME);
    let meme = env.meme;
    env.cobrar(&p, &v, &meme).unwrap();
    refused(env.acreditar(&p, &v), E::NoAcredita);
    // A voucher not yet settled has no receipt.
    let (q, w) = env.winner(BOTTLE);
    assert_eq!(code(env.acreditar(&q, &w)), 3012, "AccountNotInitialized");
    assert_eq!(env.pm().emitidos, 0);
}

#[test]
fn credits_need_free_usdc_and_room_in_the_budget_and_wait_for_both() {
    let mut env = Env::tight();
    // 1.25 USDC of budget: one bottle (25 points) fits, a second does not.
    env.con_puntos(ConfigPuntos { tope_respaldo: 1_250_000, ..PUNTOS }, 0);
    let p = env.player();
    let vales = env.pack(&p, &[BOTTLE, BOTTLE, MEZCAL], 3);
    for v in &vales[..2] {
        env.vender(&p, v, 0).unwrap();
    }
    refused(env.acreditar(&p, &vales[0]), E::NotEnoughFree);
    env.fund(&env.usdc.clone(), 1_249_999);
    refused(env.acreditar(&p, &vales[0]), E::NotEnoughFree);
    env.fund(&env.usdc.clone(), 1);
    env.acreditar(&p, &vales[0]).unwrap();
    env.fund(&env.usdc.clone(), 10 * USD);
    refused(env.acreditar(&p, &vales[1]), E::TopeRespaldo);
    let me = env.admin.pubkey();
    env.admin_send(&[env.configurar_puntos_ix(&me, PUNTOS)]).unwrap();
    env.acreditar(&p, &vales[1]).unwrap();
    assert_eq!(env.saldo(&p.pubkey()), 50);
    // The backing is reserved: retirar takes only what is left.
    let free = 10 * USD - 1_250_000;
    refused(env.admin_send(&[env.retirar_ix(&me, &env.usdc, free + 1)]), E::NotEnoughFree);
    env.admin_send(&[env.retirar_ix(&me, &env.usdc, free)]).unwrap();
}

#[test]
fn only_the_authority_opens_and_configures_points_and_the_switch_stops_everything() {
    let mut env = Env::tight();
    let mallory = env.player();
    let m = mallory.pubkey();
    refused(env.send(&[env.init_puntos_ix(&m, PUNTOS)], &[&mallory]), E::NotAuthority);
    refused(env.admin_send(&[env.init_puntos_ix(&env.admin.pubkey(), ConfigPuntos { vender_bps: 10_001, ..PUNTOS })]), E::InvalidConfig);
    refused(env.admin_send(&[env.init_puntos_ix(&env.admin.pubkey(), ConfigPuntos { puntos_por_tiro: 0, ..PUNTOS })]), E::InvalidConfig);
    env.con_puntos(GENEROSO, 100 * USD);
    assert_eq!(code(env.admin_send(&[env.init_puntos_ix(&env.admin.pubkey(), PUNTOS)])), IN_USE);
    refused(env.send(&[env.configurar_puntos_ix(&m, ConfigPuntos { activo: false, ..GENEROSO })], &[&mallory]), E::NotAuthority);
    let p = con_saldo(&mut env, 1);
    let me = env.admin.pubkey();
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { activo: false, ..GENEROSO })]).unwrap();
    let (q, w) = env.winner(BOTTLE);
    env.vender(&q, &w, 0).unwrap();
    refused(env.acreditar(&q, &w), E::PuntosApagados);
    refused(env.tirar(&p, 1), E::PuntosApagados);
    refused(env.send(&[env.boost_ix(&p.pubkey())], &[&p]), E::PuntosApagados);
    env.admin_send(&[env.configurar_puntos_ix(&me, GENEROSO)]).unwrap();
    env.acreditar(&q, &w).unwrap();
    env.tirar(&p, 1).unwrap();
    assert_eq!(env.pm().usdc_por_punto, USDC_POR_PUNTO, "never changes");
}

#[test]
fn a_pack_of_three_costs_900_points_and_other_sizes_are_refused() {
    let mut env = Env::tight();
    env.con_puntos(GENEROSO, 100 * USD);
    let p = con_saldo(&mut env, 2);
    let k = p.pubkey();
    assert_eq!(env.saldo(&k), 1_000);
    refused(env.tirar(&p, 2), E::TiroInvalido);
    refused(env.tirar(&p, 5), E::PuntosInsuficientes);
    let nonce = env.next_nonce(&k);
    env.tirar(&p, 3).unwrap();
    assert_eq!(env.saldo(&k), 100);
    assert_eq!(env.svm.get_account(&gacha::pull(&env.machine, &k, nonce)).unwrap().data[171], 3);
    let pts = env.puntos(&k).unwrap();
    assert_eq!((pts.ganados, pts.gastados), (1_000, 900));
}

#[test]
fn a_live_pull_undoes_everything_points_included() {
    let mut env = Env::tight();
    env.con_puntos(GENEROSO, 100 * USD);
    let p = con_saldo(&mut env, 1);
    let k = p.pubkey();
    // A paid pull, not drawn yet.
    let nonce = env.next_nonce(&k);
    env.send(&[gacha::buy(&k, &env.machine, &env.seller, nonce, 1, None)], &[&p]).unwrap();
    let (vault, hers) = (env.balance(&env.vault(&env.usdc)), env.holds(&k, &env.usdc));
    assert_eq!(code(env.tirar(&p, 1)), LIVE_PULL);
    assert_eq!((env.saldo(&k), env.balance(&env.vault(&env.usdc)), env.holds(&k, &env.usdc)), (500, vault, hers));
    assert_eq!(env.pm().gastados, 0);
}

#[test]
fn a_ticket_at_another_price_spends_nothing() {
    let mut env = Env::tight();
    env.con_puntos(GENEROSO, 100 * USD);
    let p = con_saldo(&mut env, 1);
    let k = p.pubkey();
    let (vault, hers) = (env.balance(&env.vault(&env.usdc)), env.holds(&k, &env.usdc));
    let (me, machine) = (env.admin.pubkey(), env.machine);
    env.admin_send(&[gacha::set_prices(&me, &machine, SOL / 10, 16 * USD)]).unwrap();
    assert_eq!(code(env.tirar(&p, 1)), PRICE_ABOVE_MAX, "dearer: the gacha refuses");
    env.admin_send(&[gacha::set_prices(&me, &machine, SOL / 10, 14 * USD)]).unwrap();
    refused(env.tirar(&p, 1), E::TiroNoPagado);
    assert_eq!((env.saldo(&k), env.balance(&env.vault(&env.usdc)), env.holds(&k, &env.usdc)), (500, vault, hers));
    env.admin_send(&[gacha::set_prices(&me, &machine, SOL / 10, 15 * USD)]).unwrap();
    env.tirar(&p, 1).unwrap();
}

#[test]
fn another_machine_another_gacha_or_someone_elses_points_are_refused() {
    let mut env = Env::tight();
    env.con_puntos(GENEROSO, 100 * USD);
    let p = con_saldo(&mut env, 1);
    let k = p.pubkey();
    let me = env.admin.pubkey();
    let other = gacha::machine(&me, 5);
    let usdc = env.usdc.mint;
    env.admin_send(&[gacha::init_machine(&me, 5, &env.seller, &usdc, SOL / 10, 15 * USD), gacha::set_tiers(&me, &other, &CAPS), gacha::open(&me, &other)])
        .unwrap();
    env.seller_usdc();

    let mut a = env.tirar_accounts(&k);
    a.machine = other;
    a.player_state = gacha::player_state(&other, &k);
    a.pull = gacha::pull(&other, &k, 0);
    refused(env.send(&[ix(a, desk::instruction::TirarConPuntos { count: 1 })], &[&p]), E::WrongMachine);

    let mut a = env.tirar_accounts(&k);
    a.gacha_program = TOKEN;
    assert_eq!(code(env.send(&[ix(a, desk::instruction::TirarConPuntos { count: 1 })], &[&p])), ADDRESS);

    // Her points, someone else signing: the seeds and `has_one` both follow the signer.
    let mallory = env.player();
    let mut a = env.tirar_accounts(&mallory.pubkey());
    a.puntos = env.puntos_de(&k);
    let m = mallory.pubkey();
    let usdc = env.usdc;
    env.send(&[create_ata(&m, &m, &usdc)], &[&mallory]).unwrap();
    assert_eq!(code(env.send(&[ix(a, desk::instruction::TirarConPuntos { count: 1 })], &[&mallory])), 2006, "ConstraintSeeds");
    let mut b = env.boost_ix(&m);
    b.accounts[3].pubkey = env.puntos_de(&k);
    assert_eq!(code(env.send(&[b], &[&mallory])), 2006);
    // Her pull with someone else's USDC account: token::authority.
    let mut a = env.tirar_accounts(&k);
    a.player_usdc = ata(&m, &usdc);
    assert_eq!(code(env.send(&[ix(a, desk::instruction::TirarConPuntos { count: 1 })], &[&p])), 2015, "ConstraintTokenOwner");
    assert_eq!(env.saldo(&k), 500);
}

#[test]
fn the_boost_doubles_the_next_credit_within_two_thirds_of_the_spread() {
    let mut env = Env::new();
    env.con_puntos(PUNTOS, 100 * USD);
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[BOTTLE, BOTTLE, BOTTLE], 3);
    let meme = env.meme;
    assert_eq!(code(env.send(&[env.boost_ix(&k)], &[&p])), 3012, "no points yet: AccountNotInitialized");
    env.vender(&p, &vales[0], 0).unwrap();
    env.acreditar(&p, &vales[0]).unwrap();
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    assert_eq!((env.saldo(&k), env.puntos(&k).unwrap().boost), (15, 1), "10 points");
    refused(env.send(&[env.boost_ix(&k)], &[&p]), E::BoostActivo);
    // Sold: 25 x 2 = 50, exactly 2/3 of the 3.75 spread.
    env.vender(&p, &vales[1], 0).unwrap();
    env.acreditar(&p, &vales[1]).unwrap();
    assert_eq!((env.saldo(&k), env.puntos(&k).unwrap().boost), (65, 0), "used once");
    // Exchanged with a boost: 20 x 2 = 40, 2/3 of the 3.00 spread.
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    env.cambiar(&p, &vales[2], &meme, 0).unwrap();
    env.acreditar(&p, &vales[2]).unwrap();
    assert_eq!(env.saldo(&k), 55 + 40);
    assert_eq!(env.pm().gastados, 20);
}

#[test]
fn the_boost_is_capped_at_two_thirds_of_the_spread() {
    let mut env = Env::tight();
    // 1.4 points per USDC sold: a bottle earns 35; doubled, 70, above 2/3 of the 3.75 spread (50).
    env.con_puntos(ConfigPuntos { vender_bps: 700, ..PUNTOS }, 100 * USD);
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[BOTTLE, BOTTLE, MEZCAL], 3);
    env.vender(&p, &vales[0], 0).unwrap();
    env.acreditar(&p, &vales[0]).unwrap();
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    env.vender(&p, &vales[1], 0).unwrap();
    env.acreditar(&p, &vales[1]).unwrap();
    assert_eq!(env.saldo(&k), 35 - 10 + 50);
}

#[test]
fn the_points_formula() {
    use elote_canje::puntos_de;
    assert_eq!(puntos_de(25 * USD, 8_500, 500, USDC_POR_PUNTO, false), Some(25));
    assert_eq!(puntos_de(75 * USD, 8_500, 500, USDC_POR_PUNTO, true), Some(150), "Añejo doubled: 2/3 of 11.25");
    assert_eq!(puntos_de(15 * USD, 8_800, 400, USDC_POR_PUNTO, true), Some(24), "Blanco exchanged: 12 doubled");
    assert_eq!(puntos_de(25 * USD, 8_500, 10_000, USDC_POR_PUNTO, true), Some(500), "the cap never cuts below the base");
    assert_eq!(puntos_de(49_999, 8_500, 10_000, USDC_POR_PUNTO, false), Some(0));
    assert_eq!(puntos_de(u64::MAX, 0, 10_000, 1, true), Some(u64::MAX));
}

/// As the web sends them: the swap and its credit in one transaction.
#[test]
fn a_swap_and_its_credit_in_one_transaction() {
    let mut env = Env::new();
    env.con_puntos(PUNTOS, 100 * USD);
    let (usdc, meme) = (env.usdc, env.meme);
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[BOTTLE, BOTTLE, MEZCAL], 3);
    let (sell, credit) = (env.vender_ix(&k, &vales[0], &usdc, 21_250_000), env.acreditar_ix(&k, &k, &vales[0]));
    env.send(&[create_ata(&k, &k, &usdc), sell, credit], &[&p]).unwrap();
    let (swap, credit) = (env.cambiar_ix(&k, &vales[1], &meme, 0), env.acreditar_ix(&k, &k, &vales[1]));
    env.send(&[create_ata(&k, &k, &meme), swap, credit], &[&p]).unwrap();
    assert_eq!(env.saldo(&k), 25 + 20);
    // When the credit is refused, the client sends the swap alone: it never depends on the points.
    let me = env.admin.pubkey();
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { tope_respaldo: 0, ..PUNTOS })]).unwrap();
    let (sell, credit) = (env.vender_ix(&k, &vales[2], &usdc, 0), env.acreditar_ix(&k, &k, &vales[2]));
    refused(env.send(&[sell.clone(), credit], &[&p]), E::TopeRespaldo);
    assert!(env.intact(&vales[2], &k), "all or nothing");
    env.send(&[sell], &[&p]).unwrap();
}
