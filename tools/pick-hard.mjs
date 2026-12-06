// Dev tool: turns tools/gen-hard.mjs output into public/js/puzzles-builtin.js (v5.11 set).
// node tools/pick-hard.mjs file1.jsonl file2.jsonl ... > public/js/puzzles-builtin.js
import fs from 'node:fs';
import * as Core from '../public/mahos-core.js';

const LEVELS = [
  null,
  { name: 'อุ่นเครื่อง', desc: 'หาตาที่ได้เปรียบ 1-2 ตา', want: 20 },
  { name: 'ต่อกินยาว', desc: 'เลือกทางกินที่ได้มากที่สุด กินต่อ 3 ตัวขึ้นไป', want: 25 },
  { name: 'ส่งกิน', desc: 'ยอมเสีย 1 ตัว เพื่อกินคืนมากกว่า', want: 30 },
  { name: 'คิดล่วงหน้า 3 ตา', desc: 'ไม่ต้องส่งกิน แต่ต้องคิดต่อเนื่อง', want: 25 },
  { name: 'กลฮอส', desc: 'ใช้ฮอสหรือเข้าฮอส เพื่อกินยาวหรือปิดเกม', want: 30 },
  { name: 'ส่งกินหลายตัว', desc: 'ยอมเสีย 2 ตัวขึ้นไป แล้วกวาดกระดาน', want: 30 },
  { name: 'ขั้นเทพ', desc: 'กลหมาก 4-5 ตา', want: 40 }
];

const OVER = Number(process.env.OVERSAMPLE || 1); // >1: print candidates (jsonl) for tools/verify-deep.mjs
const all = process.argv.slice(2).flatMap(f => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse));
const seen = new Set();
const pool = [];
for (const x of all) {
  const key = x.board + x.turn;
  if (seen.has(key)) continue;
  seen.add(key);
  const board = x.board.split('').map(Number);
  let b = board, t = x.turn, kingMove = false;
  for (const p of x.pv) {
    const v = Core.validateCompleteMove(b, t, p);
    if (!v.ok) throw new Error('bad line ' + key);
    if (t === x.turn && Core.isKing(b[p[0]])) kingMove = true;
    b = v.board; t = v.turnAfter;
  }
  // after the answer the opponent must not simply take something back (unless the game is won)
  if (!x.win && Core.allCaptures(b, t).length) continue;
  const firstCaps = Core.allCaptures(board, x.turn);
  let level;
  if (x.studentMoves >= 4 || (x.firstQuiet && x.sac >= 1 && x.maxChain >= 3 && x.studentMoves >= 3)) level = 7;
  else if (x.sac >= 2) level = 6;
  else if (kingMove) level = 5;
  else if (x.sac === 1) level = 3;
  else if (x.studentMoves === 1 && x.maxChain >= 3 && firstCaps.length) level = 2;
  else if (x.studentMoves >= 3) level = 4;
  else level = 1;
  const difficulty = x.studentMoves * 3 + x.sac * 2 + x.maxChain + (x.firstQuiet ? 3 : 0) + x.pieces / 4;
  pool.push({ ...x, level, difficulty });
}
const side = t => t === 'red' ? 'ฝ่าย A' : 'ฝ่าย B';
const out = [];
const counts = [];
for (let lv = 1; lv < LEVELS.length; lv++) {
  const xs = pool.filter(c => c.level === lv).sort((a, b) => a.difficulty - b.difficulty);
  // spread across the difficulty range instead of taking only the easiest
  const want = Math.min(Math.round(LEVELS[lv].want * OVER), xs.length);
  const pick = [];
  for (let k = 0; k < want; k++) pick.push(xs[Math.floor(k * xs.length / want)]);
  counts.push(`${lv}:${pick.length}/${xs.length}`);
  if (OVER > 1) { pick.forEach(c => console.log(JSON.stringify(c))); continue; }
  pick.forEach((c, i) => {
    const goal = c.win
      ? `${side(c.turn)} เดิน: เดินให้ชนะ`
      : `${side(c.turn)} เดิน: กินให้ได้ ${c.capMe} ตัว` + (c.capThem ? ` (ยอมเสียได้ ${c.capThem} ตัว)` : ' โดยไม่เสียหมาก');
    out.push({
      id: `h${lv}${String(i + 1).padStart(2, '0')}`,
      level: lv,
      title: `${LEVELS[lv].name} ข้อ ${i + 1}`,
      goal,
      board: c.board,
      turn: c.turn,
      solution: c.pv.map(p => p.map(n => n + 1).join('-')).join(' ')
    });
  });
}
console.error(counts.join('  '), 'total', out.length);
if (OVER <= 1) console.log(`// Built-in Puzzle Drill set (v5.11): original puzzles found by tools/gen-hard.mjs in random
// positions and picked by tools/pick-hard.mjs. Every answer move is the engine's clear best
// (at least 1.5 pawns better than any other move, 7 plies deep) and the line is legal under
// Nakorn Trang rules. board = 32 digits (0 empty, 1 A, 2 A king, 3 B, 4 B king), squares 1-32;
// solution = full line, student and opponent moves in turn, squares joined by "-".
export const PUZZLE_LEVELS = ${JSON.stringify(LEVELS.map(l => l && { name: l.name, desc: l.desc }))};
export const BUILTIN_PUZZLES = ${JSON.stringify(out, null, 1)};`);
