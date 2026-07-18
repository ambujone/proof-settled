// Adversarial regression for the CRITICAL settlement fix (positional stat-key binding).
//
// The frozen predicates index the stats array by POSITION (stats[0]-stats[1]>0 = Home).
// Before the fix, settle_with_proof validated the submitted stats by set-membership, so a
// keeper (settlement is permissionless) could submit the GENUINE proof leaves REORDERED and
// settle the wrong outcome, draining the pool. This script proves the deployed program now
// rejects any reordered payload at the key-binding check, while honest settlement still works.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run verify:reorder -- --proof proofs/<fixture>-<seq>.json --recipe 1x2

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, marketPda, vaultAta, dailyScoresPda, epochDayFromMs } from "../keeper/pdas";
import { TXORACLE_PROGRAM_ID } from "../keeper/config";
import {
  RECIPES,
  pickWinningOutcome,
  statByKeyFromVal,
  toAnchorPayload,
} from "../keeper/markets";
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
      const msg = String(e?.message || e);
      if (!/not.?found|could not find|does not exist|Blockhash not found|failed to (get|fetch)|timed out|timeout|429|too many requests|rate limit/i.test(msg)) {
        throw e;
      }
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

async function main() {
  const proofFile = arg("proof");
  if (!proofFile) throw new Error("--proof <file> required (run `npm run fetch:proof` first)");
  const proofVal = JSON.parse(fs.readFileSync(proofFile, "utf8"));
  const recipe = RECIPES[arg("recipe", "1x2")!]();

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);

  const fixtureId = Number(proofVal.summary.fixtureId);
  const statByKey = statByKeyFromVal(proofVal);
  const winningIndex = pickWinningOutcome(recipe, statByKey);
  console.log(
    `Fixture ${fixtureId}: honest winner "${recipe.outcomes[winningIndex].label}" (#${winningIndex}); ` +
      `market stat_keys [${recipe.statKeys.join(", ")}]`
  );

  // --- a fresh market past its settle window (no bets needed to test settlement gating) ---
  // Fresh classic-SPL test mint (like e2e) so the vault ATA is valid. No bets => no minting.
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
      title: `reorder-check - fixture ${fixtureId}`,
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

  console.log(`Waiting for settle window (until T=${T}, ~${Math.max(0, T - epochNow())}s)...`);
  await waitUntil(T);
  await sleep(3000);

  const epochDay = epochDayFromMs(Number(proofVal.summary.updateStats.minTimestamp));
  const [dailyScores] = dailyScoresPda(epochDay);
  const computeBudgetIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });

  // StatKeyMismatch is the positional-binding guard; it fires BEFORE the oracle CPI, so an
  // attack that trips it reverts for THIS specific reason, not incidental outcome math.
  const STAT_KEY_MISMATCH = /StatKeyMismatch|0x1778|\b6008\b/i;

  // Submit a hand-built payload and REQUIRE it to revert specifically with StatKeyMismatch.
  // Asserting the exact error (not just "it reverted") is what makes this non-vacuous: a
  // reordered payload on some fixtures could also revert via ProofRejected, which would NOT
  // prove the positional binding. We claim the honest winning index every time so the ONLY
  // thing that can reject a well-formed-but-mis-keyed payload is the stat-key binding.
  async function expectStatKeyMismatch(label: string, payload: any) {
    let err = "";
    try {
      // Preflight ON so the simulation surfaces the parsed AnchorError (code + logs) rather
      // than an opaque post-send failure — we need the SPECIFIC revert reason, not just "it failed".
      await program.methods
        .settleWithProof(winningIndex, payload)
        .accounts({
          keeper: authority.publicKey,
          market,
          dailyScoresMerkleRoots: dailyScores,
          txoracleProgram: TXORACLE_PROGRAM_ID,
        })
        .preInstructions([computeBudgetIx])
        .rpc({ commitment: "confirmed" });
    } catch (e: any) {
      const code = e?.error?.errorCode?.code ?? e?.error?.errorCode?.number;
      const logs = Array.isArray(e?.logs) ? e.logs.join(" ") : "";
      err = [String(e?.message || e), String(code ?? ""), logs].join(" | ");
    }
    const acct: any = await withRetry(() => (program.account as any).market.fetch(market), "post-attack:" + label);
    if (acct.status !== 0) {
      throw new Error(`VULNERABLE (${label}): mis-keyed proof was ACCEPTED on-chain (status=${acct.status})`);
    }
    if (!err) {
      throw new Error(`VULNERABLE (${label}): settle did not revert`);
    }
    if (!STAT_KEY_MISMATCH.test(err)) {
      throw new Error(`WEAK PROOF (${label}): reverted, but NOT with StatKeyMismatch — got: ${err}`);
    }
    console.log(`ATTACK REJECTED (${label}): reverted with StatKeyMismatch; market stays Open.`);
  }

  // Build the raw per-key leaves once so we can assemble mis-ordered / duplicated / short payloads.
  const base = toAnchorPayload(proofVal); // proof's own order
  const leafFor = (k: number) => {
    const p = toAnchorPayload(proofVal, [k]);
    return p.stats[0];
  };
  const withStats = (stats: any[]) => ({ ...base, stats });

  // Vector 1 — REORDER: genuine leaves, positions swapped (reverse stat_keys order).
  await expectStatKeyMismatch("reorder", toAnchorPayload(proofVal, [...recipe.statKeys].reverse()));
  // Vector 2 — DUPLICATE: same authentic leaf twice (would force an equality/draw outcome).
  await expectStatKeyMismatch("duplicate-key", withStats([leafFor(recipe.statKeys[0]), leafFor(recipe.statKeys[0])]));
  // Vector 3 — LENGTH MISMATCH: fewer leaves than the market declares.
  await expectStatKeyMismatch("length-mismatch", withStats([leafFor(recipe.statKeys[0])]));

  // --- CONTROL: the SAME leaves in the CORRECT order are ACCEPTED by the on-chain CPI. ---
  // This market has no bets, so the winning pool is 0 and the program VOIDS it (status 2)
  // instead of settling (status 1) — but reaching that branch at all means the proof PASSED
  // the CPI verification (`require!(won)`), which the reordered payload above could not. The
  // full settle->payout path with real bets is covered by `npm run e2e`.
  const res = await settleMarket(program, market, proofVal);
  const settled: any = await withRetry(() => (program.account as any).market.fetch(market), "settled-fetch");
  if (settled.status === 0) {
    throw new Error(`CONTROL FAILED: correctly-ordered proof was rejected (market still Open)`);
  }
  const disposition = settled.status === 1 ? `settled "${res.winningLabel}"` : "voided (no bets — expected)";
  console.log(`CONTROL PASSED: correctly-ordered proof accepted on-chain — ${disposition}.  tx=${res.signature}`);

  console.log(
    "\nREORDER REGRESSION PASSED - positional stat-key binding rejects reordered, duplicated, and" +
      " short proofs (all with StatKeyMismatch); the same authentic leaves in correct order are accepted."
  );
  console.log(`Market on explorer: https://explorer.solana.com/address/${market.toBase58()}?cluster=devnet`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
