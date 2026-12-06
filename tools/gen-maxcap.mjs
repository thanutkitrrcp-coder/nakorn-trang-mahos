// Dev tool: random small positions where one capture chain clearly takes the most (beginner puzzles).
import * as Core from '../public/mahos-core.js';
import { scoreMoves } from '../public/js/ai.js';
let s = Number(process.argv[2] || 7) >>> 0;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const found = [];
for (let tries = 0; tries < 200000 && found.length < 40; tries++) {
  const b = Array(32).fill(0);
  const nR = 2 + Math.floor(rnd() * 2), nB = 4 + Math.floor(rnd() * 3);
  const put = (p, lo, hi) => { for (let k = 0; k < 50; k++) { const i = lo + Math.floor(rnd() * (hi - lo)); if (!b[i]) { b[i] = p; return; } } };
  for (let k = 0; k < nR; k++) put(Core.P.RED, 12, 32);
  for (let k = 0; k < nB; k++) put(Core.P.BLACK, 4, 28);
  if (rnd() < 0.2) put(Core.P.RED_KING, 0, 32);
  const legal = scoreMoves(b, 'red', 1);
  if (legal.length < 2 || !legal[0].captured) continue;
  const caps = legal.map(x => x.captured).sort((a, c) => c - a);
  if (caps[0] < 3 || caps[0] === caps[1]) continue;
  if (Core.allCaptures(b, 'black').length) continue; // keep it clean: black threatens nothing now
  const sc = scoreMoves(b, 'red', 5);
  if (sc[0].captured !== caps[0] || sc[0].score - sc[1].score < 100) continue;
  found.push({ board: b.join(''), turn: 'red', pv: [sc[0].path], kind: 'maxcap', maxcap: caps[0], pieces: b.filter(Boolean).length });
}
for (const f of found) console.log(JSON.stringify(f));
