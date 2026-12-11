// Prints every figure of measure/auto/RESULTS.md from the committed result files in measure/auto/results/.
// Added for the repository (not part of the original runs); it only reads JSON and prints. No network, no data folder.
//   node measure/auto/scripts/print-results.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const R = (p) => JSON.parse(readFileSync(fileURLToPath(new URL(`../results/${p}`, import.meta.url)), "utf8"));
const pct = (x, d = 2) => (100 * x).toFixed(d) + "%";
const pts = (x, d = 2) => (x >= 0 ? "+" : "") + (100 * x).toFixed(d);
const sol = (x) => x.toFixed(1);
const WS = ["W1", "W2", "W3"];

// ---- A. November, decoded blocks
const e15 = R("decoded-blocks/olcu2-ek15-mayhem.json").counts;
const pump = WS.reduce((s, w) => s + e15[w].pump, 0), agent = WS.reduce((s, w) => s + e15[w].agentBuys, 0);
console.log(`A. pump anchors ${pump}, agent's own buys removed ${agent}, left ${pump - agent}`);
const e21 = R("decoded-blocks/olcu2-ek21-kazanc.json").models;
const e22 = R("decoded-blocks/olcu2-ek22-tavan.json").models;
for (const D of ["fresh_D0", "fresh_D20"]) {
  const p = e21[D].pooled, t = p.McapTable, L = p.Launch;
  console.log(`A. ${D} all windows: GMGN table fill ${pct(t.fill3, 3)} room ${sol(t.ownSol)} | fixed 10-20-30 fill ${pct(L.fill3, 3)} room ${sol(L.ownSol)} ratio ${L.vsTable.ratio.toFixed(4)} (n ${t.n})`);
  for (const r of ["rot1", "rot2"]) {
    const x = e22[D].rotations[r], d = x.rules.d;
    console.log(`A. ${D} ${x.label}: Rung Auto (rule d) fill ${pct(d.fill3, 3)} room ${sol(d.ownSol)} | vs table ${pts(d.vsTable.dFill, 3)} points, ratio ${d.vsTable.ratio.toFixed(4)} | table fill ${pct(x.McapTable.fill3, 3)} room ${sol(x.McapTable.ownSol)}`);
  }
  for (const w of WS) {
    const ew = e21[D].windows[w];
    console.log(`A. ${D} ${w} (n ${ew.n}): GMGN table fill ${pct(ew.McapTable.fill3)} room ${sol(ew.McapTable.ownSol)} | fixed 10-20-30 fill ${pct(ew.Launch.fill3)} room ${sol(ew.Launch.ownSol)}`);
    for (const tr of Object.keys(e22[D].windows[w])) {
      const c = e22[D].windows[w][tr]; if (!c.rules) continue; const d = c.rules.d;
      const ok = d.vsTable.dFill >= -0.01 && d.vsTable.ratioCI[1] < 0.5;
      console.log(`A. ${D}   ${tr}->${w}: Rung Auto fill ${pct(d.fill3)} room ${sol(d.ownSol)} | vs table ${pts(d.vsTable.dFill)} points [${pts(d.vsTable.dFillCI[0])}; ${pts(d.vsTable.dFillCI[1])}], ratio ${d.vsTable.ratio.toFixed(3)} [${d.vsTable.ratioCI.map((v) => v.toFixed(3)).join("; ")}] | test ${ok ? "passed" : "failed"}`);
    }
  }
}

// ---- B and C. CoinGecko rebuild (cgk4)
for (const tag of ["capd", "cap50check"]) {
  for (const grp of [WS, ["D1"]]) {
    const acc = {};
    for (const w of grp) for (const [k, c] of Object.entries(R(`coingecko-replay/${w}/replay-${tag}.json`).cells)) {
      const [kk, set, ty] = k.split("|"); if (ty !== "all") continue;
      const D = kk.match(/ D(\d+)$/)[1], a = (acc[`D${D} | ${set}`] ||= { n: 0, f: 0, mf: 0, own: 0, mown: 0 });
      a.n += c.n; a.f += c.fill3 * c.n; a.mf += c.mcapFill * c.n; a.own += c.ownSol; a.mown += c.mcapSol;
    }
    for (const [k, a] of Object.entries(acc).sort()) if (/listed real-user|chain, all real-user/.test(k))
      console.log(`${grp.length > 1 ? "B" : "C"}. ${tag} ${grp.join("+")} ${k}: n ${a.n}, Rung Auto ${pct(a.f / a.n, 3)}, table ${pct(a.mf / a.n, 3)}, difference ${pts((a.f - a.mf) / a.n, 3)} points, room ratio ${(a.own / a.mown).toFixed(4)}`);
  }
}
let gf = 0, gr = 0;
for (const w of WS) {
  const j = R(`coingecko-replay/${w}/replay-capd.json`), c = j.coverage;
  console.log(`E. coverage ${w}: ${c.chainTrades - c.chainMissing} of ${c.chainTrades} chain trades listed = ${pct(1 - c.chainMissing / c.chainTrades)}`);
  const by = {};
  for (const [k, x] of Object.entries(j.cells)) { const [kk, set, ty] = k.split("|"); if (ty === "all") (by[kk] ||= {})[set] = x; }
  for (const [kk, s] of Object.entries(by)) {
    const a = s["CoinGecko only, listed real-user buys"], b = s["chain, all real-user anchors"];
    gf = Math.max(gf, Math.abs(a.dFill - b.dFill)); gr = Math.max(gr, Math.abs(a.solRatio - b.solRatio));
    console.log(`B. cell ${kk}: CoinGecko ${pts(a.dFill)} / ${a.solRatio.toFixed(3)} (n ${a.n}) | decoded blocks ${pts(b.dFill)} / ${b.solRatio.toFixed(3)} (n ${b.n})`);
  }
}
console.log(`B. twelve cells: largest gap ${(100 * gf).toFixed(3)} points and ${gr.toFixed(4)} in ratio`);
for (const [k, x] of Object.entries(R("coingecko-replay/D1/replay-capd.json").cells)) if (k.endsWith("|all"))
  console.log(`C. cell ${k.split("|")[0]}: n ${x.n}, Rung Auto ${pct(x.fill3)}, table ${pct(x.mcapFill)}, ${pts(x.dFill)} points, ratio ${x.solRatio.toFixed(3)}`);

// ---- D. starting table (flat 50% max slippage)
const sd = R("starting-table/cgp-d1.json").runs;
for (const D of ["0", "20"]) {
  const a = sd.check.per[`W1|${D}|all`], b = sd.cg.per[`CG1|${D}|all`];
  console.log(`D. D=${D}: decoded-block table W1 fill ${pct(a.auto, 3)} ratio ${a.ratio.toFixed(4)} | CoinGecko table CG1 fill ${pct(b.auto, 3)} ratio ${b.ratio.toFixed(4)} | n ${a.n}`);
  const pa = sd.check.pooled[`${D}|all`], pb = sd.cg.pooled[`${D}|all`];
  console.log(`D. D=${D} three tables pooled: decoded blocks ${pts(pa.diff / 100)} / ${pa.ratio.toFixed(3)} | CoinGecko ${pts(pb.diff / 100)} / ${pb.ratio.toFixed(3)} (n ${pa.n})`);
}

// ---- E. lag
const lag = R("coingecko-lag/lag-result.json");
const ds = lag.delayS;
console.log(`E. lag ${lag.measuredFrom} .. ${lag.measuredTo}, ${lag.pools.length} pools, ${lag.tradesCounted} trades; REST median ${ds.rest_firstSeen_vs_slotTime.median.toFixed(2)} s (n ${ds.rest_firstSeen_vs_slotTime.n}); WebSocket median ${ds.ws_firstSeen_vs_slotTime.median.toFixed(4)} s (n ${ds.ws_firstSeen_vs_slotTime.n}); slot ${lag.slotClock.slotSeconds.toFixed(4)} s; credits about ${lag.usage.creditsApprox}`);
