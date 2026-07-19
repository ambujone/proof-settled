import { useEffect, useState } from "react";
import { getSnapshot, summarizeFixture, type FixtureSummary } from "../lib/txline";

/** Polls the TxLINE proxy for the fixture's live/final score. */
export function LiveScore({ fixtureId, kickoffMs }: { fixtureId: string; kickoffMs?: number }) {
  const [sum, setSum] = useState<FixtureSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval>;
    const tick = async () => {
      try {
        const recs = await getSnapshot(fixtureId);
        if (!alive) return;
        setSum(summarizeFixture(recs));
        setErr(null);
      } catch (e: any) {
        if (!alive) return;
        setErr(e?.message || String(e));
      }
    };
    tick();
    timer = setInterval(tick, 8000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [fixtureId]);

  // Before kickoff, show the scheduled kickoff time rather than a misleading
  // "0 : 0 · Live" (a scheduled fixture reports no goals and no clock). Once the
  // match has started (or is final) we fall through to the real score.
  const notStarted = kickoffMs != null && Date.now() < kickoffMs && !sum?.isFinal;
  if (notStarted) {
    const label = new Date(kickoffMs as number).toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    return (
      <div className="score score-upcoming">
        <div className="score-state upcoming">Kicks off {label}</div>
      </div>
    );
  }

  if (err) {
    // Offline fallback for the finalised sample fixture: show its known final score
    // instead of an error, so the demo stays coherent when the feed is unavailable.
    if (fixtureId === "17926686") {
      return (
        <div className="score">
          <div className="score-nums">
            <span>1</span>
            <span className="score-sep">:</span>
            <span>1</span>
          </div>
          <div className="score-state final">Full time</div>
        </div>
      );
    }
    return <div className="score score-err">score feed unavailable ({err})</div>;
  }
  if (!sum) {
    return <div className="score score-loading">connecting to score feed…</div>;
  }

  const mins = sum.clockSeconds != null ? Math.floor(sum.clockSeconds / 60) : null;
  return (
    <div className="score">
      <div className="score-nums">
        <span>{sum.homeGoals}</span>
        <span className="score-sep">:</span>
        <span>{sum.awayGoals}</span>
      </div>
      <div className={`score-state ${sum.isFinal ? "final" : "live"}`}>
        {sum.isFinal ? "Full time" : mins != null ? `${mins}'` : "Live"}
      </div>
    </div>
  );
}
