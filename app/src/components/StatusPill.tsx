export function StatusPill({ status }: { status: "Open" | "Settled" | "Voided" }) {
  return <span className={`pill pill-${status.toLowerCase()}`}>{status}</span>;
}
