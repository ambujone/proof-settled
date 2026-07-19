// Real-world fixture identity (competition + team names + kickoff).
//
// The PRIMARY source is TxLINE's `/api/fixtures/snapshot` endpoint (see
// resolveFixtureMeta in ./txline.ts), which returns the authoritative
// Competition / Participant1 / Participant2 strings. This file is only the
// offline FALLBACK / seed, keyed by fixture id — so the competition label is
// never a hardcoded literal that lies for every fixture, and a known fixture
// still renders correct names when the score feed is briefly unavailable.
//
// Every value below was captured from the live TxLINE dev API, not invented.

export type FixtureMeta = {
  fixtureId: string;
  /** Competition name, e.g. "World Cup". */
  competition?: string;
  competitionId?: number;
  /** Home side = TxLINE Participant1 (the side the score/"Home" outcome tracks). */
  home?: string;
  /** Away side = TxLINE Participant2. */
  away?: string;
  /** Kickoff (unix ms, UTC). */
  startTime?: number;
  /** True once these values came from the live feed rather than the seed. */
  live?: boolean;
};

/**
 * Seed of verified fixture identities, keyed by TxLINE fixture id. Used as the
 * fallback when the live `/fixtures/snapshot` lookup can't be reached. Values
 * here were read from TxLINE, so they are real — just cached.
 */
export const KNOWN_FIXTURES: Record<string, FixtureMeta> = {
  // World Cup FINAL · Spain vs Argentina · 2026-07-19 19:00Z (the live demo fixture).
  "18257739": {
    fixtureId: "18257739",
    competition: "World Cup",
    competitionId: 72,
    home: "Spain",
    away: "Argentina",
    startTime: 1784487600000,
  },
  // World Cup · Japan vs Sweden · 2026-06-25 (TxLINE test fixture, final 1-1) —
  // kept as the settled/proven market behind the Proof Inspector.
  "17926686": {
    fixtureId: "17926686",
    competition: "World Cup",
    competitionId: 72,
    home: "Japan",
    away: "Sweden",
    startTime: 1782428400000,
  },
};

/**
 * The featured fixture — the live World Cup final. Only THIS fixture's OPEN
 * markets appear on the demo grid (other fixtures' open markets are hidden by
 * marketFilter.curateMarkets); settled/completed markets always show. The
 * featured cards also float to the top of the grid.
 */
export const FEATURED_FIXTURE_ID = "18257739";

/** UTC epoch day for a unix-ms timestamp — the `startEpochDay` query param. */
export function epochDayOf(startTimeMs: number): number {
  return Math.floor(startTimeMs / 86400000);
}

/** Fallback meta for a fixture id: the seed if we have it, else id-only. */
export function fallbackMeta(fixtureId: string): FixtureMeta {
  return KNOWN_FIXTURES[fixtureId] ?? { fixtureId };
}

/** "Japan vs Sweden" when both teams are known, else null. */
export function matchupLabel(meta: FixtureMeta | null | undefined): string | null {
  if (meta?.home && meta?.away) return `${meta.home} vs ${meta.away}`;
  return null;
}

/** Short kickoff label, e.g. "25 Jun 2026" — null when unknown. */
export function kickoffLabel(meta: FixtureMeta | null | undefined): string | null {
  if (!meta?.startTime) return null;
  return new Date(meta.startTime).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
