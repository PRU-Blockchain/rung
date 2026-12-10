// Picks a few venues of a saved CoinGecko measurement window (read-only) and copies their raw responses into
// test/ladder/fixtures/d1/: an older standard curve with many trades, a young curve, a PumpSwap pool, a mayhem curve and a
// venue with too few trades. The range_<address>_<page>.json files are copied byte for byte; window.json is cut down to the
// picked venues; pools.json holds only the picked venues' entries of the pools_<k>.json files. No network.
// The research scripts live outside the repository: RUNG_RESEARCH_TOOLS (default ~/.rung-tools).
// Usage (from the service folder): node --import tsx tools/ladder/pick-fixtures.mjs --src <window folder> [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RESEARCH_TOOLS } from './compare-cg-replay.mjs';

const { cgVenue, loadNoChainWindow } = await import(pathToFileURL(path.join(RESEARCH_TOOLS, 'cg-state-lib.mjs')).href);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const SRC = arg('--src');
if (!SRC) {
  console.error('usage: node tools/ladder/pick-fixtures.mjs --src <window folder> [--dry-run]');
  process.exit(2);
}
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../test/ladder/fixtures/d1');
const W = loadNoChainWindow(SRC);
const info = W.venues.map((v) => {
  const st = cgVenue(v, v.raw, W.created.get(v.address) ?? null, W.W);
  return { v, rows: v.raw.length, created: W.created.get(v.address) ?? null, method: st?.method ?? 'none', anchors: st?.anchors.length ?? 0 };
});
const from = W.W.fromUnix;
const by = (f) => info.filter(f).sort((a, b) => b.rows - a.rows || (a.v.address < b.v.address ? -1 : 1));
const pick = {
  'older-curve': by((x) => x.v.type === 'curve' && !x.v.mayhem && x.method === 'closed form, protocol k' && x.created != null && x.created < from - 600 && x.rows <= 1200 && x.rows >= 80)[0],
  'young-curve': by((x) => x.v.type === 'curve' && !x.v.mayhem && x.method === 'closed form, protocol k' && x.created != null && x.created >= from && x.rows <= 400 && x.rows >= 40)[0],
  pool: by((x) => x.v.type === 'pool' && x.method === 'closed form, effective k from row pairs' && x.rows <= 900 && x.rows >= 200)[0],
  'mayhem-curve': by((x) => x.v.type === 'curve' && x.v.mayhem && x.method === 'token tracking (mayhem)' && x.rows <= 600 && x.rows >= 100)[0],
  thin: by((x) => x.v.type === 'curve' && !x.v.mayhem && x.rows >= 2 && x.rows <= 4 && x.created != null && x.created < from - 3600)[0],
};
for (const [k, x] of Object.entries(pick)) console.log(k.padEnd(13), x ? `${x.v.address} ${x.v.type} rows ${x.rows} anchors ${x.anchors} created ${x.created} (${x.created ? Math.round(from - x.created) + ' s before the window' : '?'}) ${x.method}` : 'NONE');
if (process.argv.includes('--dry-run')) process.exit(0);
fs.mkdirSync(OUT, { recursive: true });
const win = JSON.parse(fs.readFileSync(path.join(SRC, 'window.json'), 'utf8'));
const picked = Object.values(pick).filter(Boolean);
const addrs = new Set(picked.map((x) => x.v.address));
const role = Object.fromEntries(Object.entries(pick).filter(([, x]) => x).map(([k, x]) => [x.v.address, k]));
fs.writeFileSync(path.join(OUT, 'window.json'), JSON.stringify({ name: win.name, source: win.source + ', cut to the test venues by tools/pick-fixtures.mjs', fromUnix: win.fromUnix, toUnix: win.toUnix, from: win.from, to: win.to, solUsd: win.solUsd,
  venues: win.venues.filter((v) => addrs.has(v.address)).map((v) => ({ ...v, role: role[v.address] })) }, null, 1));
const pools = [];
for (const f of fs.readdirSync(SRC).filter((f) => /^pools_\d+\.json$/.test(f))) for (const d of JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8')).data || []) if (addrs.has(d?.attributes?.address)) pools.push(d);
fs.writeFileSync(path.join(OUT, 'pools.json'), JSON.stringify({ data: pools }));
let bytes = 0;
for (const f of fs.readdirSync(SRC).filter((f) => f.startsWith('range_') && addrs.has(f.slice(6).split('_')[0]))) { fs.copyFileSync(path.join(SRC, f), path.join(OUT, f)); bytes += fs.statSync(path.join(OUT, f)).size; }
console.log(`copied ${picked.length} venues, range files ${bytes} bytes, pools entries ${pools.length} -> ${OUT}`);
