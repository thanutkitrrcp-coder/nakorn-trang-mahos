// Dev tool: level 6 vs level 5 on this machine (no other site or program involved).
// node tools/match.mjs <openings> <seed> <l6ms> <l5ms>  → one JSON line per game
import * as Core from '../public/mahos-core.js';
import { chooseMove, drawContext } from '../public/js/ai.js';
import { Engine } from '../public/js/ai-strong.js';
const [openings = 2, seed0 = 1, l6ms = 3500, l5ms = 1800] = process.argv.slice(2).map(Number);
let s = seed0 >>> 0;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const eng = new Engine(20);
function play(opening, l6side) {
  let b = Core.initialBoard(), turn = 'red';
  const moves = [];
  const push = (path) => {
    const v = Core.validateCompleteMove(b, turn, path);
    if (!v.ok) throw new Error('illegal ' + path + ' ' + v.message);
    moves.push({ path, beforeBoard: b, afterBoard: v.board, turnBefore: turn, turnAfter: v.turnAfter, captured: v.captured, promoted: v.promoted });
    b = v.board; turn = v.turnAfter;
  };
  for (const p of opening) push(p);
  for (let ply = 0; ply < 300; ply++) {
    const out = Core.rulesOutcome(b, turn, moves);
    if (out.done) return { result: out.reason === 'win' ? ((/ฝ่าย A/.test(out.result) ? 'red' : 'black') === l6side ? 'L6' : 'L5') : 'draw', reason: out.reason, plies: moves.length };
    const ctx = drawContext(moves);
    const r = turn === l6side ? eng.think(b, turn, { timeMs: l6ms, ...ctx }) : chooseMove(b, turn, { level: 5, timeMs: l5ms, ...ctx });
    push(r.path);
  }
  return { result: 'draw', reason: 'long', plies: moves.length };
}
for (let o = 0; o < openings; o++) {
  // a random 3-ply opening, played once with each colour
  let b = Core.initialBoard(), turn = 'red'; const op = [];
  const { generateMoves } = await import('../public/js/ai.js');
  for (let k = 0; k < 3; k++) { const ms = generateMoves(b, turn); const m = ms[Math.floor(rnd() * ms.length)]; op.push(m.path); b = m.board; turn = Core.opponent(turn); }
  for (const side of ['red', 'black']) console.log(JSON.stringify({ opening: op.map(p => p.map(i => i + 1).join('-')).join(' '), l6side: side, ...play(op, side) }));
}
