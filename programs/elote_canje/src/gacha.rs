//! The gacha's accounts, read at fixed offsets. The gacha is GPL-3.0 and this program is MIT: none
//! of its code is used here. `tests/layout.rs` pins every offset against its IDL and its binary.

use anchor_lang::prelude::*;

use crate::{errors::CanjeError, state::MAX_TIERS};

pub const GACHA_ID: Pubkey = pubkey!("2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis");
pub const ASSET_SEED: &[u8] = b"asset";
pub const PULL_SEED: &[u8] = b"pull";

pub const MACHINE_LEN: usize = 1207;
pub const MACHINE_DISCRIMINATOR: [u8; 8] = [25, 102, 22, 13, 58, 243, 138, 79];
pub const MACHINE_AUTHORITY: usize = 8;
pub const MACHINE_COLLECTION: usize = 72;
pub const MACHINE_STATUS: usize = 152;
pub const MACHINE_TIER_COUNT: usize = 189;
pub const MACHINE_TIERS: usize = 194;
pub const MACHINE_TIER_LEN: usize = 168;
const STATUS_DRAFT: u8 = 0;

pub const PULL_LEN: usize = 200;
pub const PULL_DISCRIMINATOR: [u8; 8] = [65, 19, 46, 7, 253, 230, 71, 243];
pub const PULL_MACHINE: usize = 8;
pub const PULL_PLAYER: usize = 40;
pub const PULL_NONCE: usize = 72;
pub const PULL_FULFILLED_AT: usize = 131;
pub const PULL_CLAIMED: usize = 172;
pub const PULL_TIERS: usize = 173;
pub const PULL_BUMP: usize = 199;
pub const MAX_PACK: u8 = 5;

fn bytes<const N: usize>(d: &[u8], at: usize) -> [u8; N] {
    let mut b = [0u8; N];
    b.copy_from_slice(&d[at..at + N]);
    b
}

pub struct Machine {
    pub authority: Pubkey,
    pub collection: Pubkey,
    /// Tiers and caps can still change.
    pub draft: bool,
    pub tier_count: u8,
    pub caps: [u32; MAX_TIERS],
}

pub fn read_machine(info: &AccountInfo) -> Result<Machine> {
    require_keys_eq!(*info.owner, GACHA_ID, CanjeError::InvalidMachine);
    let d = info.try_borrow_data()?;
    require!(d.len() == MACHINE_LEN && d[..8] == MACHINE_DISCRIMINATOR, CanjeError::InvalidMachine);
    let tier_count = d[MACHINE_TIER_COUNT];
    require!(usize::from(tier_count) <= MAX_TIERS, CanjeError::InvalidMachine);
    let mut caps = [0u32; MAX_TIERS];
    for (i, cap) in caps.iter_mut().enumerate() {
        *cap = u32::from_le_bytes(bytes(&d, MACHINE_TIERS + i * MACHINE_TIER_LEN));
    }
    Ok(Machine {
        authority: Pubkey::new_from_array(bytes(&d, MACHINE_AUTHORITY)),
        collection: Pubkey::new_from_array(bytes(&d, MACHINE_COLLECTION)),
        draft: d[MACHINE_STATUS] == STATUS_DRAFT,
        tier_count,
        caps,
    })
}

/// A claimed prize of a pull.
pub struct Voucher {
    pub tier: u8,
    pub fulfilled_at: i64,
}

/// Prize `index` of a pull of `machine`, whose Core asset must be `asset`. A rollup commit can write
/// any bytes into a pull, so its machine, player and nonce must also derive its address. Only the
/// gacha can sign for the asset's PDA, so that address proves who minted it. A pull delegated to the
/// rollup is owned by the delegation program and refused.
pub fn read_voucher(pull: &AccountInfo, machine: &Pubkey, asset: &Pubkey, index: u8) -> Result<Voucher> {
    require_keys_eq!(*pull.owner, GACHA_ID, CanjeError::InvalidPull);
    let d = pull.try_borrow_data()?;
    require!(d.len() == PULL_LEN && d[..8] == PULL_DISCRIMINATOR, CanjeError::InvalidPull);
    require!(bytes::<32>(&d, PULL_MACHINE) == machine.to_bytes(), CanjeError::WrongMachine);
    let seeds = [
        PULL_SEED,
        machine.as_ref(),
        &d[PULL_PLAYER..PULL_PLAYER + 32],
        &d[PULL_NONCE..PULL_NONCE + 8],
        &d[PULL_BUMP..PULL_BUMP + 1],
    ];
    let address = Pubkey::create_program_address(&seeds, &GACHA_ID).map_err(|_| CanjeError::InvalidPull)?;
    require_keys_eq!(*pull.key, address, CanjeError::InvalidPull);
    require!(index < MAX_PACK && index < d[PULL_CLAIMED], CanjeError::NotClaimed);
    let expected = Pubkey::find_program_address(&[ASSET_SEED, pull.key.as_ref(), &[index]], &GACHA_ID).0;
    require_keys_eq!(*asset, expected, CanjeError::WrongAsset);
    Ok(Voucher { tier: d[PULL_TIERS + usize::from(index)], fulfilled_at: i64::from_le_bytes(bytes(&d, PULL_FULFILLED_AT)) })
}
