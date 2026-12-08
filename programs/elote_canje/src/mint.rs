//! Which mints the desk accepts, and the multiplier of a scaled one.

use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::{
    extension::{
        default_account_state::DefaultAccountState, scaled_ui_amount::ScaledUiAmountConfig, transfer_hook::TransferHook,
        BaseStateWithExtensions, ExtensionType, StateWithExtensions,
    },
    state::{AccountState, Mint as MintState},
};

use crate::errors::CanjeError;

/// An allow-list: an extension not named here is refused. Accepted with an issuer's power the desk
/// cannot undo (the tokenized stocks come with them): `PermanentDelegate` (the issuer can take the
/// vault's tokens), `Pausable` and a freeze authority (the issuer can stop transfers). Refused
/// among others: transfer fees (the player would get less), interest (the displayed amount drifts
/// from the price) and a close authority (the mint could come back with other rules).
pub fn require_allowed(mint: &AccountInfo) -> Result<()> {
    let data = mint.try_borrow_data()?;
    let state = StateWithExtensions::<MintState>::unpack(&data)?;
    for extension in state.get_extension_types()? {
        let allowed = match extension {
            ExtensionType::ScaledUiAmount
            | ExtensionType::Pausable
            | ExtensionType::PermanentDelegate
            | ExtensionType::MetadataPointer
            | ExtensionType::TokenMetadata
            | ExtensionType::GroupPointer
            | ExtensionType::TokenGroup
            | ExtensionType::GroupMemberPointer
            | ExtensionType::TokenGroupMember
            | ExtensionType::ConfidentialTransferMint => true,
            ExtensionType::DefaultAccountState => {
                state.get_extension::<DefaultAccountState>()?.state == AccountState::Initialized as u8
            }
            // Present but empty on some issuers' mints.
            ExtensionType::TransferHook => {
                Option::<Pubkey>::from(state.get_extension::<TransferHook>()?.program_id).is_none()
            }
            _ => false,
        };
        require!(allowed, CanjeError::MintNotAllowed);
    }
    Ok(())
}

/// The f64 bits of the multiplier in force at `now`, a scheduled change included; 1.0 without one.
/// Compared bit by bit, never computed with.
pub fn multiplier_bits(mint: &AccountInfo, now: i64) -> Result<u64> {
    let data = mint.try_borrow_data()?;
    let state = StateWithExtensions::<MintState>::unpack(&data)?;
    Ok(match state.get_extension::<ScaledUiAmountConfig>() {
        Ok(c) if now >= i64::from(c.new_multiplier_effective_timestamp) => u64::from_le_bytes(c.new_multiplier.0),
        Ok(c) => u64::from_le_bytes(c.multiplier.0),
        Err(_) => 1f64.to_bits(),
    })
}
