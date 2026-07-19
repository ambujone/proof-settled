import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

// TxLINE devnet endpoints (mirror keeper/config.ts).
const API_BASE_URL = "https://txline-dev.txodds.com/api";
const JWT_URL = "https://txline-dev.txodds.com/auth/guest/start";
const AUTH_CACHE = fileURLToPath(new URL("../.txline-auth.json", import.meta.url));

/**
 * Dev-only TxLINE proxy. Holds the JWT + API token server-side (from
 * `npm run setup:auth`, cached in ../.txline-auth.json) so the browser never
 * sees the credentials; it only calls our own /api/txline/* routes.
 *
 * For a hosted deployment, port this same logic into a serverless function.
 */
function txlineProxy() {
  let jwt = "";
  let apiToken = "";
  function loadAuth() {
    try {
      const c = JSON.parse(readFileSync(AUTH_CACHE, "utf8"));
      jwt = c.jwt || jwt;
      apiToken = c.apiToken || apiToken;
    } catch {
      /* not set up yet */
    }
  }
  async function refreshJwt() {
    const res = await fetch(JWT_URL, { method: "POST" });
    const data: any = await res.json();
    jwt = data.token;
  }
  async function txlineGet(pathAndQuery: string): Promise<Response> {
    const url = `${API_BASE_URL}${pathAndQuery}`;
    const headers = () => ({ Authorization: `Bearer ${jwt}`, "X-Api-Token": apiToken });
    let res = await fetch(url, { headers: headers() });
    if (res.status === 401 || res.status === 403) {
      await refreshJwt();
      res = await fetch(url, { headers: headers() });
    }
    return res;
  }

  return {
    name: "txline-proxy",
    configureServer(server: any) {
      loadAuth();
      server.middlewares.use(
        "/api/txline",
        async (req: IncomingMessage, res: ServerResponse) => {
          if (!jwt || !apiToken) loadAuth();
          const send = (code: number, body: any) => {
            res.statusCode = code;
            res.setHeader("Content-Type", "application/json");
            res.end(typeof body === "string" ? body : JSON.stringify(body));
          };
          if (!apiToken) {
            return send(503, {
              error: "TxLINE not configured. Run `npm run setup:auth` in the repo root first.",
            });
          }
          try {
            // req.url here is relative to the /api/txline mount, e.g. "/snapshot/123".
            const rel = (req.url || "/").replace(/^\/+/, "/");
            let upstream: string | null = null;
            let m: RegExpMatchArray | null;
            if ((m = rel.match(/^\/snapshot\/([^/?]+)/))) {
              upstream = `/scores/snapshot/${m[1]}`;
            } else if ((m = rel.match(/^\/historical\/([^/?]+)/))) {
              upstream = `/scores/historical/${m[1]}`;
            } else if (rel.startsWith("/stat-validation")) {
              const q = rel.includes("?") ? rel.slice(rel.indexOf("?")) : "";
              upstream = `/scores/stat-validation${q}`;
            } else if (rel.startsWith("/fixtures")) {
              const q = rel.includes("?") ? rel.slice(rel.indexOf("?")) : "";
              upstream = `/fixtures/snapshot${q}`;
            }
            if (!upstream) return send(404, { error: `Unknown TxLINE route: ${rel}` });
            const r = await txlineGet(upstream);
            const text = await r.text();
            res.statusCode = r.status;
            res.setHeader("Content-Type", r.headers.get("content-type") || "application/json");
            res.end(text);
          } catch (e: any) {
            send(502, { error: `TxLINE proxy error: ${e?.message || e}` });
          }
        }
      );
    },
  };
}

export default defineConfig({
  // Relative asset URLs so the built bundle can be hosted verbatim as a static
  // site served from the domain root (any static / CDN host).
  base: "./",
  plugins: [react(), txlineProxy()],
  define: {
    global: "globalThis",
  },
  optimizeDeps: {
    include: ["buffer", "bn.js"],
    esbuildOptions: { target: "es2020" },
  },
  build: {
    target: "es2020",
    // Some static hosts cap each text asset at ~900KB. The whole vendor tree
    // bundles to ~785KB, which fits in a single sub-cap chunk - and one chunk
    // avoids the cross-chunk circular-dependency (TDZ) hazard that per-library
    // splitting introduced.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) return "vendor";
          return undefined;
        },
      },
    },
  },
});
