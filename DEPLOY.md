# ProofBook - deploy & submission runbook

## 0. Create the GitHub repo

From the repo root:

```bash
git init
git add -A
git commit -m "ProofBook: proof-settled prediction markets on Solana (TxLINE)"
gh repo create proof-settled --public --source=. --remote=origin --push
```

## 1. Toolchain

- Rust, Solana CLI, Anchor **0.32.1** (`avm install 0.32.1 && avm use 0.32.1`)
- Node 18+
- A devnet wallet with SOL: `solana-keygen new` (or your existing `~/.config/solana/id.json`), then `solana airdrop 2 --url devnet`

## Build note (already solved - just don't delete `Cargo.lock`)

Solana platform-tools ship a pinned Rust **1.84.1** across every version (v1.48-v1.54),
but several 2026-era transitive crates now require `edition2024` / Rust 1.85. The
committed `Cargo.lock` pins them back so `anchor build` works out of the box:

```
blake3            -> 1.5.5     (avoids digest 0.11 / crypto-common 0.2 edition2024)
proc-macro-crate  -> 3.2.0     (avoids toml_edit 0.25 edition2024)
indexmap          -> 2.9.0     (edition2024 from 2.10+)
zeroize           -> 1.8.1     (pulls zeroize_derive 1.4)
zeroize_derive    -> 1.4.2     (1.5 is edition2024)
unicode-segmentation -> 1.12.0 (1.13 needs MSRV 1.85)
```

The build is verified: `target/deploy/proofbook.so` (SBF ELF) + `target/idl/proofbook.json`
generate cleanly. If you ever regenerate the lockfile, re-apply these with
`cargo update -p <crate> --precise <ver>`.

## 2. Build & deploy the program

```bash
anchor build
anchor keys sync                 # writes the real program id into lib.rs + Anchor.toml
anchor build                     # rebuild with the synced id
anchor deploy --provider.cluster devnet
cp target/idl/proofbook.json app/src/solana/proofbook.json   # for the frontend client
```

## 3. TxLINE auth (one-time)

```bash
export ANCHOR_PROVIDER_URL=https://api.devnet.solana.com
export ANCHOR_WALLET=~/.config/solana/id.json
export TOKEN_MINT_ADDRESS=4Zao8ocPhmMgq7PdsYWyxvqySMGx7xb9cMftPMkEokRG
npm install
npm run setup:auth
```

If `subscribe` fails asking for TxL tokens, the free tier needs devnet TxL - ask in the
TxODDS Discord/Telegram for the devnet faucet (the World Cup tier is advertised as free).

## 4. Find a FINALISED fixture for the demo

The World Cup final lands ~the submission deadline, so demo against a **already-finished**
fixture (full historical access is included). To find one:

```bash
# There is NO schedule/coverage-listing endpoint on devnet (GET /api/scores/schedule 404s).
# Inspect a KNOWN fixture's record array to find its game_finalised seq:
#   GET /api/scores/snapshot/{fixtureId}    (full record array — read it for the finalised seq)
# Then fetch its proof:
npm run fetch:proof -- --fixture <FIXTURE_ID> --seq <SEQ> --statkeys 1,2
#   NOTE: auto seq-discovery reads /historical, which is EMPTY for some fixtures (incl. the
#   shipped demo fixture 17926686) — pass --seq explicitly. For 17926686: --seq 884.
```

`fetch:proof` prints the final goals and which outcome each recipe settles to, and saves
`proofs/<fixture>-<seq>.json`.

## 5. Prove the loop end-to-end (the demo core)

```bash
npm run e2e -- --proof proofs/<fixture>-<seq>.json --recipe 1x2
```

This creates a market, places a winning + losing bet, **rejects a tampered proof**,
settles with the real proof via the oracle CPI, and pays the winner - asserting each
step. Screen-record this + the Explorer links for the video.

## 6. Run a real market for the app demo

```bash
npm run mint:usdc     -- --amount 5000
npm run create:market -- --fixture <ID> --recipe 1x2  --mint <USDC_MINT> --title "Home/Draw/Away"
npm run create:market -- --fixture <ID> --recipe ou25 --mint <USDC_MINT> --title "Over/Under 2.5" --nonce 1
# bet via the app (./dev.sh → localhost:5173); after full time:
npm run keeper -- --market <MARKET_PUBKEY>
```

## 7. Submission checklist (Superteam Earn)

- [ ] **Demo video (<=5 min)** - problem, live app walkthrough, and the e2e settlement
      resolving on-chain against a real Merkle proof (the money shot). Absolute requirement.
- [ ] **Public GitHub repo** (this one)
- [ ] **Deployed link / devnet endpoint** - the deployed program id (+ Explorer link; hosted app URL if published, else the app is toured in the video / run locally via `./dev.sh`)
- [ ] **Technical doc** - the README (idea, highlights, TxLINE endpoints used)
- [ ] **TxLINE API feedback** - fill in the README's feedback section + the submission form
- [ ] Deadline: **2026-07-19 23:59 UTC**
