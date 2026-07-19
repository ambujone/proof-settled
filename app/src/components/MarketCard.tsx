import { Link } from "react-router-dom";
import { impliedProbabilities, type MarketView } from "../solana/proofbook-client";
import { StatusPill } from "./StatusPill";
import { fmtAmount, pct } from "../lib/format";
import { marketKind, fixtureContext, closeInfo } from "../lib/marketDisplay";
import { matchupLabel } from "../lib/fixtures";
import { useFixtureMeta } from "../hooks/useFixtureMeta";

export function MarketCard({ market, sample }: { market: MarketView; sample?: boolean }) {
  const probs = impliedProbabilities(market);
  const kind = marketKind(market);
  const close = closeInfo(market);
  const winner = market.winningOutcome;
  const meta = useFixtureMeta(market.fixtureId);
  const matchup = matchupLabel(meta);

  return (
    <Link to={`/market/${market.address}`} className="card">
      <div className="card-topline">
        <StatusPill status={market.statusLabel} />
        <span
          className={`close-pill ${close.urgent ? "urgent" : ""} ${close.closed ? "closed" : ""}`}
        >
          {close.label}
        </span>
        {sample && <span className="pill pill-sample">demo</span>}
      </div>

      <h3 className="card-title">{kind.name}</h3>
      {matchup && <div className="card-matchup">{matchup}</div>}
      <div className="card-context">
        <span>{kind.tagline}</span>
        <span className="dot" />
        <span>{fixtureContext(market, meta)}</span>
      </div>

      <div className="card-outcomes">
        {market.outcomes.map((o, i) => (
          <div className={`orow ${winner === i ? "orow-win" : ""}`} key={i}>
            <span className="orow-label">
              {o.label}
              {winner === i ? " ✓" : ""}
            </span>
            <span className="orow-pct">{pct(probs[i])}</span>
            <div className="orow-bar">
              <div className="orow-fill" style={{ width: `${Math.max(2, probs[i] * 100)}%` }} />
            </div>
          </div>
        ))}
      </div>

      <div className="card-foot">
        <span className="card-pool">
          {market.status === 1 ? "Settled pool" : "Current pool"}
          <strong>{fmtAmount(market.totalPool)} test USDC</strong>
        </span>
        <span className="card-cta">
          {market.status === 1 ? "View proof" : "View market"} →
        </span>
      </div>
    </Link>
  );
}
