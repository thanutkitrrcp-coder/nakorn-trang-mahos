// Dev tool: keeps only candidates whose every answer move is still clearly best at a deeper search.
// node tools/verify-cands.mjs <depth> <part> <parts> < candidates.jsonl > verified.jsonl
import fs from 'node:fs';
import * as Core from '../public/mahos-core.js';
import { scoreMoves } from '../public/js/ai.js';
const [depth = 9, part = 0, parts = 1] = process.argv.slice(2).map(Number);
const rows = fs.readFileSync(0, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
for (let i = part; i < rows.length; i += parts) {
  const x = rows[i];
  let b = x.board.split('').map(Number), t = x.turn, ok = true;
  for (let k = 0; k < x.pv.length; k++) {
    const v = Core.validateCompleteMove(b, t, x.pv[k]);
    if (k % 2 === 0) {
      const sc = scoreMoves(b, t, Math.max(5, depth - k));
      if (sc.length >= 2) {
        const ans = sc.find(m => m.board.every((q, j) => q === v.board[j]));
        const other = sc.filter(m => !m.board.every((q, j) => q === v.board[j]));
        if (!ans || ans !== sc[0] || ans.score - other[0].score < 100) { ok = false; break; }
      }
    }
    b = v.board; t = v.turnAfter;
  }
  if (ok) console.log(JSON.stringify(x));
}
