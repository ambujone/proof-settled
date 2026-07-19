import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useAllMarkets } from "../lib/useMarketData";
import { useReadProgram, useWriteProgram } from "../solana/useProgram";
import { claim, type MarketView } from "../solana/proofbook-client";
import { StatusPill } from "../components/StatusPill";
import { marketKind } from "../lib/marketDisplay";
import { fmtAmount, explorerTx } from "../lib/format";

type Row = {
  market: MarketView;
  outcomeIndex: number;
  amount: string;
  claimed: boolean;
};

export function Positions() {
  const { connected, publicKey } = useWallet();
  const { markets, sample } = useAllMarkets();
  const readProgram = useReadProgram();
  const writeProgram = useWriteProgram();

  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ key: string; text: string; tx?: string; err?: boolean } | null>(
    null
  );

  const load = useCallback(async () => {
    if (!publicKey || !markets) {
      setRows(null);
      return;
    }
    try {
      // One getProgramAccounts call for THIS wallet's positions — `better` sits at
      // offset 8 (discriminator) + 32 (market) = 40. This replaces a per-market ×
      // per-outcome scan that hammered the public devnet RPC and could 429 the
      // real position to null (hanging on "Loading" or dropping the winning row).
      const positions = await (readProgram.account as any).betPosition.all([
        { memcmp: { offset: 40, bytes: publicKey.toBase58() } },
      ]);
      const byAddr = new Map(markets.filter((m) => !sample).map((m) => [m.address, m]));
      const found: Row[] = [];
      for (const p of positions) {
        const m = byAddr.get(p.account.market.toBase58());
        if (m && Number(p.account.amount) > 0) {
          found.push({
            market: m,
            outcomeIndex: p.account.outcomeIndex,
            amount: p.account.amount.toString(),
            claimed: p.account.claimed,
          });
        }
      }
      setRows(found);
    } catch {
      setRows([]);
    }
  }, [publicKey, markets, sample, readProgram]);

  useEffect(() => {
    load();
  }, [load]);

  async function onClaim(row: Row) {
    if (!writeProgram) return;
    const key = `${row.market.address}-${row.outcomeIndex}`;
    setBusy(key);
    setMsg(null);
    try {
      const sig = await claim(writeProgram, row.market, row.outcomeIndex);
      setMsg({ key, text: "Claimed ✓", tx: sig });
      await load();
    } catch (e: any) {
      setMsg({ key, text: e?.message || String(e), err: true });
    } finally {
      setBusy(null);
    }
  }

  if (!connected) {
    return (
      <section>
        <h1>My Bets</h1>
        <div className="empty-connect">
          <p className="muted">Connect a devnet wallet to see your bets and claim winnings.</p>
          <WalletMultiButton />
        </div>
      </section>
    );
  }

  return (
    <section>
      <h1>My Bets</h1>
      {sample && (
        <div className="banner">
          Bets are only tracked for live on-chain markets. Place a bet on a live market first — this
          demo dataset has no positions.
        </div>
      )}

      {rows === null ? (
        <div className="loading">Loading your bets…</div>
      ) : rows.length === 0 ? (
        <div className="empty">No bets yet. Back an outcome from a market page.</div>
      ) : (
        <div className="positions">
          {rows.map((row) => {
            const m = row.market;
            const key = `${m.address}-${row.outcomeIndex}`;
            const isWinner = m.status === 1 && m.winningOutcome === row.outcomeIndex;
            const isVoided = m.status === 2;
            const claimable = !row.claimed && (isWinner || isVoided);
            const lost = m.status === 1 && !isWinner;
            return (
              <div className="position" key={key}>
                <div className="position-main">
                  <div className="position-head">
                    <StatusPill status={m.statusLabel} />
                    <Link to={`/market/${m.address}`} className="position-title">
                      {marketKind(m).name}
                    </Link>
                  </div>
                  <div className="position-detail">
                    <span>
                      on <strong>{m.outcomes[row.outcomeIndex]?.label}</strong>
                    </span>
                    <span>{fmtAmount(row.amount)} test USDC staked</span>
                    {row.claimed && <span className="tag">claimed</span>}
                    {lost && <span className="tag tag-lost">lost</span>}
                    {isWinner && !row.claimed && <span className="tag tag-win">won</span>}
                  </div>
                  {msg?.key === key && (
                    <div className={msg.err ? "ticket-err" : "ticket-ok"}>
                      {msg.text}{" "}
                      {msg.tx && (
                        <a href={explorerTx(msg.tx)} target="_blank" rel="noreferrer">
                          view tx ↗
                        </a>
                      )}
                    </div>
                  )}
                </div>
                <div className="position-action">
                  {claimable ? (
                    <button
                      className="btn btn-primary"
                      disabled={busy === key}
                      onClick={() => onClaim(row)}
                    >
                      {busy === key ? "Claiming…" : isVoided ? "Claim refund" : "Claim winnings"}
                    </button>
                  ) : m.status === 0 ? (
                    <span className="muted">open</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
