import { fmtAmount, pct } from "../lib/format";

export function OutcomeTile({
  label,
  prob,
  pool,
  selected,
  winner,
  onClick,
}: {
  label: string;
  prob: number;
  pool: string;
  selected?: boolean;
  winner?: boolean;
  onClick?: () => void;
}) {
  const cls = [
    "outcome",
    selected ? "outcome-selected" : "",
    winner ? "outcome-winner" : "",
    onClick ? "outcome-clickable" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const body = (
    <>
      <div className="outcome-top">
        <span className="outcome-label">{label}</span>
        {winner && <span className="outcome-check">✓</span>}
      </div>
      <div className="outcome-prob">{pct(prob)}</div>
      <div className="outcome-pool">{fmtAmount(pool)} pool</div>
    </>
  );

  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick}>
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
}
