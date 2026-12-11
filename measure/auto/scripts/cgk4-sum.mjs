// Pools the cgk4 replay outputs: per D, CoinGecko rows and chain rows, all venues. Also the cap-50 check of W1.
// Repository copy: reads the committed outputs in measure/auto/results/coingecko-replay/ by default (set CGK4_DIR to read a
// fresh run, e.g. <MEASURE_DATA_DIR>/cgk4). Only this folder line was changed.
//   node measure/auto/scripts/cgk4-sum.mjs --cells
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const base = process.env.CGK4_DIR || fileURLToPath(new URL("../results/coingecko-replay", import.meta.url));
const load = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);
const show = (label, files) => {
  const acc = {};
  for (const f of files) {
    const j = load(f);
    if (!j) { console.log("missing", f); continue; }
    for (const [k, c] of Object.entries(j.cells)) {
      const [kk, set, ty] = k.split("|");
      if (ty !== "all") continue;
      const D = (kk.match(/ D(\d+)$/) || [])[1];
      const a = (acc[`D${D}|${set}`] ||= { n: 0, f: 0, mf: 0, own: 0, mown: 0, cells: [] });
      a.n += c.n; a.f += c.fill3 * c.n; a.mf += c.mcapFill * c.n; a.own += c.ownSol; a.mown += c.mcapSol;
      a.cells.push(`${kk}: ${(c.dFill * 100).toFixed(2)} / ${c.solRatio.toFixed(3)}`);
    }
  }
  console.log(`== ${label}`);
  for (const [k, a] of Object.entries(acc).sort()) {
    console.log(`${k} | n ${a.n} | auto ${(100 * a.f / a.n).toFixed(2)}% table ${(100 * a.mf / a.n).toFixed(2)}% | diff ${(100 * (a.f - a.mf) / a.n).toFixed(2)} pts | ratio ${(a.own / a.mown).toFixed(3)} | own ${a.own.toFixed(1)} / ${a.mown.toFixed(1)}`);
    if (process.argv.includes("--cells")) console.log("   " + a.cells.join(" ; "));
  }
};
show("November, three windows, flat 50% (the same script)", ["W1", "W2", "W3"].map((w) => `${base}/${w}/replay-cap50check.json`));
show("8 Dec (D1), flat 50% (the same script)", [`${base}/D1/replay-cap50check.json`]);
show("November, three windows, suggested cap", ["W1", "W2", "W3"].map((w) => `${base}/${w}/replay-capd.json`));
show("8 Dec (D1), suggested cap", [`${base}/D1/replay-capd.json`]);
