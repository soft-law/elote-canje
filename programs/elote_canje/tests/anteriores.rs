//! The upgrade leaves every existing client working: the instructions, accounts, types, events and
//! error codes of the deployed program (its IDL at d307d27, in `fixtures/`) are unchanged, and the
//! same instruction bytes settle vouchers before and after the new binary replaces the old one.
mod common;
use common::*;
use serde_json::Value;

fn idl(path: &str) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}. Build first: see README.md"))).unwrap()
}

fn by_name<'a>(v: &'a Value, key: &str) -> Vec<(&'a str, &'a Value)> {
    v[key].as_array().unwrap().iter().map(|x| (x["name"].as_str().unwrap(), x)).collect()
}

#[test]
fn the_deployed_interface_is_unchanged_and_points_only_add_to_it() {
    let old = idl(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/elote_canje-d307d27.json"));
    let new = idl(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/idl/elote_canje.json"));
    assert_eq!(old["address"], new["address"]);
    for key in ["instructions", "accounts", "types", "events"] {
        let now = by_name(&new, key);
        for (name, before) in by_name(&old, key) {
            let after = now.iter().find(|(n, _)| *n == name).unwrap_or_else(|| panic!("{key} {name} is gone"));
            assert_eq!(after.1, before, "{key} {name} changed");
        }
    }
    let (before, after) = (old["errors"].as_array().unwrap(), new["errors"].as_array().unwrap());
    assert_eq!(&after[..before.len()], &before[..], "existing error codes keep their numbers");
    let added: Vec<_> = by_name(&new, "instructions").into_iter().map(|(n, _)| n).filter(|n| by_name(&old, "instructions").iter().all(|(o, _)| o != n)).collect();
    assert_eq!(
        added,
        [
            "aceptar_autoridad",
            "acreditar",
            "cancelar_traspaso",
            "comprar_boost",
            "configurar_puntos",
            "init_era",
            "init_puntos",
            "liberar",
            "proponer_autoridad",
            "tirar_con_puntos"
        ]
    );
}

/// With `ELOTE_CANJE_SO_ANTERIOR`, the deployed program built for LiteSVM (v0): it settles a voucher,
/// the new binary replaces it in place, and the same instructions keep working on the same accounts.
#[test]
fn the_new_binary_takes_over_the_old_ones_accounts_in_place() {
    let Ok(anterior) = std::env::var("ELOTE_CANJE_SO_ANTERIOR") else {
        eprintln!("SKIPPED: set ELOTE_CANJE_SO_ANTERIOR to a v0 build of the deployed program");
        return;
    };
    let nuevo = std::env::var("ELOTE_CANJE_SO").unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/elote_canje.so").into());
    let mut env = Env::new();
    env.svm.add_program_from_file(desk::ID, &anterior).unwrap();
    let meme = env.meme;
    let p = env.player();
    let vales = env.pack(&p, &[BOTTLE, MEME, BOTTLE], 3);
    let before = env.vender_ix(&p.pubkey(), &vales[0], &env.usdc.clone(), 21_250_000);
    env.exit(&p, &env.usdc.clone(), before).unwrap();
    assert_eq!(code(env.acreditar(&p, &vales[0])), 101, "the old binary has no points: InstructionFallbackNotFound");
    env.warp(60);
    env.svm.add_program_from_file(desk::ID, &nuevo).unwrap();
    assert_eq!(code(env.acreditar(&p, &vales[0])), 3012, "no points at this desk yet: AccountNotInitialized");
    env.con_puntos(PUNTOS, 100 * USD);
    refused(env.acreditar(&p, &vales[0]), E::AntesDePuntos);
    // The three exits, as an old client sends them, on vouchers bought under the old binary.
    env.cobrar(&p, &vales[1], &meme).unwrap();
    env.cambiar(&p, &vales[2], &meme, 0).unwrap();
    let (q, w) = env.winner(MEZCAL);
    env.vender(&q, &w, 12_750_000).unwrap();
    assert_eq!(env.holds(&q.pubkey(), &env.usdc), 12_750_000);
    env.acreditar(&p, &vales[2]).unwrap();
    env.acreditar(&q, &w).unwrap();
    assert_eq!((env.saldo(&p.pubkey()), env.saldo(&q.pubkey())), (20, 15));
    refused(env.acreditar(&p, &vales[1]), E::NoAcredita);
}

/// With `ELOTE_CANJE_SO_DESPLEGADO`, a v0 build of the program on devnet today (e37f32d, with points
/// and without `liberar`): this build replaces it in place. A late `cambiar` the deployed build
/// settled, which freed its USDC then, is not freed again; everything else is as on a new desk.
#[test]
fn this_build_takes_over_the_deployed_ones_accounts_in_place() {
    let Ok(desplegado) = std::env::var("ELOTE_CANJE_SO_DESPLEGADO") else {
        eprintln!("SKIPPED: set ELOTE_CANJE_SO_DESPLEGADO to a v0 build of the deployed program");
        return;
    };
    let nuevo = std::env::var("ELOTE_CANJE_SO").unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/elote_canje.so").into());
    let mut env = Env::new();
    env.svm.add_program_from_file(desk::ID, &desplegado).unwrap();
    env.build_anterior = true;
    let (usdc, meme) = (env.usdc, env.meme);
    let p = env.player();
    let vales = env.pack(&p, &[BOTTLE, BOTTLE, MEME], 3);
    let reserved = env.reserved(&usdc);
    env.warp(i64::from(TERMS.window_secs) + 1);
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &vales[0], &meme, 0).unwrap();
    assert_eq!(env.reserved(&usdc), reserved - 21_250_000, "the deployed build frees on a late cambiar");
    assert_eq!(code(env.liberar(&p, &vales[1], &usdc)), 101, "the deployed build has no liberar");

    env.warp(60);
    env.svm.add_program_from_file(desk::ID, &nuevo).unwrap();
    env.build_anterior = false;
    env.init_era();
    refused(env.liberar(&p, &vales[0], &usdc), E::NadaQueLiberar);
    env.liberar(&p, &vales[1], &usdc).unwrap();
    assert_eq!(env.reserved(&usdc), reserved - 2 * 21_250_000);
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &vales[1], &meme, 0).unwrap();
    assert_eq!(env.reserved(&usdc), reserved - 2 * 21_250_000);
    env.cobrar(&p, &vales[2], &meme).unwrap();
    let (q, w) = env.winner(MEZCAL);
    env.vender(&q, &w, 12_750_000).unwrap();
}
