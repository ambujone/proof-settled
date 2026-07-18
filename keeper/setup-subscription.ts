// One-time TxLINE free-tier setup: guest JWT -> on-chain subscribe -> activate.
// Caches {jwt, apiToken} to .txline-auth.json for the keeper / e2e to reuse.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
//   ANCHOR_WALLET=~/.config/solana/id.json \
//   TOKEN_MINT_ADDRESS=4Zao8ocPhmMgq7PdsYWyxvqySMGx7xb9cMftPMkEokRG \
//   npm run setup:auth [-- --force]

import * as anchor from "@coral-xyz/anchor";
import { subscribeAndActivate } from "./txline-client";

async function main() {
  const provider = anchor.AnchorProvider.env();
  const wallet = (provider.wallet as anchor.Wallet).payer;
  const cache = await subscribeAndActivate(provider.connection, wallet, {
    force: process.argv.includes("--force"),
  });
  console.log("JWT      :", cache.jwt.slice(0, 16) + "...");
  console.log("API token:", cache.apiToken.slice(0, 16) + "...");
  console.log("Cached to .txline-auth.json");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err?.response?.data || err);
    process.exit(1);
  }
);
