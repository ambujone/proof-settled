import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useReadProgram } from "../solana/useProgram";
import { fetchMarkets, type MarketView } from "../solana/proofbook-client";
import { MarketCard } from "../components/MarketCard";
import { MOCK_MARKETS } from "../lib/mockMarkets";
import { curateMarkets } from "../lib/marketFilter";

type Filter = "all" | "open" | "settled";

const SAMPLE_SETTLED = MOCK_MARKETS.find((m) => m.status === 1)?.address;

function scrollToMarkets() {
  document.getElementById("markets")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function Markets() {
  const program = useReadProgram();
  const [markets, setMarkets] = useState<MarketView[] | null>(null);
  const [sample, setSample] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // Curate the grid: hide internal test markets (fraud-check, reorder-check,
        // empty voided) AND de-duplicate leftover devnet copies so it reads cleanly
        // (one Open card per kind + one Settled receipt) — see curateMarkets.
        const real = curateMarkets(await fetchMarkets(program));
        if (!alive) return;
        if (real.length) {
          setMarkets(real);
          setSample(false);
        } else {
          setMarkets(MOCK_MARKETS);
          setSample(true);
        }
      } catch (e: any) {
        if (!alive) return;
        setErr(e?.message || String(e));
        setMarkets(MOCK_MARKETS);
        setSample(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [program]);

  const all = markets || [];
  const openMarkets = all.filter((m) => m.status === 0);
  const settledMarkets = all.filter((m) => m.status === 1);

  const list = all.filter((m) =>
    filter === "all" ? true : filter === "open" ? m.status === 0 : m.status === 1
  );

  // "Inspect a verified settlement" → a real settled market if one exists,
  // else the durable sample receipt (fixture 17926686, a real committed proof).
  const settledForCta = settledMarkets[0]?.address ?? SAMPLE_SETTLED;

  const FILTERS: { key: Filter; label: string; count: number }[] = [
    { key: "all", label: "All", count: all.length },
    { key: "open", label: "Open for betting", count: openMarkets.length },
    { key: "settled", label: "Verified", count: settledMarkets.length },
  ];

  const renderGrid = (items: MarketView[]) => (
    <div className="grid">
      {items.map((m) => (
        <MarketCard key={m.address} market={m} sample={sample} />
      ))}
    </div>
  );

  return (
    <section>
      {/* ---- hero: lead with the user benefit ---- */}
      <div className="hero">
        <div className="hero-eyebrow">◈ Proof-settled · Solana devnet</div>
        <h1 className="hero-title">
          Prediction markets that <span className="accent">prove the result</span>.
        </h1>
        <p className="hero-sub">
          Back a World Cup outcome with test USDC. When the match ends, Solana verifies TxLINE’s
          cryptographic result proof <strong>on-chain</strong> before any payout is unlocked. No
          trusted oracle, no admin, no off-chain settlement.
        </p>
        <div className="hero-ctas">
          <button className="btn btn-primary btn-lg" onClick={scrollToMarkets} type="button">
            Explore markets
          </button>
          {settledForCta && (
            <Link className="btn btn-verify btn-lg" to={`/market/${settledForCta}/proof`}>
              Inspect a verified settlement →
            </Link>
          )}
        </div>
        <div className="hero-meta">
          <span>Devnet demo</span>
          <span>Test funds only</span>
          <span>No wallet needed to explore</span>
        </div>
      </div>

      {/* ---- how settlement works ---- */}
      <div className="flow">
        <div className="flow-step">
          <div className="flow-num">1</div>
          <h3>Back an outcome</h3>
          <p>Players stake test USDC on a match outcome. Funds are escrowed on-chain.</p>
        </div>
        <div className="flow-step">
          <div className="flow-num">2</div>
          <h3>TxLINE proves the result</h3>
          <p>At full time, TxLINE publishes a Merkle proof of the official match stats.</p>
        </div>
        <div className="flow-step">
          <div className="flow-num">3</div>
          <h3>Solana verifies &amp; unlocks</h3>
          <p>The program re-verifies that proof on-chain, then unlocks winners’ claims.</p>
        </div>
      </div>

      {/* ---- markets ---- */}
      <div id="markets">
        <div className="page-head">
          <div>
            <h1>Markets</h1>
            <p className="sub">
              Every market is settled on-chain by a TxLINE Merkle proof — no relayer, no admin.
            </p>
          </div>
          <div className="filters">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`chip ${filter === f.key ? "chip-on" : ""}`}
                onClick={() => setFilter(f.key)}
                type="button"
              >
                {f.label}
                <span className="chip-count">{f.count}</span>
              </button>
            ))}
          </div>
        </div>

        {sample && (
          <div className="banner">
            Demo data is being shown while live devnet markets are unavailable. The settled market
            still renders a <strong>real</strong> TxLINE Merkle proof.
          </div>
        )}
        {err && (
          <div className="banner banner-warn">
            Couldn’t reach the on-chain markets right now — showing demo data instead.
          </div>
        )}

        {markets === null ? (
          <div className="loading">Loading markets…</div>
        ) : list.length === 0 ? (
          <div className="empty">No markets in this view.</div>
        ) : filter === "all" ? (
          <>
            {openMarkets.length > 0 && (
              <div className="section-block">
                <div className="section-head">
                  <span className="section-title">Open for betting</span>
                  <span className="section-note">Pick an outcome before the window closes</span>
                </div>
                {renderGrid(openMarkets)}
              </div>
            )}
            {settledMarkets.length > 0 && (
              <div className="section-block">
                <div className="section-head">
                  <span className="section-title">Recently verified</span>
                  <span className="section-note">Settled on-chain by a TxLINE proof</span>
                </div>
                {renderGrid(settledMarkets)}
              </div>
            )}
          </>
        ) : (
          renderGrid(list)
        )}
      </div>
    </section>
  );
}
