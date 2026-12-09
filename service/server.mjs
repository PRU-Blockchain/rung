// A long-lived Node server around `handle` (src/handle.ts), for local use and for a host that keeps
// a process running. Run with tsx: `node --import tsx server.mjs` (npm run start / npm run dev:devnet).
//
// Env (see README.md for the full list):
//   HOST, PORT            where to listen; default 127.0.0.1:5190
//   NETWORK, RPC_URL      devnet (default; the public devnet RPC by default) or mainnet (RPC_URL required)
//   RELAYER_KEYPAIR       path of the relayer keypair file, or
//   RELAYER_SECRET_KEY    the secret key as a JSON array (hosts without files), or
//   RELAYER_EPHEMERAL=1   a throwaway in-memory relayer (no SOL; for local tests)
//   COINGECKO_API_KEY     optional; the ladder's history
//   STATIC_DIR            optional; GET requests outside /api/ are served from this directory
// Before listening it checks the RPC's genesis hash (exits unless it is the chosen network's) and
// prints the relayer's address and balance. It never prints the RPC URL or a key. Once
// listening, it closes the relayer's expired reference records every 2 minutes.

import http from "node:http";

import { closeRecordsNow, memoryState, startAutoClose } from "./src/index.ts";
import { nodeListener, prepareServer } from "./src/node.ts";

const fail = (message) => {
  console.error(`rung-service: ${message}`);
  process.exit(1);
};

const host = (process.env.HOST || "127.0.0.1").trim();
const portText = (process.env.PORT || "5190").trim();
if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) fail("PORT must be a port number");
const port = Number(portText);
const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";

// On a loopback address only the loopback names are accepted as Host (a page on another site
// resolved to 127.0.0.1 cannot reach this server: DNS rebinding). Elsewhere: ALLOWED_HOSTS if set.
const vars = { ...process.env };
if (!vars.ALLOWED_HOSTS && loopback) vars.ALLOWED_HOSTS = `127.0.0.1:${port},localhost:${port}`;

const log = (line) => console.log(line);
let prepared;
try {
  prepared = await prepareServer({ vars, deps: { state: memoryState(), log } });
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
const { env } = prepared;
const listener = nodeListener(env, { staticDir: process.env.STATIC_DIR || undefined });
const server = http.createServer((req, res) => {
  listener(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end('{"error":"internal error"}');
  });
});
server.on("error", (e) => fail(`could not listen on ${host}:${port} (${e.code ?? "error"})`));
let stopAutoClose = () => {};
server.listen(port, host, () => {
  console.log(`rung-service (${env.network === "mainnet" ? "MAINNET, REAL SOL" : "devnet"}) on http://${host.includes(":") ? `[${host}]` : host}:${port}/api/`);
  stopAutoClose = startAutoClose({ closeExpired: (how) => closeRecordsNow(env, how), log });
  console.log("auto-close: the relayer's expired reference records are closed every 2 minutes");
});
const stop = () => {
  stopAutoClose();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
