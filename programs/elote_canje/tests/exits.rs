//! The three exits: what they pay and what they refuse.
mod common;
use common::*;

const IN_USE: u32 = 0; // the System program's AccountAlreadyInUse
const HAS_ONE: u32 = 2001;
const TOKEN_OWNER: u32 = 2015;

#[test]
fn cobrar_pays_the_fixed_amount_burns_the_voucher_and_leaves_a_receipt() {
    let mut env = Env::tight();
    for (tier, coin, amount) in [(MEME, env.meme, MEME_AMOUNT), (STOCK, env.stock, STOCK_AMOUNT)] {
        let (p, v) = env.winner(tier);
        let before = env.reserved(&coin);
        env.cobrar(&p, &v, &coin).unwrap();
        assert_eq!(env.holds(&p.pubkey(), &coin), amount);
        assert_eq!(env.reserved(&coin), before - amount);
        assert_eq!(env.svm.get_account(&v.asset).unwrap().data, [0], "burned");
        let r: desk::Recibo = env.read(&recibo_of(&v.asset)).unwrap();
        assert_eq!((r.mesa, r.asset, r.owner, r.mint), (env.mesa, v.asset, p.pubkey(), coin.mint));
        assert_eq!((r.amount, r.tier, r.exit, r.settled_at), (amount, tier, Exit::Cobrar, NOW));
        assert_eq!(env.state().tiers[usize::from(tier)].settled, 1);
    }
}

#[test]
fn vender_pays_the_rate_rounded_down() {
    let mut env = Env::tight();
    for (tier, amount) in [(BOTTLE, 21_250_000), (MEZCAL, 12_750_000)] {
        let (p, v) = env.winner(tier);
        refused(env.vender(&p, &v, amount + 1), E::BelowMinOut);
        env.vender(&p, &v, amount).unwrap();
        assert_eq!(env.holds(&p.pubkey(), &env.usdc), amount);
        assert_eq!(env.read::<desk::Recibo>(&recibo_of(&v.asset)).unwrap().exit, Exit::Vender);
    }
}

#[test]
fn cambiar_pays_free_inventory_at_the_posted_price_and_frees_the_usdc() {
    let mut env = Env::new();
    // 25 USDC x 88% = 22 USD.
    let meme = 1_157_894_736_842; // at 0.0000019, 5 decimals
    let stock = 5_335_014; // at 412.37 per raw token, 8 decimals
    for (coin, amount) in [(env.meme, meme), (env.stock, stock)] {
        let (p, v) = env.winner(BOTTLE);
        let (usdc, reserved) = (env.reserved(&env.usdc), env.reserved(&coin));
        refused(env.cambiar(&p, &v, &coin, amount + 1), E::BelowMinOut);
        env.cambiar(&p, &v, &coin, amount).unwrap();
        assert_eq!(env.holds(&p.pubkey(), &coin), amount);
        assert_eq!(env.reserved(&coin), reserved, "other people's vouchers are untouched");
        assert_eq!(env.reserved(&env.usdc), usdc - 21_250_000);
        assert_eq!(env.read::<desk::Recibo>(&recibo_of(&v.asset)).unwrap().exit, Exit::Cambiar);
    }
    let me = env.admin.pubkey();
    refused(env.admin_send(&[env.retirar_ix(&me, &env.usdc, 42_500_001)]), E::NotEnoughFree);
    env.admin_send(&[env.retirar_ix(&me, &env.usdc, 42_500_000)]).unwrap();
}

/// The extra extensions issuers put on tokenized stocks: an empty transfer hook, accounts born
/// initialized, confidential transfers.
#[test]
fn a_mint_with_a_stock_issuers_extensions_is_accepted_and_paid() {
    use anchor_spl::token_2022::spl_token_2022::extension::ExtensionType as X;
    let mut env = Env::new();
    let coin = env.new_mint(
        TOKEN_2022,
        8,
        &[X::DefaultAccountState, X::TransferHook, X::ConfidentialTransferMint, X::Pausable, X::PermanentDelegate],
    );
    env.admin_send(&[env.registrar_ix(&coin, limits())]).unwrap();
    env.fund(&coin, 10_000_000);
    env.post(&coin, STOCK_PRICE).unwrap();
    let (p, v) = env.winner(BOTTLE);
    env.cambiar(&p, &v, &coin, 0).unwrap();
    assert_eq!(env.holds(&p.pubkey(), &coin), 5_335_014);
}

/// CoinGecko prices one DISPLAYED token. The feeder posts that times the multiplier, and what the
/// player sees in the wallet times the market price is the promised value.
#[test]
fn a_scaled_token_pays_the_right_value_in_dollars() {
    let mut env = Env::new();
    let stock = env.stock;
    env.admin_send(&[env.limits_ix(&stock, limits())]).unwrap();
    for multiplier in [1.25f64, 10.0] {
        env.warp(1);
        env.set_multiplier(&stock, multiplier, 0);
        env.admin_send(&[env.limits_ix(&stock, limits())]).unwrap();
        let displayed_price = 400.0;
        let raw_price = (displayed_price * multiplier) as u64 * 10u64.pow(12);
        env.post_raw(&stock, Price { multiplier_bits: multiplier.to_bits(), ..env.price(&stock, raw_price) }).unwrap();
        let (p, v) = env.winner(BOTTLE);
        env.cambiar(&p, &v, &stock, 1).unwrap();
        let displayed = env.holds(&p.pubkey(), &stock) as f64 * multiplier / 1e8;
        let usd = displayed * displayed_price;
        assert!((21.9999..=22.0).contains(&usd), "{usd} USD at multiplier {multiplier}");
    }
}

#[test]
fn a_voucher_bought_from_the_winner_pays_its_new_owner_only() {
    let mut env = Env::new();
    let (winner, v) = env.winner(MEME);
    let buyer = env.player();
    let t = gacha::transfer_asset(&v.asset, &gacha::collection(&env.machine), &winner.pubkey(), &buyer.pubkey());
    env.send(&[t], &[&winner]).unwrap();
    refused(env.cobrar(&winner, &v, &env.meme.clone()), E::NotVoucherOwner);
    env.cobrar(&buyer, &v, &env.meme.clone()).unwrap();
}

#[test]
fn strangers_and_other_peoples_accounts_are_refused() {
    let mut env = Env::new();
    let (meme, usdc) = (env.meme, env.usdc);
    let (p, v) = env.winner(MEME);
    let (q, w) = env.winner(BOTTLE);
    let x = env.player();
    refused(env.cobrar(&x, &v, &meme), E::NotVoucherOwner);
    refused(env.vender(&x, &w, 0), E::NotVoucherOwner);
    refused(env.cambiar(&x, &w, &meme, 0), E::NotVoucherOwner);
    // The owner's signature is needed, and the tokens go to the owner's account.
    let mut i = env.cobrar_ix(&p.pubkey(), &v, &meme);
    i.accounts[0].is_signer = false;
    assert_eq!(code(env.send(&[create_ata(&x.pubkey(), &p.pubkey(), &meme), i], &[&x])), 3010);
    let mut i = env.cobrar_ix(&p.pubkey(), &v, &meme);
    i.accounts[9].pubkey = ata(&x.pubkey(), &meme);
    assert_eq!(code(env.send(&[create_ata(&p.pubkey(), &x.pubkey(), &meme), i], &[&p])), TOKEN_OWNER);
    // Another vault, another collection.
    for (at, key) in [(8, env.vault(&usdc)), (4, gacha::collection(&Pubkey::new_unique()))] {
        let mut i = env.cobrar_ix(&p.pubkey(), &v, &meme);
        i.accounts[at].pubkey = key;
        assert_eq!(code(env.exit(&p, &meme, i)), HAS_ONE);
    }
    // Another program in Core's place.
    let mut i = env.cobrar_ix(&p.pubkey(), &v, &meme);
    i.accounts[10].pubkey = TOKEN;
    assert_eq!(code(env.exit(&p, &meme, i)), 2012);
    assert!(env.intact(&v, &p.pubkey()) && env.intact(&w, &q.pubkey()));
}

#[test]
fn a_voucher_settles_once_whatever_the_exit() {
    let mut env = Env::new();
    let (meme, usdc) = (env.meme, env.usdc);
    let (p, v) = env.winner(BOTTLE);
    env.vender(&p, &v, 0).unwrap();
    assert_eq!(code(env.vender(&p, &v, 0)), IN_USE);
    assert_eq!(code(env.cambiar(&p, &v, &meme, 0)), IN_USE);
    // Twice in one transaction: nothing happens.
    let (p, v) = env.winner(BOTTLE);
    let k = p.pubkey();
    let i = env.vender_ix(&k, &v, &usdc, 0);
    assert_eq!(code(env.send(&[create_ata(&k, &k, &usdc), i.clone(), i], &[&p])), IN_USE);
    assert!(env.intact(&v, &k));
}

#[test]
fn lamports_sent_first_to_the_receipts_address_do_not_block_the_voucher() {
    let mut env = Env::new();
    // The least the runtime lets a new account keep, and more than the receipt needs.
    for lamports in [890_880, 50_000_000] {
        let (p, v) = env.winner(MEME);
        env.svm.airdrop(&recibo_of(&v.asset), lamports).unwrap();
        env.cobrar(&p, &v, &env.meme.clone()).unwrap();
        assert!(env.read::<desk::Recibo>(&recibo_of(&v.asset)).is_some());
    }
}

#[test]
fn each_kind_of_voucher_has_its_own_exits() {
    let mut env = Env::new();
    let (meme, usdc, stock) = (env.meme, env.usdc, env.stock);
    let (p, v) = env.winner(MEME);
    refused(env.vender(&p, &v, 0), E::WrongKind);
    refused(env.cambiar(&p, &v, &stock, 0), E::WrongKind);
    refused(env.cobrar(&p, &v, &stock), E::WrongMint);
    let (q, w) = env.winner(BOTTLE);
    refused(env.cobrar(&q, &w, &usdc), E::WrongKind);
    refused(env.cambiar(&q, &w, &usdc, 0), E::WrongMint);
    let i = env.vender_ix(&q.pubkey(), &w, &meme, 0);
    refused(env.exit(&q, &meme, i), E::WrongMint);
    // Releasing the reserve of another asset.
    let mut i = env.cambiar_ix(&q.pubkey(), &w, &meme, 0);
    i.accounts[10].pubkey = env.activo(&stock);
    refused(env.exit(&q, &meme, i), E::WrongMint);
}

#[test]
fn unclaimed_mismatched_delegated_and_foreign_pulls_are_refused() {
    let mut env = Env::new();
    let meme = env.meme;
    let p = env.player();
    let k = p.pubkey();
    let vales = env.pack(&p, &[MEME, MEME, BOTTLE], 2);
    refused(env.vender(&p, &vales[2], 0), E::NotClaimed);
    refused(env.cobrar(&p, &Vale { index: 5, ..vales[0] }, &meme), E::NotClaimed);
    refused(env.cobrar(&p, &Vale { index: 1, ..vales[0] }, &meme), E::WrongAsset);

    let pull = env.svm.get_account(&vales[0].pull).unwrap();
    let mut with = |f: &dyn Fn(&mut solana_account::Account), e: E| {
        let mut a = pull.clone();
        f(&mut a);
        env.svm.set_account(vales[0].pull, a).unwrap();
        refused(env.cobrar(&p, &vales[0], &meme), e);
        assert!(env.intact(&vales[0], &k));
        env.svm.set_account(vales[0].pull, pull.clone()).unwrap();
    };
    with(&|a| a.owner = gacha::DLP_ID, E::InvalidPull);
    with(&|a| a.data[0] ^= 1, E::InvalidPull);
    with(&|a| a.data.push(0), E::InvalidPull);
    with(&|a| a.data[8] ^= 1, E::WrongMachine);
    with(&|a| a.data[173] = 4, E::InvalidTier);
    env.cobrar(&p, &vales[0], &meme).unwrap();
}

#[test]
fn the_desk_of_another_machine_refuses_the_voucher() {
    let mut env = Env::new();
    let meme = env.meme;
    let (p, v) = env.winner(MEME);
    // A second machine of the same authority, with its own armed and funded desk.
    let me = env.admin.pubkey();
    let (first, first_mesa) = (env.machine, env.mesa);
    env.machine = gacha::machine(&me, 5);
    env.mesa = mesa_of(&env.machine);
    let ixs = [
        gacha::init_machine(&me, 5, &env.seller, &env.usdc.mint, 1, 0),
        gacha::set_tiers(&me, &env.machine, &[1]),
        gacha::open(&me, &env.machine),
    ];
    env.admin_send(&ixs).unwrap();
    env.admin_send(&[env.init_mesa_ix(&me), env.registrar_ix(&meme, limits())]).unwrap();
    env.admin_send(&[env.set_tier_ix(0, TierKind::Fungible { mint: meme.mint, amount: 9 })]).unwrap();
    env.fund(&meme, 9);
    env.admin_send(&[env.armar_with(&[meme])]).unwrap();
    refused(env.cobrar(&p, &v, &meme), E::WrongMachine);
    (env.machine, env.mesa) = (first, first_mesa);
    env.cobrar(&p, &v, &meme).unwrap();
}

/// The pull's tier changes at claim when the drawn one ran out; the desk pays the one awarded.
#[test]
fn a_rerolled_prize_pays_the_tier_it_was_rerolled_to() {
    let mut env = Env::new();
    let late = env.player();
    let v = env.pack(&late, &[STOCK], 0)[0];
    for _ in 0..CAPS[usize::from(STOCK)] {
        env.winner(STOCK);
    }
    env.send(&[gacha::claim(&late.pubkey(), &late.pubkey(), &env.machine, &v.pull, 0)], &[&late]).unwrap();
    let tier = env.svm.get_account(&v.pull).unwrap().data[173];
    assert_ne!(tier, STOCK);
    match tier {
        MEME => env.cobrar(&late, &v, &env.meme.clone()).unwrap(),
        _ => env.vender(&late, &v, 0).unwrap(),
    };
    assert_eq!(env.state().tiers[usize::from(tier)].settled, 1);
}

#[test]
fn vender_closes_with_the_window_and_the_other_exits_do_not() {
    let mut env = Env::new();
    let meme = env.meme;
    let (p, v) = env.winner(BOTTLE);
    let (q, w) = env.winner(BOTTLE);
    let (r, x) = env.winner(MEME);
    env.warp(i64::from(TERMS.window_secs));
    env.vender(&q, &w, 0).unwrap();
    env.warp(1);
    refused(env.vender(&p, &v, 0), E::WindowClosed);
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
    env.warp(3_650 * DAY);
    env.cobrar(&r, &x, &meme).unwrap();
}

#[test]
fn the_pause_stops_cambiar_only() {
    let mut env = Env::new();
    let meme = env.meme;
    let (p, v) = env.winner(BOTTLE);
    let (q, w) = env.winner(MEME);
    let (r, x) = env.winner(BOTTLE);
    env.admin_send(&[env.pausar_ix(true), env.limits_ix(&meme, Limits { active: false, ..limits() })]).unwrap();
    refused(env.cambiar(&p, &v, &meme, 0), E::Paused);
    env.cobrar(&q, &w, &meme).unwrap();
    // The buyback is reserved at a frozen amount: a pause cannot run its window out.
    env.warp(i64::from(TERMS.window_secs));
    env.vender(&r, &x, 0).unwrap();
    env.admin_send(&[env.pausar_ix(false), env.limits_ix(&meme, limits())]).unwrap();
    env.post(&meme, MEME_PRICE).unwrap();
    env.cambiar(&p, &v, &meme, 0).unwrap();
}

#[test]
fn a_mint_paused_by_its_issuer_reverts_and_the_voucher_survives() {
    let mut env = Env::new();
    let stock = env.stock;
    let (p, v) = env.winner(STOCK);
    let (q, w) = env.winner(BOTTLE);
    env.set_paused_mint(&stock, true);
    let paused = 67; // Token-2022's MintPaused
    assert_eq!(code(env.cobrar(&p, &v, &stock)), paused);
    assert_eq!(code(env.cambiar(&q, &w, &stock, 0)), paused);
    assert!(env.intact(&v, &p.pubkey()) && env.intact(&w, &q.pubkey()));
    env.set_paused_mint(&stock, false);
    env.cobrar(&p, &v, &stock).unwrap();
    env.cambiar(&q, &w, &stock, 0).unwrap();
}

#[test]
fn cambiar_never_touches_the_reserve_and_a_donation_only_adds_free_inventory() {
    let mut env = Env::tight();
    let meme = env.meme;
    let (p, v) = env.winner(BOTTLE);
    refused(env.cambiar(&p, &v, &meme, 0), E::NotEnoughFree);
    // A plain transfer to the vault, outside the desk: one unit short, then enough.
    let reserved = env.reserved(&meme);
    let me = env.admin.pubkey();
    for (amount, enough) in [(1_157_894_736_841, false), (1, true)] {
        env.mint_to(&meme, &me, amount);
        let i = anchor_spl::token_2022::spl_token_2022::instruction::transfer_checked(
            &TOKEN,
            &ata(&me, &meme),
            &meme.mint,
            &env.vault(&meme),
            &me,
            &[],
            amount,
            meme.decimals,
        )
        .unwrap();
        env.admin_send(&[i]).unwrap();
        assert_eq!(env.reserved(&meme), reserved);
        match enough {
            true => drop(env.cambiar(&p, &v, &meme, 0).unwrap()),
            false => refused(env.cambiar(&p, &v, &meme, 0), E::NotEnoughFree),
        }
    }
}

/// A voucher redeemed (or burned) at the gacha never reaches the desk: its reserve stays.
#[test]
fn a_prize_redeemed_at_the_gacha_keeps_its_reserve() {
    let mut env = Env::new();
    let (p, v) = env.winner(BOTTLE);
    let reserved = env.reserved(&env.usdc);
    env.send(&[gacha::redeem(&p.pubkey(), &env.machine, &v.pull, 0)], &[&p]).unwrap();
    refused(env.vender(&p, &v, 0), E::NotVoucherOwner);
    assert_eq!(env.reserved(&env.usdc), reserved);
}

/// An issuer with a permanent delegate can take tokens from the vault. What is left still pays the
/// vouchers that arrive first; nothing else may spend it.
#[test]
fn tokens_seized_by_the_issuer_stop_cambiar_and_retirar_but_not_cobrar() {
    let mut env = Env::tight();
    let stock = env.stock;
    let (p, v) = env.winner(STOCK);
    let (q, w) = env.winner(STOCK);
    let (r, x) = env.winner(BOTTLE);
    env.issuer_took = true;
    let me = env.admin.pubkey();
    let i = anchor_spl::token_2022::spl_token_2022::instruction::burn_checked(
        &TOKEN_2022,
        &env.vault(&stock),
        &stock.mint,
        &me,
        &[],
        STOCK_AMOUNT,
        stock.decimals,
    )
    .unwrap();
    env.admin_send(&[i]).unwrap();
    refused(env.cambiar(&r, &x, &stock, 0), E::NotEnoughFree);
    refused(env.admin_send(&[env.retirar_ix(&me, &stock, 1)]), E::NotEnoughFree);
    env.cobrar(&p, &v, &stock).unwrap();
    assert_eq!(code(env.cobrar(&q, &w, &stock)), 1, "the token program: insufficient funds");
    assert!(env.intact(&w, &q.pubkey()));
    env.fund(&stock, STOCK_AMOUNT);
    env.cobrar(&q, &w, &stock).unwrap();
}

/// Every unit of the machine can leave through the desk, down to empty vaults.
#[test]
fn the_exact_reserve_pays_every_voucher() {
    let mut env = Env::tight();
    for (tier, cap) in CAPS.iter().enumerate() {
        for _ in 0..*cap {
            let (p, v) = env.winner(tier as u8);
            match tier as u8 {
                MEME => env.cobrar(&p, &v, &env.meme.clone()).unwrap(),
                STOCK => env.cobrar(&p, &v, &env.stock.clone()).unwrap(),
                _ => env.vender(&p, &v, 0).unwrap(),
            };
        }
    }
    for c in [env.usdc, env.meme, env.stock] {
        assert_eq!((env.balance(&env.vault(&c)), env.reserved(&c)), (0, 0));
    }
}

/// A rollup commit can write anything into a pull, the machine included. A pull of the attacker's
/// own machine, rewritten to name this one, gets past the gacha's claim; the desk checks the address.
#[test]
fn a_pull_rewritten_to_name_this_machine_is_refused() {
    let mut env = Env::new();
    let evil = env.player();
    let k = evil.pubkey();
    let own = gacha::machine(&k, 9);
    let (machine, seller, stock) = (env.machine, env.seller, env.stock);
    let setup = [gacha::init_machine(&k, 9, &k, &env.usdc.mint, 1, 0), gacha::set_tiers(&k, &own, &[1]), gacha::open(&k, &own)];
    env.send(&setup, &[&evil]).unwrap();
    env.send(&[gacha::buy(&k, &own, &k, 0, 1, None)], &[&evil]).unwrap();
    // A real purchase here gives the claim the player state it asks for.
    env.send(&[gacha::buy(&k, &machine, &seller, 0, 1, None)], &[&evil]).unwrap();
    let pull = gacha::pull(&own, &k, 0);
    gacha::fulfil(&mut env.svm, &pull, &[STOCK], NOW);
    let mut a = env.svm.get_account(&pull).unwrap();
    a.data[8..40].copy_from_slice(machine.as_ref());
    env.svm.set_account(pull, a).unwrap();
    env.send(&[gacha::claim(&k, &k, &machine, &pull, 0)], &[&evil]).expect("the gacha mints the voucher");
    let v = Vale { pull, index: 0, asset: gacha::asset(&pull, 0) };
    refused(env.cobrar(&evil, &v, &stock), E::InvalidPull);
    assert_eq!(env.holds(&k, &stock), 0);
}

/// A Core instruction over (asset, collection, payer, authority, system, no log wrapper).
fn core_ix(d: Vec<u8>, asset: Pubkey, coll: Pubkey, signer: Pubkey) -> Instruction {
    Instruction {
        program_id: gacha::CORE_ID,
        accounts: vec![
            AccountMeta::new(asset, false),
            AccountMeta::new(coll, false),
            AccountMeta::new(signer, true),
            AccountMeta::new_readonly(signer, true),
            AccountMeta::new_readonly(gacha::SYSTEM_ID, false),
            AccountMeta::new_readonly(gacha::CORE_ID, false),
        ],
        data: d,
    }
}
/// `AddPluginV1` with `auth` as the plugin's authority.
fn add(plugin: &[u8], auth: &Pubkey) -> Vec<u8> {
    let mut d = vec![2];
    d.extend(plugin);
    d.extend([1, 3]);
    d.extend(auth.as_ref());
    d
}
/// What Core lets an owner, a delegate and a former owner do with a voucher before it is settled.
#[test]
fn core_plugins_neither_steal_a_voucher_nor_block_a_buyer() {
    let mut env = Env::new();
    let meme = env.meme;
    let coll = gacha::collection(&env.machine);
    let evil = env.player();
    // burn and transfer delegates cannot settle; a stranger cannot add plugins
    let (p, v) = env.winner(MEME);
    let k = p.pubkey();
    assert!(env.send(&[core_ix(add(&[1, 1], &evil.pubkey()), v.asset, coll, evil.pubkey())], &[&evil]).is_err());
    env.send(&[core_ix(add(&[2], &evil.pubkey()), v.asset, coll, k)], &[&p]).unwrap();
    env.send(&[core_ix(add(&[3], &evil.pubkey()), v.asset, coll, k)], &[&p]).unwrap();
    refused(env.cobrar(&evil, &v, &meme), E::NotVoucherOwner);
    env.cobrar(&p, &v, &meme).unwrap();
    // update-authority plugins are out of the owner's reach (UpdateDelegate, PermanentFreeze)
    let (p, v) = env.winner(MEME);
    let k = p.pubkey();
    for pl in [vec![4u8, 0, 0, 0, 0], vec![5, 1], vec![8]] {
        assert!(env.send(&[core_ix(add(&pl, &k), v.asset, coll, k)], &[&p]).is_err());
    }
    // seller keeps a freeze delegate, sells, then tries to freeze the buyer's voucher
    env.send(&[core_ix(add(&[1, 0], &evil.pubkey()), v.asset, coll, k)], &[&p]).unwrap();
    let buyer = env.player();
    env.send(&[gacha::transfer_asset(&v.asset, &coll, &k, &buyer.pubkey())], &[&p]).unwrap();
    assert!(env.send(&[core_ix(vec![6, 1, 1], v.asset, coll, evil.pubkey())], &[&evil]).is_err(), "delegate reset");
    // frozen by its own owner: reverts, intact, then pays once thawed
    let b = buyer.pubkey();
    env.send(&[core_ix(vec![6, 1, 1], v.asset, coll, b)], &[&buyer]).unwrap();
    assert!(env.cobrar(&buyer, &v, &meme).is_err());
    assert!(env.intact(&v, &b));
    env.send(&[core_ix(vec![6, 1, 0], v.asset, coll, b)], &[&buyer]).unwrap();
    env.cobrar(&buyer, &v, &meme).unwrap();
}

/// USDC as a prize and as vender's asset; the meme as a prize in two tiers and as cambiar's asset.
#[test]
fn tiers_sharing_a_mint_drain_to_exactly_zero() {
    let mut env = Env::configured();
    let (usdc, meme) = (env.usdc, env.meme);
    env.admin_send(&[
        env.set_tier_ix(STOCK, TierKind::Fungible { mint: usdc.mint, amount: 7 * USD }),
        env.set_tier_ix(MEZCAL, TierKind::Fungible { mint: meme.mint, amount: 11 }),
    ])
    .unwrap();
    env.fund(&usdc, 3 * 21_250_000 + 14 * USD);
    env.fund(&meme, 4 * MEME_AMOUNT + 22 + 1_157_894_736_842);
    env.admin_send(&[gacha::open(&env.admin.pubkey(), &env.machine), env.armar_with(&[meme, usdc])]).unwrap();
    env.post(&meme, MEME_PRICE).unwrap();
    let w: Vec<_> = [0u8, 0, 0, 0, 1, 1, 1, 2, 2, 3, 3].iter().map(|t| (*t, env.winner(*t))).collect();
    let mut first = true;
    for (t, (p, v)) in w.iter().rev() {
        match *t {
            1 if first => {
                first = false;
                env.cambiar(p, v, &meme, 0).unwrap();
            }
            1 => {
                refused(env.cambiar(p, v, &meme, 0), E::NotEnoughFree);
                env.vender(p, v, 0).unwrap();
            }
            2 => {
                env.cobrar(p, v, &usdc).unwrap();
            }
            _ => {
                env.cobrar(p, v, &meme).unwrap();
            }
        }
    }
    assert_eq!((env.reserved(&usdc), env.reserved(&meme), env.balance(&env.vault(&meme))), (0, 0, 0));
    assert_eq!(env.balance(&env.vault(&usdc)), 21_250_000, "freed by the one cambiar");
}

/// An issuer turns an empty transfer hook on after registration.
#[test]
fn a_hook_set_after_registration_reverts_and_the_voucher_survives() {
    use anchor_spl::token_2022::spl_token_2022::extension::{transfer_hook, ExtensionType as X};
    let mut env = Env::new();
    let coin = env.new_mint(TOKEN_2022, 8, &[X::DefaultAccountState, X::TransferHook]);
    env.admin_send(&[env.registrar_ix(&coin, limits())]).unwrap();
    env.fund(&coin, 10_000_000);
    env.post(&coin, STOCK_PRICE).unwrap();
    let (p, v) = env.winner(BOTTLE);
    let me = env.admin.pubkey();
    env.admin_send(&[transfer_hook::instruction::update(&TOKEN_2022, &coin.mint, &me, &[], Some(Pubkey::new_unique())).unwrap()])
        .unwrap();
    assert!(env.cambiar(&p, &v, &coin, 0).is_err());
    assert!(env.intact(&v, &p.pubkey()));
}
