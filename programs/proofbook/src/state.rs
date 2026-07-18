//! On-chain state: markets, outcomes, and bet positions.
//!
//! Each outcome stores a compact predicate list that is fixed at market creation.
//! At settlement the program expands it into the oracle's `NDimensionalStrategy` and
//! CPIs `validate_stat_v2`. Because the predicate is frozen at creation, a keeper can
//! never fabricate the settlement condition - it can only submit a proof and claim an
//! outcome index; the oracle decides whether that outcome is actually true.

use anchor_lang::prelude::*;

use crate::errors::ProofBookError;
use crate::strategy::{
    BinaryExpression, Comparison, NDimensionalStrategy, StatPredicate, TraderPredicate,
};

pub const MAX_OUTCOMES: usize = 6;
pub const MAX_PREDICATES: usize = 3;
pub const MAX_LABEL_LEN: usize = 24;
pub const MAX_STAT_KEYS: usize = 6;
pub const MAX_TITLE_LEN: usize = 80;

pub const STATUS_OPEN: u8 = 0;
pub const STATUS_SETTLED: u8 = 1;
pub const STATUS_VOIDED: u8 = 2;

pub const NO_WINNER: u8 = 255;

/// Seconds after `settle_after_ts` before anyone can void an unsettled market.
pub const VOID_GRACE_SECS: i64 = 6 * 60 * 60;

const CMP_GREATER: u8 = 0;
const CMP_LESS: u8 = 1;
const CMP_EQUAL: u8 = 2;
const OP_ADD: u8 = 0;
const OP_SUBTRACT: u8 = 1;

fn comparison_from(code: u8) -> Result<Comparison> {
    match code {
        CMP_GREATER => Ok(Comparison::GreaterThan),
        CMP_LESS => Ok(Comparison::LessThan),
        CMP_EQUAL => Ok(Comparison::EqualTo),
        _ => err!(ProofBookError::InvalidOutcome),
    }
}

fn op_from(code: u8) -> Result<BinaryExpression> {
    match code {
        OP_ADD => Ok(BinaryExpression::Add),
        OP_SUBTRACT => Ok(BinaryExpression::Subtract),
        _ => err!(ProofBookError::InvalidOutcome),
    }
}

/// Compact, storage-friendly predicate. Mirrors `StatPredicate` but with primitive
/// enum codes so the on-chain layout is fixed-size and easy to size.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub enum StoredPredicate {
    Single {
        index: u8,
        threshold: i32,
        comparison: u8,
    },
    Binary {
        index_a: u8,
        index_b: u8,
        op: u8,
        threshold: i32,
        comparison: u8,
    },
}

impl StoredPredicate {
    // 1 byte enum tag + largest variant (Binary: u8+u8+u8+i32+u8 = 8)
    pub const MAX_SIZE: usize = 1 + 8;

    pub fn to_oracle(&self) -> Result<StatPredicate> {
        Ok(match *self {
            StoredPredicate::Single {
                index,
                threshold,
                comparison,
            } => StatPredicate::Single {
                index,
                predicate: TraderPredicate {
                    threshold,
                    comparison: comparison_from(comparison)?,
                },
            },
            StoredPredicate::Binary {
                index_a,
                index_b,
                op,
                threshold,
                comparison,
            } => StatPredicate::Binary {
                index_a,
                index_b,
                op: op_from(op)?,
                predicate: TraderPredicate {
                    threshold,
                    comparison: comparison_from(comparison)?,
                },
            },
        })
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct OutcomeDef {
    pub label: String,
    pub predicates: Vec<StoredPredicate>,
    pub pool: u64,
}

impl OutcomeDef {
    pub const MAX_SIZE: usize =
        (4 + MAX_LABEL_LEN) + (4 + MAX_PREDICATES * StoredPredicate::MAX_SIZE) + 8;

    /// Expand this outcome's stored predicates into an oracle strategy. We only use
    /// discrete predicates (covers 1X2, over/under, BTTS, corners); geometric targets
    /// stay empty.
    pub fn to_strategy(&self) -> Result<NDimensionalStrategy> {
        let mut discrete = Vec::with_capacity(self.predicates.len());
        for p in &self.predicates {
            discrete.push(p.to_oracle()?);
        }
        Ok(NDimensionalStrategy {
            geometric_targets: vec![],
            distance_predicate: None,
            discrete_predicates: discrete,
        })
    }
}

#[account]
pub struct Market {
    pub authority: Pubkey,
    pub token_mint: Pubkey,
    pub vault: Pubkey,
    pub fixture_id: i64,
    pub nonce: u64,
    /// Betting closes at this UNIX time (seconds).
    pub betting_close_ts: i64,
    /// Settlement cannot run before this UNIX time (seconds).
    pub settle_after_ts: i64,
    /// A proof's `max_timestamp` (milliseconds) must be >= this to count as final.
    pub min_final_ts: i64,
    /// Requested TxLINE stat keys, positional (statKeys[0] == strategy index 0).
    pub stat_keys: Vec<u32>,
    pub outcomes: Vec<OutcomeDef>,
    pub total_pool: u64,
    pub status: u8,
    pub winning_outcome: u8,
    pub title: String,
    pub bump: u8,
}

impl Market {
    pub const MAX_SIZE: usize = 32 + 32 + 32
        + 8 + 8 + 8 + 8 + 8
        + (4 + MAX_STAT_KEYS * 4)
        + (4 + MAX_OUTCOMES * OutcomeDef::MAX_SIZE)
        + 8 + 1 + 1
        + (4 + MAX_TITLE_LEN)
        + 1;
}

#[account]
pub struct BetPosition {
    pub market: Pubkey,
    pub better: Pubkey,
    pub outcome_index: u8,
    pub amount: u64,
    pub claimed: bool,
    pub bump: u8,
}

impl BetPosition {
    pub const MAX_SIZE: usize = 32 + 32 + 1 + 8 + 1 + 1;
}

// ---- Escrow (milestone / bounty) --------------------------------------------
//
// An escrow is the SAME trustless verifier as a market (a frozen predicate proven
// on-chain), wrapped in a 1-funder -> 1-beneficiary release instead of a parimutuel
// pool. The funder locks an amount; it releases to the beneficiary only when the
// condition ("metric >= target") is proven, else the funder can reclaim after a deadline.

pub const ESCROW_FUNDED: u8 = 0;
pub const ESCROW_RELEASED: u8 = 1;
pub const ESCROW_REFUNDED: u8 = 2;

/// How the escrow's condition is proven. The Escrow lifecycle is identical across
/// verifiers; only `release_escrow` branches on this. v0 implements TxLINE Merkle CPI;
/// attestor (ed25519) and on-chain-metric verifiers are structured to slot in later.
pub const VERIFIER_TXLINE_MERKLE: u8 = 0;
pub const VERIFIER_ATTESTOR: u8 = 1;
pub const VERIFIER_ONCHAIN: u8 = 2;

/// True if every stat index referenced by the predicate is within `0..n`.
pub fn predicate_indices_in_range(p: &StoredPredicate, n: usize) -> bool {
    match *p {
        StoredPredicate::Single { index, .. } => (index as usize) < n,
        StoredPredicate::Binary { index_a, index_b, .. } => {
            (index_a as usize) < n && (index_b as usize) < n
        }
    }
}

/// Expand a single frozen condition into the oracle strategy (one discrete predicate).
pub fn condition_to_strategy(p: &StoredPredicate) -> Result<NDimensionalStrategy> {
    Ok(NDimensionalStrategy {
        geometric_targets: vec![],
        distance_predicate: None,
        discrete_predicates: vec![p.to_oracle()?],
    })
}

#[account]
pub struct Escrow {
    pub funder: Pubkey,
    pub beneficiary: Pubkey,
    pub token_mint: Pubkey,
    pub vault: Pubkey,
    /// What the proof must be about (fixture / entity / bounty id).
    pub subject_id: i64,
    pub nonce: u64,
    /// Positional metric stat keys (statKeys[0] == strategy index 0). Usually one.
    pub stat_keys: Vec<u32>,
    /// Frozen release condition, e.g. `Single { index, threshold: target-1, GreaterThan }`.
    pub condition: StoredPredicate,
    pub amount: u64,
    /// Proof `max_timestamp` (ms) must be >= this (finality floor; 0 = permissive).
    pub min_final_ts: i64,
    /// Earliest a release can be submitted.
    pub release_after_ts: i64,
    /// Funder can reclaim after this if still Funded (the deadline).
    pub refund_after_ts: i64,
    pub verifier: u8,
    pub status: u8,
    pub bump: u8,
}

impl Escrow {
    pub const MAX_SIZE: usize = 32 + 32 + 32 + 32
        + 8 + 8
        + (4 + MAX_STAT_KEYS * 4)
        + StoredPredicate::MAX_SIZE
        + 8 + 8 + 8 + 8
        + 1 + 1 + 1;
}
