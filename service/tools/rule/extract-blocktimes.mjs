// Writes slot -> block time (unix seconds) for one measurement window, read from the raw block files.
// The round-two cache does not keep block times, but a curve's age in seconds (the young-curve test) needs them.
// Same rule as the reference loader: blocks marked skip have no time; missing slots are filled later by bt().
// Usage: MEASURE_DATA_DIR=<data dir> node tools/rule/extract-blocktimes.mjs <windows.json> <W1|W2|W3> <outFile>
import fs from 'node:fs';
import path from 'node:path';

const [WF, WID, OUT] = process.argv.slice(2);
if (!WF || !WID || !OUT || !process.env.MEASURE_DATA_DIR) { console.error('usage: MEASURE_DATA_DIR=<dir> node tools/rule/extract-blocktimes.mjs <windows.json> <W> <outFile>'); process.exit(1); }
const W = JSON.parse(fs.readFileSync(WF, 'utf8'))[WID];
const dir = path.resolve(process.env.MEASURE_DATA_DIR, W.dir);
const bt = {};
let n = 0;
for (let s = W.a; s <= W.b; s++) {
  const f = path.join(dir, `b_${s}.json`); if (!fs.existsSync(f)) continue;
  const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j.skip) continue;
  bt[s] = j.bt; n++;
}
fs.writeFileSync(OUT, JSON.stringify({ window: WID, a: W.a, b: W.b, bt }));
console.log(JSON.stringify({ window: WID, blocks: n, out: OUT }));
