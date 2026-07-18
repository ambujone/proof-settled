// Prove the finality TIMESTAMP FLOOR actually gates settlement (against deployed bytecode).
//
// The program enforces `payload.max_timestamp >= market.min_final_ts`. This shows it works:
//   - Market A (min_final_ts = proof.max_timestamp + 1): an HONEST proof (correct order + index)
//     is REJECTED with NotFinalised — the floor is above the proof's observation.
//   - Market B (min_final_ts = proof.max_timestamp): the SAME honest proof is ACCEPTED.
// This is what makes the finality floor a *proven-gating* claim rather than a source-level one.
// (min_final_ts = 0 in the live demo markets is only the permissive default — see docs/audit-findings.md.)
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run verify:finality -- --proof proofs/17926686-884.json --recipe 1x2

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
} from "@solana/spl-token";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, marketPda, vaultAta } from "../keeper/pdas";
import { RECIPES, pickWinningOutcome, statByKeyFromVal } from "../keeper/markets";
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
  const maxTs = Number(proofVal.summary.updateStats.maxTimestamp); // ms
  const winningIndex = pickWinningOutcome(recipe, statByKeyFromVal(proofVal));
  console.log(`Fixture ${fixtureId}: proof max_timestamp = ${maxTs}; honest winner "${recipe.outcomes[winningIndex].label}"`);

  console.log("Creating test-USDC mint...");
  const mint = await createMint(connection, authority, authority.publicKey, null, 6);
  await withRetry(() => getMint(connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");

  const now = epochNow();
  const T = now + 45;

  // Create both markets up front around one settle instant T; only min_final_ts differs.
  const makeMarket = async (nonce: number, minFinalTs: BN, title: string) => {
    const [market] = marketPda(authority.publicKey, fixtureId, nonce);
    const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);
    await program.methods
      .initializeMarket({
        fixtureId: new BN(fixtureId),
        nonce: new BN(nonce),
        title,
        bettingCloseTs: new BN(T),
        settleAfterTs: new BN(T),
        minFinalTs,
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
    return market;
  };

  const nonce = now % 2_000_000_000;
  const marketUnder = await makeMarket(nonce, new BN(maxTs).addn(1), "finality-under - fixture " + fixtureId); // floor ABOVE proof
  const marketAt = await makeMarket((nonce + 1) % 2_000_000_000, new BN(maxTs), "finality-at - fixture " + fixtureId); // floor == proof
  console.log("Markets created (under-final, at-final). Waiting for settle window...");
  await waitUntil(T);
  await sleep(3000);

  // Market A (under-final): the HONEST proof must revert specifically with NotFinalised.
  const NOT_FINALISED = /NotFinalised|0x1775|\b6005\b/i;
  let err = "";
  try {
    await settleMarket(program, marketUnder, proofVal);
  } catch (e: any) {
    const code = e?.error?.errorCode?.code ?? e?.error?.errorCode?.number;
    const logs = Array.isArray(e?.logs) ? e.logs.join(" ") : "";
    err = [String(e?.message || e), String(code ?? ""), logs].join(" | ");
  }
  const underAcct: any = await withRetry(() => (program.account as any).market.fetch(marketUnder), "under-fetch");
  if (underAcct.status !== 0) throw new Error(`FLOOR NOT ENFORCED: under-final market settled (status=${underAcct.status})`);
  if (!err) throw new Error("FLOOR NOT ENFORCED: under-final settle did not revert");
  if (!NOT_FINALISED.test(err)) throw new Error(`WEAK PROOF: reverted, but NOT with NotFinalised — got: ${err}`);
  console.log("UNDER-FINAL REJECTED: honest proof reverted with NotFinalised; market stays Open.");

  // Market B (at-final): the SAME honest proof is accepted (voids to 2 with no bets = CPI passed).
  const res = await settleMarket(program, marketAt, proofVal);
  const atAcct: any = await withRetry(() => (program.account as any).market.fetch(marketAt), "at-fetch");
  if (atAcct.status === 0) throw new Error("AT-FINAL FAILED: proof at the floor was rejected (still Open)");
  console.log(`AT-FINAL ACCEPTED: same proof accepted at the floor — ${atAcct.status === 1 ? "settled" : "voided (no bets)"}  tx=${res.signature}`);

  console.log("\nFINALITY REGRESSION PASSED - the timestamp floor rejects an under-final proof and accepts an at-final one.");
  console.log("(The live demo markets use min_final_ts=0 by design — the permissive default; production markets set a real floor.)");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
