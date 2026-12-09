// The long-lived server's parts: the node:http adapter around `handle` (a real socket on 127.0.0.1), the optional
// static directory, the Host check, and loading the relayer key from the environment. No network beyond 127.0.0.1.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { Keypair, Transaction, base64Decode, base64Encode, buildRecordTransaction } from "@rung/client";
import { nodeListener, relayerFromVars, staticFile } from "../src/node.ts";
import { reply, testEnv } from "./helpers/env.mjs";
import { DEVNET_GENESIS_HASH } from "../src/rpc.ts";

const relayer = Keypair.generate();
let server;
let port;
let dir;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rung-service-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><p>page</p>");
  fs.writeFileSync(path.join(dir, "bundle.js"), "console.log(1)");
  fs.writeFileSync(path.join(dir, ".env"), "SECRET=1");
  let listener;
  server = http.createServer((q, s) => listener(q, s));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
  const env = testEnv({
    relayer,
    allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
    fetch: async (url, init) => {
      const b = JSON.parse(init.body);
      if (b.method === "getSlot") return reply(b.id, 5);
      if (b.method === "getProgramAccounts") return reply(b.id, []);
      return reply(b.id, DEVNET_GENESIS_HASH);
    },
  });
  listener = nodeListener(env, { staticDir: dir });
});
after(() => server.close());

function raw(opts) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, ...opts }, (res) => {
      let t = "";
      res.on("data", (c) => (t += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: t }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

test("static files: /, /bundle.js; nothing outside the directory and no dot-files", async () => {
  const base = `http://127.0.0.1:${port}`;
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  const js = await fetch(`${base}/bundle.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  assert.equal((await fetch(`${base}/.env`)).status, 404);
  assert.equal((await raw({ path: "/../package.json", method: "GET", headers: { host: `127.0.0.1:${port}` } })).status, 404);
  assert.equal((await raw({ path: "/%2e%2e/%2e%2e/etc/passwd", method: "GET", headers: { host: `127.0.0.1:${port}` } })).status, 404);
  assert.equal(staticFile(dir, "/../../etc/passwd"), null);
  assert.equal(staticFile(dir, "/%2e%2e/x"), null);
});

test("the API through node:http: GET and a streamed POST body; the body limit holds", async () => {
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await (await fetch(`${base}/api/relayer`)).json()).publicKey, relayer.publicKey.toBase58());
  const refKey = Keypair.generate();
  const tx = buildRecordTransaction({ refKey: refKey.publicKey, payer: relayer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: Keypair.generate().publicKey.toBase58() });
  tx.partialSign(refKey);
  const r = await fetch(`${base}/api/cosign`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: base64Encode(Uint8Array.from(tx.serialize({ requireAllSignatures: false }))) }) });
  assert.equal(r.status, 200);
  assert.equal(Transaction.from(base64Decode((await r.json()).transaction)).verifySignatures(true), true);
  const big = await fetch(`${base}/api/cosign`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: "A".repeat(20_000) }) });
  assert.equal(big.status, 413);
  assert.equal((await fetch(`${base}/api/nothing`)).status, 404);
});

test("a request with a foreign Host header is refused (DNS rebinding), static or API", async () => {
  assert.equal((await raw({ path: "/api/relayer", method: "GET", headers: { host: "evil.example" } })).status, 403);
  assert.equal((await raw({ path: "/", method: "GET", headers: { host: `evil.example:${port}` } })).status, 403);
});

test("relayerFromVars: ephemeral, a JSON array, a keypair file; errors never quote the key", () => {
  const eph = relayerFromVars({ RELAYER_EPHEMERAL: "1" });
  assert.equal(eph.ephemeral, true);
  const kp = Keypair.generate();
  const text = JSON.stringify(Array.from(kp.secretKey));
  const fromEnv = relayerFromVars({ RUNG_RELAYER_SECRET_KEY: text }, "RUNG_");
  assert.ok(fromEnv.signer.publicKey.equals(kp.publicKey));
  assert.equal(fromEnv.ephemeral, false);
  const file = path.join(dir, "relayer.json");
  fs.writeFileSync(file, text);
  assert.ok(relayerFromVars({ RELAYER_KEYPAIR: file }).signer.publicKey.equals(kp.publicKey));
  const broken = text.slice(0, -5);
  assert.throws(() => relayerFromVars({ RELAYER_SECRET_KEY: broken }), (e) => /JSON array/.test(e.message) && !e.message.includes(broken.slice(1, 40)));
  fs.writeFileSync(file, broken);
  assert.throws(() => relayerFromVars({ RELAYER_KEYPAIR: file }), (e) => !e.message.includes(broken.slice(1, 40)));
  assert.throws(() => relayerFromVars({ RELAYER_KEYPAIR: path.join(dir, "missing.json") }), /could not read/);
  assert.throws(() => relayerFromVars({}), /RELAYER_KEYPAIR/);
  // The signer adds the relayer's signature and nothing else.
  const t = buildRecordTransaction({ refKey: kp.publicKey, payer: fromEnv.signer.publicKey, mint: Keypair.generate().publicKey, venue: "Curve", initialLevel: 0, recentBlockhash: Keypair.generate().publicKey.toBase58() });
  fromEnv.signer.sign(t);
  assert.ok(t.signatures.find((s) => s.publicKey.equals(kp.publicKey)).signature);
});
