import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useMarket } from "../lib/useMarketData";
import { useWriteProgram } from "../solana/useProgram";
import {
  placeBet,
  impliedProbabilities,
  tokenBalanceUi,
} from "../solana/proofbook-client";
import { OutcomeTile } from "../components/OutcomeTile";
import { StatusPill } from "../components/StatusPill";
import { LiveScore } from "../components/LiveScore";
import { CopyButton } from "../components/CopyButton";
import { marketKind, fixtureContext, closeInfo, closeTimeLabel } from "../lib/marketDisplay";
import { matchupLabel, kickoffLabel } from "../lib/fixtures";
import { useFixtureMeta } from "../hooks/useFixtureMeta";
import {
  fmtAmount,
  toUi,
  explorerTx,
  explorerAddr,
  shortKey,
  USDC_DECIMALS,
} from "../lib/format";

/** Turn a raw wallet/program error into a friendly, human message. */
function friendlyError(raw: string): string {
  const s = raw.toLowerCase();
  if (s.includes("user rejected") || s.includes("rejected the request"))
    return "You cancelled the transaction in your wallet.";
  if (s.includes("insufficient") || s.includes("0x1 ") || s.includes("not enough"))
    return "Not enough test USDC in your wallet for this stake.";
  if (s.includes("bettingclosed") || s.includes("betting closed"))
    return "Betting has already closed for this market.";
  if (s.includes("blockhash") || s.includes("timed out") || s.includes("network"))
    return "The network was busy — please try again.";
  return "We couldn’t place your bet. Please try again.";
}

const QUICK_STAKES = [5, 10, 25];

export function MarketDetail() {
  const { address } = useParams();
  const { market, sample, loading, error, reload } = useMarket(address);
  const { connection } = useConnection();
  const { connected, publicKey } = useWallet();
  const writeProgram = useWriteProgram();

  const [selected, setSelected] = useState<number | null>(null);
  const [amount, setAmount] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [txSig, setTxSig] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{ label: string; amount: number } | null>(null);
  const [betErr, setBetErr] = useState<string | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const meta = useFixtureMeta(market?.fixtureId);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!market || !publicKey) {
        setBalance(null);
        return;
      }
      try {
        const b = await tokenBalanceUi(
          connection,
          new PublicKey(market.tokenMint),
          publicKey,
          USDC_DECIMALS
        );
        if (alive) setBalance(b);
      } catch {
        if (alive) setBalance(0);
      }
    })();
    return () => {
      alive = false;
    };
  }, [connection, market, publicKey, txSig]);

  if (loading) return <div className="loading">Loading market…</div>;
  if (error) return <div className="banner banner-warn">Couldn’t load this market: {error}</div>;
  if (!market) return <div className="empty">Market not found.</div>;

  const kind = marketKind(market);
  const close = closeInfo(market);
  const probs = impliedProbabilities(market);
  const totalUi = toUi(market.totalPool);
  const stake = Number(amount) || 0;
  const outUi = selected != null ? toUi(market.outcomes[selected].pool) : 0;
  // Only meaningful once an outcome is picked (else outUi=0 gives a bogus payout).
  const estPayout =
    selected != null && stake > 0 ? (stake * (totalUi + stake)) / (outUi + stake) : 0;

  // Open markets can still be past their betting-close time; placing a bet then
  // reverts on-chain with BettingClosed. Treat a past-close Open market as closed.
  const bettingOpen =
    market.status === 0 && Math.floor(Date.now() / 1000) < Number(market.bettingCloseTs);

  const canBet =
    !sample &&
    bettingOpen &&
    connected &&
    !!writeProgram &&
    selected != null &&
    stake > 0 &&
    !submitting;

  async function onPlaceBet() {
    if (!writeProgram || !market || selected == null) return;
    setSubmitting(true);
    setBetErr(null);
    setTxSig(null);
    setConfirmed(null);
    try {
      const sig = await placeBet(writeProgram, market, selected, stake, USDC_DECIMALS);
      setTxSig(sig);
      setConfirmed({ label: market.outcomes[selected].label, amount: stake });
      setAmount("");
      await reload();
    } catch (e: any) {
      setBetErr(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="detail">
      <Link to="/" className="back">
        ← All markets
      </Link>

      <div className="detail-head">
        <div>
          <div className="detail-head-top">
            <StatusPill status={market.statusLabel} />
            <span className={`close-pill ${close.urgent ? "urgent" : ""} ${close.closed ? "closed" : ""}`}>
              {close.label}
            </span>
            {sample && <span className="pill pill-sample">demo</span>}
          </div>
          <h1>{kind.name}</h1>
          {matchupLabel(meta) && (
            <div className="detail-matchup">
              {matchupLabel(meta)}
              {kickoffLabel(meta) && <span className="detail-kickoff"> · {kickoffLabel(meta)}</span>}
            </div>
          )}
          <div className="detail-context">
            <span>{kind.tagline}</span>
            <span className="dot" />
            <span>{fixtureContext(market, meta)}</span>
            {market.status === 0 && Number(market.bettingCloseTs) > 0 && (
              <>
                <span className="dot" />
                <span>Betting closes {closeTimeLabel(market)}</span>
              </>
            )}
          </div>
        </div>
        <LiveScore fixtureId={market.fixtureId} kickoffMs={meta?.startTime ?? undefined} />
      </div>

      {market.status === 1 && (
        <div className="settled-banner">
          <span>
            <span className="sb-check">✓ Verified.</span>{" "}
            <strong>{market.outcomes[market.winningOutcome ?? 0]?.label}</strong> won — accepted only
            after the TxLINE oracle proof was verified on-chain.
          </span>
          <Link to={`/market/${market.address}/proof`} className="btn btn-verify">
            View the proof →
          </Link>
        </div>
      )}

      <div className="detail-grid">
        {/* ---- one interactive outcome selector ---- */}
        <div className="panel">
          <h2 className="panel-title">Choose an outcome</h2>
          <p className="ticket-lead">
            Prices are live <strong>pool probabilities</strong> — they move as new bets arrive.
          </p>

          <div className="outcomes">
            {market.outcomes.map((o, i) => (
              <OutcomeTile
                key={i}
                label={o.label}
                prob={probs[i]}
                pool={o.pool}
                winner={market.winningOutcome === i}
                selected={selected === i}
                onClick={bettingOpen && !sample ? () => setSelected(i) : undefined}
              />
            ))}
          </div>
          <div className="pool-total">
            Total pool <strong>{fmtAmount(market.totalPool)} test USDC</strong>
          </div>

          <details className="tech" style={{ marginTop: 18 }}>
            <summary>
              <span>
                Technical market details
                <span className="tech-hint"> — fixture, stat keys, on-chain account</span>
              </span>
              <span className="chev">▾</span>
            </summary>
            <div className="tech-body">
              <div className="receipt-grid" style={{ marginTop: 16 }}>
                <div>
                  <span>TxLINE fixture</span>
                  <strong>{market.fixtureId}</strong>
                </div>
                <div>
                  <span>Stat keys</span>
                  <strong>[{market.statKeys.join(", ")}]</strong>
                </div>
                <div>
                  <span>Market account</span>
                  <strong style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <a href={explorerAddr(market.address)} target="_blank" rel="noreferrer">
                      {shortKey(market.address, 6)} ↗
                    </a>
                    <CopyButton value={market.address} label="address" />
                  </strong>
                </div>
              </div>
            </div>
          </details>
        </div>

        {/* ---- bet ticket ---- */}
        <div className="panel panel-sticky ticket">
          <h2 className="panel-title">Your bet</h2>

          {sample ? (
            <div className="ticket-closed">
              This is a demo market for exploring the flow. Connect to a live devnet market to place
              a real test-USDC bet.
            </div>
          ) : !bettingOpen ? (
            <div className="ticket-closed">
              Betting is closed
              {market.status === 0
                ? " — the betting window has passed for this market."
                : ` — this market is ${market.statusLabel.toLowerCase()}.`}
              {market.status === 1 && " See the verified proof receipt above."}
            </div>
          ) : (
            <>
              <div className="ticket-row">
                <span>Your pick</span>
                <strong>{selected != null ? market.outcomes[selected].label : "Pick an outcome"}</strong>
              </div>

              <label className="ticket-amount">
                <span>Stake</span>
                <div className="amount-wrap">
                  <input
                    type="number"
                    min="0"
                    step="1"
                    placeholder="0.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <span className="amount-unit">test USDC</span>
                </div>
              </label>
              <div className="quick-stakes">
                {QUICK_STAKES.map((v) => (
                  <button
                    key={v}
                    type="button"
                    className="quick-stake"
                    onClick={() => setAmount(String(v))}
                  >
                    {v}
                  </button>
                ))}
                <button
                  type="button"
                  className="quick-stake"
                  onClick={() => balance != null && setAmount(String(Math.floor(balance)))}
                  disabled={balance == null}
                >
                  Max
                </button>
              </div>
              {publicKey && (
                <div className="ticket-balance">
                  Balance: {balance == null ? "…" : balance.toLocaleString()} test USDC
                </div>
              )}

              <div className="ticket-payout">
                <span>Estimated return if it wins</span>
                <strong>{estPayout ? `${estPayout.toFixed(2)}` : "—"}</strong>
              </div>
              <p className="ticket-payout-note">
                Parimutuel: winners split the whole pool. This estimate changes as new bets arrive.
              </p>

              {connected ? (
                <button className="btn btn-primary btn-block" disabled={!canBet} onClick={onPlaceBet}>
                  {submitting
                    ? "Placing bet…"
                    : selected == null
                      ? "Pick an outcome first"
                      : "Place bet"}
                </button>
              ) : (
                <div className="ticket-connect">
                  <WalletMultiButton />
                  <span className="muted">Connect a devnet wallet to bet. No real funds.</span>
                </div>
              )}

              {confirmed && txSig && (
                <div className="bet-confirm">
                  <div className="bet-confirm-head">✓ Bet placed</div>
                  <div className="bet-confirm-row">
                    <span>Outcome</span>
                    <strong>{confirmed.label}</strong>
                  </div>
                  <div className="bet-confirm-row">
                    <span>Stake</span>
                    <strong>{confirmed.amount.toFixed(2)} test USDC</strong>
                  </div>
                  <div className="bet-confirm-row" style={{ marginTop: 6 }}>
                    <a href={explorerTx(txSig)} target="_blank" rel="noreferrer">
                      View transaction ↗
                    </a>
                    <Link to="/positions">My bets →</Link>
                  </div>
                </div>
              )}

              {betErr && (
                <div className="err-friendly">
                  {friendlyError(betErr)}
                  <details>
                    <summary>Technical details</summary>
                    <p className="err-tech">{betErr}</p>
                  </details>
                </div>
              )}
            </>
          )}

          <p className="ticket-note">
            Settlement is permissionless and proof-gated — no one can pay you out unless the TxLINE
            oracle confirms the outcome on-chain.
          </p>
        </div>
      </div>
    </section>
  );
}
