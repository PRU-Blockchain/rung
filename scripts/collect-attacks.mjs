#!/usr/bin/env node
// Collects the JSON lines the attack tests (programs/rung/tests/attacks.rs)
// wrote to target/attacks/*.jsonl into docs/attacks/results.json, and prints
// one compact line per result (the numbers docs/ATTACKS.md quotes).
//
//   cargo +stable test -p rung --test attacks -- --nocapture
//   node scripts/collect-attacks.mjs
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "target", "attacks");
const out = join(root, "docs", "attacks", "results.json");

const files = readdirSync(src).filter((f) => f.endsWith(".jsonl")).sort();
const scenarios = {};
for (const f of files) {
  const rows = readFileSync(join(src, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  scenarios[f.replace(/\.jsonl$/, "")] = rows;
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ generated_by: "programs/rung/tests/attacks.rs + scripts/collect-attacks.mjs", scenarios }, null, 2) + "\n");
console.log(`wrote ${out}: ${Object.entries(scenarios).map(([k, v]) => `${k} ${v.length}`).join(", ")}`);

if (process.argv.includes("--markdown")) {
  markdown(scenarios);
  process.exit(0);
}

// --doc: rewrites the tables of docs/ATTACKS.md between `<!-- attacks:KEY -->` and
// `<!-- /attacks:KEY -->` (KEY = a section of the --markdown output, spaces as dashes).
if (process.argv.includes("--doc")) {
  const lines = [];
  const log = console.log;
  console.log = (x = "") => lines.push(String(x));
  markdown(scenarios);
  console.log = log;
  const sections = {};
  let key = null;
  for (const l of lines) {
    if (l.startsWith("### ")) key = l.slice(4).trim().replace(/[^a-z0-9]+/gi, "-");
    else if (key) (sections[key] ??= []).push(l);
  }
  const doc = join(root, "docs", "ATTACKS.md");
  let text = readFileSync(doc, "utf8");
  text = text.replace(/<!-- attacks:([\w-]+)(?: (summary))? -->[\s\S]*?<!-- \/attacks:\1 -->/g, (_, k, only) => {
    let body = sections[k];
    if (!body) throw new Error(`no section ${k}`);
    if (only) body = body.slice(0, body.findIndex((l) => l.startsWith("pushes tried")));
    return `<!-- attacks:${k}${only ? " summary" : ""} -->\n${body.join("\n").trim()}\n<!-- /attacks:${k} -->`;
  });
  writeFileSync(doc, text);
  console.log(`tables written into ${doc}`);
  process.exit(0);
}

// --- the tables of docs/ATTACKS.md ------------------------------------------------------------
function markdown(sc) {
  const s = (lamports, d = 5) => (lamports === null || lamports === undefined ? "-" : (Number(lamports) / 1e9).toFixed(d));
  const p = (x, d = 2) => `${Number(x).toFixed(d)}%`;
  const venue = (r) => (r.fixture === "pump" ? "curve" : "pool");
  const rule = (r) => r.rule.rule.replace(" (<$1M)", "").replace(" (<$10M)", "");
  const over = (o) => `${s(o.victim_overpaid_lamports)} (${p(o.victim_overpaid_pct)})`;
  const lvl = (o) => (o.victim_filled ? (o.victim_level === null ? "filled" : `L${o.victim_level}`) : "not filled");
  const pays = (res) => res.best.victim_filled && res.best.attacker_profit_lamports > 0;
  const bestCells = (res) =>
    pays(res)
      ? [`yes`, s(res.best.attacker_profit_lamports), s(res.best.front_run_lamports, 3), over(res.best)]
      : [`no`, `${s(res.best.attacker_profit_lamports)} (least loss)`, s(res.best.front_run_lamports, 3), "0 (no attack pays)"];
  const maxCells = (res) => [s(res.x_max_lamports, 3), lvl(res.at_x_max), over(res.at_x_max), s(res.at_x_max.attacker_profit_lamports)];
  const table = (head, rows) => {
    console.log(`| ${head.join(" | ")} |`);
    console.log(`|${head.map(() => "---").join("|")}|`);
    for (const r of rows) console.log(`| ${r.join(" | ")} |`);
    console.log("");
  };
  const searchHead = ["Venue", "Size (SOL)", "Rule", "Attack pays?", "Attacker's best profit (SOL)", "Front-run at best (SOL)", "Victim overpaid at the attacker's best, SOL (%)", "Largest front-run the limit lets fill (SOL)", "Fill", "Victim overpaid there, SOL (%)", "Attacker's result there (SOL)"];
  const searchRow = (r) => [venue(r), Number(r.amount_sol).toFixed(3), rule(r), ...bestCells(r.result), ...maxCells(r.result)];
  const rows = (name, pred = () => true) => (sc[name] || []).filter((r) => r.kind !== "venue" && pred(r));

  console.log("### venues\n");
  const venues = new Map();
  for (const rs of Object.values(sc)) for (const r of rs) if (r.kind === "venue") venues.set(r.info.fixture, r.info);
  table(
    ["Venue", "Mint", "Snapshot slot", "Quote reserve (SOL)", "Market cap (SOL)", "Below $1M while SOL is below", "Table tier(s) run", "Round trip of 1 SOL costs"],
    [...venues.values()].map((i) => [i.venue, `\`${i.mint}\``, i.slot, (i.quote_reserve_lamports / 1e9).toFixed(2), i.market_cap_sol.toFixed(1), `$${Math.round(i.below_1m_usd_while_sol_usd_below)}`, i.market_cap_tiers_for_sol_50_to_2000_usd.join(", "), `${s(i.round_trip_1_sol_cost_lamports)} SOL (${p(i.round_trip_1_sol_cost_pct, 3)})`]),
  );

  console.log("### s1\n");
  table(searchHead, rows("s1_classic_sandwich").map(searchRow));

  console.log("### s2 ladder\n");
  table(
    ["Venue", "Size (SOL)", "Rule", "Device opens", "Push (SOL)", "Attack pays?", "Attacker's best profit (SOL)", "Add-on front-run at best (SOL)", "Victim overpaid at the attacker's best, SOL (%)", "Largest add-on (SOL)", "Fill", "Victim overpaid there, SOL (%)", "Attacker's result there (SOL)", "Same with hold 3 / 7 / 11"],
    rows("s2_push_and_hold", (r) => r.result && r.variant.startsWith("push so that")).map((r) => {
      const res = r.result;
      if (res.reachable === false) return [venue(r), r.amount_sol.toFixed(3), rule(r), r.variant.match(/level (\d)/)[1], "-", "unreachable", "", "", "", "", "", "", "", ""];
      const same = r.holds.every((h) => h.outcome.attacker_profit_lamports === r.holds[0].outcome.attacker_profit_lamports && h.outcome.victim_tokens === r.holds[0].outcome.victim_tokens);
      const atBest = r.holds[0].outcome;
      return [venue(r), r.amount_sol.toFixed(3), rule(r), `L${r.variant.match(/level (\d)/)[1]}`, s(r.push_lamports, 3), ...bestCells(res), ...maxCells(res), same ? `same (fill ${lvl(atBest)} at slot +${atBest.victim_fill_slot - r.sign_slot})` : "differs"];
    }),
  );
  console.log("### s2 give up\n");
  table(
    ["Venue", "Size (SOL)", "Rule", "Push (SOL)", "Hold (slots)", "Attacker's result (SOL)", "Victim then", "Victim overpaid, SOL (%)"],
    rows("s2_push_and_hold", (r) => r.attacker).map((r) => [venue(r), r.amount_sol.toFixed(3), rule(r), s(r.push_lamports, 3), r.hold_slots, s(r.attacker.attacker_profit_lamports), r.victim_after ? `fills at L${r.victim_after.level}, slot +${r.victim_after.slot_offset}` : "does not fill", r.victim_after ? `${s(r.victim_after.overpaid_lamports)} (${p(r.victim_after.overpaid_pct, 3)})` : "-"]),
  );
  console.log("### s2 B\n");
  table(searchHead, rows("s2_push_and_hold", (r) => !r.rule.kind.startsWith("rung")).map(searchRow));

  console.log("### s3\n");
  table(
    ["Venue", "Size (SOL)", "Rule", "Back-run only: attacker's gain beyond a no-victim sale (SOL)", "Victim overpaid (back-run only)", "With a front-run: attack adds profit?", "Best gain beyond a no-victim sale (SOL)", "Front-run at best (SOL)", "Victim overpaid at best, SOL (%)", "Largest front-run (SOL)", "Victim overpaid there, SOL (%)"],
    rows("s3_sell_into_the_rise").map((r) => {
      const res = r.result;
      const z = res.front_run_zero;
      const adds = res.best.victim_filled && res.best.attacker_profit_lamports > z.attacker_profit_lamports;
      return [venue(r), r.amount_sol.toFixed(3), rule(r), s(z.attacker_profit_lamports), over(z), adds ? "yes" : "no", adds ? s(res.best.attacker_profit_lamports) : s(z.attacker_profit_lamports), adds ? s(res.best.front_run_lamports, 3) : "0", adds ? over(res.best) : over(z), s(res.x_max_lamports, 3), over(res.at_x_max)];
    }),
  );

  const pushed = (name, label) => {
    console.log(`### ${label}\n`);
    const out = [];
    for (const r of rows(name, (r) => r.result && r.result.tried)) {
      const res = r.result;
      const tried = res.tried.filter((t) => typeof t.result !== "string");
      const best = res.best;
      const b = best.result;
      let worst = null;
      for (const t of tried) for (const o of [t.result.best, t.result.at_x_max]) if (o.victim_filled && (!worst || o.victim_overpaid_pct > worst.o.victim_overpaid_pct)) worst = { t, o };
      out.push([
        venue(r), Number(r.amount_sol).toFixed(3), rule(r), s(res.largest_push_device_follows_lamports, 3),
        s(best.push_before_record_lamports, 3), pays(b) ? "yes" : "no", s(b.best.attacker_profit_lamports), s(b.best.front_run_lamports, 3), pays(b) ? over(b.best) : "0 (no attack pays)",
        worst ? `${over(worst.o)} with push ${s(worst.t.push_before_record_lamports, 3)} + ${s(worst.o.front_run_lamports, 3)}` : "-", worst ? s(worst.o.attacker_profit_lamports) : "-",
      ]);
    }
    table(["Venue", "Size (SOL)", "Rule", "Largest push the device follows (SOL)", "Best push (SOL)", "Attack pays?", "Attacker's best profit (SOL)", "Add-on front-run at best (SOL)", "Victim overpaid at the attacker's best, SOL (%)", "Most the victim overpaid in any trial, SOL (%), with push + front-run (SOL)", "Attacker's result in that trial (SOL)"], out);
    console.log("pushes tried:\n");
    table(
      ["Venue", "Size (SOL)", "Rule", "Push (SOL)", "Device", "Attacker's best (SOL)", "Victim overpaid at it", "Largest add-on (SOL)", "Victim overpaid there", "Attacker there (SOL)"],
      rows(name, (r) => r.result && r.result.tried).flatMap((r) =>
        r.result.tried.map((t) =>
          typeof t.result === "string"
            ? [venue(r), Number(r.amount_sol).toFixed(3), rule(r), s(t.push_before_record_lamports, 3), t.device_at_landing, t.result, "", "", "", ""]
            : [venue(r), Number(r.amount_sol).toFixed(3), rule(r), s(t.push_before_record_lamports, 3), t.device_at_landing, s(t.result.best.attacker_profit_lamports), t.result.best.victim_filled ? over(t.result.best) : "not filled", s(t.result.x_max_lamports, 3), t.result.at_x_max.victim_filled ? over(t.result.at_x_max) : "not filled", s(t.result.at_x_max.attacker_profit_lamports)],
        ),
      ),
    );
  };

  console.log("### s4 a b c and B\n");
  table(["Variant", ...searchHead], rows("s4_leader_holds_the_buy", (r) => r.result && r.result.best && !r.result.tried).map((r) => [r.variant.split(":")[0].replace("held plain buy landed late with the leader's trades around it", "B held"), ...searchRow(r)]));
  pushed("s4_leader_holds_the_buy", "s4 b' pushed record");

  console.log("### s5a\n");
  table(
    ["Venue", "Size (SOL)", "Rule", "Push before the same-slot record (SOL)", "Record's quote reserve / seen (×)", "Victim fills?", "Reference used", "Attack pays?", "Attacker's best (SOL)", "Victim overpaid at best", "Largest front-run (SOL)", "Victim overpaid there"],
    rows("s5_same_slot_and_pushed_reference", (r) => r.variant.startsWith("5a")).map((r) => {
      const res = r.result;
      const z = res.front_run_zero;
      return [venue(r), Number(r.amount_sol).toFixed(3), rule(r), s(r.push_before_record_lamports, 3), (r.record_quote_reserve / r.seen_quote_reserve).toFixed(3), z.victim_filled ? "yes" : `no (${z.victim_error})`, z.victim_filled ? `fallback (reference slot ${z.victim_reference_slot}), L${z.victim_level}` : "-", pays(res) ? "yes" : "no", s(res.best.attacker_profit_lamports), pays(res) ? over(res.best) : "0", s(res.x_max_lamports, 3), res.at_x_max.victim_filled ? over(res.at_x_max) : "-"];
    }),
  );
  pushed("s5_same_slot_and_pushed_reference", "s5b pushed record previous slot");
  console.log("### s5 B\n");
  table(searchHead, rows("s5_same_slot_and_pushed_reference", (r) => r.rule && !r.rule.kind.startsWith("rung")).map(searchRow));

  console.log("### s6\n");
  table(
    ["Venue", "Variant", "Slots tried (offset from sign slot)", "Cancelled buy filled?", "Buy valid until", "Close possible from", "Close under the old rule (record slot + 332)", "Attacker's fees (lamports)"],
    rows("s6_cancel_revival").map((r) => [r.fixture === "pump" ? "curve" : "pool", r.variant, r.attempts.map((a) => `+${a.slot_offset}`).join(", "), r.cancelled_buy_filled ? "YES" : "no", `+${r.valid_until_offset}`, `+${r.close_opens_at_offset}`, `${r.close_under_the_old_rule_offset >= 0 ? "+" : ""}${r.close_under_the_old_rule_offset}`, r.attacker_fees_lamports]),
  );
  console.log("### s7\n");
  table(
    ["Size (SOL)", "Attacker's cost per blocked order (lamports)", "of which signature fee", "Buy on a bundle road", "Buy as an ordinary transaction", "Victim takes the lamports back (transfer_with_seed)", "Same order fills afterwards", "Tokens vs no attack"],
    rows("s7_prefunded_temporary_account").map((r) => [(r.amount_lamports / 1e9).toFixed(3), r.attacker_cost_lamports, r.attacker_signature_fee_lamports, `not included (${r.victim_buy_on_bundle_road.error})`, `fails, victim pays ${r.victim_buy_as_plain_transaction.victim_paid_lamports} lamports fee, nothing else moves`, `${r.victim_recovers_lamports_with_transfer_with_seed} lamports for a ${r.victim_recovery_fee_lamports} lamport fee`, r.same_order_fills_after_recovery ? "yes" : "no", r.tokens_after_recovery === r.tokens_no_attack ? "equal" : `${r.tokens_after_recovery} vs ${r.tokens_no_attack}`]),
  );
}

// --- the compact view -------------------------------------------------------------------------
const f = (x, d = 4) => (x === null || x === undefined ? "-" : Number(x).toFixed(d));
const o = (r) => (r ? `fill=${r.victim_filled ? `L${r.victim_level ?? "-"}` : "no"} over=${f(r.victim_overpaid_sol, 5)}(${f(r.victim_overpaid_pct, 2)}%) atk=${f(r.attacker_profit_sol, 5)} x=${f(r.front_run_sol, 3)}` : "-");
for (const [name, rows] of Object.entries(scenarios)) {
  console.log(`\n== ${name}`);
  for (const r of rows) {
    if (r.kind === "venue") {
      console.log(`  venue ${r.info.venue}: mcap ${f(r.info.market_cap_sol, 1)} SOL, quote ${f(r.info.quote_reserve_lamports / 1e9, 2)} SOL, round trip 1 SOL ${f(r.info.round_trip_1_sol_cost_pct, 3)}%, tiers ${r.info.market_cap_tiers_for_sol_50_to_2000_usd.join(" / ")}`);
      continue;
    }
    const head = `  ${r.fixture} ${r.size ?? ""} ${r.amount_sol ?? ""} | ${r.rule?.rule ?? ""} | ${r.variant}`;
    const res = r.result;
    if (res && res.best && res.result === undefined && res.tried === undefined) {
      console.log(`${head}\n      best: ${o(res.best)} | at x_max ${f(res.x_max_sol, 3)}: ${o(res.at_x_max)} | x=0: ${o(res.front_run_zero)} | pays=${res.attack_pays}`);
    } else if (res && res.tried) {
      console.log(`${head} | largest push ${f(res.largest_push_device_follows_sol, 3)}`);
      for (const t of res.tried) {
        if (typeof t.result === "string") console.log(`      push ${f(t.push_before_record_lamports / 1e9, 3)}: ${t.result} (${t.device_at_landing})`);
        else console.log(`      push ${f(t.push_before_record_sol, 3)} [${t.device_at_landing}]: best ${o(t.result.best)} | at x_max: ${o(t.result.at_x_max)}`);
      }
    } else if (r.attacker) {
      console.log(`${head} hold ${r.hold_slots}: attacker ${o(r.attacker)} | victim after: ${JSON.stringify(r.victim_after)}`);
    } else if (res) {
      console.log(`${head}: ${JSON.stringify(res)}`);
    } else {
      const { scenario, ...rest } = r;
      console.log(`  ${JSON.stringify(rest)}`);
    }
    if (r.holds) for (const h of r.holds) console.log(`      hold ${h.hold_slots}: ${o(h.outcome)}`);
  }
}
