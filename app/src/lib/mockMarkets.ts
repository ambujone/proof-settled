import type { MarketView } from "../solana/proofbook-client";

// Sample markets so the UI is fully navigable before any market exists on-chain.
// The settled one points at TxLINE's real test fixture 17926686 (a 1-1 draw), so
// the Proof Inspector still renders a REAL Merkle receipt in sample mode.
export const MOCK_MARKETS: MarketView[] = [
  {
    address: "Sample1x2Draw000000000000000000000000000000",
    title: "Home / Draw / Away — fixture 17926686",
    fixtureId: "17926686",
    tokenMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    vault: "SampleVault1x20000000000000000000000000000",
    status: 1,
    statusLabel: "Settled",
    winningOutcome: 1,
    totalPool: "150000000",
    bettingCloseTs: 0,
    settleAfterTs: 0,
    statKeys: [1, 2],
    outcomes: [
      { label: "Home", pool: "50000000" },
      { label: "Draw", pool: "100000000" },
      { label: "Away", pool: "0" },
    ],
  },
  {
    address: "SampleOU25Open00000000000000000000000000000",
    title: "Over / Under 2.5 — fixture 17926686",
    fixtureId: "17926686",
    tokenMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    vault: "SampleVaultOU250000000000000000000000000000",
    status: 0,
    statusLabel: "Open",
    winningOutcome: null,
    totalPool: "320000000",
    bettingCloseTs: 0,
    settleAfterTs: 0,
    statKeys: [1, 2],
    outcomes: [
      { label: "Over 2.5", pool: "120000000" },
      { label: "Under 2.5", pool: "200000000" },
    ],
  },
];
