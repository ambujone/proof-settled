import "./polyfills";

import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { SolanaProviders } from "./solana/SolanaProviders";
import { App } from "./App";
import "./styles.css";
import "@solana/wallet-adapter-react-ui/styles.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SolanaProviders>
      <HashRouter>
        <App />
      </HashRouter>
    </SolanaProviders>
  </React.StrictMode>
);
