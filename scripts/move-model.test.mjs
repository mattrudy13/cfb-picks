// Tests for v4's pick rule (scripts/move-model.mjs) on made-up games. Run: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { fitMove, picksFor, summarize, walkForward, chooseX, passes } from "./move-model.mjs";

const NONE = [0, 0, 0, 0];
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} is not close to ${b}`);
const row = (o) => ({ id: 1, season: 2025, week: 8, margin: 0, open: 0, close: 0, model: 0, flags: NONE, ...o });

test("fitMove recovers the share of the gap the market closed, by game type", () => {
  // The market closes 30% of the gap, or 10% in G5 vs G5 games.
  const rows = [-9, -4, -1, 2, 5, 8].flatMap((gap) => [0, 1].map((g5) => {
    const open = -3, move = gap * (g5 ? 0.1 : 0.3);
    return row({ model: gap - open, open, close: open - move, flags: [g5, 0, 0, 0] });
  }));
  const c = fitMove(rows);
  assert.equal(c.length, 5);
  near(c[0], 0.3);
  near(c[1], -0.2);
});

test("a model that likes the home team more than the opener picks home, and a line moving to home is a gain", () => {
  // Opener home -3, model home by 7: gap +4, predicted move +2. The line closes at -5.
  const [p] = picksFor([row({ model: 7, open: -3, close: -5, margin: 4 })], [0.5, 0, 0, 0, 0], 1);
  assert.equal(p.side, 1);
  assert.equal(p.predicted, 2);
  assert.equal(p.move, 2);
  assert.equal(p.result, "W");       // won by 4 laying 3
  assert.equal(p.resultClose, "L");  // but not laying 5
});

test("an away pick gains when the line moves toward the away team", () => {
  // Opener home -10, model home by 4: gap -6. The line closes at -7.
  const [p] = picksFor([row({ model: 4, open: -10, close: -7, margin: 10 })], [0.5, 0, 0, 0, 0], 1);
  assert.equal(p.side, -1);
  assert.equal(p.move, 3);
  assert.equal(p.result, "P");
  assert.equal(p.resultClose, "L");
});

test("a game exactly at the threshold is picked and one below it isn't", () => {
  const c = [0.5, 0, 0, 0, 0];
  assert.equal(picksFor([row({ model: 2 })], c, 1).length, 1);
  assert.equal(picksFor([row({ model: 1.9 })], c, 1).length, 0);
});

test("the predicted move never bets against the model or goes past its number", () => {
  assert.equal(picksFor([row({ model: 10 })], [-0.4, 0, 0, 0, 0], 0.25).length, 0);
  assert.equal(picksFor([row({ model: 10 })], [1.7, 0, 0, 0, 0], 0.25)[0].predicted, 10);
});

test("summarize uses v3's official-rule math for the lower bound", () => {
  const s = summarize([1, 2, 3, 2].map((move, i) => ({ move, result: i ? "W" : "L", resultClose: "P" })));
  assert.equal(s.move, 2);
  near(s.sd, Math.sqrt(2 / 3), 1e-12);                       // sample SD, n - 1
  near(s.lower, 2 - 1.645 * Math.sqrt(2 / 3) / 2, 1e-12);
  assert.equal(s.ats, 0.75);
  assert.equal(s.atsClose, null);
  near(s.roi, (3 * 100 / 110 - 1) / 4, 1e-12);
});

test("walkForward fits each season only on the seasons before it", () => {
  // The market closes 20% of the gap in 2021, 40% in 2022 and all of it in 2023.
  const share = { 2021: 0.2, 2022: 0.4, 2023: 1 };
  const rows = Object.entries(share).flatMap(([season, k]) =>
    [-6, -2, 3, 7].map((gap) => row({ season: +season, model: gap, close: -k * gap })));
  const folds = walkForward(rows, [2022, 2023], [0.25]);
  near(folds[0].c[0], 0.2);
  near(folds[1].c[0], 0.3);
  assert.ok(folds[1].picksByX.get(0.25).every((p) => p.season === 2023));
});

test("chooseX takes the largest average move among thresholds with enough picks", () => {
  assert.equal(chooseX([{ x: 0.25, picks: 900, move: 0.4 }, { x: 0.5, picks: 200, move: 0.6 }, { x: 1, picks: 199, move: 2 }]), 0.5);
});

test("chooseX takes the threshold with the most picks when none has enough", () => {
  assert.equal(chooseX([{ x: 0.25, picks: 150, move: 0.4 }, { x: 0.5, picks: 80, move: 0.9 }]), 0.25);
});

test("passing needs both 40 picks and a lower bound above 0", () => {
  assert.equal(passes({ picks: 40, lower: 0.01 }), true);
  assert.equal(passes({ picks: 39, lower: 0.5 }), false);
  assert.equal(passes({ picks: 200, lower: 0 }), false);
  assert.equal(passes({ picks: 0, lower: null }), false);
});
