//! Opening, configuring, arming and withdrawing.
mod common;
use anchor_spl::token_2022::spl_token_2022::extension::ExtensionType as X;
use common::*;

#[test]
fn only_the_machines_authority_opens_its_desk() {
    let mut env = Env::bare();
    let thief = env.player();
    refused(env.send(&[env.init_mesa_ix(&thief.pubkey())], &[&thief]), E::NotAuthority);
    // Nor with a look-alike machine that another program owns.
    let mut fake = env.svm.get_account(&env.machine).unwrap();
    fake.data[8..40].copy_from_slice(thief.pubkey().as_ref());
    fake.owner = TOKEN;
    let real = std::mem::replace(&mut env.machine, Pubkey::new_unique());
    env.mesa = mesa_of(&env.machine);
    env.svm.set_account(env.machine, fake).unwrap();
    refused(env.send(&[env.init_mesa_ix(&thief.pubkey())], &[&thief]), E::InvalidMachine);
    (env.machine, env.mesa) = (real, mesa_of(&real));
    // Lamports sent first to the addresses do not block them.
    for at in [env.mesa, env.activo(&env.meme), env.vault(&env.meme)] {
        env.svm.airdrop(&at, 1_000_000).unwrap();
    }
    env.admin_send(&[env.init_mesa_ix(&env.admin.pubkey()), env.registrar_ix(&env.meme, limits())]).unwrap();
    let mesa = env.state();
    assert_eq!((mesa.authority, mesa.machine, mesa.collection), (env.admin.pubkey(), real, gacha::collection(&real)));
    assert_eq!((mesa.armed, mesa.paused, mesa.terms), (false, false, TERMS));
    assert_eq!(code(env.admin_send(&[env.init_mesa_ix(&env.admin.pubkey())])), 0, "once");
}

#[test]
fn every_admin_instruction_needs_the_authority() {
    let mut env = Env::new();
    let thief = env.player();
    let k = thief.pubkey();
    env.mint_to(&env.meme.clone(), &k, 1);
    let ixs = [
        env.pausar_ix(true),
        env.set_tier_ix(0, TierKind::Unset),
        env.terms_ix(TERMS),
        env.limits_ix(&env.meme, limits()),
        env.retirar_ix(&k, &env.meme, 1),
        env.armar_ix(),
    ];
    for mut i in ixs {
        i.accounts[0].pubkey = k;
        refused(env.send(&[i], &[&thief]), E::NotAuthority);
    }
    let coin = env.new_mint(TOKEN, 5, &[]);
    let mut i = env.registrar_ix(&coin, limits());
    i.accounts[0].pubkey = k;
    refused(env.send(&[i], &[&thief]), E::NotAuthority);
}

#[test]
fn mints_with_rules_the_desk_cannot_honour_are_refused() {
    let mut env = Env::configured();
    for e in [X::TransferFeeConfig, X::TransferHook, X::MintCloseAuthority] {
        let coin = env.new_mint(TOKEN_2022, 6, &[e]);
        refused(env.admin_send(&[env.registrar_ix(&coin, limits())]), E::MintNotAllowed);
    }
    let coin = env.new_mint(TOKEN, 5, &[]);
    for bad in [
        Limits { min_price: 0, ..limits() },
        Limits { min_price: 2, max_price: 1, ..limits() },
        Limits { max_jump_bps: 0, ..limits() },
    ] {
        refused(env.admin_send(&[env.registrar_ix(&coin, bad)]), E::InvalidConfig);
    }
    for bad in [Terms { vender_bps: 10_001, ..TERMS }, Terms { cambiar_bps: 0, ..TERMS }, Terms { window_secs: 0, ..TERMS }] {
        refused(env.admin_send(&[env.terms_ix(bad)]), E::InvalidConfig);
    }
    refused(env.admin_send(&[env.set_tier_ix(6, TierKind::Unset)]), E::InvalidTier);
    refused(env.admin_send(&[env.set_tier_ix(0, TierKind::Physical { value: 0 })]), E::InvalidTier);
}

#[test]
fn armar_needs_an_open_machine_every_tier_and_every_promised_unit() {
    let mut env = Env::configured();
    let me = env.admin.pubkey();
    let [usdc, meme, stock] = env.needs();
    env.fund(&usdc.0, usdc.1);
    env.fund(&meme.0, meme.1);
    env.fund(&stock.0, stock.1 - 1);
    refused(env.admin_send(&[env.armar_ix()]), E::MachineIsDraft);
    let open = gacha::open(&me, &env.machine);
    refused(env.admin_send(&[open.clone(), env.armar_ix()]), E::ReserveShort);
    assert_eq!(env.svm.get_account(&env.machine).unwrap().data[152], 0, "open was rolled back with it");
    env.fund(&stock.0, 1);
    refused(env.admin_send(&[open.clone(), env.armar_with(&[meme.0, stock.0])]), E::WrongAssetList);
    refused(env.admin_send(&[open.clone(), env.armar_with(&[usdc.0, meme.0, stock.0, meme.0])]), E::WrongAssetList);
    let mut swapped = env.armar_ix();
    swapped.accounts[4].pubkey = env.vault(&meme.0);
    refused(env.admin_send(&[open.clone(), swapped]), E::WrongAssetList);
    refused(env.admin_send(&[env.set_tier_ix(3, TierKind::Unset), open.clone(), env.armar_ix()]), E::TierNotConfigured);
    // Before arming everything is free.
    env.admin_send(&[env.retirar_ix(&me, &meme.0, meme.1)]).unwrap();
    env.admin_send(&[env.fondear_ix(&me, &meme.0, meme.1)]).unwrap();

    env.admin_send(&[open, env.armar_ix()]).unwrap();
    for (coin, amount) in env.needs() {
        assert_eq!(env.reserved(&coin), amount);
    }
    let mesa = env.state();
    assert_eq!((mesa.armed, mesa.tier_count), (true, 4));
    assert_eq!(mesa.tiers.map(|t| t.cap), [4, 3, 2, 2, 0, 0]);
}

#[test]
fn nothing_is_paid_before_arming() {
    let mut env = Env::configured();
    env.admin_send(&[gacha::open(&env.admin.pubkey(), &env.machine)]).unwrap();
    env.fund(&env.meme.clone(), MEME_AMOUNT);
    let (p, v) = env.winner(MEME);
    refused(env.cobrar(&p, &v, &env.meme.clone()), E::NotArmed);
}

#[test]
fn arming_freezes_tiers_and_terms_but_not_the_feeder() {
    let mut env = Env::new();
    refused(env.admin_send(&[env.set_tier_ix(0, TierKind::Unset)]), E::AlreadyArmed);
    refused(env.admin_send(&[env.terms_ix(TERMS)]), E::AlreadyArmed);
    refused(env.admin_send(&[env.armar_ix()]), E::AlreadyArmed);
    let feeder = Some(Pubkey::new_unique());
    env.admin_send(&[ix(env.admin_accounts(), desk::instruction::ConfigurarMesa { feeder, terms: None })]).unwrap();
    refused(env.post(&env.meme.clone(), MEME_PRICE), E::NotFeeder);
}

#[test]
fn retirar_takes_the_free_part_and_not_one_unit_more() {
    let mut env = Env::tight();
    let me = env.admin.pubkey();
    for c in [env.usdc, env.meme, env.stock] {
        refused(env.admin_send(&[env.retirar_ix(&me, &c, 1)]), E::NotEnoughFree);
        // Anyone can add inventory.
        let friend = env.player();
        env.mint_to(&c, &friend.pubkey(), 70);
        env.send(&[env.fondear_ix(&friend.pubkey(), &c, 70)], &[&friend]).unwrap();
        refused(env.admin_send(&[env.retirar_ix(&me, &c, 71)]), E::NotEnoughFree);
        env.admin_send(&[env.retirar_ix(&me, &c, 70)]).unwrap();
    }
}
