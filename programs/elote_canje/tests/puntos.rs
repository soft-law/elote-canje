//! Points: earned on product swaps, spent on pulls of the real gacha and on the boost.
mod common;
use common::*;

/// One bottle pays a pull at this rate: 25 USDC x 100% / 0.05 = 500 points.
const GENEROSO: ConfigPuntos = ConfigPuntos { vender_bps: 10_000, cambiar_bps: 10_000, ..PUNTOS };

/// A player with `n` points from bottles sold at `config`'s rates (500 each at `GENEROSO`).
fn con_saldo(env: &mut Env, bottles: usize) -> Keypair {
    let p = env.player();
    let vales = env.pack(&p, &vec![BOTTLE; bottles], bottles as u8);
    for v in &vales {
        env.vender(&p, v, 0).unwrap();
        env.acreditar(&p, v).unwrap();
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
    env.tirar(&p, 1).unwrap();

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
