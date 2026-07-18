import { useMemo } from "react";
import { useConnection, useAnchorWallet } from "@solana/wallet-adapter-react";
import * as anchor from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { getProgram, type WalletLike } from "./proofbook-client";

// A no-op wallet lets us build a read-only Anchor program before a wallet connects.
// It never signs anything; only account reads (.fetch/.all) use it.
function readonlyWallet(): WalletLike {
  const kp = Keypair.generate();
  return {
    publicKey: kp.publicKey,
    signTransaction: async (tx: any) => tx,
    signAllTransactions: async (txs: any[]) => txs,
  };
}

/** Program usable for reads (and for writes once a wallet is connected). */
export function useReadProgram(): anchor.Program {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  return useMemo(() => {
    const w: WalletLike = wallet ? (wallet as unknown as WalletLike) : readonlyWallet();
    return getProgram(connection, w);
  }, [connection, wallet]);
}

/** Program bound to the connected wallet, or null if no wallet is connected. */
export function useWriteProgram(): anchor.Program | null {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  return useMemo(() => {
    if (!wallet) return null;
    return getProgram(connection, wallet as unknown as WalletLike);
  }, [connection, wallet]);
}
