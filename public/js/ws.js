// ============================================================================
// NAKORN TRANG MAHOS — Real-Time WebSocket Client & Auto-Rejoin (v5.6.1)
// ============================================================================
import * as Core from '/mahos-core.js';
import {
  app, hooks, $, RESUME_KEY, toast, closeModal, viewState, viewLineId, viewPointer,
  PALETTES, PALETTE_NAMES, applyThemeAndPalette, isPrivileged
} from './state.js';
import {
  showLaser, renderDraftShape, applyRemoteHop, clearRemoteHop, animateMovePath
} from './board.js';

export function syncRoomUrl(code) {
  try {
    const url = new URL(location.href);
    if (code) url.searchParams.set('room', code);
    else url.searchParams.delete('room');
    history.replaceState(null, '', url.pathname + url.search);
  } catch (_) {}
}

export function saveResumeSession(code, token, memberId, name) {
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify({
      code,
      token,
      memberId,
      name: name || '',
      at: Date.now()
    }));
  } catch (_) {}
}

// M4: keep the local session as long as the room itself lives (72 h TTL on the server)
const SESSION_TTL_MS = 72 * 3600 * 1000;
const PENDING_MOVE_MAX_AGE_MS = 90 * 1000;
const RECONNECT_MAX_MS = 30000;
const FATAL_CLOSE_CODES = new Set([4000, 4401, 4404]);
// Phase 2.7 (item 29): report a connection that keeps failing (once per failure streak), not every blip
const WS_REPORT_AFTER_ATTEMPTS = 3;

function reportWs(msg, data) {
  try { window.NTReport?.report('ws', msg, { data }); } catch (_) {}
}

export function loadSavedSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null');
    if (saved && saved.code && saved.token && Date.now() - saved.at < SESSION_TTL_MS) {
      return saved;
    }
  } catch (_) {}
  return null;
}

export function clearSavedSession() {
  try { localStorage.removeItem(RESUME_KEY); } catch (_) {}
}

function touchSavedSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null');
    if (saved && saved.code === app.room.code) {
      saved.at = Date.now();
      localStorage.setItem(RESUME_KEY, JSON.stringify(saved));
    }
  } catch (_) {}
}

function isWsReady() {
  return !!(app.room.ws && app.room.ws.readyState === WebSocket.OPEN && app.room.connected);
}

export function wsSend(obj) {
  if (isWsReady()) {
    app.room.ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

// v5.12.1: the teacher steps through the history (coach_navigate / seek). Each request carries a
// number that the server sends back with its update. Until the update for the newest request
// arrives, older updates must not pull this screen back to an earlier step: with a real network
// delay that made the board jump back and forth, and the next tap then started from the wrong
// step, so the whole room saw the jumps too.
// v5.13.4: 3 s was too short on a slow phone connection (a few quick taps on a 1-2 s round trip):
// the hold ran out before the newest answer came back and the screen still jumped back once.
// The hold now ends when that answer arrives, on an error or rejection, or after 8 s at most.
const NAV_HOLD_MS = 8000;
// v5.13.4: the same for this screen's own move. Every update the server sent before it got the
// move (someone joining, a clock tick, a step it had not yet seen) used to put the old position
// back on screen until the move came back, so on a slow connection the piece jumped back and
// forth. The server answers in order, so until the move comes back such updates are older.
const MOVE_HOLD_MS = 8000;
export function sendNavigation(msg) {
  const seq = ++app.room.navSeq;
  app.room.navPending = { seq, at: Date.now() };
  return wsSend({ ...msg, navSeq: seq });
}

function navHoldFor(msg) {
  if (msg.lastEvent === 'rejected') {
    app.room.navPending = null;
    return null;
  }
  const nav = app.room.navPending;
  let waitNav = !!nav;
  if (nav) {
    const echoed = msg.navBy && msg.navBy === app.room.memberId && Number(msg.navSeq) >= nav.seq;
    if (echoed || Date.now() - nav.at > NAV_HOLD_MS) {
      app.room.navPending = null;
      waitNav = false;
    }
  }
  // Own moves the server has not answered yet (settlePendingMove already removed this message's own)
  const waitMove = app.room.pendingMoves.some(p => Date.now() - p.at < MOVE_HOLD_MS);
  if (!waitNav && !waitMove) return null;
  // Keep what this screen shows now; the server's newer answer is on its way
  return {
    coachMode: { ...app.coachMode },
    activeLineId: app.activeLineId,
    pointer: app.pointer,
    board: app.board.slice(),
    turn: app.turn,
    lastMove: app.lastMove,
    status: app.status,
    result: app.result
  };
}

function restoreNavHold(h) {
  if (!h) return;
  if (h.coachMode.active) {
    if (Core.hasLine(app.lines, h.coachMode.lineId)) {
      app.coachMode = { ...app.coachMode, active: true, lineId: h.coachMode.lineId, pointer: h.coachMode.pointer };
    }
    return;
  }
  if (app.coachMode.active || !Core.hasLine(app.lines, h.activeLineId)) return;
  app.activeLineId = h.activeLineId;
  app.pointer = h.pointer;
  app.board = h.board;
  app.turn = h.turn;
  app.lastMove = h.lastMove;
  app.status = h.status;
  app.result = h.result;
}

// The board one step before the move now on screen, if that move is the one in `path`
function boardBeforeShownMove(path) {
  const line = app.lines[viewLineId()];
  const ptr = viewPointer();
  const m = line && line.moves[ptr];
  if (!m || !Core.samePath(m.path, path)) return null;
  const b = ptr > 0 ? line.moves[ptr - 1].afterBoard : line.baseBoard;
  return Array.isArray(b) ? b.slice() : null;
}

// H5: moves are kept until the server confirms them, and re-sent after a reconnect.
// The server de-duplicates by mutationId, so a re-send can never be applied twice.
export function sendMove(msg) {
  app.room.pendingMoves.push({ mutationId: msg.mutationId, msg, at: Date.now() });
  if (app.room.pendingMoves.length > 5) app.room.pendingMoves.shift();
  if (!wsSend(msg)) {
    toast('สัญญาณหลุด — ระบบจะส่งตาเดินนี้ให้อัตโนมัติเมื่อเชื่อมต่อใหม่', 'err');
    hooks.renderAll({ skipBoard: true });
  }
}

function flushPendingMoves() {
  const now = Date.now();
  const fresh = app.room.pendingMoves.filter(p => now - p.at < PENDING_MOVE_MAX_AGE_MS);
  if (fresh.length < app.room.pendingMoves.length) {
    toast('ตาเดินที่ค้างนานเกินไปถูกยกเลิก กระดานแสดงสถานะล่าสุดจากเซิร์ฟเวอร์', 'err');
  }
  app.room.pendingMoves = fresh;
  for (const p of fresh) wsSend(p.msg);
}

function settlePendingMove(mutationId) {
  if (!mutationId) return;
  app.room.pendingMoves = app.room.pendingMoves.filter(p => p.mutationId !== mutationId);
}

export function requestResync() {
  wsSend({ type: 'resync' });
}

// v5.17.1: "back to hub" leaves the room: the server takes the name off everyone's list and frees the
// seat. The Host and a player in a live match stay members (same rule as the server), so they keep the
// "กลับเข้าห้องเดิม" card; everyone else gets a fresh membership when they join again.
export function leaveRoomForGood() {
  if (!app.room.online || !app.room.connected) return false;
  const me = app.room.me || {};
  const matchLive = app.mode === 'match' && app.room.sessionStarted && app.status === 'playing';
  const stays = !!me.isHost || (!!me.seat && matchLive);
  if (!wsSend({ type: 'leave' })) return false;
  if (!stays) clearSavedSession();
  return true;
}

export function disconnectRoomWS(clearOnline = true) {
  clearTimeout(app.room.reconnectTimer);
  clearInterval(app.room.pingTimer);
  clearRemoteHop();
  app.room.connected = false;
  if (app.room.ws) {
    const old = app.room.ws;
    app.room.ws = null;
    try { old.onclose = null; old.onerror = null; old.onmessage = null; old.close(); } catch (_) {}
  }
  if (clearOnline) {
    app.room.online = false;
    app.room.palette = ''; // back to the person's own colours outside the room
    applyThemeAndPalette();
    app.room.code = '';
    app.room.token = '';
    app.room.memberId = '';
    app.room.pendingMoves = [];
    app.room.reconnectAttempts = 0;
    app.room.linesRev = 0;
    app.room.annRev = 0;
    syncRoomUrl('');
  }
}

function viewKey() {
  const vs = viewState();
  return `${vs.lineId}@${vs.pointer}|${vs.turn}|${vs.board.join('')}`;
}

let versionNoticeShown = false;

export function applyServerRoom(r, opts = {}) {
  if (!versionNoticeShown && r.appVersion && r.appVersion !== Core.APP_VERSION) {
    versionNoticeShown = true;
    toast(`มีเวอร์ชันใหม่ (v${r.appVersion}) กรุณาปิดแล้วเปิดแอปใหม่ หรือกดรีเฟรช`, '');
  }
  const keyBefore = app.pendingCapture ? viewKey() : '';

  app.room.version = r.version;
  app.room.me = r.me;
  app.room.seats = r.seats || { red: null, black: null };
  app.room.seatLabels = r.seatLabels || { red: '', black: '' };
  app.room.hostOnline = r.hostOnline !== false;
  app.room.hostOfflineSince = r.hostOfflineSince || 0;
  app.room.participants = r.participants || [];
  app.room.meetUrl = r.meetUrl || '';
  // v5.7.1: the room's piece colours follow the teacher on every screen
  const prevPalette = app.room.palette;
  app.room.palette = PALETTES[r.palette] ? r.palette : '';
  applyThemeAndPalette(); // also refreshes the colour button lock if this person's role changed
  if (prevPalette && app.room.palette && app.room.palette !== prevPalette && !isPrivileged()) {
    toast(`ครูเปลี่ยนสีตัวหมากเป็น ${PALETTE_NAMES[app.room.palette]}`);
  }
  app.room.joinPolicy = r.joinPolicy || 'choose';
  app.room.sessionStarted = !!r.sessionStarted;
  app.room.decision = r.decision || { offer: null };
  app.room.clock = r.clock || { type: 'none' };

  app.mode = r.mode || 'practice';
  app.goal = r.goal || 'ฝึกอิสระ';
  app.title = r.title || 'ห้องฝึกซ้อมออนไลน์';
  app.notes = r.notes || '';
  app.board = r.board.slice();
  app.turn = r.turn;

  // L9: the server only sends lines / annotations when they changed (tracked by revision numbers)
  let needResync = false;
  if (r.lines) {
    app.lines = Core.hydrateLines(r.lines);
    app.room.linesRev = r.linesRev || 0;
  } else if ((r.linesRev || 0) !== app.room.linesRev) {
    needResync = true;
  }
  if (r.annotationSets) {
    app.annotationSets = r.annotationSets;
    app.room.annRev = r.annRev || 0;
  } else if ((r.annRev || 0) !== app.room.annRev) {
    needResync = true;
  }

  app.activeLineId = Core.hasLine(app.lines, r.activeLineId) ? r.activeLineId : 'main';
  app.pointer = r.pointer;
  app.lastMove = r.lastMove;
  app.status = r.status;
  app.result = r.result || '';
  app.coachMode = r.coachMode || { active: false, lineId: r.activeLineId, pointer: r.pointer };
  restoreNavHold(opts.navHold);

  // M8: keep an unfinished multi-capture if the position on screen did not change
  // (e.g. someone joined or renamed while the player was in the middle of a capture chain)
  const keep = !!app.pendingCapture && !opts.forceReset && keyBefore === viewKey();
  if (!keep) {
    app.pendingCapture = null;
    app.selected = null;
    app.legalTargets = [];
  }
  hooks.renderAll(keep ? { ...opts, skipBoard: false } : opts);
  if (needResync) requestResync();
}

function scheduleReconnect() {
  if (!app.room.online) return;
  clearTimeout(app.room.reconnectTimer);
  // L2: exponential backoff with jitter (1 s, 2 s, 4 s ... max 30 s)
  const n = app.room.reconnectAttempts++;
  if (n + 1 === WS_REPORT_AFTER_ATTEMPTS) {
    reportWs('reconnect failing', { attempts: n + 1, lastClose: app.room.lastCloseCode || 0, online: navigator.onLine !== false });
  }
  const delay = Math.min(RECONNECT_MAX_MS, 1000 * Math.pow(2, n)) + Math.floor(Math.random() * 500);
  app.room.reconnectTimer = setTimeout(() => connectRoomWS(), delay);
}

function handleFatal(onAuthFail, message) {
  disconnectRoomWS(true);
  clearSavedSession();
  if (onAuthFail) { onAuthFail(); return; }
  toast(message, 'err');
  hooks.leaveToHub();
}

export function connectRoomWS({ onAuthFail = null } = {}) {
  disconnectRoomWS(false);
  if (!app.room.online || !app.room.code || !app.room.token) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // L3: the token is no longer in the URL (URLs can end up in logs); it is the first message instead
  const wsUrl = `${proto}//${location.host}/ws/${encodeURIComponent(app.room.code)}`;
  const ws = new WebSocket(wsUrl);
  app.room.ws = ws;
  let everOpened = false;
  hooks.renderAll({ skipBoard: true });

  ws.onopen = () => {
    everOpened = true;
    ws.send(JSON.stringify({ type: 'auth', token: app.room.token }));
  };

  ws.onmessage = (ev) => {
    if (app.room.ws !== ws) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }

    if (msg.type === 'auth_ok') {
      app.room.connected = true;
      app.room.navPending = null;
      app.room.reconnectAttempts = 0;
      syncRoomUrl(app.room.code);
      touchSavedSession();
      wsSend({ type: 'ping', clientTime: Date.now() });
      clearInterval(app.room.pingTimer);
      app.room.pingTimer = setInterval(() => wsSend({ type: 'ping', clientTime: Date.now() }), 15000);
      if (app.room.pendingMoves.length) {
        toast('เชื่อมต่อใหม่แล้ว กำลังส่งตาเดินที่ค้างอยู่', 'ok');
        flushPendingMoves();
      }
      hooks.renderAll({ skipBoard: true });
      return;
    }
    if (msg.type === 'auth_fail') {
      reportWs('auth_fail', { reason: String(msg.reason || '').slice(0, 40) });
      handleFatal(onAuthFail, msg.reason === 'room_not_found' ? 'ห้องนี้หมดอายุหรือถูกปิดไปแล้ว' : 'ไม่สามารถกลับเข้าห้องเดิมได้ กรุณาเข้าร่วมใหม่');
      return;
    }
    if (msg.type === 'pong') {
      const rtt = Date.now() - (msg.clientTime || Date.now());
      app.room.serverOffsetMs = (msg.serverNow + rtt / 2) - Date.now();
      return;
    }
    if (msg.type === 'error') {
      app.room.navPending = null; // v5.13.4: a refused step gets no echo, so stop waiting for one
      toast(msg.message || 'เกิดข้อผิดพลาด', 'err');
      return;
    }
    if (msg.type === 'ack') {
      settlePendingMove(msg.mutationId);
      return;
    }
    if (msg.type === 'ephemeral') {
      if (msg.kind === 'laser') showLaser(msg.data);
      else if (msg.kind === 'stroke') renderDraftShape(msg.data);
      else if (msg.kind === 'hop') applyRemoteHop(msg.data);
      return;
    }
    if (msg.type === 'state' && msg.room) {
      const prevVersion = app.room.version;
      const hopsAlreadyShown = app.remoteHop ? app.remoteHop.hopsSeen : 0;
      clearRemoteHop();

      const isOwnMove = !!(msg.mutationId && app.room.myMutations.has(msg.mutationId));
      if (isOwnMove) app.room.myMutations.delete(msg.mutationId);
      settlePendingMove(msg.mutationId);
      const isMoveEvt = msg.lastEvent === 'move' || msg.lastEvent === 'coach_move';
      const shouldAnimRemote = !isOwnMove && isMoveEvt && Array.isArray(msg.movePath) && msg.room.version > prevVersion;

      // H4: a rejected move always resets the board to the server state
      const navHold = navHoldFor(msg);
      applyServerRoom(msg.room, { skipBoard: shouldAnimRemote, forceReset: msg.lastEvent === 'rejected', navHold });
      if (shouldAnimRemote) {
        // v5.12.2: animate from the position just before this move on the board being shown.
        // (It used to start from the live game board, which in teaching mode is a different
        // position, so every teaching move flashed the old/starting position first.)
        const before = boardBeforeShownMove(msg.movePath);
        if (before) animateMovePath(before, msg.movePath, hopsAlreadyShown);
        else hooks.renderAll();
      }
      if (msg.lastEvent === 'clock_expired') {
        toast(msg.result || 'หมดเวลา', 'err');
      }
    }
  };

  ws.onclose = async (ev) => {
    if (app.room.ws !== ws) return;
    clearInterval(app.room.pingTimer);
    app.room.connected = false;
    app.room.ws = null;
    app.room.lastCloseCode = ev.code;
    if (ev.code === 4000) {
      handleFatal(null, 'คุณถูกนำออกจากห้อง');
      return;
    }
    if (FATAL_CLOSE_CODES.has(ev.code)) {
      reportWs('fatal close', { code: ev.code });
      handleFatal(onAuthFail, 'ไม่สามารถกลับเข้าห้องเดิมได้ กรุณาเข้าร่วมใหม่');
      return;
    }
    if (!everOpened) {
      // Upgrade failed: check whether the room still exists before retrying (L2)
      try {
        const check = await fetch(`/api/rooms/${encodeURIComponent(app.room.code)}`);
        if (check.status === 404) {
          handleFatal(onAuthFail, 'ห้องนี้หมดอายุหรือถูกปิดไปแล้ว');
          return;
        }
      } catch (_) { /* offline: keep retrying */ }
    }
    hooks.renderAll({ skipBoard: true });
    scheduleReconnect();
  };
}

export async function createOnlineRoom({ mode = 'practice', clock = { type: 'none', baseSec: 0, incSec: 0 }, fromCurrentBoard = false } = {}) {
  const hostName = ($('#hubNameInput')?.value || app.playerA || 'ผู้สร้างห้อง').trim();
  try {
    const body = { hostName, mode, clock, goal: app.goal, title: app.title };
    if (fromCurrentBoard) {
      // The server replays every path itself (M7), so only the compact tree is sent
      body.board = app.board;
      body.turn = app.turn;
      body.lines = Core.compactLines(app.lines);
      body.activeLineId = app.activeLineId;
      body.pointer = app.pointer;
      body.lastMove = app.lastMove;
      body.annotationSets = app.annotationSets;
    }
    body.palette = app.palette; // v5.7.1: the teacher's colours become the room's colours
    const resp = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await resp.json().catch(() => ({ ok: false, message: `สร้างห้องไม่สำเร็จ (HTTP ${resp.status})` }));
    if (!data.ok) throw new Error(data.message || 'สร้างห้องไม่สำเร็จ');

    disconnectRoomWS(true);
    app.room.online = true;
    app.room.code = data.code;
    app.room.token = data.token;
    app.room.memberId = data.memberId;
    app.manualFlip = false;
    saveResumeSession(data.code, data.token, data.memberId, hostName);
    syncRoomUrl(data.code);
    applyServerRoom(data.room);
    hooks.enterWorkspace();
    connectRoomWS();
    toast(`สร้างห้อง ${data.code} แล้ว`, 'ok');
    hooks.openInviteModal();
  } catch (e) {
    toast(e.message, 'err');
  }
}

export async function joinOnlineRoom(code, name, desiredRole = 'player') {
  code = String(code || '').trim().toUpperCase();
  if (!code) return toast('กรุณากรอกรหัสห้อง', 'err');
  try {
    const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || 'ผู้เข้าร่วม', desiredRole })
    });
    const data = await resp.json().catch(() => ({ ok: false, message: `เข้าร่วมไม่สำเร็จ (HTTP ${resp.status})` }));
    if (!data.ok) throw new Error(data.message || 'ไม่พบห้องนี้');

    disconnectRoomWS(true);
    app.room.online = true;
    app.room.code = data.code;
    app.room.token = data.token;
    app.room.memberId = data.memberId;
    app.manualFlip = false;
    saveResumeSession(data.code, data.token, data.memberId, name);
    syncRoomUrl(data.code);
    applyServerRoom(data.room);
    closeModal();
    hooks.enterWorkspace();
    connectRoomWS();
    toast(`เข้าร่วมห้อง ${data.code} แล้ว`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

export async function resumeSavedRoom(saved, { silentFail = false } = {}) {
  if (!saved || !saved.code || !saved.token) return false;
  try {
    // Verify room still exists before entering workspace
    const check = await fetch(`/api/rooms/${encodeURIComponent(saved.code)}`);
    if (!check.ok) {
      clearSavedSession();
      if (!silentFail) toast('ห้องเดิมหมดอายุหรือถูกปิดไปแล้ว', 'err');
      return false;
    }
    disconnectRoomWS(true);
    app.room.online = true;
    app.room.code = saved.code;
    app.room.token = saved.token;
    app.room.memberId = saved.memberId;
    app.manualFlip = false;
    syncRoomUrl(saved.code);
    hooks.enterWorkspace();
    connectRoomWS({
      onAuthFail: () => {
        clearSavedSession();
        hooks.leaveToHub();
        if (!silentFail) toast('ไม่สามารถกลับเข้าห้องเดิมได้ กรุณาเข้าร่วมใหม่', 'err');
      }
    });
    return true;
  } catch (_) {
    if (!silentFail) toast('เชื่อมต่อห้องเดิมไม่สำเร็จ', 'err');
    return false;
  }
}
