// ============================================================================
// NAKORN TRANG MAHOS — Play against the computer (v5.9, Phase 3)
// The computer thinks in a Web Worker on this device (works offline, nothing is sent anywhere,
// no student data is kept). Only the chosen level and side are remembered on this device.
// ============================================================================
import * as Core from '/mahos-core.js';
import { app, hooks, $, toast, escapeHtml, openModal, closeModal, ico } from './state.js';
import { renderBoard, animateMovePath } from './board.js';
import { AI_LEVELS, levelInfo, drawContext, chooseMove } from './ai.js';

const PREF_KEY = 'ntmto_ai';
const MIN_THINK_MS = 450; // the reply never lands instantly, so students see whose turn it is

let worker = null;
let workerBroken = false;
let reqSeq = 0;
const pending = new Map();

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null') || {};
    return { level: levelInfo(p.level).id, side: ['red', 'black', 'random'].includes(p.side) ? p.side : 'red' };
  } catch (_) { return { level: 2, side: 'red' }; }
}
function savePrefs(p) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ level: p.level, side: p.side })); } catch (_) {}
}

export function aiActive() {
  return !!app.ai?.active && !app.room.online;
}

// ---------------------------------------------------------------- thinking
function getWorker() {
  if (worker || workerBroken) return worker;
  try {
    worker = new Worker('/js/ai-worker.js', { type: 'module' });
    worker.onmessage = (e) => {
      const { id, ok, res, error } = e.data || {};
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      ok ? p.resolve(res) : p.reject(new Error(error));
    };
    worker.onerror = (e) => {
      // Old browsers without module workers: think on the page instead (a little less smooth).
      workerBroken = true;
      try { worker.terminate(); } catch (_) {}
      worker = null;
      const waiting = [...pending.values()];
      pending.clear();
      waiting.forEach(p => p.retry());
      e.preventDefault?.();
    };
  } catch (_) {
    workerBroken = true;
    worker = null;
  }
  return worker;
}

function think(board, side, opts) {
  return new Promise((resolve, reject) => {
    const onPage = () => setTimeout(() => {
      try { resolve(chooseMove(board, side, opts)); } catch (err) { reject(err); }
    }, 30);
    const w = getWorker();
    if (!w) return onPage();
    const id = ++reqSeq;
    pending.set(id, { resolve, reject, retry: onPage });
    w.postMessage({ id, board, side, opts });
  });
}

function gameKey() {
  return `${app.activeLineId}@${app.pointer}@${app.lines[app.activeLineId]?.moves.length}`;
}

function liveContext() {
  return drawContext(Core.chronologyMoves(app.lines, app.activeLineId, app.pointer));
}

function aiShouldMove() {
  return aiActive() && app.screen === 'game' && app.status === 'playing' && !app.setupMode &&
    !app.coachMode.active && !app.pendingCapture && app.turn === app.ai.side;
}

// Called after every render: when it is the computer's turn, start thinking (once per position).
export function aiTick() {
  renderAiBar();
  if (!aiShouldMove()) return;
  const key = gameKey();
  if (app.ai.thinkingKey === key) return;
  app.ai.thinkingKey = key;
  const token = app.ai.token = (app.ai.token || 0) + 1;
  renderAiBar();
  const started = Date.now();
  const board = app.board.slice();
  const side = app.turn;
  const opts = { level: app.ai.level, ...liveContext() };
  think(board, side, opts).then((res) => {
    const wait = Math.max(0, MIN_THINK_MS - (Date.now() - started));
    setTimeout(() => {
      if (app.ai.token !== token) return; // a newer request (or a reset) replaced this one
      app.ai.thinkingKey = null;
      // The position changed while thinking (undo, new game, teaching mode…): drop this answer.
      if (!aiShouldMove() || gameKey() !== key || !res) { hooks.renderAll({ skipBoard: true }); return; }
      playAiMove(res.path);
    }, wait);
  }).catch((err) => {
    if (app.ai.token !== token) return;
    app.ai.thinkingKey = null;
    window.NTReport?.report?.('error', 'ai: ' + String(err && err.message || err), { stack: err && err.stack });
    toast('คอมพิวเตอร์คิดไม่สำเร็จ ลองกดย้อนแล้วเดินใหม่', 'err');
    renderAiBar();
  });
}

function playAiMove(path) {
  const before = app.board.slice();
  const res = Core.applyMoveToLines(app.lines, app.activeLineId, app.pointer, path);
  if (!res.ok) { toast(res.message, 'err'); hooks.renderAll(); return; }
  app.activeLineId = res.lineId;
  app.pointer = res.pointer;
  app.board = res.board;
  app.turn = res.turn;
  app.lastMove = res.lastMove;
  app.selected = null; app.legalTargets = [];
  app.ai.hintPath = null;
  const out = Core.rulesOutcome(app.board, app.turn, Core.chronologyMoves(app.lines, app.activeLineId, app.pointer));
  if (out.done) { app.status = 'finished'; app.result = out.result; }
  hooks.renderAll({ skipBoard: true });
  animateMovePath(before, path);
}

// ---------------------------------------------------------------- hint for the student
export async function showHint() {
  if (!aiActive() || app.status !== 'playing' || app.coachMode.active || app.setupMode) return;
  if (app.turn === app.ai.side) return toast('รอคอมพิวเตอร์เดินก่อน');
  if (app.pendingCapture) return toast('กินต่อให้ครบก่อน แล้วค่อยขอคำใบ้');
  const key = gameKey();
  $('#aiHintBtn').disabled = true;
  try {
    const res = await think(app.board.slice(), app.turn, { level: 5, timeMs: 900, ...liveContext() });
    if (!res || gameKey() !== key || app.pendingCapture) return;
    app.ai.hints++;
    const first = res.path[0], second = res.path[1];
    const step = Core.legalForPiece(app.board, first, app.turn).find(t => t.to === second);
    app.selected = first;
    app.legalTargets = step ? [step] : [];
    renderBoard();
    const capture = !!step?.capture;
    toast(`คำใบ้: เดิน ${res.path.map(i => i + 1).join(capture ? 'x' : '-')}  (แตะช่องที่มีจุดเพื่อเดิน)`, 'ok');
  } catch (err) {
    toast('ขอคำใบ้ไม่สำเร็จ', 'err');
  } finally {
    $('#aiHintBtn').disabled = false;
    renderAiBar();
  }
}

// Take back the student's last move (and the computer's reply to it).
export function aiUndo(stepBack) {
  app.ai.thinkingKey = null; app.ai.token = (app.ai.token || 0) + 1;
  stepBack();
  if (aiActive() && app.turn === app.ai.side && app.pointer >= 0) stepBack();
}

// ---------------------------------------------------------------- status bar above the board
export function renderAiBar() {
  const bar = $('#aiBar');
  if (!bar) return;
  const on = aiActive() && app.screen === 'game';
  bar.classList.toggle('hidden', !on);
  document.body.classList.toggle('vs-ai', on);
  if (!on) return;
  const lv = levelInfo(app.ai.level);
  let state;
  if (app.setupMode) state = 'ตั้งกระดานอยู่';
  else if (app.coachMode.active) state = 'โหมดสอน (คอมพิวเตอร์หยุดรอ)';
  else if (app.status !== 'playing') state = 'จบเกมแล้ว';
  else if (app.turn === app.ai.side) state = '<span class="ai-thinking">กำลังคิด<i>.</i><i>.</i><i>.</i></span>';
  else state = 'ถึงตาคุณ';
  $('#aiBarText').innerHTML = `${ico('robot')} คอมพิวเตอร์ระดับ ${lv.id} • ${escapeHtml(lv.name)} — ${state}` +
    (app.ai.hints ? ` <small class="ai-hint-count">(ใช้คำใบ้ ${app.ai.hints})</small>` : '');
  $('#aiHintBtn').classList.toggle('hidden', app.status !== 'playing' || app.coachMode.active || app.setupMode);
}

// ---------------------------------------------------------------- start / settings
export function startAiGame({ level, side }) {
  const humanSide = side === 'random' ? (Math.random() < 0.5 ? 'red' : 'black') : side;
  const lv = levelInfo(level);
  app.room.online = false;
  app.mode = 'practice';
  app.setupMode = false;
  app.board = Core.initialBoard();
  app.turn = 'red';
  app.lines = { main: Core.newLine('main', 'แนวหลัก', app.board, 'red') };
  app.activeLineId = 'main';
  app.pointer = -1;
  app.lastMove = null;
  app.status = 'playing';
  app.result = '';
  app.annotationSets = {};
  app.coachMode = { active: false, lineId: 'main', pointer: -1 };
  app.selected = null; app.legalTargets = []; app.pendingCapture = null;
  const me = ($('#hubNameInput')?.value || '').trim() || 'ฉัน';
  const cpu = `คอมพิวเตอร์ ระดับ ${lv.id}`;
  app.playerA = humanSide === 'red' ? me : cpu;
  app.playerB = humanSide === 'red' ? cpu : me;
  app.title = `ฝึกเล่นกับคอมพิวเตอร์ ระดับ ${lv.id} ${lv.name}`;
  app.goal = 'ซ้อมกับคอมพิวเตอร์';
  app.ai = { active: true, side: Core.opponent(humanSide), level: lv.id, thinkingKey: null, token: (app.ai?.token || 0) + 1, hints: 0 };
  // The student's own pieces at the bottom of the screen
  app.flipped = humanSide === 'black';
  app.manualFlip = false;
  hooks.enterWorkspace();
}

export function stopAi() {
  if (app.ai) { app.ai.active = false; app.ai.thinkingKey = null; app.ai.token = (app.ai.token || 0) + 1; }
  document.body.classList.remove('vs-ai');
}

export function openAiSetupModal() {
  const inGame = aiActive() && app.screen === 'game';
  const prefs = loadPrefs();
  const cur = inGame ? app.ai.level : prefs.level;
  const humanNow = inGame ? Core.opponent(app.ai.side) : prefs.side;
  openModal(`
    <div class="modal-head"><h3>${ico('robot')} เล่นกับคอมพิวเตอร์</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">คอมพิวเตอร์คิดบนเครื่องนี้เอง ไม่ต้องใช้อินเทอร์เน็ต และไม่เก็บข้อมูลผู้เล่น</p>
    <div class="ai-level-list" role="radiogroup" aria-label="ระดับความยาก">
      ${AI_LEVELS.filter(Boolean).map(l => `
        <label class="ai-level-opt">
          <input type="radio" name="aiLevel" value="${l.id}" ${l.id === cur ? 'checked' : ''}>
          <span class="ai-level-num">${l.id}</span>
          <span class="ai-level-meta"><b>${escapeHtml(l.name)}</b><small>${escapeHtml(l.desc)}</small></span>
        </label>`).join('')}
    </div>
    <label class="ai-side-field">คุณเล่นฝ่าย
      <select id="aiSideSel" class="select">
        <option value="red">ฝ่าย A (เดินก่อน)</option>
        <option value="black">ฝ่าย B (เดินหลัง)</option>
        <option value="random">สุ่ม</option>
      </select>
    </label>
    <div class="modal-actions">
      ${inGame ? '<button id="aiKeepGo" class="btn">เปลี่ยนระดับ เล่นเกมนี้ต่อ</button>' : '<button class="btn close-modal">ยกเลิก</button>'}
      <button id="aiStartGo" class="btn btn-live">${ico('play')} เริ่มเกมใหม่</button>
    </div>
  `);
  $('#aiSideSel').value = humanNow;
  const chosenLevel = () => Number(document.querySelector('input[name="aiLevel"]:checked')?.value) || cur;
  $('#aiStartGo').onclick = () => {
    const p = { level: chosenLevel(), side: $('#aiSideSel').value };
    savePrefs(p);
    closeModal();
    startAiGame(p);
    toast(`เริ่มเกมกับคอมพิวเตอร์ระดับ ${p.level} แล้ว`, 'ok');
  };
  if ($('#aiKeepGo')) $('#aiKeepGo').onclick = () => {
    const lv = levelInfo(chosenLevel());
    savePrefs({ level: lv.id, side: prefs.side });
    app.ai.level = lv.id;
    const cpu = `คอมพิวเตอร์ ระดับ ${lv.id}`;
    if (app.ai.side === 'red') app.playerA = cpu; else app.playerB = cpu;
    app.ai.thinkingKey = null; app.ai.token = (app.ai.token || 0) + 1; // think again at the new level
    closeModal();
    hooks.renderAll();
    toast(`เปลี่ยนเป็นระดับ ${lv.id} ${lv.name} แล้ว`, 'ok');
  };
}
