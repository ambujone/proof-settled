import * as anchor from "@coral-xyz/anchor";
import { ComputeBudgetProgram, PublicKey } from "@solana/web3.js";
import { TXORACLE_PROGRAM_ID } from "./config";
import { dailyScoresPda, epochDayFromMs } from "./pdas";
import {
  Recipe,
  pickWinningOutcome,
  statByKeyFromVal,
  toAnchorPayload,
} from "./markets";

/** Reconstruct a Recipe from an on-chain market so we can pick the winner locally. */
export function recipeFromMarket(marketAcct: any): Recipe {
  return {
    statKeys: marketAcct.statKeys.map((k: any) => Number(k)),
    outcomes: marketAcct.outcomes.map((o: any) => ({
      label: o.label,
      predicates: o.predicates,
    })),
  };
}

export type SettleResult = {
  winningIndex: number;
  winningLabel: string;
  signature: string;
};

/**
 * Settle a market with a TxLINE proof. The keeper picks the winning outcome by
 * evaluating the market's frozen predicates against the proof stats, then submits it;
 * the program re-verifies on-chain via the oracle CPI (a wrong index reverts).
 */
export async function settleMarket(
  program: anchor.Program,
  market: PublicKey,
  proofVal: any
): Promise<SettleResult> {
  const marketAcct = await (program.account as any).market.fetch(market);
  const recipe = recipeFromMarket(marketAcct);

  const statByKey = statByKeyFromVal(proofVal);
  const winningIndex = pickWinningOutcome(recipe, statByKey);
  // Emit stats in the market's declared stat_keys order — the program binds
  // payload.stats[i].key == stat_keys[i] (predicates index stats positionally).
  const payload = toAnchorPayload(proofVal, recipe.statKeys);

  const epochDay = epochDayFromMs(Number(proofVal.summary.updateStats.minTimestamp));
  const [dailyScores] = dailyScoresPda(epochDay);

  const computeBudgetIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });

  const signature = await program.methods
    .settleWithProof(winningIndex, payload)
    .accounts({
      keeper: (program.provider as anchor.AnchorProvider).wallet.publicKey,
      market,
      dailyScoresMerkleRoots: dailyScores,
      txoracleProgram: TXORACLE_PROGRAM_ID,
    })
    .preInstructions([computeBudgetIx])
    .rpc();

  return {
    winningIndex,
    winningLabel: recipe.outcomes[winningIndex].label,
    signature,
  };
}
