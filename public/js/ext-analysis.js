// ============================================================================
// NAKORN TRANG MAHOS — Game analysis for external test matches (v5.13)
// Pure functions (no DOM), shared by the app, the Node tests and tools/testset.mjs.
// A game is replayed; every move of our computer is re-searched with level 6 in "exact" mode
// (every root move gets a real score), and moves that lose clearly against the best one are
// collected as "mistake positions". The teacher can send those to us as a test set.
// ============================================================================
import * as Core from '../mahos-core.js';
import { drawContext, levelInfo } from './ai.js';

export const MISTAKE_LOSS = 40;      // score units: 100 = one pawn
const WIN_EDGE = 99000;               // scores above this mean a forced win was found

export const LOG_HEADER = 'NAKORN TRANG MAHOS • EXTERNAL MATCH LOG v1';
export const TESTSET_HEADER = 'NAKORN TRANG MAHOS • AI TESTSET v1';

export function pathText(board, side, path) {
  const chk = Core.validateCompleteMove(board, side, path);
  if (chk.ok && chk.notation) return chk.notation;
  return path.map(i => i + 1).join('-');
}

// One job per move of `side` in the main line (moves need beforeBoard / afterBoard).
export function analysisJobs(moves, side) {
  const jobs = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.turnBefore !== side || !Array.isArray(m.beforeBoard)) continue;
    const ctx = drawContext(moves.slice(0, i));
    jobs.push({ ply: i, moveNo: Math.floor(((m.n || i + 1) + 1) / 2), board: m.beforeBoard.slice(), side, played: m.path.slice(), ...ctx });
  }
  return jobs;
}

// res = engine answer with opts.exact (res.scores = every root move with its score)
export function judgeMove(job, res) {
  if (!res || !Array.isArray(res.scores) || res.scores.length < 2) return null;
  const best = res.scores[0];
  const mine = res.scores.find(s => Core.samePath(s.path, job.played));
  if (!mine || Core.samePath(best.path, job.played)) return null;
  if (best.score > WIN_EDGE && mine.score > WIN_EDGE) return null;    // both win: only slower
  if (best.score < -WIN_EDGE && mine.score < -WIN_EDGE) return null;  // lost anyway
  const loss = best.score - mine.score;
  if (loss < MISTAKE_LOSS) return null;
  return {
    ply: job.ply,
    moveNo: job.moveNo,
    board: job.board.join(''),
    side: job.side,
    count16: job.count16 || 0,
    played: pathText(job.board, job.side, job.played),
    best: pathText(job.board, job.side, best.path),
    bestScore: best.score,
    playedScore: mine.score,
    loss: Math.min(loss, 9999),
    depth: res.depth || 0
  };
}

export function lossLabel(m) {
  if (m.bestScore > WIN_EDGE) return 'พลาดทางชนะ';
  if (m.playedScore < -WIN_EDGE) return 'เดินแล้วแพ้แน่';
  const pcs = m.loss / 100;
  return pcs >= 0.95 ? `เสียประมาณ ${pcs.toFixed(1)} ตัว` : 'เสียเปรียบตำแหน่ง';
}

// ---------------------------------------------------------------- test-set text file
// board: 32 digits, square 1 first (0 empty, 1 pawn A, 2 king A, 3 pawn B, 4 king B)
export function testsetText(items) {
  const out = [
    TESTSET_HEADER,
    '# กระดาน 32 ตัว (ช่อง 1-32): 0 ว่าง 1 เบี้ย A 2 ฮอส A 3 เบี้ย B 4 ฮอส B',
    '# กระดาน | ฝ่ายที่เดิน | ตาที่เดินพลาด | ตาที่ควรเดิน | เสีย (100 = 1 ตัว) | นับ 16 ตา | คู่แข่ง | ระดับ | วันที่',
    `# จำนวน ${items.length} ตำแหน่ง`
  ];
  for (const it of items) {
    out.push([it.board, it.side === 'red' ? 'A' : 'B', it.played, it.best, it.loss, it.count16 || 0,
      String(it.opponent || '-').replace(/[|\n\r]/g, ' '), it.level || '-', String(it.at || '').slice(0, 10)].join(' | '));
  }
  return out.join('\n') + '\n';
}

export function parseTestset(text) {
  const items = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('NAKORN')) continue;
    const f = line.split('|').map(s => s.trim());
    if (f.length < 4 || !/^[0-4]{32}$/.test(f[0])) continue;
    items.push({ board: f[0].split('').map(Number), side: f[1] === 'A' ? 'red' : 'black', played: f[2], best: f[3],
      loss: Number(f[4]) || 0, count16: Number(f[5]) || 0, opponent: f[6] || '', level: f[7] || '', at: f[8] || '' });
  }
  return items;
}

// ---------------------------------------------------------------- scoreboard and game log
// Win/draw/loss table per opponent and level (pure; exported for the tests)
export function scoreTable(games) {
  const rows = new Map();
  for (const g of games) {
    const key = `${g.opponent}\u0000${g.level}`;
    if (!rows.has(key)) rows.set(key, { opponent: g.opponent, level: g.level, W: 0, D: 0, L: 0, n: 0 });
    const r = rows.get(key);
    if (r[g.result] != null) { r[g.result]++; r.n++; }
  }
  return [...rows.values()]
    .map(r => ({ ...r, pct: r.n ? Math.round(100 * (r.W + r.D / 2) / r.n) : 0 }))
    .sort((a, b) => a.opponent.localeCompare(b.opponent, 'th') || b.level - a.level);
}

// ---------------------------------------------------------------- TXT log (export / import)
export function gamesToLog(games) {
  const out = [LOG_HEADER, `จำนวนเกม : ${games.length}`, ''];
  for (const g of games) {
    const { txt, ...meta } = g;
    out.push('#GAME ' + JSON.stringify(meta), txt.replace(/^﻿/, '').trim(), '#END', '');
  }
  return out.join('\n');
}
export function logToGames(text) {
  const src = String(text || '').replace(/^﻿/, '');
  if (!src.includes(LOG_HEADER)) throw new Error('ไม่ใช่ไฟล์บันทึกการทดสอบ (ต้องขึ้นต้นด้วย ' + LOG_HEADER + ')');
  const games = [];
  const re = /^#GAME (.+)\r?\n([\s\S]*?)^#END/mg;
  let m;
  while ((m = re.exec(src))) {
    let meta;
    try { meta = JSON.parse(m[1]); } catch (_) { continue; }
    const txt = m[2].trim();
    if (!meta || !meta.id || !['W', 'D', 'L'].includes(meta.result)) continue;
    Core.parseTrainingText(txt); // throws on a broken game
    games.push({
      id: String(meta.id).slice(0, 40),
      at: String(meta.at || '').slice(0, 30),
      opponent: String(meta.opponent || 'AI ภายนอก').slice(0, 40),
      level: levelInfo(meta.level).id,
      aiSide: meta.aiSide === 'black' ? 'black' : 'red',
      result: meta.result,
      reason: String(meta.reason || '').slice(0, 80),
      plies: Number(meta.plies) || 0,
      note: String(meta.note || '').slice(0, 200),
      mistakes: Array.isArray(meta.mistakes) ? meta.mistakes.slice(0, 80) : undefined,
      analyzedMs: Number(meta.analyzedMs) || undefined,
      txt
    });
  }
  return games;
}

