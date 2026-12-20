// ============================================================================
// NAKORN TRANG MAHOS — Shared State, Constants & UI Helpers (v5.6.1)
// ============================================================================
import * as Core from '/mahos-core.js';

export const RESUME_KEY = 'ntmto_v53_resume';
export const NAME_KEY = 'ntmto_player_name';

export const PALETTES = {
  neo:     { aL:'#ff8a96', aB:'#e11d48', aD:'#7f1025', bL:'#c7f9ff', bB:'#0ea5e9', bD:'#0c3b66' },
  pearl:   { aL:'#d46b74', aB:'#9b3138', aD:'#5e181e', bL:'#ffffff', bB:'#e7e1d4', bD:'#a69d8d' },
  classic: { aL:'#d46b74', aB:'#9b3138', aD:'#5e181e', bL:'#6c7476', bB:'#303536', bD:'#141819' },
  blue:    { aL:'#5f92ca', aB:'#2d5b8e', aD:'#1a385a', bL:'#f5ecd7', bB:'#dfd0b2', bD:'#a89673' },
  green:   { aL:'#5ea181', aB:'#2f6d51', aD:'#1a4230', bL:'#f5ecd7', bB:'#dfd0b2', bD:'#a89673' }
};
export const PALETTE_ORDER = ['neo', 'pearl', 'classic', 'blue', 'green'];
export const PALETTE_NAMES = {
  neo: 'นีโออารีน่า (แดงเพลิง/ฟ้าไซเบอร์)',
  pearl: 'ขาวมุก (แดง/ขาวมุก)',
  classic: 'คลาสสิก (แดง/กราไฟต์)',
  blue: 'คราม (น้ำเงิน/ครีม)',
  green: 'มรกต (เขียว/ครีม)'
};

export const $ = (s) => document.querySelector(s);
export const $$ = (s) => [...document.querySelectorAll(s)];

// Cross-module callback registry (avoids circular module calls)
export const hooks = {
  renderAll: () => {},
  renderHistory: () => {},
  renderClocks: () => {},
  enterWorkspace: () => {},
  leaveToHub: () => {},
  toggleTheme: () => {},
  toggleSetupMode: () => {},
  openInviteModal: () => {},
  triggerPwaInstall: () => {},
  wsSend: () => {},
  sendMove: () => {},
  afterLocalMove: () => {},
  extResult: () => {},
  navigateTo: () => {},
  openHomework: () => {},
  gameControls: () => ({})
};

export const sqNodes = Array(64).fill(null);
export const pieceNodes = new Map();

export const app = {
  screen: 'hub',
  theme: localStorage.getItem('ntmto_theme') || 'dark',
  palette: localStorage.getItem('ntmto_v55_palette') || 'neo',
  soundOn: localStorage.getItem('ntmto_sound') !== 'off',
  volume: (() => { const v = parseFloat(localStorage.getItem('ntmto_volume')); return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.8; })(),
  // v5.6.3: move hints on by default for practice (new students); the choice is remembered. Match mode always hides them.
  moveHints: localStorage.getItem('ntmto_hints') !== 'off',
  matchFocus: false,
  flipped: false,
  manualFlip: false,
  pwaPrompt: null,

  // Game State (shared between offline & online)
  mode: 'practice',
  title: 'การฝึกซ้อมหมากฮอสไทย',
  goal: 'ฝึกอิสระ',
  notes: '',
  playerA: 'ผู้เล่น A',
  playerB: 'ผู้เล่น B',
  board: Core.initialBoard(),
  turn: 'red',
  lines: { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') },
  activeLineId: 'main',
  pointer: -1,
  lastMove: null,
  status: 'playing',
  result: '',
  annotationSets: {},
  annoUndo: {},

  // v5.9: playing against the computer on this device (side = the computer's side)
  ai: { active: false, side: 'black', level: 2, thinkingKey: null, token: 0, hints: 0 },

  // 2-State UI: Live vs Coach/Explore
  coachMode: { active: false, lineId: 'main', pointer: -1 },
  coachTool: 'move',
  drawTools: false,             // v5.12.3: the teacher's drawing toolbar on the real board (practice)
  coachColor: 'gold',
  drawing: null,
  inlineTextPos: null,
  setupMode: false,
  setupTool: 'cycle',
  replayTimer: null,

  // Interaction & Live Streaming Hops
  selected: null,
  legalTargets: [],
  pendingCapture: null,
  remoteHop: null,
  drag: null,
  suppressClickUntil: 0,

  // Room / Online WebSocket State
  room: {
    online: false,
    code: '',
    token: '',
    memberId: '',
    ws: null,
    reconnectTimer: null,
    pingTimer: null,
    serverOffsetMs: 0,
    version: 0,
    me: null,
    seats: { red: null, black: null },
    seatLabels: { red: '', black: '' },
    hostOnline: true,
    hostOfflineSince: 0,
    participants: [],
    meetUrl: '',
    palette: '',               // v5.7.1: the room's piece colours (set by the teacher, same on every screen)
    joinPolicy: 'choose',
    sessionStarted: true,
    decision: { offer: null },
    clock: { type: 'none', baseSec: 0, incSec: 0, redMs: 0, blackMs: 0, runningSince: 0, paused: true },
    myMutations: new Set(),
    // v5.6 connection state (H5 / L2 / L9)
    connected: false,          // WebSocket open AND authenticated
    reconnectAttempts: 0,
    pendingMoves: [],          // moves not yet confirmed by the server: { mutationId, msg, at }
    linesRev: 0,
    annRev: 0,
    // v5.12.1: the teacher's own history browsing waits for the server to catch up (no jumping back)
    navSeq: 0,
    navPending: null           // { seq, at } of the newest coach_navigate / seek not yet echoed
  }
};

// v5.6.3: inline line icon from the sprite in index.html (works offline, takes the text colour)
export function ico(name, cls = '') {
  return `<svg class="ico${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function setMoveHints(on) {
  app.moveHints = !!on;
  localStorage.setItem('ntmto_hints', app.moveHints ? 'on' : 'off');
}

export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toastRoot')?.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

export function newClientId(prefix = 'M_') {
  try {
    if (crypto && crypto.randomUUID) return prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  } catch (_) {}
  return prefix + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
}

export function openModal(html) {
  $('#modalRoot').innerHTML = `<div class="modal-backdrop"><div class="modal-card" role="dialog" aria-modal="true">${html}</div></div>`;
  const back = $('#modalRoot .modal-backdrop');
  back.onclick = (e) => { if (e.target === back) closeModal(); };
  $$('#modalRoot .close-modal').forEach(b => b.onclick = closeModal);
}

export function closeModal() {
  const root = $('#modalRoot');
  if (root) root.innerHTML = '';
}

export function isHost() {
  return !app.room.online || !!app.room.me?.isHost;
}

export function isPrivileged() {
  return !app.room.online || isHost() || app.room.me?.role === 'coach';
}

// v5.12.3: practice rooms have no separate teaching board any more. Teaching mode is only the
// review board of a match room; everywhere else the teacher draws straight on the real game.
export function teachingModeAllowed() {
  return app.mode === 'match';
}

export function drawToolsOpen() {
  return isPrivileged() && (app.coachMode.active || app.drawTools);
}

// A drawing tool (not the move hand) is picked: taps draw instead of moving pieces
export function drawingActive() {
  return app.coachTool !== 'move' && drawToolsOpen();
}

export function getSeatDisplayName(side) {
  if (!app.room.online) return side === 'red' ? app.playerA : app.playerB;
  const seated = app.room.seats?.[side];
  if (seated?.name) return seated.name;
  const lbl = app.room.seatLabels?.[side];
  if (lbl) return lbl;
  return side === 'red' ? 'ว่าง (ฝ่าย A)' : 'ว่าง (ฝ่าย B)';
}

export function getSeatExportName(side) {
  if (!app.room.online) return side === 'red' ? app.playerA : app.playerB;
  return app.room.seats?.[side]?.name || app.room.seatLabels?.[side] || (side === 'red' ? 'ผู้เล่น A' : 'ผู้เล่น B');
}

export function canEditSeatName(side) {
  if (!app.room.online) return true;
  const seated = app.room.seats?.[side];
  if (seated) return seated.memberId === app.room.me?.memberId || isPrivileged();
  return isPrivileged();
}

export function syncSavedLocalName(newName) {
  const clean = String(newName || '').trim().slice(0, 40);
  if (!clean) return;
  localStorage.setItem(NAME_KEY, clean);
  if ($('#hubNameInput')) $('#hubNameInput').value = clean;
  try {
    const saved = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null');
    if (saved && saved.code === app.room.code) {
      saved.name = clean;
      localStorage.setItem(RESUME_KEY, JSON.stringify(saved));
    }
  } catch (_) {}
}

export function viewLineId() {
  return app.coachMode.active ? app.coachMode.lineId : app.activeLineId;
}

export function viewPointer() {
  return app.coachMode.active ? app.coachMode.pointer : app.pointer;
}

export function viewLine() {
  return app.lines[viewLineId()] || app.lines.main;
}

export function viewState() {
  if (!app.coachMode.active) {
    return { board: app.board, turn: app.turn, lastMove: app.lastMove, lineId: app.activeLineId, pointer: app.pointer };
  }
  const line = viewLine();
  const ptr = Math.max(-1, Math.min(line.moves.length - 1, app.coachMode.pointer));
  if (ptr < 0) return { board: line.baseBoard, turn: line.baseTurn, lastMove: null, lineId: line.id, pointer: -1 };
  const m = line.moves[ptr];
  const pth = m.path || [];
  return {
    board: m.afterBoard,
    turn: m.turnAfter,
    lastMove: pth.length ? { from: pth[Math.max(0, pth.length - 2)], to: pth[pth.length - 1] } : null,
    lineId: line.id,
    pointer: ptr
  };
}

export function nodeKey() {
  return `${viewLineId()}@${viewPointer()}`;
}

export function currentAnnotations() {
  const k = nodeKey();
  if (!Array.isArray(app.annotationSets[k])) app.annotationSets[k] = [];
  return app.annotationSets[k];
}

export function toScreenPt(p) {
  return app.flipped ? { x: 1 - p.x, y: 1 - p.y } : p;
}

export function toCanonPt(p) {
  return toScreenPt(p);
}

export function cellToScreenRC(idx) {
  const [r, c] = Core.idxToRC(idx);
  return app.flipped ? [7 - r, 7 - c] : [r, c];
}

// v5.7.1: in an online room everyone sees the room's colours; alone, each person's own choice.
export function activePalette() {
  if (app.room.online && PALETTES[app.room.palette]) return app.room.palette;
  return PALETTES[app.palette] ? app.palette : 'neo';
}

// Students in a room cannot change the colours: the teacher's choice is the room's choice.
export function canChoosePalette() {
  return !app.room.online || isPrivileged();
}

export function choosePalette(id) {
  if (!PALETTES[id]) return false;
  if (!canChoosePalette()) {
    toast('ครูเป็นผู้เลือกสีตัวหมากของห้องนี้', 'err');
    return false;
  }
  app.palette = id; // also remembered as the teacher's own choice for solo play
  localStorage.setItem('ntmto_v55_palette', id);
  if (app.room.online) {
    app.room.palette = id; // shown at once; the server sends it to everyone in the room
    hooks.wsSend({ type: 'seat_action', action: 'set_palette', palette: id });
  }
  applyThemeAndPalette();
  return true;
}

export function applyThemeAndPalette() {
  document.body.classList.toggle('daylight', app.theme === 'daylight');
  document.body.classList.toggle('match-focus', app.matchFocus);
  const pal = PALETTES[activePalette()];
  const st = document.documentElement.style;
  st.setProperty('--piece-a-light', pal.aL);
  st.setProperty('--piece-a-base', pal.aB);
  st.setProperty('--piece-a-dark', pal.aD);
  st.setProperty('--piece-b-light', pal.bL);
  st.setProperty('--piece-b-base', pal.bB);
  st.setProperty('--piece-b-dark', pal.bD);
  if ($('#hubThemeBtn')) $('#hubThemeBtn').textContent = app.theme === 'daylight' ? '🌙 ธีมมืด' : '☀ ธีมสว่าง';
  if ($('#themeTopBtn')) $('#themeTopBtn').innerHTML = ico(app.theme === 'daylight' ? 'moon' : 'sun');
  if ($('#hubSoundBtn')) $('#hubSoundBtn').textContent = app.soundOn ? '🔊 เสียงเปิด' : '🔇 เสียงปิด';
  if ($('#soundTopBtn')) {
    $('#soundTopBtn').innerHTML = ico(app.soundOn ? 'sound' : 'sound-off');
    $('#soundTopBtn').dataset.tip = app.soundOn ? 'เสียงเปิด (แตะเพื่อปิด)' : 'เสียงปิด (แตะเพื่อเปิด)';
  }
  if ($('#railHintsBtn')) $('#railHintsBtn').classList.toggle('active', !!app.moveHints);
  if ($('#railFocusBtn')) $('#railFocusBtn').classList.toggle('active', !!app.matchFocus);
  if ($('#railPaletteBtn')) {
    const locked = !canChoosePalette();
    $('#railPaletteBtn').classList.toggle('locked', locked);
    $('#railPaletteBtn').title = locked ? 'ครูเป็นผู้เลือกสีตัวหมากของห้องนี้' : 'เปลี่ยนสีตัวหมาก (กดซ้ำเพื่อวนสี)';
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', app.theme === 'daylight' ? '#f3efe6' : '#050c18');
}
