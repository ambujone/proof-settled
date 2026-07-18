import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useReadProgram } from "../solana/useProgram";
import { fetchMarket, fetchMarkets, type MarketView } from "../solana/proofbook-client";
import { MOCK_MARKETS } from "./mockMarkets";
import { isDemoVisibleMarket } from "./marketFilter";

/** Load one market by address. Falls back to a sample market if the address is one. */
export function useMarket(address?: string) {
  const program = useReadProgram();
  const [market, setMarket] = useState<MarketView | null>(null);
  const [sample, setSample] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!address) return;
    setLoading(true);
    setError(null);
    const mock = MOCK_MARKETS.find((m) => m.address === address);
    if (mock) {
      setMarket(mock);
      setSample(true);
      setLoading(false);
      return;
    }
    try {
      const m = await fetchMarket(program, new PublicKey(address));
      setMarket(m);
      setSample(false);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [program, address]);

  useEffect(() => {
    load();
  }, [load]);

  return { market, sample, loading, error, reload: load };
}

/** Load every on-chain market (or the sample set when none exist). */
export function useAllMarkets() {
  const program = useReadProgram();
  const [markets, setMarkets] = useState<MarketView[] | null>(null);
  const [sample, setSample] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // Same demo visibility filter as the Markets grid so Positions doesn't
      // scan leftover test/duplicate markets.
      const real = (await fetchMarkets(program)).filter(isDemoVisibleMarket);
      if (real.length) {
        setMarkets(real);
        setSample(false);
      } else {
        setMarkets(MOCK_MARKETS);
        setSample(true);
      }
    } catch (e: any) {
      setError(e?.message || String(e));
      setMarkets(MOCK_MARKETS);
      setSample(true);
    } finally {
      setLoading(false);
    }
  }, [program]);

  useEffect(() => {
    load();
  }, [load]);

  return { markets, sample, loading, error, reload: load };
}
