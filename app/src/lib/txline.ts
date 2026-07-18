// Client for TxLINE score data. The browser never sees the TxLINE token.
//
// Two transports, chosen at build time:
//   - Dev / same-origin proxy (default): GET `/api/txline/*`, served by the Vite
//     dev middleware (see vite.config.ts) or any hosted backend on the same origin.
//   - Hosted serverless proxy: set VITE_TXLINE_FN_URL (e.g. `/api/fn/txline`) and we
//     POST a `{ route, ... }` payload to it. The route travels in the body, so it works
//     even behind a proxy that forwards only the function name + body (not sub-paths).

export type ScoreRecord = Record<string, any>;

const FN_URL = import.meta.env.VITE_TXLINE_FN_URL as string | undefined;
const PROXY_BASE = (import.meta.env.VITE_TXLINE_PROXY_BASE || "/api/txline").replace(/\/$/, "");

async function readOrThrow(res: Response): Promise<any> {
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      const j = await res.json();
      msg = j.error || JSON.stringify(j);
    } catch {
      /* ignore */
    }
    throw new Error(`TxLINE proxy: ${msg}`);
  }
  return res.json();
}

async function viaProxy(path: string): Promise<any> {
  return readOrThrow(await fetch(`${PROXY_BASE}${path}`));
}

async function viaFn(payload: Record<string, any>): Promise<any> {
  return readOrThrow(
    await fetch(FN_URL as string, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
  );
}

export function getSnapshot(fixtureId: string | number): Promise<ScoreRecord[]> {
  return FN_URL
    ? viaFn({ route: "snapshot", fixtureId: String(fixtureId) })
    : viaProxy(`/snapshot/${fixtureId}`);
}

export function getStatValidation(
  fixtureId: string | number,
  seq: number,
  statKeys: number[]
): Promise<any> {
  return FN_URL
    ? viaFn({ route: "stat-validation", fixtureId: String(fixtureId), seq, statKeys })
    : viaProxy(
        `/stat-validation?fixtureId=${fixtureId}&seq=${seq}&statKeys=${statKeys.join(",")}`
      );
}

// --- helpers over the snapshot record array ---------------------------------

function field(rec: ScoreRecord, ...names: string[]): any {
  for (const n of names) if (rec[n] !== undefined) return rec[n];
  return undefined;
}

export type FixtureSummary = {
  homeGoals: number;
  awayGoals: number;
  latestSeq: number;
  finalisedSeq: number | null;
  isFinal: boolean;
  clockSeconds: number | null;
  participant1Id: number | null;
  participant2Id: number | null;
};

/** Reduce the raw record array to a display-friendly live/final summary. */
export function summarizeFixture(records: ScoreRecord[]): FixtureSummary {
  const recs = Array.isArray(records) ? records : [];
  const seqOf = (r: ScoreRecord) => Number(field(r, "Seq", "seq") ?? 0);
  const isFinalised = (r: ScoreRecord) =>
    field(r, "Action", "action") === "game_finalised" ||
    Number(field(r, "StatusId", "statusId")) === 100;

  const latest = recs.reduce<ScoreRecord | null>(
    (a, b) => (a === null || seqOf(b) > seqOf(a) ? b : a),
    null
  );
  const finalised = recs.filter(isFinalised).map(seqOf);
  const score = latest ? field(latest, "Score", "score") : undefined;
  const goals = (p: any) => Number(p?.Total?.Goals ?? p?.total?.goals ?? 0);

  return {
    homeGoals: score ? goals(score.Participant1 ?? score.participant1) : 0,
    awayGoals: score ? goals(score.Participant2 ?? score.participant2) : 0,
    latestSeq: latest ? seqOf(latest) : 0,
    finalisedSeq: finalised.length ? Math.max(...finalised) : null,
    isFinal: finalised.length > 0,
    clockSeconds: latest ? field(latest, "Clock")?.Seconds ?? null : null,
    participant1Id: latest ? Number(field(latest, "Participant1Id") ?? 0) || null : null,
    participant2Id: latest ? Number(field(latest, "Participant2Id") ?? 0) || null : null,
  };
}
