// Writes venue key -> base mint for one window (pool mints are not in the round-two cache). Read-only on the data.
// Usage: node olcu-mints2.mjs <W1|W2|W3> <cacheDir>
import fs from 'node:fs';
import path from 'node:path';
import { loadForRows } from '../../lib/load.mjs';
const WID = process.argv[2], OUTD = process.argv[3];
const W = JSON.parse(fs.readFileSync(new URL('../../windows.json', import.meta.url), 'utf8'))[WID];
const D = loadForRows(W.dir, W.a, W.b);
const out = {};
for (const v of D.venues.values()) { const ms = new Set(v.tr.map((t) => t.mint).filter(Boolean)); out[v.key] = ms.size === 1 ? [...ms][0] : ms.size ? [...ms] : null; }
fs.writeFileSync(path.join(OUTD, `${WID}.mints.json`), JSON.stringify(out));
const vals = Object.values(out); console.log(WID, 'venues', vals.length, 'missing', vals.filter((x) => x == null).length, 'multi', vals.filter(Array.isArray).length);
