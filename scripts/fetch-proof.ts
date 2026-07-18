// Fetch a TxLINE stat-validation proof and save it for replay by the keeper / e2e.
// Prints the proven stats and which outcome each built-in recipe would settle to.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   npm run fetch:proof -- --fixture 17926686 --seq 880 --statkeys 1,2
//
// Omit --seq to auto-discover the fixture's finalised record.

import * as fs from "fs";
import * as path from "path";
import { TxlineClient } from "../keeper/txline-client";
import { findFinalisedSeq } from "../keeper/finalised";
import { PROOFS_DIR } from "../keeper/config";
import { RECIPES, pickWinningOutcome, statByKeyFromVal } from "../keeper/markets";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const fixture = Number(arg("fixture"));
  if (!fixture) throw new Error("--fixture <id> is required");
  const statKeys = (arg("statkeys") || "1,2").split(",").map((s) => Number(s.trim()));

  const client = new TxlineClient();
  if (!client.apiToken) throw new Error("No cached API token. Run `npm run setup:auth` first.");

  const seq = arg("seq") ? Number(arg("seq")) : await findFinalisedSeq(client, fixture);
  console.log(`Fetching proof: fixture=${fixture} seq=${seq} statKeys=${statKeys}`);
  const val = await client.getStatValidation(fixture, seq, statKeys);

  console.log("\nProven stats:");
  for (const s of val.statsToProve || []) {
    console.log(`  key=${s.key} value=${s.value} period=${s.period}`);
  }

  const statByKey = statByKeyFromVal(val);
  console.log("\nRecipe settlement preview:");
  for (const [name, build] of Object.entries(RECIPES)) {
    const recipe = build();
    if (recipe.statKeys.every((k) => statByKey.has(k))) {
      try {
        const idx = pickWinningOutcome(recipe, statByKey);
        console.log(`  ${name}: "${recipe.outcomes[idx].label}"`);
      } catch (e: any) {
        console.log(`  ${name}: (cannot settle) ${e.message}`);
      }
    }
  }

  fs.mkdirSync(PROOFS_DIR, { recursive: true });
  const out = path.join(PROOFS_DIR, `${fixture}-${seq}.json`);
  fs.writeFileSync(out, JSON.stringify(val, null, 2));
  console.log(`\nSaved ${out}`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e?.response?.data || e);
    process.exit(1);
  }
);
