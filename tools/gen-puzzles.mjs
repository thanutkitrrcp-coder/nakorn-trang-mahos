// Dev tool (not loaded by the app): finds puzzle positions in computer-vs-computer games.
// node tools/gen-puzzles.mjs <games> <seed>  → JSON lines on stdout
import * as Core from '../public/mahos-core.js';
import { chooseMove, scoreMoves, drawContext } from '../public/js/ai.js';

const [games = 20, seed0 = 1] = process.argv.slice(2).map(Number);
let s = seed0 >>> 0;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const count = (b, side) => b.reduce((n, p) => n + (Core.sideOf(p) === side ? (Core.isKing(p) ? 3 : 1) : 0), 0);
const DEPTH = 7;

function analyse(board, side) {
  const sc = scoreMoves(board, side, DEPTH);
  if (sc.length < 2) return null;
  const [best, second] = sc;
  if (best.score - second.score < 150) return null;      // one clear answer
  if (best.score > 90000) return { kind: 'win', sc };
  return { kind: 'gain', sc };
}

// Principal line: student plays the unique best move each time, the opponent its best reply.
function line(board, side, maxStudent = 3) {
  const out = [];
  let b = board, turn = side;
  for (let k = 0; k < maxStudent * 2; k++) {
    const sc = scoreMoves(b, turn, DEPTH - Math.min(k, 3));
    if (!sc.length) break;
    if (turn === side && sc.length > 1 && sc[0].score - sc[1].score < 120) {
      // student's later move must also be unique, else stop the line here
      if (k === 0) return null;
      break;
    }
    out.push(sc[0].path);
    b = sc[0].board; turn = Core.opponent(turn);
    if (!Core.sideHasMove(b, turn) || !count(b, turn)) break;
  }
  // end on a student move
  if (out.length % 2 === 0) out.pop();
  return out;
}

for (let g = 0; g < games; g++) {
  let b = Core.initialBoard(), turn = 'red';
  const moves = [];
  for (let ply = 0; ply < 160; ply++) {
    if (Core.rulesOutcome(b, turn, moves).done) break;
    const legal = scoreMoves(b, turn, 1);
    // "capture the most" puzzles: several capture chains, one takes clearly more and is also best
    if (legal.length >= 2 && legal[0].captured > 0) {
      const caps = legal.map(x => x.captured).sort((a, c) => c - a);
      if (caps[0] >= 2 && caps[0] > caps[1]) {
        const sc = scoreMoves(b, turn, 5);
        const top = sc[0];
        if (top.captured === caps[0] && sc[0].score - sc[1].score >= 100) {
          console.log(JSON.stringify({ board: b.join(''), turn, pv: [top.path], kind: 'maxcap', maxcap: caps[0], nLegal: legal.length }));
        }
      }
    }
    if (ply >= 8 && legal.length >= 3) {
      const a = analyse(b, turn);
      if (a) {
        const pv = line(b, turn);
        if (pv && pv.length) {
          // material swing for the student along the line
          let bb = b, t = turn;
          for (const p of pv) { const v = Core.validateCompleteMove(bb, t, p); bb = v.board; t = v.turnAfter; }
          const gain = (count(bb, turn) - count(b, turn)) - (count(bb, Core.opponent(turn)) - count(b, Core.opponent(turn)));
          const firstCap = legal[0].captured > 0;
          console.log(JSON.stringify({ board: b.join(''), turn, pv, gain, kind: a.kind, firstCap, nLegal: legal.length,
            caps: legal.map(x => x.captured), margin: a.sc[0].score - a.sc[1].score }));
        }
      }
    }
    const lv = rnd() < 0.5 ? 2 : 3;
    const r = chooseMove(b, turn, { level: lv, random: rnd, ...drawContext(moves) });
    const v = Core.validateCompleteMove(b, turn, r.path);
    moves.push({ path: r.path, beforeBoard: b, afterBoard: v.board, turnBefore: turn, turnAfter: v.turnAfter, captured: v.captured, promoted: v.promoted });
    b = v.board; turn = v.turnAfter;
  }
}
