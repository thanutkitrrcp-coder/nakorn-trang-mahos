// ============================================================================
// NAKORN TRANG MAHOS — Real-Time WebSocket Client & Auto-Rejoin (v5.4.0)
// ============================================================================
import {
  app, hooks, $, RESUME_KEY, toast, closeModal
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

export function loadSavedSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null');
    if (saved && saved.code && saved.token && Date.now() - saved.at < 24 * 3600 * 1000) {
      return saved;
    }
  } catch (_) {}
  return null;
}

export function clearSavedSession() {
  try { localStorage.removeItem(RESUME_KEY); } catch (_) {}
}

export function wsSend(obj) {
  if (app.room.ws && app.room.ws.readyState === WebSocket.OPEN) {
    app.room.ws.send(JSON.stringify(obj));
  }
}

export function disconnectRoomWS(clearOnline = true) {
  clearTimeout(app.room.reconnectTimer);
  clearInterval(app.room.pingTimer);
  clearRemoteHop();
  if (app.room.ws) {
    const old = app.room.ws;
    app.room.ws = null;
    try { old.onclose = null; old.onerror = null; old.close(); } catch (_) {}
  }
  if (clearOnline) {
    app.room.online = false;
    app.room.code = '';
    app.room.token = '';
    app.room.memberId = '';
    syncRoomUrl('');
  }
}

export function applyServerRoom(r, opts = {}) {
  app.room.version = r.version;
  app.room.me = r.me;
  app.room.seats = r.seats || { red: null, black: null };
  app.room.seatLabels = r.seatLabels || { red: '', black: '' };
  app.room.hostOnline = r.hostOnline !== false;
  app.room.hostOfflineSince = r.hostOfflineSince || 0;
  app.room.participants = r.participants || [];
  app.room.meetUrl = r.meetUrl || '';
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
  app.lines = r.lines;
  app.activeLineId = r.activeLineId;
  app.pointer = r.pointer;
  app.lastMove = r.lastMove;
  app.status = r.status;
  app.result = r.result || '';
  app.annotationSets = r.annotationSets || {};
  app.coachMode = r.coachMode || { active: false, lineId: r.activeLineId, pointer: r.pointer };
  app.pendingCapture = null;
  app.selected = null;
  app.legalTargets = [];
  hooks.renderAll(opts);
}

export function connectRoomWS({ onAuthFail = null } = {}) {
  disconnectRoomWS(false);
  if (!app.room.online || !app.room.code || !app.room.token) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws/${app.room.code}?token=${encodeURIComponent(app.room.token)}`;
  const ws = new WebSocket(wsUrl);
  app.room.ws = ws;
  let everOpened = false;

  ws.onopen = () => {
    everOpened = true;
    syncRoomUrl(app.room.code);
    wsSend({ type: 'ping', clientTime: Date.now() });
    app.room.pingTimer = setInterval(() => wsSend({ type: 'ping', clientTime: Date.now() }), 15000);
  };

  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }

    if (msg.type === 'pong') {
      const rtt = Date.now() - (msg.clientTime || Date.now());
      app.room.serverOffsetMs = (msg.serverNow + rtt / 2) - Date.now();
      return;
    }
    if (msg.type === 'error') {
      toast(msg.message || 'เกิดข้อผิดพลาด', 'err');
      return;
    }
    if (msg.type === 'ephemeral') {
      if (msg.kind === 'laser') showLaser(msg.data);
      else if (msg.kind === 'stroke') renderDraftShape(msg.data);
      else if (msg.kind === 'hop') applyRemoteHop(msg.data);
      return;
    }
    if (msg.type === 'state' && msg.room) {
      const prevBoard = app.board.slice();
      const prevVersion = app.room.version;
      const hopsAlreadyShown = app.remoteHop ? app.remoteHop.hopsSeen : 0;
      clearRemoteHop();

      const isOwnMove = !!(msg.mutationId && app.room.myMutations.has(msg.mutationId));
      if (isOwnMove) app.room.myMutations.delete(msg.mutationId);
      const isMoveEvt = msg.lastEvent === 'move' || msg.lastEvent === 'coach_move';
      const shouldAnimRemote = !isOwnMove && isMoveEvt && Array.isArray(msg.movePath) && msg.room.version > prevVersion;

      applyServerRoom(msg.room, { skipBoard: shouldAnimRemote });
      if (shouldAnimRemote) {
        animateMovePath(prevBoard, msg.movePath, hopsAlreadyShown);
      }
      if (msg.lastEvent === 'clock_expired') {
        toast(msg.result || 'หมดเวลา', 'err');
      }
    }
  };

  ws.onclose = (ev) => {
    clearInterval(app.room.pingTimer);
    if (ev.code === 4000) {
      clearSavedSession();
      toast('คุณถูกนำออกจากห้อง', 'err');
      hooks.leaveToHub();
      return;
    }
    // If initial auto-rejoin failed before opening (room expired/deleted or unauthorized)
    if (!everOpened && onAuthFail) {
      onAuthFail();
      return;
    }
    if (app.room.online) {
      app.room.reconnectTimer = setTimeout(() => connectRoomWS(), 1600);
    }
  };
}

export async function createOnlineRoom({ mode = 'practice', clock = { type: 'none', baseSec: 0, incSec: 0 }, fromCurrentBoard = false } = {}) {
  const hostName = ($('#hubNameInput')?.value || app.playerA || 'ผู้สร้างห้อง').trim();
  try {
    const body = { hostName, mode, clock, goal: app.goal, title: app.title };
    if (fromCurrentBoard) {
      body.board = app.board;
      body.turn = app.turn;
      body.lines = app.lines;
      body.activeLineId = app.activeLineId;
      body.pointer = app.pointer;
      body.lastMove = app.lastMove;
      body.annotationSets = app.annotationSets;
    }
    const resp = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await resp.json();
    if (!data.ok) throw new Error(data.message || 'สร้างห้องไม่สำเร็จ');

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
    const data = await resp.json();
    if (!data.ok) throw new Error(data.message || 'ไม่พบห้องนี้');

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
