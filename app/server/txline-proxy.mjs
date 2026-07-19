#!/usr/bin/env node
//
// Portable, dependency-free TxLINE proxy for PRODUCTION hosting.
//
// The Vite dev server has its own in-process proxy (see ../vite.config.ts); this file
// is the deployable equivalent for when the app is hosted (GenMB Cloud Run sandbox,
// Cloud Run, Fly, Render, a Vercel/Netlify Node function, or plain Node). It keeps the
// TxLINE JWT + API token SERVER-SIDE so the browser only ever calls /api/txline/*.
//
// Env:
//   TXLINE_API_TOKEN  (required) long-lived API token from `npm run setup:auth`
//                     — the `apiToken` field of .txline-auth.json. Store as a SECRET.
//   TXLINE_JWT        (optional) initial guest JWT; auto-minted + refreshed otherwise.
//   TXLINE_API_BASE   (default https://txline-dev.txodds.com/api)
//   TXLINE_JWT_URL    (default https://txline-dev.txodds.com/auth/guest/start)
//   ALLOW_ORIGIN      (default *) CORS origin for the browser fetches.
//   PORT              (default 8787) when run as a standalone server.
//
// Routes (mounted under /api/txline):
//   GET /api/txline/snapshot/:fixtureId
//   GET /api/txline/historical/:fixtureId
//   GET /api/txline/stat-validation?fixtureId=&seq=&statKeys=1,2
//   GET /api/txline/fixtures?competitionId=&startEpochDay=   (competition + team names)
//
// Run standalone:   TXLINE_API_TOKEN=... node app/server/txline-proxy.mjs
// Embed in a route: import { handleTxline } from "./server/txline-proxy.mjs"

import http from "node:http";

const API_BASE = process.env.TXLINE_API_BASE || "https://txline-dev.txodds.com/api";
const JWT_URL = process.env.TXLINE_JWT_URL || "https://txline-dev.txodds.com/auth/guest/start";
const API_TOKEN = process.env.TXLINE_API_TOKEN || "";
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || "*";

let jwt = process.env.TXLINE_JWT || "";

async function refreshJwt() {
  const res = await fetch(JWT_URL, { method: "POST" });
  if (!res.ok) throw new Error(`guest jwt request failed: ${res.status}`);
  jwt = (await res.json()).token;
}

async function txlineGet(pathAndQuery) {
  if (!jwt) await refreshJwt();
  const url = `${API_BASE}${pathAndQuery}`;
  const headers = () => ({ Authorization: `Bearer ${jwt}`, "X-Api-Token": API_TOKEN });
  let res = await fetch(url, { headers: headers() });
  if (res.status === 401 || res.status === 403) {
    await refreshJwt(); // guest JWTs are short-lived; mint a fresh one and retry once
    res = await fetch(url, { headers: headers() });
  }
  return res;
}

function mapRoute(pathname, search) {
  let m;
  if ((m = pathname.match(/\/snapshot\/([^/]+)\/?$/))) return `/scores/snapshot/${m[1]}`;
  if ((m = pathname.match(/\/historical\/([^/]+)\/?$/))) return `/scores/historical/${m[1]}`;
  if (pathname.endsWith("/stat-validation")) return `/scores/stat-validation${search || ""}`;
  // Fixture identity (competition + team names): /fixtures?competitionId=&startEpochDay=
  if (pathname.endsWith("/fixtures")) return `/fixtures/snapshot${search || ""}`;
  return null;
}

/**
 * Framework-agnostic Node handler: (req, res) => Promise<void>.
 * Drop this into any Node HTTP server, Express route, or Cloud Run container.
 */
export async function handleTxline(req, res) {
  const send = (code, body) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Access-Control-Allow-Origin", ALLOW_ORIGIN);
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", ALLOW_ORIGIN);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.end();
  }
  if (!API_TOKEN) {
    return send(503, { error: "TXLINE_API_TOKEN not set on the server." });
  }

  const u = new URL(req.url || "/", "http://localhost");
  const path = u.pathname.replace(/^\/api\/txline/, ""); // tolerate the mount prefix
  const upstream = mapRoute(path, u.search);
  if (!upstream) return send(404, { error: `Unknown TxLINE route: ${u.pathname}` });

  try {
    const r = await txlineGet(upstream);
    const text = await r.text();
    res.statusCode = r.status;
    res.setHeader("Content-Type", r.headers.get("content-type") || "application/json");
    res.setHeader("Access-Control-Allow-Origin", ALLOW_ORIGIN);
    res.end(text);
  } catch (e) {
    send(502, { error: `TxLINE proxy error: ${e?.message || e}` });
  }
}

// Standalone server (GenMB Cloud Run sandbox / Cloud Run / local parity test).
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8787);
  http
    .createServer((req, res) => {
      if (req.url && req.url.startsWith("/api/txline")) return handleTxline(req, res);
      res.statusCode = 404;
      res.end("not found");
    })
    .listen(port, () => console.log(`[txline-proxy] listening on :${port} (mount /api/txline)`));
}
