import BN from "bn.js";

// Comparison codes (must match StoredPredicate encoding in the program).
export const GREATER_THAN = 0;
export const LESS_THAN = 1;
export const EQUAL_TO = 2;
// Binary op codes.
export const ADD = 0;
export const SUBTRACT = 1;

// TxLINE soccer stat keys (period prefix 0 = full game total).
export const STAT_HOME_GOALS = 1;
export const STAT_AWAY_GOALS = 2;

export type StoredPredicate =
  | { single: { index: number; threshold: number; comparison: number } }
  | { binary: { indexA: number; indexB: number; op: number; threshold: number; comparison: number } };

export type OutcomeInput = { label: string; predicates: StoredPredicate[] };
export type Recipe = { statKeys: number[]; outcomes: OutcomeInput[] };

const single = (index: number, threshold: number, comparison: number): StoredPredicate => ({
  single: { index, threshold, comparison },
});
const binary = (
  indexA: number,
  indexB: number,
  op: number,
  threshold: number,
  comparison: number
): StoredPredicate => ({ binary: { indexA, indexB, op, threshold, comparison } });

/**
 * 1X2 (match result). statKeys [home, away]; home=index0, away=index1.
 * Home = home-away > 0, Draw = home-away == 0, Away = home-away < 0. Exhaustive + exclusive.
 */
export function recipe1X2(): Recipe {
  return {
    statKeys: [STAT_HOME_GOALS, STAT_AWAY_GOALS],
    outcomes: [
      { label: "Home", predicates: [binary(0, 1, SUBTRACT, 0, GREATER_THAN)] },
      { label: "Draw", predicates: [binary(0, 1, SUBTRACT, 0, EQUAL_TO)] },
      { label: "Away", predicates: [binary(0, 1, SUBTRACT, 0, LESS_THAN)] },
    ],
  };
}

/**
 * Total goals over/under 2.5. sum = home+away.
 * Over = sum > 2 (>=3), Under = sum < 3 (<=2). Exhaustive + exclusive.
 */
export function recipeOverUnder25(): Recipe {
  return {
    statKeys: [STAT_HOME_GOALS, STAT_AWAY_GOALS],
    outcomes: [
      { label: "Over 2.5", predicates: [binary(0, 1, ADD, 2, GREATER_THAN)] },
      { label: "Under 2.5", predicates: [binary(0, 1, ADD, 3, LESS_THAN)] },
    ],
  };
}

/**
 * Home clean sheet — a SINGLE predicate over ONE stat key (away goals). This exercises the
 * `StoredPredicate::Single` on-chain arm and a length-1 stat_keys array (the 1X2/OU recipes only
 * exercise `Binary`). Conceded = away > 0, Clean sheet = away == 0. Exhaustive + exclusive.
 */
export function recipeCleanSheet(): Recipe {
  return {
    statKeys: [STAT_AWAY_GOALS],
    outcomes: [
      { label: "Conceded", predicates: [single(0, 0, GREATER_THAN)] },
      { label: "Clean sheet", predicates: [single(0, 0, EQUAL_TO)] },
    ],
  };
}

export const RECIPES: Record<string, () => Recipe> = {
  "1x2": recipe1X2,
  "ou25": recipeOverUnder25,
  "cs": recipeCleanSheet,
};

// ---- Local evaluation (keeper picks the winning index; the chain re-verifies) ----

function compare(value: number, threshold: number, comparison: number): boolean {
  if (comparison === GREATER_THAN) return value > threshold;
  if (comparison === LESS_THAN) return value < threshold;
  return value === threshold;
}

function evalPredicate(pred: StoredPredicate, ordered: number[]): boolean {
  if ("single" in pred) {
    const { index, threshold, comparison } = pred.single;
    return compare(ordered[index], threshold, comparison);
  }
  const { indexA, indexB, op, threshold, comparison } = pred.binary;
  const combined = op === ADD ? ordered[indexA] + ordered[indexB] : ordered[indexA] - ordered[indexB];
  return compare(combined, threshold, comparison);
}

/** An outcome wins iff ALL its predicates hold (discrete predicates are ANDed). */
export function outcomeHolds(outcome: OutcomeInput, ordered: number[]): boolean {
  return outcome.predicates.every((p) => evalPredicate(p, ordered));
}

/**
 * Determine the winning outcome index from the fetched stats. Throws unless exactly
 * one outcome holds (a well-formed recipe is mutually exclusive + exhaustive).
 */
export function pickWinningOutcome(
  recipe: Recipe,
  statByKey: Map<number, number>
): number {
  const ordered = recipe.statKeys.map((k) => {
    const v = statByKey.get(k);
    if (v === undefined) throw new Error(`Proof is missing stat key ${k}`);
    return v;
  });
  const winners = recipe.outcomes
    .map((o, i) => ({ i, hit: outcomeHolds(o, ordered) }))
    .filter((x) => x.hit)
    .map((x) => x.i);
  if (winners.length !== 1) {
    throw new Error(
      `Recipe is not mutually exclusive for stats ${JSON.stringify(ordered)}: ${winners.length} outcomes hold`
    );
  }
  return winners[0];
}

// ---- Proof -> Anchor payload -------------------------------------------------

function normalizeHash(h: number[] | string | Buffer | Uint8Array): number[] {
  if (typeof h === "string") {
    // hex ("0x..") or base64
    if (h.startsWith("0x")) return Array.from(Buffer.from(h.slice(2), "hex"));
    if (/^[0-9a-fA-F]{64}$/.test(h)) return Array.from(Buffer.from(h, "hex"));
    return Array.from(Buffer.from(h, "base64"));
  }
  return Array.from(h as any);
}

function mapProof(nodes: any[]): { hash: number[]; isRightSibling: boolean }[] {
  return (nodes || []).map((n) => ({
    hash: normalizeHash(n.hash),
    isRightSibling: n.isRightSibling,
  }));
}

export function statByKeyFromVal(val: any): Map<number, number> {
  const m = new Map<number, number>();
  for (const s of val.statsToProve || []) m.set(Number(s.key), Number(s.value));
  return m;
}

/**
 * Build the `StatValidationInput` argument for settle_with_proof from a REST proof.
 *
 * Pass `statKeys` (the market's declared keys, in order): the program binds
 * `payload.stats[i].key == market.stat_keys[i]` because the frozen predicates index
 * stats positionally, so the stats (each with its own Merkle proof) must be emitted in
 * that exact order. Without `statKeys` we fall back to the proof's own order.
 */
export function toAnchorPayload(val: any, statKeys?: number[]): any {
  const rawStats = (val.statsToProve || []).map((s: any, i: number) => ({
    key: Number(s.key),
    stat: { key: Number(s.key), value: Number(s.value), period: Number(s.period) },
    statProof: mapProof(val.statProofs[i]),
  }));
  const stats = (statKeys
    ? statKeys.map((k) => {
        const s = rawStats.find((r: any) => r.key === k);
        if (!s) throw new Error(`Proof is missing stat key ${k}`);
        return s;
      })
    : rawStats
  ).map((s: any) => ({ stat: s.stat, statProof: s.statProof }));

  return {
    ts: new BN(val.summary.updateStats.minTimestamp),
    fixtureSummary: {
      fixtureId: new BN(val.summary.fixtureId),
      updateStats: {
        updateCount: val.summary.updateStats.updateCount,
        minTimestamp: new BN(val.summary.updateStats.minTimestamp),
        maxTimestamp: new BN(val.summary.updateStats.maxTimestamp),
      },
      eventsSubTreeRoot: normalizeHash(val.summary.eventStatsSubTreeRoot),
    },
    fixtureProof: mapProof(val.subTreeProof),
    mainTreeProof: mapProof(val.mainTreeProof),
    eventStatRoot: normalizeHash(val.eventStatRoot),
    stats,
  };
}
