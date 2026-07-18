# ProofBook frontend

A standalone **Vite + React + TypeScript** single-page app for ProofBook — a dark,
sportsbook-style UI wired directly to the deployed Solana program and to TxLINE's live
score/proof data.

> A self-contained Vite app (no build-time platform lock-in), deployed live at
> [proof.genmb.com](https://proof.genmb.com).

## Run it (devnet)

One command from the repo root — handles toolchain PATH, devnet env, TxLINE auth, IDL
sync, deps, and starts the dev server:

```bash
./dev.sh               # http://localhost:5173
```

Or manually:

```bash
# 1. from the repo root, make sure TxLINE auth is set up (writes ../.txline-auth.json):
npm run setup:auth

# 2. install + run the app:
cd app
npm install
npm run dev            # http://localhost:5173
```

The dev server includes a **TxLINE proxy** (see `vite.config.ts`) that reads
`../.txline-auth.json` and forwards `/api/txline/*` to TxLINE with the JWT + API token
attached **server-side** — the browser never sees the credentials. The hosted deploy runs
that same logic ported into a standalone proxy ([`server/txline-proxy.mjs`](server/txline-proxy.mjs)).

Connect a **Phantom/Solflare wallet set to devnet** to place bets and claim.

## What's here

```
src/
  main.tsx                 app entry
  polyfills.ts             Buffer/process polyfills for web3.js
  App.tsx                  routes: Markets, Market detail, Proof Inspector, Positions, About
  solana/
    proofbook-client.ts    reads markets, places bets, claims (talks to the program)
    proofbook.json         the deployed program IDL (copied from ../target/idl)
    SolanaProviders.tsx    wallet-adapter providers (Connection/Wallet/Modal) — devnet
    useProgram.ts          read-only + wallet-bound Anchor Program hooks
  lib/
    txline.ts              client for /api/txline/* + snapshot summariser
    useMarketData.ts       hooks: load one / all markets (on-chain, with sample fallback)
    format.ts              USDC / hash / explorer-link formatting
    mockMarkets.ts         sample markets so the UI is navigable before any exist on-chain
  components/              Nav, MarketCard, OutcomeTile, StatusPill, LiveScore
  pages/                   Markets, MarketDetail, ProofInspector, Positions, About
  styles.css               dark theme (gradients, glass tiles)
```

## Pages

- **Markets** — grid of on-chain markets with status, per-outcome implied probability and
  pool, total pool, and an Open/Settled filter. Falls back to sample markets if none exist
  on-chain yet.
- **Market detail** — live score (polled via the TxLINE proxy), an odds strip, and a bet
  ticket (pick outcome → amount → potential parimutuel payout → place bet).
- **Proof Inspector** — the signature feature. For a settled market it fetches the TxLINE
  Merkle proof and renders it as an auditable receipt: the proven stats (leaves), each
  leaf's proof path with left/right siblings, the event sub-tree root, the path up to
  TxLINE's daily on-chain root, and a **Verified on-chain** badge linking to Explorer.
- **My Positions** — the connected wallet's bets, with Claim / Claim-refund.
- **About** — the pitch and the escrow → proof-gated CPI settlement → payout loop.

## The two Solana pieces

`proofbook-client.ts` (the program client) and `SolanaProviders.tsx` (the wallet
providers) are the hand-written Solana layer. After `anchor build`, refresh the IDL:

```bash
cp ../target/idl/proofbook.json src/solana/proofbook.json
```
