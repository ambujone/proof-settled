//! ProofBook - proof-settled prediction markets for the TxODDS TxLINE World Cup track.
//!
//! Users escrow an SPL token (test-USDC on devnet) into a parimutuel market. When the
//! match is finalised, ANY keeper submits the TxLINE Merkle proof; the program CPIs
//! `txoracle::validate_stat_v2` and releases funds ONLY if the oracle confirms the
//! claimed outcome on-chain. No relayer, no admin override, no off-chain settlement.
//!
//! One program settles every market type - 1X2, over/under, BTTS, corners - because
//! each outcome carries its own stored predicate that expands into an oracle strategy.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{
    self, Mint, TokenAccount, TokenInterface, TransferChecked,
};

pub mod errors;
pub mod state;
pub mod strategy;
pub mod txoracle_cpi;

use errors::ProofBookError;
use state::*;
use strategy::{NDimensionalStrategy, StatValidationInput};
use txoracle_cpi::cpi_validate_stat_v2;

declare_id!("7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1");

/// TxLINE oracle program we CPI into. DEVNET value.
/// Mainnet: 9ExbZjAapQww1vfcisDmrngPinHTEfpjYRWMunJgcKaA
pub const TXORACLE_PROGRAM_ID: Pubkey = pubkey!("6pW64gN1s2uqjHkn1unFeEjAwJkPGHoppGvS715wyP2J");

/// `min_final_ts` is compared against a TxLINE proof `max_timestamp`, which is epoch
/// MILLISECONDS. A non-zero value below this floor is almost certainly a seconds/ms
/// unit mistake that would silently make the finality gate a no-op, so we reject it.
/// 1e12 ms ≈ 2001; any real fixture timestamp is well above it. 0 stays allowed (the
/// permissive demo default — see docs/audit-findings.md).
pub const MIN_FINAL_TS_MS_FLOOR: i64 = 1_000_000_000_000;

/// Reject a `min_final_ts` that isn't 0 or plausibly-milliseconds (a unit-sanity guard).
fn check_min_final_ts(min_final_ts: i64) -> Result<()> {
    require!(
        min_final_ts == 0 || min_final_ts >= MIN_FINAL_TS_MS_FLOOR,
        ProofBookError::BadFinalityUnit
    );
    Ok(())
}

#[program]
pub mod proofbook {
    use super::*;

    /// Create a market for a fixture with 2..=MAX_OUTCOMES mutually-exclusive outcomes.
    pub fn initialize_market(ctx: Context<InitializeMarket>, args: InitMarketArgs) -> Result<()> {
        require!(args.outcomes.len() >= 2, ProofBookError::TooFewOutcomes);
        require!(
            args.outcomes.len() <= MAX_OUTCOMES,
            ProofBookError::TooManyOutcomes
        );
        require!(
            args.stat_keys.len() <= MAX_STAT_KEYS && !args.stat_keys.is_empty(),
            ProofBookError::TooManyStatKeys
        );
        require!(
            args.title.len() <= MAX_TITLE_LEN,
            ProofBookError::TitleTooLong
        );
        require!(
            args.betting_close_ts <= args.settle_after_ts,
            ProofBookError::BadTimestamps
        );
        check_min_final_ts(args.min_final_ts)?;

        let mut outcomes: Vec<OutcomeDef> = Vec::with_capacity(args.outcomes.len());
        for o in args.outcomes.into_iter() {
            require!(o.label.len() <= MAX_LABEL_LEN, ProofBookError::LabelTooLong);
            require!(
                o.predicates.len() <= MAX_PREDICATES && !o.predicates.is_empty(),
                ProofBookError::TooManyPredicates
            );
            // Every predicate must index within the declared stat_keys, or the market
            // would be permanently unsettleable (a self-inflicted authoring error).
            for p in &o.predicates {
                require!(
                    predicate_indices_in_range(p, args.stat_keys.len()),
                    ProofBookError::PredicateIndexOutOfRange
                );
            }
            outcomes.push(OutcomeDef {
                label: o.label,
                predicates: o.predicates,
                pool: 0,
            });
        }

        let market = &mut ctx.accounts.market;
        market.authority = ctx.accounts.authority.key();
        market.token_mint = ctx.accounts.token_mint.key();
        market.vault = ctx.accounts.vault.key();
        market.fixture_id = args.fixture_id;
        market.nonce = args.nonce;
        market.betting_close_ts = args.betting_close_ts;
        market.settle_after_ts = args.settle_after_ts;
        market.min_final_ts = args.min_final_ts;
        market.stat_keys = args.stat_keys;
        market.outcomes = outcomes;
        market.total_pool = 0;
        market.status = STATUS_OPEN;
        market.winning_outcome = NO_WINNER;
        market.title = args.title;
        market.bump = ctx.bumps.market;

        emit!(MarketInitialized {
            market: market.key(),
            fixture_id: market.fixture_id,
            outcomes: market.outcomes.len() as u8,
        });
        Ok(())
    }

    /// Escrow `amount` of the market token behind `outcome_index`. Positions accumulate.
    pub fn place_bet(ctx: Context<PlaceBet>, outcome_index: u8, amount: u64) -> Result<()> {
        require!(amount > 0, ProofBookError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;

        {
            let market = &ctx.accounts.market;
            require!(market.status == STATUS_OPEN, ProofBookError::MarketNotOpen);
            require!(now < market.betting_close_ts, ProofBookError::BettingClosed);
            require!(
                (outcome_index as usize) < market.outcomes.len(),
                ProofBookError::InvalidOutcome
            );
        }

        // Pull funds into the vault (better signs).
        let decimals = ctx.accounts.token_mint.decimals;
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.better_token_account.to_account_info(),
                    mint: ctx.accounts.token_mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.better.to_account_info(),
                },
            ),
            amount,
            decimals,
        )?;

        // Record / accumulate the position.
        let position = &mut ctx.accounts.position;
        if position.amount == 0 && position.market == Pubkey::default() {
            position.market = ctx.accounts.market.key();
            position.better = ctx.accounts.better.key();
            position.outcome_index = outcome_index;
            position.claimed = false;
            position.bump = ctx.bumps.position;
        }
        position.amount = position
            .amount
            .checked_add(amount)
            .ok_or(ProofBookError::Overflow)?;

        let market = &mut ctx.accounts.market;
        market.total_pool = market
            .total_pool
            .checked_add(amount)
            .ok_or(ProofBookError::Overflow)?;
        let pool = &mut market.outcomes[outcome_index as usize].pool;
        *pool = pool.checked_add(amount).ok_or(ProofBookError::Overflow)?;

        emit!(BetPlaced {
            market: market.key(),
            better: ctx.accounts.better.key(),
            outcome_index,
            amount,
        });
        Ok(())
    }

    /// Permissionless settlement. Anyone submits the finalised-match proof; the oracle
    /// verifies it on-chain. If the claimed outcome's pool is empty, the market voids
    /// (so nobody's stake is stranded) instead of settling.
    pub fn settle_with_proof(
        ctx: Context<SettleWithProof>,
        winning_outcome_index: u8,
        payload: StatValidationInput,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &ctx.accounts.market;

        require!(market.status == STATUS_OPEN, ProofBookError::AlreadyResolved);
        require!(now >= market.settle_after_ts, ProofBookError::SettleTooEarly);
        require!(
            (winning_outcome_index as usize) < market.outcomes.len(),
            ProofBookError::InvalidOutcome
        );

        // Bind the proof to THIS fixture, and enforce a minimum-observation TIMESTAMP FLOOR.
        // NOTE: `max_timestamp >= min_final_ts` is a floor, NOT proof-of-finality. With
        // min_final_ts == 0 (the devnet demo default) it is permissive: an authentic mid-match
        // proof would pass. On-chain finality then rests on the operator-set `settle_after_ts`
        // plus the keeper choosing the `game_finalised` observation's proof. Production markets
        // should set min_final_ts to the fixture's expected full-time. See docs/audit-findings.md.
        require!(
            payload.fixture_summary.fixture_id == market.fixture_id,
            ProofBookError::FixtureMismatch
        );
        require!(
            payload.fixture_summary.update_stats.max_timestamp >= market.min_final_ts,
            ProofBookError::NotFinalised
        );

        // The submitted stats must be EXACTLY the market's declared keys, IN ORDER.
        // The frozen predicates reference stats by positional index (stats[0], stats[1], …),
        // so binding must be positional: a reordered or duplicated set of individually
        // authentic leaves would otherwise let a keeper settle the wrong outcome and drain
        // the pool. Check key == stat_keys[i] at each index, not mere set membership.
        require!(
            payload.stats.len() == market.stat_keys.len(),
            ProofBookError::StatKeyMismatch
        );
        for (i, leaf) in payload.stats.iter().enumerate() {
            require!(
                leaf.stat.key == market.stat_keys[i],
                ProofBookError::StatKeyMismatch
            );
        }

        // Expand the FROZEN predicate for the claimed outcome and verify on-chain.
        // (The escrow path reuses the same checks via the shared `verify_condition` helper;
        // the market path is kept inline here so it stays byte-identical to the audited,
        // deployed bytecode — unifying the two is a clean follow-up to do with a redeploy.)
        let strat = market.outcomes[winning_outcome_index as usize].to_strategy()?;
        let won = cpi_validate_stat_v2(
            &ctx.accounts.txoracle_program.to_account_info(),
            &ctx.accounts.daily_scores_merkle_roots.to_account_info(),
            &payload,
            &strat,
        )?;
        require!(won, ProofBookError::ProofRejected);

        let winning_pool = market.outcomes[winning_outcome_index as usize].pool;
        let market = &mut ctx.accounts.market;
        if winning_pool == 0 {
            // Correct outcome, but nobody backed it -> void so losers can refund.
            market.status = STATUS_VOIDED;
            market.winning_outcome = NO_WINNER;
            emit!(MarketVoided {
                market: market.key(),
                reason: 1,
            });
        } else {
            market.status = STATUS_SETTLED;
            market.winning_outcome = winning_outcome_index;
            emit!(MarketSettled {
                market: market.key(),
                winning_outcome: winning_outcome_index,
                total_pool: market.total_pool,
                winning_pool,
            });
        }
        Ok(())
    }

    /// Winner claims their parimutuel share: amount * total_pool / winning_pool.
    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        let (payout, mint_key, fixture_id, nonce, authority, bump) = {
            let market = &ctx.accounts.market;
            require!(market.status == STATUS_SETTLED, ProofBookError::NotSettled);
            let position = &ctx.accounts.position;
            require!(
                position.outcome_index == market.winning_outcome,
                ProofBookError::NotAWinner
            );
            require!(!position.claimed, ProofBookError::AlreadyClaimed);

            let winning_pool = market.outcomes[market.winning_outcome as usize].pool;
            require!(winning_pool > 0, ProofBookError::EmptyWinningPool);
            let payout = (position.amount as u128)
                .checked_mul(market.total_pool as u128)
                .ok_or(ProofBookError::Overflow)?
                .checked_div(winning_pool as u128)
                .ok_or(ProofBookError::Overflow)? as u64;
            (
                payout,
                market.token_mint,
                market.fixture_id,
                market.nonce,
                market.authority,
                market.bump,
            )
        };

        payout_from_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            &ctx.accounts.better_token_account,
            &ctx.accounts.token_mint,
            &ctx.accounts.market.to_account_info(),
            payout,
            ctx.accounts.token_mint.decimals,
            authority,
            fixture_id,
            nonce,
            bump,
        )?;

        ctx.accounts.position.claimed = true;
        emit!(Claimed {
            market: ctx.accounts.market.key(),
            better: ctx.accounts.better.key(),
            amount: payout,
        });
        let _ = mint_key;
        Ok(())
    }

    /// Void an unsettled market once the grace period passes (abandoned / no proof).
    pub fn void_market(ctx: Context<VoidMarket>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.status == STATUS_OPEN, ProofBookError::AlreadyResolved);
        require!(
            now >= market.settle_after_ts + VOID_GRACE_SECS,
            ProofBookError::VoidTooEarly
        );
        market.status = STATUS_VOIDED;
        market.winning_outcome = NO_WINNER;
        emit!(MarketVoided {
            market: market.key(),
            reason: 0,
        });
        Ok(())
    }

    /// Refund the full stake from a voided market.
    pub fn claim_refund(ctx: Context<Claim>) -> Result<()> {
        let (payout, fixture_id, nonce, authority, bump) = {
            let market = &ctx.accounts.market;
            require!(market.status == STATUS_VOIDED, ProofBookError::NotVoided);
            let position = &ctx.accounts.position;
            require!(!position.claimed, ProofBookError::AlreadyClaimed);
            (
                position.amount,
                market.fixture_id,
                market.nonce,
                market.authority,
                market.bump,
            )
        };

        payout_from_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            &ctx.accounts.better_token_account,
            &ctx.accounts.token_mint,
            &ctx.accounts.market.to_account_info(),
            payout,
            ctx.accounts.token_mint.decimals,
            authority,
            fixture_id,
            nonce,
            bump,
        )?;

        ctx.accounts.position.claimed = true;
        emit!(Refunded {
            market: ctx.accounts.market.key(),
            better: ctx.accounts.better.key(),
            amount: payout,
        });
        Ok(())
    }

    // ===== Escrow (milestone / bounty) =======================================
    // Same trustless verifier as a market, wrapped in a 1-funder -> 1-beneficiary
    // release. `release_escrow` reuses the SAME `verify_condition` primitive as
    // `settle_with_proof`; only the payout shape differs.

    /// Open a milestone/bounty escrow: the funder locks `amount`, freezing the release
    /// condition ("metric >= target") and the beneficiary/deadline.
    pub fn open_escrow(ctx: Context<OpenEscrow>, args: OpenEscrowArgs) -> Result<()> {
        require!(args.amount > 0, ProofBookError::ZeroEscrowAmount);
        require!(!args.stat_keys.is_empty(), ProofBookError::TooManyStatKeys);
        require!(args.stat_keys.len() <= MAX_STAT_KEYS, ProofBookError::TooManyStatKeys);
        require!(
            args.release_after_ts <= args.refund_after_ts,
            ProofBookError::BadEscrowTimestamps
        );
        check_min_final_ts(args.min_final_ts)?;
        // Well-formedness: every predicate index must be within the declared stat_keys.
        require!(
            predicate_indices_in_range(&args.condition, args.stat_keys.len()),
            ProofBookError::PredicateIndexOutOfRange
        );
        // v0 implements only the TxLINE Merkle CPI verifier; attestor / on-chain slot in later.
        require!(
            args.verifier == VERIFIER_TXLINE_MERKLE,
            ProofBookError::UnsupportedVerifier
        );

        // Pull the funds into the escrow vault.
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.funder_token_account.to_account_info(),
                    mint: ctx.accounts.token_mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            args.amount,
            ctx.accounts.token_mint.decimals,
        )?;

        let escrow = &mut ctx.accounts.escrow;
        escrow.funder = ctx.accounts.funder.key();
        escrow.beneficiary = args.beneficiary;
        escrow.token_mint = ctx.accounts.token_mint.key();
        escrow.vault = ctx.accounts.vault.key();
        escrow.subject_id = args.subject_id;
        escrow.nonce = args.nonce;
        escrow.stat_keys = args.stat_keys;
        escrow.condition = args.condition;
        escrow.amount = args.amount;
        escrow.min_final_ts = args.min_final_ts;
        escrow.release_after_ts = args.release_after_ts;
        escrow.refund_after_ts = args.refund_after_ts;
        escrow.verifier = args.verifier;
        escrow.status = ESCROW_FUNDED;
        escrow.bump = ctx.bumps.escrow;

        emit!(EscrowOpened {
            escrow: escrow.key(),
            funder: escrow.funder,
            beneficiary: escrow.beneficiary,
            amount: escrow.amount,
        });
        Ok(())
    }

    /// Release the escrow to the beneficiary IFF the frozen condition is proven on-chain.
    /// Permissionless: anyone may submit the proof, but only the beneficiary is paid.
    pub fn release_escrow(ctx: Context<ReleaseEscrow>, payload: StatValidationInput) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (amount, subject_id, nonce, bump, funder, min_final_ts, verifier, status, release_after_ts) = {
            let e = &ctx.accounts.escrow;
            (
                e.amount, e.subject_id, e.nonce, e.bump, e.funder, e.min_final_ts,
                e.verifier, e.status, e.release_after_ts,
            )
        };
        require!(status == ESCROW_FUNDED, ProofBookError::EscrowNotFunded);
        require!(now >= release_after_ts, ProofBookError::ReleaseTooEarly);
        require!(verifier == VERIFIER_TXLINE_MERKLE, ProofBookError::UnsupportedVerifier);

        let strategy = condition_to_strategy(&ctx.accounts.escrow.condition)?;
        let stat_keys = ctx.accounts.escrow.stat_keys.clone();
        let won = verify_condition(
            &ctx.accounts.txoracle_program.to_account_info(),
            &ctx.accounts.daily_scores_merkle_roots.to_account_info(),
            &payload,
            &strategy,
            subject_id,
            &stat_keys,
            min_final_ts,
        )?;
        require!(won, ProofBookError::ProofRejected);

        payout_from_escrow_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            &ctx.accounts.beneficiary_token_account,
            &ctx.accounts.token_mint,
            &ctx.accounts.escrow.to_account_info(),
            amount,
            ctx.accounts.token_mint.decimals,
            funder,
            subject_id,
            nonce,
            bump,
        )?;

        ctx.accounts.escrow.status = ESCROW_RELEASED;
        emit!(EscrowReleased {
            escrow: ctx.accounts.escrow.key(),
            beneficiary: ctx.accounts.escrow.beneficiary,
            amount,
        });
        Ok(())
    }

    /// Refund the funder after the deadline if the condition was never proven.
    pub fn refund_escrow(ctx: Context<RefundEscrow>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (amount, subject_id, nonce, bump, funder, status, refund_after_ts) = {
            let e = &ctx.accounts.escrow;
            (e.amount, e.subject_id, e.nonce, e.bump, e.funder, e.status, e.refund_after_ts)
        };
        require!(status == ESCROW_FUNDED, ProofBookError::EscrowNotFunded);
        require!(now >= refund_after_ts, ProofBookError::RefundTooEarly);

        payout_from_escrow_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            &ctx.accounts.funder_token_account,
            &ctx.accounts.token_mint,
            &ctx.accounts.escrow.to_account_info(),
            amount,
            ctx.accounts.token_mint.decimals,
            funder,
            subject_id,
            nonce,
            bump,
        )?;

        ctx.accounts.escrow.status = ESCROW_REFUNDED;
        emit!(EscrowRefunded {
            escrow: ctx.accounts.escrow.key(),
            funder,
            amount,
        });
        Ok(())
    }
}

/// Transfer `amount` out of the market vault, signed by the market PDA.
#[allow(clippy::too_many_arguments)]
fn payout_from_vault<'info>(
    token_program: &Interface<'info, TokenInterface>,
    vault: &InterfaceAccount<'info, TokenAccount>,
    dest: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    market_ai: &AccountInfo<'info>,
    amount: u64,
    decimals: u8,
    authority: Pubkey,
    fixture_id: i64,
    nonce: u64,
    bump: u8,
) -> Result<()> {
    let fixture_bytes = fixture_id.to_le_bytes();
    let nonce_bytes = nonce.to_le_bytes();
    let seeds: &[&[u8]] = &[
        b"market",
        authority.as_ref(),
        fixture_bytes.as_ref(),
        nonce_bytes.as_ref(),
        std::slice::from_ref(&bump),
    ];
    let signer: &[&[&[u8]]] = &[seeds];

    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            TransferChecked {
                from: vault.to_account_info(),
                mint: mint.to_account_info(),
                to: dest.to_account_info(),
                authority: market_ai.clone(),
            },
            signer,
        ),
        amount,
        decimals,
    )
}

/// The shared trustless settlement primitive used by BOTH markets and escrows.
///
/// Binds the proof to a subject and to the declared stat keys, enforces the timestamp
/// floor, then CPIs the oracle and returns its boolean verdict:
///  - `fixture_id == subject_id`                         (the proof is about THIS subject)
///  - `payload.stats[i].key == stat_keys[i]` for all i   (POSITIONAL binding — predicates
///    index stats by position, so a reordered/duplicated set of authentic leaves must revert)
///  - `max_timestamp >= min_final_ts`                    (minimum-observation TIMESTAMP FLOOR;
///    NOT proof-of-finality — with min_final_ts == 0 it is permissive. See docs/audit-findings.md)
///  - `cpi_validate_stat_v2(strategy)`                   (the oracle verifies the Merkle proofs +
///    coverage; a forged or mismatched proof cannot return true)
#[allow(clippy::too_many_arguments)]
fn verify_condition<'info>(
    txoracle_program: &AccountInfo<'info>,
    daily_scores_merkle_roots: &AccountInfo<'info>,
    payload: &StatValidationInput,
    strategy: &NDimensionalStrategy,
    subject_id: i64,
    stat_keys: &[u32],
    min_final_ts: i64,
) -> Result<bool> {
    require!(
        payload.fixture_summary.fixture_id == subject_id,
        ProofBookError::FixtureMismatch
    );
    require!(
        payload.fixture_summary.update_stats.max_timestamp >= min_final_ts,
        ProofBookError::NotFinalised
    );
    require!(
        payload.stats.len() == stat_keys.len(),
        ProofBookError::StatKeyMismatch
    );
    for (i, leaf) in payload.stats.iter().enumerate() {
        require!(leaf.stat.key == stat_keys[i], ProofBookError::StatKeyMismatch);
    }
    cpi_validate_stat_v2(txoracle_program, daily_scores_merkle_roots, payload, strategy)
}

/// Transfer `amount` out of an escrow vault, signed by the escrow PDA.
#[allow(clippy::too_many_arguments)]
fn payout_from_escrow_vault<'info>(
    token_program: &Interface<'info, TokenInterface>,
    vault: &InterfaceAccount<'info, TokenAccount>,
    dest: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    escrow_ai: &AccountInfo<'info>,
    amount: u64,
    decimals: u8,
    funder: Pubkey,
    subject_id: i64,
    nonce: u64,
    bump: u8,
) -> Result<()> {
    let subject_bytes = subject_id.to_le_bytes();
    let nonce_bytes = nonce.to_le_bytes();
    let seeds: &[&[u8]] = &[
        b"escrow",
        funder.as_ref(),
        subject_bytes.as_ref(),
        nonce_bytes.as_ref(),
        std::slice::from_ref(&bump),
    ];
    let signer: &[&[&[u8]]] = &[seeds];

    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            TransferChecked {
                from: vault.to_account_info(),
                mint: mint.to_account_info(),
                to: dest.to_account_info(),
                authority: escrow_ai.clone(),
            },
            signer,
        ),
        amount,
        decimals,
    )
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OpenEscrowArgs {
    pub subject_id: i64,
    pub nonce: u64,
    pub beneficiary: Pubkey,
    pub stat_keys: Vec<u32>,
    pub condition: StoredPredicate,
    pub amount: u64,
    pub min_final_ts: i64,
    pub release_after_ts: i64,
    pub refund_after_ts: i64,
    pub verifier: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OutcomeInput {
    pub label: String,
    pub predicates: Vec<StoredPredicate>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitMarketArgs {
    pub fixture_id: i64,
    pub nonce: u64,
    pub title: String,
    pub betting_close_ts: i64,
    pub settle_after_ts: i64,
    pub min_final_ts: i64,
    pub stat_keys: Vec<u32>,
    pub outcomes: Vec<OutcomeInput>,
}

#[derive(Accounts)]
#[instruction(args: InitMarketArgs)]
pub struct InitializeMarket<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + Market::MAX_SIZE,
        seeds = [
            b"market",
            authority.key().as_ref(),
            args.fixture_id.to_le_bytes().as_ref(),
            args.nonce.to_le_bytes().as_ref(),
        ],
        bump
    )]
    pub market: Account<'info, Market>,

    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = authority,
        associated_token::mint = token_mint,
        associated_token::authority = market,
        associated_token::token_program = token_program,
    )]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(outcome_index: u8)]
pub struct PlaceBet<'info> {
    #[account(mut)]
    pub better: Signer<'info>,

    #[account(
        mut,
        seeds = [
            b"market",
            market.authority.as_ref(),
            market.fixture_id.to_le_bytes().as_ref(),
            market.nonce.to_le_bytes().as_ref(),
        ],
        bump = market.bump
    )]
    pub market: Account<'info, Market>,

    #[account(mut, address = market.vault)]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = market.token_mint,
        token::authority = better,
    )]
    pub better_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(address = market.token_mint)]
    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init_if_needed,
        payer = better,
        space = 8 + BetPosition::MAX_SIZE,
        seeds = [b"bet", market.key().as_ref(), better.key().as_ref(), &[outcome_index]],
        bump
    )]
    pub position: Account<'info, BetPosition>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleWithProof<'info> {
    /// Anyone may settle - settlement is permissionless and proof-gated.
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [
            b"market",
            market.authority.as_ref(),
            market.fixture_id.to_le_bytes().as_ref(),
            market.nonce.to_le_bytes().as_ref(),
        ],
        bump = market.bump
    )]
    pub market: Account<'info, Market>,

    /// CHECK: forwarded to the oracle CPI; the oracle verifies this is the correct
    /// `daily_scores_roots` PDA for the proof's epoch day (error InvalidPda otherwise).
    pub daily_scores_merkle_roots: UncheckedAccount<'info>,

    /// CHECK: pinned to the known TxLINE oracle program id.
    #[account(address = TXORACLE_PROGRAM_ID)]
    pub txoracle_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub better: Signer<'info>,

    #[account(
        mut,
        seeds = [
            b"market",
            market.authority.as_ref(),
            market.fixture_id.to_le_bytes().as_ref(),
            market.nonce.to_le_bytes().as_ref(),
        ],
        bump = market.bump
    )]
    pub market: Account<'info, Market>,

    #[account(mut, address = market.vault)]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = market.token_mint,
        token::authority = better,
    )]
    pub better_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(address = market.token_mint)]
    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        has_one = market,
        has_one = better,
        seeds = [b"bet", market.key().as_ref(), better.key().as_ref(), &[position.outcome_index]],
        bump = position.bump
    )]
    pub position: Account<'info, BetPosition>,

    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct VoidMarket<'info> {
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [
            b"market",
            market.authority.as_ref(),
            market.fixture_id.to_le_bytes().as_ref(),
            market.nonce.to_le_bytes().as_ref(),
        ],
        bump = market.bump
    )]
    pub market: Account<'info, Market>,
}

// ---- Escrow account contexts ------------------------------------------------

#[derive(Accounts)]
#[instruction(args: OpenEscrowArgs)]
pub struct OpenEscrow<'info> {
    #[account(mut)]
    pub funder: Signer<'info>,

    #[account(
        init,
        payer = funder,
        space = 8 + Escrow::MAX_SIZE,
        seeds = [
            b"escrow",
            funder.key().as_ref(),
            args.subject_id.to_le_bytes().as_ref(),
            args.nonce.to_le_bytes().as_ref(),
        ],
        bump
    )]
    pub escrow: Account<'info, Escrow>,

    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = funder,
        associated_token::mint = token_mint,
        associated_token::authority = escrow,
        associated_token::token_program = token_program,
    )]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = token_mint,
        token::authority = funder,
    )]
    pub funder_token_account: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReleaseEscrow<'info> {
    /// Anyone may push the release proof; only the beneficiary is paid.
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [
            b"escrow",
            escrow.funder.as_ref(),
            escrow.subject_id.to_le_bytes().as_ref(),
            escrow.nonce.to_le_bytes().as_ref(),
        ],
        bump = escrow.bump
    )]
    pub escrow: Account<'info, Escrow>,

    #[account(mut, address = escrow.vault)]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = escrow.token_mint,
        token::authority = escrow.beneficiary,
    )]
    pub beneficiary_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(address = escrow.token_mint)]
    pub token_mint: InterfaceAccount<'info, Mint>,

    /// CHECK: forwarded to the oracle CPI; the oracle verifies this is the correct
    /// `daily_scores_roots` PDA for the proof's epoch day (error otherwise).
    pub daily_scores_merkle_roots: UncheckedAccount<'info>,

    /// CHECK: pinned to the known TxLINE oracle program id.
    #[account(address = TXORACLE_PROGRAM_ID)]
    pub txoracle_program: UncheckedAccount<'info>,

    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct RefundEscrow<'info> {
    /// Anyone may trigger the refund; funds always go to the funder.
    pub caller: Signer<'info>,

    #[account(
        mut,
        seeds = [
            b"escrow",
            escrow.funder.as_ref(),
            escrow.subject_id.to_le_bytes().as_ref(),
            escrow.nonce.to_le_bytes().as_ref(),
        ],
        bump = escrow.bump
    )]
    pub escrow: Account<'info, Escrow>,

    #[account(mut, address = escrow.vault)]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = escrow.token_mint,
        token::authority = escrow.funder,
    )]
    pub funder_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(address = escrow.token_mint)]
    pub token_mint: InterfaceAccount<'info, Mint>,

    pub token_program: Interface<'info, TokenInterface>,
}

#[event]
pub struct MarketInitialized {
    pub market: Pubkey,
    pub fixture_id: i64,
    pub outcomes: u8,
}

#[event]
pub struct BetPlaced {
    pub market: Pubkey,
    pub better: Pubkey,
    pub outcome_index: u8,
    pub amount: u64,
}

#[event]
pub struct MarketSettled {
    pub market: Pubkey,
    pub winning_outcome: u8,
    pub total_pool: u64,
    pub winning_pool: u64,
}

#[event]
pub struct MarketVoided {
    pub market: Pubkey,
    /// 0 = grace-period void, 1 = correct outcome had an empty pool.
    pub reason: u8,
}

#[event]
pub struct Claimed {
    pub market: Pubkey,
    pub better: Pubkey,
    pub amount: u64,
}

#[event]
pub struct Refunded {
    pub market: Pubkey,
    pub better: Pubkey,
    pub amount: u64,
}

#[event]
pub struct EscrowOpened {
    pub escrow: Pubkey,
    pub funder: Pubkey,
    pub beneficiary: Pubkey,
    pub amount: u64,
}

#[event]
pub struct EscrowReleased {
    pub escrow: Pubkey,
    pub beneficiary: Pubkey,
    pub amount: u64,
}

#[event]
pub struct EscrowRefunded {
    pub escrow: Pubkey,
    pub funder: Pubkey,
    pub amount: u64,
}
