import { Link } from "react-router-dom";
import { MOCK_MARKETS } from "../lib/mockMarkets";

const SAMPLE_SETTLED = MOCK_MARKETS.find((m) => m.status === 1)?.address;

export function About() {
  return (
    <section className="about">
      <h1>Every market, settled trustlessly on-chain.</h1>
      <p className="about-lead">
        ProofBook is a proof-settled prediction market for the 2026 World Cup. You escrow test USDC
        behind a match outcome. When the match is finalised, <strong>anyone</strong> can settle the
        market by submitting TxLINE’s Merkle proof — and the Solana program releases funds{" "}
        <strong>only if the TxLINE oracle confirms the outcome via an on-chain CPI</strong>. No
        trusted relayer posts the score, no admin flips a switch, and settlement is never computed
        off-chain.
      </p>

      <div className="loop">
        <div className="loop-step">
          <div className="loop-num">1</div>
          <h3>Escrow</h3>
          <p>
            Bettors lock test USDC into an on-chain vault behind an outcome. Each market stores a{" "}
            <em>frozen predicate</em> (e.g. “home − away &gt; 0”) and the TxLINE stat keys it needs.
          </p>
        </div>
        <div className="loop-arrow">→</div>
        <div className="loop-step">
          <div className="loop-num">2</div>
          <h3>Proof-gated CPI settlement</h3>
          <p>
            At full time a keeper fetches TxLINE’s Merkle proof and calls{" "}
            <code>settle_with_proof</code>. The program CPIs into the TxLINE oracle, which verifies
            the proof against its own on-chain root. A forged proof can’t return <code>true</code> —
            so the transaction reverts.
          </p>
        </div>
        <div className="loop-arrow">→</div>
        <div className="loop-step">
          <div className="loop-num">3</div>
          <h3>Payout</h3>
          <p>
            Once verified, winners claim their parimutuel share (<code>stake × total ÷ winning</code>
            ). Settlement is permissionless; no privileged settler exists.
          </p>
        </div>
      </div>

      <p className="about-note">
        <strong>Honest note on finality:</strong> the program binds each proof to the fixture and to a{" "}
        minimum-observation <em>timestamp floor</em>, but it does not by itself prove the match is over.
        On this devnet demo that floor is left permissive, so settlement timing is gated by an operator-set
        window plus the keeper submitting the <code>game_finalised</code> observation’s proof. Production
        markets set the floor to the fixture’s full-time. Full triage lives in the repo’s{" "}
        <code>docs/audit-findings.md</code>.
      </p>

      <div className="about-diff">
        <h2>Why this is different</h2>
        <ul>
          <li>Funds escrowed on-chain — and payout is gated by an on-chain proof CPI, not a relayer.</li>
          <li>
            One Anchor program settles <strong>every</strong> market type (1X2, over/under, any
            predicate over TxLINE stat keys) because each outcome carries a frozen strategy.
          </li>
          <li>Permissionless keeper, and forged proofs revert on-chain.</li>
          <li>Devnet + test-USDC by design, to prove the mechanism without the real-money surface.</li>
        </ul>
      </div>

      <div className="about-cta">
        <Link to="/" className="btn btn-primary">
          Browse markets →
        </Link>
        {SAMPLE_SETTLED && (
          <Link to={`/market/${SAMPLE_SETTLED}/proof`} className="btn btn-verify">
            Inspect a verified settlement →
          </Link>
        )}
      </div>
    </section>
  );
}
