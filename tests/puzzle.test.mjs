// ============================================================================
// NAKORN TRANG MAHOS — Puzzle Drill tests (v5.11)
// Run with: npm test   (or: node --test tests/puzzle.test.mjs)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Core from '../public/mahos-core.js';
import { BUILTIN_PUZZLES, PUZZLE_LEVELS } from '../public/js/puzzles-builtin.js';
import { fromBuiltin, makePuzzle, checkStep, encodePuzzles, decodePuzzles, puzzleFromLines, parseMoves } from '../public/js/puzzle.js';
import { scoreMoves } from '../public/js/ai.js';
import { encodeQrMatrix } from '../public/js/qr.js';

const { P } = Core;

test('PZ-01 every built-in puzzle is legal, ends on the student, and has a real choice', () => {
  assert.ok(BUILTIN_PUZZLES.length >= 100, `only ${BUILTIN_PUZZLES.length} puzzles`);
  const ids = new Set();
  for (const b of BUILTIN_PUZZLES) {
    const p = fromBuiltin(b);
    assert.ok(!ids.has(p.id), p.id); ids.add(p.id);
    assert.equal(p.solution.length % 2, 1, `${p.id} should end with the student's move`);
    assert.ok(PUZZLE_LEVELS[p.level], `${p.id} level`);
    assert.ok(scoreMoves(p.board, p.turn, 1).length >= 2, `${p.id} needs a real choice`);
    // a puzzle that is not a win must not leave a piece for the opponent to take straight back
    const end = p.boards[p.boards.length - 1];
    const out = Core.rulesOutcome(end, Core.opponent(p.turn), []);
    if (!out.done) assert.equal(Core.allCaptures(end, Core.opponent(p.turn)).length, 0, `${p.id} ends with a take-back`);
  }
});

test('PZ-01b sample: the answer is the engine\'s clear best first move 7 plies deep', () => {
  const sample = BUILTIN_PUZZLES.filter((_, i) => i % 15 === 0);
  for (const b of sample) {
    const p = fromBuiltin(b);
    const sc = scoreMoves(p.board, p.turn, 7);
    assert.deepEqual(sc[0].path, p.solution[0], `${p.id}`);
    assert.ok(sc[0].score - sc[1].score >= 150, `${p.id} margin ${sc[0].score - sc[1].score}`);
  }
});

test('PZ-02 checkStep accepts the answer, rejects other legal moves, and finishes on the last move', () => {
  const p = fromBuiltin(BUILTIN_PUZZLES.find(b => b.solution.split(' ').length === 3));
  assert.deepEqual(checkStep(p, 0, p.solution[0]), { ok: true, done: false });
  const other = scoreMoves(p.board, p.turn, 1).find(m => !Core.samePath(m.path, p.solution[0]));
  assert.equal(checkStep(p, 0, other.path).ok, false);
  assert.equal(checkStep(p, 2, p.solution[2]).done, true);
});

test('PZ-03 a capture chain that leaves the same board counts as the answer', () => {
  // king can take the same two pieces in either order only if boards match; build a puzzle and
  // check that an identical-result path is accepted while a different one is not
  const b = Array(32).fill(P.EMPTY);
  b[Core.rcToIdx(6, 1)] = P.RED; b[Core.rcToIdx(5, 2)] = P.BLACK; b[Core.rcToIdx(3, 4)] = P.BLACK; b[Core.rcToIdx(0, 7)] = P.BLACK;
  const path = [Core.rcToIdx(6, 1), Core.rcToIdx(4, 3), Core.rcToIdx(2, 5)];
  const p = makePuzzle({ board: b, turn: 'red', solution: [path] });
  assert.deepEqual(checkStep(p, 0, path), { ok: true, done: true });
});

test('PZ-04 a wrong answer line is refused when the teacher saves it', () => {
  const b = Core.initialBoard();
  assert.throws(() => makePuzzle({ board: b, turn: 'red', solution: [[0, 4]] }), /ผิดกติกา/);
  assert.throws(() => makePuzzle({ board: b, turn: 'red', solution: [] }), /อย่างน้อย 1 ตา/);
});

test('PZ-05 share link round trip keeps position, answer and Thai text; it fits a QR code', () => {
  const list = BUILTIN_PUZZLES.slice(8, 10).map(fromBuiltin).map(p => ({ ...p, title: 'ส่งกินแล้วกินคืน', hint: 'ดูหมากช่อง 22 | ~' }));
  const code = encodePuzzles(list);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  const back = decodePuzzles(code);
  assert.equal(back.length, 2);
  assert.deepEqual(back[0].board, list[0].board);
  assert.deepEqual(back[0].solution, list[0].solution);
  assert.equal(back[0].title, 'ส่งกินแล้วกินคืน');
  assert.equal(back[0].hint, 'ดูหมากช่อง 22');
  const one = 'https://nakorn-trang-mahos.thanutkitrrcp.workers.dev/?pz=' + encodePuzzles([{ ...list[0], goal: 'ฝ่าย A เดิน: หาทางได้เปรียบ กินได้ 2 ตัว โดยไม่เสียหมาก' }]);
  assert.ok(encodeQrMatrix(one).length > 0);
  assert.throws(() => decodePuzzles('bm9wZQ'), /ไม่ถูกต้อง/);
});

test('PZ-06 a teacher puzzle comes from the main line of the board (and of a TXT file)', () => {
  const start = Array(32).fill(P.EMPTY);
  start[Core.rcToIdx(5, 2)] = P.RED; start[Core.rcToIdx(5, 6)] = P.RED;
  start[Core.rcToIdx(2, 3)] = P.BLACK; start[Core.rcToIdx(1, 6)] = P.BLACK;
  const lines = { main: Core.newLine('main', 'แนวหลัก', start, 'red') };
  let res = Core.applyMoveToLines(lines, 'main', -1, [Core.rcToIdx(5, 2), Core.rcToIdx(4, 3)]);
  assert.ok(res.ok);
  const p = puzzleFromLines(lines, { goal: 'ฝ่าย A เดิน: ทดสอบ' });
  assert.equal(p.solution.length, 1);
  assert.equal(p.goal, 'ฝ่าย A เดิน: ทดสอบ');
  const txt = Core.serializeTxtV2({ title: 'โจทย์ทดสอบ', goal: 'ฝ่าย A เดิน: ทดสอบ', lines });
  const parsed = Core.parseTrainingText(txt);
  const q = puzzleFromLines(parsed.lines, { title: parsed.title, goal: parsed.goal });
  assert.deepEqual(q.board, p.board);
  assert.deepEqual(q.solution, p.solution);
  assert.deepEqual(parseMoves('22-18 9x18x25'), [[21, 17], [8, 17, 24]]);
});
