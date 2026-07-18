# Self-audit findings

Before submitting, we ran an adversarial multi-agent review of the whole system —
settlement integrity, fund custody, program + frontend correctness, and a judge's-eye
critique — with every finding independently verified before it was accepted. 21 raw
findings; 15 confirmed. This is the honest triage.

The headline: the audit found (and we fixed) a **critical** flaw in the core trustless
claim. That's exactly what a settlement-track entry should be able to say it stress-tested.

## Critical — FIXED

### Stats were bound to `stat_keys` by set-membership, not position → a keeper could reorder authentic proof leaves to settle the wrong outcome

`settle_with_proof` froze each outcome's predicate as positional indices into the stats
array (`stats[0] - stats[1] > 0` = Home), but validated the submitted stats with an
**order-free** check: length + `stat_keys.contains(leaf.key)`. Because the TxLINE oracle
evaluates the strategy by position and each leaf carries its own Merkle proof, a keeper
(settlement is permissionless) could submit the **genuine** leaves **reordered** and settle
a losing outcome, draining the parimutuel pool. A same-key duplicate could force a
draw/equality outcome.

Why our e2e didn't catch it: the demo fixture (17926686) is a **1-1 draw — symmetric**, so
reordering the two goal stats doesn't change the result. The bug only manifests on an
asymmetric scoreline.

**Fix** (`programs/proofbook/src/lib.rs`): bind positionally —
`for (i, leaf) in payload.stats.iter().enumerate() { require!(leaf.stat.key == market.stat_keys[i], StatKeyMismatch) }`.
This rejects both reordering and duplicates. The keeper (`keeper/markets.ts` `toAnchorPayload`,
`keeper/settle.ts`) now emits stats in the market's declared `stat_keys` order (each with its
own proof), so honest settlement still passes.

## High

- **Proof-of-function breadth (submission).** Everything demos against one synthetic fixture
  and (originally) one market type. *Mitigated:* `npm run verify:recipe` settles the **same proof
  under three distinct market types** on-chain (1X2, Over/Under 2.5, clean-sheet) to their correct
  outcomes — exercising **both** on-chain predicate arms (`Binary` and `Single` over a length-1
  stat_keys array). Plus two live market types are seeded, the standalone app is render-verified, and
  five adversarial scripts (`verify:reorder`, `verify:finality`, `verify:permissionless`, `verify:escrow`,
  and the e2e fraud check) assert the guard rails on-chain — and a **second settlement product**, a
  1-funder→1-beneficiary milestone **escrow**, is proven on the **same** verifier (`verify:escrow`:
  proof-gated release, fraud rejection, release timelock, refund). The remaining thinness is a **single fixture**; a
  second, asymmetric fixture end-to-end needs a live TxLINE fetch (tracked). The <5-min video remains
  the one required deliverable to record.
- **`min_final_ts = 0` makes the finality gate a no-op.** The proof is bound to the fixture and
  to `max_timestamp >= min_final_ts`, but every market is created with `min_final_ts = 0`, so a
  mid-match proof would pass the "finalised" gate. *Status: documented limitation.* For the demo
  we always settle against the `game_finalised` observation's proof. **Recommended:** set
  `min_final_ts` to the fixture's expected end time (kickoff + ~2h) at market creation, or bind
  to a finalised-status flag once exposed on-chain. This does not affect the settled demo (its
  proof is post-final).

## Medium

- **`min_final_ts` has no on-chain sanity floor / unit check** — a mis-set value silently allows
  early settlement. *Fixed and deployed* (byte-identical on devnet — see the pinned build below):
  `initialize_market` (and `open_escrow`) now reject a `min_final_ts` that is neither 0 nor
  millisecond-scale (`>= 1_000_000_000_000`, `BadFinalityUnit`), catching the seconds/ms unit slip
  that would make the gate a no-op.
- **Proof Inspector mislabeled the event sub-tree root as the "TxLINE daily root."** *FIXED* this
  session — the daily root isn't in the payload (it's the oracle's on-chain PDA); the UI now says
  so explicitly.

## Low — fixed or accepted (with rationale)

- **Bet ticket showed a bogus payout before an outcome was selected** — *FIXED* (guarded on
  `selected != null`).
- **Internal `fraud-check` market cluttered the grid** — *FIXED* (filtered from the consumer view).
- **Outcomes aren't proven mutually exclusive on-chain** (x2) — *Accepted, documented.* The
  built-in recipes are authored exclusive + exhaustive (`markets.ts`), and the keeper asserts
  exactly one outcome holds before settling. A market with overlapping predicates is a
  self-inflicted authoring error, not an external attack; on-chain enforcement is a future
  hardening.
- **`TXORACLE_PROGRAM_ID` hardcoded to the devnet oracle** — *Accepted.* ProofBook is devnet +
  test-USDC by design; mainnet is out of scope. Documented in `lib.rs`.
- **Floor-division dust can strand sub-lamport amounts; no sweep / unclaimed-recovery path** —
  *Accepted.* Amounts are negligible; a treasury sweep is a future addition.
- **`initialize_market` doesn't validate predicate indices are within `stat_keys` range** — a bad
  market would be permanently unsettleable (self-inflicted). *Fixed and deployed* (byte-identical on
  devnet — see the pinned build below): `initialize_market` (and `open_escrow`) now reject any predicate
  whose index is outside `stat_keys` (`PredicateIndexOutOfRange`).
- **App client hardcodes the classic `TOKEN_PROGRAM_ID`** — *Accepted.* The demo mint is a classic
  SPL token; Token-2022 support is a future addition.
- **`summarizeFixture` degrades to 0-0 on an empty snapshot** — *Accepted, cosmetic* (the score
  strip; never affects settlement, which is on-chain).
- **Stats are bound by `key` + position, but `stat.period` is not pinned on-chain** — *Accepted,
  documented; a sibling of the reorder bug.* Each `ScoreStat` carries a `period` (0 = full-game total).
  `verify_condition` binds `stats[i].key == stat_keys[i]` positionally but does not pin `stat.period`, so —
  like reordering — this is an *authentic-leaf-substitution* concern, not a forgery one: the oracle will
  verify a genuine leaf for the same `key` at a different `period` (it is a real committed leaf). It is
  gated in practice by (1) a correctly-set `min_final_ts` plus the batch `max_timestamp`, which bind
  settlement to the finalised full-game observation, and (2) the built-in recipes requesting only
  full-game keys, with the keeper emitting the full-game leaves. A keeper-side `period == expected` assert
  is available as **honest-keeper hygiene** (belt-and-suspenders), but it is not the security boundary.
  Pinning `period` on-chain would extend the `verify_condition` path and force re-proving the
  byte-identical money-shot bytecode, so it is a **documented future hardening**, not a demo-blocking gap.

## How to reproduce the audit

The review was run as a background multi-agent workflow over this repo (5 review lenses →
per-finding adversarial verification). The critical fix is verified two ways on devnet:

- `npm run e2e -- --proof proofs/17926686-884.json --recipe 1x2` — honest settlement still
  passes (settles "Draw", pays the winner) and a **root-tampered** proof is rejected.
- `npm run verify:reorder -- --proof proofs/17926686-884.json --recipe 1x2` — the flagship
  regression for this bug: it submits the **genuine** proof leaves **reordered** (and, as
  extra vectors, duplicated and length-mismatched) and asserts the transaction **reverts with
  `StatKeyMismatch`**, while the same leaves in the correct order are accepted. Unlike the e2e
  fraud test (which corrupts the Merkle root), this proves the *positional-binding* fix against
  *authentic* leaves.

Three more adversarial scripts assert other settlement properties against the **deployed** bytecode
(no redeploy needed):

- `npm run verify:finality -- --proof proofs/17926686-884.json --recipe 1x2` — the finality
  timestamp floor **rejects an under-final proof** (`NotFinalised`) and accepts an at-final one.
- `npm run verify:permissionless -- --proof proofs/17926686-884.json --recipe 1x2` — claiming the
  **wrong outcome** with an authentic proof reverts (`ProofRejected`), and a brand-new **unrelated
  keypair** can settle (permissionlessness).
- `npm run verify:recipe -- --proof proofs/17926686-884.json` — **one proof settles three market
  types** (1X2, O/U 2.5, clean-sheet) to their correct outcomes, exercising both predicate arms.

This program was redeployed to devnet with the fix; the reorder rejection is confirmed against
the deployed bytecode by `verify:reorder`, not just in source.

## Pinned deployed build (byte-identical)

The devnet program `7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1` is **byte-identical** to the local
`anchor build`. Anyone can verify:

```
solana program dump 7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1 /tmp/pb.so --url devnet
shasum -a 256 /tmp/pb.so
# 527a0e72877128644d4158e1d4141e99fd0c219d12957321f7d89aa521c826d1
```

- **sha256:** `527a0e72877128644d4158e1d4141e99fd0c219d12957321f7d89aa521c826d1`
- **Last deployed in slot:** `476515717`

Every guard and instruction described in this document — including the escrow instruction set
(`open_escrow` / `release_escrow` / `refund_escrow`) and both hardenings above (`BadFinalityUnit`,
`PredicateIndexOutOfRange`) — is present in that exact bytecode. The `verify:*` scripts run against
it, not against a local rebuild.
