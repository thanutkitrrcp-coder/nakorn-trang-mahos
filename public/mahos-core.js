// ============================================================================
// NAKORN TRANG MAHOS CORE ENGINE v5.12.1 (Isomorphic ES Module: Client & Server)
// Thai Checkers Locked Rules Spec (Phase 0):
//  - 8x8 board, 32 playable dark squares (index 0..31 -> display 1..32)
//  - Side A (red, moves first): starts at 24..31, moves up (row -> 0)
//  - Side B (black/white): starts at 0..7, moves down (row -> 7)
//  - Forced capture & full multi-capture = 1 Ply
//  - Man promotes at last row and STOPS immediately (no continuing capture as King)
//  - King (Hos): flying move & flying capture, landing IMMEDIATELY 1 square behind captured piece
//  - Nakorn Trang Custom Draw Rules: 32 plies (16 steps each) without pawn/capture/promotion,
//    OR 3-fold canonical position + side-to-move repetition. Win takes precedence over draw.
// ============================================================================

export const APP_VERSION = '5.12.1'; // Single source of truth for the app version (v5.6)
export const P = { EMPTY: 0, RED: 1, RED_KING: 2, BLACK: 3, BLACK_KING: 4 };
export const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

// ----------------------------------------------------------------------------
// v5.6 SECURITY HELPERS: safe ids, colors and annotation keys (H1/H2)
// ----------------------------------------------------------------------------
export const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const ANN_COLORS = ['gold', 'red', 'green'];

export function isSafeId(v) {
  // Also rejects names that collide with Object.prototype (__proto__, constructor, ...)
  return typeof v === 'string' && SAFE_ID_RE.test(v) && !(v in Object.prototype);
}

export function safeId(v, fallback = '') {
  if (isSafeId(v)) return v;
  const cleaned = String(v ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  return isSafeId(cleaned) ? cleaned : fallback;
}

export function safeColor(c) {
  return ANN_COLORS.includes(c) ? c : 'gold';
}

export function safeAnnKey(k) {
  const m = String(k ?? '').match(/^([A-Za-z0-9_-]{1,40})@(-1|\d{1,4})$/);
  return m && isSafeId(m[1]) ? `${m[1]}@${m[2]}` : '';
}

function randomToken() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  } catch (_) {}
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Unique variation id (M5): random UUID part + collision check against existing lines
export function newLineId(lines) {
  for (let i = 0; i < 20; i++) {
    const id = 'v_' + randomToken();
    if (!lines || !Object.prototype.hasOwnProperty.call(lines, id)) return id;
  }
  let n = Object.keys(lines || {}).length + 1;
  while (lines && Object.prototype.hasOwnProperty.call(lines, 'v_n' + n)) n++;
  return 'v_n' + n;
}

export function hasLine(lines, id) {
  return !!lines && typeof id === 'string' && Object.prototype.hasOwnProperty.call(lines, id) && !!lines[id];
}

export function initialBoard() {
  const b = Array(32).fill(P.EMPTY);
  for (let i = 0; i < 8; i++) b[i] = P.BLACK;
  for (let i = 24; i < 32; i++) b[i] = P.RED;
  return b;
}

export function validBoard(b) {
  return Array.isArray(b) && b.length === 32 && b.every(v => Number.isInteger(v) && v >= 0 && v <= 4);
}

export function cleanBoard(b) {
  return validBoard(b) ? b.slice() : initialBoard();
}

export function idxToRC(i) {
  const r = Math.floor(i / 4);
  const c = (i % 4) * 2 + (r % 2 === 0 ? 1 : 0);
  return [r, c];
}

export function rcToIdx(r, c) {
  if (r < 0 || r > 7 || c < 0 || c > 7 || (r + c) % 2 !== 1) return -1;
  return r * 4 + Math.floor(c / 2);
}

export function sideOf(p) {
  return p === P.RED || p === P.RED_KING ? 'red' : (p === P.BLACK || p === P.BLACK_KING ? 'black' : '');
}

export function isKing(p) {
  return p === P.RED_KING || p === P.BLACK_KING;
}

export function opponent(s) {
  return s === 'red' ? 'black' : 'red';
}

export function forwardDirs(s) {
  return s === 'red' ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
}

export function isPromotionRow(s, r) {
  return s === 'red' ? r === 0 : r === 7;
}

export function promote(p) {
  return p === P.RED ? P.RED_KING : (p === P.BLACK ? P.BLACK_KING : p);
}

export function getCaptures(board, idx) {
  const piece = board[idx];
  const side = sideOf(piece);
  if (!side) return [];
  const [r, c] = idxToRC(idx);
  const out = [];
  if (!isKing(piece)) {
    for (const [dr, dc] of forwardDirs(side)) {
      const mid = rcToIdx(r + dr, c + dc);
      const to = rcToIdx(r + 2 * dr, c + 2 * dc);
      if (mid >= 0 && to >= 0 && sideOf(board[mid]) === opponent(side) && board[to] === P.EMPTY) {
        out.push({ to, captured: mid, capture: true });
      }
    }
    return out;
  }
  // King (Hos): flying capture, MUST land immediately 1 square behind the captured enemy piece (TC-04)
  for (const [dr, dc] of DIRS) {
    let rr = r + dr, cc = c + dc, enemy = -1;
    while (true) {
      const j = rcToIdx(rr, cc);
      if (j < 0) break;
      const v = board[j];
      if (v === P.EMPTY) {
        if (enemy >= 0) {
          out.push({ to: j, captured: enemy, capture: true });
          break; // Immediately behind captured enemy only
        }
        rr += dr; cc += dc;
        continue;
      }
      if (sideOf(v) === side) break;
      if (enemy >= 0) break; // Two enemies in a row
      enemy = j;
      rr += dr; cc += dc;
    }
  }
  return out;
}

export function getNormalMoves(board, idx) {
  const piece = board[idx];
  const side = sideOf(piece);
  if (!side) return [];
  const [r, c] = idxToRC(idx);
  const out = [];
  if (!isKing(piece)) {
    for (const [dr, dc] of forwardDirs(side)) {
      const to = rcToIdx(r + dr, c + dc);
      if (to >= 0 && board[to] === P.EMPTY) out.push({ to, capture: false });
    }
    return out;
  }
  for (const [dr, dc] of DIRS) {
    let rr = r + dr, cc = c + dc;
    while (true) {
      const j = rcToIdx(rr, cc);
      if (j < 0 || board[j] !== P.EMPTY) break;
      out.push({ to: j, capture: false });
      rr += dr; cc += dc;
    }
  }
  return out;
}

export function allCaptures(board, side) {
  const out = [];
  for (let i = 0; i < 32; i++) {
    if (sideOf(board[i]) === side) {
      const targets = getCaptures(board, i);
      if (targets.length) out.push({ from: i, targets });
    }
  }
  return out;
}

export function legalForPiece(board, idx, side) {
  const forced = allCaptures(board, side);
  if (forced.length) {
    const hit = forced.find(x => x.from === idx);
    return hit ? hit.targets : [];
  }
  return sideOf(board[idx]) === side ? getNormalMoves(board, idx) : [];
}

export function sideHasMove(board, side) {
  if (allCaptures(board, side).length) return true;
  for (let i = 0; i < 32; i++) {
    if (sideOf(board[i]) === side && getNormalMoves(board, i).length) return true;
  }
  return false;
}

export function validateCompleteMove(beforeBoard, turnBefore, path) {
  if (!validBoard(beforeBoard)) return { ok: false, message: 'ข้อมูลกระดานไม่ถูกต้อง' };
  const side = turnBefore === 'black' ? 'black' : 'red';
  if (!Array.isArray(path) || path.length < 2 || path.length > 20 || path.some(v => !Number.isInteger(v) || v < 0 || v > 31)) {
    return { ok: false, message: 'เส้นทางการเดินหมากไม่ถูกต้อง' };
  }
  const board = beforeBoard.slice();
  let from = path[0];
  if (sideOf(board[from]) !== side) {
    return { ok: false, message: 'หมากต้นทางไม่ตรงฝ่ายที่ถึงตาเดิน' };
  }
  const captured = [];
  let promoted = false;
  let lastWasCapture = false;

  for (let i = 1; i < path.length; i++) {
    const to = path[i];
    const legal = i === 1 ? legalForPiece(board, from, side) : getCaptures(board, from);
    const target = legal.find(x => x.to === to);
    if (!target) return { ok: false, message: 'ตาเดินไม่ถูกต้องตามกติกาหมากฮอสไทย' };
    if (i > 1 && !target.capture) return { ok: false, message: 'ตาเดินต่อเนื่องต้องเป็นการกินเท่านั้น' };
    if (i < path.length - 1 && !target.capture) return { ok: false, message: 'ไม่สามารถเดินต่อหลังตาเดินปกติได้' };

    const piece = board[from];
    board[from] = P.EMPTY;
    board[to] = piece;
    lastWasCapture = !!target.capture;
    if (target.capture) {
      board[target.captured] = P.EMPTY;
      captured.push(target.captured);
    }
    const [r] = idxToRC(to);
    if (!isKing(piece) && isPromotionRow(side, r)) {
      board[to] = promote(piece);
      promoted = true;
    }
    from = to;
    if (i < path.length - 1) {
      if (promoted) return { ok: false, message: 'เบี้ยที่กินเข้าแถวฮอสต้องหยุดทันที (TC-03)' };
      const cont = getCaptures(board, from);
      if (!cont.some(x => x.to === path[i + 1])) {
        return { ok: false, message: 'ลำดับการกินต่อเนื่องไม่ถูกต้อง' };
      }
    }
  }

  if (lastWasCapture && !promoted && getCaptures(board, from).length > 0) {
    return { ok: false, message: 'ยังมีการกินต่อ ต้องกินให้ครบในตาเดียว' };
  }

  const notation = path.map(i => i + 1).join(captured.length ? 'x' : '-') + (promoted ? 'H' : '');
  return {
    ok: true,
    board,
    captured,
    promoted,
    notation,
    turnAfter: opponent(side)
  };
}

// ----------------------------------------------------------------------------
// MOVE TREE & NAKORN TRANG DRAW RULES AUDIT
// ----------------------------------------------------------------------------

export function newLine(id, name, baseBoard, baseTurn, parentLineId = null, parentPointer = -1, basePly = 0) {
  return {
    id,
    name: String(name || id).slice(0, 80),
    parentLineId: parentLineId || null,
    parentPointer: Number.isInteger(parentPointer) ? parentPointer : -1,
    basePly: Number(basePly) || 0,
    baseBoard: cleanBoard(baseBoard),
    baseTurn: baseTurn === 'black' ? 'black' : 'red',
    moves: []
  };
}

export function samePath(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((v, i) => Number(v) === Number(b[i]));
}

export function buildHistoryPath(lines, targetLineId) {
  const visited = new Set();
  function walk(id) {
    const line = lines && lines[id];
    if (!line || visited.has(id)) return [];
    visited.add(id);
    let prefix = [];
    if (line.parentLineId && lines[line.parentLineId]) {
      const parent = lines[line.parentLineId];
      const parentPath = walk(parent.id);
      const keep = Math.max(0, Math.min(parentPath.length, (Number(parent.basePly) || 0) + (Number(line.parentPointer) || 0) + 1));
      prefix = parentPath.slice(0, keep);
    }
    return prefix.concat((line.moves || []).map((move, pointer) => ({
      lineId: line.id,
      pointer,
      ply: (Number(line.basePly) || 0) + pointer + 1,
      move
    })));
  }
  return walk(targetLineId || 'main');
}

export function chronologyMoves(lines, lineId, pointer) {
  const line = lines && lines[lineId];
  if (!line) return [];
  const path = buildHistoryPath(lines, lineId);
  const end = Math.max(0, Math.min(path.length, (Number(line.basePly) || 0) + Number(pointer) + 1));
  return path.slice(0, end).map(x => x.move);
}

export function positionKey(board, turn) {
  return board.join(',') + '|' + turn;
}

export function isIrreversibleMove(m) {
  const path = Array.isArray(m.path) ? m.path : [];
  const from = path[0], to = path[path.length - 1];
  const before = Array.isArray(m.beforeBoard) ? m.beforeBoard : [];
  const after = Array.isArray(m.afterBoard) ? m.afterBoard : [];
  const piece = before[from];
  const finalPiece = after[to];
  const pawn = piece === P.RED || piece === P.BLACK;
  const promotion = !!m.promoted || (piece === P.RED && finalPiece === P.RED_KING) || (piece === P.BLACK && finalPiece === P.BLACK_KING);
  const capture = (Array.isArray(m.captured) && m.captured.length > 0) ||
    (before.filter(x => x !== 0).length > after.filter(x => x !== 0).length);
  return { yes: !!(pawn || capture || promotion), pawn, capture, promotion };
}

export function rulesAuditTimeline(moves) {
  moves = Array.isArray(moves) ? moves : [];
  const events = [], perMove = [];
  const seen = new Map();
  let count16 = 0, start16Ply = null, lastResetPly = null;
  let repeat = 1, repeatFirstPly = 0;

  if (moves.length && validBoard(moves[0].beforeBoard)) {
    seen.set(positionKey(moves[0].beforeBoard, moves[0].turnBefore), { count: 1, firstPly: 0 });
  }

  for (let i = 0; i < moves.length; i++) {
    const move = moves[i], ply = i + 1;
    const irr = isIrreversibleMove(move);
    const oldCount = count16;
    if (irr.yes) {
      count16 = 0; start16Ply = null; lastResetPly = ply;
      seen.clear();
      if (oldCount > 0) {
        events.push({ kind: '16-reset', ply, startPly: ply, count: 0, title: 'รีเซ็ตการนับ 16 ก้าว' });
      }
    } else {
      count16++;
      if (count16 === 1) {
        start16Ply = ply;
        events.push({ kind: '16-start', ply, startPly: ply, count: 1, title: 'เริ่มนับ 16 ก้าว (1/32)' });
      }
    }
    const k = positionKey(move.afterBoard, move.turnAfter);
    const hit = seen.get(k) || { count: 0, firstPly: ply };
    repeat = hit.count + 1;
    repeatFirstPly = hit.firstPly;
    seen.set(k, { count: repeat, firstPly: repeatFirstPly });

    if (repeat === 2) events.push({ kind: 'repeat-warning', ply, startPly: repeatFirstPly, count: 2, title: 'พบตำแหน่งซ้ำ 2/3' });
    if (repeat === 3) events.push({ kind: 'repeat-draw', ply, startPly: repeatFirstPly, count: 3, title: 'เสมอ: ตำแหน่งซ้ำ 3 ครั้ง' });
    if (!irr.yes && count16 === 31 && repeat < 3) events.push({ kind: '16-warning', ply, startPly: start16Ply, count: 31, title: 'นับ 16 ก้าว: 31/32 เหลืออีก 1' });
    if (!irr.yes && count16 === 32 && repeat < 3) events.push({ kind: '16-draw', ply, startPly: start16Ply, count: 32, title: 'เสมอ: ครบ 32 Ply (ฝ่ายละ 16)' });

    perMove.push({ ply, count16, start16Ply, lastResetPly, repeat, repeatFirstPly, irreversible: irr.yes, reset: irr.yes && oldCount > 0 });
  }

  const last = perMove[perMove.length - 1] || { ply: 0, count16: 0, start16Ply: null, lastResetPly: null, repeat: 1, repeatFirstPly: moves.length ? 0 : null };
  return { events, perMove, ...last };
}

export function rulesOutcome(board, turn, moves) {
  const red = board.filter(p => sideOf(p) === 'red').length;
  const black = board.filter(p => sideOf(p) === 'black').length;
  let winner = '';
  if (!red) winner = 'black';
  else if (!black) winner = 'red';
  else if (!sideHasMove(board, turn)) winner = opponent(turn);

  const audit = rulesAuditTimeline(moves);
  // Win takes precedence over draw (TC-08)
  if (winner) {
    return { done: true, result: (winner === 'red' ? 'ฝ่าย A ชนะ' : 'ฝ่าย B ชนะ'), reason: 'win', count16: audit.count16, repeat: audit.repeat };
  }
  if (audit.repeat >= 3) {
    return { done: true, result: 'เสมอ: ตำแหน่งกระดานซ้ำครบ 3 ครั้ง', reason: 'repetition', count16: audit.count16, repeat: audit.repeat };
  }
  if (audit.count16 >= 32) {
    return { done: true, result: 'เสมอ: ครบ 32 Ply (ฝ่ายละ 16 ก้าว)', reason: '16steps', count16: audit.count16, repeat: audit.repeat };
  }
  return { done: false, result: '', reason: '', count16: audit.count16, repeat: audit.repeat };
}

export function applyMoveToLines(lines, activeLineId, pointer, path, meta = {}) {
  const parent = hasLine(lines, activeLineId) ? lines[activeLineId] : lines.main;
  if (!parent) return { ok: false, message: 'ไม่พบสายการเดินหลัก' };
  const ptr = Math.max(-1, Math.min(parent.moves.length - 1, Number(pointer)));
  const beforeBoard = ptr < 0 ? parent.baseBoard.slice() : parent.moves[ptr].afterBoard.slice();
  const turnBefore = ptr < 0 ? parent.baseTurn : parent.moves[ptr].turnAfter;

  const checked = validateCompleteMove(beforeBoard, turnBefore, path);
  if (!checked.ok) return checked;

  const entry = {
    n: (parent.basePly || 0) + ptr + 2,
    side: turnBefore,
    notation: checked.notation,
    path: path.slice(),
    captured: checked.captured.slice(),
    beforeBoard: beforeBoard.slice(),
    afterBoard: checked.board.slice(),
    turnBefore,
    turnAfter: checked.turnAfter,
    promoted: checked.promoted,
    comment: String(meta.comment || '').slice(0, 300),
    badge: ['★', '!', '?'].includes(meta.badge) ? meta.badge : '',
    at: new Date().toISOString()
  };

  let nextLineId = parent.id;
  let nextPointer = ptr + 1;
  let branched = false;
  let branchName = '';

  const existingNext = parent.moves[ptr + 1] || null;
  // meta.forceBranch (L12): a legacy v5.3 variation that continues AFTER the last move must still
  // become its own variation instead of being appended to the parent line.
  const wantBranch = ptr < parent.moves.length - 1 || !!meta.forceBranch;
  if (existingNext && samePath(existingNext.path, entry.path)) {
    nextPointer = ptr + 1;
  } else if (wantBranch) {
    const child = Object.values(lines).find(
      l => l.parentLineId === parent.id && l.parentPointer === ptr && l.moves.length > 0 && samePath(l.moves[0].path, entry.path)
    );
    if (child) {
      nextLineId = child.id;
      nextPointer = 0;
      branchName = child.name;
    } else {
      const id = newLineId(lines);
      const count = Object.values(lines).filter(l => l.id !== 'main').length + 1;
      const name = meta.branchName || ('แนวเดินย่อย ' + count);
      const basePly = (parent.basePly || 0) + ptr + 1;
      const created = newLine(id, name, beforeBoard, turnBefore, parent.id, ptr, basePly);
      created.moves.push(entry);
      lines[id] = created;
      nextLineId = id;
      nextPointer = 0;
      branched = true;
      branchName = name;
    }
  } else {
    entry.n = (parent.basePly || 0) + parent.moves.length + 1;
    parent.moves.push(entry);
    nextPointer = parent.moves.length - 1;
  }

  const targetLine = lines[nextLineId];
  const finalMove = targetLine.moves[nextPointer];
  const pth = finalMove.path;
  const lastMove = { from: pth[Math.max(0, pth.length - 2)], to: pth[pth.length - 1] };

  return {
    ok: true,
    lineId: nextLineId,
    pointer: nextPointer,
    move: finalMove,
    board: finalMove.afterBoard.slice(),
    turn: finalMove.turnAfter,
    lastMove,
    branched,
    branchName
  };
}

// ----------------------------------------------------------------------------
// v5.6 COMPACT STORAGE / WIRE FORMAT (M2, L9)
// beforeBoard of move i is always the afterBoard of move i-1 (or the line's baseBoard),
// so it is dropped for storage & network and restored with hydrateLines().
// ----------------------------------------------------------------------------
export function compactLines(lines) {
  const out = {};
  for (const [id, line] of Object.entries(lines || {})) {
    if (!line) continue;
    out[id] = { ...line, moves: (line.moves || []).map(m => { const { beforeBoard, ...rest } = m; return rest; }) };
  }
  return out;
}

export function hydrateLines(lines) {
  for (const line of Object.values(lines || {})) {
    if (!line || !Array.isArray(line.moves)) continue;
    let prev = line.baseBoard;
    for (const m of line.moves) {
      if (!Array.isArray(m.beforeBoard) && Array.isArray(prev)) m.beforeBoard = prev.slice();
      prev = m.afterBoard;
    }
  }
  return lines;
}

// v5.6 (M1/M7/H1/L6): rebuild a move tree from untrusted input by replaying every path
// through the rule engine. Only main.baseBoard/baseTurn, line names, parent links, paths,
// comments and badges are taken from the input; every board is recomputed.
export function rebuildLinesFromInput(rawLines, opts = {}) {
  const maxLines = Number(opts.maxLines) || 40;
  const maxMoves = Number(opts.maxMoves) || 300;
  const fbBoard = validBoard(opts.fallbackBoard) ? opts.fallbackBoard : initialBoard();
  const fbTurn = opts.fallbackTurn === 'black' ? 'black' : 'red';
  const src = rawLines && typeof rawLines === 'object' && !Array.isArray(rawLines) ? rawLines : {};
  const rawMain = Object.prototype.hasOwnProperty.call(src, 'main') && src.main && typeof src.main === 'object' ? src.main : null;
  const lines = {
    main: newLine('main', (rawMain && rawMain.name) || 'แนวหลัก',
      rawMain && validBoard(rawMain.baseBoard) ? rawMain.baseBoard : fbBoard,
      rawMain ? (rawMain.baseTurn === 'black' ? 'black' : 'red') : fbTurn)
  };
  const idMap = Object.create(null);
  idMap.main = 'main';
  let dropped = 0;

  const replay = (rawLine, newId) => {
    const moves = Array.isArray(rawLine.moves) ? rawLine.moves.slice(0, maxMoves) : [];
    let lineId = newId, ptr = -1;
    for (const rm of moves) {
      const path = rm && Array.isArray(rm.path) ? rm.path.map(Number) : null;
      const line = lines[lineId];
      if (!path) { dropped++; break; }
      const before = ptr < 0 ? line.baseBoard : line.moves[ptr].afterBoard;
      const turn = ptr < 0 ? line.baseTurn : line.moves[ptr].turnAfter;
      const chk = validateCompleteMove(before, turn, path);
      if (!chk.ok) { dropped++; break; }
      line.moves.push({
        n: (line.basePly || 0) + line.moves.length + 1,
        side: turn,
        notation: chk.notation,
        path: path.slice(),
        captured: chk.captured.slice(),
        beforeBoard: before.slice(),
        afterBoard: chk.board.slice(),
        turnBefore: turn,
        turnAfter: chk.turnAfter,
        promoted: chk.promoted,
        comment: String(rm.comment || '').replace(/[\r\n]+/g, ' ').slice(0, 300),
        badge: ['★', '!', '?'].includes(rm.badge) ? rm.badge : '',
        at: typeof rm.at === 'string' ? rm.at.slice(0, 30) : new Date().toISOString()
      });
      ptr++;
    }
  };

  if (rawMain) replay(rawMain, 'main');

  // Children in dependency order (parent must already exist); main is always processed first.
  let pending = Object.entries(src).filter(([id, l]) => id !== 'main' && l && typeof l === 'object');
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    const next = [];
    for (const [rawId, rl] of pending) {
      const parentNew = idMap[String(rl.parentLineId || 'main')];
      if (!parentNew) { next.push([rawId, rl]); continue; }
      progress = true;
      if (Object.keys(lines).length >= maxLines) { dropped++; continue; }
      const parent = lines[parentNew];
      const pp = Number.isInteger(rl.parentPointer) ? rl.parentPointer : -1;
      if (pp < -1 || pp > parent.moves.length - 1) { dropped++; continue; }
      let newId = isSafeId(rawId) && !lines[rawId] ? rawId : newLineId(lines);
      const before = pp < 0 ? parent.baseBoard : parent.moves[pp].afterBoard;
      const turn = pp < 0 ? parent.baseTurn : parent.moves[pp].turnAfter;
      lines[newId] = newLine(newId, rl.name || 'แนวเดินย่อย', before, turn, parentNew, pp, (parent.basePly || 0) + pp + 1);
      idMap[rawId] = newId;
      replay(rl, newId);
    }
    pending = next;
  }
  dropped += pending.length;
  return { lines, idMap, dropped };
}

// ----------------------------------------------------------------------------
// PEN STROKE SIMPLIFICATION & ANNOTATION SANITIZER (Prevents Storage Bloat)
// ----------------------------------------------------------------------------

export function simplifyPenPoints(points, minDist = 0.012, maxPoints = 55) {
  if (!Array.isArray(points) || !points.length) return [];
  const clean = [];
  for (const raw of points) {
    const x = Math.max(0, Math.min(1, Number(raw?.x)));
    const y = Math.max(0, Math.min(1, Number(raw?.y)));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const rx = Math.round(x * 1000) / 1000;
    const ry = Math.round(y * 1000) / 1000;
    if (!clean.length) {
      clean.push({ x: rx, y: ry });
    } else {
      const prev = clean[clean.length - 1];
      if (Math.hypot(rx - prev.x, ry - prev.y) >= minDist) {
        clean.push({ x: rx, y: ry });
      }
    }
  }
  if (points.length > 1) {
    const lastRaw = points[points.length - 1];
    const lx = Math.round(Math.max(0, Math.min(1, Number(lastRaw?.x) || 0)) * 1000) / 1000;
    const ly = Math.round(Math.max(0, Math.min(1, Number(lastRaw?.y) || 0)) * 1000) / 1000;
    const tail = clean[clean.length - 1];
    if (!tail || tail.x !== lx || tail.y !== ly) clean.push({ x: lx, y: ly });
  }
  if (clean.length <= maxPoints) return clean;
  const sampled = [clean[0]];
  const step = (clean.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    sampled.push(clean[Math.round(i * step)]);
  }
  sampled.push(clean[clean.length - 1]);
  return sampled;
}

export function sanitizeAnnotations(items, maxItems = 120) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const clamp01 = (v) => Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 1000) / 1000;
  for (const raw of items.slice(-maxItems)) {
    if (!raw || typeof raw !== 'object') continue;
    const id = safeId(raw.id, 'a_' + out.length);
    const color = safeColor(raw.color);
    if (raw.type === 'pen') {
      const pts = simplifyPenPoints(raw.points, 0.012, 55);
      if (pts.length > 1) out.push({ id, type: 'pen', color, points: pts });
    } else if (raw.type === 'arrow') {
      out.push({ id, type: 'arrow', color, x1: clamp01(raw.x1), y1: clamp01(raw.y1), x2: clamp01(raw.x2), y2: clamp01(raw.y2) });
    } else if (raw.type === 'circle') {
      out.push({ id, type: 'circle', color, cx: clamp01(raw.cx), cy: clamp01(raw.cy), r: Math.max(0.02, Math.min(0.5, clamp01(raw.r))) });
    } else if (raw.type === 'highlight') {
      const row = Math.max(0, Math.min(7, Math.floor(Number(raw.row) || 0)));
      const col = Math.max(0, Math.min(7, Math.floor(Number(raw.col) || 0)));
      out.push({ id, type: 'highlight', color, row, col });
    } else if (raw.type === 'text') {
      const text = String(raw.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
      if (text) out.push({ id, type: 'text', color, x: clamp01(raw.x), y: clamp01(raw.y), text });
    }
  }
  return out;
}

// ----------------------------------------------------------------------------
// TXT v2.0 (Human-First PGN-Style) & TXT v1.0 (Legacy) SERIALIZER / PARSER
// ----------------------------------------------------------------------------

function isStandardStart(board, turn) {
  const std = initialBoard();
  return turn === 'red' && board.every((v, i) => v === std[i]);
}

export function formatStartCompact(board, turn) {
  if (isStandardStart(board, turn)) return 'มาตรฐาน';
  const a = [], ha = [], b = [], hb = [];
  board.forEach((v, i) => {
    if (v === P.RED) a.push(i + 1);
    else if (v === P.RED_KING) ha.push(i + 1);
    else if (v === P.BLACK) b.push(i + 1);
    else if (v === P.BLACK_KING) hb.push(i + 1);
  });
  return `A:${a.join(',') || '-'} HA:${ha.join(',') || '-'} | B:${b.join(',') || '-'} HB:${hb.join(',') || '-'} | เดิน:${turn === 'black' ? 'B' : 'A'}`;
}

function parseStartCompact(str) {
  const s = String(str || '').trim();
  if (!s || s.startsWith('มาตรฐาน')) return { board: initialBoard(), turn: 'red' };
  const board = Array(32).fill(P.EMPTY);
  const put = (regex, piece) => {
    const m = s.match(regex);
    if (!m || !m[1] || m[1] === '-') return;
    m[1].split(',').forEach(num => {
      const idx = parseInt(num.trim(), 10) - 1;
      if (idx >= 0 && idx < 32) board[idx] = piece;
    });
  };
  put(/(?:^|\s|\|)A\s*[: ]?\s*([0-9,-]+)/i, P.RED);
  put(/(?:^|\s|\|)HA\s*[: ]?\s*([0-9,-]+)/i, P.RED_KING);
  put(/(?:^|\s|\|)B\s*[: ]?\s*([0-9,-]+)/i, P.BLACK);
  put(/(?:^|\s|\|)HB\s*[: ]?\s*([0-9,-]+)/i, P.BLACK_KING);
  const tm = s.match(/เดิน\s*[: ]?\s*([AB])/i);
  const turn = tm && tm[1].toUpperCase() === 'B' ? 'black' : 'red';
  return { board, turn };
}

function formatLineMovesV2(lines, lineId) {
  const line = lines[lineId];
  if (!line || !line.moves.length) return '';
  const parts = [];
  let needNumberNext = false;

  for (let i = 0; i < line.moves.length; i++) {
    const m = line.moves[i];
    const ply = (line.basePly || 0) + i + 1;
    const moveNo = Math.floor((ply - 1) / 2) + 1;
    const isRed = m.side === 'red';
    let token = '';
    if (isRed) token += `${moveNo}. `;
    else if (i === 0 || needNumberNext) token += `${moveNo}... `;
    token += m.notation + (m.badge || '');
    if (m.comment && m.comment.trim()) {
      token += ` {${m.comment.trim().replace(/[{}]/g, '').replace(/[\r\n]+/g, ' ')}}`;
    }
    parts.push(token);
    needNumberNext = false;

    // PGN Standard: emit alternatives to move `i` (parentPointer === i - 1, including -1 before move 1!)
    const alternatives = Object.values(lines).filter(l => l.parentLineId === lineId && l.parentPointer === i - 1);
    for (const child of alternatives) {
      const sub = formatLineMovesV2(lines, child.id);
      if (sub) {
        parts.push(`(${sub})`);
        needNumberNext = true;
      }
    }
  }
  return parts.join(' ');
}

function squareFromNorm(x, y) {
  const c = Math.max(0, Math.min(7, Math.floor(x * 8)));
  const r = Math.max(0, Math.min(7, Math.floor(y * 8)));
  const idx = rcToIdx(r, c);
  return idx >= 0 ? idx + 1 : 0;
}

function normCenterFromSquare(sqNum) {
  const idx = Number(sqNum) - 1;
  if (idx < 0 || idx > 31) return { x: 0.5, y: 0.5 };
  const [r, c] = idxToRC(idx);
  return { x: (c + 0.5) / 8, y: (r + 0.5) / 8 };
}

export function serializeTxtV2(session) {
  const lines = session.lines || { main: newLine('main', 'แนวหลัก', initialBoard(), 'red') };
  const main = lines.main;
  const dateStr = (session.createdAt || new Date().toISOString()).slice(0, 10);
  const out = [
    'NAKORN TRANG MAHOS • TXT v2.0',
    `ชื่อการฝึก : ${session.title || 'การฝึกซ้อมหมากฮอสไทย'}`,
    `วันที่ : ${dateStr}`,
    `ฝ่าย A : ${session.playerA || 'ผู้เล่น A'} | ฝ่าย B : ${session.playerB || 'ผู้เล่น B'}`,
    `เป้าหมาย : ${session.goal || 'ฝึกอิสระ'} | ผล : ${session.result || '-'}`,
    '',
    '[START]',
    formatStartCompact(main.baseBoard, main.baseTurn),
    '',
    '[MOVES]'
  ];
  const moveStr = formatLineMovesV2(lines, 'main');
  out.push(moveStr || '-');

  // Drawings section (compact: supports arrow, circle, mark, text, AND simplified pen strokes)
  const drawLines = [];
  const annSets = session.annotationSets || {};
  for (const [key, items] of Object.entries(annSets)) {
    if (!Array.isArray(items) || !items.length) continue;
    const cmds = [];
    for (const a of items) {
      const col = safeColor(a.color || a.style);
      if (a.type === 'arrow') {
        const s1 = squareFromNorm(a.x1, a.y1), s2 = squareFromNorm(a.x2, a.y2);
        if (s1 && s2) cmds.push(`arrow(${s1}->${s2}, ${col})`);
      } else if (a.type === 'circle') {
        const sc = squareFromNorm(a.cx, a.cy);
        if (sc) cmds.push(`circle(${sc}, ${col})`);
      } else if (a.type === 'highlight') {
        const idx = rcToIdx(a.row, a.col);
        if (idx >= 0) cmds.push(`mark(${idx + 1}, ${col})`);
      } else if (a.type === 'text' && a.text) {
        const st = squareFromNorm(a.x, a.y);
        const safeText = String(a.text).replace(/[\r\n]+/g, ' ').replace(/"/g, "'").replace(/\(/g, '[').replace(/\)/g, ']');
        if (st) cmds.push(`text(${st}, "${safeText}", ${col})`);
      } else if (a.type === 'pen' && Array.isArray(a.points) && a.points.length > 1) {
        const simp = simplifyPenPoints(a.points, 0.018, 40);
        if (simp.length > 1) {
          const ptsStr = simp.map(p => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`).join(';');
          cmds.push(`pen(${ptsStr}, ${col})`);
        }
      }
    }
    if (cmds.length) drawLines.push(`@${key} : ${cmds.join(', ')}`);
  }
  if (drawLines.length) {
    out.push('', '[DRAWINGS]', ...drawLines);
  }

  out.push('', '[NOTE]', (session.notes || '-').trim() || '-');
  return out.join('\n');
}

function tokenizeMovesV2(str) {
  const tokens = [];
  let i = 0;
  const n = str.length;
  while (i < n) {
    const ch = str[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(' || ch === ')') { tokens.push({ type: ch }); i++; continue; }
    if (ch === '{') {
      let j = i + 1, text = '';
      while (j < n && str[j] !== '}') { text += str[j++]; }
      tokens.push({ type: 'comment', value: text.trim() });
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < n && !/[\s(){}]/.test(str[j])) j++;
    const word = str.slice(i, j);
    i = j;
    if (/^\d+\.+$/.test(word)) continue;
    const mm = word.match(/^(\d+(?:[-–x×]\d+)+)(H)?([★!?])?$/i);
    if (mm) {
      const nums = mm[1].split(/[-–x×]/i).map(v => parseInt(v, 10) - 1);
      tokens.push({ type: 'move', path: nums, badge: mm[3] || '' });
    }
  }
  return tokens;
}

function getBoardAndTurnAt(lines, lineId, ptr) {
  const line = lines[lineId];
  if (!line) return null;
  if (ptr < 0) return { board: line.baseBoard, turn: line.baseTurn };
  const m = line.moves[ptr];
  return m ? { board: m.afterBoard, turn: m.turnAfter } : null;
}

export function parseTrainingText(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) throw new Error('ข้อความว่างเปล่า');

  // 1) Legacy TXT v1.0 detection
  if (text.startsWith('NAKORN TRANG MAHOS TRAINING ONLINE • TXT v1.0')) {
    const marker = '[DATA_JSON]\n';
    const idx = text.indexOf(marker);
    if (idx < 0) throw new Error('ไฟล์ TXT v1.0 ไม่มีส่วน [DATA_JSON]');
    const obj = JSON.parse(text.slice(idx + marker.length).trim());
    const mainBase = obj.lines?.main?.baseBoard || obj.board || initialBoard();
    const mainTurn = obj.lines?.main?.baseTurn || obj.turn || 'red';
    // v5.6: never trust ids/boards from the JSON block (H1/M7) — replay everything through the engine
    const { lines } = rebuildLinesFromInput(obj.lines && obj.lines.main ? obj.lines : null, {
      fallbackBoard: validBoard(mainBase) ? mainBase : initialBoard(),
      fallbackTurn: mainTurn
    });
    const annotationSets = {};
    if (obj.annotationSets && typeof obj.annotationSets === 'object') {
      for (const [k, items] of Object.entries(obj.annotationSets)) {
        const key = safeAnnKey(k);
        const clean = sanitizeAnnotations(items);
        if (key && clean.length) annotationSets[key] = clean;
      }
    }
    return {
      title: obj.title || 'นำเข้าจาก TXT v1.0',
      playerA: obj.playerA || 'ผู้เล่น A',
      playerB: obj.playerB || 'ผู้เล่น B',
      goal: obj.goal || 'ฝึกอิสระ',
      result: obj.result || '',
      notes: obj.notes || obj.session?.notes || '',
      lines,
      annotationSets,
      format: 'TXT1'
    };
  }

  // 2) TXT v2.0 or raw move list
  const getHeader = (label) => {
    const m = text.match(new RegExp('^' + label + '\\s*:\\s*([^|\\n]+)', 'm'));
    return m ? m[1].trim() : '';
  };
  const getInlineHeader = (label) => {
    const m = text.match(new RegExp(label + '\\s*:\\s*([^|\\n]+)'));
    return m ? m[1].trim() : '';
  };
  const getSection = (name) => {
    const m = text.match(new RegExp('\\[' + name + '\\]\\n([\\s\\S]*?)(?=\\n\\[[A-Z_]+\\]\\n|$)'));
    return m ? m[1].trim() : '';
  };

  const title = getHeader('ชื่อการฝึก') || 'นำเข้าจากข้อความ';
  const playerA = getInlineHeader('ฝ่าย A') || 'ผู้เล่น A';
  const playerB = getInlineHeader('ฝ่าย B') || 'ผู้เล่น B';
  const goal = getInlineHeader('เป้าหมาย') || 'ฝึกอิสระ';
  const rawResult = getInlineHeader('ผล');
  const result = rawResult && rawResult !== '-' ? rawResult : '';
  const rawNote = getSection('NOTE');
  const notes = rawNote && rawNote !== '-' ? rawNote : '';

  const startSec = getSection('START');
  const { board: startBoard, turn: startTurn } = parseStartCompact(startSec);
  const movesSec = getSection('MOVES') || (text.includes('[START]') ? '' : text);

  const lines = { main: newLine('main', 'แนวหลัก', startBoard, startTurn, null, -1, 0) };
  const tokens = tokenizeMovesV2(movesSec);

  let pos = 0;
  function peekFirstMoveInVariation(fromPos) {
    for (let k = fromPos; k < tokens.length; k++) {
      if (tokens[k].type === ')') return null;
      if (tokens[k].type === 'move') return tokens[k];
    }
    return null;
  }

  function parseBranch(lineId, startPtr, forceFirstBranch = false) {
    let curLineId = lineId;
    let curPtr = startPtr;
    let forceNext = forceFirstBranch;
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.type === ')') { pos++; return; }
      if (tok.type === '(') {
        pos++;
        // Smart Fork Detection:
        //  1) PGN standard (v5.4+): variation is an alternative to move `curPtr` -> fork at `curPtr - 1`
        //  2) Legacy v5.3 fallback: variation continues after move `curPtr` -> fork at `curPtr`
        let forkPtr = curPtr >= 0 ? curPtr - 1 : -1;
        let forceBranch = false;
        const nextMv = peekFirstMoveInVariation(pos);
        if (nextMv && curPtr >= 0) {
          const stAlt = getBoardAndTurnAt(lines, curLineId, curPtr - 1);
          const altValid = stAlt && validateCompleteMove(stAlt.board, stAlt.turn, nextMv.path).ok;
          if (!altValid) {
            const stCont = getBoardAndTurnAt(lines, curLineId, curPtr);
            if (stCont && validateCompleteMove(stCont.board, stCont.turn, nextMv.path).ok) {
              forkPtr = curPtr;
              forceBranch = true;
            }
          }
        }
        parseBranch(curLineId, forkPtr, forceBranch);
        continue;
      }
      if (tok.type === 'comment') {
        const line = lines[curLineId];
        if (line && curPtr >= 0 && line.moves[curPtr]) {
          line.moves[curPtr].comment = tok.value;
        }
        pos++;
        continue;
      }
      if (tok.type === 'move') {
        pos++;
        const res = applyMoveToLines(lines, curLineId, curPtr, tok.path, { badge: tok.badge, forceBranch: forceNext });
        forceNext = false;
        if (!res.ok) {
          throw new Error(`ตาเดิน ${tok.path.map(x => x + 1).join('-')} ไม่ถูกกติกา: ${res.message}`);
        }
        curLineId = res.lineId;
        curPtr = res.pointer;
      }
    }
  }

  parseBranch('main', -1);

  // Parse optional [DRAWINGS] (supports arrow, circle, mark, text, AND pen)
  const annotationSets = {};
  const drawSec = getSection('DRAWINGS');
  if (drawSec) {
    for (const lineStr of drawSec.split('\n')) {
      const lm = lineStr.trim().match(/^@([^\s:]+)\s*:\s*(.+)$/);
      if (!lm) continue;
      const key = safeAnnKey(lm[1].includes('@') ? lm[1] : `main@${lm[1]}`);
      if (!key) continue;
      const list = [];
      const regex = /(arrow|circle|mark|text|pen)\(([^)]+)\)/g;
      let m;
      while ((m = regex.exec(lm[2])) !== null) {
        const kind = m[1], body = m[2];
        if (kind === 'arrow') {
          const am = body.match(/(\d+)\s*->\s*(\d+)(?:\s*,\s*(\w+))?/);
          if (am) {
            const p1 = normCenterFromSquare(am[1]), p2 = normCenterFromSquare(am[2]);
            list.push({ id: 'ann_' + list.length, type: 'arrow', color: am[3] || 'gold', x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
          }
        } else if (kind === 'circle') {
          const cm = body.match(/(\d+)(?:\s*,\s*(\w+))?/);
          if (cm) {
            const pc = normCenterFromSquare(cm[1]);
            list.push({ id: 'ann_' + list.length, type: 'circle', color: cm[2] || 'gold', cx: pc.x, cy: pc.y, r: 0.055 });
          }
        } else if (kind === 'mark') {
          const mm = body.match(/(\d+)(?:\s*,\s*(\w+))?/);
          if (mm) {
            const idx = parseInt(mm[1], 10) - 1;
            if (idx >= 0 && idx < 32) {
              const [row, col] = idxToRC(idx);
              list.push({ id: 'ann_' + list.length, type: 'highlight', color: mm[2] || 'gold', row, col });
            }
          }
        } else if (kind === 'text') {
          const tm = body.match(/(\d+)\s*,\s*"([^"]+)"(?:\s*,\s*(\w+))?/);
          if (tm) {
            const pt = normCenterFromSquare(tm[1]);
            list.push({ id: 'ann_' + list.length, type: 'text', color: tm[3] || 'gold', x: pt.x, y: pt.y, text: tm[2] });
          }
        } else if (kind === 'pen') {
          const pm = body.match(/^([0-9,;]+)(?:\s*,\s*(\w+))?$/);
          if (pm) {
            const pts = pm[1].split(';').map(pair => {
              const [px, py] = pair.split(',').map(Number);
              return { x: Math.max(0, Math.min(1, px / 1000)), y: Math.max(0, Math.min(1, py / 1000)) };
            }).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
            if (pts.length > 1) {
              list.push({ id: 'ann_' + list.length, type: 'pen', color: pm[2] || 'gold', points: pts });
            }
          }
        }
      }
      const cleanList = sanitizeAnnotations(list);
      if (cleanList.length) annotationSets[key] = cleanList;
    }
  }

  return { title, playerA, playerB, goal, result, notes, lines, annotationSets, format: 'TXT2' };
}
