//! An independent review of the points change: attacks across desks, configuration churn with
//! balances outstanding, pre-funded addresses, and the boost. `Env::send` checks after every
//! transaction that USDC `reserved` = what unsettled vouchers are owed + `respaldo`, and that
//! `respaldo` = the points held x `usdc_por_punto`.
mod common;
use common::*;

const HAS_ONE: u32 = 2001; // Anchor's ConstraintHasOne
const SEEDS: u32 = 2006; // Anchor's ConstraintSeeds
const PRICE_ABOVE_MAX: u32 = 6018; // the gacha's PriceAboveMax

/// A second machine of the same authority, with its own armed desk, as trial #104 next to #4 on
/// devnet. Leaves `env` pointing at the second desk; returns (first machine, first desk).
fn second_desk(env: &mut Env, id: u32) -> (Pubkey, Pubkey) {
    let me = env.admin.pubkey();
    let (m1, d1) = (env.machine, env.mesa);
    let m2 = gacha::machine(&me, id);
    let (seller, usdc) = (env.seller, env.usdc.mint);
    env.admin_send(&[gacha::init_machine(&me, id, &seller, &usdc, SOL / 10, 15 * USD), gacha::set_tiers(&me, &m2, &CAPS)]).unwrap();
    env.machine = m2;
    env.mesa = mesa_of(&m2);
    env.admin_send(&[env.init_mesa_ix(&me)]).unwrap();
    for coin in [env.usdc, env.meme, env.stock] {
        env.admin_send(&[env.registrar_ix(&coin, limits())]).unwrap();
    }
    let kinds = [
        TierKind::Fungible { mint: env.meme.mint, amount: MEME_AMOUNT },
        TierKind::Physical { value: BOTTLE_VALUE },
        TierKind::Fungible { mint: env.stock.mint, amount: STOCK_AMOUNT },
        TierKind::Physical { value: MEZCAL_VALUE },
    ];
    let ixs: Vec<_> = kinds.iter().enumerate().map(|(i, k)| env.set_tier_ix(i as u8, *k)).collect();
    env.admin_send(&ixs).unwrap();
    for (coin, amount) in env.needs() {
        env.fund(&coin, amount);
    }
    env.admin_send(&[gacha::open(&me, &m2), env.armar_ix()]).unwrap();
    (m1, d1)
}

#[allow(clippy::too_many_arguments)]
fn acreditar_raw(payer: &Pubkey, mesa: Pubkey, puntos_mesa: Pubkey, recibo: Pubkey, puntos: Pubkey, usdc_activo: Pubkey, vault: Pubkey) -> Instruction {
    ix(
        desk::accounts::Acreditar {
            payer: *payer,
            mesa,
            puntos_mesa,
            recibo,
            acreditado: pda(&[b"acreditado", recibo.as_ref()]),
            puntos,
            usdc_activo,
            vault,
            system_program: gacha::SYSTEM_ID,
        },
        desk::instruction::Acreditar {},
    )
}

/// Refused by `has_one` or by the seeds, whichever Anchor checks first.
#[track_caller]
fn wrong_desk(r: Sent) {
    let c = code(r);
    assert!(c == HAS_ONE || c == SEEDS, "expected ConstraintHasOne or ConstraintSeeds, got {c}");
}

/// Desk #104's receipt cannot mint points at desk #4, in any combination of the two desks'
/// accounts; and points of one desk cannot buy pulls of the other.
#[test]
fn a_receipt_of_another_desk_earns_nothing_here_and_points_stay_at_their_desk() {
    let mut env = Env::tight();
    env.con_puntos(PUNTOS, 100 * USD);
    let (a_machine, a_mesa) = (env.machine, env.mesa);
    let (a_pm, a_usdc_activo, a_vault) = (env.puntos_mesa(), env.activo(&env.usdc), env.vault(&env.usdc));
    second_desk(&mut env, 104);
    env.con_puntos(PUNTOS, 100 * USD);
    let (b_mesa, b_pm, b_usdc_activo, b_vault) = (env.mesa, env.puntos_mesa(), env.activo(&env.usdc), env.vault(&env.usdc));
    let (p, v) = env.winner(BOTTLE); // a pull of machine #104
    env.vender(&p, &v, 0).unwrap();
    let k = p.pubkey();
    let recibo = recibo_of(&v.asset);
    let _ = env.acreditar_ix(&k, &k, &v); // only so that `check_reserves` counts her points
    let a_puntos = pda(&[b"puntos", a_mesa.as_ref(), k.as_ref()]);
    let b_puntos = pda(&[b"puntos", b_mesa.as_ref(), k.as_ref()]);

    // Everything of desk #4 but the receipt: `recibo.mesa` is #104.
    let i = acreditar_raw(&k, a_mesa, a_pm, recibo, a_puntos, a_usdc_activo, a_vault);
    assert_eq!(code(env.send(&[i], &[&p])), HAS_ONE);
    // Desk #104 named, but desk #4's points account: the seeds follow the desk.
    let i = acreditar_raw(&k, b_mesa, a_pm, recibo, b_puntos, b_usdc_activo, b_vault);
    wrong_desk(env.send(&[i], &[&p]));
    // Desk #104's points, but desk #4's USDC reserve and vault.
    let i = acreditar_raw(&k, b_mesa, b_pm, recibo, b_puntos, a_usdc_activo, a_vault);
    assert_eq!(code(env.send(&[i], &[&p])), HAS_ONE);
    // Her points at desk #4 under desk #104's seeds.
    let i = acreditar_raw(&k, b_mesa, b_pm, recibo, a_puntos, b_usdc_activo, b_vault);
    assert_eq!(code(env.send(&[i], &[&p])), SEEDS);
    // The right desk: 25 points at #104, none at #4.
    let i = acreditar_raw(&k, b_mesa, b_pm, recibo, b_puntos, b_usdc_activo, b_vault);
    env.send(&[i], &[&p]).unwrap();
    assert_eq!(env.saldo(&k), 25);
    assert!(env.svm.get_account(&a_puntos).is_none());

    // Points of #104 spent on machine #4: the desk must be #4's (`has_one = machine`), and then
    // its points and reserve are #4's.
    let mut t = env.tirar_accounts(&k);
    t.machine = a_machine;
    t.player_state = gacha::player_state(&a_machine, &k);
    t.pull = gacha::pull(&a_machine, &k, 0);
    assert_eq!(code(env.send(&[ix(t.clone(), desk::instruction::TirarConPuntos { count: 1 })], &[&p])), 6000 + E::WrongMachine as u32);
    t.mesa = a_mesa;
    wrong_desk(env.send(&[ix(t.clone(), desk::instruction::TirarConPuntos { count: 1 })], &[&p])); // #104's points account
    t.puntos_mesa = a_pm;
    wrong_desk(env.send(&[ix(t.clone(), desk::instruction::TirarConPuntos { count: 1 })], &[&p])); // her points are #104's
    t.puntos = pda(&[b"puntos", a_mesa.as_ref(), k.as_ref()]);
    assert_eq!(code(env.send(&[ix(t, desk::instruction::TirarConPuntos { count: 1 })], &[&p])), 3012, "she has no points at #4: AccountNotInitialized");
    assert_eq!(env.saldo(&k), 25);
}

/// Every setting changed while points are outstanding, with numbers. Only a pull whose points
/// times 0.05 equal the ticket (15 USDC) goes through; the backing follows the points exactly.
#[test]
fn configuration_churn_with_balances_outstanding_keeps_both_invariants() {
    let mut env = Env::tight();
    let generoso = ConfigPuntos { vender_bps: 10_000, cambiar_bps: 10_000, ..PUNTOS };
    env.con_puntos(generoso, 100 * USD);
    let me = env.admin.pubkey();
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[BOTTLE, BOTTLE, MEZCAL], 3);
    let vault0 = env.balance(&env.vault(&env.usdc));
    env.vender(&p, &vales[0], 0).unwrap();
    env.acreditar(&p, &vales[0]).unwrap();
    // 25 USDC x 100% / 0.05 = 500 points, 25 USDC of backing.
    assert_eq!((env.saldo(&k), env.pm().respaldo), (500, 25 * USD));

    // 200 points a pull: 10 USDC offered, the ticket is 15. The gacha refuses.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { puntos_por_tiro: 200, ..generoso })]).unwrap();
    assert_eq!(code(env.tirar(&p, 1)), PRICE_ABOVE_MAX);
    // 400 points a pull: 20 USDC paid in, 15 taken; she would keep 5. Refused.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { puntos_por_tiro: 400, ..generoso })]).unwrap();
    refused(env.tirar(&p, 1), E::TiroNoPagado);
    // 299 and 301: 14.95 and 15.05. Neither.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { puntos_por_tiro: 299, ..generoso })]).unwrap();
    assert_eq!(code(env.tirar(&p, 1)), PRICE_ABOVE_MAX);
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { puntos_por_tiro: 301, ..generoso })]).unwrap();
    refused(env.tirar(&p, 1), E::TiroNoPagado);
    assert_eq!((env.saldo(&k), env.pm().respaldo), (500, 25 * USD), "nothing moved");

    // The boost at 1 point, then rates halved: 1 point's backing (0.05) is freed.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { costo_boost: 1, ..generoso })]).unwrap();
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    assert_eq!((env.saldo(&k), env.pm().respaldo), (499, 24_950_000));
    let half = ConfigPuntos { vender_bps: 5_000, cambiar_bps: 5_000, costo_boost: 1, ..generoso };
    env.admin_send(&[env.configurar_puntos_ix(&me, half)]).unwrap();
    // Sold with the boost: 25 x 50% / 0.05 = 250, doubled 500, capped at 2/3 of the 3.75 spread = 50,
    // never below the base: 250.
    env.vender(&p, &vales[1], 0).unwrap();
    env.acreditar(&p, &vales[1]).unwrap();
    assert_eq!((env.saldo(&k), env.pm().respaldo), (749, 749 * USDC_POR_PUNTO));
    // A budget below the backing only stops credits; spending still works.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { tope_respaldo: 1, ..half })]).unwrap();
    env.vender(&p, &vales[2], 0).unwrap();
    refused(env.acreditar(&p, &vales[2]), E::TopeRespaldo);
    // Back to 300 a pull: a pack of 1 spends 300 points = 15 USDC, exactly what leaves the vault.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { tope_respaldo: 1, puntos_por_tiro: 300, ..half })]).unwrap();
    let before = env.balance(&env.vault(&env.usdc));
    env.tirar(&p, 1).unwrap();
    assert_eq!(before - env.balance(&env.vault(&env.usdc)), 15 * USD);
    assert_eq!((env.saldo(&k), env.pm().respaldo), (449, 449 * USDC_POR_PUNTO));
    // Off: nothing is spent; on again with the old budget: the third receipt credits at today's rate.
    env.admin_send(&[env.configurar_puntos_ix(&me, ConfigPuntos { activo: false, ..half })]).unwrap();
    refused(env.tirar(&p, 1), E::PuntosApagados);
    env.admin_send(&[env.configurar_puntos_ix(&me, half)]).unwrap();
    env.acreditar(&p, &vales[2]).unwrap();
    // 15.000001 x 50% / 0.05 = 150 (rounded down).
    assert_eq!((env.saldo(&k), env.pm().respaldo), (599, 599 * USDC_POR_PUNTO));
    let pm = env.pm();
    assert_eq!((pm.emitidos, pm.gastados), (500 + 250 + 150, 1 + 300));
    // What left the vault: two sales (21.25 + 21.25) and one ticket (15); the sales came from
    // the reserve, the ticket from the backing. Nothing else.
    let mezcal = 12_750_000;
    assert_eq!(vault0 - env.balance(&env.vault(&env.usdc)), 21_250_000 * 2 + mezcal + 15 * USD);
}

/// Lamports sent ahead of time to the marker's or the points' address do not block a credit.
#[test]
fn pre_funded_marker_and_points_addresses_do_not_block_a_credit() {
    let mut env = Env::tight();
    env.con_puntos(PUNTOS, 100 * USD);
    let (p, v) = env.winner(BOTTLE);
    env.vender(&p, &v, 0).unwrap();
    let recibo = recibo_of(&v.asset);
    env.svm.airdrop(&pda(&[b"acreditado", recibo.as_ref()]), 1_000_000).unwrap();
    env.svm.airdrop(&env.puntos_de(&p.pubkey()), 5_000_000).unwrap();
    env.acreditar(&p, &v).unwrap();
    assert_eq!(env.saldo(&p.pubkey()), 25);
}

/// The `boost` flag of the `PuntosAcreditados` a credit emitted.
fn boost_emitido(sent: &TransactionMetadata) -> bool {
    use anchor_lang::{AnchorDeserialize, Discriminator};
    let datos = sent.logs.iter().filter_map(|l| l.strip_prefix("Program data: ")).map(base64);
    let ev = datos.filter_map(|d| d.strip_prefix(desk::PuntosAcreditados::DISCRIMINATOR).map(<[u8]>::to_vec)).next();
    desk::PuntosAcreditados::deserialize(&mut &ev.expect("no PuntosAcreditados")[..]).unwrap().boost
}

fn base64(s: &str) -> Vec<u8> {
    let val = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    };
    let bits: Vec<u8> = s.bytes().filter(|&c| c != b'=').map(val).collect();
    bits.chunks(4)
        .flat_map(|c| {
            let n = c.iter().enumerate().fold(0u32, |n, (i, &v)| n | u32::from(v) << (18 - 6 * i));
            n.to_be_bytes()[1..c.len()].to_vec()
        })
        .collect()
}

/// Was a finding (low): `acreditar` is permissionless and spent the receipt owner's boost whoever
/// paid. A stranger who credited her small, not yet credited receipt after she bought the boost
/// spent it there, not on the swap she bought it for. Receipts are left uncredited by every old
/// client and whenever a credit is refused, so such receipts exist. Now only her own credit uses it.
#[test]
fn a_stranger_cannot_spend_her_boost_on_a_receipt_she_did_not_choose() {
    let mut env = Env::new();
    env.con_puntos(PUNTOS, 100 * USD);
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[BOTTLE, MEZCAL, BOTTLE], 3);
    env.vender(&p, &vales[0], 0).unwrap();
    env.acreditar(&p, &vales[0]).unwrap();
    // A Mezcal sold through an old client: no credit.
    env.vender(&p, &vales[1], 0).unwrap();
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    assert_eq!(env.saldo(&k), 15);
    let mallory = env.player();
    let i = env.acreditar_ix(&mallory.pubkey(), &k, &vales[1]);
    let sent = env.send(&[i], &[&mallory]).unwrap();
    // The Mezcal earns its base 15, the points still hers; the boost waits.
    assert_eq!((env.saldo(&k), env.puntos(&k).unwrap().boost, env.saldo(&mallory.pubkey())), (30, 1, 0));
    assert!(!boost_emitido(&sent));
    // She bought the boost for the next Bottle: 25 x 2 = 50.
    env.vender(&p, &vales[2], 0).unwrap();
    let sent = env.acreditar(&p, &vales[2]).unwrap();
    assert_eq!((env.saldo(&k), env.puntos(&k).unwrap().boost), (15 + 15 + 50, 0));
    assert!(boost_emitido(&sent));
}

/// Her own credit uses the boost when she is the instruction's `payer`, even if a sponsor pays the
/// transaction's fee; a sponsor as `payer` does not use it.
#[test]
fn her_own_credit_uses_her_boost_whoever_pays_the_fee() {
    let mut env = Env::new();
    env.con_puntos(PUNTOS, 100 * USD);
    let p = env.player();
    let k = p.pubkey();
    let sponsor = env.player();
    let vales = env.pack(&p, &[BOTTLE, MEZCAL, BOTTLE], 3);
    env.vender(&p, &vales[0], 0).unwrap();
    env.acreditar(&p, &vales[0]).unwrap();
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    // The sponsor pays the fee and signs; she is the `payer`. The Mezcal
    // doubled: 15 x 2 = 30, exactly 2/3 of its 2.25 spread.
    env.vender(&p, &vales[1], 0).unwrap();
    let i = env.acreditar_ix(&k, &k, &vales[1]);
    let sent = env.send(&[i], &[&sponsor, &p]).unwrap();
    assert_eq!((env.saldo(&k), env.puntos(&k).unwrap().boost), (15 + 30, 0));
    assert!(boost_emitido(&sent));
    // A boost again, and the sponsor as the `payer` too: base points, the boost kept.
    env.send(&[env.boost_ix(&k)], &[&p]).unwrap();
    env.vender(&p, &vales[2], 0).unwrap();
    let i = env.acreditar_ix(&sponsor.pubkey(), &k, &vales[2]);
    let sent = env.send(&[i], &[&sponsor]).unwrap();
    assert_eq!((env.saldo(&k), env.puntos(&k).unwrap().boost), (35 + 25, 1));
    assert!(!boost_emitido(&sent));
}
