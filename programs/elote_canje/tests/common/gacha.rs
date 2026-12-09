//! The real gacha, driven from outside: instructions built from its public IDL, no code of its own.
//! `TEQUILA_GACHA_DIR` points at a built checkout (default: `../tequila-gacha` next to this repo).
#![allow(dead_code)]

use litesvm::LiteSVM;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::{pubkey, Pubkey};
use std::path::PathBuf;

pub const GACHA_ID: Pubkey = pubkey!("2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis");
pub const CORE_ID: Pubkey = pubkey!("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
pub const DLP_ID: Pubkey = pubkey!("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
pub const SYSTEM_ID: Pubkey = pubkey!("11111111111111111111111111111111");

pub fn dir() -> PathBuf {
    std::env::var_os("TEQUILA_GACHA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tequila-gacha")))
}

/// Reads a file of the gacha checkout, or says how to get it.
pub fn file(path: &str) -> Vec<u8> {
    let at = dir().join(path);
    std::fs::read(&at).unwrap_or_else(|e| {
        panic!("{}: {e}. Build the gacha (cargo build-sbf in its repo) and set TEQUILA_GACHA_DIR; see README.md", at.display())
    })
}

pub fn disc(namespace: &str, name: &str) -> [u8; 8] {
    let h = <sha2::Sha256 as sha2::Digest>::digest(format!("{namespace}:{name}"));
    h[..8].try_into().unwrap()
}

pub fn load(svm: &mut LiteSVM) {
    svm.add_program(GACHA_ID, &file("target/deploy/tequila_gacha.so")).expect("load the gacha");
    svm.add_program(CORE_ID, &file("fixtures/mpl_core.so")).expect("load Metaplex Core");
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &GACHA_ID).0
}
pub fn machine(authority: &Pubkey, id: u32) -> Pubkey {
    pda(&[b"machine", authority.as_ref(), &id.to_le_bytes()])
}
pub fn collection(machine: &Pubkey) -> Pubkey {
    pda(&[b"collection", machine.as_ref()])
}
pub fn player_state(machine: &Pubkey, player: &Pubkey) -> Pubkey {
    pda(&[b"player", machine.as_ref(), player.as_ref()])
}
pub fn pull(machine: &Pubkey, player: &Pubkey, nonce: u64) -> Pubkey {
    pda(&[b"pull", machine.as_ref(), player.as_ref(), &nonce.to_le_bytes()])
}
pub fn asset(pull: &Pubkey, index: u8) -> Pubkey {
    pda(&[b"asset", pull.as_ref(), &[index]])
}

fn ix(name: &str, accounts: Vec<AccountMeta>, args: &[u8]) -> Instruction {
    let mut data = disc("global", name).to_vec();
    data.extend_from_slice(args);
    Instruction { program_id: GACHA_ID, accounts, data }
}
fn w(k: Pubkey) -> AccountMeta {
    AccountMeta::new(k, false)
}
fn r(k: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(k, false)
}
fn s(k: Pubkey) -> AccountMeta {
    AccountMeta::new(k, true)
}
fn put_str(d: &mut Vec<u8>, v: &str) {
    d.extend((v.len() as u32).to_le_bytes());
    d.extend(v.as_bytes());
}

pub fn init_machine(authority: &Pubkey, id: u32, seller: &Pubkey, usdc: &Pubkey, lamports: u64, price_usdc: u64) -> Instruction {
    let m = machine(authority, id);
    let mut d = id.to_le_bytes().to_vec();
    d.extend(seller.as_ref());
    d.extend(usdc.as_ref());
    d.extend(lamports.to_le_bytes());
    d.extend(price_usdc.to_le_bytes());
    d.extend(Pubkey::new_from_array([9; 32]).as_ref()); // er_validator
    put_str(&mut d, "Prueba");
    put_str(&mut d, "https://example.com/c.json");
    ix("init_machine", vec![s(*authority), w(m), w(collection(&m)), r(pda(&[b"authority"])), r(CORE_ID), r(SYSTEM_ID)], &d)
}

/// Tiers named `nivel-<i>` with these caps.
pub fn set_tiers(authority: &Pubkey, machine: &Pubkey, caps: &[u32]) -> Instruction {
    let mut d = vec![0u8];
    d.extend((caps.len() as u32).to_le_bytes());
    for (i, cap) in caps.iter().enumerate() {
        d.extend(cap.to_le_bytes());
        put_str(&mut d, &format!("nivel-{i}"));
        // As long as a real devnet metadata URI, so rent figures are realistic.
        put_str(&mut d, &format!("https://raw.githubusercontent.com/soft-law/galeon/main/assets/tiers/tier-{i}.json"));
    }
    ix("set_tiers", vec![s(*authority), w(*machine)], &d)
}
pub fn set_prices(authority: &Pubkey, machine: &Pubkey, lamports: u64, usdc: u64) -> Instruction {
    let mut d = lamports.to_le_bytes().to_vec();
    d.extend(usdc.to_le_bytes());
    ix("set_prices", vec![s(*authority), w(*machine)], &d)
}
pub fn open(authority: &Pubkey, machine: &Pubkey) -> Instruction {
    ix("open", vec![s(*authority), w(*machine)], &[])
}

/// (player's token account, seller's token account, mint, token program)
pub type UsdcAccounts = (Pubkey, Pubkey, Pubkey, Pubkey);

pub fn buy(player: &Pubkey, machine: &Pubkey, seller: &Pubkey, nonce: u64, count: u8, usdc: Option<UsdcAccounts>) -> Instruction {
    let mut d = vec![usdc.is_some() as u8, count];
    d.extend(u64::MAX.to_le_bytes());
    let mut a = vec![
        s(*player),
        w(*machine),
        w(player_state(machine, player)),
        w(pull(machine, player, nonce)),
        w(*seller),
        r(SYSTEM_ID),
    ];
    match usdc {
        Some((from, to, mint, program)) => a.extend([w(from), w(to), r(mint), r(program)]),
        None => a.extend((0..4).map(|_| r(GACHA_ID))),
    }
    ix("buy_pull", a, &d)
}

pub fn claim(payer: &Pubkey, player: &Pubkey, machine: &Pubkey, pull: &Pubkey, index: u8) -> Instruction {
    ix(
        "claim",
        vec![
            s(*payer),
            w(*player),
            w(*machine),
            w(player_state(machine, player)),
            w(*pull),
            w(asset(pull, index)),
            w(collection(machine)),
            r(pda(&[b"authority"])),
            r(CORE_ID),
            r(SYSTEM_ID),
        ],
        &[],
    )
}

pub fn redeem(owner: &Pubkey, machine: &Pubkey, pull: &Pubkey, index: u8) -> Instruction {
    let a = asset(pull, index);
    ix(
        "redeem",
        vec![
            s(*owner),
            r(*machine),
            r(*pull),
            w(a),
            w(collection(machine)),
            w(pda(&[b"redemption", a.as_ref()])),
            r(CORE_ID),
            r(SYSTEM_ID),
        ],
        &[index],
    )
}

/// Core `TransferV1` by the current owner.
pub fn transfer_asset(asset: &Pubkey, collection: &Pubkey, owner: &Pubkey, to: &Pubkey) -> Instruction {
    Instruction {
        program_id: CORE_ID,
        accounts: vec![
            w(*asset),
            r(*collection),
            s(*owner),
            AccountMeta::new_readonly(*owner, true),
            r(*to),
            r(CORE_ID),
            r(CORE_ID),
        ],
        data: vec![14, 0],
    }
}

/// What the VRF callback writes (status Fulfilled, tiers, fulfilled_at), at the IDL's offsets. The
/// real `claim` reads it back, so a wrong offset fails there.
pub fn fulfil(svm: &mut LiteSVM, pull: &Pubkey, tiers: &[u8], at: i64) {
    let mut a = svm.get_account(pull).expect("the pull exists");
    a.data[80] = 2;
    a.data[131..139].copy_from_slice(&at.to_le_bytes());
    a.data[173..173 + tiers.len()].copy_from_slice(tiers);
    svm.set_account(*pull, a).unwrap();
}

/// The Core asset's name (key 1, owner 32, update authority 1 + 32, then a borsh string).
pub fn asset_name(data: &[u8]) -> String {
    let len = u32::from_le_bytes(data[66..70].try_into().unwrap()) as usize;
    String::from_utf8(data[70..70 + len].to_vec()).unwrap()
}
