import { Routes, Route } from "react-router-dom";
import { Nav } from "./components/Nav";
import { Markets } from "./pages/Markets";
import { MarketDetail } from "./pages/MarketDetail";
import { ProofInspector } from "./pages/ProofInspector";
import { Positions } from "./pages/Positions";
import { About } from "./pages/About";

export function App() {
  return (
    <div className="app">
      <Nav />
      <main className="container">
        <Routes>
          <Route path="/" element={<Markets />} />
          <Route path="/market/:address" element={<MarketDetail />} />
          <Route path="/market/:address/proof" element={<ProofInspector />} />
          <Route path="/positions" element={<Positions />} />
          <Route path="/about" element={<About />} />
        </Routes>
      </main>
      <footer className="footer">
        <span>
          ProofBook &middot; devnet &middot; every market settled trustlessly on-chain by{" "}
          <a href="https://txodds.com" target="_blank" rel="noreferrer">
            TxLINE
          </a>{" "}
          Merkle proofs
        </span>
      </footer>
    </div>
  );
}
