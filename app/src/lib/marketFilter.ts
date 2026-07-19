import type { MarketView } from "../solana/proofbook-client";
import { FEATURED_FIXTURE_ID } from "./fixtures";

/**
 * Shared demo visibility predicate for on-chain markets.
 *
 * Devnet accumulates leftover test/verify markets that pollute the grid. They
 * all carry a distinctive internal title prefix (the verify:* / e2e scripts):
 *  - "fraud-check ..."          — fraud e2e test market
 *  - "reorder-check ..."        — reorder-attack regression script
 *  - "recipe-1x2/ou25/cs ..."   — verify:recipe (one proof, 3 recipes)
 *  - "permissionless-check ..." — verify:permissionless
 *  - "finality-... "            — verify:finality
 *  - "smoke"                    — smoke-test markets (fixture 999999)
 *  - empty Voided markets (status===2 with a 0 pool)
 *
 * Returns false for those, true for real demo markets (the seeded Home/Draw/Away
 * & Over/Under cards and any real Settled receipt).
 */
const TEST_TITLE_PREFIXES = [
  "fraud-check",
  "reorder-check",
  "recipe-",
  "permissionless-check",
  "finality-",
  "smoke",
];

export function isDemoVisibleMarket(m: Pick<MarketView, "title" | "status" | "totalPool">): boolean {
  const title = m.title.trim().toLowerCase();
  if (TEST_TITLE_PREFIXES.some((p) => title.startsWith(p))) return false;
  if (m.status === 2 && m.totalPool === "0") return false;
  return true;
}

/**
 * Curate the market GRID: filter out test markets, then de-duplicate near-identical markets
 * so the grid reads cleanly (one Open card per market kind, one Settled card per kind) instead
 * of the several leftover devnet copies each `npm run e2e` / re-seed leaves behind.
 *
 * A market's "kind" is its recipe (stat keys + outcome count), independent of the exact title,
 * so re-seeded markets with slightly different titles still collapse together. Grouping also
 * keys on status, so an Open market and a Settled market of the same recipe BOTH survive (the
 * demo wants a live market AND a settled receipt). Within a group we keep the best representative:
 * for Open markets the one that closes SOONEST (a real match-result market closes at kickoff, so
 * a stale long-window leftover from an earlier seed loses to the honest kickoff-close card); for
 * others the largest pool.
 *
 * Use this for the grid only. Positions/holdings scans must see every real market, so those use
 * {@link isDemoVisibleMarket} directly (no de-dup) or they'd miss a position on a collapsed copy.
 */
export function curateMarkets(list: MarketView[]): MarketView[] {
  const best = new Map<string, MarketView>();
  const order: string[] = [];
  for (const m of list) {
    if (!isDemoVisibleMarket(m)) continue;
    // Grid = the featured fixture's OPEN markets (the live final) + every
    // SETTLED/completed market (the proven cards, keeping their test bets &
    // winnings). Other fixtures' OPEN markets — the earlier/past fixture — are
    // hidden so the grid isn't cluttered with stale open cards.
    if (m.status === 0 && String(m.fixtureId) !== FEATURED_FIXTURE_ID) continue;
    // De-dup per fixture + recipe + status so re-seeded copies collapse but
    // distinct fixtures' settled cards don't.
    const kind = `${m.fixtureId}|${m.status}|${[...m.statKeys].join(",")}|${m.outcomes.length}`;
    const cur = best.get(kind);
    if (!cur) {
      best.set(kind, m);
      order.push(kind);
      continue;
    }
    const better =
      m.status === 0
        ? m.bettingCloseTs < cur.bettingCloseTs ||
          (m.bettingCloseTs === cur.bettingCloseTs && Number(m.totalPool) > Number(cur.totalPool))
        : Number(m.totalPool) > Number(cur.totalPool);
    if (better) best.set(kind, m);
  }
  const curated = order.map((k) => best.get(k)!);
  // Headline the featured fixture (the live final): its cards float to the top,
  // everything else keeps its existing relative order (stable partition).
  const featured = curated.filter((m) => String(m.fixtureId) === FEATURED_FIXTURE_ID);
  const rest = curated.filter((m) => String(m.fixtureId) !== FEATURED_FIXTURE_ID);
  return [...featured, ...rest];
}
