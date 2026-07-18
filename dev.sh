#!/usr/bin/env bash
#
# ProofBook dev launcher.
#
# One command to run the frontend: puts the Rust/Solana/Anchor toolchain on PATH,
# sets the devnet env, ensures TxLINE auth + deps, refreshes the IDL, and starts the
# Vite dev server (which also serves the token-holding TxLINE proxy).
#
#   ./dev.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

log() { printf '\033[35m[dev]\033[0m %s\n' "$*"; }

# --- toolchain on PATH (installed to non-default locations; see DEPLOY.md) ---
if [ -f "$HOME/.cargo/env" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

# --- devnet env for the setup/keeper scripts ---
export ANCHOR_PROVIDER_URL="${ANCHOR_PROVIDER_URL:-https://api.devnet.solana.com}"
export ANCHOR_WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
export TOKEN_MINT_ADDRESS="${TOKEN_MINT_ADDRESS:-4Zao8ocPhmMgq7PdsYWyxvqySMGx7xb9cMftPMkEokRG}"

# --- root JS deps (needed for setup:auth) ---
if [ ! -d node_modules ]; then
  log "installing root deps…"
  npm install
fi

# --- TxLINE auth: guest JWT -> on-chain subscribe -> activate (cached in .txline-auth.json) ---
if [ ! -f .txline-auth.json ]; then
  log ".txline-auth.json missing — running setup:auth…"
  npm run setup:auth
else
  log "TxLINE auth present."
fi

# --- keep the app's IDL in sync with the built program ---
if [ -f target/idl/proofbook.json ]; then
  cp -f target/idl/proofbook.json app/src/solana/proofbook.json
  log "synced app IDL from target/idl/proofbook.json"
fi

# --- app deps ---
if [ ! -d app/node_modules ]; then
  log "installing app deps…"
  (cd app && npm install)
fi

# --- run the frontend (Vite dev server + TxLINE proxy) ---
log "starting ProofBook app -> http://localhost:5173"
cd app
exec npm run dev
