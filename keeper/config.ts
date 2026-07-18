import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

// ---- TxLINE devnet endpoints -------------------------------------------------
export const API_BASE_URL =
  process.env.TXLINE_API_BASE || "https://txline-dev.txodds.com/api";
export const JWT_URL =
  process.env.TXLINE_JWT_URL || "https://txline-dev.txodds.com/auth/guest/start";

// ---- Solana / oracle addresses (devnet) -------------------------------------
export const SOLANA_RPC =
  process.env.ANCHOR_PROVIDER_URL || "https://api.devnet.solana.com";

// TxLINE `txoracle` program we CPI into. Devnet value.
export const TXORACLE_PROGRAM_ID = new PublicKey(
  "6pW64gN1s2uqjHkn1unFeEjAwJkPGHoppGvS715wyP2J"
);

// TxLINE subscription token (Token-2022) used by the free-tier `subscribe` call.
export const TXL_MINT = new PublicKey(
  process.env.TOKEN_MINT_ADDRESS || "4Zao8ocPhmMgq7PdsYWyxvqySMGx7xb9cMftPMkEokRG"
);

// Free World Cup tier: service level 1, 4 weeks, no explicit leagues.
export const FREE_SERVICE_LEVEL_ID = 1;
export const FREE_WEEKS = 4;
export const FREE_LEAGUES: number[] = [];

// Where we cache the guest JWT + long-lived API token after activation.
export const AUTH_CACHE_PATH =
  process.env.TXLINE_AUTH_CACHE || path.resolve(__dirname, "../.txline-auth.json");

// Where fetch-proof.ts writes proof snapshots the e2e/keeper can replay.
export const PROOFS_DIR = path.resolve(__dirname, "../proofs");

export type AuthCache = { jwt: string; apiToken: string };

export function loadAuthCache(): AuthCache | null {
  try {
    return JSON.parse(fs.readFileSync(AUTH_CACHE_PATH, "utf8"));
  } catch {
    return null;
  }
}

export function saveAuthCache(cache: AuthCache): void {
  fs.writeFileSync(AUTH_CACHE_PATH, JSON.stringify(cache, null, 2));
}
