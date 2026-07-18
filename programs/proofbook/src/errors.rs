use anchor_lang::prelude::*;

#[error_code]
pub enum ProofBookError {
    #[msg("Market is not open for betting")]
    MarketNotOpen,
    #[msg("Betting has closed for this market")]
    BettingClosed,
    #[msg("Market has already been settled or voided")]
    AlreadyResolved,
    #[msg("Too early to settle - settle_after_ts has not passed")]
    SettleTooEarly,
    #[msg("Proof fixture id does not match the market fixture")]
    FixtureMismatch,
    #[msg("Proof is not from a finalised match (max_timestamp < min_final_ts)")]
    NotFinalised,
    #[msg("Outcome index out of range")]
    InvalidOutcome,
    #[msg("Bet amount must be greater than zero")]
    ZeroAmount,
    #[msg("Proof stats do not match the market's declared stat keys")]
    StatKeyMismatch,
    #[msg("The oracle rejected the proof for the claimed outcome")]
    ProofRejected,
    #[msg("Oracle CPI returned no data")]
    NoReturnData,
    #[msg("Return data came from an unexpected program")]
    UnexpectedReturnProgram,
    #[msg("Market is not settled")]
    NotSettled,
    #[msg("This position did not back the winning outcome")]
    NotAWinner,
    #[msg("Position already claimed")]
    AlreadyClaimed,
    #[msg("Market is not voided")]
    NotVoided,
    #[msg("Void grace period has not elapsed")]
    VoidTooEarly,
    #[msg("Too many outcomes")]
    TooManyOutcomes,
    #[msg("A market needs at least two outcomes")]
    TooFewOutcomes,
    #[msg("Too many predicates on an outcome")]
    TooManyPredicates,
    #[msg("Outcome label too long")]
    LabelTooLong,
    #[msg("Too many stat keys")]
    TooManyStatKeys,
    #[msg("Title too long")]
    TitleTooLong,
    #[msg("Inconsistent market timestamps")]
    BadTimestamps,
    #[msg("Numeric overflow")]
    Overflow,
    #[msg("Winning pool is empty")]
    EmptyWinningPool,

    // --- Escrow (milestone / bounty) ---
    #[msg("Escrow is not in the Funded state")]
    EscrowNotFunded,
    #[msg("Too early to release - release_after_ts has not passed")]
    ReleaseTooEarly,
    #[msg("Too early to refund - refund_after_ts has not passed")]
    RefundTooEarly,
    #[msg("A predicate references a stat index outside stat_keys range")]
    PredicateIndexOutOfRange,
    #[msg("Escrow amount must be greater than zero")]
    ZeroEscrowAmount,
    #[msg("Inconsistent escrow timestamps (need release_after_ts <= refund_after_ts)")]
    BadEscrowTimestamps,
    #[msg("Unsupported or not-yet-implemented verifier for this escrow")]
    UnsupportedVerifier,
    #[msg("min_final_ts must be 0 or a millisecond-scale timestamp (>= 1_000_000_000_000)")]
    BadFinalityUnit,
}
