import { useState } from "react";
import { NavLink } from "react-router-dom";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";

export function Nav() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <header className="nav">
      <NavLink to="/" className="brand" onClick={close}>
        <span className="brand-mark">◈</span>
        <span>ProofBook</span>
      </NavLink>

      <nav className={`nav-links ${open ? "open" : ""}`}>
        <NavLink to="/" end onClick={close}>
          Markets
        </NavLink>
        <NavLink to="/positions" onClick={close}>
          My Bets
        </NavLink>
        <NavLink to="/about" onClick={close}>
          How it works
        </NavLink>
      </nav>

      <div className="nav-right">
        <span className="net-pill" title="Solana devnet — test funds only, no real money">
          devnet<span className="net-text-long"> · test funds</span>
        </span>
        <WalletMultiButton />
      </div>

      <button
        type="button"
        className="nav-toggle"
        aria-label="Toggle menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "✕" : "☰"}
      </button>
    </header>
  );
}
