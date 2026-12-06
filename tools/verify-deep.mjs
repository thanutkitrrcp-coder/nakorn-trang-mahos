// Dev tool: re-checks built-in puzzles deeper than the generator did.
// node tools/verify-deep.mjs <depth> <part> <parts>  → ids whose answer is not clearly best
import * as Core from '../public/mahos-core.js';
import { scoreMoves } from '../public/js/ai.js';
import { BUILTIN_PUZZLES } from '../public/js/puzzles-builtin.js';
import { fromBuiltin } from '../public/js/puzzle.js';
const [depth = 9, part = 0, parts = 1] = process.argv.slice(2).map(Number);
for (let i = part; i < BUILTIN_PUZZLES.length; i += parts) {
  const p = fromBuiltin(BUILTIN_PUZZLES[i]);
  for (let k = 0; k < p.solution.length; k += 2) {
    const turn = p.turn;
    const sc = scoreMoves(p.boards[k], turn, Math.max(5, depth - k));
    if (sc.length < 2) continue;
    const best = sc[0], ans = sc.find(x => Core.samePath(x.path, p.solution[k]));
    const second = sc.find(x => x !== ans);
    const sameBoard = (x) => x.board.every((v, j) => v === p.boards[k + 1][j]);
    if (!sameBoard(best) || ans.score - second.score < 100) {
      console.log(JSON.stringify({ id: p.id, step: k, ans: ans.score, best: best.score, second: second.score }));
      break;
    }
  }
}
