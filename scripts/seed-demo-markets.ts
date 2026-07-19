// Seed fresh long-window demo markets for the app/video, so betting stays OPEN through judging
// and the fixture cannot be settled early. Reuses the existing test-USDC mint (our wallet is the
// mint authority) and places a spread of bets so pools/odds look realistic.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run seed:demo -- [--mint <USDC_MINT>] [--close-days 12] [--settle-days 13]
//
// For a real match, betting should close at KICKOFF, not N days out — pass the
// exact kickoff (unix seconds) as an absolute override so the card reads an
// honest "Closes tomorrow" instead of a days-away window:
//   npm run seed:demo -- --fixture 18257739 --close-ts 1784487600 --settle-ts 1784498400
//
// On the public devnet RPC (429-throttled) add PACE_MS to space the txs:
//   PACE_MS=2000 npm run seed:demo -- ...
//
// Prints the two new market addresses to paste into README.md.

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, Connection } from "@solana/web3.js";
import BN from "bn.js";
import * as fs from "fs";
import { loadProofbookIdl, marketPda, betPda, vaultAta } from "../keeper/pdas";
import { RECIPES } from "../keeper/markets";

const DEC = 6;
const usdc = (n: number) => new BN(n).mul(new BN(10 ** DEC));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const epochNow = () => Math.floor(Date.now() / 1000);

// Space consecutive txs so the public devnet RPC (429-throttled) doesn't drop
// the second/third send. Set PACE_MS (or --pace) to ~2000 on public devnet.
const PACE_MS = Number(process.env.PACE_MS || 0);
const pace = () => (PACE_MS > 0 ? sleep(PACE_MS) : Promise.resolve());

async function withRetry<T>(fn: () => Promise<T>, label: string, tries = 12, delayMs = 1500): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message || e);
      if (!/not.?found|could not find|does not exist|Blockhash not found|failed to (get|fetch)|timed out|timeout|429|too many requests|rate limit/i.test(msg)) throw e;
      if (i < tries - 1) await sleep(delayMs);
    }
  }
  throw new Error(`${label} failed after ${tries} tries: ${lastErr?.message || lastErr}`);
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

function programAs(connection: Connection, kp: Keypair): anchor.Program {
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(kp), anchor.AnchorProvider.defaultOptions());
  return new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);
}

async function getOrCreateAta(connection: Connection, payer: Keypair, mint: PublicKey, owner: PublicKey): Promise<PublicKey> {
  const a = await withRetry(
    () => getOrCreateAssociatedTokenAccount(connection, payer, mint, owner, false, "confirmed", undefined, TOKEN_PROGRAM_ID),
    "ata:" + owner.toBase58()
  );
  return a.address;
}

async function placeBet(connection: Connection, mint: PublicKey, market: PublicKey, vault: PublicKey, better: Keypair, outcomeIndex: number, amount: BN) {
  const prog = programAs(connection, better);
  const ata = await getOrCreateAta(connection, better, mint, better.publicKey);
  await withRetry(
    () =>
      prog.methods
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
        .rpc({ skipPreflight: true, commitment: "confirmed" }),
    "placeBet:" + outcomeIndex
  );
  await pace();
}

async function main() {
  const fixtureId = Number(arg("fixture", "17926686"));
  const mintStr = arg("mint") || JSON.parse(fs.readFileSync(".test-usdc.json", "utf8")).mint;
  const mint = new PublicKey(mintStr);
  const closeDays = Number(arg("close-days", "12"));
  const settleDays = Number(arg("settle-days", "13"));

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const authority = (provider.wallet as anchor.Wallet).payer;
  const program = new anchor.Program(loadProofbookIdl() as anchor.Idl, provider);

  await withRetry(() => getMint(connection, mint, "confirmed", TOKEN_PROGRAM_ID), "mint-visible");
  console.log(`Using mint ${mint.toBase58()} (authority = ${authority.publicKey.toBase58()})`);

  const now = epochNow();
  // Absolute --close-ts/--settle-ts (unix seconds) win over the relative
  // --close-days/--settle-days so a real market can close at its exact kickoff.
  const closeTsArg = arg("close-ts");
  const settleTsArg = arg("settle-ts");
  const closeTs = closeTsArg ? Number(closeTsArg) : now + closeDays * 86_400;
  const settleTs = settleTsArg ? Number(settleTsArg) : now + settleDays * 86_400;
  console.log(`Betting open until ${new Date(closeTs * 1000).toISOString()}; settleable after ${new Date(settleTs * 1000).toISOString()}`);

  // --- two betters, funded with SOL + freshly-minted test-USDC ---
  const a = Keypair.generate();
  const b = Keypair.generate();
  for (const kp of [a, b]) {
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: kp.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })
    );
    await withRetry(
      () => anchor.web3.sendAndConfirmTransaction(connection, tx, [authority], { commitment: "confirmed" }),
      "fund:" + kp.publicKey.toBase58()
    );
    await pace();
    const ata = await getOrCreateAta(connection, authority, mint, kp.publicKey);
    await withRetry(() => mintTo(connection, authority, mint, ata, authority, BigInt(usdc(2000).toString())), "mintTo:" + kp.publicKey.toBase58());
    await pace();
  }
  console.log("Betters funded (0.05 SOL + 2000 USDC each).");

  const initMarket = async (recipeName: string, nonce: number, title: string) => {
    const recipe = RECIPES[recipeName]();
    const [market] = marketPda(authority.publicKey, fixtureId, nonce);
    const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);
    await withRetry(
      () =>
        program.methods
          .initializeMarket({
            fixtureId: new BN(fixtureId),
            nonce: new BN(nonce),
            title,
            bettingCloseTs: new BN(closeTs),
            settleAfterTs: new BN(settleTs),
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
          .rpc({ skipPreflight: true, commitment: "confirmed" }),
      "initMarket:" + title
    );
    await pace();
    await withRetry(() => (program.account as any).market.fetch(market), "market-visible:" + title);
    return { market, vault, recipe };
  };

  const nonce = now % 2_000_000_000;

  // 1X2 — pools Home 150 / Draw 90 / Away 55
  const m1 = await initMarket("1x2", nonce, "Home/Draw/Away - fixture " + fixtureId);
  await placeBet(connection, mint, m1.market, m1.vault, a, 0, usdc(90));
  await placeBet(connection, mint, m1.market, m1.vault, b, 0, usdc(60));
  await placeBet(connection, mint, m1.market, m1.vault, a, 1, usdc(90));
  await placeBet(connection, mint, m1.market, m1.vault, b, 2, usdc(55));
  console.log("1X2 market seeded:", m1.market.toBase58());

  // Over/Under 2.5 — pools Over 130 / Under 210
  const m2 = await initMarket("ou25", (nonce + 1) % 2_000_000_000, "Over/Under 2.5 - fixture " + fixtureId);
  await placeBet(connection, mint, m2.market, m2.vault, a, 0, usdc(130));
  await placeBet(connection, mint, m2.market, m2.vault, b, 1, usdc(120));
  await placeBet(connection, mint, m2.market, m2.vault, a, 1, usdc(90));
  console.log("O/U 2.5 market seeded:", m2.market.toBase58());

  console.log("\n=== PASTE THESE ADDRESSES INTO README.md line 13 ===");
  console.log("1X2   :", m1.market.toBase58());
  console.log("OU2.5 :", m2.market.toBase58());
  console.log("mint  :", mint.toBase58());
  console.log(`\nExplorer: https://explorer.solana.com/address/${m1.market.toBase58()}?cluster=devnet`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
