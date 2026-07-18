import type { MarketView } from "../solana/proofbook-client";

/**
 * Shared demo visibility predicate for on-chain markets.
 *
 * Devnet accumulates leftover test/duplicate markets that pollute the grid:
 *  - "fraud-check ..."   — internal fraud e2e test market
 *  - "reorder-check ..." — from the reorder-attack regression script
 *  - empty Voided markets (status===2 with a 0 pool)
 *
 * Returns true for markets that should be shown to users, false for the ones
 * above. Legitimate Open markets and any real Settled market stay visible.
 */
export function isDemoVisibleMarket(m: Pick<MarketView, "title" | "status" | "totalPool">): boolean {
  const title = m.title.trim().toLowerCase();
  if (title.startsWith("fraud-check")) return false;
  if (title.startsWith("reorder-check")) return false;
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
 * the freshest betting window for Open markets, the largest pool otherwise.
 *
 * Use this for the grid only. Positions/holdings scans must see every real market, so those use
 * {@link isDemoVisibleMarket} directly (no de-dup) or they'd miss a position on a collapsed copy.
 */
export function curateMarkets(list: MarketView[]): MarketView[] {
  const best = new Map<string, MarketView>();
  const order: string[] = [];
  for (const m of list) {
    if (!isDemoVisibleMarket(m)) continue;
    const kind = `${m.status}|${[...m.statKeys].join(",")}|${m.outcomes.length}`;
    const cur = best.get(kind);
    if (!cur) {
      best.set(kind, m);
      order.push(kind);
      continue;
    }
    const better =
      m.status === 0
        ? m.bettingCloseTs > cur.bettingCloseTs ||
          (m.bettingCloseTs === cur.bettingCloseTs && Number(m.totalPool) > Number(cur.totalPool))
        : Number(m.totalPool) > Number(cur.totalPool);
    if (better) best.set(kind, m);
  }
  return order.map((k) => best.get(k)!);
}
