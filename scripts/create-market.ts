// Create a proof-settled market for a fixture.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run create:market -- --fixture 17926686 --recipe 1x2 --mint <USDC_MINT> \
//     --title "Brazil vs Argentina - Result" [--close-in 3600 --settle-in 3600 --min-final-ms 0 --nonce 0]

import * as anchor from "@coral-xyz/anchor";
import { TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import BN from "bn.js";
import { loadProofbookProgram, marketPda, vaultAta } from "../keeper/pdas";
import { RECIPES } from "../keeper/markets";

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

async function main() {
  const fixtureId = Number(arg("fixture"));
  if (!fixtureId) throw new Error("--fixture <id> is required");
  const recipeName = arg("recipe", "1x2")!;
  const build = RECIPES[recipeName];
  if (!build) throw new Error(`Unknown recipe ${recipeName}. Options: ${Object.keys(RECIPES).join(", ")}`);
  const recipe = build();

  const mint = new PublicKey(arg("mint")!);
  const title = arg("title", `Fixture ${fixtureId} - ${recipeName}`)!;
  const nonce = Number(arg("nonce", "0"));
  const closeIn = Number(arg("close-in", "3600"));
  const settleIn = Number(arg("settle-in", "3600"));
  const minFinalMs = Number(arg("min-final-ms", "0"));

  const now = Math.floor(Date.now() / 1000);

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = loadProofbookProgram(provider);
  const authority = provider.wallet.publicKey;

  const [market] = marketPda(authority, fixtureId, nonce);
  const vault = vaultAta(mint, market, TOKEN_PROGRAM_ID);

  const argsStruct = {
    fixtureId: new BN(fixtureId),
    nonce: new BN(nonce),
    title,
    bettingCloseTs: new BN(now + closeIn),
    settleAfterTs: new BN(now + settleIn),
    minFinalTs: new BN(minFinalMs),
    statKeys: recipe.statKeys,
    outcomes: recipe.outcomes.map((o) => ({ label: o.label, predicates: o.predicates })),
  };

  const sig = await program.methods
    .initializeMarket(argsStruct)
    .accounts({
      authority,
      market,
      tokenMint: mint,
      vault,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  console.log("Market created");
  console.log("  market:", market.toBase58());
  console.log("  vault :", vault.toBase58());
  console.log("  outcomes:", recipe.outcomes.map((o) => o.label).join(" / "));
  console.log("  tx:", `https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
