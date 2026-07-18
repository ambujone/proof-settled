/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Full URL of the TxLINE proxy when it is NOT same-origin (e.g. a hosted backend). */
  readonly VITE_TXLINE_PROXY_BASE?: string;
  /** When set (e.g. `/api/fn/txline`), TxLINE calls POST a `{route,...}` payload to this serverless function. */
  readonly VITE_TXLINE_FN_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
