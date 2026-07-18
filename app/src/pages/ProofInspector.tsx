import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useMarket } from "../lib/useMarketData";
import { getSnapshot, getStatValidation, summarizeFixture } from "../lib/txline";
import { SAMPLE_PROOF_17926686 } from "../lib/sampleProof";
import { CopyButton } from "../components/CopyButton";
import { hashHex, explorerAddr, explorerTx, shortKey } from "../lib/format";

// The permanent, program-owned settled-market account the sample receipt references (fixture
// 17926686, status = settled). Accounts are never pruned from RPC, so this link stays live —
// unlike a settlement tx signature, which public devnet ages out of history. Re-run
// `npm run e2e` for a fresh live settlement transaction.
const SETTLED_MARKET_ACCOUNT = "9ixPhGjMkhAPTW9T8vMt62zUmaQRhXXchZHuPRwaeCeJ";

// Human-readable names for the football stat keys TxLINE proves.
const STAT_LABELS: Record<number, string> = { 1: "home goals", 2: "away goals" };
const statLabel = (k: number) =>
  STAT_LABELS[k] ? `stat ${k} (${STAT_LABELS[k]})` : `stat ${k}`;

type ProofNode = { hash: number[]; isRightSibling: boolean };

function PathNodes({ nodes }: { nodes: ProofNode[] }) {
  if (!nodes || nodes.length === 0) {
    return <div className="proof-empty">— leaf is directly under this root (no sibling nodes) —</div>;
  }
  return (
    <ol className="proof-path">
      {nodes.map((n, i) => {
        const hex = hashHex(n.hash);
        return (
          <li key={i} className="proof-node">
            <span className={`sib sib-${n.isRightSibling ? "right" : "left"}`}>
              {n.isRightSibling ? "sibling →" : "← sibling"}
            </span>
            <code className="proof-hash" style={{ flex: 1 }}>
              {hex}
            </code>
            <CopyButton value={hex} label="hash" />
          </li>
        );
      })}
    </ol>
  );
}

function RootNode({ label, bytes }: { label: string; bytes: number[] }) {
  const hex = hashHex(bytes);
  return (
    <div className="proof-root">
      <span className="proof-root-label">{label}</span>
      <code className="proof-hash proof-hash-root" style={{ flex: 1 }}>
        {hex}
      </code>
      <CopyButton value={hex} label="root" />
    </div>
  );
}

export function ProofInspector() {
  const { address } = useParams();
  const { connection } = useConnection();
  const { market, sample, loading: mLoading } = useMarket(address);
  const [proof, setProof] = useState<any>(null);
  const [seq, setSeq] = useState<number | null>(null);
  const [score, setScore] = useState<{ h: number; a: number } | null>(null);
  const [settleSig, setSettleSig] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!market) return;
      setLoading(true);
      setErr(null);
      try {
        let useSeq: number;
        let scoreVal: { h: number; a: number };
        let val: any;
        try {
          const recs = await getSnapshot(market.fixtureId);
          const sum = summarizeFixture(recs);
          useSeq = sum.finalisedSeq ?? sum.latestSeq;
          val = await getStatValidation(market.fixtureId, useSeq, market.statKeys);
          scoreVal = { h: sum.homeGoals, a: sum.awayGoals };
        } catch (fetchErr) {
          // Offline fallback, scoped to the finalised sample fixture 17926686:
          // render the same real, committed proof instead of an error banner.
          if (market.fixtureId === "17926686") {
            val = SAMPLE_PROOF_17926686;
            useSeq = 884;
            scoreVal = { h: 1, a: 1 };
          } else {
            throw fetchErr;
          }
        }
        if (!alive) return;
        setSeq(useSeq);
        setScore(scoreVal);
        setProof(val);
      } catch (e: any) {
        if (alive) setErr(e?.message || String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [market]);

  // For a real settled market, resolve THIS market's actual settlement tx signature
  // so the receipt links the real settle transaction, not just the account address.
  useEffect(() => {
    let alive = true;
    setSettleSig(null);
    (async () => {
      if (!market || sample || market.status !== 1) return;
      try {
        const sigs = await connection.getSignaturesForAddress(
          new PublicKey(market.address),
          { limit: 25 }
        );
        for (const s of sigs) {
          try {
            const tx = await connection.getTransaction(s.signature, {
              maxSupportedTransactionVersion: 0,
            });
            const logs = (tx?.meta?.logMessages || []).join("\n").toLowerCase();
            if (logs.includes("settlewithproof") || logs.includes("marketsettled")) {
              if (alive) setSettleSig(s.signature);
              return;
            }
          } catch {
            // ignore a single un-fetchable tx and keep scanning
          }
        }
      } catch {
        // never crash the receipt if signature resolution fails
      }
    })();
    return () => {
      alive = false;
    };
  }, [connection, market, sample]);

  if (mLoading) return <div className="loading">Loading market…</div>;
  if (!market) return <div className="empty">Market not found.</div>;

  const isSettled = market.status === 1;
  const winnerLabel =
    market.winningOutcome != null ? market.outcomes[market.winningOutcome]?.label : null;
  const settleLink = sample
    ? explorerAddr(SETTLED_MARKET_ACCOUNT)
    : settleSig
      ? explorerTx(settleSig)
      : explorerAddr(market.address);
  const settleShort = sample
    ? shortKey(SETTLED_MARKET_ACCOUNT, 6)
    : shortKey(settleSig || market.address, 6);
  // Whether the link points at the actual settle TRANSACTION (only when we
  // resolved a live signature). On public devnet the settle tx ages out of RPC
  // history, so we fall back to the durable program-owned market ACCOUNT — and
  // must label the link honestly ("account", not "transaction"). Re-run
  // `npm run e2e` to produce a fresh settle tx that this resolver will pick up.
  const hasTx = !sample && !!settleSig;
  const stats: { key: number; value: number }[] = proof?.statsToProve || [];
  const statProofs: ProofNode[][] = proof?.statProofs || [];

  // Plain-language "TxLINE proved: home goals = 1, away goals = 1".
  const provedText =
    stats.length > 0
      ? stats.map((s) => `${STAT_LABELS[s.key] || `stat ${s.key}`} = ${s.value}`).join(", ")
      : score
        ? `home goals = ${score.h}, away goals = ${score.a}`
        : "the official match stats";

  return (
    <section className="inspector">
      <Link to={`/market/${market.address}`} className="back">
        ← Back to market
      </Link>

      {/* ---- conclusion first ---- */}
      <div className="verify-hero">
        <div className="verify-badge-lg">
          <span className="verified-dot" />
          {isSettled ? "Result verified on Solana" : "Proof preview — market still open"}
        </div>
        <div className="verify-scoreline">
          <span className="verify-score">{score ? `${score.h} – ${score.a}` : "— – —"}</span>
          {winnerLabel && (
            <span className="verify-winner">
              Winning outcome: <strong>{winnerLabel}</strong>
            </span>
          )}
        </div>
        <p className="verify-lead">
          {isSettled ? (
            <>
              This market paid out this result <strong>only after</strong> the TxLINE oracle verified
              its cryptographic proof on-chain. No relayer posted the score; no admin flipped a
              switch.
            </>
          ) : (
            <>
              This market is still open. Below is the live proof TxLINE would publish for this
              fixture — the same proof the Solana program will re-verify on-chain at settlement.
            </>
          )}
        </p>
        <div className="verify-actions">
          <a className="btn btn-verify" href={settleLink} target="_blank" rel="noreferrer">
            {hasTx
              ? "View settlement transaction ↗"
              : isSettled
                ? "View settled market account ↗"
                : "View market account ↗"}
          </a>
          <Link className="btn btn-ghost" to={`/market/${market.address}`}>
            Back to market
          </Link>
        </div>
      </div>

      {/* ---- three-step verification story ---- */}
      <div className="verify-steps">
        <div className="vstep">
          <div className="vstep-num">
            <i>1</i> Result proved
          </div>
          <div className="vstep-title">TxLINE published the stats</div>
          <div className="vstep-body">
            The oracle proved <code>{provedText}</code> for fixture {market.fixtureId}.
          </div>
        </div>
        <div className="vstep">
          <div className="vstep-num">
            <i>2</i> Root matched
          </div>
          <div className="vstep-title">Merkle proof re-verified on-chain</div>
          <div className="vstep-body">
            The program hashed each leaf up to TxLINE’s on-chain daily root. A forged value can’t
            reproduce the root — so settlement would revert.
          </div>
        </div>
        <div className="vstep">
          <div className="vstep-num">
            <i>3</i> Payouts unlocked
          </div>
          <div className="vstep-title">
            {isSettled ? `Recorded “${winnerLabel}” as the winner` : "Winner recorded at settlement"}
          </div>
          <div className="vstep-body">
            {isSettled
              ? "ProofBook released winners’ claims — permissionlessly, gated by the verified proof."
              : "Once verified, ProofBook records the winning outcome and unlocks claims."}
          </div>
        </div>
      </div>

      {/* ---- the raw evidence, collapsed ---- */}
      <details className="tech">
        <summary>
          <span>
            Technical proof details
            <span className="tech-hint"> — leaves, sibling paths, roots, accounts &amp; sequence</span>
          </span>
          <span className="chev">▾</span>
        </summary>
        <div className="tech-body">
          <p className="receipt-lead" style={{ margin: "16px 0 0" }}>
            A keeper submitted TxLINE’s Merkle proof and the Solana program{" "}
            <strong>re-verified it on-chain</strong> via a CPI into the TxLINE oracle before
            releasing funds. Everything below is that receipt.
          </p>

          <div className="receipt-grid">
            <div>
              <span>Fixture</span>
              <strong>{market.fixtureId}</strong>
            </div>
            <div>
              <span>Final score</span>
              <strong>{score ? `${score.h} : ${score.a}` : "—"}</strong>
            </div>
            <div>
              <span>Winning outcome</span>
              <strong>{winnerLabel ?? "—"}</strong>
            </div>
            <div>
              <span>Stat keys</span>
              <strong>[{market.statKeys.join(", ")}]</strong>
            </div>
            <div>
              <span>Finalised seq</span>
              <strong>{seq ?? "—"}</strong>
            </div>
            <div>
              <span>{hasTx ? "Settlement tx" : "Settled market account"}</span>
              <strong style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <a href={settleLink} target="_blank" rel="noreferrer">
                  {settleShort} ↗
                </a>
                <CopyButton value={sample ? SETTLED_MARKET_ACCOUNT : settleSig || market.address} label="id" />
              </strong>
            </div>
          </div>

          {loading ? (
            <div className="loading">Fetching Merkle proof from TxLINE…</div>
          ) : err ? (
            <div className="banner banner-warn">Couldn’t fetch proof: {err}</div>
          ) : proof ? (
            <>
              <h2 className="panel-title">Proven stats (the leaves)</h2>
              <div className="leaves">
                {stats.map((s, i) => (
                  <div className="leaf" key={i}>
                    <span className="leaf-key">{statLabel(s.key)}</span>
                    <span className="leaf-eq">=</span>
                    <span className="leaf-val">{s.value}</span>
                  </div>
                ))}
              </div>

              <h2 className="panel-title">Merkle proof path</h2>
              <p className="muted">
                Each leaf is hashed up to the event sub-tree root using its sibling nodes, then the
                sub-tree root is hashed up to TxLINE’s daily on-chain root. The oracle verifies every
                step — a forged or altered node cannot reproduce the root, so settlement reverts.
              </p>

              {stats.map((s, i) => (
                <div className="proof-block" key={i}>
                  <div className="proof-block-title">
                    leaf: {statLabel(s.key)} = {s.value}
                  </div>
                  <PathNodes nodes={statProofs[i] || []} />
                </div>
              ))}

              {proof.eventStatRoot && (
                <RootNode label="event sub-tree root" bytes={proof.eventStatRoot} />
              )}

              <div className="proof-block">
                <div className="proof-block-title">
                  event sub-tree root → fixture sub-tree root
                </div>
                <PathNodes nodes={proof.subTreeProof || []} />
              </div>

              {Array.isArray(proof.mainTreeProof) && proof.mainTreeProof.length > 0 && (
                <div className="proof-block">
                  <div className="proof-block-title">sub-tree root → daily root</div>
                  <PathNodes nodes={proof.mainTreeProof} />
                </div>
              )}

              <p className="muted proof-daily-note">
                ↳ …which hashes up to TxLINE’s <strong>daily root</strong> — held on-chain in the
                oracle’s <code>daily_scores_roots</code> PDA. <code>settle_with_proof</code> verifies
                this proof against that on-chain root via the CPI; the daily root is never trusted
                from the client, so it isn’t part of the payload above.
              </p>

              <div className="receipt-foot">
                No relayer posted this score. No admin flipped a switch. The Solana program itself
                verified this proof against TxLINE’s on-chain root before paying winners.
              </div>
            </>
          ) : null}
        </div>
      </details>
    </section>
  );
}
