// ============================================================================
// NAKORN TRANG MAHOS — Game review tests (v5.14)
// Run with: npm test   (or: node --test tests/review.test.mjs)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Core from '../public/mahos-core.js';
import { chooseMove } from '../public/js/ai.js';
import { reviewJobs, judgeReview, reviewSummary, reviewKey, mistakePuzzle } from '../public/js/review.js';
import { checkStep, parseMoves } from '../public/js/puzzle.js';

// A short game where A's 5th move (22-17) throws away a piece.
const GAME = '28-24 8-12 32-28 5-9 24-20 1-5 26-22 7-11 22-17';
function playGame(text) {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  let lid = 'main', ptr = -1;
  for (const p of parseMoves(text)) {
    const r = Core.applyMoveToLines(lines, lid, ptr, p);
    assert.ok(r.ok, r.message);
    lid = r.lineId; ptr = r.pointer;
  }
  return lines.main.moves;
}
const think = (j) => chooseMove(j.board, j.side, { level: 6, timeMs: 60000, maxDepth: 6, exact: true, count16: j.count16, seen: j.seen });

test('RV-01 jobs: only the chosen side, forced moves skipped', () => {
  const moves = playGame(GAME);
  const red = reviewJobs(moves, ['red']);
  const both = reviewJobs(moves, ['red', 'black']);
  assert.ok(red.every(j => j.side === 'red'));
  assert.equal(red.length, 5);
  assert.equal(both.length, 9);
  assert.deepEqual(red.map(j => j.ply), [0, 2, 4, 6, 8]);
});

test('RV-02 the thrown-away piece is found as a blunder and becomes a puzzle', () => {
  const moves = playGame(GAME);
  const jobs = reviewJobs(moves, ['red']);
  const found = jobs.map(j => judgeReview(j, think(j))).filter(Boolean);
  const m = found.find(x => x.ply === 8);
  assert.ok(m, 'move 22-17 should be a mistake');
  assert.equal(m.severity, 'blunder');
  assert.equal(m.played, '22-17');
  assert.ok(m.alts.some(a => Core.samePath(a, m.bestPath)));
  assert.ok(!m.alts.some(a => Core.samePath(a, m.playedPath)), 'the mistake itself is never accepted');

  const p = mistakePuzzle(m);
  assert.equal(p.source, 'mine');
  assert.equal(p.turn, 'red');
  assert.equal(p.solution.length, 1);
  assert.deepEqual(checkStep(p, 0, m.bestPath), { ok: true, done: true });
  assert.equal(checkStep(p, 0, m.playedPath).ok, false);
  for (const a of p.alts) assert.equal(checkStep(p, 0, a).ok, true);

  const sum = reviewSummary(jobs, found);
  assert.equal(sum.red.checked, 5);
  assert.ok(sum.red.blunders >= 1);
  assert.ok(sum.red.accuracy < 100);
  assert.equal(sum.black, undefined);
});

test('RV-03 review key follows the game and the sides', () => {
  const a = playGame(GAME), b = playGame('28-24 8-12');
  assert.equal(reviewKey(a, ['red']), reviewKey(playGame(GAME), ['red']));
  assert.notEqual(reviewKey(a, ['red']), reviewKey(a, ['black']));
  assert.equal(reviewKey(a, ['black', 'red']), reviewKey(a, ['red', 'black']));
  assert.notEqual(reviewKey(a, ['red']), reviewKey(b, ['red']));
});
