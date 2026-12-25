// Model v4 backtest (predict the line move). The rules are in SPEC.md ("Model v4") and were written
// before this was run. Two steps, so 2026 can't leak into the choices:
//
//   node scripts/backtest-v4.mjs --fit    # 2021–2025 only: coefficients and threshold → data/backtest-v4.json
//   (commit that file)
//   node scripts/backtest-v4.mjs --test   # scores 2026 once with the committed numbers and adds the result
//
// --fit never opens a 2026 file. --test refuses to run on an uncommitted fit, or a second time.

import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fitMove, picksFor, summarize, walkForward, chooseX, passes, THRESHOLDS } from "./move-model.mjs";

const require = createRequire(import.meta.url);
const M = require("../model.js");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join("data", "backtest-v4.json");
const readData = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", f), "utf8"));
const read = (f) => readData(path.join("raw", f));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

const HOLDOUT = 2026;
const FIT_YEARS = range(2021, 2025);      // CFBD's opening lines start in 2021
const FOLD_YEARS = range(2022, 2025);
const WEEK_BUCKETS = [[0, 3], [4, 6], [7, 9], [10, 20]];
const TERMS = ["base", "G5 vs G5", "Power 4 vs G5", "QB change", "week ≤ 6"];

const mode = process.argv[2];
if (!["--fit", "--test"].includes(mode)) throw new Error("Pass --fit or --test (see the top of this file)");
const saved = fs.existsSync(path.join(ROOT, OUT)) ? readData("backtest-v4.json") : null;
if (saved?.test) throw new Error(`${OUT} already has the 2026 result. The test is run once, and the fit is fixed after it.`);
if (mode === "--test") {
  if (!saved) throw new Error("Run --fit and commit it first");
  // Exits nonzero (and throws) if the file isn't in the last commit exactly as it is on disk.
  try {
    execFileSync("git", ["cat-file", "-e", `HEAD:${OUT}`], { cwd: ROOT, stdio: "ignore" });
    execFileSync("git", ["diff", "--quiet", "HEAD", "--", OUT], { cwd: ROOT, stdio: "ignore" });
  } catch { throw new Error(`Commit ${OUT} before running --test`); }
}

// ---- v3's live margin, walk-forward (same as backtest-v3.mjs's "bothQb") ----

const LAST = mode === "--fit" ? HOLDOUT - 1 : HOLDOUT;
const { elo: eloP, margin: marginP, ppa: ppaP, successRate: srP } = readData("backtest-v2.json").settings;
const v3 = readData("backtest-v3.json").live;
assert.equal(v3.variant, "bothQb");

const seasons = range(2015, LAST).map((season) => ({ season, games: read(`games-${season}.json`) }));
const passing = Object.fromEntries(range(2016, LAST).map((y) => [y, read(`passing-${y}.json`)]));
const eff = M.efficiencyIndex(range(2015, LAST).flatMap((y) => read(`advanced-${y}.json`)));
const contexts = Object.fromEntries(range(2016, LAST).map((y) => [y,
  M.priorContext(read(`games-${y}.json`), read(`returning-${y}.json`), read(`talent-${y}.json`), y >= 2021 ? read(`portal-${y}.json`) : [])]));
const lines = new Map(range(2021, LAST).flatMap((y) => read(`lines-${y}.json`)).map((l) => [l.id, l.lines]));

const isFbsGame = (g) => g.homeClassification === "fbs" && g.awayClassification === "fbs";
const gamesIn = (ys) => seasons.filter((s) => ys.includes(s.season)).flatMap((s) => M.completedGames(s.games)).filter(isFbsGame);

const elo = M.runElo(seasons, eloP);
// Rows for every game with an opener and a close. lag 1 ignores each team's latest week (the cautious version).
function rowsFor(lag) {
  const run = (valueOf, p) => M.runSeries(seasons, { valueOf, p, lag, priorFor: M.fittedPrior(contexts, p) }).pre;
  const qb = M.qbSeries(seasons, passing, lag);
  const inputs = [lag ? elo.preLag : elo.pre, run((g) => g.margin, marginP), run((g) => eff(g, "ppa"), ppaP),
    run((g) => eff(g, "successRate"), srP), qb];
  return range(2021, LAST).flatMap((s) => {
    const fit = gamesIn(range(2016, s - 1));
    const coef = M.leastSquares(fit.map((g) => M.blendRow(g, inputs)), fit.map((g) => g.margin));
    return gamesIn([s]).flatMap((g) => {
      const ls = lines.get(g.id) ?? [];
      const open = M.lineValue(ls, "spreadOpen"), close = M.lineValue(ls, "spread");
      if (open == null || close == null) return [];
      return [{ id: g.id, season: s, week: g.week, margin: g.margin, open, close,
        model: M.dot(coef, M.blendRow(g, inputs)), flags: M.trustFlags(g, qb.get(g.id)) }];
    });
  });
}
const rows = rowsFor(0), cautiousRows = rowsFor(1);

// ---- Reporting ----

const GAME_TYPES = {
  "Power 4 vs Power 4": (f) => !f[0] && !f[1], "Power 4 vs G5": (f) => f[1], "G5 vs G5": (f) => f[0], "QB change": (f) => f[2],
};
// One season scored with fixed coefficients and threshold.
function score(season, c, x) {
  const of = (rs) => rs.filter((r) => r.season === season);
  const picks = picksFor(of(rows), c, x);
  const startPicks = picksFor(of(rows).filter((r) => r.week >= v3.startWeek), v3.trust, v3.threshold);
  return {
    season, games: of(rows).length, ...summarize(picks),
    cautious: summarize(picksFor(of(cautiousRows), c, x)),
    byWeek: WEEK_BUCKETS.map(([a, b]) => ({ weeks: [a, b], ...summarize(picks.filter((p) => p.week >= a && p.week <= b)) })),
    byType: Object.entries(GAME_TYPES).map(([type, is]) => ({ type, ...summarize(picks.filter((p) => is(p.flags))) })),
    v3: summarize(startPicks),
  };
}

const pct = (v) => (v == null ? "–" : (100 * v).toFixed(1) + "%");
const f2 = (v) => (v == null ? "–" : v.toFixed(2));
const line = (label, s) => console.log(`${String(label).padEnd(20)} ${String(s.picks).padStart(4)} picks  move ${f2(s.move)} (sd ${f2(s.sd)}, lower ${f2(s.lower)})  ATS ${s.w}-${s.l}-${s.push} ${pct(s.ats)}  @close ${pct(s.atsClose)}  ROI ${pct(s.roi)}`);
function report(r) {
  line(`${r.season} v4`, r);
  line("  cautious", r.cautious);
  for (const b of r.byWeek) line(`  weeks ${b.weeks.join("–")}`, b);
  for (const t of r.byType) line(`  ${t.type}`, t);
  line("  v3 for comparison", r.v3);
}
const save = (out) => fs.writeFileSync(path.join(ROOT, OUT), JSON.stringify(out, null, 1) + "\n");

if (mode === "--fit") {
  const folds = walkForward(rows, FOLD_YEARS);
  const cautiousPicks = (x) => folds.flatMap((f) => picksFor(cautiousRows.filter((r) => r.season === f.season), f.c, x));
  const table = THRESHOLDS.map((x) => ({
    x, ...summarize(folds.flatMap((f) => f.picksByX.get(x))),
    seasons: folds.map((f) => ({ season: f.season, ...summarize(f.picksByX.get(x)) })),
    cautious: summarize(cautiousPicks(x)),
  }));
  const threshold = chooseX(table);
  const c = fitMove(rows);
  save({ fitAt: new Date().toISOString(), fitSeasons: FIT_YEARS, games: rows.length, terms: TERMS, c, threshold,
    folds: folds.map(({ season, c }) => ({ season, c })), walkForward: table });

  console.log(`Fit on ${rows.length} games, ${FIT_YEARS[0]}–${FIT_YEARS.at(-1)}\n\nWalk-forward ${FOLD_YEARS[0]}–${FOLD_YEARS.at(-1)}, pooled:`);
  for (const t of table) line(`X = ${t.x}${t.x === threshold ? "  ← chosen" : ""}`, t);
  console.log("\nCoefficients by fold:");
  for (const f of folds) console.log(`${f.season}: ${f.c.map(f2).join(", ")}`);
  console.log(`${HOLDOUT}: ${c.map(f2).join(", ")}   (${TERMS.join(", ")})`);
  // The same report --test prints, on a season already used, so its code has run before 2026 is scored.
  console.log("\nRehearsal of the test report on 2025, with its own fold's coefficients:");
  report(score(2025, folds.at(-1).c, threshold));
} else {
  // Check the setup before scoring anything: the committed fit still reproduces, and the 2026 margins
  // are the ones the live site shows.
  fitMove(rows.filter((r) => r.season < HOLDOUT)).forEach((v, i) =>
    assert.ok(Math.abs(v - saved.c[i]) < 1e-9, "2021–2025 no longer gives the committed coefficients"));
  const site = new Map(readData(`${HOLDOUT}.json`).games.map((g) => [g.id, g.modelMargin]));
  for (const r of rows.filter((r) => r.season === HOLDOUT)) {
    assert.ok(Math.abs(r.model - site.get(r.id)) < 1e-6, `Game ${r.id}: margin differs from the live site's`);
  }
  const result = score(HOLDOUT, saved.c, saved.threshold);
  save({ ...saved, test: { testedAt: new Date().toISOString(), pass: passes(result), ...result } });
  report(result);
  console.log(`\n${passes(result) ? "PASS" : "FAIL"}: needs ≥ 40 picks and a lower bound above 0`);
}
