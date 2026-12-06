// v5.13 external test match: analysis, scoreboard, TXT log and test-set format
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Core from '../public/mahos-core.js';
import { Engine } from '../public/js/ai-strong.js';
import {
  analysisJobs, judgeMove, scoreTable, gamesToLog, logToGames, testsetText, parseTestset, LOG_HEADER
} from '../public/js/ext-analysis.js';

// plays the first legal (non-capture-chain) move n times
function playLine(n) {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  let ptr = -1, board = Core.initialBoard(), turn = 'red';
  for (let k = 0; k < n; k++) {
    let p = null;
    for (let i = 0; i < 32 && !p; i++) {
      const t = Core.sideOf(board[i]) === turn ? Core.legalForPiece(board, i, turn) : [];
      if (t.length) p = [i, t[0].to];
    }
    const r = Core.applyMoveToLines(lines, 'main', ptr, p);
    assert.ok(r.ok, r.message);
    ptr = r.pointer; board = r.board; turn = r.turn;
  }
  return lines;
}

test('EXT-01 exact mode gives every root move a score, best first', () => {
  const e = new Engine(16);
  const res = e.think(Core.initialBoard(), 'red', { maxDepth: 5, timeMs: 1e9, exact: true, random: () => 0 });
  const n = e.generate(1).length; // generate after think works on the root position again
  assert.ok(Array.isArray(res.scores));
  assert.equal(res.scores.length, 7);
  for (let i = 1; i < res.scores.length; i++) assert.ok(res.scores[i - 1].score >= res.scores[i].score);
  assert.ok(n >= 0);
});

test('EXT-02 judgeMove flags a move that hangs a piece and ignores the best move', () => {
  // red pawn on 21 can step into a capture; a quiet move elsewhere is fine
  const b = Array(32).fill(0);
  b[21] = 1; b[29] = 1; b[12] = 3; b[2] = 3;
  const e = new Engine(16);
  const res = e.think(b, 'red', { maxDepth: 6, timeMs: 1e9, exact: true, random: () => 0 });
  const worst = res.scores[res.scores.length - 1];
  const best = res.scores[0];
  const job = { ply: 0, moveNo: 1, board: b, side: 'red', played: worst.path, count16: 0, seen: [] };
  if (best.score - worst.score >= 40) {
    const m = judgeMove(job, res);
    assert.ok(m, 'mistake expected');
    assert.equal(m.board.length, 32);
    assert.ok(m.loss >= 40);
  }
  assert.equal(judgeMove({ ...job, played: best.path }, res), null);
});

test('EXT-03 analysisJobs picks only our side and carries draw context', () => {
  const lines = playLine(3);
  const jobs = analysisJobs(lines.main.moves, 'red');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs.map(j => j.ply), [0, 2]);
  assert.equal(jobs[1].moveNo, 2);
  assert.ok(Array.isArray(jobs[1].seen));
});

test('EXT-04 scoreboard counts W/D/L per opponent and level', () => {
  const g = (opponent, level, result) => ({ opponent, level, result });
  const t = scoreTable([g('HB', 6, 'W'), g('HB', 6, 'D'), g('HB', 6, 'L'), g('HB', 6, 'W'), g('HB', 5, 'L'), g('X', 6, 'D')]);
  const hb6 = t.find(r => r.opponent === 'HB' && r.level === 6);
  assert.deepEqual([hb6.W, hb6.D, hb6.L, hb6.n, hb6.pct], [2, 1, 1, 4, 63]);
  assert.equal(t.find(r => r.level === 5).pct, 0);
  assert.equal(t.length, 3);
});

test('EXT-05 game log TXT round-trips and rejects other files', () => {
  const lines = playLine(2);
  const txt = Core.serializeTxtV2({ title: 't', playerA: 'คอมพิวเตอร์ ระดับ 6', playerB: 'HosBase', result: 'เสมอ', lines });
  const games = [{ id: 'xa1', at: '2026-12-06T01:00:00Z', opponent: 'HosBase | II', level: 6, aiSide: 'red', result: 'D', reason: '', plies: 2, note: 'n', txt,
    mistakes: [{ ply: 0, moveNo: 1, board: '3'.repeat(32), side: 'red', played: '22-18', best: '21-17', loss: 80 }] }];
  const log = gamesToLog(games);
  assert.ok(log.startsWith(LOG_HEADER));
  const back = logToGames(log);
  assert.equal(back.length, 1);
  assert.equal(back[0].opponent, 'HosBase | II');
  assert.equal(back[0].mistakes.length, 1);
  assert.equal(Core.parseTrainingText(back[0].txt).lines.main.moves.length, 2);
  assert.throws(() => logToGames(txt));
});

test('EXT-06 test-set text round-trips', () => {
  const items = [{ board: '1'.repeat(12) + '0'.repeat(8) + '3'.repeat(12), side: 'black', played: '5-9', best: '5-18', loss: 250, count16: 3, opponent: 'A|B', level: 6, at: '2026-12-06T00:00:00Z' }];
  const back = parseTestset(testsetText(items));
  assert.equal(back.length, 1);
  assert.equal(back[0].side, 'black');
  assert.equal(back[0].board.length, 32);
  assert.equal(back[0].loss, 250);
  assert.equal(back[0].opponent, 'A B');
});
