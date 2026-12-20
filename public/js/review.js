// ============================================================================
// NAKORN TRANG MAHOS — Game review (v5.14)
// Pure functions (no DOM), tested in Node. Every move of the chosen side(s) is searched again by
// level 6 in "exact" mode; moves that lose clearly against the best move become "mistakes", and a
// mistake can be turned into a personal puzzle ("find the better move"). Runs on the device only.
// ============================================================================
import { drawContext, generateMoves } from './ai.js';
import { judgeMove, lossLabel, MISTAKE_LOSS } from './ext-analysis.js';
import { makePuzzle } from './puzzle.js';

export const BLUNDER_LOSS = 150;   // 1.5 pawns or more, or a missed / thrown-away win
export const ALT_EDGE = 10;        // another move this close to the best also counts as right
const WIN_EDGE = 99000;
export const REVIEW_SPEEDS = { fast: 1000, deep: 2500 };

// One job per move of a side in `sides` (moves = the line in play order, with beforeBoard).
// Moves with only one legal choice are skipped: there is nothing to learn from them.
export function reviewJobs(moves, sides) {
  const want = new Set(Array.isArray(sides) ? sides : [sides]);
  const jobs = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (!want.has(m.turnBefore) || !Array.isArray(m.beforeBoard)) continue;
    if (generateMoves(m.beforeBoard, m.turnBefore).length < 2) continue;
    const ctx = drawContext(moves.slice(0, i));
    jobs.push({ ply: i, moveNo: Math.floor(i / 2) + 1, board: m.beforeBoard.slice(), side: m.turnBefore, played: m.path.slice(), ...ctx });
  }
  return jobs;
}

// res = engine answer with opts.exact. Returns null (fine move) or a mistake record.
export function judgeReview(job, res) {
  const m = judgeMove(job, res);
  if (!m) return null;
  const best = res.scores[0];
  const alts = res.scores
    .filter(s => s.score >= best.score - ALT_EDGE && (best.score <= WIN_EDGE || s.score > WIN_EDGE))
    .map(s => s.path.slice());
  const severe = m.bestScore > WIN_EDGE || m.playedScore < -WIN_EDGE || m.loss >= BLUNDER_LOSS;
  return { ...m, bestPath: best.path.slice(), playedPath: job.played.slice(), alts, severity: severe ? 'blunder' : 'mistake' };
}

export function severityLabel(m) {
  return m.severity === 'blunder' ? 'พลาดหนัก' : 'พลาด';
}
export { lossLabel, MISTAKE_LOSS };

// Per side: how many moves were checked, mistakes, blunders and a simple accuracy (% of checked
// moves that were not mistakes).
export function reviewSummary(jobs, mistakes) {
  const out = {};
  for (const side of ['red', 'black']) {
    const n = jobs.filter(j => j.side === side).length;
    if (!n) continue;
    const ms = mistakes.filter(m => m.side === side);
    const blunders = ms.filter(m => m.severity === 'blunder').length;
    out[side] = { checked: n, mistakes: ms.length - blunders, blunders, accuracy: Math.round(100 * (n - ms.length) / n) };
  }
  return out;
}

// Same game + same sides → same key (to keep a finished review instead of searching again).
export function reviewKey(moves, sides) {
  const s = [...sides].sort().join(',') + '#' + moves.map(m => m.path.join('-')).join(' ');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 'r' + (h >>> 0).toString(36) + '.' + moves.length;
}

// A mistake as a one-move puzzle: the position before the mistake, find the best move.
export function mistakePuzzle(m, { title = '' } = {}) {
  const board = typeof m.board === 'string' ? m.board.split('').map(Number) : m.board;
  return makePuzzle({
    title: title || `จากเกมของฉัน ตาที่ ${m.moveNo}`,
    goal: `${m.side === 'black' ? 'ฝ่าย B' : 'ฝ่าย A'} เดิน: หาตาที่ดีกว่าตาที่เคยเดิน`,
    hint: `ตาที่เคยเดินคือ ${m.played} (${lossLabel(m)})`,
    board,
    turn: m.side,
    solution: [m.bestPath],
    alts: m.alts,
    level: 1,
    source: 'mine'
  });
}
