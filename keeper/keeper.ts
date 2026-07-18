// Permissionless settlement keeper.
//
// Settle a market from a finalised TxLINE proof. Either replay a saved proof file
// (from `npm run fetch:proof`) or let the keeper find the finalised record itself.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run keeper -- --market <MARKET_PUBKEY> --proof proofs/<file>.json
//
//   # or auto-discover the finalised record for the market's fixture:
//   npm run keeper -- --market <MARKET_PUBKEY>

import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { loadProofbookProgram } from "./pdas";
import { TxlineClient } from "./txline-client";
import { settleMarket } from "./settle";
import { findFinalisedSeq } from "./finalised";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const marketArg = arg("market");
  if (!marketArg) throw new Error("--market <pubkey> is required");
  const market = new PublicKey(marketArg);

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = loadProofbookProgram(provider);

  const marketAcct: any = await (program.account as any).market.fetch(market);
  console.log(
    `Market ${market.toBase58()} fixture=${marketAcct.fixtureId} statKeys=${marketAcct.statKeys}`
  );

  let proofVal: any;
  const proofFile = arg("proof");
  if (proofFile) {
    proofVal = JSON.parse(fs.readFileSync(proofFile, "utf8"));
    console.log(`Using saved proof ${proofFile}`);
  } else {
    const client = new TxlineClient();
    if (!client.apiToken) throw new Error("No cached API token. Run `npm run setup:auth` first.");
    const fixtureId = Number(marketAcct.fixtureId);
    const statKeys = marketAcct.statKeys.map((k: any) => Number(k));
    const seq = arg("seq") ? Number(arg("seq")) : await findFinalisedSeq(client, fixtureId);
    console.log(`Fetching stat-validation for fixture ${fixtureId} seq ${seq}...`);
    proofVal = await client.getStatValidation(fixtureId, seq, statKeys);
  }

  const res = await settleMarket(program, market, proofVal);
  console.log(`Settled: outcome #${res.winningIndex} "${res.winningLabel}"`);
  console.log(`  tx: https://explorer.solana.com/tx/${res.signature}?cluster=devnet`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err?.response?.data || err);
    process.exit(1);
  }
);
