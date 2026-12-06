// Dev tool: replays a TXT game and lists the mistakes of one side, the same way the app's
// "วิเคราะห์" button does (level 6 engine, exact root scores).
// node tools/analyze-game.mjs <file.txt> <red|black> [ms per move = 3000]
import fs from 'node:fs';
import * as Core from '../public/mahos-core.js';
import { Engine } from '../public/js/ai-strong.js';
import { analysisJobs, judgeMove, lossLabel } from '../public/js/ext-analysis.js';
const [file, side = 'black', msArg = '3000'] = process.argv.slice(2);
const parsed = Core.parseTrainingText(fs.readFileSync(file, 'utf8'));
const e = new Engine(21);
for (const job of analysisJobs(parsed.lines.main.moves, side)) {
  const res = e.think(job.board, job.side, { timeMs: Number(msArg), exact: true, random: () => 0, count16: job.count16, seen: job.seen });
  const m = judgeMove(job, res);
  if (m) console.log(`ตา ${m.moveNo}: ${m.played} -> ควร ${m.best} (${lossLabel(m)}, loss ${m.loss}, depth ${m.depth})`);
}
