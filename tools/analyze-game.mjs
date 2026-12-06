// Dev tool: replays a TXT game and scores every move of one side with a deep search, to find mistakes.
// node tools/analyze-game.mjs <file.txt> <red|black> <depth>
import fs from 'node:fs';
import * as Core from '../public/mahos-core.js';
import { Engine } from '../public/js/ai-strong.js';
import { drawContext } from '../public/js/ai.js';
const [file, side = 'black', depthArg = '12'] = process.argv.slice(2);
const parsed = Core.parseTrainingText(fs.readFileSync(file, 'utf8'));
const moves = parsed.lines.main.moves;
const e = new Engine(21);
for (let i = 0; i < moves.length; i++) {
  const m = moves[i];
  if (m.turnBefore !== side) continue;
  const ctx = drawContext(moves.slice(0, i));
  e.load(m.beforeBoard, m.turnBefore);
  const list = e.generate(e.side);
  if (list.length < 2) continue;
  const depth = Number(depthArg);
  // iterative deepening on the root for good ordering, then exact scores at the final depth
  e.think(m.beforeBoard, m.turnBefore, { maxDepth: depth, timeMs: 1e9, random: () => 0, ...ctx });
  e.load(m.beforeBoard, m.turnBefore);
  e.deadline = Infinity; e.nodes = 0;
  const scores = list.map((mv) => {
    e.make(mv);
    const irr = mv.caps.length > 0 || mv.piece === 1 || mv.piece === 3 || mv.promote;
    e.rep = new Set([e.lo + ':' + e.hi]);
    const sc = -e.search(depth - 1, -100001, 100001, 1, irr ? 0 : ctx.count16 + 1);
    e.unmake(mv);
    return { path: mv.path.map(x => x + 1).join(mv.caps.length ? 'x' : '-'), sc };
  }).sort((a, b) => b.sc - a.sc);
  const played = m.path.map(x => x + 1).join(m.captured.length ? 'x' : '-');
  const mine = scores.find(s => s.path === played);
  const loss = scores[0].sc - (mine ? mine.sc : 0);
  console.log(JSON.stringify({ move: Math.floor(i / 2) + 1, played, playedScore: mine?.sc, best: scores[0].path, bestScore: scores[0].sc, loss }));
}
