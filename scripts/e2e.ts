// End-to-end proof that ProofBook closes the loop on devnet:
//   init market -> two bets (winner + loser) -> settle with a REAL TxLINE proof
//   -> winner claims the pool -> AND a tampered proof is REJECTED on-chain.
//
// Prereqs: program deployed to devnet, a funded ANCHOR_WALLET, and a saved proof
// (from `npm run fetch:proof`). test-USDC is minted automatically if --mint is omitted.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run e2e -- --proof proofs/<fixture>-<seq>.json --recipe 1x2

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  LAMPORTS_PER_SOL,
  Connection,
} from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, marketPda, betPda, vaultAta } from "../keeper/pdas";
import { RECIPES, pickWinningOutcome, statByKeyFromVal } from "../keeper/markets";
import { settleMarket } from "../keeper/settle";

const DEC = 6;
const usdc = (n: number) => new BN(n).mul(new BN(10 ** DEC));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const epochNow = () => Math.floor(Date.now() / 1000);

// The public devnet RPC (api.devnet.solana.com) is load-balanced across nodes that lag
// each other, so a read issued right after a write can hit a node that hasn't caught up
// yet and returns "account not found". Retry those races before giving up.
async function withRetry<T>(
  fn: () => Promise<T>,
  label: string,
  tries = 12,
  delayMs = 1500
): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message || e);
      const racy =
        /not.?found|could not find|does not exist|Blockhash not found|failed to (get|fetch)|timed out|timeout|429|too many requests|rate limit/i.test(
          msg
        );
      if (!racy) throw e;
      if (i < tries - 1) await sleep(delayMs);
    }
  }
  throw new Error(`${label} failed after ${tries} tries: ${lastErr?.message || lastErr}`);
}

/** Block until the wall clock is strictly past `unixSec`. */
async function waitUntil(unixSec: number) {
  while (epochNow() <= unixSec) await sleep(1000);
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

function programAs(connection: Connection, kp: Keypair): anchor.Program {
  const provider = new anchor.AnchorProvider(
    connection,
    new anchor.Wallet(kp),
    anchor.AnchorProvider.defaultOptions()
  );
  return new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);
}

async function main() {
  const proofFile = arg("proof");
  if (!proofFile) throw new Error("--proof <file> required (run `npm run fetch:proof` first)");
  const proofVal = JSON.parse(fs.readFileSync(proofFile, "utf8"));
  const recipeName = arg("recipe", "1x2")!;
  const recipe = RECIPES[recipeName]();

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);

  const fixtureId = Number(proofVal.summary.fixtureId);
  const statByKey = statByKeyFromVal(proofVal);
  const winningIndex = pickWinningOutcome(recipe, statByKey);
  const losingIndex = recipe.outcomes.findIndex((_, i) => i !== winningIndex);
  console.log(
    `Fixture ${fixtureId}: expected winner "${recipe.outcomes[winningIndex].label}" (#${winningIndex}), ` +
      `loser "${recipe.outcomes[losingIndex].label}" (#${losingIndex})`
  );

  // --- test-USDC ---
  let mint: PublicKey;
  if (arg("mint")) {
    mint = new PublicKey(arg("mint")!);
  } else {
    console.log("Creating test-USDC mint...");
    mint = await createMint(connection, authority, authority.publicKey, null, DEC);
  }
  // Gate on the mint being visible before anything reads it (see withRetry note).
  await withRetry(() => getMint(connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");
  console.log("USDC mint:", mint.toBase58());

  // --- two betters, funded with SOL + USDC ---
  const winner = Keypair.generate();
  const loser = Keypair.generate();
  for (const kp of [winner, loser]) {
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.transfer({
        fromPubkey: authority.publicKey,
        toPubkey: kp.publicKey,
        lamports: 0.05 * LAMPORTS_PER_SOL,
      })
    );
    await anchor.web3.sendAndConfirmTransaction(connection, tx, [authority], {
      commitment: "confirmed",
    });
    const ata = await withRetry(
      () =>
        getOrCreateAssociatedTokenAccount(
          connection, authority, mint, kp.publicKey, false, "confirmed", undefined, TOKEN_PROGRAM_ID
        ),
      "ata:" + kp.publicKey.toBase58()
    );
    await withRetry(
      () => mintTo(connection, authority, mint, ata.address, authority, BigInt(usdc(1000).toString())),
      "mintTo:" + kp.publicKey.toBase58()
    );
  }
  console.log("Betters funded (0.05 SOL + 1000 USDC each).");

  // --- create BOTH markets up front around a single betting/settle split instant T ---
  // On-chain guards: place_bet needs now < betting_close_ts; settle needs now >= settle_after_ts;
  // and betting_close_ts <= settle_after_ts. So pick ONE instant T that separates bet-time from
  // settle-time: place every bet before T, then settle after T. T is generous so the setup
  // transactions comfortably land before it even on slow public devnet.
  const now = epochNow();
  const T = now + 60;
  const initMarket = async (
    market: PublicKey,
    vault: PublicKey,
    nonce: number,
    title: string
  ) => {
    await program.methods
      .initializeMarket({
        fixtureId: new BN(fixtureId),
        nonce: new BN(nonce),
        title,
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
    await withRetry(() => (program.account as any).market.fetch(market), "market-visible:" + title);
  };

  const nonce = now % 2_000_000_000;
  const [market] = marketPda(authority.publicKey, fixtureId, nonce);
  const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);
  await initMarket(
    market,
    vault,
    nonce,
    `${recipe.outcomes.map((o) => o.label).join("/")} - fixture ${fixtureId}`
  );
  console.log("Market:", market.toBase58());

  const fraudNonce = (nonce + 1) % 2_000_000_000;
  const [fraudMarket] = marketPda(authority.publicKey, fixtureId, fraudNonce);
  const fraudVault = vaultAta(mint, fraudMarket, TOKEN_PROGRAM_ID);
  await initMarket(fraudMarket, fraudVault, fraudNonce, "fraud-check");
  console.log("Fraud market:", fraudMarket.toBase58());

  // --- all bets BEFORE T (betting open on both markets) ---
  await placeBet(connection, mint, market, vault, winner, winningIndex, usdc(100));
  await placeBet(connection, mint, market, vault, loser, losingIndex, usdc(50));
  await placeBet(connection, mint, fraudMarket, fraudVault, winner, winningIndex, usdc(10));
  console.log("Bets placed: winner 100, loser 50 (pool 150); fraud-market bet 10.");

  // --- wait past T so settle timing is satisfied on-chain ---
  console.log(`Waiting for settle window (until T=${T}, ~${Math.max(0, T - epochNow())}s)...`);
  await waitUntil(T);
  await sleep(3000); // cushion for on-chain clock lag

  // --- FRAUD CHECK: a tampered proof must be rejected by the proof CPI (not by timing) ---
  const tampered = JSON.parse(JSON.stringify(proofVal));
  tampered.eventStatRoot = new Array(32).fill(0); // corrupt the Merkle root
  let fraudRejected = false;
  try {
    await settleMarket(program, fraudMarket, tampered);
  } catch (e) {
    fraudRejected = true;
  }
  const fraudAcct: any = await withRetry(
    () => (program.account as any).market.fetch(fraudMarket),
    "fraud-market-fetch"
  );
  if (!fraudRejected || fraudAcct.status !== 0) {
    throw new Error("FRAUD CHECK FAILED: tampered proof was NOT rejected!");
  }
  console.log("Fraud check passed: tampered proof rejected, market stays Open.");

  // --- REAL settlement ---
  const res = await settleMarket(program, market, proofVal);
  const settled: any = await withRetry(
    () => (program.account as any).market.fetch(market),
    "settled-market-fetch"
  );
  if (settled.status !== 1 || settled.winningOutcome !== winningIndex) {
    throw new Error(`Settlement mismatch: status=${settled.status} winner=${settled.winningOutcome}`);
  }
  console.log(`Settled on-chain: "${res.winningLabel}"  tx=${res.signature}`);

  // --- winner claims ---
  const winnerAta = await getOrCreateAta(connection, authority, mint, winner.publicKey);
  const before = new BN((await withRetry(() => getAccount(connection, winnerAta, "confirmed", TOKEN_PROGRAM_ID), "claim-before")).amount.toString());
  const winnerProgram = programAs(connection, winner);
  await winnerProgram.methods
    .claim()
    .accounts({
      better: winner.publicKey,
      market,
      vault,
      betterTokenAccount: winnerAta,
      tokenMint: mint,
      position: betPda(market, winner.publicKey, winningIndex)[0],
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc({ skipPreflight: true, commitment: "confirmed" });
  const after = new BN((await withRetry(() => getAccount(connection, winnerAta, "confirmed", TOKEN_PROGRAM_ID), "claim-after")).amount.toString());
  const delta = after.sub(before);
  console.log(`Winner claimed ${delta.div(new BN(10 ** DEC)).toString()} USDC (expected 150).`);
  if (!delta.eq(usdc(150))) throw new Error(`Payout mismatch: got ${delta.toString()}`);

  console.log("\nE2E PASSED - escrow -> proof-gated settlement -> payout, and fraud rejected.");
  console.log(`Market on explorer: https://explorer.solana.com/address/${market.toBase58()}?cluster=devnet`);
}

async function getOrCreateAta(
  connection: Connection, payer: Keypair, mint: PublicKey, owner: PublicKey
): Promise<PublicKey> {
  const a = await withRetry(
    () =>
      getOrCreateAssociatedTokenAccount(
        connection, payer, mint, owner, false, "confirmed", undefined, TOKEN_PROGRAM_ID
      ),
    "getOrCreateAta:" + owner.toBase58()
  );
  return a.address;
}

async function placeBet(
  connection: Connection,
  mint: PublicKey,
  market: PublicKey,
  vault: PublicKey,
  better: Keypair,
  outcomeIndex: number,
  amount: BN
) {
  const prog = programAs(connection, better);
  // The better pays for and owns its own token account.
  const ata = await getOrCreateAta(connection, better, mint, better.publicKey);
  await prog.methods
    .placeBet(outcomeIndex, amount)
    .accounts({
      better: better.publicKey,
      market,
      vault,
      betterTokenAccount: ata,
      tokenMint: mint,
      position: betPda(market, better.publicKey, outcomeIndex)[0],
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc({ skipPreflight: true, commitment: "confirmed" });
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
