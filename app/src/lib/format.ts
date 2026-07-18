// Markets in the demo use a 6-decimal USDC-style mint.
export const USDC_DECIMALS = 6;

export function fmtAmount(raw: string | number, decimals = USDC_DECIMALS): string {
  const n = typeof raw === "string" ? Number(raw) : raw;
  return (n / 10 ** decimals).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function toUi(raw: string | number, decimals = USDC_DECIMALS): number {
  const n = typeof raw === "string" ? Number(raw) : raw;
  return n / 10 ** decimals;
}

export function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

export function shortKey(k: string, n = 4): string {
  return k.length <= n * 2 ? k : `${k.slice(0, n)}…${k.slice(-n)}`;
}

export function explorerTx(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

export function explorerAddr(a: string): string {
  return `https://explorer.solana.com/address/${a}?cluster=devnet`;
}

export function fmtTs(unix: number): string {
  if (!unix) return "—";
  return new Date(unix * 1000).toLocaleString();
}

/** A 32-byte hash node (number[] or base64/hex) rendered as a short hex string. */
export function hashHex(node: unknown): string {
  let bytes: number[] = [];
  if (Array.isArray(node)) {
    bytes = node as number[];
  } else if (typeof node === "string") {
    // hex or base64 - best-effort
    if (/^[0-9a-fA-F]+$/.test(node) && node.length % 2 === 0) {
      return node.toLowerCase();
    }
    try {
      bytes = Array.from(atob(node), (c) => c.charCodeAt(0));
    } catch {
      return node;
    }
  }
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}
