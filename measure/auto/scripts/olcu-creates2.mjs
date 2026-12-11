// Writes the curve mints created inside one window (create slot), for the "young curve" definition. Read-only on the data.
// Usage: node olcu-creates2.mjs <W1|W2|W3> <cacheDir>
import fs from 'node:fs';
import path from 'node:path';
import { loadForRows } from '../../lib/load.mjs';
const WID = process.argv[2], OUTD = process.argv[3];
const W = JSON.parse(fs.readFileSync(new URL('../../windows.json', import.meta.url), 'utf8'))[WID];
const D = loadForRows(W.dir, W.a, W.b);
const out = {}; for (const c of D.creates) if (c.slot >= W.a) out[c.mint] = c.slot;
fs.writeFileSync(path.join(OUTD, `${WID}.creates.json`), JSON.stringify(out));
console.log(WID, 'creates in window', Object.keys(out).length);
