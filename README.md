# ProofBook

**Every market type, settled trustlessly on-chain by cryptographic proof - not a relayer, not off-chain.**

ProofBook is a proof-settled prediction market for the 2026 World Cup, built on Solana for the [TxODDS "Prediction Markets and Settlement"](https://superteam.fun/earn/listing/prediction-markets-and-settlement) hackathon track. Users escrow USDC behind a match outcome; when the match is finalised, **anyone** can settle the market by submitting TxLINE's Merkle proof, and the on-chain program releases funds **only if the TxLINE oracle confirms the outcome via a Cross-Program Invocation**. No trusted relayer posts the score, no admin flips a switch, and settlement is not computed off-chain.

One Anchor program settles **every** market type - match result (1X2), total goals over/under, and any predicate expressible over TxLINE stat keys - because each outcome carries a frozen predicate that expands into a TxLINE validation strategy at settlement time.

## Live on devnet (verify it yourself)

- **Live app:** **[proof.genmb.com](https://proof.genmb.com)** — the full frontend (markets, live TxLINE scores, and the signature **Proof Inspector**). No wallet needed to tour; the TxLINE token is held server-side, never exposed to the browser.
- **Program:** [`7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1`](https://explorer.solana.com/address/7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1?cluster=devnet) — **byte-identical** to the local `anchor build`: `sha256 527a0e72877128644d4158e1d4141e99fd0c219d12957321f7d89aa521c826d1`, last deployed in slot `476515717`. Verify: `solana program dump 7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1 /tmp/pb.so --url devnet && shasum -a 256 /tmp/pb.so`.
- **The money shot — reproduce it live:** `npm run e2e -- --proof proofs/17926686-884.json --recipe 1x2` settles a market by verifying a real TxLINE Merkle proof through the on-chain oracle CPI **and** rejects a root-tampered proof, in one run (needs the env from Quickstart step 2). It mints a **fresh settlement tx every run** — the durable, always-current way to watch the loop execute.
- **The settled market it leaves behind (permanent):** [`9ixPhGjM…`](https://explorer.solana.com/address/9ixPhGjMkhAPTW9T8vMt62zUmaQRhXXchZHuPRwaeCeJ?cluster=devnet) — a program-owned account with `status = settled` (fixture `17926686`, a 1-1 draw → "Draw") that the Proof Inspector renders. **Accounts are never pruned from RPC, so this is the durable on-chain proof** the settlement ran. *(An example settle transaction, [`2eaWScYq…`](https://explorer.solana.com/tx/2eaWScYqxEHdXqi1yfZUAJXtZt9KBVhkD3HZ9u6ow1W5jheLxxDxvHNHUDh4sydVz7vwzaDRVrMFmKzVPn6jRSMy?cluster=devnet), may age out of public devnet RPC history; the account above and a fresh `e2e` run never do.)*
- **Adversarial regression** - `npm run verify:reorder -- --proof proofs/17926686-884.json --recipe 1x2` proves on-chain that submitting the *genuine* proof leaves **reordered** reverts with `StatKeyMismatch` (while the correct order is accepted). This closes a critical bug we caught and fixed - see [`docs/audit-findings.md`](docs/audit-findings.md).
- **Open demo markets** with live pools/odds (betting open through **2026-07-27**): Home/Draw/Away [`4rsv3Y5r…`](https://explorer.solana.com/address/4rsv3Y5rih7ERjuhYfGKz49tWwZs1WcaD1KVD6ghwtni?cluster=devnet), Over/Under 2.5 [`HmNSPbQw…`](https://explorer.solana.com/address/HmNSPbQwWAZxBmfAvqVUsnmX4yhNmFLSYoqjq3fteApT?cluster=devnet). <!-- re-seed with `npm run seed:demo` if the window ever lapses; the app grid de-dups leftover copies. -->


## Why this is different

The settlement track's real ask is a trustless on-chain loop: escrow → verify the proof on-chain → pay out. Most entries either verify read-only (a checkmark, no money moves), trust a relayer to post the score, or run the interesting market logic off-chain. ProofBook closes the loop **and** generalises it — the *same* verifier (one oracle CPI + one positional stat-binding) settles **two** products, a parimutuel prediction market **and** a 1-funder→1-beneficiary milestone **escrow**, both proven on-chain (see the reproduce table):

| | Read-only verify | Relayer-attested | Off-chain markets | **ProofBook** |
|---|:---:|:---:|:---:|:---:|
| Funds escrowed on-chain | - | ✓ | partial | **✓** |
| Payout gated by on-chain proof CPI | - | - | - | **✓** |
| More than one market type, all proof-settled | - | - | - | **✓** |
| Same verifier also settles non-market escrow | - | - | - | **✓** |
| Permissionless keeper + fraud-revert | - | - | - | **✓** |

## How settlement works

1. A market stores, per outcome, a **frozen predicate** (e.g. "home_goals − away_goals > 0") and the TxLINE stat keys it needs (e.g. `1,2` = home/away goals).
2. When the match reaches `game_finalised`, a keeper fetches the Merkle proof from `GET /scores/stat-validation` and calls `settle_with_proof(winning_outcome_index, payload)`.
3. The program binds the proof to the market (`fixture_id` match, positional `stat_keys` binding, and a `max_timestamp ≥ min_final_ts` **timestamp floor**), then **CPIs `txoracle::validate_stat_v2`** with the winning outcome's frozen strategy and reads the boolean verdict via `get_return_data()`. *(The timestamp floor is a minimum-observation gate, not a proof-of-finality; in the demo `min_final_ts = 0`, so finality rests on the keeper submitting the `game_finalised` observation's proof plus the operator-set `settle_after_ts` - see [Known limitations](#known-limitations).)*
4. `require!(verdict, ProofRejected)` - a forged or mismatched proof cannot return `true`, so the transaction reverts. On success the market is marked settled and winners claim their parimutuel share (`stake × total_pool / winning_pool`).

We never re-implement Merkle verification or trust a keeper's word: the TxLINE oracle verifies the sub-tree proof, the main-tree proof against its own on-chain root, and full stat coverage. See [`programs/proofbook/src/txoracle_cpi.rs`](programs/proofbook/src/txoracle_cpi.rs).

### The settlement loop

```mermaid
sequenceDiagram
    actor Bettor
    actor Keeper
    participant PB as ProofBook program
    participant OR as TxLINE oracle
    Bettor->>PB: place_bet(outcome, USDC)  %% escrow into vault
    Note over Keeper,OR: match reaches game_finalised
    Keeper->>OR: GET /scores/stat-validation (Merkle proof)
    Keeper->>PB: settle_with_proof(winning_index, payload)
    PB->>PB: bind fixture_id + positional stat_keys + timestamp floor
    PB->>OR: CPI validate_stat_v2(frozen strategy, proof)
    OR-->>PB: bool verdict (get_return_data)
    PB->>PB: require!(verdict, ProofRejected)  %% forged/mismatched → revert
    PB-->>Bettor: claim → stake × total_pool / winning_pool
```

### The proof chain that must verify on-chain

```mermaid
flowchart LR
    L["stat leaf<br/>(home/away goals)"] --> ST["event sub-tree root"]
    ST --> MT["main-tree proof"]
    MT --> PDA["daily_scores_roots PDA<br/>(oracle's on-chain root)"]
    PDA --> V{"roots match?"}
    V -->|yes| OK["Verified on-chain ✓"]
    V -->|no| REV["revert (ProofRejected)"]
```

### Anatomy of the settlement transaction

Open any settle tx on Solana Explorer — one from your own `npm run e2e` run, or the example [`2eaWScYq…`](https://explorer.solana.com/tx/2eaWScYqxEHdXqi1yfZUAJXtZt9KBVhkD3HZ9u6ow1W5jheLxxDxvHNHUDh4sydVz7vwzaDRVrMFmKzVPn6jRSMy?cluster=devnet) if it is still in RPC history — and expand **Inner Instructions**; the whole trust argument is visible in one transaction:

```
Transaction: settle_with_proof
├─ ComputeBudget: setComputeUnitLimit           (proof verification is CU-heavy)
└─ #1  ProofBook · settle_with_proof            program 7XQv…DbQ1
       │  binds fixture_id, positional stat_keys, timestamp floor  (reverts on mismatch)
       └─ #1.1  CPI → TxLINE oracle · validate_stat_v2   program 6pW6…yP2J   ← the money shot
                 reads the daily_scores_roots PDA, verifies the sub-tree + main-tree
                 Merkle proofs against its own on-chain root, checks stat coverage,
                 and returns a single bool via set_return_data
       │  require!(verdict) — a forged/mismatched proof cannot return true → revert
       └─ (on true) parimutuel payout bookkeeping
```

That inner instruction — ProofBook invoking the oracle's `validate_stat_v2` and gating the payout on its boolean verdict — **is** the thesis: settlement is a proof verification, on-chain, inside the transaction. No relayer posts a score; no admin flips a switch.

### Reproduce every claim (against the deployed program, no redeploy)

Each is an adversarial script that asserts its property on-chain:

| Command | Proves |
|---|---|
| `npm run e2e -- --proof proofs/17926686-884.json --recipe 1x2` | full loop: escrow → proof-gated settle → payout, **and** a root-tampered proof reverts |
| `npm run verify:reorder -- --proof proofs/17926686-884.json --recipe 1x2` | reordered / duplicated / short **authentic** leaves revert with `StatKeyMismatch` (the critical fix) |
| `npm run verify:finality -- --proof proofs/17926686-884.json --recipe 1x2` | the finality floor **rejects an under-final proof** and accepts an at-final one |
| `npm run verify:permissionless -- --proof proofs/17926686-884.json --recipe 1x2` | claiming the **wrong outcome** reverts (`ProofRejected`); a **mismatched `daily_scores_roots` PDA** reverts; an **unrelated stranger** can settle |
| `npm run verify:recipe -- --proof proofs/17926686-884.json` | **one proof settles 3 market types** (1X2, O/U 2.5, clean-sheet) to their correct outcomes — Binary **and** Single predicate arms |
| `npm run verify:escrow -- --proof proofs/17926686-884.json` | the **same verifier** releases a milestone **escrow** on a proven condition — plus fraud-rejection, release timelock, and refund (one verifier, two settlement products) |

## Repo layout

```
programs/proofbook/         Anchor program (Rust)
  src/lib.rs                market instructions (initialize_market, place_bet,
                            settle_with_proof, claim, void_market, claim_refund) +
                            escrow (open_escrow, release_escrow, refund_escrow) on the
                            SAME verifier (shared verify_condition helper)
  src/txoracle_cpi.rs       the validate_stat_v2 CPI + get_return_data
  src/state.rs              Market / BetPosition / Escrow + stored predicates
  src/strategy.rs           Rust mirror of the oracle StatValidationInput / strategy
keeper/                     TxLINE auth, proof fetch, permissionless settlement keeper
scripts/                    mint test-USDC, fetch a proof, create a market, e2e, and the
                            verify:* adversarial suite (reorder/finality/permissionless/recipe/escrow)
app/                        Standalone Vite + React frontend + Solana client
idl/txoracle.json           TxLINE oracle IDL (CPI target)
```

## TxLINE endpoints used

- `POST /auth/guest/start` - guest JWT
- on-chain `txoracle::subscribe` (free World Cup tier) + `POST /api/token/activate` - long-lived API token
- `GET /api/scores/stat-validation?fixtureId=&seq=&statKeys=1,2` - the Merkle proof we settle against
- `GET /api/scores/historical/{fixtureId}` - find the `game_finalised` record's `seq`
- `GET /api/scores/snapshot/{fixtureId}` and `GET /api/scores/stream` (SSE) - live scores for the UI
- on-chain CPI into `txoracle::validate_stat_v2` (devnet program `6pW64gN1s2uqjHkn1unFeEjAwJkPGHoppGvS715wyP2J`), verified against the `daily_scores_roots` PDA

## Quickstart (devnet)

### Reproduce the claims against the deployed program (fast path — no Rust/Anchor, no redeploy)

Everything below runs against **our deployed program** (`7XQv…DbQ1`) and the **committed demo proof**
(`proofs/17926686-884.json`). The keeper falls back to the committed IDL, so you need **no `anchor build`**
and no toolchain beyond Node — `e2e` mints its own test-USDC and reads the proof from the file (no TxLINE
account required).

Prereqs: Node 18+, a funded devnet wallet at `~/.config/solana/id.json`.

```bash
# 1. Install JS deps + point at devnet
npm install
export ANCHOR_PROVIDER_URL=https://api.devnet.solana.com
export ANCHOR_WALLET=~/.config/solana/id.json

# 2. Run the full end-to-end loop against the shipped proof
npm run e2e -- --proof proofs/17926686-884.json --recipe 1x2

# 3. (optional) the rest of the adversarial suite — all against the deployed bytecode
npm run verify:reorder        -- --proof proofs/17926686-884.json --recipe 1x2
npm run verify:finality       -- --proof proofs/17926686-884.json --recipe 1x2
npm run verify:permissionless -- --proof proofs/17926686-884.json --recipe 1x2
npm run verify:recipe         -- --proof proofs/17926686-884.json
npm run verify:escrow         -- --proof proofs/17926686-884.json
```

`npm run e2e` proves the whole thing on devnet: it creates a market, places a winning
and a losing bet, **rejects a tampered proof**, settles with the real proof via the
oracle CPI, and pays the winner the full pool - asserting each step.

### Fetch a proof for a *different* fixture (needs a free TxLINE subscription)

```bash
export TOKEN_MINT_ADDRESS=4Zao8ocPhmMgq7PdsYWyxvqySMGx7xb9cMftPMkEokRG   # TxL devnet mint
npm run setup:auth   # one-time: activate the free World Cup subscription (no TxL token cost)
npm run fetch:proof -- --fixture <FIXTURE_ID> --seq <SEQ> --statkeys 1,2
#   Some fixtures have an empty /historical endpoint, so auto seq-discovery fails and --seq
#   must be passed explicitly. The shipped demo fixture 17926686 uses --seq 884.
npm run e2e -- --proof proofs/<FIXTURE_ID>-<SEQ>.json --recipe 1x2
```

### Optional: deploy your own copy of the program

You do **not** need this to reproduce the claims above — they run against our deployed program.
Only if you want your own instance:

```bash
anchor build
anchor keys sync                       # rewrites declare_id in lib.rs + Anchor.toml to YOUR key
anchor build && anchor deploy --provider.cluster devnet
```

Prereqs for this path: Rust, Solana CLI, Anchor 0.32.1.

### Running a real market

```bash
npm run mint:usdc   -- --amount 5000
npm run create:market -- --fixture <ID> --recipe 1x2 --mint <USDC_MINT> --title "..."
# users bet via the app; after full time:
npm run keeper -- --market <MARKET_PUBKEY>     # auto-finds the finalised proof and settles
```

## Market recipes

Defined in [`keeper/markets.ts`](keeper/markets.ts); add your own by composing predicates over stat keys.

- **1X2** (`--recipe 1x2`, statKeys `1,2`): Home / Draw / Away via `home − away` vs 0.
- **Over/Under 2.5** (`--recipe ou25`, statKeys `1,2`): `home + away` vs 2/3.

Both are mutually exclusive and exhaustive, so exactly one outcome validates `true` at
finalisation. Corners, cards, and half-time variants reuse the same machinery with
different stat keys.

## Trust & safety model

- **Trustless settlement**: payout is gated by an on-chain CPI into TxLINE's oracle; the predicate is frozen at market creation so a keeper can only submit a proof, never fabricate the condition.
- **Permissionless**: anyone can settle (`settle_with_proof`) or void (`void_market`) - no privileged settler.
- **No stranded funds**: if the winning outcome had no bets, the market voids and everyone refunds; unsettled markets can be voided after a grace period for full refunds.
- **Devnet + test-USDC** by design - avoids the real-money gambling-law surface while proving the full mechanism.
- **Security & self-audit**: we ran an adversarial multi-agent review of the whole system and found (and fixed) a **critical** settlement bug - stats were bound to `stat_keys` by set-membership, not position, so a keeper could reorder authentic proof leaves to settle the wrong outcome. It's now bound positionally and [proven on-chain](#live-on-devnet-verify-it-yourself) by `npm run verify:reorder`. Every finding, fix, and accepted limitation is triaged transparently in [`docs/audit-findings.md`](docs/audit-findings.md).

### Known limitations

- **Finality is a timestamp floor, not a proof-of-finality.** The program enforces `max_timestamp ≥ min_final_ts`, but the demo markets are created with `min_final_ts = 0`, making that gate permissive: an authentic *mid-match* proof would pass it. Finality currently rests on (a) the operator-set `settle_after_ts` and (b) the keeper choosing the `game_finalised` observation's proof. **Production hardening:** set `min_final_ts` to the fixture's expected full-time (kickoff + ~2h) at market creation, or bind to a finalised-status flag once the oracle exposes one. The settled demo is unaffected because its proof is post-final.
- **Mutual exclusivity is authored, not enforced on-chain.** The built-in recipes are exclusive + exhaustive and the keeper asserts exactly one outcome holds before settling; a market with overlapping predicates would be a self-inflicted authoring error. On-chain enforcement is future hardening.
- Full triage, including dust handling and index-range validation: [`docs/audit-findings.md`](docs/audit-findings.md).

## Frontend

A standalone **Vite + React + TypeScript** app in [`app/`](app/): a markets grid, a market detail page with a live TxLINE score feed and a bet ticket, **My Positions** with claim, and the signature **Proof Inspector** - which fetches the real TxLINE Merkle proof for a settled market and renders it as an auditable receipt (proven-stat leaves → each leaf's proof path with left/right siblings → sub-tree root → TxLINE's daily on-chain root → a *Verified on-chain* badge to Explorer). It reads markets straight from the program and holds the TxLINE token **server-side** via a small proxy (a Vite dev middleware; [`app/server/txline-proxy.mjs`](app/server/txline-proxy.mjs) is the deployable equivalent). Run it with `./dev.sh`, or tour the production build live at [proof.genmb.com](https://proof.genmb.com).

## TxLINE API feedback

Concrete notes from building against the devnet API + on-chain oracle.

**What worked really well**
- The **on-chain `validate_stat_v2` CPI** is the standout primitive. Because the oracle verifies the sub-tree proof, the main-tree proof against its *own* on-chain `daily_scores_roots` root, and full stat coverage, we could make settlement genuinely trustless without re-implementing any Merkle logic. This is exactly the building block the "settlement" track needs.
- The `stat-validation` proof payload (`statsToProve` + per-stat `statProofs` of `{hash, isRightSibling}` + `mainTreeProof`) maps cleanly onto the on-chain verification and onto a UI receipt - we render it verbatim in the Proof Inspector.
- The free "World Cup" subscription tier worked on devnet with **no TxL token cost** - guest JWT → on-chain `subscribe` → `POST /token/activate` was smooth once the account layout was known.

**Friction we hit (with fixes/suggestions)**
- **Fixture discovery.** The documented `GET /api/scores/schedule` returns `404` on devnet, and there's no obvious "list coverage / list fixtures" endpoint, so finding a *finalised* fixture to demo against was the hardest part. We ended up reading `GET /api/scores/snapshot/{fixtureId}` (which returns the full record array) to locate one. A working schedule/coverage listing would remove the biggest onboarding hurdle.
- **`historical` vs `snapshot` inconsistency.** For our test fixture, `GET /api/scores/historical/{fixtureId}` returned `200` with an **empty body**, while `snapshot/{fixtureId}` returned the complete lifecycle including the `game_finalised` record. Our keeper's "auto-find the finalised `seq`" logic reads `historical`, so we had to pass the `seq` explicitly. Aligning the two (or documenting when each is populated) would help.
- **Guest JWT lifetime.** The guest JWT expires quickly; we added refresh-on-`401/403` in both the keeper and the browser proxy. Documenting the JWT TTL (and whether the activated API token can be used without a JWT) would simplify clients.
- **On-chain integration docs.** The oracle CPI is the most valuable feature but the least documented. Deriving the `daily_scores_roots` PDA (`seed = "daily_scores_roots" + u16_le(floor(minTimestamp / 86_400_000))`) and the `StatValidationInput` layout had to be reverse-engineered from the IDL. **So we wrote the missing doc:** [`docs/txline-cpi-cookbook.md`](docs/txline-cpi-cookbook.md) is a drop-in "verify a TxLINE proof on-chain from another program" cookbook (discriminator, the `discriminator ++ borsh(payload) ++ borsh(strategy)` layout, the Borsh types, PDA derivation, `get_return_data` parsing, trust model) — assembled from this working integration and free for TxLINE to adopt into the oracle docs.
- **Free-tier clarity.** Docs hinted the free tier might need devnet TxL tokens; it didn't. Stating plainly that the World Cup tier is zero-cost on devnet would save integrators a detour.
