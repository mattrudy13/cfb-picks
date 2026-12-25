// Model v4's pick rule: predict how far the line will move from the opener to the close, and bet the
// games where that move is largest. Rules and reasons are in SPEC.md, "Model v4". Pure functions on game
// rows, so backtest-v4.mjs scores past seasons and 2026 with the same code.
//
// A row is one game: { id, season, week, margin, open, close, model, flags }, with the signs from
// model.js (`margin` and `model` are home − away; `open` and `close` are the home team's line).

import { createRequire } from "node:module";
const M = createRequire(import.meta.url)("../model.js");

export const THRESHOLDS = [0.25, 0.5, 0.75, 1, 1.5, 2];
export const MIN_POOLED_PICKS = 200; // about 50 a season
export const MIN_TEST_PICKS = 40;
const Z_95_ONE_SIDED = 1.645;        // the same bound record-picks.mjs uses to make v3 official
const SPREAD_PRICE = -110;

const gapOf = (r) => r.model + r.open;        // model margin minus the market's at the opener
const moveOf = (r) => r.open - r.close;       // line move toward the home team

// How much of the model's gap the market closes, by game type.
export const fitMove = (rows) => M.leastSquares(rows.map((r) => M.trustRow(gapOf(r), r.flags)), rows.map(moveOf));

// Every game whose predicted move is at least x points, on the side of the move, bet at the opener.
// v3's rule has the same form (its trust factor times the gap), so this also reruns v3.
export function picksFor(rows, c, x) {
  return rows.flatMap((r) => {
    const predicted = M.trustFactor(c, r.flags) * gapOf(r);
    if (Math.abs(predicted) < x) return [];
    const side = predicted > 0 ? 1 : -1;
    const grade = (line) => { const m = (r.margin + line) * side; return m > 0 ? "W" : m < 0 ? "L" : "P"; };
    return [{ id: r.id, season: r.season, week: r.week, flags: r.flags, side, predicted: Math.abs(predicted),
      move: moveOf(r) * side, result: grade(r.open), resultClose: grade(r.close) }];
  });
}

export function summarize(picks) {
  const n = picks.length;
  const count = (k, v) => picks.filter((p) => p[k] === v).length;
  const w = count("result", "W"), l = count("result", "L"), wc = count("resultClose", "W"), lc = count("resultClose", "L");
  const move = n ? M.mean(picks.map((p) => p.move)) : null;
  const sd = n > 1 ? Math.sqrt(picks.reduce((s, p) => s + (p.move - move) ** 2, 0) / (n - 1)) : null;
  return {
    picks: n, move, sd, lower: sd == null ? null : move - Z_95_ONE_SIDED * sd / Math.sqrt(n),
    w, l, push: n - w - l,
    ats: w + l ? w / (w + l) : null,
    atsClose: wc + lc ? wc / (wc + lc) : null,
    roi: w + l ? (w * M.payout(SPREAD_PRICE) - l) / (w + l) : null,
  };
}

// Out-of-fold picks: each season scored with coefficients fit only on the seasons before it.
export function walkForward(rows, seasons, xs = THRESHOLDS) {
  return seasons.map((season) => {
    const c = fitMove(rows.filter((r) => r.season < season));
    const test = rows.filter((r) => r.season === season);
    return { season, c, picksByX: new Map(xs.map((x) => [x, picksFor(test, c, x)])) };
  });
}

// The threshold with the largest average move among those with enough picks to trust it.
export function chooseX(table) {
  const enough = table.filter((t) => t.picks >= MIN_POOLED_PICKS);
  return enough.length
    ? enough.reduce((a, b) => (b.move > a.move ? b : a)).x
    : table.reduce((a, b) => (b.picks > a.picks ? b : a)).x;
}

export const passes = (s) => s.picks >= MIN_TEST_PICKS && s.lower > 0;
