// Runs ~/.rung-tools/cg-replay.mjs (read-only, unchanged) on ONE venue at a time and puts its numbers next to replayVenue's
// for the same rows and settings: every training prior (W1, W2, W3) and D = 0 and 20 slots, cap 50 %.
// cg-replay.mjs is given a temporary folder holding only that venue (window.json cut to it + its range files), so its
// window, slot range and SOL price are the ones replayVenue is given. Nothing is written outside the temporary folder.
// The research scripts live outside the repository: RUNG_RESEARCH_TOOLS (default ~/.rung-tools). Without them the
// comparison test is skipped.
// Usage (from the service folder): node --import tsx tools/ladder/compare-cg-replay.mjs [--dir test/ladder/fixtures/d1] [--json]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { replayVenue } from '../../src/ladder/replay.ts';

export const RESEARCH_TOOLS = process.env.RUNG_RESEARCH_TOOLS || path.join(os.homedir(), '.rung-tools');
export const CG_REPLAY = path.join(RESEARCH_TOOLS, 'cg-replay.mjs');
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PRIOR_DIR = path.resolve(PKG, 'src/rule/prior');
const TRAINS = ['W1', 'W2', 'W3'];
const DS = [0, 20];

function rangeFiles(dir, address) {
  return fs.readdirSync(dir).filter((f) => f.startsWith(`range_${address}_`)).sort((x, y) => Number(x.split('_').pop().split('.')[0]) - Number(y.split('_').pop().split('.')[0]));
}

/** cg-replay.mjs's cells and replayVenue's totals for one venue of a window folder. */
export function compareVenue(dir, address) {
  const win = JSON.parse(fs.readFileSync(path.join(dir, 'window.json'), 'utf8'));
  const venue = win.venues.find((v) => v.address === address);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ladder-cmp-'));
  try {
    fs.writeFileSync(path.join(tmp, 'window.json'), JSON.stringify({ name: win.name, fromUnix: win.fromUnix, toUnix: win.toUnix, solUsd: win.solUsd, venues: [venue] }));
    const files = rangeFiles(dir, address);
    for (const f of files) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
    execFileSync(process.execPath, ['--import', 'tsx', CG_REPLAY, '--dir', tmp, '--out', tmp, '--tag', 'cmp'], { cwd: PKG, stdio: ['ignore', 'ignore', 'pipe'] });
    const ref = JSON.parse(fs.readFileSync(path.join(tmp, 'replay-cmp.json'), 'utf8'));
    const rows = files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).data ?? []);
    const out = [];
    for (const T of TRAINS) {
      const prior = JSON.parse(fs.readFileSync(path.join(PRIOR_DIR, `prior-pump-${T}.json`), 'utf8'));
      for (const D of DS) {
        const c = ref.cells[`${T}>${win.name} D${D}|CoinGecko only, listed real-user buys|all`] ?? { n: 0, fill3: null, fill1: null, ownSol: 0, mcapFill: null, mcapSol: 0 };
        // legacy: cg-replay.mjs is the method before the v2 corrections (published order inside a slot, no fee model)
        const m = replayVenue(rows, { venue: venue.type, createdUnix: venue.created ?? null }, { prior, delaySlots: D, fromUnix: win.fromUnix, toUnix: win.toUnix, solUsd: win.solUsd, perBuy: false, capBps: 5000, legacy: true });
        out.push({
          venue: address, type: venue.type, role: venue.role ?? null, train: T, D, method: Object.keys(ref.methods)[0] ?? null,
          cgReplay: { buys: c.n, autoFills: Math.round((c.fill3 ?? 0) * c.n), autoFirstTry: Math.round((c.fill1 ?? 0) * c.n), autoCeilingSol: c.ownSol, tableFills: Math.round((c.mcapFill ?? 0) * c.n), tableCeilingSol: c.mcapSol },
          replayVenue: m ? { buys: m.rungAuto.buys, autoFills: m.rungAuto.fills, autoFirstTry: m.rungAuto.firstTryFills, autoCeilingSol: m.rungAuto.mostASandwichBotCouldHaveTakenSol, tableFills: m.marketCapTable.fills, tableCeilingSol: m.marketCapTable.mostASandwichBotCouldHaveTakenSol }
            : { buys: 0, autoFills: 0, autoFirstTry: 0, autoCeilingSol: 0, tableFills: 0, tableCeilingSol: 0 },
        });
      }
    }
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
  const dir = path.resolve(arg('--dir', path.join(PKG, 'test/ladder/fixtures/d1')));
  const win = JSON.parse(fs.readFileSync(path.join(dir, 'window.json'), 'utf8'));
  const all = win.venues.flatMap((v) => compareVenue(dir, v.address));
  if (process.argv.includes('--json')) { console.log(JSON.stringify(all, null, 1)); process.exit(0); }
  const f = (x) => (typeof x === 'number' && !Number.isInteger(x) ? x.toFixed(6) : String(x));
  console.log('| venue | role | prior | D | buys cg / mine | Auto fills cg / mine | first try cg / mine | Auto ceiling SOL cg / mine | table fills cg / mine | table ceiling SOL cg / mine |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  let diff = 0;
  for (const r of all) {
    const a = r.cgReplay, b = r.replayVenue;
    for (const k of Object.keys(a)) if (Math.abs(a[k] - b[k]) > 1e-9 * Math.max(1, Math.abs(a[k]))) diff++;
    console.log(`| ${r.venue.slice(0, 8)} | ${r.role} | ${r.train} | ${r.D} | ${a.buys} / ${b.buys} | ${a.autoFills} / ${b.autoFills} | ${a.autoFirstTry} / ${b.autoFirstTry} | ${f(a.autoCeilingSol)} / ${f(b.autoCeilingSol)} | ${a.tableFills} / ${b.tableFills} | ${f(a.tableCeilingSol)} / ${f(b.tableCeilingSol)} |`);
  }
  console.log(`\n${all.length} comparisons, ${diff} numbers differ (tolerance 1e-9 relative)`);
}
