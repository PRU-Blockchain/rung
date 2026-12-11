// Local test double for the CoinGecko on-chain REST API and the OnchainTrade WebSocket (for dry tests only; 127.0.0.1).
// It generates pump-like trades on N venues (half curves with the protocol k, half pools), each with a known block time, and makes
// every trade visible on REST after rest-delay seconds and pushes it on the WebSocket after ws-delay seconds; a share of trades is
// left out of one path. Its clock can be skewed against the machine clock (--skew s) to test the clock-offset logic.
// Endpoints: /api/v3/onchain/pools/megafilter, /networks/solana/new_pools, /networks/solana/pools/multi/<a,b>,
//            /networks/solana/pools/<a>/trades, /networks/solana/pools/<a>/trades/range?from&to&per_page&cursor
//            WebSocket upgrade at /v1 (hand-written RFC 6455 framing; ActionCable-like messages as documented).
// The key header is checked for presence and a "mock-" prefix; its value is never printed or stored. The handshake is checked for
// the header and for a key in the URL (reported as booleans only).
// Usage: node mock-server.mjs --port 18080 --venues 6 --rate 0.6 --skew 2.5 --rest-delay 3,8 --ws-delay 0.3,1.5 --only-one 0.05 --truth FILE
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const PORT = Number(arg('--port', '18080')), NV = Number(arg('--venues', '6')), RATE = Number(arg('--rate', '0.6')), SKEW = Number(arg('--skew', '0'));
const [RD0, RD1] = arg('--rest-delay', '3,8').split(',').map(Number), [WD0, WD1] = arg('--ws-delay', '0.3,1.5').split(',').map(Number);
const FAIL = Number(arg('--fail-after', '0')), ONLY = Number(arg('--only-one', '0.05')), TRUTH = arg('--truth', null), SLOT_S = 0.4, PAST = Number(arg('--past', '600'));
const WSOL = 'So11111111111111111111111111111111111111112', AGENT = 'Gygj9QQby4j2jryqyqBHvLP7ctv2SaANgh4sCb69BUpA', KP = 30 * 1.073e9;
let seed = 12345; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; // mulberry32
const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const addr = (sfx = '') => { let s = ''; for (let i = 0; i < 44 - sfx.length; i++) s += b58[Math.floor(rnd() * 58)]; return s + sfx; };
const srv = () => Date.now() / 1000 + SKEW; // "chain / server" time
const T0 = srv(), S0 = 470000000;
const slotAt = (t) => S0 + Math.floor((t - T0) / SLOT_S);
const venues = Array.from({ length: NV }, (_, i) => { const curve = i % 2 === 0, S = curve ? 30 + rnd() * 40 : 80 + rnd() * 200;
  return { address: addr(), mint: addr('pump'), type: curve ? 'curve' : 'pool', dex: curve ? 'pump-fun' : 'pumpswap', S, k: curve ? KP : S * S * 1e7, created: T0 - (curve ? 120 + i * 30 : 86400), mayhem: i === 2, trades: [] }; });
const all = [];
function genTrade(v, t) {
  const buy = rnd() < 0.6, agent = v.mayhem && rnd() < 0.3, sol = 0.01 + rnd() * rnd() * 2;
  const S0v = v.S, T0v = v.k / S0v; let S1, T1, tok;
  if (buy) { S1 = S0v + sol; T1 = v.k / S1; tok = T0v - T1; } else { S1 = Math.max(1, S0v - sol); T1 = v.k / S1; tok = T1 - T0v; }
  v.S = S1; const slot = slotAt(t), only = rnd(); const tx = addr(); const sub = Math.floor(rnd() * 40);
  const tr = { v: v.address, tx, sub, slot, bt: t, buy, sol, tok, agent, restDelay: RD0 + rnd() * (RD1 - RD0), wsDelay: WD0 + rnd() * (WD1 - WD0), restOnly: only < ONLY, wsOnly: only > 1 - ONLY };
  v.trades.push(tr); all.push(tr); return tr;
}
// history before the start (visible immediately) and a generator for live trades
for (const v of venues) { for (let t = T0 - PAST; t < T0; t += 1 / RATE * (0.5 + rnd())) genTrade(v, t); }
setInterval(() => { const t = srv(); for (const v of venues) if (rnd() < RATE / 10) genTrade(v, t); }, 100);
const iso = (t) => new Date(Math.floor(t) * 1000).toISOString().replace('.000Z', 'Z');
const row = (tr) => { const v = venues.find((x) => x.address === tr.v), solUsd = 140;
  return { id: `solana_${tr.slot}_${tr.tx}_${tr.sub}_${Math.floor(tr.bt + tr.restDelay)}`, type: 'trade', attributes: { block_number: tr.slot, block_timestamp: iso(tr.bt), tx_hash: tr.tx, tx_from_address: tr.agent ? AGENT : 'user' + tr.tx.slice(0, 6), kind: tr.buy ? 'buy' : 'sell',
    from_token_address: tr.buy ? WSOL : v.mint, to_token_address: tr.buy ? v.mint : WSOL, from_token_amount: String(tr.buy ? tr.sol : tr.tok), to_token_amount: String(tr.buy ? tr.tok : tr.sol),
    price_from_in_usd: String(tr.buy ? solUsd : tr.sol / tr.tok * solUsd), price_to_in_usd: String(tr.buy ? tr.sol / tr.tok * solUsd : solUsd), volume_in_usd: String(tr.sol * solUsd), is_anomalous: false } }; };
const poolObj = (v) => ({ id: 'solana_' + v.address, type: 'pool', attributes: { address: v.address, name: 'X / SOL', pool_created_at: iso(v.created), reserve_in_usd: String(v.S * 280), quote_token_price_usd: '140.0', base_token_price_native_currency: String(v.S / (v.k / v.S)), transactions: { m5: { buys: 3, sells: 2 } }, quote_token_balance: String(v.S - (v.type === 'curve' ? 30 : 0)), base_token_balance: String(v.k / v.S), launchpad_details: v.type === 'curve' ? { graduation_percentage: 10, completed: false } : null },
  relationships: { base_token: { data: { id: 'solana_' + v.mint, type: 'token' } }, quote_token: { data: { id: 'solana_' + WSOL, type: 'token' } }, dex: { data: { id: v.dex, type: 'dex' } } } });
const stats = { rest: 0, restNoKey: 0, wsConnections: 0, wsHandshakeHeader: 0, wsKeyInUrl: 0, wsSent: 0 };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const key = req.headers['x-cg-pro-api-key'];
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json', date: new Date((Date.now() / 1000 + SKEW) * 1000).toUTCString() }); res.end(JSON.stringify(obj)); };
  stats.rest++;
  if (FAIL && stats.rest > FAIL) return send(429, { status: { error_code: 429, error_message: 'mock: rate limit' } });
  if (!key || !String(key).startsWith('mock-') || u.searchParams.has('x_cg_pro_api_key')) { stats.restNoKey++; return send(401, { status: { error_code: 401, error_message: 'mock: key header missing' } }); }
  const p = u.pathname.replace('/api/v3/onchain', ''); const now = srv();
  let m;
  if (p === '/pools/megafilter') { const page = Number(u.searchParams.get('page') || 1); return send(200, { data: page === 1 ? venues.map(poolObj) : [] }); }
  if (p === '/networks/solana/new_pools') return send(200, { data: [] });
  if ((m = p.match(/^\/networks\/solana\/pools\/multi\/(.+)$/))) return send(200, { data: m[1].split(',').map((a) => venues.find((v) => v.address === a)).filter(Boolean).map(poolObj) });
  if ((m = p.match(/^\/networks\/solana\/pools\/([^/]+)\/trades$/))) { const v = venues.find((x) => x.address === m[1]); if (!v) return send(404, { errors: ['no pool'] });
    const vis = v.trades.filter((t) => !t.wsOnly && t.bt + t.restDelay <= now && t.bt >= now - 86400).sort((a, b) => b.slot - a.slot).slice(0, 300); return send(200, { data: vis.map(row) }); }
  if ((m = p.match(/^\/networks\/solana\/pools\/([^/]+)\/trades\/range$/))) { const v = venues.find((x) => x.address === m[1]); if (!v) return send(404, { errors: ['no pool'] });
    const from = Number(u.searchParams.get('from')), to = Number(u.searchParams.get('to')), pp = Number(u.searchParams.get('per_page') || 100), off = Number(u.searchParams.get('cursor') || 0);
    const vis = v.trades.filter((t) => !t.wsOnly && t.bt + t.restDelay <= now && Math.floor(t.bt) >= from && Math.floor(t.bt) <= to).sort((a, b) => b.slot - a.slot);
    return send(200, { data: vis.slice(off, off + pp).map(row), meta: { next_cursor: off + pp < vis.length ? String(off + pp) : null } }); }
  send(404, { errors: ['mock: unknown path ' + p] });
});
// ---------- WebSocket (RFC 6455, server side, text frames only)
const frame = (op, buf) => { const n = buf.length; const h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })(); return Buffer.concat([h, buf]); };
server.on('upgrade', (req, sock) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/v1') { sock.destroy(); return; }
  stats.wsConnections++; const hk = req.headers['x-cg-pro-api-key']; if (hk && String(hk).startsWith('mock-')) stats.wsHandshakeHeader++; if (u.searchParams.has('x_cg_pro_api_key')) stats.wsKeyInUrl++;
  if (!hk || !String(hk).startsWith('mock-')) { sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  const acc = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
  const sendJ = (o) => { if (!sock.destroyed) { sock.write(frame(1, Buffer.from(JSON.stringify(o)))); stats.wsSent++; } };
  sendJ({ code: 3000, message: 'Connection established', uuid: 'mock' }); sendJ({ type: 'welcome', sid: 'mock' });
  const subs = new Set(); let since = srv(); const sentTx = new Set();
  const ping = setInterval(() => { if (!sock.destroyed) sock.write(frame(9, Buffer.from('p'))); sendJ({ type: 'ping', message: Math.floor(srv()) }); }, 10000);
  const push = setInterval(() => { const now = srv();
    for (const t of all) { if (!subs.has(t.v) || t.restOnly || sentTx.has(t)) continue; if (t.bt + t.wsDelay > now || t.bt < since - 0.001) continue; sentTx.add(t);
      sendJ({ c: 'G2', n: 'solana', pa: t.v, tx: t.tx, txf: t.agent ? AGENT : 'user', bn: t.slot, ty: t.buy ? 'b' : 's', to: t.tok, toq: t.sol, vo: t.sol * 140, pc: t.sol / t.tok, pu: t.sol / t.tok * 140, t: Math.round((t.bt + t.wsDelay - 0.05) * 1000) }); } }, 50);
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => { buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) { const op = buf[0] & 15, masked = buf[1] & 128; let n = buf[1] & 127, o = 2; if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); o = 10; }
      const mk = masked ? buf.subarray(o, o + 4) : null; if (masked) o += 4; if (buf.length < o + n) return; const pl = Buffer.from(buf.subarray(o, o + n)); if (mk) for (let i = 0; i < n; i++) pl[i] ^= mk[i & 3]; buf = buf.subarray(o + n);
      if (op === 8) { clearInterval(ping); clearInterval(push); sock.end(frame(8, Buffer.alloc(0))); return; }
      if (op === 9) { sock.write(frame(10, pl)); continue; } if (op !== 1) continue;
      let m; try { m = JSON.parse(pl.toString()); } catch { continue; }
      if (m.command === 'subscribe') sendJ({ type: 'confirm_subscription', identifier: m.identifier });
      else if (m.command === 'message') { const d = JSON.parse(m.data); if (d.action === 'set_pools') { for (const x of d['network_id:pool_addresses']) { subs.add(x.split(':')[1]); } since = srv(); sendJ({ code: 2000, message: 'Subscription successful for ' + d['network_id:pool_addresses'].length + ' pools' }); } }
    } });
  sock.on('close', () => { clearInterval(ping); clearInterval(push); }); sock.on('error', () => {});
});
server.listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ mock: 'listening', port: PORT, venues: NV, skew: SKEW, restDelay: [RD0, RD1], wsDelay: [WD0, WD1], onlyOne: ONLY })));
const dump = () => { if (TRUTH) fs.writeFileSync(TRUTH, JSON.stringify({ skew: SKEW, slotS: SLOT_S, T0, S0, stats, venues: venues.map((v) => ({ address: v.address, type: v.type, mint: v.mint })), trades: all.map(({ v, tx, sub, slot, bt, buy, restDelay, wsDelay, restOnly, wsOnly }) => ({ v, tx, sub, slot, bt, buy, restDelay, wsDelay, restOnly, wsOnly })) })); };
process.on('SIGTERM', () => { dump(); process.exit(0); }); process.on('SIGINT', () => { dump(); process.exit(0); });
setInterval(dump, 5000);
