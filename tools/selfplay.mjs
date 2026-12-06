// Dev tool: level-6 engine against a variant of itself (for tuning), same time each.
// node tools/selfplay.mjs <openings> <seed> <ms> <variantB>   variants: old-eval | base
import * as Core from '../public/mahos-core.js';
import { drawContext, generateMoves, evaluate as oldEval } from '../public/js/ai.js';
import { Engine } from '../public/js/ai-strong.js';
const [openingsS, seedS, msS, variant = 'old-eval'] = process.argv.slice(2);
const openings = Number(openingsS || 2), ms = Number(msS || 500);
let s = Number(seedS || 1) >>> 0;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const A = new Engine(20), B = new Engine(20);
if (variant === 'old-eval') B.evaluate = function () { return oldEval(Array.from(this.b), this.side === 1 ? 'red' : 'black'); };
function play(op, aSide) {
  let b = Core.initialBoard(), turn = 'red'; const moves = [];
  const push = (path) => { const v = Core.validateCompleteMove(b, turn, path); moves.push({ path, beforeBoard: b, afterBoard: v.board, turnBefore: turn, turnAfter: v.turnAfter, captured: v.captured, promoted: v.promoted }); b = v.board; turn = v.turnAfter; };
  op.forEach(push);
  for (let ply = 0; ply < 300; ply++) {
    const out = Core.rulesOutcome(b, turn, moves);
    if (out.done) return out.reason === 'win' ? ((/ฝ่าย A/.test(out.result) ? 'red' : 'black') === aSide ? 'A' : 'B') : 'D';
    const ctx = drawContext(moves);
    push((turn === aSide ? A : B).think(b, turn, { timeMs: ms, ...ctx }).path);
  }
  return 'D';
}
const res = { A: 0, B: 0, D: 0 };
for (let o = 0; o < openings; o++) {
  let b = Core.initialBoard(), turn = 'red'; const op = [];
  for (let k = 0; k < 4; k++) { const ms2 = generateMoves(b, turn); const m = ms2[Math.floor(rnd() * ms2.length)]; op.push(m.path); b = m.board; turn = Core.opponent(turn); }
  for (const side of ['red', 'black']) res[play(op, side)]++;
}
console.log(JSON.stringify(res));
