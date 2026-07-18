//! Cross-Program Invocation into the TxLINE `txoracle` program.
//!
//! `validate_stat_v2` is declared `returns: bool` in the oracle IDL, takes a single
//! read-only, permissionless account (`daily_scores_merkle_roots`) and NO oracle
//! signer. So any program can invoke it and read the verdict back via
//! `get_return_data()`. We build the instruction by hand (discriminator + Borsh args)
//! because there is no published CPI crate for the oracle.
//!
//! Trust model: we do NOT re-derive or check the roots PDA ourselves. The oracle
//! program verifies (a) the account is the correct `daily_scores_roots` PDA for the
//! proof's epoch day, (b) the fixture sub-tree proof, (c) the main-tree proof against
//! the on-chain root, and (d) that the strategy fully covers the stats. If any check
//! fails the CPI errors and our transaction reverts. That is exactly what makes
//! settlement trustless: a forged or mismatched proof cannot return `true`.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{get_return_data, invoke},
};

use crate::errors::ProofBookError;
use crate::strategy::{NDimensionalStrategy, StatValidationInput};

/// Anchor discriminator for `validate_stat_v2` (from idl/txoracle.json).
pub const VALIDATE_STAT_V2_DISCRIMINATOR: [u8; 8] = [208, 215, 194, 214, 241, 71, 246, 178];

/// Invoke `txoracle::validate_stat_v2(payload, strategy)` and return its boolean verdict.
pub fn cpi_validate_stat_v2<'info>(
    txoracle_program: &AccountInfo<'info>,
    daily_scores_merkle_roots: &AccountInfo<'info>,
    payload: &StatValidationInput,
    strategy: &NDimensionalStrategy,
) -> Result<bool> {
    // instruction data = discriminator ++ borsh(payload) ++ borsh(strategy)
    // (Anchor concatenates each arg's Borsh encoding in declaration order after the
    // 8-byte discriminator, with no tuple length prefix, so this is exact.)
    let mut data = Vec::with_capacity(256);
    data.extend_from_slice(&VALIDATE_STAT_V2_DISCRIMINATOR);
    payload.serialize(&mut data)?;
    strategy.serialize(&mut data)?;

    let ix = Instruction {
        program_id: *txoracle_program.key,
        accounts: vec![AccountMeta::new_readonly(
            *daily_scores_merkle_roots.key,
            false,
        )],
        data,
    };

    invoke(
        &ix,
        &[
            daily_scores_merkle_roots.clone(),
            txoracle_program.clone(),
        ],
    )?;

    let (returning_program_id, ret) =
        get_return_data().ok_or_else(|| error!(ProofBookError::NoReturnData))?;
    require_keys_eq!(
        returning_program_id,
        *txoracle_program.key,
        ProofBookError::UnexpectedReturnProgram
    );

    // Oracle sets a single-byte bool via set_return_data: 0x01 = true.
    Ok(ret.first().copied().unwrap_or(0) == 1)
}
