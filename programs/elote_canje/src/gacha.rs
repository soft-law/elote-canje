//! The gacha's accounts, read at fixed offsets, and its `buy_pull`, called with bytes laid out from
//! its IDL. The gacha is GPL-3.0 and this program is MIT: none of its code is used here.
//! `tests/layout.rs` pins every offset and byte against its IDL and its binary.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke};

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

/// `global:buy_pull`.
pub const BUY_PULL_DISCRIMINATOR: [u8; 8] = [134, 171, 16, 12, 172, 154, 134, 164];
/// `Currency::Usdc`.
pub const CURRENCY_USDC: u8 = 1;
pub const PACK_COUNTS: [u8; 3] = [1, 3, 5];

/// The accounts of `buy_pull`, in the IDL's order.
pub struct BuyPull<'a, 'info> {
    pub player: &'a AccountInfo<'info>,
    pub machine: &'a AccountInfo<'info>,
    pub player_state: &'a AccountInfo<'info>,
    pub pull: &'a AccountInfo<'info>,
    pub seller: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub player_usdc: &'a AccountInfo<'info>,
    pub seller_usdc: &'a AccountInfo<'info>,
    pub usdc_mint: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
}

/// The gacha's own `buy_pull(Usdc, count, max_price_total)`, with the player's signature passed
/// through: she pays the ticket from `player_usdc` and the rent, and the pull is hers.
pub fn buy_pull(a: BuyPull, count: u8, max_price_total: u64) -> Result<()> {
    let mut data = BUY_PULL_DISCRIMINATOR.to_vec();
    data.extend_from_slice(&[CURRENCY_USDC, count]);
    data.extend_from_slice(&max_price_total.to_le_bytes());
    let ix = Instruction {
        program_id: GACHA_ID,
        accounts: vec![
            AccountMeta::new(*a.player.key, true),
            AccountMeta::new(*a.machine.key, false),
            AccountMeta::new(*a.player_state.key, false),
            AccountMeta::new(*a.pull.key, false),
            AccountMeta::new(*a.seller.key, false),
            AccountMeta::new_readonly(*a.system_program.key, false),
            AccountMeta::new(*a.player_usdc.key, false),
            AccountMeta::new(*a.seller_usdc.key, false),
            AccountMeta::new_readonly(*a.usdc_mint.key, false),
            AccountMeta::new_readonly(*a.token_program.key, false),
        ],
        data,
    };
    invoke(
        &ix,
        &[
            a.player.clone(),
            a.machine.clone(),
            a.player_state.clone(),
            a.pull.clone(),
            a.seller.clone(),
            a.system_program.clone(),
            a.player_usdc.clone(),
            a.seller_usdc.clone(),
            a.usdc_mint.clone(),
            a.token_program.clone(),
        ],
    )?;
    Ok(())
}
