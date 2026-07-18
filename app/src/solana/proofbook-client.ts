// Solana client for the ProofBook frontend.
//
// Talks to the deployed ProofBook program: read markets, place bets, claim winnings.
// Settlement is done by the keeper, not the browser.
//
// Requires: @coral-xyz/anchor, @solana/web3.js, @solana/spl-token, bn.js
// Copy the built IDL to ./proofbook.json after `anchor build`
// (cp ../../target/idl/proofbook.json app/src/solana/proofbook.json).

import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  getAccount,
} from "@solana/spl-token";
import BN from "bn.js";
import idl from "./proofbook.json";

export const PROGRAM_ID = new PublicKey((idl as any).address);

/** Minimal wallet shape provided by @solana/wallet-adapter-react's useAnchorWallet(). */
export interface WalletLike {
  publicKey: PublicKey;
  signTransaction: (tx: any) => Promise<any>;
  signAllTransactions: (txs: any[]) => Promise<any[]>;
}

export function getProgram(connection: Connection, wallet: WalletLike): anchor.Program {
  const provider = new anchor.AnchorProvider(connection, wallet as any, {
    commitment: "confirmed",
  });
  return new anchor.Program(idl as anchor.Idl, provider);
}

// ---- PDAs -------------------------------------------------------------------
export function marketPda(authority: PublicKey, fixtureId: BN, nonce: BN): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("market"),
      authority.toBuffer(),
      fixtureId.toArrayLike(Buffer, "le", 8),
      nonce.toArrayLike(Buffer, "le", 8),
    ],
    PROGRAM_ID
  )[0];
}

export function betPda(market: PublicKey, better: PublicKey, outcomeIndex: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bet"), market.toBuffer(), better.toBuffer(), Buffer.from([outcomeIndex])],
    PROGRAM_ID
  )[0];
}

// ---- Read -------------------------------------------------------------------
export type Outcome = { label: string; pool: string };
export type MarketView = {
  address: string;
  title: string;
  fixtureId: string;
  tokenMint: string;
  vault: string;
  statusLabel: "Open" | "Settled" | "Voided";
  status: number;
  winningOutcome: number | null;
  totalPool: string;
  bettingCloseTs: number;
  settleAfterTs: number;
  statKeys: number[];
  outcomes: Outcome[];
};

const STATUS_LABELS = ["Open", "Settled", "Voided"] as const;

function toView(address: PublicKey, a: any): MarketView {
  return {
    address: address.toBase58(),
    title: a.title,
    fixtureId: a.fixtureId.toString(),
    tokenMint: a.tokenMint.toBase58(),
    vault: a.vault.toBase58(),
    status: a.status,
    statusLabel: STATUS_LABELS[a.status] || "Open",
    winningOutcome: a.status === 1 ? a.winningOutcome : null,
    totalPool: a.totalPool.toString(),
    bettingCloseTs: Number(a.bettingCloseTs),
    settleAfterTs: Number(a.settleAfterTs),
    statKeys: (a.statKeys || []).map((k: any) => Number(k)),
    outcomes: a.outcomes.map((o: any) => ({ label: o.label, pool: o.pool.toString() })),
  };
}

export async function fetchMarkets(program: anchor.Program): Promise<MarketView[]> {
  const all = await (program.account as any).market.all();
  return all.map((m: any) => toView(m.publicKey, m.account));
}

export async function fetchMarket(program: anchor.Program, market: PublicKey): Promise<MarketView> {
  const a = await (program.account as any).market.fetch(market);
  return toView(market, a);
}

export async function fetchPosition(
  program: anchor.Program,
  market: PublicKey,
  better: PublicKey,
  outcomeIndex: number
): Promise<{ amount: string; claimed: boolean } | null> {
  try {
    const p = await (program.account as any).betPosition.fetch(betPda(market, better, outcomeIndex));
    return { amount: p.amount.toString(), claimed: p.claimed };
  } catch {
    return null;
  }
}

// ---- Write ------------------------------------------------------------------
/** Place a bet. `amountUi` is in whole tokens; `decimals` is the mint's decimals. */
export async function placeBet(
  program: anchor.Program,
  market: MarketView,
  outcomeIndex: number,
  amountUi: number,
  decimals: number
): Promise<string> {
  const better = (program.provider as anchor.AnchorProvider).wallet.publicKey;
  const mint = new PublicKey(market.tokenMint);
  const marketKey = new PublicKey(market.address);
  const betterAta = getAssociatedTokenAddressSync(mint, better, false, TOKEN_PROGRAM_ID);
  const amount = new BN(Math.round(amountUi * 10 ** decimals));

  return program.methods
    .placeBet(outcomeIndex, amount)
    .accounts({
      better,
      market: marketKey,
      vault: new PublicKey(market.vault),
      betterTokenAccount: betterAta,
      tokenMint: mint,
      position: betPda(marketKey, better, outcomeIndex),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
}

/** Claim winnings from a settled market (or a refund from a voided one). */
export async function claim(
  program: anchor.Program,
  market: MarketView,
  outcomeIndex: number
): Promise<string> {
  const better = (program.provider as anchor.AnchorProvider).wallet.publicKey;
  const mint = new PublicKey(market.tokenMint);
  const marketKey = new PublicKey(market.address);
  const betterAta = getAssociatedTokenAddressSync(mint, better, false, TOKEN_PROGRAM_ID);
  const method = market.status === 2 ? "claimRefund" : "claim";

  return (program.methods as any)
    [method]()
    .accounts({
      better,
      market: marketKey,
      vault: new PublicKey(market.vault),
      betterTokenAccount: betterAta,
      tokenMint: mint,
      position: betPda(marketKey, better, outcomeIndex),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();
}

/** Implied probability for each outcome from current pool sizes (parimutuel). */
export function impliedProbabilities(market: MarketView): number[] {
  const pools = market.outcomes.map((o) => Number(o.pool));
  const total = pools.reduce((a, b) => a + b, 0);
  if (total === 0) return pools.map(() => 1 / pools.length);
  return pools.map((p) => p / total);
}

export async function tokenBalanceUi(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
  decimals: number
): Promise<number> {
  try {
    const ata = getAssociatedTokenAddressSync(mint, owner, false, TOKEN_PROGRAM_ID);
    const acct = await getAccount(connection, ata);
    return Number(acct.amount) / 10 ** decimals;
  } catch {
    return 0;
  }
}
