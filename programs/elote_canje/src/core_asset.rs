//! The two things the desk needs from Metaplex Core, built from its public layout: who owns an
//! `AssetV1`, and `BurnV1`. The `mpl-core` crate would multiply the size of this program.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke};

use crate::errors::CanjeError;

pub const MPL_CORE_ID: Pubkey = pubkey!("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
/// `Key::AssetV1`, the first byte of an asset; its owner follows.
const KEY_ASSET_V1: u8 = 1;
/// `BurnV1` with `compression_proof: None`.
const BURN_V1: [u8; 2] = [12, 0];

/// The owner himself: a delegate Core would also let burn is refused.
pub fn require_owner(asset: &AccountInfo, owner: &Pubkey) -> Result<()> {
    require_keys_eq!(*asset.owner, MPL_CORE_ID, CanjeError::NotVoucherOwner);
    let d = asset.try_borrow_data()?;
    require!(d.len() >= 33 && d[0] == KEY_ASSET_V1 && d[1..33] == owner.to_bytes(), CanjeError::NotVoucherOwner);
    Ok(())
}

/// What Core leaves of a burned asset: one byte, `Key::Uninitialized`, still owned by Core, so the
/// address is never an asset again. `tests/liberar.rs` checks it against the real binary.
pub fn is_burned(asset: &AccountInfo) -> bool {
    *asset.owner == MPL_CORE_ID && asset.try_borrow_data().is_ok_and(|d| d.len() == 1 && d[0] == 0)
}

/// Burns the asset with its owner's signature; the rent goes back to the owner.
pub fn burn<'info>(
    asset: &AccountInfo<'info>,
    collection: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
) -> Result<()> {
    let ix = Instruction {
        program_id: MPL_CORE_ID,
        accounts: vec![
            AccountMeta::new(*asset.key, false),
            AccountMeta::new(*collection.key, false),
            AccountMeta::new(*owner.key, true),          // payer
            AccountMeta::new_readonly(*owner.key, true), // authority
            AccountMeta::new_readonly(*system_program.key, false),
            AccountMeta::new_readonly(MPL_CORE_ID, false), // log wrapper: none
        ],
        data: BURN_V1.to_vec(),
    };
    invoke(&ix, &[asset.clone(), collection.clone(), owner.clone(), system_program.clone()])?;
    Ok(())
}
