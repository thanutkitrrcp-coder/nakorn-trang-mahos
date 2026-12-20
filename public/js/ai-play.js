// ============================================================================
// NAKORN TRANG MAHOS — Play against the computer (v5.9, Phase 3)
// The computer thinks in a Web Worker on this device (works offline, nothing is sent anywhere,
// no student data is kept). Only the chosen level and side are remembered on this device.
// ============================================================================
import * as Core from '/mahos-core.js';
import { app, hooks, $, toast, escapeHtml, openModal, closeModal, ico } from './state.js';
import { renderBoard, playLiveMove } from './board.js';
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

export function think(board, side, opts) {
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
  app.ai.hintPath = null;
  playLiveMove(path);
}

// ---------------------------------------------------------------- hint for the student
export async function showHint() {
  if (!aiActive() || app.ai.ext || app.status !== 'playing' || app.coachMode.active || app.setupMode) return;
  if (app.turn === app.ai.side) return toast('รอคอมพิวเตอร์เดินก่อน');
  if (app.pendingCapture) return toast('กินต่อให้ครบก่อน แล้วค่อยขอคำใบ้');
  const key = gameKey();
  $('#aiHintBtn').disabled = true;
  try {
    const res = await think(app.board.slice(), app.turn, { level: 6, timeMs: 1500, ...liveContext() });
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
  const ext = on ? app.ai.ext : null;
  bar.classList.toggle('ext-bar', !!ext);
  $('#extResultBtn')?.classList.toggle('hidden', !ext);
  $('#aiLevelBtn').classList.toggle('hidden', !!ext);
  // v5.14: after a game against the computer, check it for mistakes
  $('#aiReviewBtn')?.classList.toggle('hidden', !on || !!ext || app.status === 'playing' || app.setupMode || app.pointer < 1);
  if (!on) return;
  const lv = levelInfo(app.ai.level);
  if (ext) return renderExtBar(lv, ext);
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

// v5.13 external test match: our computer's move is shown large so the teacher can copy it onto
// the other program; the teacher then taps the other program's reply on this board.
function lastLiveMove() {
  const line = app.lines[app.activeLineId];
  return line && app.pointer >= 0 ? line.moves[app.pointer] : null;
}
function renderExtBar(lv, ext) {
  $('#aiHintBtn').classList.add('hidden');
  const opp = escapeHtml(ext.opponent);
  const last = lastLiveMove();
  let state;
  if (app.setupMode || app.coachMode.active) state = '<span class="ext-step">หยุดรอ (ออกจากโหมดสอน/ตั้งกระดานก่อน)</span>';
  else if (app.status !== 'playing') state = `<span class="ext-step">จบเกม: ${escapeHtml(app.result || '-')}</span>`;
  else if (app.turn === app.ai.side) state = '<span class="ext-step ai-thinking">ระดับ ' + lv.id + ' กำลังคิด<i>.</i><i>.</i><i>.</i></span>';
  else if (last && last.side === app.ai.side) {
    state = `<span class="ext-step">① ไปเดินที่ ${opp}:</span><b class="ext-move">${escapeHtml(last.notation || last.path.map(i => i + 1).join('-'))}</b>` +
      `<span class="ext-step">② แล้วแตะตาที่ ${opp} ตอบ บนกระดานนี้ (พิมพ์ผิด กด ย้อน)</span>`;
  } else state = `<span class="ext-step">แตะตาเดินที่ ${opp} เดิน บนกระดานนี้</span>`;
  const side = app.ai.side === 'red' ? 'A' : 'B';
  $('#aiBarText').innerHTML = `<span class="ext-title">${ico('robot')} ระดับ ${lv.id} (ฝ่าย ${side}) พบ ${opp}</span>${state}`;
  const btn = $('#extResultBtn');
  if (btn) {
    btn.innerHTML = ext.savedId ? '✓ บันทึกผลแล้ว' : `${ico('flag')} บันทึกผล`;
    btn.classList.toggle('btn-live', app.status !== 'playing' && !ext.savedId);
  }
  // Ask for the result once when the game ends on this board.
  if (app.status !== 'playing' && !ext.savedId && !ext.prompted) {
    ext.prompted = true;
    setTimeout(() => { if (app.ai.ext === ext) hooks.extResult?.(); }, 700);
  }
}

// ---------------------------------------------------------------- start / settings
// v5.15: `from` = { board, turn } starts the game from that position instead of the opening.
export function startAiGame({ level, side, ext = null, from = null }) {
  const humanSide = side === 'random' ? (Math.random() < 0.5 ? 'red' : 'black') : side;
  const lv = levelInfo(level);
  const start = from && positionPlayable(from.board, from.turn) ? from : null;
  app.room.online = false;
  app.mode = 'practice';
  app.setupMode = false;
  app.board = start ? start.board.slice() : Core.initialBoard();
  app.turn = start ? start.turn : 'red';
  app.lines = { main: Core.newLine('main', 'แนวหลัก', app.board, app.turn) };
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
  const other = ext ? String(ext.opponent || 'AI ภายนอก').slice(0, 40) : me;
  app.playerA = humanSide === 'red' ? other : cpu;
  app.playerB = humanSide === 'red' ? cpu : other;
  app.title = ext ? `ทดสอบ: ระดับ ${lv.id} พบ ${other}` : `ฝึกเล่นกับคอมพิวเตอร์ ระดับ ${lv.id} ${lv.name}${start ? ' (จากตำแหน่งที่ตั้งไว้)' : ''}`;
  app.goal = ext ? 'ทดสอบกับ AI ภายนอก' : (start ? 'ซ้อมต่อจากตำแหน่งนี้กับคอมพิวเตอร์' : 'ซ้อมกับคอมพิวเตอร์');
  if (app.puzzle) app.puzzle.active = false;
  app.ai = { active: true, side: Core.opponent(humanSide), level: lv.id, thinkingKey: null, token: (app.ai?.token || 0) + 1, hints: 0,
    fromPosition: !!start, ext: ext ? { opponent: other, savedId: null, prompted: false } : null };
  // The student's own pieces at the bottom of the screen (external match: our computer's pieces,
  // the side the teacher plays on the other program)
  app.flipped = ext ? app.ai.side === 'black' : humanSide === 'black';
  app.manualFlip = false;
  hooks.enterWorkspace();
}

export function stopAi() {
  if (app.ai) { app.ai.active = false; app.ai.ext = null; app.ai.thinkingKey = null; app.ai.token = (app.ai.token || 0) + 1; }
  document.body.classList.remove('vs-ai');
}

// A position the computer can play on: legal board, both sides have pieces, the side to move can move.
export function positionPlayable(board, turn) {
  if (!Core.validBoard(board) || !['red', 'black'].includes(turn)) return false;
  if (!board.some(v => Core.sideOf(v) === 'red') || !board.some(v => Core.sideOf(v) === 'black')) return false;
  return Core.sideHasMove(board, turn);
}
function isOpeningPosition(board, turn) {
  const ini = Core.initialBoard();
  return turn === 'red' && board.every((v, i) => v === ini[i]);
}

// v5.15: opts.from = { board, turn, label } offers "start from this position" (chosen by default).
export function openAiSetupModal(opts = {}) {
  const inGame = aiActive() && app.screen === 'game';
  const prefs = loadPrefs();
  const cur = inGame ? app.ai.level : prefs.level;
  // The position on the board now (practice on this device), unless it is the normal opening.
  const here = opts.from || (app.screen === 'game' && !app.room.online && !app.puzzle?.active && !app.setupMode
    ? { board: app.board.slice(), turn: app.turn, label: 'ตำแหน่งบนกระดานตอนนี้' } : null);
  const from = here && positionPlayable(here.board, here.turn) && !isOpeningPosition(here.board, here.turn) ? here : null;
  const fromFirst = !!opts.from && !!from;
  const humanNow = fromFirst ? from.turn : (inGame ? Core.opponent(app.ai.side) : prefs.side);
  openModal(`
    <div class="modal-head"><h3>${ico('robot')} เล่นกับคอมพิวเตอร์</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">คอมพิวเตอร์คิดบนเครื่องนี้เอง ไม่ต้องใช้อินเทอร์เน็ต และไม่เก็บข้อมูลผู้เล่น (ระดับ 6 คิดตาละ 3-4 วินาที)</p>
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
    ${from ? `<label class="ai-side-field">เริ่มจาก
      <select id="aiFromSel" class="select">
        <option value="start">กระดานเริ่มต้น</option>
        <option value="here">${escapeHtml(from.label || 'ตำแหน่งบนกระดานตอนนี้')} (${from.turn === 'red' ? 'ฝ่าย A' : 'ฝ่าย B'} เดินต่อ)</option>
      </select>
    </label>` : ''}
    <div class="modal-actions">
      ${inGame && !fromFirst ? '<button id="aiKeepGo" class="btn">เปลี่ยนระดับ เล่นเกมนี้ต่อ</button>' : '<button class="btn close-modal">ยกเลิก</button>'}
      <button id="aiStartGo" class="btn btn-live">${ico('play')} เริ่มเกมใหม่</button>
    </div>
  `);
  $('#aiSideSel').value = humanNow;
  if ($('#aiFromSel')) {
    $('#aiFromSel').value = fromFirst ? 'here' : 'start';
    // from a position, the student usually plays the side whose turn it is
    $('#aiFromSel').onchange = () => { if ($('#aiFromSel').value === 'here') $('#aiSideSel').value = from.turn; };
  }
  const chosenLevel = () => Number(document.querySelector('input[name="aiLevel"]:checked')?.value) || cur;
  $('#aiStartGo').onclick = () => {
    const p = { level: chosenLevel(), side: $('#aiSideSel').value };
    const useHere = $('#aiFromSel')?.value === 'here';
    if (!useHere) savePrefs(p);
    closeModal();
    startAiGame({ ...p, from: useHere ? from : null });
    toast(useHere ? `เล่นต่อจากตำแหน่งนี้กับคอมพิวเตอร์ระดับ ${p.level}` : `เริ่มเกมกับคอมพิวเตอร์ระดับ ${p.level} แล้ว`, 'ok');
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
