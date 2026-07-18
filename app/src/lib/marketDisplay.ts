import type { MarketView } from "../solana/proofbook-client";

// Human-friendly presentation derived from a MarketView. We deliberately do NOT
// invent real team names for a fixture — the on-chain account only carries the
// market recipe (outcome labels + TxLINE stat keys) and a fixture id, so we
// present the market TYPE clearly and keep the fixture id as honest context.

/** A clean display name + one-line tagline for a market, from its outcomes. */
export function marketKind(m: MarketView): { name: string; tagline: string } {
  const labels = m.outcomes.map((o) => o.label.toLowerCase());
  if (labels.some((l) => l.includes("draw"))) {
    return { name: "Match Result", tagline: "Full-time · Home / Draw / Away" };
  }
  if (labels.some((l) => l.includes("over") || l.includes("under"))) {
    // Try to surface the line (e.g. "2.5") if it's in a label.
    const line = m.outcomes
      .map((o) => o.label.match(/(\d+(?:\.\d+)?)/)?.[1])
      .find(Boolean);
    return {
      name: line ? `Total Goals ${line}` : "Total Goals",
      tagline: "Over / Under the goal line",
    };
  }
  // Fall back to the on-chain title (strip a trailing "— fixture NNN" suffix).
  const base = m.title.split("—")[0].trim() || m.title;
  return { name: base, tagline: `${m.outcomes.length} outcomes` };
}

/** Short "World Cup · TxLINE fixture NNN" context line. */
export function fixtureContext(m: MarketView): string {
  return `World Cup · TxLINE fixture ${m.fixtureId}`;
}

export type CloseInfo = {
  /** e.g. "Closes in 9 days", "Betting closed", "Verified", "Refunded". */
  label: string;
  /** true when the close time is near (< 48h) — used to highlight urgency. */
  urgent: boolean;
  /** true when betting is no longer possible (closed / settled / voided). */
  closed: boolean;
};

function humanizeDuration(seconds: number): string {
  if (seconds < 60) return "under a minute";
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"}`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** Betting-close state for a market: countdown while open, status once not. */
export function closeInfo(m: MarketView): CloseInfo {
  if (m.status === 1) return { label: "Verified", urgent: false, closed: true };
  if (m.status === 2) return { label: "Voided", urgent: false, closed: true };

  const now = Math.floor(Date.now() / 1000);
  const ts = Number(m.bettingCloseTs) || 0;
  if (!ts) return { label: "Betting open", urgent: false, closed: false };
  if (ts <= now) return { label: "Betting closed", urgent: false, closed: true };

  const remaining = ts - now;
  return {
    label: `Closes in ${humanizeDuration(remaining)}`,
    urgent: remaining < 48 * 3600,
    closed: false,
  };
}

/** Absolute betting-close time as a locale string ("—" when not set). */
export function closeTimeLabel(m: MarketView): string {
  const ts = Number(m.bettingCloseTs) || 0;
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
