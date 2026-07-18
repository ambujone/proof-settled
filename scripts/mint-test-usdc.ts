// Create a 6-decimal test-USDC SPL mint (classic Token program) and fund wallets.
// The provider wallet is payer + mint authority.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run mint:usdc -- --amount 5000 [--to <pubkey> --to <pubkey>]
//
// Writes the mint address to .test-usdc.json.

import * as anchor from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

const DECIMALS = 6;

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}`) out.push(process.argv[i + 1]);
  });
  return out;
}

async function main() {
  const provider = anchor.AnchorProvider.env();
  const payer = (provider.wallet as anchor.Wallet).payer;
  const connection = provider.connection;

  const amount = Number(args("amount")[0] || "5000");
  const recipients = [payer.publicKey, ...args("to").map((s) => new PublicKey(s))];

  console.log("Creating test-USDC mint (6 decimals)...");
  const mint = await createMint(connection, payer, payer.publicKey, null, DECIMALS);
  console.log("Mint:", mint.toBase58());

  for (const owner of recipients) {
    const ata = await getOrCreateAssociatedTokenAccount(
      connection,
      payer,
      mint,
      owner,
      false,
      "confirmed",
      undefined,
      TOKEN_PROGRAM_ID
    );
    await mintTo(
      connection,
      payer,
      mint,
      ata.address,
      payer,
      BigInt(amount) * BigInt(10 ** DECIMALS)
    );
    console.log(`  minted ${amount} to ${owner.toBase58()} (ata ${ata.address.toBase58()})`);
  }

  const out = path.resolve(__dirname, "../.test-usdc.json");
  fs.writeFileSync(out, JSON.stringify({ mint: mint.toBase58(), decimals: DECIMALS }, null, 2));
  console.log("Saved", out);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
