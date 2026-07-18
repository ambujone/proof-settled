import { TxlineClient } from "./txline-client";

// Field names in scores records vary in casing across endpoints; read defensively.
function field(rec: any, ...names: string[]): any {
  for (const n of names) {
    if (rec[n] !== undefined) return rec[n];
  }
  return undefined;
}

function isFinalised(rec: any): boolean {
  const action = field(rec, "Action", "action");
  const statusId = field(rec, "StatusId", "statusId");
  const period = field(rec, "Period", "period");
  return (
    action === "game_finalised" ||
    Number(statusId) === 100 ||
    Number(period) === 100
  );
}

function seqOf(rec: any): number {
  return Number(field(rec, "Seq", "seq"));
}

/**
 * Find the sequence number of a fixture's final-outcome record. Prefers an explicit
 * `game_finalised` / statusId=100 record; falls back to the highest observed seq.
 */
export async function findFinalisedSeq(
  client: TxlineClient,
  fixtureId: number
): Promise<number> {
  const history = await client.getHistorical(fixtureId);
  const records: any[] = Array.isArray(history) ? history : history?.records || [];
  if (records.length === 0) {
    throw new Error(`No historical records for fixture ${fixtureId}`);
  }

  const finalised = records.filter(isFinalised).map(seqOf).filter((s) => s > 0);
  if (finalised.length > 0) return Math.max(...finalised);

  const all = records.map(seqOf).filter((s) => s > 0);
  if (all.length === 0) throw new Error(`No usable seq for fixture ${fixtureId}`);
  console.warn(
    `[keeper] No explicit game_finalised record for ${fixtureId}; using max seq ${Math.max(
      ...all
    )}. Verify the match is actually final.`
  );
  return Math.max(...all);
}
