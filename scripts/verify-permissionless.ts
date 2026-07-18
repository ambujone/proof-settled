// Prove three settlement properties against deployed bytecode:
//   1. NEGATIVE CONTROL — claiming the WRONG outcome with an authentic proof reverts (ProofRejected):
//      the oracle CPI won't validate a strategy the result doesn't satisfy. Distinct from the e2e
//      fraud test (which corrupts the Merkle root) — here the proof is genuine, only the CLAIM is wrong.
//   1b. BOGUS ROOTS — the honest claim + authentic proof, but a MISMATCHED daily_scores_roots PDA.
//      This is the one externally-supplied account the permissionless keeper forwards blindly into the
//      oracle CPI; the oracle must reject a wrong/absent root, so the settle reverts and the market
//      stays Open. (Previously asserted only in a code comment — now proven on-chain.)
//   2. PERMISSIONLESS — a brand-new keypair with NO relationship to the market (not authority, not a
//      bettor) can settle it. Nobody privileged; anyone can push the proof.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run verify:permissionless -- --proof proofs/17926686-884.json --recipe 1x2

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  LAMPORTS_PER_SOL,
  Connection,
} from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, marketPda, vaultAta, dailyScoresPda, epochDayFromMs } from "../keeper/pdas";
import { TXORACLE_PROGRAM_ID } from "../keeper/config";
import { RECIPES, pickWinningOutcome, statByKeyFromVal, toAnchorPayload } from "../keeper/markets";
import { settleMarket } from "../keeper/settle";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const epochNow = () => Math.floor(Date.now() / 1000);

async function withRetry<T>(fn: () => Promise<T>, label: string, tries = 12, delayMs = 1500): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      if (!/not.?found|could not find|does not exist|Blockhash not found|failed to (get|fetch)|timed out|timeout|429|too many requests|rate limit/i.test(String(e?.message || e))) throw e;
      if (i < tries - 1) await sleep(delayMs);
    }
  }
  throw new Error(`${label} failed after ${tries} tries: ${lastErr?.message || lastErr}`);
}

async function waitUntil(unixSec: number) {
  while (epochNow() <= unixSec) await sleep(1000);
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

function programAs(connection: Connection, kp: Keypair): anchor.Program {
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(kp), anchor.AnchorProvider.defaultOptions());
  return new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);
}

async function main() {
  const proofFile = arg("proof");
  if (!proofFile) throw new Error("--proof <file> required");
  const proofVal = JSON.parse(fs.readFileSync(proofFile, "utf8"));
  const recipe = RECIPES[arg("recipe", "1x2")!]();

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);

  const fixtureId = Number(proofVal.summary.fixtureId);
  const winningIndex = pickWinningOutcome(recipe, statByKeyFromVal(proofVal));
  const wrongIndex = recipe.outcomes.findIndex((_, i) => i !== winningIndex);
  console.log(`Fixture ${fixtureId}: honest winner "${recipe.outcomes[winningIndex].label}" (#${winningIndex}); wrong claim "${recipe.outcomes[wrongIndex].label}" (#${wrongIndex})`);

  console.log("Creating test-USDC mint...");
  const mint = await createMint(connection, authority, authority.publicKey, null, 6);
  await withRetry(() => getMint(connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");

  const now = epochNow();
  const T = now + 45;
  const nonce = now % 2_000_000_000;
  const [market] = marketPda(authority.publicKey, fixtureId, nonce);
  const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);
  await program.methods
    .initializeMarket({
      fixtureId: new BN(fixtureId),
      nonce: new BN(nonce),
      title: "permissionless-check - fixture " + fixtureId,
      bettingCloseTs: new BN(T),
      settleAfterTs: new BN(T),
      minFinalTs: new BN(0),
      statKeys: recipe.statKeys,
      outcomes: recipe.outcomes.map((o) => ({ label: o.label, predicates: o.predicates })),
    })
    .accounts({
      authority: authority.publicKey,
      market,
      tokenMint: mint,
      vault,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc({ skipPreflight: true, commitment: "confirmed" });
  await withRetry(() => (program.account as any).market.fetch(market), "market-visible");
  console.log("Market:", market.toBase58());
  console.log("Waiting for settle window...");
  await waitUntil(T);
  await sleep(3000);

  // 1) NEGATIVE CONTROL: claim the WRONG outcome with the AUTHENTIC proof -> ProofRejected.
  const PROOF_REJECTED = /ProofRejected|0x1779|\b6009\b/i;
  const epochDay = epochDayFromMs(Number(proofVal.summary.updateStats.minTimestamp));
  const [dailyScores] = dailyScoresPda(epochDay);
  const cuIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
  let err = "";
  try {
    await program.methods
      .settleWithProof(wrongIndex, toAnchorPayload(proofVal, recipe.statKeys))
      .accounts({ keeper: authority.publicKey, market, dailyScoresMerkleRoots: dailyScores, txoracleProgram: TXORACLE_PROGRAM_ID })
      .preInstructions([cuIx])
      .rpc({ commitment: "confirmed" });
  } catch (e: any) {
    const code = e?.error?.errorCode?.code ?? e?.error?.errorCode?.number;
    const logs = Array.isArray(e?.logs) ? e.logs.join(" ") : "";
    err = [String(e?.message || e), String(code ?? ""), logs].join(" | ");
  }
  const afterNeg: any = await withRetry(() => (program.account as any).market.fetch(market), "neg-fetch");
  if (afterNeg.status !== 0) throw new Error(`NEGATIVE CONTROL FAILED: wrong-outcome claim was ACCEPTED (status=${afterNeg.status})`);
  if (!PROOF_REJECTED.test(err)) throw new Error(`WEAK PROOF: wrong-outcome claim reverted, but NOT with ProofRejected — got: ${err}`);
  console.log(`NEGATIVE CONTROL PASSED: claiming "${recipe.outcomes[wrongIndex].label}" reverted with ProofRejected; market stays Open.`);

  // 1b) BOGUS ROOTS ACCOUNT: honest claim + authentic proof, but a MISMATCHED daily_scores_roots
  //     PDA (a different epoch-day). The oracle must reject a wrong/absent root -> the settle reverts
  //     and the market stays Open. (A random non-PDA pubkey reverts too; this uses a well-formed but
  //     wrong PDA, the realistic "stale/attacker roots account" probe.)
  const [bogusDailyScores] = dailyScoresPda(epochDay + 1);
  // Retry past transient RPC flakes (e.g. "Blockhash not found" with empty logs) so we only
  // record a GENUINE program/simulation revert — a transient flake must NOT count as the property.
  let bogusErr = "";
  let bogusSucceeded = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await program.methods
        .settleWithProof(winningIndex, toAnchorPayload(proofVal, recipe.statKeys))
        .accounts({ keeper: authority.publicKey, market, dailyScoresMerkleRoots: bogusDailyScores, txoracleProgram: TXORACLE_PROGRAM_ID })
        .preInstructions([cuIx])
        .rpc({ commitment: "confirmed" });
      bogusSucceeded = true; // the tx LANDED — property violated (caught below)
      break;
    } catch (e: any) {
      const msg = String(e?.message || e);
      const code = e?.error?.errorCode?.code;
      const transient = !code && /Blockhash not found|429|too many requests|rate limit|node is behind|timed out|timeout|failed to (get|fetch)/i.test(msg);
      if (transient) { await sleep(1500); continue; } // RPC flake, not a semantic result — retry
      const logs = Array.isArray(e?.logs) ? e.logs.join(" ") : "";
      bogusErr = String(code || (logs ? logs.slice(0, 160) : msg.slice(0, 160)));
      break;
    }
  }
  const afterBogus: any = await withRetry(() => (program.account as any).market.fetch(market), "bogus-fetch");
  if (bogusSucceeded || afterBogus.status !== 0) throw new Error(`BOGUS ROOTS FAILED: mismatched daily_scores PDA was ACCEPTED (status=${afterBogus.status})`);
  if (!bogusErr) throw new Error("BOGUS ROOTS FAILED: only transient RPC errors seen — could not confirm a genuine on-chain revert (re-run)");
  console.log(`BOGUS ROOTS PASSED: a mismatched daily_scores_roots PDA reverted on-chain (${bogusErr}); market stays Open.`);

  // 2) PERMISSIONLESS: a fresh unrelated keypair settles the market.
  const stranger = Keypair.generate();
  const fundTx = new anchor.web3.Transaction().add(
    SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: stranger.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL })
  );
  await anchor.web3.sendAndConfirmTransaction(connection, fundTx, [authority], { commitment: "confirmed" });
  console.log(`Stranger keypair ${stranger.publicKey.toBase58()} (funded 0.02 SOL, no relationship to the market) settling...`);
  const strangerProgram = programAs(connection, stranger);
  const res = await settleMarket(strangerProgram, market, proofVal);
  const settled: any = await withRetry(() => (program.account as any).market.fetch(market), "settled-fetch");
  if (settled.status === 0) throw new Error("PERMISSIONLESS FAILED: stranger could not settle (still Open)");
  console.log(`PERMISSIONLESS PASSED: stranger settled the market — ${settled.status === 1 ? "settled" : "voided (no bets)"}  tx=${res.signature}`);

  console.log("\nPERMISSIONLESS + NEGATIVE-CONTROL REGRESSION PASSED - wrong claims revert (ProofRejected),");
  console.log("a mismatched daily_scores_roots PDA reverts, and anyone can push a valid proof.");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
