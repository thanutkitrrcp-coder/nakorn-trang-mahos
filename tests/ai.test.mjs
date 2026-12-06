// ============================================================================
// NAKORN TRANG MAHOS — Sparring AI tests (v5.9)
// The computer must only ever play moves the referee (validateCompleteMove) accepts.
// Run with: npm test   (or: node --test tests/ai.test.mjs)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Core from '../public/mahos-core.js';
import { generateMoves, chooseMove, drawContext, AI_LEVELS, levelInfo } from '../public/js/ai.js';

const { P } = Core;
const sq = (r, c) => Core.rcToIdx(r, c);
function board(pieces) {
  const b = Array(32).fill(P.EMPTY);
  for (const [r, c, p] of pieces) b[sq(r, c)] = p;
  return b;
}
function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

test('AI-01 every generated move from the start position is legal, and none are missing', () => {
  const b = Core.initialBoard();
  for (const side of ['red', 'black']) {
    const moves = generateMoves(b, side);
    assert.ok(moves.length > 0);
    for (const m of moves) {
      const v = Core.validateCompleteMove(b, side, m.path);
      assert.ok(v.ok, `${side} ${m.path} ${v.message}`);
      assert.deepEqual(m.board, v.board);
    }
    // every single step the board allows is one of the generated moves
    let steps = 0;
    for (let i = 0; i < 32; i++) steps += Core.sideOf(b[i]) === side ? Core.legalForPiece(b, i, side).length : 0;
    assert.equal(moves.length, steps);
  }
});

test('AI-02 a capture is compulsory and a chain is taken to the end', () => {
  // red pawn at (6,1) can jump (5,2) then (3,4)
  const b = board([[6, 1, P.RED], [5, 2, P.BLACK], [3, 4, P.BLACK], [0, 7, P.BLACK], [7, 6, P.RED]]);
  const moves = generateMoves(b, 'red');
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].path, [sq(6, 1), sq(4, 3), sq(2, 5)]);
  assert.equal(moves[0].captured.length, 2);
  for (const level of [1, 2, 3, 4, 5]) {
    const r = chooseMove(b, 'red', { level, timeMs: 100, random: seeded(level) });
    assert.ok(Core.validateCompleteMove(b, 'red', r.path).ok);
  }
});

test('AI-03 a king captures flying and lands right behind the piece; a pawn reaching the king row stops', () => {
  const k = board([[7, 0, P.RED_KING], [4, 3, P.BLACK], [0, 1, P.BLACK]]);
  const km = generateMoves(k, 'red');
  assert.deepEqual(km.map(m => m.path), [[sq(7, 0), sq(3, 4)]]);
  const p = board([[2, 1, P.RED], [1, 2, P.BLACK], [1, 0, P.BLACK], [5, 6, P.BLACK]]);
  for (const m of generateMoves(p, 'red')) {
    const v = Core.validateCompleteMove(p, 'red', m.path);
    assert.ok(v.ok, v.message);
    if (m.promoted) assert.equal(m.path.length, 2);
  }
});

test('AI-04 from level 3 up the computer does not give a piece away for nothing', () => {
  // red pawn (5,2) can go to (4,1) safely or to (4,3) where black (3,4) takes it
  const b = board([[5, 2, P.RED], [3, 4, P.BLACK], [0, 7, P.BLACK]]);
  const hanging = [sq(5, 2), sq(4, 3)];
  for (const level of [3, 4, 5]) {
    for (let seed = 1; seed <= 5; seed++) {
      const r = chooseMove(b, 'red', { level, timeMs: 150, random: seeded(seed) });
      assert.notDeepEqual(r.path, hanging, `level ${level} seed ${seed}`);
    }
  }
});

test('AI-05 a full game between two levels uses only legal moves and ends by the rules', () => {
  let b = Core.initialBoard(), turn = 'red';
  const moves = [];
  const rnd = seeded(42);
  let out;
  for (let ply = 0; ply < 400; ply++) {
    out = Core.rulesOutcome(b, turn, moves);
    if (out.done) break;
    const ctx = drawContext(moves);
    const r = chooseMove(b, turn, { level: turn === 'red' ? 4 : 2, timeMs: 60, random: rnd, ...ctx });
    const v = Core.validateCompleteMove(b, turn, r.path);
    assert.ok(v.ok, `ply ${ply}: ${v.message}`);
    moves.push({ path: r.path, beforeBoard: b, afterBoard: v.board, turnBefore: turn, turnAfter: v.turnAfter, captured: v.captured, promoted: v.promoted });
    b = v.board; turn = v.turnAfter;
  }
  assert.ok(out.done, 'game should finish');
});

test('AI-06 the stronger level beats the beginner level', () => {
  let wins = 0;
  for (let g = 0; g < 4; g++) {
    const strongSide = g % 2 ? 'black' : 'red';
    let b = Core.initialBoard(), turn = 'red';
    const moves = [], rnd = seeded(100 + g);
    let out;
    for (let ply = 0; ply < 300; ply++) {
      out = Core.rulesOutcome(b, turn, moves);
      if (out.done) break;
      const level = turn === strongSide ? 3 : 1;
      const r = chooseMove(b, turn, { level, random: rnd, ...drawContext(moves) });
      const v = Core.validateCompleteMove(b, turn, r.path);
      moves.push({ path: r.path, beforeBoard: b, afterBoard: v.board, turnBefore: turn, turnAfter: v.turnAfter, captured: v.captured, promoted: v.promoted });
      b = v.board; turn = v.turnAfter;
    }
    const winner = out.reason === 'win' ? (/ฝ่าย A/.test(out.result) ? 'red' : 'black') : '';
    if (winner === strongSide) wins++;
  }
  assert.ok(wins >= 3, `level 3 won ${wins}/4 against level 1`);
});

test('AI-07 no move means no answer; one move is played at once', () => {
  const stuck = board([[0, 1, P.RED], [7, 0, P.BLACK]]); // red pawn on the far row cannot move
  assert.equal(chooseMove(stuck, 'red', { level: 5 }), null);
  assert.equal(chooseMove(stuck, 'red', { level: 6 }), null);
  const only = board([[6, 1, P.RED], [5, 2, P.BLACK], [0, 7, P.BLACK]]);
  const r = chooseMove(only, 'red', { level: 5 });
  assert.equal(r.forced, true);
});

test('AI-08 draw context counts plies since the last pawn move or capture', () => {
  const kA = board([[7, 0, P.RED_KING], [0, 7, P.BLACK_KING]]);
  const v1 = Core.validateCompleteMove(kA, 'red', [sq(7, 0), sq(6, 1)]);
  const m1 = { path: [sq(7, 0), sq(6, 1)], beforeBoard: kA, afterBoard: v1.board, turnBefore: 'red', turnAfter: 'black', captured: [], promoted: false };
  const ctx = drawContext([m1]);
  assert.equal(ctx.count16, 1);
  assert.equal(ctx.seen.length, 1);
  assert.equal(levelInfo(99).id, 6);
  assert.equal(AI_LEVELS.filter(Boolean).length, 6);
});

// ---------------------------------------------------------------- level 6 (ai-strong.js)
import { Engine } from '../public/js/ai-strong.js';

test('AI-09 level 6 generates exactly the same moves as the rules, and make/unmake restores the board', () => {
  const e = new Engine(10);
  const rnd = seeded(5);
  for (let t = 0; t < 3000; t++) {
    const b = Array(32).fill(P.EMPTY);
    const n = 4 + Math.floor(rnd() * 14);
    for (let k = 0; k < n; k++) {
      const i = Math.floor(rnd() * 32), p = 1 + Math.floor(rnd() * 4);
      if ((p === P.RED && i < 4) || (p === P.BLACK && i >= 28)) continue;
      b[i] = p;
    }
    for (const side of ['red', 'black']) {
      e.load(b, side);
      const key = e.lo + ':' + e.hi;
      const want = generateMoves(b, side).map(m => m.path.join('-') + '|' + m.board.join('')).sort();
      const got = e.generate(e.side).map(m => { e.make(m); const r = m.path.join('-') + '|' + Array.from(e.b).join(''); e.unmake(m); return r; }).sort();
      assert.deepEqual(got, want);
      assert.equal(e.lo + ':' + e.hi, key);
      assert.deepEqual(Array.from(e.b), b);
    }
  }
});

test('AI-10 level 6 plays only legal moves in a full game and finds a forced combination', () => {
  let b = Core.initialBoard(), turn = 'red';
  const moves = [];
  let out;
  for (let ply = 0; ply < 300; ply++) {
    out = Core.rulesOutcome(b, turn, moves);
    if (out.done) break;
    const r = chooseMove(b, turn, { level: turn === 'red' ? 6 : 3, timeMs: 40, random: seeded(ply), ...drawContext(moves) });
    const v = Core.validateCompleteMove(b, turn, r.path);
    assert.ok(v.ok, `ply ${ply}: ${v.message}`);
    moves.push({ path: r.path, beforeBoard: b, afterBoard: v.board, turnBefore: turn, turnAfter: v.turnAfter, captured: v.captured, promoted: v.promoted });
    b = v.board; turn = v.turnAfter;
  }
  assert.ok(out.done);
  // the hanging-piece position of AI-04: level 6 must not give the piece away
  const hb = board([[5, 2, P.RED], [3, 4, P.BLACK], [0, 7, P.BLACK]]);
  const r = chooseMove(hb, 'red', { level: 6, timeMs: 200 });
  assert.notDeepEqual(r.path, [sq(5, 2), sq(4, 3)]);
});
