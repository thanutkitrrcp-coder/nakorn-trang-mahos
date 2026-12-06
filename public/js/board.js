// ============================================================================
// NAKORN TRANG MAHOS — Board GPU Renderer, Drag/Drop, Live Hop & Annotations
// ============================================================================
import * as Core from '/mahos-core.js';
import {
  app, hooks, sqNodes, pieceNodes, $, toast, escapeHtml, newClientId,
  isPrivileged, viewLineId, viewPointer, viewState, nodeKey,
  currentAnnotations, toScreenPt, toCanonPt, cellToScreenRC
} from './state.js';
import { playWoodSound, playSound } from './audio.js';

const { P } = Core;
let lastLaserSent = 0;
let lastStrokeSent = 0;
let remoteHopTimer = null;

export function buildBoardGrid() {
  const grid = $('#boardGrid');
  grid.innerHTML = '';
  for (let cell = 0; cell < 64; cell++) {
    const r = Math.floor(cell / 8), c = cell % 8, dark = (r + c) % 2 === 1;
    const sq = document.createElement('div');
    sq.className = 'sq ' + (dark ? 'dark' : 'light');
    sq.dataset.cell = cell;
    if (dark) {
      const idx = Core.rcToIdx(r, c);
      sq.dataset.idx = idx;
      const num = document.createElement('span');
      num.className = 'sq-num';
      num.textContent = idx + 1;
      sq.appendChild(num);
    }
    sqNodes[cell] = sq;
    grid.appendChild(sq);
  }
}

export function updateBoardSize() {
  if (app.screen !== 'game') return;
  const stage = $('#boardStage');
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  const vw = Math.min(window.innerWidth || rect.width, document.documentElement.clientWidth || rect.width);
  const isMob = vw <= 960;
  const stageW = isMob ? Math.min(rect.width, vw) : rect.width;
  const stStyle = getComputedStyle(stage);
  const padX = (parseFloat(stStyle.paddingLeft) || 0) + (parseFloat(stStyle.paddingRight) || 0);
  const padY = (parseFloat(stStyle.paddingTop) || 0) + (parseFloat(stStyle.paddingBottom) || 0);
  const gapY = parseFloat(stStyle.rowGap || stStyle.gap) || 6;

  let siblingH = 0;
  let visibleSibs = 0;
  for (const child of stage.children) {
    if (child.classList.contains('board-frame') || child.classList.contains('hidden')) continue;
    siblingH += child.getBoundingClientRect().height;
    visibleSibs++;
  }
  const totalGap = visibleSibs * gapY;
  const availW = Math.max(200, stageW - padX - (isMob ? 4 : 8));
  const availH = Math.max(200, rect.height - padY - siblingH - totalGap - 4);
  const size = Math.floor(Math.min(availW, availH, isMob ? 540 : 650));
  document.documentElement.style.setProperty('--board-size', size + 'px');
}

export function renderBoard(animateFrom = null, animateTo = null, dragDropPos = null) {
  const vs = viewState();
  const activeHop = app.pendingCapture
    ? { board: app.pendingCapture.workBoard, turn: app.pendingCapture.turnBefore, last: app.pendingCapture.lastStep }
    : (app.remoteHop
        ? { board: app.remoteHop.board, turn: vs.turn, last: app.remoteHop.lastStep }
        : { board: vs.board, turn: vs.turn, last: vs.lastMove });

  const { board, turn, last } = activeHop;
  const hintsAllowed = app.mode !== 'match' && app.moveHints;
  const forcedSet = (!app.setupMode && hintsAllowed)
    ? new Set(Core.allCaptures(board, turn).map(x => x.from))
    : new Set();

  for (let cell = 0; cell < 64; cell++) {
    const sq = sqNodes[cell];
    sq.style.order = String(app.flipped ? 63 - cell : cell);
    if (sq.dataset.idx !== undefined) {
      const idx = Number(sq.dataset.idx);
      sq.classList.toggle('last-from', !!last && idx === last.from);
      sq.classList.toggle('last-to', !!last && idx === last.to);
      sq.classList.toggle('selected', app.selected === idx);
      sq.querySelectorAll('.hint-dot,.hint-ring').forEach(n => n.remove());
    }
  }

  if (hintsAllowed && app.legalTargets.length) {
    for (const t of app.legalTargets) {
      const sq = sqNodes.find(s => Number(s.dataset.idx) === t.to);
      if (!sq) continue;
      const m = document.createElement('span');
      m.className = t.capture ? 'hint-ring' : 'hint-dot';
      sq.appendChild(m);
    }
  }

  const layer = $('#pieceLayer');
  const activeIndices = new Set();

  // v5.6.1: keep the moving piece's own node (re-key it from its old square to the new one),
  // so only captured pieces leave the board and can play their shatter effect.
  if (animateTo !== null && animateTo !== undefined && board[animateTo] && !pieceNodes.has(animateTo)) {
    const sideCls = Core.sideOf(board[animateTo]) === 'red' ? 'red' : 'black';
    // the mover is the only node of the moving side whose square is now empty (captured pieces are the other side)
    const fromIdx = [...pieceNodes.keys()].find(k => !board[k] &&
      pieceNodes.get(k).firstElementChild?.classList.contains(sideCls));
    if (fromIdx !== undefined) {
      const moving = pieceNodes.get(fromIdx);
      pieceNodes.delete(fromIdx);
      pieceNodes.set(animateTo, moving);
      moving.dataset.idx = animateTo;
    }
  }

  for (let idx = 0; idx < 32; idx++) {
    const val = board[idx];
    if (!val) continue;
    activeIndices.add(idx);
    const [sr, sc] = cellToScreenRC(idx);
    let wrap = pieceNodes.get(idx);
    const isNew = !wrap;

    if (isNew) {
      wrap = document.createElement('div');
      wrap.className = 'piece-wrap';
      wrap.dataset.idx = idx;
      const piece = document.createElement('div');
      wrap.appendChild(piece);
      layer.appendChild(wrap);
      pieceNodes.set(idx, wrap);
    }

    wrap.classList.remove('dragging', 'settling');

    const piece = wrap.firstElementChild;
    const sideCls = Core.sideOf(val) === 'red' ? 'red' : 'black';
    const kingNow = Core.isKing(val);
    const hadKing = !!piece.querySelector('.king-ring');
    piece.className = 'piece ' + sideCls +
      (app.selected === idx ? ' lifted' : '') +
      (forcedSet.has(idx) ? ' forced' : '');
    if (kingNow && !hadKing) {
      // v5.6.1: gold flash when a piece on the board becomes a king (not on first draw / history jumps)
      if (!isNew && animateTo === idx && !app.matchFocus) {
        wrap.classList.remove('promote-flash');
        void wrap.offsetWidth;
        wrap.classList.add('promote-flash');
        setTimeout(() => wrap.classList.remove('promote-flash'), 900);
      }
      const kr = document.createElement('span');
      kr.className = 'king-ring';
      kr.textContent = 'H';
      piece.appendChild(kr);
    } else if (!kingNow && hadKing) {
      piece.innerHTML = '';
    }

    if (dragDropPos && animateTo === idx && !app.matchFocus) {
      wrap.classList.add('settling');
      wrap.style.transform = `translate3d(${dragDropPos.px}%, ${dragDropPos.py}%, 0)`;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          wrap.style.transform = `translate3d(${sc * 100}%, ${sr * 100}%, 0)`;
        });
      });
    } else if (animateFrom !== null && animateTo === idx && !app.matchFocus) {
      const [fr, fc] = cellToScreenRC(animateFrom);
      wrap.style.transform = `translate3d(${fc * 100}%, ${fr * 100}%, 0)`;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          wrap.style.transform = `translate3d(${sc * 100}%, ${sr * 100}%, 0)`;
        });
      });
    } else {
      wrap.style.transform = `translate3d(${sc * 100}%, ${sr * 100}%, 0)`;
    }
  }

  for (const [prevIdx, prevWrap] of pieceNodes.entries()) {
    if (!activeIndices.has(prevIdx)) {
      pieceNodes.delete(prevIdx);
      // v5.6.1: a captured piece shatters and fades (~0.3 s) during a move, so students see what was taken.
      // History jumps, resets and Match Focus still remove pieces instantly.
      if (animateTo !== null && animateTo !== undefined && !app.matchFocus) {
        prevWrap.classList.add('shatter');
        setTimeout(() => prevWrap.remove(), 340);
      } else {
        prevWrap.remove();
      }
    }
  }

  const redCnt = board.filter(p => Core.sideOf(p) === 'red').length;
  const blackCnt = board.filter(p => Core.sideOf(p) === 'black').length;
  if (app.flipped) {
    $('#topCount').textContent = redCnt + ' ตัว';
    $('#botCount').textContent = blackCnt + ' ตัว';
  } else {
    $('#topCount').textContent = blackCnt + ' ตัว';
    $('#botCount').textContent = redCnt + ' ตัว';
  }
}

export function clearRemoteHop() {
  clearTimeout(remoteHopTimer);
  remoteHopTimer = null;
  app.remoteHop = null;
}

export function applyRemoteHop(data) {
  const sq = (v) => Number.isInteger(v) && v >= 0 && v <= 31;
  if (!data || !sq(data.from) || !sq(data.to)) return;
  const vs = viewState();
  if (!app.remoteHop) {
    app.remoteHop = {
      board: vs.board.slice(),
      lastStep: null,
      hopsSeen: 0
    };
  }
  const b = app.remoteHop.board;
  const moving = b[data.from];
  if (!moving) return;
  b[data.from] = P.EMPTY;
  b[data.to] = moving;
  if (typeof data.captured === 'number' && data.captured >= 0 && data.captured < 32) {
    b[data.captured] = P.EMPTY;
  }
  app.remoteHop.lastStep = { from: data.from, to: data.to };
  app.remoteHop.hopsSeen += 1;

  playWoodSound('capture');
  renderBoard(data.from, data.to);

  clearTimeout(remoteHopTimer);
  remoteHopTimer = setTimeout(() => {
    app.remoteHop = null;
    renderBoard();
  }, 5000);
}

// v5.9/5.10: a whole move made by the app itself (computer reply, puzzle opponent, puzzle answer),
// put on the live game and animated hop by hop.
export function playLiveMove(path) {
  const before = app.board.slice();
  const res = Core.applyMoveToLines(app.lines, app.activeLineId, app.pointer, path);
  if (!res.ok) { toast(res.message, 'err'); hooks.renderAll(); return false; }
  app.activeLineId = res.lineId;
  app.pointer = res.pointer;
  app.board = res.board;
  app.turn = res.turn;
  app.lastMove = res.lastMove;
  app.selected = null; app.legalTargets = []; app.pendingCapture = null;
  const out = Core.rulesOutcome(app.board, app.turn, Core.chronologyMoves(app.lines, app.activeLineId, app.pointer));
  if (out.done) { app.status = 'finished'; app.result = out.result; }
  hooks.renderAll({ skipBoard: true });
  animateMovePath(before, path);
  return true;
}

export async function animateMovePath(beforeBoard, path, startFromStep = 0) {
  if (app.matchFocus || !Array.isArray(path) || path.length < 2) {
    renderBoard();
    return;
  }
  let tempBoard = beforeBoard.slice();
  const safeStart = Math.max(0, Math.min(path.length - 2, startFromStep));
  for (let i = 0; i < path.length - 1; i++) {
    const from = path[i], to = path[i + 1];
    const piece = tempBoard[from];
    const [r1, c1] = Core.idxToRC(from);
    const [r2, c2] = Core.idxToRC(to);
    const dr = Math.sign(r2 - r1), dc = Math.sign(c2 - c1);
    let cap = -1;
    let rr = r1 + dr, cc = c1 + dc;
    while (rr !== r2 || cc !== c2) {
      const j = Core.rcToIdx(rr, cc);
      if (j >= 0 && tempBoard[j] !== 0) { cap = j; break; }
      rr += dr; cc += dc;
    }
    tempBoard[from] = 0;
    tempBoard[to] = piece;
    if (cap >= 0) tempBoard[cap] = 0;
    const promoted = (i === path.length - 2 && !Core.isKing(piece) && Core.isPromotionRow(Core.sideOf(piece), r2));
    if (promoted) tempBoard[to] = Core.promote(piece);

    if (i < safeStart) continue;

    playWoodSound(cap >= 0 ? 'capture' : 'move');
    if (promoted) playWoodSound('king');

    const savedPending = app.pendingCapture;
    app.pendingCapture = { workBoard: tempBoard.slice(), turnBefore: Core.sideOf(piece), lastStep: { from, to } };
    renderBoard(from, to);
    app.pendingCapture = savedPending;
    if (i < path.length - 2) await new Promise(r => setTimeout(r, 230));
  }
  setTimeout(() => renderBoard(), 200);
}

function colorHex(c) {
  return c === 'red' ? '#ff5e6c' : (c === 'green' ? '#46d493' : '#e5c46a');
}

// H1/H2: everything placed into SVG markup is either a number or an escaped / allow-listed string
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const aidAttr = (id) => escapeHtml(Core.safeId(id, 'a'));

export function renderAnnotations() {
  const content = $('#annoContent');
  const items = currentAnnotations();
  content.setAttribute('transform', app.flipped ? 'rotate(180 500 500)' : '');
  $('#annoDraft').setAttribute('transform', app.flipped ? 'rotate(180 500 500)' : '');

  content.innerHTML = items.map(a => {
    const col = colorHex(a.color);
    if (a.type === 'pen') {
      const pts = (Array.isArray(a.points) ? a.points : []).map(p => `${num(p && p.x) * 1000},${num(p && p.y) * 1000}`).join(' ');
      return `<polyline data-aid="${aidAttr(a.id)}" points="${pts}" fill="none" stroke="${col}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    if (a.type === 'arrow') {
      return `<line data-aid="${aidAttr(a.id)}" x1="${num(a.x1) * 1000}" y1="${num(a.y1) * 1000}" x2="${num(a.x2) * 1000}" y2="${num(a.y2) * 1000}" stroke="${col}" stroke-width="11" stroke-linecap="round" marker-end="url(#ah-${Core.safeColor(a.color)})"/>`;
    }
    if (a.type === 'circle') {
      return `<circle data-aid="${aidAttr(a.id)}" cx="${num(a.cx) * 1000}" cy="${num(a.cy) * 1000}" r="${num(a.r) * 1000}" fill="none" stroke="${col}" stroke-width="10"/>`;
    }
    if (a.type === 'highlight') {
      return `<rect data-aid="${aidAttr(a.id)}" x="${num(a.col) * 125 + 6}" y="${num(a.row) * 125 + 6}" width="113" height="113" rx="12" fill="${col}" fill-opacity="0.24" stroke="${col}" stroke-width="7"/>`;
    }
    if (a.type === 'text') {
      const rot = app.flipped ? `transform="rotate(180 ${num(a.x) * 1000} ${num(a.y) * 1000})"` : '';
      return `<text data-aid="${aidAttr(a.id)}" x="${num(a.x) * 1000}" y="${num(a.y) * 1000}" ${rot} fill="${col}" stroke="rgba(0,0,0,0.75)" stroke-width="7" paint-order="stroke" font-size="38" font-weight="800" text-anchor="middle">${escapeHtml(a.text)}</text>`;
    }
    return '';
  }).join('');
}

export function renderDraftShape(d) {
  const draft = $('#annoDraft');
  if (!d || typeof d !== 'object' || d.type === 'laser') { draft.innerHTML = ''; return; }
  const color = Core.safeColor(d.color);
  const col = colorHex(color);
  const start = d.start || { x: 0, y: 0 };
  const cur = d.cur || start;
  if (d.type === 'pen') {
    const pts = (Array.isArray(d.points) ? d.points : []).map(p => `${num(p && p.x) * 1000},${num(p && p.y) * 1000}`).join(' ');
    draft.innerHTML = `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
  } else if (d.type === 'arrow') {
    draft.innerHTML = `<line x1="${num(start.x) * 1000}" y1="${num(start.y) * 1000}" x2="${num(cur.x) * 1000}" y2="${num(cur.y) * 1000}" stroke="${col}" stroke-width="11" stroke-linecap="round" marker-end="url(#ah-${color})"/>`;
  } else if (d.type === 'circle') {
    const r = Math.hypot(num(cur.x) - num(start.x), num(cur.y) - num(start.y));
    draft.innerHTML = `<circle cx="${num(start.x) * 1000}" cy="${num(start.y) * 1000}" r="${r * 1000}" fill="none" stroke="${col}" stroke-width="10"/>`;
  } else {
    draft.innerHTML = '';
  }
}

export function showLaser(pt) {
  const el = $('#remoteLaser');
  if (!pt) { el.classList.add('hidden'); return; }
  const sp = toScreenPt({ x: num(pt.x), y: num(pt.y) });
  el.setAttribute('cx', sp.x * 1000);
  el.setAttribute('cy', sp.y * 1000);
  el.classList.remove('hidden');
}

export function pushAnnotations() {
  renderAnnotations();
  if (app.room.online && isPrivileged()) {
    hooks.wsSend({ type: 'annotations_update', nodeKey: nodeKey(), items: currentAnnotations() });
  }
}

function canMoveCurrentBoard(side) {
  if (app.setupMode) return isPrivileged();
  if (app.coachMode.active) return isPrivileged() && app.coachTool === 'move';
  if (app.status === 'finished') return false;
  if (!app.room.online) {
    if (app.puzzle?.active) return side === app.puzzle.side && !app.puzzle.busy; // v5.10: only the student's side
    return !(app.ai?.active && side === app.ai.side); // v5.9: the computer's pieces
  }
  if (!app.room.sessionStarted) return false;
  if (isPrivileged() && app.mode === 'practice') return true;
  return app.room.me?.seat === side;
}

function handleSetupTap(idx) {
  if (app.setupTool === 'cycle') {
    const order = [0, 1, 2, 3, 4];
    const next = order[(order.indexOf(app.board[idx]) + 1) % order.length];
    app.board[idx] = next;
  } else {
    app.board[idx] = Number(app.setupTool);
  }
  playWoodSound('move');
  renderBoard();
}

export function handleSquareTap(idx) {
  if (app.setupMode) { handleSetupTap(idx); return; }
  if (app.coachMode.active && app.coachTool !== 'move') return;

  const vs = viewState();
  const board = app.pendingCapture ? app.pendingCapture.workBoard : vs.board;
  const turn = app.pendingCapture ? app.pendingCapture.turnBefore : vs.turn;

  if (!canMoveCurrentBoard(turn)) {
    playSound('illegal');
    if (app.puzzle?.active && !app.room.online) toast(app.status === 'finished' ? 'ข้อนี้จบแล้ว กดข้อถัดไป หรือลองใหม่' : 'เดินหมากฝ่ายของคุณ');
    else if (app.status === 'finished') toast('เกมจบแล้ว กดเริ่มเกมใหม่เพื่อเล่นต่อ');
    else if (app.room.online && !app.room.sessionStarted) toast('รอเริ่มการแข่งขันก่อน');
    else if (!app.room.online && app.ai?.active) toast('คอมพิวเตอร์กำลังคิด รอสักครู่');
    else toast('ยังไม่ถึงตาของคุณ');
    return;
  }

  if (app.selected !== null) {
    const hit = app.legalTargets.find(t => t.to === idx);
    if (hit) { executeStep(app.selected, hit); return; }
    if (app.pendingCapture) { playSound('illegal'); toast('ต้องกินต่อด้วยหมากตัวเดิม', 'err'); return; }
  }

  const piece = board[idx];
  if (piece && Core.sideOf(piece) === turn) {
    const legal = Core.legalForPiece(board, idx, turn);
    if (!legal.length) {
      playSound('illegal');
      toast(Core.allCaptures(board, turn).length ? 'มีตาบังคับกินบนกระดาน' : 'หมากตัวนี้ไม่มีตาเดิน', 'err');
      return;
    }
    app.selected = idx;
    app.legalTargets = legal;
    renderBoard();
  } else {
    app.selected = null;
    app.legalTargets = [];
    renderBoard();
  }
}

export function executeStep(from, target, dragDropPos = null) {
  const vs = viewState();
  if (!app.pendingCapture) {
    app.pendingCapture = {
      beforeBoard: vs.board.slice(),
      workBoard: vs.board.slice(),
      turnBefore: vs.turn,
      path: [from],
      captured: [],
      lastStep: null
    };
  }
  const pc = app.pendingCapture;
  const b = pc.workBoard;
  const moving = b[from];
  b[from] = P.EMPTY;
  b[target.to] = moving;
  if (target.capture) {
    b[target.captured] = P.EMPTY;
    pc.captured.push(target.captured);
  }
  const [r] = Core.idxToRC(target.to);
  const promoted = !Core.isKing(moving) && Core.isPromotionRow(pc.turnBefore, r);
  if (promoted) b[target.to] = Core.promote(moving);
  pc.path.push(target.to);
  pc.lastStep = { from, to: target.to };

  playWoodSound(target.capture ? 'capture' : 'move');

  if (target.capture && !promoted) {
    const more = Core.getCaptures(b, target.to);
    if (more.length) {
      app.selected = target.to;
      app.legalTargets = more;
      if (app.room.online) {
        hooks.wsSend({
          type: 'ephemeral',
          kind: 'hop',
          data: { from, to: target.to, captured: target.captured }
        });
      }
      renderBoard(dragDropPos ? null : from, target.to, dragDropPos);
      return;
    }
  }

  const fullPath = pc.path.slice();
  const inCoach = app.coachMode.active;
  app.pendingCapture = null;
  app.selected = null;
  app.legalTargets = [];
  if (promoted) playWoodSound('king');

  const res = Core.applyMoveToLines(app.lines, viewLineId(), viewPointer(), fullPath);
  if (!res.ok) { toast(res.message, 'err'); hooks.renderAll(); return; }

  if (inCoach) {
    app.coachMode.lineId = res.lineId;
    app.coachMode.pointer = res.pointer;
    if (res.branched) toast(`สร้าง ${res.branchName} อัตโนมัติ`, 'ok');
  } else {
    app.activeLineId = res.lineId;
    app.pointer = res.pointer;
    app.board = res.board;
    app.turn = res.turn;
    app.lastMove = res.lastMove;
    if (res.branched) toast(`สร้าง ${res.branchName} อัตโนมัติ`, 'ok');
    const chrono = Core.chronologyMoves(app.lines, app.activeLineId, app.pointer);
    const out = Core.rulesOutcome(app.board, app.turn, chrono);
    if (out.done) {
      app.status = 'finished';
      app.result = out.result; // the end-of-game sound plays from renderAll (app.js)
    }
  }

  hooks.renderAll({ skipBoard: true });
  renderBoard(dragDropPos ? null : fullPath[fullPath.length - 2], fullPath[fullPath.length - 1], dragDropPos);
  if (!inCoach && !app.room.online) hooks.afterLocalMove(fullPath); // v5.10: Puzzle Drill checks the answer

  if (app.room.online) {
    const mutationId = newClientId('M_');
    app.room.myMutations.add(mutationId);
    if (app.room.myMutations.size > 40) {
      const first = app.room.myMutations.values().next().value;
      app.room.myMutations.delete(first);
    }
    // H4/H5: the move stays pending until the server confirms or rejects it
    hooks.sendMove({ type: 'move', mutationId, path: fullPath, inCoachMode: inCoach });
  }
}

export function bindBoardPointer() {
  const grid = $('#boardGrid');
  grid.addEventListener('pointerdown', (e) => {
    if (app.coachMode.active && app.coachTool !== 'move') return;
    const sq = e.target.closest('.sq.dark');
    if (!sq) return;
    const idx = Number(sq.dataset.idx);
    const vs = viewState();
    const board = app.pendingCapture ? app.pendingCapture.workBoard : vs.board;
    const turn = app.pendingCapture ? app.pendingCapture.turnBefore : vs.turn;

    if (app.setupMode) {
      if (app.setupTool === 'cycle' && board[idx] !== 0) {
        app.drag = { pointerId: e.pointerId, from: idx, sx: e.clientX, sy: e.clientY, moved: false, setup: true };
        try { grid.setPointerCapture(e.pointerId); } catch (_) {}
      }
      return;
    }

    if (board[idx] && Core.sideOf(board[idx]) === turn && canMoveCurrentBoard(turn)) {
      const legal = app.pendingCapture ? (idx === app.selected ? app.legalTargets : []) : Core.legalForPiece(board, idx, turn);
      if (legal.length) {
        app.drag = { pointerId: e.pointerId, from: idx, sx: e.clientX, sy: e.clientY, moved: false, setup: false };
        try { grid.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }
  });

  function updateSelectionOverlaysOnly() {
    const hintsAllowed = app.mode !== 'match' && app.moveHints;
    for (let cell = 0; cell < 64; cell++) {
      const sq = sqNodes[cell];
      if (sq.dataset.idx !== undefined) {
        const idx = Number(sq.dataset.idx);
        sq.classList.toggle('selected', app.selected === idx);
        sq.querySelectorAll('.hint-dot,.hint-ring').forEach(n => n.remove());
      }
    }
    if (hintsAllowed && app.legalTargets.length) {
      for (const t of app.legalTargets) {
        const sq = sqNodes.find(s => Number(s.dataset.idx) === t.to);
        if (!sq) continue;
        const m = document.createElement('span');
        m.className = t.capture ? 'hint-ring' : 'hint-dot';
        sq.appendChild(m);
      }
    }
  }

  function darkSquareFromClientPoint(clientX, clientY) {
    const innerRect = $('#boardInner').getBoundingClientRect();
    if (innerRect.width <= 0 || innerRect.height <= 0) return -1;
    const fx = (clientX - innerRect.left) / innerRect.width;
    const fy = (clientY - innerRect.top) / innerRect.height;
    if (fx < -0.04 || fx > 1.04 || fy < -0.04 || fy > 1.04) return -1;
    const sc = Math.max(0, Math.min(7, Math.floor(fx * 8)));
    const sr = Math.max(0, Math.min(7, Math.floor(fy * 8)));
    const r = app.flipped ? 7 - sr : sr;
    const c = app.flipped ? 7 - sc : sc;
    const idx = Core.rcToIdx(r, c);
    if (idx >= 0) return idx;
    let bestIdx = -1, bestDist = 0.65;
    for (const t of app.legalTargets) {
      const [tr, tc] = cellToScreenRC(t.to);
      const dist = Math.hypot((fx * 8) - (tc + 0.5), (fy * 8) - (tr + 0.5));
      if (dist < bestDist) { bestDist = dist; bestIdx = t.to; }
    }
    return bestIdx;
  }

  grid.addEventListener('pointermove', (e) => {
    const d = app.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 6) {
      d.moved = true;
      if (!d.setup && app.selected !== d.from) {
        const vs = viewState();
        const board = app.pendingCapture ? app.pendingCapture.workBoard : vs.board;
        const turn = app.pendingCapture ? app.pendingCapture.turnBefore : vs.turn;
        app.selected = d.from;
        app.legalTargets = app.pendingCapture ? app.legalTargets : Core.legalForPiece(board, d.from, turn);
        updateSelectionOverlaysOnly();
      }
    }
    if (d.moved) {
      const wrap = pieceNodes.get(d.from);
      const innerRect = $('#boardInner').getBoundingClientRect();
      if (wrap && innerRect.width > 0) {
        const touchOffset = e.pointerType === 'touch' ? 32 : 0;
        const px = ((e.clientX - innerRect.left) / innerRect.width) * 800 - 50;
        const py = ((e.clientY - innerRect.top - touchOffset) / innerRect.height) * 800 - 50;
        d.lastPx = px;
        d.lastPy = py;
        wrap.classList.add('dragging');
        wrap.style.transform = `translate3d(${px}%, ${py}%, 0)`;
        wrap.querySelector('.piece')?.classList.add('lifted');
      }
    }
  });

  const endDrag = (e) => {
    const d = app.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    app.drag = null;
    if (!d.moved) {
      // v5.6: pointer capture retargets the following "click" to the grid itself (Chrome/Android),
      // so a plain tap on a movable piece never reached handleSquareTap. Handle the tap here instead.
      if (e.type === 'pointerup') {
        app.swallowClickUntil = Date.now() + 400; // swallow only the one click that follows this tap
        handleSquareTap(d.from);
      }
      return;
    }
    app.suppressClickUntil = Date.now() + 260;
    const touchOffset = e.pointerType === 'touch' ? 32 : 0;
    const innerRect = $('#boardInner').getBoundingClientRect();
    const dropPx = d.lastPx !== undefined ? d.lastPx : (((e.clientX - innerRect.left) / innerRect.width) * 800 - 50);
    const dropPy = d.lastPy !== undefined ? d.lastPy : (((e.clientY - innerRect.top - touchOffset) / innerRect.height) * 800 - 50);
    const toIdx = darkSquareFromClientPoint(e.clientX, e.clientY - touchOffset);

    if (d.setup) {
      if (toIdx >= 0 && toIdx !== d.from) {
        app.board[toIdx] = app.board[d.from];
        app.board[d.from] = 0;
        playWoodSound('move');
        renderBoard(null, toIdx, { px: dropPx, py: dropPy });
      } else {
        renderBoard(null, d.from, { px: dropPx, py: dropPy });
      }
      return;
    }
    if (toIdx >= 0 && toIdx !== d.from) {
      const hit = app.legalTargets.find(t => t.to === toIdx);
      if (hit) {
        executeStep(d.from, hit, { px: dropPx, py: dropPy });
        return;
      }
      playSound('illegal'); // dropped on a square the piece cannot reach
    }
    renderBoard(null, d.from, { px: dropPx, py: dropPy });
  };

  grid.addEventListener('pointerup', endDrag);
  grid.addEventListener('pointercancel', endDrag);
  grid.addEventListener('click', (e) => {
    if (Date.now() < app.suppressClickUntil) return;
    if (Date.now() < (app.swallowClickUntil || 0)) { app.swallowClickUntil = 0; return; }
    const sq = e.target.closest('.sq.dark');
    if (sq) handleSquareTap(Number(sq.dataset.idx));
  });
}

export function bindAnnotationPointer() {
  const svg = $('#annoSvg');
  const getPt = (e) => {
    const r = svg.getBoundingClientRect();
    return toCanonPt({
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
    });
  };

  const pushUndo = () => {
    const k = nodeKey();
    app.annoUndo[k] = app.annoUndo[k] || [];
    app.annoUndo[k].push(JSON.parse(JSON.stringify(currentAnnotations())));
    if (app.annoUndo[k].length > 30) app.annoUndo[k].shift();
  };

  svg.addEventListener('pointerdown', (e) => {
    if (!app.coachMode.active || !isPrivileged() || app.coachTool === 'move') return;
    e.preventDefault();
    const pt = getPt(e);
    const tool = app.coachTool;

    if (tool === 'eraser') {
      const aid = e.target.closest?.('[data-aid]')?.getAttribute('data-aid');
      if (aid) {
        pushUndo();
        app.annotationSets[nodeKey()] = currentAnnotations().filter(a => a.id !== aid);
        pushAnnotations();
      }
      return;
    }
    if (tool === 'highlight') {
      pushUndo();
      currentAnnotations().push({
        id: newClientId('a_'),
        type: 'highlight',
        color: app.coachColor,
        row: Math.min(7, Math.floor(pt.y * 8)),
        col: Math.min(7, Math.floor(pt.x * 8))
      });
      pushAnnotations();
      return;
    }
    if (tool === 'text') {
      app.inlineTextPos = pt;
      const sp = toScreenPt(pt);
      const box = $('#inlineTextBox');
      box.style.left = (sp.x * 100) + '%';
      box.style.top = (sp.y * 100) + '%';
      box.classList.remove('hidden');
      $('#inlineTextInput').value = '';
      $('#inlineTextInput').focus();
      return;
    }
    if (tool === 'laser') {
      app.drawing = { type: 'laser' };
      showLaser(pt);
      if (app.room.online) hooks.wsSend({ type: 'ephemeral', kind: 'laser', data: pt });
      try { svg.setPointerCapture(e.pointerId); } catch (_) {}
      return;
    }
    pushUndo();
    app.drawing = { id: newClientId('a_'), type: tool, color: app.coachColor, start: pt, cur: pt, points: [pt] };
    renderDraftShape(app.drawing);
    try { svg.setPointerCapture(e.pointerId); } catch (_) {}
  });

  svg.addEventListener('pointermove', (e) => {
    const d = app.drawing;
    if (!d) return;
    const pt = getPt(e);
    const now = Date.now();
    if (d.type === 'laser') {
      showLaser(pt);
      if (app.room.online && now - lastLaserSent >= 32) {
        lastLaserSent = now;
        hooks.wsSend({ type: 'ephemeral', kind: 'laser', data: pt });
      }
      return;
    }
    d.cur = pt;
    if (d.type === 'pen') d.points.push(pt);
    renderDraftShape(d);
    if (app.room.online && now - lastStrokeSent >= 45) {
      lastStrokeSent = now;
      hooks.wsSend({
        type: 'ephemeral',
        kind: 'stroke',
        data: { type: d.type, color: d.color, start: d.start, cur: d.cur, points: d.type === 'pen' ? Core.simplifyPenPoints(d.points, 0.006, 80) : [] }
      });
    }
  });

  const finishDraw = (e) => {
    const d = app.drawing;
    if (!d) return;
    app.drawing = null;
    if (d.type === 'laser') {
      showLaser(null);
      if (app.room.online) hooks.wsSend({ type: 'ephemeral', kind: 'laser', data: null });
      return;
    }
    const pt = getPt(e);
    let shape = null;
    if (d.type === 'pen' && d.points.length > 1) {
      const simplified = Core.simplifyPenPoints(d.points, 0.012, 55);
      if (simplified.length > 1) {
        shape = { id: d.id, type: 'pen', color: d.color, points: simplified };
      }
    } else if (d.type === 'arrow' && Math.hypot(pt.x - d.start.x, pt.y - d.start.y) > 0.02) {
      shape = { id: d.id, type: 'arrow', color: d.color, x1: d.start.x, y1: d.start.y, x2: pt.x, y2: pt.y };
    } else if (d.type === 'circle') {
      const r = Math.max(0.03, Math.hypot(pt.x - d.start.x, pt.y - d.start.y));
      shape = { id: d.id, type: 'circle', color: d.color, cx: d.start.x, cy: d.start.y, r };
    }
    $('#annoDraft').innerHTML = '';
    if (app.room.online) hooks.wsSend({ type: 'ephemeral', kind: 'stroke', data: null });
    if (shape) {
      currentAnnotations().push(shape);
      pushAnnotations();
    }
  };
  svg.addEventListener('pointerup', finishDraw);
  svg.addEventListener('pointercancel', finishDraw);

  $('#inlineTextOk').onclick = () => {
    const txt = $('#inlineTextInput').value.trim();
    $('#inlineTextBox').classList.add('hidden');
    if (!txt || !app.inlineTextPos) return;
    pushUndo();
    currentAnnotations().push({ id: newClientId('a_'), type: 'text', color: app.coachColor, x: app.inlineTextPos.x, y: app.inlineTextPos.y, text: txt });
    pushAnnotations();
  };
  $('#inlineTextCancel').onclick = () => $('#inlineTextBox').classList.add('hidden');
  $('#inlineTextInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#inlineTextOk').click();
    if (e.key === 'Escape') $('#inlineTextCancel').click();
  });
}
