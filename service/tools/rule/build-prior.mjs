// Builds the pump-only pooled prior prior/prior-pump-<W>.json from the round-two backtest cache, exactly as the
// reference pumpPrior() does (tools/reference.mjs, copied from olcu-ek20.mjs): every buy on a pump venue (a curve,
// or a pool whose mint ends in "pump") whose SOL reserve right after the buy is at least 0.001 SOL and whose
// rung-j outcome (end of slot s_b + h_j, h = 3 / 7 / 11) lies inside the window, keyed by venue type and reserve
// band of that reserve; cells with >= 30 moves keep 100 points pct(sorted, (i + 0.5) / 100).
// With --compare <olcu2-prior-pump-<W>-3_7_11.json> it also checks, point by point, that the table equals the one
// the backtest wrote (olcu-ek15.mjs), and fails otherwise.
// Usage: node tools/rule/build-prior.mjs <cacheDir> <W1|W2|W3> [--out file] [--compare file]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadW, classifyPump, horizonsR, pumpPrior } from './reference.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [CD, W] = args;
if (!CD || !W) { console.error('usage: node tools/rule/build-prior.mjs <cacheDir> <W1|W2|W3> [--out file] [--compare file]'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const out = opt('--out', path.join(here, '../../src/rule/prior', `prior-pump-${W}.json`));
const HS3 = [3, 7, 11];
const readJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

const Wd = loadW(CD, W);
classifyPump(Wd, readJ(path.join(CD, `${W}.mints.json`)), readJ(path.join(CD, `${W}.creates.json`)));
horizonsR(Wd, HS3, 'bR3');
const tab = pumpPrior(Wd, HS3, 'bR3');

const cmpFile = opt('--compare');
let compared = null;
if (cmpFile) {
  const ref = readJ(cmpFile);
  if (JSON.stringify(ref.schedule) !== JSON.stringify(HS3)) throw new Error('compare file is for horizons ' + ref.schedule);
  const keys = Object.keys(ref.table);
  if (keys.length !== tab.size) throw new Error(`cell count ${tab.size} vs ${keys.length} in ${cmpFile}`);
  for (const k of keys) {
    const a = tab.get(k), b = ref.table[k];
    if (!a || a.length !== 100 || b.length !== 100 || b.some((x, i) => x !== a[i])) throw new Error('prior differs from ' + cmpFile + ' at ' + k);
  }
  compared = { file: cmpFile, cells: keys.length, identical: true };
}

const entries = {};
for (const [k, pts] of tab) {
  const m = /^([CA])(\d+):([012])$/.exec(k); if (!m) throw new Error('bad prior key ' + k);
  const key = (m[1] === 'C' ? 'curve' : 'pool') + ':' + m[2];
  (entries[key] ||= [null, null, null])[Number(m[3])] = Array.from(pts);
}
const sorted = Object.fromEntries(Object.keys(entries).sort((x, y) => {
  const [vx, bx] = x.split(':'), [vy, by] = y.split(':'); return vx.localeCompare(vy) || Number(bx) - Number(by);
}).map((k) => [k, entries[k]]));
const table = {
  version: 2,
  population: 'pump',
  horizonSlots: HS3,
  trainedOn: `${W} (${Wd.meta.label}), slots ${Wd.meta.a}-${Wd.meta.b}; pump venues only, buys with reserve >= 0.001 SOL; ${tab.size} cells with >= 30 moves`,
  points: 100,
  entries: sorted,
};
// JSON.stringify writes the shortest decimal that round-trips each double, so the numbers are exact.
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(table) + '\n');
console.log(JSON.stringify({ window: W, cells: tab.size, keys: Object.keys(sorted).length, bytes: fs.statSync(out).size, out, compared }));
