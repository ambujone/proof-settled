import { useEffect, useState } from "react";
import { resolveFixtureMeta } from "../lib/txline";
import { fallbackMeta, type FixtureMeta } from "../lib/fixtures";

/**
 * Resolve a fixture's real identity (competition + team names + kickoff) from
 * TxLINE. Renders the verified seed/fallback immediately, then upgrades to the
 * live-fetched values when they arrive. Never blocks the UI on the network.
 */
export function useFixtureMeta(fixtureId: string | undefined | null): FixtureMeta | null {
  const [meta, setMeta] = useState<FixtureMeta | null>(
    fixtureId ? fallbackMeta(String(fixtureId)) : null
  );

  useEffect(() => {
    if (!fixtureId) {
      setMeta(null);
      return;
    }
    let alive = true;
    setMeta(fallbackMeta(String(fixtureId)));
    resolveFixtureMeta(fixtureId)
      .then((m) => alive && setMeta(m))
      .catch(() => {
        /* keep the fallback already shown */
      });
    return () => {
      alive = false;
    };
  }, [fixtureId]);

  return meta;
}
