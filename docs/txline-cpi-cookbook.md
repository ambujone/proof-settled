# Verify a TxLINE proof on-chain from another Solana program

> A drop-in integration guide for the one thing the TxLINE docs don't yet cover:
> **calling `txoracle::validate_stat_v2` from your own program via CPI and reading the
> boolean verdict back.** Everything here is extracted from a working, deployed integration
> (ProofBook, devnet `7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1`) — the exact layout,
> PDA derivation, and return-data parsing we had to reverse-engineer from the IDL. Sponsor
> feedback made concrete: copy this into the oracle docs and the next integrator is done in
> an afternoon.

The oracle's on-chain `validate_stat_v2` is the highest-leverage primitive TxLINE ships: it
verifies a fixture's Merkle proof **against its own on-chain root** and returns a single
`bool`. That means any program can make settlement/verification **trustless** without
re-implementing Merkle logic — you invoke the oracle and gate on its verdict. This doc is the
missing "how".

---

## TL;DR (the whole integration in six facts)

1. **One instruction:** `validate_stat_v2(payload: StatValidationInput, strategy: NDimensionalStrategy) -> bool`.
2. **Discriminator:** `[208, 215, 194, 214, 241, 71, 246, 178]` (Anchor 8-byte, from `idl/txoracle.json`).
3. **Instruction data:** `discriminator ++ borsh(payload) ++ borsh(strategy)` — concatenated in
   declaration order, **no tuple length prefix**.
4. **Accounts:** exactly one — the `daily_scores_roots` PDA for the proof's epoch day,
   passed **read-only, not a signer**. No oracle signer, no other accounts.
5. **Verdict:** read via `get_return_data()`; the oracle sets a single byte, `0x01` = `true`.
6. **You don't derive/verify the root yourself.** The oracle checks the PDA is correct for the
   proof's epoch day, verifies the sub-tree + main-tree proofs against its on-chain root, and
   checks stat coverage. A forged or mismatched proof simply cannot return `true`.

Program IDs:

| Cluster | `txoracle` program id |
|---|---|
| **devnet** | `6pW64gN1s2uqjHkn1unFeEjAwJkPGHoppGvS715wyP2J` |
| **mainnet** | `9ExbZjAapQww1vfcisDmrngPinHTEfpjYRWMunJgcKaA` |

---

## 1. The CPI, end to end (Rust)

There is no published CPI crate for the oracle, so build the instruction by hand. This is the
entire call — discriminator, Borsh args, one read-only account, and return-data parsing:

```rust
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{get_return_data, invoke},
};

/// Anchor discriminator for `validate_stat_v2` (from idl/txoracle.json).
pub const VALIDATE_STAT_V2_DISCRIMINATOR: [u8; 8] = [208, 215, 194, 214, 241, 71, 246, 178];

pub fn cpi_validate_stat_v2<'info>(
    txoracle_program: &AccountInfo<'info>,
    daily_scores_merkle_roots: &AccountInfo<'info>, // the daily_scores_roots PDA (read-only)
    payload: &StatValidationInput,
    strategy: &NDimensionalStrategy,
) -> Result<bool> {
    // instruction data = discriminator ++ borsh(payload) ++ borsh(strategy)
    let mut data = Vec::with_capacity(256);
    data.extend_from_slice(&VALIDATE_STAT_V2_DISCRIMINATOR);
    payload.serialize(&mut data)?;   // AnchorSerialize == Borsh
    strategy.serialize(&mut data)?;

    let ix = Instruction {
        program_id: *txoracle_program.key,
        accounts: vec![AccountMeta::new_readonly(*daily_scores_merkle_roots.key, false)],
        data,
    };

    invoke(&ix, &[daily_scores_merkle_roots.clone(), txoracle_program.clone()])?;

    // The oracle returns its verdict via set_return_data; 0x01 = true.
    let (returning_program_id, ret) =
        get_return_data().ok_or_else(|| error!(MyError::NoReturnData))?;
    require_keys_eq!(returning_program_id, *txoracle_program.key, MyError::UnexpectedReturnProgram);
    Ok(ret.first().copied().unwrap_or(0) == 1)
}
```

Then gate whatever you want on the verdict:

```rust
let verdict = cpi_validate_stat_v2(&oracle, &daily_scores_pda, &payload, &strategy)?;
require!(verdict, MyError::ProofRejected); // forged/mismatched proof -> revert
// ... release funds / mark settled / etc.
```

> **Compute budget:** proof verification is CU-heavy. Add a
> `ComputeBudgetProgram::set_compute_unit_limit` pre-instruction on the client
> (we use `1_400_000`).

---

## 2. The Borsh types (mirror the IDL byte-for-byte)

Field order and enum discriminants **must** match `idl/txoracle.json` exactly — you're
Borsh-serializing these and handing the bytes straight to the oracle. These are the complete
definitions:

```rust
// Comparison operator. Discriminants: GreaterThan=0, LessThan=1, EqualTo=2.
pub enum Comparison { GreaterThan, LessThan, EqualTo }

// Binary combination of two stats. Discriminants: Add=0, Subtract=1.
pub enum BinaryExpression { Add, Subtract }

pub struct TraderPredicate { pub threshold: i32, pub comparison: Comparison }

pub struct GeometricTarget { pub stat_index: u8, pub prediction: i32 }

/// One clause. index / index_a / index_b are POSITIONAL into the requested statKeys
/// (statKeys[0] == index 0).
pub enum StatPredicate {
    Single { index: u8, predicate: TraderPredicate },
    Binary { index_a: u8, index_b: u8, op: BinaryExpression, predicate: TraderPredicate },
}

pub struct NDimensionalStrategy {
    pub geometric_targets: Vec<GeometricTarget>,     // empty for discrete-only strategies
    pub distance_predicate: Option<TraderPredicate>, // None for discrete-only
    pub discrete_predicates: Vec<StatPredicate>,
}

pub struct ProofNode { pub hash: [u8; 32], pub is_right_sibling: bool }

/// Inner-most Merkle leaf: one provable key/value stat.
pub struct ScoreStat { pub key: u32, pub value: i32, pub period: i32 }

pub struct ScoresUpdateStats { pub update_count: i32, pub min_timestamp: i64, pub max_timestamp: i64 }

pub struct ScoresBatchSummary {
    pub fixture_id: i64,
    pub update_stats: ScoresUpdateStats,
    pub events_sub_tree_root: [u8; 32],
}

pub struct StatLeaf { pub stat: ScoreStat, pub stat_proof: Vec<ProofNode> }

/// Full payload. All timestamps here are MILLISECONDS (TxLINE convention), unlike the
/// on-chain Clock, which is seconds.
pub struct StatValidationInput {
    pub ts: i64,
    pub fixture_summary: ScoresBatchSummary,
    pub fixture_proof: Vec<ProofNode>,
    pub main_tree_proof: Vec<ProofNode>,
    pub event_stat_root: [u8; 32],
    pub stats: Vec<StatLeaf>,
}
```

A strategy is usually just discrete predicates — e.g. "home − away > 0" is one
`StatPredicate::Binary { index_a: 0, index_b: 1, op: Subtract, predicate: { threshold: 0, comparison: GreaterThan } }`
with `geometric_targets: []` and `distance_predicate: None`.

---

## 3. Deriving the `daily_scores_roots` PDA (the one gotcha)

The single account you pass is the oracle's on-chain root for the proof's **epoch day**. The
seed encodes the epoch day as a **u16 little-endian**:

```
epochDay = floor(payload.fixture_summary.update_stats.min_timestamp / 86_400_000)   // ms -> days
PDA      = findProgramAddress(["daily_scores_roots", u16_le(epochDay)], TXORACLE_PROGRAM_ID)
```

TypeScript (client-side):

```ts
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";

export function dailyScoresPda(epochDay: number, oracle: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("daily_scores_roots"), new BN(epochDay).toArrayLike(Buffer, "le", 2)],
    oracle
  );
}
const epochDay = Math.floor(minTimestampMs / 86_400_000);
```

You do **not** re-derive this inside your program (we forward it as an `UncheckedAccount`); the
oracle verifies it is the correct PDA for the proof's day and errors otherwise. Passing a
mismatched or stale roots account makes the CPI revert — which is the correct, safe behavior.

---

## 4. Shaping the payload from the REST proof

Fetch the proof from `GET /api/scores/stat-validation` (fields `statsToProve` + per-stat
`statProofs` + `mainTreeProof` + `subTreeProof` + `eventStatRoot` + `summary`), then map it into
`StatValidationInput`. The field correspondence:

| REST field | `StatValidationInput` field |
|---|---|
| `summary.updateStats.minTimestamp` | `ts` |
| `summary.fixtureId` | `fixture_summary.fixture_id` |
| `summary.updateStats.{updateCount,minTimestamp,maxTimestamp}` | `fixture_summary.update_stats.*` |
| `summary.eventStatsSubTreeRoot` | `fixture_summary.events_sub_tree_root` |
| `subTreeProof` | `fixture_proof` |
| `mainTreeProof` | `main_tree_proof` |
| `eventStatRoot` | `event_stat_root` |
| `statsToProve[i]` + `statProofs[i]` | `stats[i] = { stat, stat_proof }` |

Two things that will bite you:

- **Emit `stats` in the order your strategy indexes them.** `StatPredicate` indices are
  positional, so if your program binds `stats[i].key == expected_keys[i]`, the leaves must be
  in that exact order (each carries its own `stat_proof`). Reordering authentic leaves is a real
  attack vector if you bind by set-membership instead of position.
- **Timestamps are milliseconds.** `min_timestamp` / `max_timestamp` / `ts` are epoch **ms**.
  If you compare them against the on-chain `Clock` (seconds), convert — mixing units silently
  breaks any finality/time gate.

---

## 5. Trust model — what you get for free

Because the oracle does all of this, your program doesn't have to:

- verifies the account is the correct `daily_scores_roots` PDA for the proof's epoch day;
- verifies the fixture **sub-tree** proof;
- verifies the **main-tree** proof against its **own on-chain root**;
- checks the strategy **fully covers** the submitted stats;
- returns a single `bool`.

If any check fails, the CPI errors and your transaction reverts. That is what makes settlement
trustless: **a forged or mismatched proof cannot return `true`.** Your program's job shrinks to
(a) bind the proof to the right subject (`fixture_id`), (b) put the stats in positional order,
(c) enforce any finality/time floor you want, and (d) `require!(verdict)`.

---

## 6. Minimal client call (Anchor, TS)

```ts
const epochDay = Math.floor(Number(proof.summary.updateStats.minTimestamp) / 86_400_000);
const [dailyScores] = dailyScoresPda(epochDay, TXORACLE_PROGRAM_ID);
const cuIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });

await program.methods
  .settleWithProof(winningIndex, payload) // your instruction that CPIs the oracle
  .accounts({
    /* your accounts */,
    dailyScoresMerkleRoots: dailyScores,
    txoracleProgram: TXORACLE_PROGRAM_ID,
  })
  .preInstructions([cuIx])
  .rpc();
```

---

## Appendix — where this lives in ProofBook

- CPI + return-data parsing: [`programs/proofbook/src/txoracle_cpi.rs`](../programs/proofbook/src/txoracle_cpi.rs)
- Borsh mirror types: [`programs/proofbook/src/strategy.rs`](../programs/proofbook/src/strategy.rs)
- PDA derivation + payload shaping: [`keeper/pdas.ts`](../keeper/pdas.ts), [`keeper/markets.ts`](../keeper/markets.ts) (`toAnchorPayload`)
- The shared verifier used by both markets and escrow: `verify_condition` in [`programs/proofbook/src/lib.rs`](../programs/proofbook/src/lib.rs)

Run any of `npm run e2e` / `verify:reorder` / `verify:finality` / `verify:permissionless` /
`verify:recipe` / `verify:escrow` to watch the CPI execute and revert against the deployed
oracle on devnet.
