// Prove the ESCROW primitive against the DEPLOYED bytecode: the SAME trustless verifier
// that settles a prediction market (a frozen predicate proven on-chain via the TxLINE
// oracle CPI) also gates a 1-funder -> 1-beneficiary milestone/bounty escrow. One verifier,
// two settlement products.
//
// Asserts, on-chain, all four lifecycle guarantees:
//   (a) RELEASE  — an authentic proof of the frozen condition ("home goals > 0") releases
//                  the locked funds to the beneficiary (balance moves; status -> Released).
//   (b) FRAUD    — a root-tampered proof is rejected; the escrow stays Funded (no payout).
//   (c) TOO-EARLY— a release submitted before release_after_ts reverts (ReleaseTooEarly).
//   (d) REFUND   — after refund_after_ts, the funder reclaims an un-released escrow.
//
// Uses the same fixture/proof as the market demos (17926686, a 1-1 draw) and reuses the
// keeper's proof->payload conversion, so the escrow release goes through the identical
// verify_condition path as settle_with_proof. No redeploy — escrow ships in the deployed
// byte-identical binary.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run verify:escrow -- --proof proofs/17926686-884.json

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, ComputeBudgetProgram } from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, escrowPda, vaultAta, dailyScoresPda, epochDayFromMs } from "../keeper/pdas";
import { GREATER_THAN, STAT_HOME_GOALS, statByKeyFromVal, toAnchorPayload } from "../keeper/markets";
import { TXORACLE_PROGRAM_ID } from "../keeper/config";

const DEC = 6;
const usdc = (n: number) => new BN(n).mul(new BN(10 ** DEC));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const epochNow = () => Math.floor(Date.now() / 1000);

const ESCROW_FUNDED = 0;
const ESCROW_RELEASED = 1;
const ESCROW_REFUNDED = 2;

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

/** Assert a tx reverts with a specific AnchorError code (preflight surfaces the named code). */
async function expectAnchorError(p: Promise<any>, code: string, label: string) {
  try {
    await p;
    throw new Error(`${label}: expected ${code} but the tx SUCCEEDED`);
  } catch (e: any) {
    if (String(e?.message || "").includes("but the tx SUCCEEDED")) throw e;
    const codeName = e?.error?.errorCode?.code;
    const logs = (e?.logs || []).join("\n");
    if (codeName === code || logs.includes(code) || String(e?.message || e).includes(code)) {
      console.log(`  ${label}: reverted with ${code} ✓`);
      return;
    }
    throw new Error(`${label}: expected ${code}, got ${codeName || e?.message || e}`);
  }
}

/** Assert a tx reverts (any error) — used for the oracle-rejected fraud case, which may
 *  surface either our ProofRejected or an oracle-internal error, exactly like the e2e fraud check. */
async function expectRevert(p: Promise<any>, label: string) {
  try {
    await p;
    throw new Error(`${label}: expected a revert but the tx SUCCEEDED`);
  } catch (e: any) {
    if (String(e?.message || "").includes("but the tx SUCCEEDED")) throw e;
    console.log(`  ${label}: reverted ✓ (${e?.error?.errorCode?.code || "oracle rejected"})`);
  }
}

async function balance(connection: anchor.web3.Connection, ata: PublicKey): Promise<BN> {
  return new BN((await withRetry(() => getAccount(connection, ata, "confirmed", TOKEN_PROGRAM_ID), "bal")).amount.toString());
}

async function main() {
  const proofFile = arg("proof");
  if (!proofFile) throw new Error("--proof <file> required");
  const proofVal = JSON.parse(fs.readFileSync(proofFile, "utf8"));

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);

  const fixtureId = Number(proofVal.summary.fixtureId);
  const statByKey = statByKeyFromVal(proofVal);
  const homeGoals = statByKey.get(STAT_HOME_GOALS);
  if (homeGoals === undefined) throw new Error(`proof missing stat key ${STAT_HOME_GOALS}`);
  console.log(`Fixture ${fixtureId}: home goals = ${homeGoals}. Frozen condition: "home goals > 0" (releases iff proven).`);

  // Funds: authority is the funder; a fresh beneficiary receives the release.
  console.log("Creating test-USDC mint, funder + beneficiary token accounts...");
  const mint = await createMint(connection, authority, authority.publicKey, null, DEC);
  await withRetry(() => getMint(connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");
  const funderAta = (await withRetry(
    () => getOrCreateAssociatedTokenAccount(connection, authority, mint, authority.publicKey, false, "confirmed", undefined, TOKEN_PROGRAM_ID),
    "funder-ata"
  )).address;
  await withRetry(() => mintTo(connection, authority, mint, funderAta, authority, BigInt(usdc(1000).toString())), "mintTo");

  const beneficiary = Keypair.generate();
  const beneficiaryAta = (await withRetry(
    () => getOrCreateAssociatedTokenAccount(connection, authority, mint, beneficiary.publicKey, false, "confirmed", undefined, TOKEN_PROGRAM_ID),
    "beneficiary-ata"
  )).address;

  const amount = usdc(100);
  // A single frozen release condition, reused by every escrow: Single{ index 0, threshold 0, > }.
  const condition = { single: { index: 0, threshold: 0, comparison: GREATER_THAN } };
  const statKeys = [STAT_HOME_GOALS];

  const now = epochNow();
  const T = now + 60; // release/refund window opens at T
  const baseNonce = now % 2_000_000_000;

  // Three escrows on the same fixture, opened BEFORE T.
  //   REL   — release happy path (+ pre-T too-early probe): refundable far in the future.
  //   FRAUD — tampered-proof rejection: refundable far in the future.
  //   REF   — refund path: refundable exactly at T.
  const kinds = [
    { name: "REL", nonce: (baseNonce + 1) % 2_000_000_000, releaseAfter: T, refundAfter: T + 1_000_000 },
    { name: "FRAUD", nonce: (baseNonce + 2) % 2_000_000_000, releaseAfter: T, refundAfter: T + 1_000_000 },
    { name: "REF", nonce: (baseNonce + 3) % 2_000_000_000, releaseAfter: T, refundAfter: T },
  ];
  const esc: Record<string, { escrow: PublicKey; vault: PublicKey; nonce: number }> = {};

  console.log("Opening 3 escrows (funder locks 100 test-USDC each)...");
  for (const k of kinds) {
    const [escrow] = escrowPda(authority.publicKey, fixtureId, k.nonce);
    const vault = vaultAta(mint, escrow, TOKEN_PROGRAM_ID);
    await program.methods
      .openEscrow({
        subjectId: new BN(fixtureId),
        nonce: new BN(k.nonce),
        beneficiary: beneficiary.publicKey,
        statKeys,
        condition,
        amount,
        minFinalTs: new BN(0),
        releaseAfterTs: new BN(k.releaseAfter),
        refundAfterTs: new BN(k.refundAfter),
        verifier: 0, // VERIFIER_TXLINE_MERKLE
      })
      .accounts({
        funder: authority.publicKey,
        escrow,
        tokenMint: mint,
        vault,
        funderTokenAccount: funderAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc({ skipPreflight: true, commitment: "confirmed" });
    await withRetry(() => (program.account as any).escrow.fetch(escrow), "escrow-visible:" + k.name);
    esc[k.name] = { escrow, vault, nonce: k.nonce };
    console.log(`  ${k.name.padEnd(5)} escrow ${escrow.toBase58().slice(0, 8)}… funded`);
  }

  const epochDay = epochDayFromMs(Number(proofVal.summary.updateStats.minTimestamp));
  const [dailyScores] = dailyScoresPda(epochDay);
  const cuIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
  const authenticPayload = toAnchorPayload(proofVal, statKeys);

  const releaseTx = (escrow: PublicKey, vault: PublicKey, payload: any) =>
    program.methods
      .releaseEscrow(payload)
      .accounts({
        keeper: authority.publicKey,
        escrow,
        vault,
        beneficiaryTokenAccount: beneficiaryAta,
        tokenMint: mint,
        dailyScoresMerkleRoots: dailyScores,
        txoracleProgram: TXORACLE_PROGRAM_ID,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .preInstructions([cuIx])
      .rpc({ commitment: "confirmed" });

  // (c) TOO-EARLY: releasing REL before its release_after_ts (= T) must revert. Runs before T.
  console.log("\n[c] release before release_after_ts must revert...");
  await expectAnchorError(releaseTx(esc.REL.escrow, esc.REL.vault, authenticPayload), "ReleaseTooEarly", "too-early release");

  console.log(`\nWaiting for the release/refund window (T = now+${T - now}s)...`);
  await waitUntil(T);
  await sleep(3000);

  // (b) FRAUD: a root-tampered proof must be rejected; FRAUD escrow stays Funded.
  console.log("\n[b] root-tampered proof must be rejected (escrow stays Funded)...");
  const tampered = JSON.parse(JSON.stringify(proofVal));
  tampered.eventStatRoot = new Array(32).fill(0); // corrupt the Merkle root (same vector as e2e)
  const tamperedPayload = toAnchorPayload(tampered, statKeys);
  await expectRevert(releaseTx(esc.FRAUD.escrow, esc.FRAUD.vault, tamperedPayload), "tampered release");
  const fraudAcct: any = await withRetry(() => (program.account as any).escrow.fetch(esc.FRAUD.escrow), "fraud-fetch");
  if (fraudAcct.status !== ESCROW_FUNDED) throw new Error(`FRAUD escrow moved off Funded (status=${fraudAcct.status})`);
  console.log("  FRAUD escrow still Funded after rejected proof ✓");

  // (a) RELEASE: an authentic proof releases REL to the beneficiary.
  console.log("\n[a] authentic proof releases funds to the beneficiary...");
  const benBefore = await balance(connection, beneficiaryAta);
  await releaseTx(esc.REL.escrow, esc.REL.vault, authenticPayload);
  const benAfter = await balance(connection, beneficiaryAta);
  const relAcct: any = await withRetry(() => (program.account as any).escrow.fetch(esc.REL.escrow), "rel-fetch");
  if (!benAfter.sub(benBefore).eq(amount)) {
    throw new Error(`RELEASE payout wrong: beneficiary +${benAfter.sub(benBefore).toString()} (expected ${amount.toString()})`);
  }
  if (relAcct.status !== ESCROW_RELEASED) throw new Error(`REL escrow not Released (status=${relAcct.status})`);
  console.log(`  beneficiary received ${amount.div(new BN(10 ** DEC)).toString()} USDC; escrow -> Released ✓`);

  // (d) REFUND: after refund_after_ts, the funder reclaims the un-released REF escrow.
  console.log("\n[d] funder reclaims an un-released escrow after the deadline...");
  const funderBefore = await balance(connection, funderAta);
  await program.methods
    .refundEscrow()
    .accounts({
      caller: authority.publicKey,
      escrow: esc.REF.escrow,
      vault: esc.REF.vault,
      funderTokenAccount: funderAta,
      tokenMint: mint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc({ commitment: "confirmed" });
  const funderAfter = await balance(connection, funderAta);
  const refAcct: any = await withRetry(() => (program.account as any).escrow.fetch(esc.REF.escrow), "ref-fetch");
  if (!funderAfter.sub(funderBefore).eq(amount)) {
    throw new Error(`REFUND wrong: funder +${funderAfter.sub(funderBefore).toString()} (expected ${amount.toString()})`);
  }
  if (refAcct.status !== ESCROW_REFUNDED) throw new Error(`REF escrow not Refunded (status=${refAcct.status})`);
  console.log(`  funder reclaimed ${amount.div(new BN(10 ** DEC)).toString()} USDC; escrow -> Refunded ✓`);

  console.log("\nESCROW MATRIX PASSED - the same on-chain verifier that settles a market also");
  console.log("gates a milestone escrow: proof-gated release, fraud rejection, timelock, and refund.");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
