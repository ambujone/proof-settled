// Prove GENERALITY against deployed bytecode: the SAME authentic proof settles N different
// market types (1X2, Over/Under 2.5, Clean sheet) to each one's correct outcome, in one run.
// One proof, one program, many market types — the headline claim, demonstrated on-chain.
//
// Exercises BOTH on-chain predicate arms: Binary (1x2, ou25) and Single over a length-1
// stat_keys array (cs). Each market gets one bet on its winning outcome so it truly SETTLES
// (status 1, winning_outcome recorded), not just voids.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run verify:recipe -- --proof proofs/17926686-884.json [--recipes 1x2,ou25,cs]

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, Connection } from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, marketPda, betPda, vaultAta } from "../keeper/pdas";
import { RECIPES, pickWinningOutcome, statByKeyFromVal } from "../keeper/markets";
import { settleMarket } from "../keeper/settle";

const DEC = 6;
const usdc = (n: number) => new BN(n).mul(new BN(10 ** DEC));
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
  const recipeNames = (arg("recipes", "1x2,ou25,cs") as string).split(",").map((s) => s.trim());

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);
  const fixtureId = Number(proofVal.summary.fixtureId);
  const statByKey = statByKeyFromVal(proofVal);

  console.log("Creating test-USDC mint + a funded better...");
  const mint = await createMint(connection, authority, authority.publicKey, null, DEC);
  await withRetry(() => getMint(connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");

  const better = Keypair.generate();
  await anchor.web3.sendAndConfirmTransaction(
    connection,
    new anchor.web3.Transaction().add(SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: better.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL })),
    [authority],
    { commitment: "confirmed" }
  );
  const betterAta = (await withRetry(() => getOrCreateAssociatedTokenAccount(connection, authority, mint, better.publicKey, false, "confirmed", undefined, TOKEN_PROGRAM_ID), "ata")).address;
  await withRetry(() => mintTo(connection, authority, mint, betterAta, authority, BigInt(usdc(1000).toString())), "mintTo");

  const now = epochNow();
  const T = now + 50;
  const baseNonce = now % 2_000_000_000;

  // Create all markets + place the winning bet on each BEFORE T.
  const rows: { name: string; market: PublicKey; winningIndex: number; label: string }[] = [];
  for (let i = 0; i < recipeNames.length; i++) {
    const name = recipeNames[i];
    const recipe = RECIPES[name]();
    if (!recipe) throw new Error(`Unknown recipe ${name}`);
    if (!recipe.statKeys.every((k) => statByKey.has(k))) {
      console.log(`  (skipping ${name}: proof lacks its stat keys)`);
      continue;
    }
    const winningIndex = pickWinningOutcome(recipe, statByKey);
    const nonce = (baseNonce + i) % 2_000_000_000;
    const [market] = marketPda(authority.publicKey, fixtureId, nonce);
    const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);
    await program.methods
      .initializeMarket({
        fixtureId: new BN(fixtureId),
        nonce: new BN(nonce),
        title: `recipe-${name} - fixture ${fixtureId}`,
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
    await withRetry(() => (program.account as any).market.fetch(market), "market-visible:" + name);

    // Bet on the winning outcome so the market truly SETTLES (winning_pool > 0).
    const bp = programAs(connection, better);
    await bp.methods
      .placeBet(winningIndex, usdc(10))
      .accounts({
        better: better.publicKey,
        market,
        vault,
        betterTokenAccount: betterAta,
        tokenMint: mint,
        position: betPda(market, better.publicKey, winningIndex)[0],
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc({ skipPreflight: true, commitment: "confirmed" });

    rows.push({ name, market, winningIndex, label: recipe.outcomes[winningIndex].label });
  }

  console.log(`Prepared ${rows.length} markets on one fixture. Waiting for settle window...`);
  await waitUntil(T);
  await sleep(3000);

  // Settle every market with the SAME proof; assert each lands on its correct outcome.
  for (const row of rows) {
    const res = await settleMarket(program, row.market, proofVal);
    const acct: any = await withRetry(() => (program.account as any).market.fetch(row.market), "settled:" + row.name);
    if (acct.status !== 1 || acct.winningOutcome !== row.winningIndex) {
      throw new Error(`RECIPE ${row.name} FAILED: status=${acct.status} winner=${acct.winningOutcome} (expected settled #${row.winningIndex})`);
    }
    console.log(`  ${row.name.padEnd(5)} -> "${res.winningLabel}"  settled on-chain  tx=${res.signature.slice(0, 16)}…`);
  }

  console.log(`\nRECIPE MATRIX PASSED - one proof settled ${rows.length} distinct market types (${rows.map((r) => r.name).join(", ")}) to their correct outcomes, via the same on-chain verifier.`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
