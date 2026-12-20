// ============================================================================
// NAKORN TRANG MAHOS — Puzzle Drill logic (v5.10, Phase 3)
// Pure functions, no DOM (tested in Node). A puzzle is a start position plus the full answer line:
// the student's moves and the opponent's replies in turn. Teachers make puzzles with the existing
// "ตั้งกระดาน" tool (set the position, play the answer as the main line); they travel as a link /
// QR code or inside a TXT file. Nothing about students is stored.
// ============================================================================
import * as Core from '../mahos-core.js';

export const MAX_SOLUTION_PLIES = 15;
const TEXT_MAX = { title: 60, goal: 120, hint: 160 };

function cleanText(s, max) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f|~]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Checks every move with the referee. Returns a clean puzzle or throws a Thai message.
export function makePuzzle({ id, title, goal, hint, board, turn, solution, level, source, alts }) {
  if (!Core.validBoard(board)) throw new Error('ตำแหน่งกระดานของโจทย์ไม่ถูกต้อง');
  const side = turn === 'black' ? 'black' : 'red';
  const paths = (Array.isArray(solution) ? solution : []).slice(0, MAX_SOLUTION_PLIES);
  if (!paths.length) throw new Error('โจทย์ต้องมีเฉลยอย่างน้อย 1 ตา (เดินเฉลยต่อจากตำแหน่งที่ตั้งไว้)');
  let b = board.slice(), t = side;
  const boards = [b];
  for (const p of paths) {
    const v = Core.validateCompleteMove(b, t, p);
    if (!v.ok) throw new Error('เฉลยมีตาเดินที่ผิดกติกา: ' + v.message);
    b = v.board; t = v.turnAfter;
    boards.push(b);
  }
  // v5.14: a one-move puzzle (made from a game mistake) may accept other moves that are just as good
  const okAlts = paths.length === 1 && Array.isArray(alts)
    ? alts.filter(a => Array.isArray(a) && Core.validateCompleteMove(board, side, a).ok).slice(0, 12).map(a => a.slice())
    : [];
  const out = {
    id: String(id || puzzleId(board, side, paths)),
    title: cleanText(title, TEXT_MAX.title) || 'โจทย์ของครู',
    goal: cleanText(goal, TEXT_MAX.goal) || defaultGoal(side),
    hint: cleanText(hint, TEXT_MAX.hint),
    board: board.slice(),
    turn: side,
    solution: paths.map(p => p.slice()),
    boards,
    level: Number.isInteger(level) && level >= 1 && level <= 9 ? level : (paths.length <= 1 ? 1 : (paths.length <= 3 ? 2 : 3)),
    source: source || 'teacher'
  };
  if (okAlts.length) out.alts = okAlts;
  return out;
}

// Stable short id from the position and answer, so the same puzzle saved twice is kept once.
export function puzzleId(board, turn, paths) {
  const s = board.join('') + turn + paths.map(p => p.join('-')).join(' ');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 't' + (h >>> 0).toString(36);
}

export function studentSide(p) { return p.turn; }
export function studentMoveCount(p) { return Math.ceil(p.solution.length / 2); }

// Is `path` (played at ply `step`) the answer? A different path that leaves exactly the same
// board (e.g. a capture chain taken in another order) counts as right too.
export function checkStep(p, step, path) {
  const expected = p.solution[step];
  if (!expected) return { ok: false, done: true };
  const before = p.boards[step];
  const turn = step % 2 === 0 ? p.turn : Core.opponent(p.turn);
  const v = Core.validateCompleteMove(before, turn, path);
  if (!v.ok) return { ok: false, illegal: true, message: v.message };
  const same = Core.samePath(path, expected) || v.board.every((x, i) => x === p.boards[step + 1][i]) ||
    (step === 0 && Array.isArray(p.alts) && p.alts.some(a => Core.samePath(a, path)));
  return { ok: same, done: same && step + 1 >= p.solution.length };
}

export function notation(path, board) {
  const v = Core.validateCompleteMove(board, Core.sideOf(board[path[0]]) || 'red', path);
  return path.map(i => i + 1).join(v.ok && v.captured.length ? 'x' : '-');
}

// ---------------------------------------------------------------- from the board / TXT
// The teacher's current game: start position of the main line, and its moves as the answer.
export function puzzleFromLines(lines, meta = {}) {
  const main = lines && lines.main;
  if (!main) throw new Error('ไม่พบแนวหลัก');
  const comments = main.moves.map(m => m.comment).filter(Boolean);
  return makePuzzle({
    title: meta.title,
    goal: meta.goal && meta.goal !== 'ฝึกอิสระ' ? meta.goal : '',
    hint: meta.hint || comments[0] || '',
    board: main.baseBoard,
    turn: main.baseTurn,
    solution: main.moves.map(m => m.path),
    source: 'teacher'
  });
}

// ---------------------------------------------------------------- share links / QR
// Format (then compact bytes + base64url): "P1" | packed board | A/B | moves "22-18 9-18-25" | title | goal | hint
// Several puzzles are joined with "~". The default instruction is left out and rebuilt on opening.
export function defaultGoal(turn) {
  return `${turn === 'black' ? 'ฝ่าย B' : 'ฝ่าย A'} เดิน: หาตาเดินที่ดีที่สุด`;
}
export function encodePuzzles(list) {
  return base64urlEncode(list.map(puzzleChunk).join('~'));
}
// One puzzle as text (v5.17: also used inside homework links)
export function puzzleChunk(p) {
  return [
    'P1',
    packBoard(p.board),
    p.turn === 'black' ? 'B' : 'A',
    p.solution.map(x => x.map(i => i + 1).join('-')).join(' '),
    cleanText(p.title, TEXT_MAX.title),
    p.goal === defaultGoal(p.turn) ? '' : cleanText(p.goal, TEXT_MAX.goal),
    cleanText(p.hint, TEXT_MAX.hint)
  ].join('|').replace(/\|+$/, '');
}

export function decodePuzzles(code) {
  const text = base64urlDecode(String(code || '').trim());
  const out = [];
  for (const chunk of text.split('~').slice(0, 30)) {
    const p = puzzleFromChunk(chunk);
    if (p) out.push(p);
  }
  if (!out.length) throw new Error('ลิงก์โจทย์ไม่ถูกต้องหรือไม่ครบ');
  return out;
}
export function puzzleFromChunk(chunk) {
  const f = String(chunk || '').split('|');
  const board = f[0] === 'P1' ? unpackBoard(f[1] || '') : null;
  if (!board) return null;
  try {
    return makePuzzle({
      board,
      turn: f[2] === 'B' ? 'black' : 'red',
      solution: parseMoves(f[3]),
      title: f[4], goal: f[5], hint: f[6],
      source: 'teacher'
    });
  } catch (_) { return null; } // skip a broken puzzle, keep the rest
}

export function parseMoves(str) {
  return String(str || '').trim().split(/\s+/).filter(Boolean)
    .map(tok => tok.split(/[-x]/).map(n => parseInt(n, 10) - 1))
    .filter(p => p.length >= 2 && p.every(i => Number.isInteger(i) && i >= 0 && i < 32));
}

// Built-in format: board as a digit string, solution as "a-b c-d-e".
export function fromBuiltin(b) {
  return makePuzzle({
    id: b.id, title: b.title, goal: b.goal, level: b.level, source: 'builtin',
    board: b.board.split('').map(Number), turn: b.turn, solution: parseMoves(b.solution)
  });
}

// Compact bytes: ASCII as is, Thai letters (U+0E00-U+0E7F) as one byte each (like TIS-620),
// anything else becomes "?". Keeps a puzzle with a Thai title small enough for one QR code.
export function base64urlEncode(str) {
  let bin = '';
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if (c < 0x80) bin += ch;
    else if (c >= 0x0E00 && c <= 0x0E7F) bin += String.fromCharCode(c - 0x0E00 + 0x80);
    else bin += '?';
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function base64urlDecode(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  let bin;
  try { bin = atob(b64); } catch (_) { throw new Error('ลิงก์โจทย์ไม่ถูกต้องหรือไม่ครบ'); }
  let out = '';
  for (let i = 0; i < bin.length; i++) {
    const c = bin.charCodeAt(i);
    out += c < 0x80 ? bin[i] : String.fromCharCode(c - 0x80 + 0x0E00);
  }
  return out;
}

// 32 squares of 0-4 as one base-36 number (15 characters instead of 32).
function packBoard(board) {
  let n = 0n;
  for (const v of board) n = n * 5n + BigInt(v);
  return n.toString(36);
}
function unpackBoard(str) {
  if (!/^[0-9a-z]{1,16}$/.test(str)) return null;
  let n = 0n;
  for (const ch of str) n = n * 36n + BigInt(parseInt(ch, 36));
  const out = Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n % 5n); n /= 5n; }
  return n === 0n ? out : null;
}
