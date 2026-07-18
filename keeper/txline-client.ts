import * as anchor from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import axios from "axios";
import nacl from "tweetnacl";
import * as fs from "fs";
import * as path from "path";
import {
  API_BASE_URL,
  JWT_URL,
  TXL_MINT,
  FREE_SERVICE_LEVEL_ID,
  FREE_WEEKS,
  FREE_LEAGUES,
  AuthCache,
  loadAuthCache,
  saveAuthCache,
} from "./config";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function loadTxoracleIdl(): anchor.Idl {
  const p = path.resolve(__dirname, "../idl/txoracle.json");
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function loadTxoracleProgram(provider: anchor.AnchorProvider): anchor.Program {
  return new anchor.Program(loadTxoracleIdl() as anchor.Idl, provider);
}

/** Authenticated TxLINE REST client. Handles guest-JWT refresh transparently. */
export class TxlineClient {
  jwt: string;
  apiToken: string;

  constructor(cache?: AuthCache) {
    const c = cache || loadAuthCache();
    this.jwt = c?.jwt || "";
    this.apiToken = c?.apiToken || "";
  }

  static async newGuestJwt(): Promise<string> {
    const res = await axios.post(JWT_URL);
    return res.data.token;
  }

  async ensureJwt(): Promise<string> {
    if (!this.jwt) this.jwt = await TxlineClient.newGuestJwt();
    return this.jwt;
  }

  private headers() {
    return { Authorization: `Bearer ${this.jwt}`, "X-Api-Token": this.apiToken };
  }

  /** GET with one automatic JWT refresh on 401/403. */
  async get(pathAndQuery: string): Promise<any> {
    await this.ensureJwt();
    const url = `${API_BASE_URL}${pathAndQuery}`;
    try {
      const res = await axios.get(url, { headers: this.headers() });
      return res.data;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 401 || status === 403) {
        this.jwt = await TxlineClient.newGuestJwt();
        const res = await axios.get(url, { headers: this.headers() });
        return res.data;
      }
      throw err;
    }
  }

  getStatValidation(fixtureId: number, seq: number, statKeys: number[]): Promise<any> {
    return this.get(
      `/scores/stat-validation?fixtureId=${fixtureId}&seq=${seq}&statKeys=${statKeys.join(",")}`
    );
  }

  getSnapshot(fixtureId: number, asOf?: number): Promise<any> {
    return this.get(`/scores/snapshot/${fixtureId}${asOf ? `?asOf=${asOf}` : ""}`);
  }

  getHistorical(fixtureId: number): Promise<any> {
    return this.get(`/scores/historical/${fixtureId}`);
  }
}

/**
 * Free-tier subscribe + activate. Idempotent: if a cached apiToken exists it is reused
 * (re-subscribing an active subscription errors). Returns the auth cache.
 */
export async function subscribeAndActivate(
  connection: Connection,
  wallet: Keypair,
  opts: { force?: boolean } = {}
): Promise<AuthCache> {
  const cached = loadAuthCache();
  if (cached?.apiToken && !opts.force) {
    console.log("[txline] Using cached API token; skipping on-chain subscribe.");
    return cached;
  }

  const provider = new anchor.AnchorProvider(
    connection,
    new anchor.Wallet(wallet),
    anchor.AnchorProvider.defaultOptions()
  );
  const program = loadTxoracleProgram(provider);

  const jwt = await TxlineClient.newGuestJwt();

  // Ensure the user's Token-2022 ATA for the TxL mint exists.
  const userAta = getAssociatedTokenAddressSync(
    TXL_MINT,
    wallet.publicKey,
    false,
    TOKEN_2022_PROGRAM_ID
  );
  if (!(await connection.getAccountInfo(userAta))) {
    console.log("[txline] Creating user Token-2022 ATA...");
    const tx = new Transaction().add(
      createAssociatedTokenAccountInstruction(
        wallet.publicKey,
        userAta,
        wallet.publicKey,
        TXL_MINT,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      )
    );
    await anchor.web3.sendAndConfirmTransaction(connection, tx, [wallet], {
      commitment: "confirmed",
    });
    await delay(3000);
  }

  const [pricingMatrixPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("pricing_matrix")],
    program.programId
  );
  const [tokenTreasuryPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("token_treasury_v2")],
    program.programId
  );
  const tokenTreasuryVault = getAssociatedTokenAddressSync(
    TXL_MINT,
    tokenTreasuryPda,
    true,
    TOKEN_2022_PROGRAM_ID
  );

  console.log(
    `[txline] Subscribing on-chain (level ${FREE_SERVICE_LEVEL_ID}, ${FREE_WEEKS} weeks)...`
  );
  const tx = await program.methods
    .subscribe(FREE_SERVICE_LEVEL_ID, FREE_WEEKS)
    .accounts({
      user: wallet.publicKey,
      pricingMatrix: pricingMatrixPda,
      tokenMint: TXL_MINT,
      userTokenAccount: userAta,
      tokenTreasuryVault,
      tokenTreasuryPda,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .transaction();

  const latest = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = latest.blockhash;
  tx.feePayer = wallet.publicKey;
  tx.sign(wallet);
  const txSig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(
    { signature: txSig, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight },
    "confirmed"
  );
  console.log(`[txline] Subscribe tx confirmed: ${txSig}`);

  // Activation: sign `${txSig}:${leagues}:${jwt}` (free bundle -> `${txSig}::${jwt}`).
  const message = `${txSig}:${FREE_LEAGUES.join(",")}:${jwt}`;
  const signatureBase64 = Buffer.from(
    nacl.sign.detached(new TextEncoder().encode(message), wallet.secretKey)
  ).toString("base64");

  const activation = await axios.post(
    `${API_BASE_URL}/token/activate`,
    { txSig, walletSignature: signatureBase64, leagues: FREE_LEAGUES },
    { headers: { Authorization: `Bearer ${jwt}` } }
  );
  const apiToken = activation.data.token || activation.data;

  const cache: AuthCache = { jwt, apiToken };
  saveAuthCache(cache);
  console.log("[txline] Activated. API token cached.");
  return cache;
}
