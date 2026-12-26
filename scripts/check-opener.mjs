// How much of each line move is left by our first snapshot? Research only: nothing reads its output.
//
//   node scripts/build-ledger.mjs && node scripts/check-opener.mjs
//
// v4's backtest bets CFBD's opener, but picks are really posted at our first snapshot. This splits the
// move on v4's 2026 picks at that snapshot, on DraftKings' line throughout, and replays v4 the way
// record-picks works (a pick locks at the first snapshot where it qualifies).

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { picksFor, summarize } from "./move-model.mjs";

const M = createRequire(import.meta.url)("../model.js");
const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8"));
const { c, threshold } = read("backtest-v4.json");
const { games } = read("ledger-2026.json");

const rows = games.filter((g) => g.completed && g.cfbd?.dkOpen != null && g.cfbd?.dkClose != null).map((g) => {
  const flags = M.trustFlags({ ...g, homeTeam: g.home, awayTeam: g.away, season: 2026 }, { home: g.rebuilt.homeQb, away: g.rebuilt.awayQb });
  // CFBD can swap home and away at a neutral site after we've snapshotted a game (UCLA–Indiana, week 14).
  // Snapshots from before the swap have the model margin mirrored too, so turn both around.
  const snapshots = (g.snapshots ?? []).filter((s) => s.books?.draftkings?.homeLine != null && s.model && s.median != null).map((s) => {
    const swapped = Math.abs(s.model.margin) > 1 && Math.abs(s.model.margin + g.rebuilt.margin) < 0.5;
    const sign = swapped ? -1 : 1;
    return { at: s.at, version: s.model.version, swapped, dk: sign * s.books.draftkings.homeLine, median: sign * s.median, margin: sign * s.model.margin };
  });
  return { id: g.id, g, season: 2026, week: g.week, margin: g.homePoints - g.awayPoints, model: g.rebuilt.margin, flags,
    open: g.cfbd.dkOpen, close: g.cfbd.dkClose, snapshots };
});
for (const r of rows.filter((r) => r.snapshots.some((s) => s.swapped))) console.log(`Home/away swapped: week ${r.week}, ${r.g.away} @ ${r.g.home}`);

const f2 = (v) => (v == null ? "–" : v.toFixed(2));
const show = (label, moves) => { const s = summarize(moves.map((move) => ({ move }))); console.log(`${label.padEnd(36)} n ${s.picks}  avg ${f2(s.move)}  lower ${f2(s.lower)}`); };

const byId = new Map(rows.map((r) => [r.id, r]));
const picks = picksFor(rows, c, threshold).map((p) => ({ ...p, r: byId.get(p.id) })).filter((p) => p.r.snapshots.length);
console.log(`\nv4's test picks with a snapshot (weeks 7+):`);
show("  opener to close", picks.map((p) => (p.r.open - p.r.close) * p.side));
show("  opener to our first snapshot", picks.map((p) => (p.r.open - p.r.snapshots[0].dk) * p.side));
show("  our first snapshot to close", picks.map((p) => (p.r.snapshots[0].dk - p.r.close) * p.side));

const live = rows.flatMap((r) => {
  for (const s of r.snapshots) {
    if (s.version !== "v3") continue; // v2 margins, from the first evening only
    const [p] = picksFor([{ ...r, model: s.margin, open: s.median }], c, threshold);
    if (p) return [{ ...p, move: (s.dk - r.close) * p.side, days: (Date.parse(r.g.start) - Date.parse(s.at)) / 864e5 }];
  }
  return [];
});
const l = summarize(live);
console.log(`\nv4 posted at our snapshots (weeks 7+): ${l.w}-${l.l}-${l.push}`);
show("  posted line to close", live.map((p) => p.move));
// Lines for the next week's biggest games go up midweek, before this week's games are played.
const early = live.filter((p) => p.days > 6.9), record = (a) => { const t = summarize(a); return `${t.w}-${t.l}-${t.push}`; };
show(`  locked the week before (${record(early)})`, early.map((p) => p.move));
show(`  locked the same week (${record(live.filter((p) => !early.includes(p)))})`, live.filter((p) => !early.includes(p)).map((p) => p.move));

const clv = Object.values(read("picks-2026.json").weeks).flatMap((w) => w.picks).filter((p) => p.model === "v3" && p.cat === "spread" && p.clvClose != null);
console.log("\nLive v3 spread picks, posted line to close:");
show("  as recorded", clv.map((p) => p.clvClose));
const swappedIds = new Set(rows.filter((r) => r.snapshots.some((s) => s.swapped)).map((r) => r.id));
show("  with swapped games set to 0", clv.map((p) => (swappedIds.has(p.gameId) ? 0 : p.clvClose)));
