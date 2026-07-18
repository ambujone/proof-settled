// Devnet smoke test: market creation + betting + parimutuel accounting.
// Full proof-gated settlement + fraud rejection is exercised by `npm run e2e`
// (it needs the live TxLINE oracle CPI, which only exists on devnet/mainnet).
//
//   anchor test --skip-local-validator --provider.cluster devnet
//   # or: ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json npm test

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import BN from "bn.js";
import { assert } from "chai";
import { loadProofbookIdl, marketPda, betPda, vaultAta } from "../keeper/pdas";
import { recipe1X2 } from "../keeper/markets";

const DEC = 6;
const usdc = (n: number) => new BN(n).mul(new BN(10 ** DEC));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The public devnet RPC (api.devnet.solana.com) is load-balanced across nodes that lag
// each other, so a read issued right after a write can hit a node that hasn't caught up
// yet and returns "account not found" (e.g. TokenAccountNotFoundError from the read-back
// inside getOrCreateAssociatedTokenAccount). Retry those races before giving up — same
// helper the e2e / verify:* scripts use.
async function withRetry<T>(fn: () => Promise<T>, label: string, tries = 12, delayMs = 1500): Promise<T> {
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

describe("proofbook", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);

  it("creates a market, accepts a bet, and tracks the pool", async () => {
    const mint = await createMint(provider.connection, authority, authority.publicKey, null, DEC);
    // Gate on the mint being visible before anything reads it (creating the ATA references it).
    await withRetry(() => getMint(provider.connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");
    const recipe = recipe1X2();
    const fixtureId = 999999;
    const nonce = Math.floor(Date.now() / 1000) % 2_000_000_000;
    const now = Math.floor(Date.now() / 1000);
    const [market] = marketPda(authority.publicKey, fixtureId, nonce);
    const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);

    await program.methods
      .initializeMarket({
        fixtureId: new BN(fixtureId),
        nonce: new BN(nonce),
        title: "smoke",
        bettingCloseTs: new BN(now + 3600),
        settleAfterTs: new BN(now + 3600),
        minFinalTs: new BN(0),
        statKeys: recipe.statKeys,
        outcomes: recipe.outcomes.map((o) => ({ label: o.label, predicates: o.predicates })),
      })
      .accounts({
        authority: authority.publicKey, market, tokenMint: mint, vault,
        tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const better = Keypair.generate();
    await anchor.web3.sendAndConfirmTransaction(
      provider.connection,
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: better.publicKey,
          lamports: 0.05 * LAMPORTS_PER_SOL,
        })
      ),
      [authority],
      { commitment: "confirmed" }
    );
    const betterAta = await withRetry(
      () => getOrCreateAssociatedTokenAccount(
        provider.connection, authority, mint, better.publicKey, false, "confirmed", undefined, TOKEN_PROGRAM_ID
      ),
      "better-ata"
    );
    await withRetry(
      () => mintTo(provider.connection, authority, mint, betterAta.address, authority, BigInt(usdc(500).toString())),
      "mintTo"
    );

    const betterProvider = new anchor.AnchorProvider(
      provider.connection, new anchor.Wallet(better), anchor.AnchorProvider.defaultOptions()
    );
    const betterProgram = new anchor.Program(loadProofbookIdl() as anchor.Idl, betterProvider);
    await betterProgram.methods
      .placeBet(0, usdc(100))
      .accounts({
        better: better.publicKey, market, vault, betterTokenAccount: betterAta.address,
        tokenMint: mint, position: betPda(market, better.publicKey, 0)[0],
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      })
      .rpc();

    const acct: any = await withRetry(() => (program.account as any).market.fetch(market), "market-fetch");
    assert.equal(acct.status, 0, "market open");
    assert.equal(acct.totalPool.toString(), usdc(100).toString(), "pool tracked");
    assert.equal(acct.outcomes[0].pool.toString(), usdc(100).toString(), "outcome pool tracked");
  });
});
