// Ek 15 extraction for one window (read-only on the data): mayhem-agent trades per venue.
// Agent = user account BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s (the trade's u). A mayhem curve = a curve venue with at least one
// trade by that user in the window. Writes <cacheDir>/<W>.mayhem.json: { agentIdx: { venueKey: [trade indices] } } (cache order = loader order).
// Usage: node olcu-mayhem2.mjs <W1|W2|W3> <cacheDir>
import fs from 'node:fs';
import path from 'node:path';
import { loadForRows } from '../../lib/load.mjs';
const WID = process.argv[2], CD = process.argv[3], AGENT = 'BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s';
const W = JSON.parse(fs.readFileSync(new URL('../../windows.json', import.meta.url), 'utf8'))[WID];
const meta = JSON.parse(fs.readFileSync(path.join(CD, `${WID}.meta.json`), 'utf8'));
const D = loadForRows(W.dir, W.a, W.b);
const keys = meta.keys; let check = 0;
const agentIdx = {}; let nTr = 0, nBuy = 0, nSell = 0, nCurve = 0, nPool = 0;
for (const v of D.venues.values()) { const idx = []; v.tr.forEach((t, i) => { if (t.u === AGENT) { idx.push(i); nTr++; if (t.buy === true) nBuy++; else if (t.buy === false) nSell++; } }); if (idx.length) { agentIdx[v.key] = idx; if (v.key[0] === 'C') nCurve++; else nPool++; } }
// sanity: venue order and lengths equal to the cache
const V = [...D.venues.values()]; V.forEach((v, k) => { if (keys[k] !== v.key) check++; });
fs.writeFileSync(path.join(CD, `${WID}.mayhem.json`), JSON.stringify({ window: WID, agent: AGENT, agentIdx }));
console.log(WID, JSON.stringify({ agentTrades: nTr, agentBuys: nBuy, agentSells: nSell, curvesWithAgent: nCurve, poolsWithAgent: nPool, venueOrderMismatches: check }));
