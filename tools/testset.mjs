// Dev tool: checks the level 6 engine against a test set exported by the teacher
// (ตารางคะแนน → "ชุดตำแหน่งที่พลาด"). Counts how many positions the engine now avoids the bad move.
// node tools/testset.mjs <mahos_ai_testset.txt> [ms per position = 3500]
import fs from 'node:fs';
import { Engine } from '../public/js/ai-strong.js';
import { parseTestset, pathText } from '../public/js/ext-analysis.js';
const [file, msArg = '3500'] = process.argv.slice(2);
const items = parseTestset(fs.readFileSync(file, 'utf8'));
const e = new Engine(21);
let avoided = 0, matched = 0;
for (const it of items) {
  const res = e.think(it.board, it.side, { timeMs: Number(msArg), random: () => 0, count16: it.count16 });
  const mv = res ? pathText(it.board, it.side, res.path) : '-';
  if (mv !== it.played) avoided++;
  if (mv === it.best) matched++;
  console.log(`${mv === it.played ? 'ยังพลาด' : 'ผ่าน   '}  เดิน ${mv}  (เดิมพลาด ${it.played}, ควร ${it.best}, ${it.opponent})`);
}
console.log(`\nเลี่ยงตาที่พลาดได้ ${avoided}/${items.length}, ตรงกับตาที่ควรเดิน ${matched}/${items.length}`);
