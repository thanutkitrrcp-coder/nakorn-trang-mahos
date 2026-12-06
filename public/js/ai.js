// ============================================================================
// NAKORN TRANG MAHOS — Sparring AI engine (v5.9, Phase 3)
// Pure functions, no DOM: runs inside the Web Worker (ai-worker.js), on the page as a fallback,
// and in Node tests. Every move it plays comes from the same rule functions as the board
// (mahos-core.js), so the computer can never play a move the referee would refuse.
// ============================================================================
import * as Core from '../mahos-core.js';
import { chooseMoveStrong } from './ai-strong.js';

const { P } = Core;
const WIN = 100000;

// Levels shown to students. depth = plies searched; timeMs = thinking budget for the deep levels;
// noise = random points added to each move's score (a weaker level misjudges more often);
// slip = chance of playing a random legal move (only the first level).
export const AI_LEVELS = [
  null,
  { id: 1, name: 'มือใหม่', desc: 'เดินง่าย ๆ พลาดบ่อย เหมาะเริ่มหัดเล่น', depth: 1, noise: 140, slip: 0.3 },
  { id: 2, name: 'ฝึกหัด', desc: 'กินเป็น แต่ยังมองไม่ไกล', depth: 2, noise: 60, slip: 0 },
  { id: 3, name: 'ปานกลาง', desc: 'คิดล่วงหน้า 4 ตา เริ่มวางกับดัก', depth: 4, noise: 18, slip: 0 },
  { id: 4, name: 'เก่ง', desc: 'คิดลึก ไม่ค่อยพลาด', depth: 8, timeMs: 700, noise: 0, slip: 0 },
  { id: 5, name: 'ยากมาก', desc: 'คิดเต็มที่ เหมาะนักกีฬาเตรียมแข่ง', depth: 24, timeMs: 1800, noise: 0, slip: 0 },
  // v5.12: a separate, much deeper engine (ai-strong.js)
  { id: 6, name: 'ระดับประเทศ', desc: 'คิดลึกตาละ 3-4 วินาที เล่นท้ายเกมเป็น สำหรับนักกีฬาเตรียมแข่งระดับประเทศ', depth: 64, timeMs: 3500, noise: 0, slip: 0, strong: true }
];

export function levelInfo(level) {
  return AI_LEVELS[Math.max(1, Math.min(AI_LEVELS.length - 1, Number(level) || 3))];
}

// ---------------------------------------------------------------- move generation
// All complete moves for `side`: a capture must keep capturing with the same piece until it cannot
// (a pawn that reaches the king row stops at once), exactly as validateCompleteMove checks.
export function generateMoves(board, side) {
  const moves = [];
  const caps = Core.allCaptures(board, side);
  if (caps.length) {
    for (const { from } of caps) extendCaptures(board, from, [from], [], side, moves);
    return moves;
  }
  for (let i = 0; i < 32; i++) {
    if (Core.sideOf(board[i]) !== side) continue;
    for (const t of Core.getNormalMoves(board, i)) {
      const b = board.slice();
      const piece = b[i];
      b[i] = P.EMPTY;
      b[t.to] = piece;
      let promoted = false;
      if (!Core.isKing(piece) && Core.isPromotionRow(side, Core.idxToRC(t.to)[0])) {
        b[t.to] = Core.promote(piece);
        promoted = true;
      }
      moves.push({ path: [i, t.to], board: b, captured: [], promoted, pawn: !Core.isKing(piece) });
    }
  }
  return moves;
}

function extendCaptures(board, from, path, captured, side, out) {
  const targets = Core.getCaptures(board, from);
  for (const t of targets) {
    const b = board.slice();
    const piece = b[from];
    b[from] = P.EMPTY;
    b[t.to] = piece;
    b[t.captured] = P.EMPTY;
    const nPath = path.concat(t.to);
    const nCap = captured.concat(t.captured);
    if (!Core.isKing(piece) && Core.isPromotionRow(side, Core.idxToRC(t.to)[0])) {
      b[t.to] = Core.promote(piece);
      out.push({ path: nPath, board: b, captured: nCap, promoted: true, pawn: true });
      continue;
    }
    if (Core.getCaptures(b, t.to).length) extendCaptures(b, t.to, nPath, nCap, side, out);
    else out.push({ path: nPath, board: b, captured: nCap, promoted: false, pawn: !Core.isKing(piece) });
  }
}

// ---------------------------------------------------------------- evaluation
// Score for `side` (positive = good for side). Material first; kings fly in Thai checkers, so a
// king is worth about three pawns. Then pawn progress, a guarded home row, and, when ahead,
// a push to trade pieces off so the win is easier to finish before the 16-step draw.
const PAWN = 100, KING = 300;
export function evaluate(board, side) {
  let red = 0, black = 0, redN = 0, blackN = 0, redPos = 0, blackPos = 0;
  for (let i = 0; i < 32; i++) {
    const p = board[i];
    if (!p) continue;
    const r = i >> 2;
    const c = (i & 3) * 2 + (r % 2 === 0 ? 1 : 0);
    const centre = (c >= 2 && c <= 5) ? 4 : 0;
    if (p === P.RED) {
      red += PAWN; redN++;
      const adv = 7 - r;
      redPos += adv * 4 + (adv >= 5 ? 12 : 0) + centre + (r === 7 ? 6 : 0);
    } else if (p === P.BLACK) {
      black += PAWN; blackN++;
      const adv = r;
      blackPos += adv * 4 + (adv >= 5 ? 12 : 0) + centre + (r === 0 ? 6 : 0);
    } else if (p === P.RED_KING) {
      red += KING; redN++;
      redPos += (r >= 2 && r <= 5 && c >= 2 && c <= 5) ? 10 : 0;
    } else if (p === P.BLACK_KING) {
      black += KING; blackN++;
      blackPos += (r >= 2 && r <= 5 && c >= 2 && c <= 5) ? 10 : 0;
    }
  }
  let score = (red - black) + (redPos - blackPos);
  const diff = red - black;
  if (diff !== 0) score += Math.round(diff * (16 - (redN + blackN)) / 40); // ahead: trade down
  return side === 'red' ? score : -score;
}

// ---------------------------------------------------------------- search
function isIrreversible(m) {
  return m.pawn || m.captured.length > 0 || m.promoted;
}

function orderMoves(moves) {
  return moves.sort((a, b) =>
    (b.captured.length * 10 + (b.promoted ? 5 : 0)) - (a.captured.length * 10 + (a.promoted ? 5 : 0)));
}

class Timeout extends Error {}

class Searcher {
  constructor(deadline) {
    this.deadline = deadline;
    this.nodes = 0;
  }

  // Negamax with alpha-beta. ctx carries the draw rules: count16 = plies since the last pawn move or
  // capture (32 = draw), seen = positions since then (a repeat is scored as a draw, so the
  // computer neither walks into one when winning nor misses one when losing).
  search(board, side, depth, alpha, beta, ply, count16, seen) {
    if ((++this.nodes & 1023) === 0 && this.deadline && Date.now() > this.deadline) throw new Timeout();
    const moves = generateMoves(board, side);
    if (!moves.length) return -WIN + ply;
    const opp = Core.opponent(side);
    // Captures are compulsory, so a position with a capture pending is never "quiet": keep looking.
    if (depth <= 0 && !moves[0].captured.length) return evaluate(board, side);
    if (depth <= -10) return evaluate(board, side);
    orderMoves(moves);
    let best = -Infinity;
    for (const m of moves) {
      let score;
      const irr = isIrreversible(m);
      const c16 = irr ? 0 : count16 + 1;
      const key = m.board.join('') + opp;
      if (!irr && (c16 >= 32 || seen.has(key))) {
        score = 0;
      } else {
        const nextSeen = irr ? new Set() : seen;
        nextSeen.add(key);
        try {
          score = -this.search(m.board, opp, depth - 1, -beta, -alpha, ply + 1, c16, nextSeen);
        } finally {
          if (!irr) seen.delete(key);
        }
      }
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  }
}

// Draw-rule context of the real game: plies since the last irreversible move and the positions
// seen since then (from the move list in Core.chronologyMoves format). Both optional.
export function drawContext(chronoMoves) {
  const moves = Array.isArray(chronoMoves) ? chronoMoves : [];
  const seen = [];
  let count16 = 0;
  for (const m of moves) {
    if (Core.isIrreversibleMove(m).yes) { count16 = 0; seen.length = 0; }
    else count16++;
    if (Array.isArray(m.afterBoard)) seen.push(m.afterBoard.join('') + m.turnAfter);
  }
  return { count16, seen };
}

// Choose a move. Returns { path, score, depth, nodes } or null when the side has no move.
// opts: { level 1..5, count16, seen: [positionKeys], random: () => number, timeMs (override) }
export function chooseMove(board, side, opts = {}) {
  const lv = levelInfo(opts.level);
  if (lv.strong) return chooseMoveStrong(board, side, { ...opts, timeMs: opts.timeMs ?? lv.timeMs });
  const rnd = typeof opts.random === 'function' ? opts.random : Math.random;
  const moves = generateMoves(board, side);
  if (!moves.length) return null;
  if (moves.length === 1) return { path: moves[0].path, score: 0, depth: 0, nodes: 0, forced: true };

  const count16 = Number(opts.count16) || 0;
  const baseSeen = new Set(Array.isArray(opts.seen) ? opts.seen : []);
  const opp = Core.opponent(side);
  const timeMs = opts.timeMs ?? lv.timeMs;
  const s = new Searcher(timeMs ? Date.now() + timeMs : 0);

  if (lv.slip && rnd() < lv.slip) {
    const m = moves[Math.floor(rnd() * moves.length)];
    return { path: m.path, score: 0, depth: 0, nodes: 0 };
  }

  const scoreRoot = (m, depth) => {
    const irr = isIrreversible(m);
    const c16 = irr ? 0 : count16 + 1;
    const key = m.board.join('') + opp;
    if (!irr && (c16 >= 32 || baseSeen.has(key))) return 0;
    const seen = irr ? new Set([key]) : new Set([...baseSeen, key]);
    return -s.search(m.board, opp, depth - 1, -WIN - 1, WIN + 1, 1, c16, seen);
  };

  // Shallow levels: score every move exactly, then add noise (so they make human-like slips).
  if (!timeMs) {
    let best = null;
    for (const m of moves) {
      const exact = scoreRoot(m, lv.depth);
      const noisy = exact + (lv.noise ? (rnd() * 2 - 1) * lv.noise : 0);
      if (!best || noisy > best.noisy) best = { m, noisy, exact };
    }
    return { path: best.m.path, score: Math.round(best.exact), depth: lv.depth, nodes: s.nodes };
  }

  // Deep levels: iterative deepening with alpha-beta until the time budget runs out.
  orderMoves(moves);
  let result = null;
  for (let depth = 1; depth <= lv.depth; depth++) {
    try {
      let alpha = -WIN - 1;
      const scored = [];
      for (const m of moves) {
        const irr = isIrreversible(m);
        const c16 = irr ? 0 : count16 + 1;
        const key = m.board.join('') + opp;
        let sc;
        if (!irr && (c16 >= 32 || baseSeen.has(key))) sc = 0;
        else {
          const seen = irr ? new Set([key]) : new Set([...baseSeen, key]);
          // Exact scores for moves within 3 points of the best so far; worse moves only need a bound.
          sc = -s.search(m.board, opp, depth - 1, -WIN - 1, -(alpha - 4), 1, c16, seen);
        }
        scored.push({ m, sc });
        if (sc > alpha) alpha = sc;
      }
      // Among moves within a few points of the best, pick one at random so games differ.
      const top = scored.filter(x => x.sc >= alpha - 3);
      const pick = top.length > 1 && Math.abs(alpha) < WIN - 1000 ? top[Math.floor(rnd() * top.length)] : scored.find(x => x.sc === alpha);
      result = { path: pick.m.path, score: alpha, depth, nodes: s.nodes };
      // Best move first for the next, deeper pass.
      moves.sort((a, b) => (scored.find(x => x.m === b).sc) - (scored.find(x => x.m === a).sc));
      if (Math.abs(alpha) > WIN - 1000) break; // a forced win or loss is already found
    } catch (e) {
      if (!(e instanceof Timeout)) throw e;
      break;
    }
  }
  if (!result) result = { path: moves[0].path, score: 0, depth: 0, nodes: s.nodes };
  return result;
}

// Notation as the history list shows it: 1-based squares, "x" for captures.
export function moveNotation(path, captured) {
  return path.map(i => i + 1).join(captured ? 'x' : '-');
}

// Exact score of every legal move at a fixed depth (used to check that a puzzle has one clear
// answer, and by the puzzle generator in tools/). Slower than chooseMove; not for live play.
export function scoreMoves(board, side, depth, opts = {}) {
  const moves = generateMoves(board, side);
  const opp = Core.opponent(side);
  const count16 = Number(opts.count16) || 0;
  const baseSeen = new Set(Array.isArray(opts.seen) ? opts.seen : []);
  const s = new Searcher(0);
  return moves.map((m) => {
    const irr = isIrreversible(m);
    const c16 = irr ? 0 : count16 + 1;
    const key = m.board.join('') + opp;
    let score = 0;
    if (irr || !(c16 >= 32 || baseSeen.has(key))) {
      const seen = irr ? new Set([key]) : new Set([...baseSeen, key]);
      score = -s.search(m.board, opp, depth - 1, -WIN - 1, WIN + 1, 1, c16, seen);
    }
    return { path: m.path, captured: m.captured.length, promoted: m.promoted, board: m.board, score };
  }).sort((a, b) => b.score - a.score);
}
