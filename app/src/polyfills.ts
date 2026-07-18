// Browser polyfills required by @solana/web3.js + @coral-xyz/anchor.
// Imported first in main.tsx so these globals exist before web3.js is evaluated.
import { Buffer } from "buffer";

const g = globalThis as any;
g.Buffer = g.Buffer || Buffer;
g.global = g.global || globalThis;
if (!g.process) g.process = { env: {} };
