import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import {
  PhantomWalletAdapter,
  SolflareWalletAdapter,
} from "@solana/wallet-adapter-wallets";

// ProofBook runs on Solana devnet.
export const DEVNET_ENDPOINT = "https://api.devnet.solana.com";

/**
 * Wraps the app in the Solana wallet-adapter providers. Modern Phantom/Solflare
 * are also auto-detected as Standard Wallets; these adapters are the explicit
 * fallback. This is one of the two hand-written Solana pieces (see app/README.md).
 */
export function SolanaProviders({ children }: { children: ReactNode }) {
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    []
  );

  return (
    <ConnectionProvider endpoint={DEVNET_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
