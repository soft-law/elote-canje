//! Compute, transaction size, the faucet, and what a brand-new player pays.
mod common;
use common::*;
use solana_message::{v0, VersionedMessage};
use solana_transaction::versioned::VersionedTransaction;

/// Below the 200,000 an instruction gets by default, with the token account's creation beside it.
const CEILING: u64 = 120_000;
const BUDGET: Pubkey = pubkey!("ComputeBudget111111111111111111111111111111");

fn budget() -> [Instruction; 2] {
    let limit = [&[2u8][..], &200_000u32.to_le_bytes()].concat();
    let price = [&[3u8][..], &1_000u64.to_le_bytes()].concat();
    [limit, price].map(|data| Instruction { program_id: BUDGET, accounts: vec![], data })
}

/// Each exit as the web sends it: v0, no lookup table, compute budget, token account, exit.
#[test]
fn every_exit_fits_a_v0_transaction_and_the_compute_ceiling() {
    let mut env = Env::new();
    let (usdc, meme, stock) = (env.usdc, env.meme, env.stock);
    for (name, tier, coin) in [
        ("cobrar memecoin", MEME, meme),
        ("cobrar stock", STOCK, stock),
        ("vender", BOTTLE, usdc),
        ("cambiar memecoin", BOTTLE, meme),
        ("cambiar stock", BOTTLE, stock),
    ] {
        let (p, v) = env.winner(tier);
        let k = p.pubkey();
        let exit = match name.split(' ').next().unwrap() {
            "cobrar" => env.cobrar_ix(&k, &v, &coin),
            "vender" => env.vender_ix(&k, &v, &coin, 0),
            _ => env.cambiar_ix(&k, &v, &coin, 0),
        };
        // The exit alone, its account already there, simulated so the voucher survives.
        env.send(&[create_ata(&k, &k, &coin)], &[&p]).unwrap();
        let tx = solana_transaction::Transaction::new_signed_with_payer(
            std::slice::from_ref(&exit),
            Some(&k),
            &[&p],
            env.svm.latest_blockhash(),
        );
        let cu = env.svm.simulate_transaction(tx).unwrap().meta.compute_units_consumed;

        let ixs = [&budget()[..], &[create_ata(&k, &k, &coin), exit]].concat();
        let message = v0::Message::try_compile(&k, &ixs, &[], env.svm.latest_blockhash()).unwrap();
        let tx = VersionedTransaction::try_new(VersionedMessage::V0(message), &[&p]).unwrap();
        let bytes = bincode::serialize(&tx).unwrap().len();
        env.svm.send_transaction(tx).unwrap();
        println!("{name}: {cu} CU, v0 transaction {bytes} bytes");
        assert!(cu < CEILING && bytes <= 1_232, "{name}");
    }
}

/// Run without the feature, against a build without it (README: "How to test").
#[cfg(not(feature = "devnet-grifo"))]
#[test]
fn a_mainnet_build_has_no_faucet() {
    let mut env = Env::bare();
    let i = Instruction { program_id: desk::ID, accounts: vec![], data: gacha::disc("global", "grifo").to_vec() };
    assert_eq!(code(env.admin_send(&[i])), 101, "unknown instruction");
}

#[cfg(feature = "devnet-grifo")]
mod grifo {
    use super::*;
    use anchor_spl::token::spl_token;

    fn grifo_pda() -> Pubkey {
        pda(&[b"grifo"])
    }
    /// Hands the test USDC's mint authority to the faucet, as the setup script will.
    fn open_faucet(env: &mut Env) {
        let i = spl_token::instruction::set_authority(
            &TOKEN,
            &env.usdc.mint,
            Some(&grifo_pda()),
            spl_token::instruction::AuthorityType::MintTokens,
            &env.admin.pubkey(),
            &[],
        )
        .unwrap();
        env.admin_send(&[i]).unwrap();
    }
    fn grifo_ix(env: &Env, player: &Pubkey, to: &Pubkey) -> Instruction {
        let mint = env.usdc.mint;
        ix(
            desk::accounts::Grifo {
                player: *player,
                grifo: grifo_pda(),
                mint,
                uso: pda(&[b"grifo", mint.as_ref(), player.as_ref()]),
                destination: ata(to, &env.usdc),
                token_program: TOKEN,
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::Grifo {},
        )
    }

    #[test]
    fn the_faucet_gives_a_fixed_amount_per_wallet_every_eight_hours() {
        let mut env = Env::new();
        let usdc = env.usdc;
        let p = env.player();
        let k = p.pubkey();
        let i = grifo_ix(&env, &k, &k);
        assert_eq!(code(env.exit(&p, &usdc, i.clone())), 2016, "not the mint's authority yet");
        open_faucet(&mut env);
        env.exit(&p, &usdc, i.clone()).unwrap();
        assert_eq!(env.holds(&k, &usdc), desk::GRIFO_AMOUNT);
        env.warp(desk::GRIFO_COOLDOWN_SECS - 1);
        refused(env.exit(&p, &usdc, i.clone()), E::FaucetCooldown);
        env.warp(1);
        env.exit(&p, &usdc, i).unwrap();
        assert_eq!(env.holds(&k, &usdc), 2 * desk::GRIFO_AMOUNT);
        // Only to the player's own account.
        let q = env.player();
        let i = grifo_ix(&env, &q.pubkey(), &k);
        assert_eq!(code(env.send(&[i], &[&q])), 2015);
    }

    /// A new wallet with `start` lamports: grifo, buy_pull in USDC, claim and one exit. Returns what
    /// it has spent after each step, or `None` if it ran out.
    fn journey(per_byte: u64, tier: u8, start: u64) -> Option<[u64; 4]> {
        let mut env = Env::new();
        env.svm.set_sysvar(&solana_rent::Rent::with_lamports_per_byte(per_byte));
        open_faucet(&mut env);
        let (usdc, machine, seller) = (env.usdc, env.machine, env.seller);
        env.admin_send(&[create_ata(&env.admin.pubkey(), &seller, &usdc)]).unwrap();
        let p = Keypair::new();
        let k = p.pubkey();
        env.svm.airdrop(&k, start).unwrap();
        let step =
            |env: &mut Env, ixs: &[Instruction]| env.send(ixs, &[&p]).ok().map(|_| start - env.svm.get_balance(&k).unwrap());
        let i = [create_ata(&k, &k, &usdc), grifo_ix(&env, &k, &k)];
        let grifo = step(&mut env, &i)?;
        let i = gacha::buy(&k, &machine, &seller, 0, 1, Some((ata(&k, &usdc), ata(&seller, &usdc), usdc.mint, TOKEN)));
        let buy = step(&mut env, &[i])?;
        let pull = gacha::pull(&machine, &k, 0);
        gacha::fulfil(&mut env.svm, &pull, &[tier], NOW);
        let claim = step(&mut env, &[gacha::claim(&k, &k, &machine, &pull, 0)])?;
        let v = Vale { pull, index: 0, asset: gacha::asset(&pull, 0) };
        let (coin, i) = match tier {
            MEME => (env.meme, env.cobrar_ix(&k, &v, &env.meme)),
            STOCK => (env.stock, env.cobrar_ix(&k, &v, &env.stock)),
            _ => (usdc, env.vender_ix(&k, &v, &usdc, 0)),
        };
        let exit = step(&mut env, &[create_ata(&k, &k, &coin), i])?;
        Some([grifo, buy, claim, exit])
    }

    /// At devnet's and mainnet's rent per byte of 2026-12-08. All on the base layer: the rollup's
    /// delegation accounts, the claim's escrow and the VRF request are not here.
    #[test]
    fn what_a_new_player_needs_in_lamports() {
        for (cluster, per_byte) in [("devnet", 2_575), ("mainnet", 5_080)] {
            for (name, tier) in [("cobrar memecoin", MEME), ("cobrar stock", STOCK), ("vender", BOTTLE)] {
                let spent = journey(per_byte, tier, SOL).unwrap();
                let (mut short, mut enough) = (0, 20_000_000);
                assert!(journey(per_byte, tier, enough).is_some());
                while enough - short > 1_000 {
                    let middle = (short + enough) / 2;
                    match journey(per_byte, tier, middle) {
                        Some(_) => enough = middle,
                        None => short = middle,
                    }
                }
                println!("{cluster}, {name}: spent after grifo, buy_pull, claim, exit {spent:?}; needs {enough}");
            }
        }
    }
}
