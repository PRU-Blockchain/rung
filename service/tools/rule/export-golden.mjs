// Exports golden fixtures for the rule library from the REFERENCE implementation (tools/reference.mjs, a verbatim
// copy of the backtest code, olcu-ek20.mjs "Ek 17" path): anchors of a test window, pump-only prior trained on
// another window. For every fixture it records the exact input ladderFor() needs (the venue's trades up to and
// including the anchor buy, trimmed to what the rule can use, with priceAfter = S1 / T1; the curve's age; the
// mayhem flag) and what the reference's ladV() produced for the last-rung variants
//   none      = VAR.a (measured third rung unchanged)
//   x1_5      = VAR.b (third rung x 1.5; the rule's default)
//   atLeast10 = VAR.f (third rung at least 10%)
// with the rule cap of 100% (the "fresh" model's rungCap) and with the 50% cap (the "classic" model's rungCap,
// which is what the separate user-cap helper must reproduce).
//
// Usage: node tools/rule/export-golden.mjs <cacheDir> <blocktimes.json> [options]
//   --train W1 --test W3          windows (default W1 -> W3)
//   --out <file>                  default test/golden/<test>-from-<train>.json.gz
//   --per-tag <n>                 anchors drawn per coverage tag (default 40)
//   --ek13 <olcu2-ek13-pumponsel.json>  print the backtest's own selection for the training window
//   --check-all                   also run the TypeScript library (src/index.ts) on EVERY pump anchor of the test window
//   --no-write                    do not write the fixture file (with --check-all: parity run only)
// Needs in <cacheDir>: <W>.meta.json and .bin files (olcu-prep2.mjs), <W>.mints.json, <W>.creates.json, <W>.mayhem.json.
// The prior file prior/prior-pump-<train>.json (tools/build-prior.mjs) must hold exactly the reference's points.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PHI, FLOOR, LADCAP, CAP50, W75, QJ, HS, loadW, classifyPump, classifyMayhem, horizonsR, pumpPrior, a2wAt, a2wInfo, isYoungAt, clampC, ladV, PRI, SEL, WD } from './reference.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const CD = args[0], BTF = args[1];
if (!CD || !BTF || CD.startsWith('--')) { console.error('usage: node tools/rule/export-golden.mjs <cacheDir> <blocktimes.json> [--train W1] [--test W3] [--out f] [--per-tag n] [--ek13 f] [--check-all] [--no-write]'); process.exit(1); }
const TRAIN = opt('--train', 'W1'), TEST = opt('--test', 'W3'), PER = Number(opt('--per-tag', '40'));
const OUT = opt('--out', path.join(here, '../../test/rule/golden', `${TEST}-from-${TRAIN}.json.gz`));
const t0 = Date.now(); const log = (...x) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...x);
const readJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const HS3 = [3, 7, 11];
const VARIANTS = { none: 'a', x1_5: 'b', atLeast10: 'f' };

// ---- reference state (the same steps olcu-ek20.mjs runs, for the two windows used here)
for (const w of [...new Set([TRAIN, TEST])]) {
  const Wd = loadW(CD, w); WD[w] = Wd;
  classifyPump(Wd, readJ(path.join(CD, `${w}.mints.json`)), readJ(path.join(CD, `${w}.creates.json`)));
  horizonsR(Wd, HS3, 'bR3');
}
PRI[TRAIN] = pumpPrior(WD[TRAIN], HS3, 'bR3');
const WX = WD[TEST];
classifyMayhem(WX, readJ(path.join(CD, `${TEST}.mayhem.json`)));
const creates = readJ(path.join(CD, `${TEST}.creates.json`));
// The settled rule: q = 0.85 / 0.95 / 0.995, H = 300 (Ek 13 selection for W1 and W2). olcu-ek20.mjs takes SEL[T]
// from olcu2-ek13-pumponsel.json; for T = W3 that selection is q = 0.6 / 0.95 / 0.995, so with --train W3 the
// fixtures use the settled rule's configuration, not the W3-trained one (logged below).
SEL[TRAIN] = { qi: [2, 1, 1], h: 0 };
const cfg = SEL[TRAIN];
const Q = cfg.qi.map((x, j) => QJ[j][x]), H = HS[cfg.h];
if (opt('--ek13')) { const s = readJ(opt('--ek13')).selection['3/7/11'][TRAIN].pump; log('ek13 selection for', TRAIN, JSON.stringify(s), JSON.stringify(s.q) === JSON.stringify(Q) && s.H === H ? '(same as the rule)' : '(DIFFERS from the rule; fixtures use the rule)'); }
log('loaded', TRAIN, WD[TRAIN].anchors.length, 'anchors;', TEST, WX.anchors.length, 'anchors; pump prior cells', PRI[TRAIN].size, '; q', Q.join('/'), 'H', H);

// ---- the prior JSON the library reads must hold exactly the reference's points
const priorFile = path.join(here, '../../src/rule/prior', `prior-pump-${TRAIN}.json`);
const priorJ = readJ(priorFile);
{
  let n = 0;
  for (const [k, pts0] of PRI[TRAIN]) {
    const m = /^([CA])(\d+):([012])$/.exec(k), key = (m[1] === 'C' ? 'curve' : 'pool') + ':' + m[2];
    const pts = priorJ.entries[key] && priorJ.entries[key][Number(m[3])];
    if (!pts || pts.length !== 100 || pts.some((x, i) => x !== pts0[i])) throw new Error(`prior JSON differs from reference at ${k}; rebuild it with tools/build-prior.mjs`);
    n++;
  }
  const nJ = Object.values(priorJ.entries).flat().filter(Boolean).length;
  if (nJ !== n) throw new Error(`prior JSON has ${nJ} cells, reference ${n}`);
  if (JSON.stringify(priorJ.horizonSlots) !== JSON.stringify(HS3) || priorJ.population !== 'pump') throw new Error('prior JSON header is not pump / 3,7,11');
  log('prior JSON matches the reference exactly:', n, 'cells');
}

// ---- block times for ages (same fallback as the reference loader's bt())
const BT = readJ(BTF); if (BT.window !== TEST) throw new Error('block times are for ' + BT.window);
const slotInfo = new Map(Object.entries(BT.bt).map(([s, t]) => [Number(s), t]));
const bt = (s) => { const x = slotInfo.get(s); if (x != null) return x; let d = 1; while (d < 200) { const y = slotInfo.get(s - d) ?? slotInfo.get(s + d); if (y != null) return y; d++; } return 0; };

// ---- per pump anchor: reference ladders + the library input
let youngMismatch = 0, nonFinite = 0, infoMismatch = 0;
function evalAnchor(a) {
  const ven = WX.ven[a.v];
  let ageSeconds;
  if (a.curve && ven.create != null) {
    const c = ven.create;
    // The reference's born10 also needs anchor slot >= create slot. A few anchors trade before their curve's
    // recorded creation (same second or earlier); their age is negative: block-time difference, or the slot
    // difference at 0.4 s per slot when the block times are equal, so the library sees them as not young too.
    ageSeconds = bt(a.s) - bt(c);
    if (a.s < c) ageSeconds = Math.min(ageSeconds, (a.s - c) * 0.4);
  }
  const young = isYoungAt(ven, a, a.s, a.Sq);
  const libYoung = a.curve && (ageSeconds !== undefined ? ageSeconds >= 0 && ageSeconds <= 600 : a.Sq < 40e9);
  if (young !== libYoung) youngMismatch++;
  const rungs = {}, cap50 = {};
  for (const [name, v] of Object.entries(VARIANTS)) { rungs[name] = ladV(WX, a, TRAIN, a.s, a.Sq, v, LADCAP); cap50[name] = ladV(WX, a, TRAIN, a.s, a.Sq, v, CAP50); }
  const info = a2wInfo(WX, ven, a.s, a.Sq, cfg, HS3, 'bR3', PRI[TRAIN]);
  const ref = a2wAt(WX, ven, a.s, a.Sq, cfg, HS3, 'bR3', PRI[TRAIN]);
  const fb = info.some((r) => Number.isNaN(r.raw));
  // the instrumented copy must reproduce a2wAt exactly
  if (!!ref.fb !== fb || (!fb && clampC(info.map((r) => r.raw), LADCAP).some((x, j) => x !== ref.L[j]))) infoMismatch++;
  const kind = young ? 'young-fixed' : fb ? 'fallback' : info.some((r) => r.usedPrior) ? 'measured-with-prior' : 'measured';
  let start = a.p;
  for (const r of info) if (r.m > 0) start = Math.min(start, ven.bi[r.lo]);
  const raw = info.map((r) => r.raw);
  const tags = [];
  if (young) tags.push(a.youngI ? 'young-by-age' : 'young-by-reserve');
  else if (a.curve) tags.push(ven.create != null ? 'older-curve-known-age' : 'older-curve-unknown-age'); else tags.push('pool');
  if (!young) tags.push(kind + ':' + (a.curve ? 'curve' : 'pool'));
  tags.push(ven.mayhem ? (a.agentBuy ? 'mayhem-agent-buy' : 'mayhem-curve') : 'not-mayhem');
  if (!young && !fb) {
    if (raw.some((x) => x < FLOOR)) tags.push('floor');
    if (raw.some((x) => x > LADCAP)) tags.push('cap');
    const c1 = raw.map((x) => Math.min(LADCAP, Math.max(FLOOR, x)));
    if (c1[1] < c1[0] || c1[2] < Math.max(c1[0], c1[1])) tags.push('monotonic');
    if (c1[2] < Math.max(c1[0], c1[1])) tags.push('third-raised-to-second');
  }
  if (!young) {
    const b = rungs.none[2];
    if (b * 1.5 > LADCAP) tags.push('x1.5-hits-cap');
    if (b < 0.10) tags.push('atLeast10-raises');
    if (b >= 0.10) tags.push('atLeast10-keeps');
  }
  if (Object.values(rungs).some((L, i) => L.some((x, j) => x !== Object.values(cap50)[i][j]))) tags.push('cap50-clips');
  if (ageSeconds !== undefined && ageSeconds < 0) tags.push('negative-age');
  if (young && a.Sq < 40e9 && a.youngI) tags.push('young-by-age-below-40');
  if (!young && a.curve && a.Sq < 40e9) tags.push('not-young-below-40');
  tags.push(a.sol > PHI * (a.Sq / 1e9) ? 'split-warning' : 'no-warning');
  return { a, ven, young, kind, info, raw, rungs, cap50, ageSeconds, start, tags };
}

function fixtureOf(r) {
  const { a, ven } = r;
  const slots = [], buys = [], prices = [];
  for (let p = r.start; p <= a.p; p++) {
    const price = WX.S1[p] / WX.T1[p];
    if (!Number.isFinite(price)) nonFinite++;
    slots.push(WX.slot[p]); buys.push(WX.buy[p] === 1 && WX.dS[p] > 0 ? '1' : '0'); prices.push(price);
  }
  const input = { venue: a.curve ? 'curve' : 'pool', quoteSlot: a.s, reserveSol: a.Sq / 1e9, amountSol: a.sol, isMayhem: !!ven.mayhem };
  if (r.ageSeconds !== undefined) input.ageSeconds = r.ageSeconds;
  input.trades = { firstSlot: slots[0] ?? null, slotDeltas: slots.map((s, i) => (i ? s - slots[i - 1] : 0)), buys: buys.join(''), priceAfter: prices };
  const expected = {
    kind: r.kind, rungs: r.rungs, cap50: r.cap50,
    analogs: r.info.map((x) => x.m), effectiveSample: r.info.map((x) => x.ne),
    splitWarning: a.sol > PHI * (a.Sq / 1e9), mayhemWarning: !!ven.mayhem,
  };
  if (r.kind === 'measured' || r.kind === 'measured-with-prior') expected.raw = r.raw;
  return { id: `${TEST}:${ven.key.slice(0, 2)}${ven.key.slice(2, 10)}:${a.s}:${a.i}`, tags: r.tags, input, expected };
}

// ---- pass 1: every pump anchor, keep only what the sampler needs
const tagLists = new Map(); let nPump = 0;
const pumpAnchors = WX.anchors.filter((a) => a.pump);
pumpAnchors.forEach((a, idx) => {
  const r = evalAnchor(a); nPump++;
  for (const t of r.tags) { let l = tagLists.get(t); if (!l) { l = []; tagLists.set(t, l); } l.push(idx); }
});
log('pump anchors', nPump, 'young mismatches', youngMismatch, 'instrumentation mismatches', infoMismatch);
if (youngMismatch) throw new Error('library young test disagrees with the reference isYoungAt for ' + youngMismatch + ' anchors');
if (infoMismatch) throw new Error('a2wInfo does not reproduce a2wAt for ' + infoMismatch + ' anchors');

// ---- choose anchors: up to PER per tag (deterministic), so every case is covered
let seed = 20261208; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
const chosen = new Set();
for (const t of [...tagLists.keys()].sort()) {
  const l = tagLists.get(t).slice(); let k = 0;
  for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
  for (const idx of l) { if (k >= PER) break; chosen.add(idx); k++; }
}
const fixtures = [...chosen].sort((x, y) => x - y).map((idx) => fixtureOf(evalAnchor(pumpAnchors[idx])));
if (nonFinite) throw new Error(nonFinite + ' trades with non-finite price in the chosen fixtures');
const tagCount = {}; for (const f of fixtures) for (const t of f.tags) tagCount[t] = (tagCount[t] || 0) + 1;
const tagAll = Object.fromEntries([...tagLists].sort().map(([t, l]) => [t, l.length]));
const meta = {
  rule: 'Ek 17 last-rung variants of AutoM-75 with the Ek 13 pump-only prior', train: TRAIN, test: TEST, q: Q, H, n0: 10, horizonSlots: HS3,
  variants: { none: 'VAR.a (unchanged)', x1_5: 'VAR.b (x 1.5)', atLeast10: 'VAR.f (>= 10%)' }, caps: { rungs: LADCAP, cap50: CAP50 }, youngLadder: W75,
  generatedBy: 'tools/export-golden.mjs (reference code in tools/reference.mjs, copied from olcu-backtest2.mjs and olcu-ek20.mjs)',
  priorFile: `prior/prior-pump-${TRAIN}.json`, pumpAnchors: nPump, fixtures: fixtures.length, tagsInFixtures: tagCount, tagsInWindow: tagAll,
};
if (!args.includes('--no-write')) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, zlib.gzipSync(JSON.stringify({ meta, fixtures }), { level: 9 }));
  log('wrote', OUT, fs.statSync(OUT).size, 'bytes,', fixtures.length, 'fixtures');
}
log('tags in fixtures', JSON.stringify(tagCount));
log('tags in window', JSON.stringify(tagAll));

// ---- optional: run the TypeScript library on every pump anchor (not just the fixtures)
if (args.includes('--check-all')) {
  const lib = await import(pathToFileURL(path.join(here, '../../src/rule/index.ts')).href);
  const runs = {
    'default (x1.5)': { ref: (r) => r.rungs.x1_5, opts: {} },
    'none': { ref: (r) => r.rungs.none, opts: { lastRung: { kind: 'none' } } },
    'atLeast 10%': { ref: (r) => r.rungs.atLeast10, opts: { lastRung: { kind: 'atLeast', min: 0.1 } } },
  };
  const stat = Object.fromEntries(Object.keys(runs).map((k) => [k, { anchorsWithDiff: 0, maxDiff: 0, kindMismatch: 0 }]));
  const capStat = { anchorsWithDiff: 0, maxDiff: 0 };
  let n = 0, warnBad = 0;
  for (const a of pumpAnchors) {
    const r = evalAnchor(a), f = fixtureOf(r);
    const t = f.input.trades; let s = t.firstSlot;
    const trades = t.priceAfter.map((price, i) => { s += t.slotDeltas[i]; return { slot: s, isBuy: t.buys[i] === '1', priceAfter: price }; });
    const base = { ...f.input, trades, prior: priorJ };
    for (const [name, run] of Object.entries(runs)) {
      const res = lib.ladderFor({ ...base, ...run.opts }), exp = run.ref(r), st = stat[name];
      let d = 0; for (let j = 0; j < 3; j++) d = Math.max(d, Math.abs(res.rungs[j] - exp[j]));
      if (d > 0) st.anchorsWithDiff++; st.maxDiff = Math.max(st.maxDiff, d);
      if (res.kind !== r.kind) st.kindMismatch++;
      if (name === 'default (x1.5)') {
        if (res.warnings.includes('split-suggested') !== f.expected.splitWarning || res.warnings.includes('mayhem-curve') !== f.expected.mayhemWarning) warnBad++;
        const c = lib.capLadder(res.rungs, 0.5).rungs; let dc = 0; for (let j = 0; j < 3; j++) dc = Math.max(dc, Math.abs(c[j] - r.cap50.x1_5[j]));
        if (dc > 0) capStat.anchorsWithDiff++; capStat.maxDiff = Math.max(capStat.maxDiff, dc);
      }
    }
    n++;
  }
  log('check-all: library vs reference on', n, 'pump anchors of', TEST, '(prior from', TRAIN + ')');
  for (const [k, v] of Object.entries(stat)) log('  ', k, JSON.stringify(v));
  log('   capLadder(default, 50%) vs reference rungCap 0.5:', JSON.stringify(capStat), 'warning mismatches', warnBad);
}
