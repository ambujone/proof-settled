import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import BN from "bn.js";
import * as fs from "fs";
import * as path from "path";
import { TXORACLE_PROGRAM_ID } from "./config";

/**
 * Load the ProofBook IDL. Prefers the freshly-built IDL from `anchor build`
 * (target/idl, which is gitignored), and falls back to the committed,
 * address-identical copy the frontend ships (app/src/solana/proofbook.json) so a
 * fresh clone can run the reproduce scripts (e2e / verify:*) without installing the
 * Anchor/Rust toolchain — matching the README's "reproduce, no redeploy" promise.
 */
export function loadProofbookIdl(): anchor.Idl {
  const candidates = [
    path.resolve(__dirname, "../target/idl/proofbook.json"),
    path.resolve(__dirname, "../app/src/solana/proofbook.json"),
  ];
  for (const idlPath of candidates) {
    if (fs.existsSync(idlPath)) {
      return JSON.parse(fs.readFileSync(idlPath, "utf8"));
    }
  }
  throw new Error(
    `ProofBook IDL not found. Looked in:\n  ${candidates.join("\n  ")}\n` +
      `Run \`anchor build\`, or ensure app/src/solana/proofbook.json is present.`
  );
}

export function loadProofbookProgram(
  provider: anchor.AnchorProvider
): anchor.Program {
  const idl = loadProofbookIdl();
  // Anchor 0.30+ reads the program address from idl.address.
  return new anchor.Program(idl as anchor.Idl, provider);
}

export function programId(): PublicKey {
  return new PublicKey(loadProofbookIdl().address);
}

export function marketPda(
  authority: PublicKey,
  fixtureId: BN | number,
  nonce: BN | number
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("market"),
      authority.toBuffer(),
      new BN(fixtureId).toArrayLike(Buffer, "le", 8),
      new BN(nonce).toArrayLike(Buffer, "le", 8),
    ],
    programId()
  );
}

export function betPda(
  market: PublicKey,
  better: PublicKey,
  outcomeIndex: number
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bet"), market.toBuffer(), better.toBuffer(), Buffer.from([outcomeIndex])],
    programId()
  );
}

export function vaultAta(mint: PublicKey, market: PublicKey, tokenProgram: PublicKey) {
  return getAssociatedTokenAddressSync(mint, market, true, tokenProgram);
}

/** The escrow PDA: seeds ["escrow", funder, subject_id_le8, nonce_le8]. */
export function escrowPda(
  funder: PublicKey,
  subjectId: BN | number,
  nonce: BN | number
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("escrow"),
      funder.toBuffer(),
      new BN(subjectId).toArrayLike(Buffer, "le", 8),
      new BN(nonce).toArrayLike(Buffer, "le", 8),
    ],
    programId()
  );
}

/**
 * The TxLINE `daily_scores_roots` PDA for a proof's epoch day.
 * epochDay = floor(proof.summary.updateStats.minTimestamp / 86_400_000).
 * Seed encodes epochDay as a u16 little-endian buffer.
 */
export function dailyScoresPda(epochDay: number): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("daily_scores_roots"), new BN(epochDay).toArrayLike(Buffer, "le", 2)],
    TXORACLE_PROGRAM_ID
  );
}

export function epochDayFromMs(timestampMs: number): number {
  return Math.floor(timestampMs / 86_400_000);
}
