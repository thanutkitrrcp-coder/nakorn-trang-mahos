// ============================================================================
// NAKORN TRANG MAHOS — Puzzle Drill screen (v5.10, Phase 3)
// One puzzle at a time on the normal board: the student plays, a wrong move is taken back,
// the opponent's reply is played automatically, with a hint and a full answer on request.
// Works offline. Kept on this device only: puzzles a teacher shared, and which ones were solved.
// ============================================================================
import * as Core from '/mahos-core.js';
import { app, hooks, $, $$, toast, escapeHtml, openModal, closeModal, ico } from './state.js';
import { renderBoard, playLiveMove } from './board.js';
import { playSound } from './audio.js';
import { renderQrToCanvas } from './qr.js';
import { BUILTIN_PUZZLES, PUZZLE_LEVELS } from './puzzles-builtin.js';
import { recordAttempt, buildDailySet, finishDaily, currentStreak, doneToday, dueIds, dayOf } from './srs.js';
import { fromBuiltin, checkStep, puzzleFromLines, encodePuzzles, decodePuzzles, makePuzzle } from './puzzle.js';

const SAVED_KEY = 'ntmto_puzzles';      // teacher puzzles received on this device
const SOLVED_KEY = 'ntmto_puzzles_done'; // ids solved on this device
const MINE_KEY = 'ntmto_mypuzzles';      // v5.14: mistakes from the student's own games
const MINE_MAX = 150;
const STATS_KEY = 'ntmto_pz_stats';      // v5.16: spaced review record per puzzle id
const DAILY_KEY = 'ntmto_daily';         // v5.16: today's set and the streak
const REPLY_MS = 650;
const levelName = (lv) => `ระดับ ${lv} ${PUZZLE_LEVELS[lv]?.name || ''}`.trim();

let builtin = null;
function builtinList() {
  if (!builtin) builtin = BUILTIN_PUZZLES.map(b => { try { return fromBuiltin(b); } catch (_) { return null; } }).filter(Boolean);
  return builtin;
}

function loadSaved() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
    return raw.map(x => { try { return makePuzzle({ ...x, solution: x.solution, source: 'teacher' }); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}
function storeSaved(list) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(-80).map(p => ({
      id: p.id, title: p.title, goal: p.goal, hint: p.hint, board: p.board, turn: p.turn, solution: p.solution
    }))));
  } catch (_) { toast('บันทึกโจทย์ในเครื่องไม่ได้ (พื้นที่เต็ม)', 'err'); }
}
export function addSavedPuzzles(list) {
  const saved = loadSaved();
  for (const p of list) if (!saved.some(s => s.id === p.id)) saved.push(p);
  storeSaved(saved);
}
// ---------------------------------------------------------------- v5.14 puzzles from my games
export function loadMine() {
  try {
    const raw = JSON.parse(localStorage.getItem(MINE_KEY) || '[]');
    return raw.map(x => { try { return makePuzzle({ ...x, source: 'mine' }); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}
function storeMine(list) {
  try {
    localStorage.setItem(MINE_KEY, JSON.stringify(list.slice(-MINE_MAX).map(p => ({
      id: p.id, title: p.title, goal: p.goal, hint: p.hint, board: p.board, turn: p.turn, solution: p.solution, alts: p.alts
    }))));
    return true;
  } catch (_) { toast('บันทึกโจทย์ในเครื่องไม่ได้ (พื้นที่เต็ม)', 'err'); return false; }
}
// Returns how many were new.
export function addMyPuzzles(list) {
  const mine = loadMine();
  let added = 0;
  for (const p of list) if (!mine.some(s => s.id === p.id)) { mine.push(p); added++; }
  if (added && !storeMine(mine)) return 0;
  return added;
}
export function myPuzzleIds() {
  return new Set(loadMine().map(p => p.id));
}

// v5.17: homework listens for the end of each puzzle: finish(app.puzzle, 'clean' | 'solved' | 'shown')
export const puzzleEvents = { finish: null };
function emitFinish(kind) {
  try { puzzleEvents.finish?.(app.puzzle, kind); } catch (err) { window.NTReport?.report?.('error', 'puzzle finish: ' + String(err && err.message || err)); }
}
export function loadSavedPuzzles() { return loadSaved(); }
export function getStreak() { return currentStreak(loadJson(DAILY_KEY, null), dayOf()); }

// ---------------------------------------------------------------- v5.16 spaced review + daily set
function loadJson(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (_) { return fallback; }
}
function saveJson(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {} }
export function loadStats() { const v = loadJson(STATS_KEY, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

// Every puzzle this device knows, by id.
function allPuzzles() {
  const map = new Map();
  for (const p of [...builtinList(), ...loadMine(), ...loadSaved()]) if (!map.has(p.id)) map.set(p.id, p);
  return map;
}

// Today's set: kept for the whole day once made (so it does not change while the student works).
export function getDaily() {
  const today = dayOf();
  const prev = loadJson(DAILY_KEY, null);
  if (prev && prev.day === today && Array.isArray(prev.ids) && prev.ids.length) return prev;
  const all = builtinList();
  const levels = [...new Set(all.map(p => p.level))].sort((a, b) => a - b).map(lv => all.filter(p => p.level === lv).map(p => p.id));
  const set = buildDailySet({ stats: loadStats(), pools: { mine: loadMine().map(p => p.id), levels, extra: loadSaved().map(p => p.id) }, today, solved: solvedSet() });
  const daily = { ...(prev || {}), day: today, ids: set.ids, review: set.review };
  saveJson(DAILY_KEY, daily);
  return daily;
}

// The first attempt at a puzzle on a day counts (trying the same puzzle again the same day does not).
function recordOnce(clean) {
  const pz = app.puzzle;
  if (!pz || pz.recorded) return;
  pz.recorded = true;
  const p = cur();
  const stats = loadStats();
  const prev = stats[p.id];
  const today = dayOf();
  if (prev?.last && dayOf(prev.last) === today) return;
  stats[p.id] = recordAttempt(prev, { clean, ms: Date.now() - (pz.startedAt || Date.now()) });
  saveJson(STATS_KEY, stats);
  const daily = loadJson(DAILY_KEY, null);
  if (daily && daily.day === today && daily.ids?.includes(p.id) && daily.lastDone !== today) {
    if (doneToday(daily, stats, today).length >= daily.ids.length) {
      const next = finishDaily(daily, today);
      saveJson(DAILY_KEY, next);
      setTimeout(() => toast(`ครบชุดฝึกวันนี้แล้ว! ฝึกต่อเนื่อง ${next.streak} วัน`, 'ok'), 900);
    }
  }
}
// Leaving a puzzle after a wrong move without solving it counts as "not yet".
function flushAttempt() {
  const pz = app.puzzle;
  if (pz && !pz.recorded && pz.state === 'solving' && (pz.mistakes || pz.hints) && pz.list?.[pz.index]) recordOnce(false);
}

function solvedSet() {
  try { return new Set(JSON.parse(localStorage.getItem(SOLVED_KEY) || '[]')); } catch (_) { return new Set(); }
}
function markSolved(id) {
  const s = solvedSet();
  s.add(id);
  try { localStorage.setItem(SOLVED_KEY, JSON.stringify([...s].slice(-500))); } catch (_) {}
}

export function puzzleActive() {
  return !!app.puzzle?.active && !app.room.online;
}
function cur() { return app.puzzle.list[app.puzzle.index]; }

// ---------------------------------------------------------------- board state
// Live game = the puzzle start plus the first `k` answer moves (no animation).
function setToStep(k) {
  const p = cur();
  const lines = { main: Core.newLine('main', 'โจทย์', p.board, p.turn) };
  let lineId = 'main', ptr = -1, res = null;
  for (let i = 0; i < k; i++) {
    res = Core.applyMoveToLines(lines, lineId, ptr, p.solution[i]);
    lineId = res.lineId; ptr = res.pointer;
  }
  app.lines = lines;
  app.activeLineId = 'main';
  app.pointer = ptr;
  app.board = p.boards[k].slice();
  app.turn = k % 2 === 0 ? p.turn : Core.opponent(p.turn);
  app.lastMove = res ? res.lastMove : null;
  app.status = 'playing';
  app.result = '';
  app.selected = null; app.legalTargets = []; app.pendingCapture = null;
  app.coachMode = { active: false, lineId: 'main', pointer: ptr };
  app.puzzle.step = k;
}

function openPuzzle(index) {
  const pz = app.puzzle;
  flushAttempt();
  pz.recorded = false;
  pz.startedAt = Date.now();
  pz.index = Math.max(0, Math.min(pz.list.length - 1, index));
  pz.token = (pz.token || 0) + 1;
  pz.state = 'solving';   // solving | solved | shown
  pz.mistakes = 0;
  pz.hints = 0;
  pz.busy = false;
  pz.side = cur().turn;
  const p = cur();
  app.title = `${p.title} — ${p.goal}`;
  app.goal = p.goal;
  app.playerA = p.turn === 'red' ? 'คุณ' : 'คู่ต่อสู้';
  app.playerB = p.turn === 'red' ? 'คู่ต่อสู้' : 'คุณ';
  app.flipped = p.turn === 'black'; // the student's side at the bottom
  app.manualFlip = false;
  setToStep(0);
  hooks.renderAll();
}

export function startPuzzles(list, index = 0, label = '') {
  if (!list.length) return toast('ไม่มีโจทย์ในชุดนี้', 'err');
  if (app.ai) { app.ai.active = false; app.ai.token = (app.ai.token || 0) + 1; }
  app.room.online = false;
  app.mode = 'practice';
  app.setupMode = false;
  app.annotationSets = {};
  app.puzzle = { active: true, list, label, index: 0, step: 0, state: 'solving', token: 0, mistakes: 0, hints: 0, busy: false, side: 'red' };
  hooks.enterWorkspace();
  openPuzzle(index);
}

export function stopPuzzle({ keepBoard = false } = {}) {
  if (app.puzzle?.active) flushAttempt();
  if (app.puzzle?.active && !keepBoard) {
    // leave a normal starting board behind, so "ฝึกเล่นบนเครื่องนี้" does not open on the puzzle
    app.board = Core.initialBoard();
    app.turn = 'red';
    app.lines = { main: Core.newLine('main', 'แนวหลัก', app.board, 'red') };
    app.activeLineId = 'main';
    app.pointer = -1;
    app.lastMove = null;
    app.status = 'playing';
    app.result = '';
    app.coachMode = { active: false, lineId: 'main', pointer: -1 };
    app.title = 'การฝึกซ้อมหมากฮอสไทย';
    app.goal = 'ฝึกอิสระ';
    app.playerA = 'ผู้เล่น A';
    app.playerB = 'ผู้เล่น B';
  }
  if (app.puzzle) { app.puzzle.active = false; app.puzzle.token++; }
  document.body.classList.remove('puzzle-mode');
}

// ---------------------------------------------------------------- the student's move
export function onLocalMove(path) {
  if (!puzzleActive() || app.puzzle.state !== 'solving') return;
  const pz = app.puzzle;
  const chrono = Core.chronologyMoves(app.lines, app.activeLineId, app.pointer);
  const step = chrono.length - 1;
  const p = cur();
  // Moves before this one must be the answer line (they are, unless the history was used to jump)
  const prefixOk = step >= 0 && step % 2 === 0 && chrono.slice(0, step).every((m, i) => Core.samePath(m.path, p.solution[i]));
  const res = prefixOk ? checkStep(p, step, path) : { ok: false };
  const token = pz.token;
  if (!res.ok) {
    pz.mistakes++;
    pz.busy = true;
    playSound('illegal');
    toast(prefixOk ? 'ยังไม่ใช่ ลองคิดใหม่อีกครั้ง' : 'เริ่มจากตำแหน่งของโจทย์ใหม่', 'err');
    renderPuzzleBar();
    setTimeout(() => {
      if (pz.token !== token) return;
      pz.busy = false;
      setToStep(prefixOk ? step : 0);
      hooks.renderAll();
    }, 750);
    return;
  }
  if (res.done) return solved();
  // Correct: the opponent answers with the next move of the line.
  pz.busy = true;
  renderPuzzleBar('ถูกต้อง! รอคู่ต่อสู้เดิน…');
  setTimeout(() => {
    if (pz.token !== token) return;
    pz.busy = false;
    playLiveMove(p.solution[step + 1]);
    pz.step = step + 2;
    if (step + 2 >= p.solution.length) setTimeout(() => { if (pz.token === token) solved(); }, 400);
    else renderPuzzleBar();
  }, REPLY_MS);
}

function solved() {
  const pz = app.puzzle;
  pz.state = 'solved';
  markSolved(cur().id);
  const clean = !pz.mistakes && !pz.hints;
  const secs = Math.max(1, Math.round((Date.now() - (pz.startedAt || Date.now())) / 1000));
  recordOnce(clean);
  emitFinish(clean ? 'clean' : 'solved');
  app.status = 'finished';
  app.result = '';
  hooks.renderAll({ skipBoard: true });
  toast(clean ? `เยี่ยมมาก! แก้ได้ในครั้งเดียว (${secs} วินาที)` : 'แก้โจทย์สำเร็จ! ข้อนี้จะกลับมาให้ทบทวนพรุ่งนี้', 'ok');
}

// ---------------------------------------------------------------- hint / answer / navigation
function showHint() {
  if (!puzzleActive() || app.puzzle.state !== 'solving' || app.puzzle.busy) return;
  const p = cur();
  const step = app.puzzle.step;
  if (app.pendingCapture) return toast('กินต่อให้ครบก่อน');
  const path = p.solution[step];
  if (!path) return;
  app.puzzle.hints++;
  if (app.puzzle.hints === 1 && p.hint) toast('คำใบ้จากครู: ' + p.hint, 'ok');
  const first = Core.legalForPiece(app.board, path[0], app.turn).find(t => t.to === path[1]);
  app.selected = path[0];
  app.legalTargets = first ? [first] : [];
  renderBoard();
  if (!(app.puzzle.hints === 1 && p.hint)) toast(`คำใบ้: ลองเดินหมากช่อง ${path[0] + 1} (แตะช่องที่มีจุด)`, 'ok');
  renderPuzzleBar();
}

async function showAnswer() {
  if (!puzzleActive() || app.puzzle.busy) return;
  const pz = app.puzzle, p = cur();
  const token = ++pz.token;
  pz.state = 'shown';
  recordOnce(false);
  emitFinish('shown');
  pz.busy = true;
  setToStep(0);
  hooks.renderAll();
  for (let i = 0; i < p.solution.length; i++) {
    await new Promise(r => setTimeout(r, 900));
    if (pz.token !== token) return;
    playLiveMove(p.solution[i]);
  }
  pz.busy = false;
  app.status = 'finished';
  app.result = '';
  hooks.renderAll({ skipBoard: true });
  const moves = p.solution.map((x, i) => `${i % 2 === 0 ? '' : '('}${x.map(n => n + 1).join(Core.validateCompleteMove(p.boards[i], i % 2 === 0 ? p.turn : Core.opponent(p.turn), x).captured.length ? 'x' : '-')}${i % 2 === 0 ? '' : ')'}`).join(' ');
  toast('เฉลย: ' + moves, 'ok');
}

function retry() {
  if (!puzzleActive()) return;
  openPuzzle(app.puzzle.index);
}
function go(delta) {
  if (!puzzleActive()) return;
  const n = app.puzzle.index + delta;
  if (n < 0 || n >= app.puzzle.list.length) {
    toast(delta > 0 ? 'ครบทุกข้อในชุดนี้แล้ว เลือกชุดอื่นได้ที่ปุ่ม "รายการ"' : 'นี่คือข้อแรก', 'ok');
    return;
  }
  openPuzzle(n);
}

// Undo in Puzzle Drill: back to the student's previous turn on the answer line.
export function puzzleUndo() {
  if (!puzzleActive() || app.puzzle.busy) return;
  if (app.puzzle.state !== 'solving') return retry();
  setToStep(Math.max(0, app.puzzle.step - 2));
  hooks.renderAll();
}

// ---------------------------------------------------------------- bar above the board
export function renderPuzzleBar(msg = '') {
  const bar = $('#puzzleBar');
  if (!bar) return;
  const on = puzzleActive() && app.screen === 'game';
  bar.classList.toggle('hidden', !on);
  document.body.classList.toggle('puzzle-mode', on);
  if (!on) return;
  const pz = app.puzzle, p = cur();
  const done = solvedSet().has(p.id);
  let state = msg;
  if (!state) {
    if (pz.state === 'solved') state = pz.mistakes || pz.hints ? '✓ แก้ได้แล้ว' : '✓ ถูกต้องตั้งแต่ครั้งแรก!';
    else if (pz.state === 'shown') state = 'ดูเฉลยแล้ว กด "ลองใหม่" เพื่อทำเอง';
    else if (app.coachMode.active || app.setupMode) state = 'โหมดสอน/ตั้งกระดาน';
    else state = `ถึงตาคุณ (ตาที่ ${Math.floor(pz.step / 2) + 1}/${Math.ceil(p.solution.length / 2)})`;
  }
  $('#puzzleTitle').innerHTML = `${ico('puzzle')} ${escapeHtml(p.title)} <small>(${pz.index + 1}/${pz.list.length})</small>${done ? ' <span class="pz-done">✓</span>' : ''}`;
  $('#puzzleGoal').textContent = p.goal;
  $('#puzzleState').textContent = state;
  $('#puzzleState').className = 'pz-state ' + (pz.state === 'solved' ? 'ok' : '');
  const solving = pz.state === 'solving';
  $('#pzHintBtn').classList.toggle('hidden', !solving);
  $('#pzAnswerBtn').classList.toggle('hidden', !solving);
  $('#pzRetryBtn').classList.toggle('hidden', solving);
  $('#pzNextBtn').classList.toggle('btn-live', !solving);
  $('#pzPrevBtn').disabled = pz.index === 0;
}

export function bindPuzzleBar() {
  $('#pzHintBtn').onclick = showHint;
  $('#pzAnswerBtn').onclick = showAnswer;
  $('#pzRetryBtn').onclick = retry;
  $('#pzNextBtn').onclick = () => go(1);
  $('#pzPrevBtn').onclick = () => go(-1);
  $('#pzListBtn').onclick = openPuzzleList;
}

// ---------------------------------------------------------------- choose a puzzle set
export function openPuzzleList() {
  const done = solvedSet();
  const all = builtinList();
  const saved = loadSaved();
  const mine = loadMine();
  const stats = loadStats();
  const today = dayOf();
  const daily = getDaily();
  const dailyDone = doneToday(daily, stats, today).length;
  const streak = currentStreak(daily, today);
  const byId = allPuzzles();
  const dueAll = dueIds(stats, today, new Set(byId.keys()));
  let openedOne = false;
  const levelBlock = (lv) => {
    const list = all.filter(p => p.level === lv);
    if (!list.length) return '';
    const n = list.filter(p => done.has(p.id)).length;
    // the first level that is not finished yet starts open
    const open = !openedOne && n < list.length;
    if (open) openedOne = true;
    return `<details class="pz-set"${open ? ' open' : ''}>
      <summary class="pz-set-head"><b>${escapeHtml(levelName(lv))}</b><small>ทำแล้ว ${n}/${list.length}</small>
        <span class="pz-desc">${escapeHtml(PUZZLE_LEVELS[lv]?.desc || '')}</span>
        <span class="pz-bar"><i style="width:${Math.round(100 * n / list.length)}%"></i></span></summary>
      <div class="pz-grid">${list.map((p, i) => `<button class="pz-cell${done.has(p.id) ? ' done' : ''}" data-pzb="${escapeHtml(p.id)}" title="${escapeHtml(p.goal)}">${i + 1}</button>`).join('')}</div>
    </details>`;
  };
  const levels = [...new Set(all.map(p => p.level))].sort((a, b) => a - b);
  openModal(`
    <div class="modal-head"><h3>${ico('puzzle')} ฝึกโจทย์</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">โจทย์ ${all.length} ข้อ ${levels.length} ระดับ แก้ทีละข้อ เดินผิดจะย้อนให้ลองใหม่ ขอคำใบ้หรือดูเฉลยได้ ทำงานได้แบบไม่มีเน็ต</p>
    <div class="pz-daily">
      <div class="pz-set-head"><b>${ico('flag')} ชุดฝึกวันนี้</b><small>${daily.ids.length ? `ทำแล้ว ${Math.min(dailyDone, daily.ids.length)}/${daily.ids.length}` : ''}</small></div>
      <span class="pz-desc">${daily.review ? `ทบทวนข้อที่เคยพลาด ${daily.review} ข้อ + ` : ''}ข้อใหม่ ${daily.ids.length - (daily.review || 0)} ข้อ
        ${streak ? ` • <b class="pz-streak">ฝึกต่อเนื่อง ${streak} วัน</b>` : ''}</span>
      <span class="pz-bar"><i style="width:${daily.ids.length ? Math.round(100 * Math.min(dailyDone, daily.ids.length) / daily.ids.length) : 0}%"></i></span>
      <div class="pz-tools">
        <button id="pzDailyGo" class="btn btn-sm btn-live"${daily.ids.length ? '' : ' disabled'}>${dailyDone >= daily.ids.length && daily.ids.length ? 'ทำซ้ำชุดวันนี้' : (dailyDone ? 'ทำต่อ' : 'เริ่มฝึกวันนี้')}</button>
        ${dueAll.length > (daily.review || 0) ? `<button id="pzDueGo" class="btn btn-sm">ทบทวนข้อที่ครบกำหนดทั้งหมด (${dueAll.length})</button>` : ''}
      </div>
    </div>
    <div class="pz-set">
      <div class="pz-set-head"><b>โจทย์จากเกมของฉัน</b><small>${mine.length ? `${mine.length} ข้อ • ทำแล้ว ${mine.filter(p => done.has(p.id)).length}` : 'ยังไม่มี'}</small></div>
      ${mine.length ? `<div class="pz-grid">${mine.map((p, i) => `<button class="pz-cell${done.has(p.id) ? ' done' : ''}" data-pzm="${i}" title="${escapeHtml(p.title)}">${i + 1}</button>`).join('')}</div>` :
        '<small class="pz-empty">ตรวจเกมที่เล่นจบแล้ว (เมนู ⋮ → ตรวจเกมนี้) ตาที่พลาดจะมาเป็นโจทย์ให้ฝึกตรงนี้</small>'}
      ${mine.length ? `<div class="pz-tools">
        <button id="pzMineGo" class="btn btn-sm btn-live">ฝึกข้อที่ยังไม่ได้ทำ</button>
        <button id="pzMineClear" class="btn btn-sm btn-danger">ลบโจทย์จากเกมของฉัน</button>
      </div>` : ''}
    </div>
    ${levels.map(levelBlock).join('')}
    <div class="pz-set">
      <div class="pz-set-head"><b>โจทย์จากครู</b><small>${saved.length ? `${saved.length} ข้อในเครื่องนี้` : 'ยังไม่มี'}</small></div>
      ${saved.length ? `<div class="pz-grid">${saved.map((p, i) => `<button class="pz-cell${done.has(p.id) ? ' done' : ''}" data-pzs="${i}" title="${escapeHtml(p.title + ' — ' + p.goal)}">${i + 1}</button>`).join('')}</div>` :
        '<small class="pz-empty">สแกน QR หรือเปิดลิงก์โจทย์ที่ครูส่งให้ โจทย์จะมาอยู่ตรงนี้</small>'}
      <div class="pz-tools">
        <button id="pzHomeworkBtn" class="btn btn-sm btn-live">${ico('flag')} การบ้าน / สมุดทีม</button>
        <button id="pzImportBtn" class="btn btn-sm">${ico('file')} นำเข้าจากไฟล์ TXT</button>
        ${saved.length ? `<button id="pzShareAllBtn" class="btn btn-sm">${ico('invite')} แชร์ทั้งหมด</button><button id="pzClearBtn" class="btn btn-sm btn-danger">ลบโจทย์จากครู</button>` : ''}
      </div>
    </div>
  `);
  $$('[data-pzb]').forEach(b => b.onclick = () => {
    const p = all.find(x => x.id === b.dataset.pzb);
    const list = all.filter(x => x.level === p.level);
    closeModal();
    startPuzzles(list, list.indexOf(p), levelName(p.level));
  });
  $('#pzDailyGo').onclick = () => {
    const list = daily.ids.map(id => byId.get(id)).filter(Boolean);
    const firstTodo = Math.max(0, list.findIndex(p => !(stats[p.id]?.last && dayOf(stats[p.id].last) === today)));
    closeModal();
    startPuzzles(list, dailyDone >= list.length ? 0 : firstTodo, 'ชุดฝึกวันนี้');
  };
  if ($('#pzDueGo')) $('#pzDueGo').onclick = () => {
    closeModal();
    startPuzzles(dueAll.map(id => byId.get(id)).filter(Boolean), 0, 'ทบทวนข้อที่ครบกำหนด');
  };
  $$('[data-pzm]').forEach(b => b.onclick = () => { closeModal(); startPuzzles(mine, Number(b.dataset.pzm), 'โจทย์จากเกมของฉัน'); });
  if ($('#pzMineGo')) $('#pzMineGo').onclick = () => {
    const todo = mine.filter(p => !done.has(p.id));
    closeModal();
    if (!todo.length) { toast('ทำครบทุกข้อแล้ว เริ่มทวนจากข้อแรก', 'ok'); return startPuzzles(mine, 0, 'โจทย์จากเกมของฉัน'); }
    startPuzzles(todo, 0, 'โจทย์จากเกมของฉัน (ยังไม่ได้ทำ)');
  };
  if ($('#pzMineClear')) $('#pzMineClear').onclick = () => {
    storeMine([]);
    toast('ลบโจทย์จากเกมของฉันแล้ว', 'ok');
    openPuzzleList();
  };
  $$('[data-pzs]').forEach(b => b.onclick = () => { closeModal(); startPuzzles(saved, Number(b.dataset.pzs), 'โจทย์จากครู'); });
  $('#pzImportBtn').onclick = openImportTxt;
  $('#pzHomeworkBtn').onclick = () => hooks.openHomework();
  if ($('#pzShareAllBtn')) $('#pzShareAllBtn').onclick = () => openShareModal(saved);
  if ($('#pzClearBtn')) $('#pzClearBtn').onclick = () => {
    storeSaved([]);
    toast('ลบโจทย์จากครูในเครื่องนี้แล้ว', 'ok');
    openPuzzleList();
  };
}

function openImportTxt() {
  openModal(`
    <div class="modal-head"><h3>${ico('file')} นำเข้าโจทย์จากไฟล์ TXT</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ใช้ไฟล์ที่บันทึกจากแอปนี้: ตำแหน่งเริ่มต้นคือโจทย์ และตาเดินในแนวหลักคือเฉลย</p>
    <textarea id="pzTxtIn" class="textarea" rows="8" placeholder="วางข้อความ TXT ที่นี่..."></textarea>
    <div class="modal-actions" style="justify-content:space-between;">
      <label class="btn btn-sm">📂 เลือกไฟล์ .txt<input id="pzTxtFile" type="file" accept=".txt,text/plain" multiple hidden></label>
      <button id="pzTxtGo" class="btn btn-live">นำเข้า</button>
    </div>
  `);
  const importTexts = (texts) => {
    const got = [];
    for (const t of texts) {
      try {
        const parsed = Core.parseTrainingText(t);
        got.push(puzzleFromLines(parsed.lines, { title: parsed.title, goal: parsed.goal }));
      } catch (err) { toast(String(err.message || err), 'err'); }
    }
    if (!got.length) return;
    addSavedPuzzles(got);
    closeModal();
    toast(`นำเข้าโจทย์ ${got.length} ข้อแล้ว`, 'ok');
    startPuzzles(loadSaved(), Math.max(0, loadSaved().findIndex(p => p.id === got[0].id)), 'โจทย์จากครู');
  };
  $('#pzTxtGo').onclick = () => importTexts([$('#pzTxtIn').value]);
  $('#pzTxtFile').onchange = async (e) => {
    const files = [...(e.target.files || [])].slice(0, 30);
    importTexts(await Promise.all(files.map(f => f.text())));
  };
}

// ---------------------------------------------------------------- teacher: make & share
export function openMakePuzzleModal() {
  let p;
  try {
    p = puzzleFromLines(app.lines, { title: '', goal: app.goal });
  } catch (err) {
    return toast(String(err.message || err), 'err');
  }
  const sideName = p.turn === 'red' ? 'ฝ่าย A' : 'ฝ่าย B';
  openModal(`
    <div class="modal-head"><h3>${ico('puzzle')} บันทึกกระดานนี้เป็นโจทย์</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ตำแหน่งเริ่มต้นของแนวหลักคือโจทย์ (${sideName} เดินก่อน) และ ${p.solution.length} ตาที่เดินไว้คือเฉลย
      นักเรียนเดินฝ่าย ${sideName} แอปเดินตอบแทนอีกฝ่ายตามเฉลย</p>
    <label class="ai-side-field">ชื่อโจทย์<input id="pzMkTitle" class="input" maxlength="60" placeholder="เช่น ส่งกินแล้วกินคืน 2 ตัว"></label>
    <label class="ai-side-field">คำสั่ง<input id="pzMkGoal" class="input" maxlength="120" value="${escapeHtml(p.goal)}"></label>
    <label class="ai-side-field">คำใบ้ (ไม่ใส่ก็ได้)<input id="pzMkHint" class="input" maxlength="160" value="${escapeHtml(p.hint)}"></label>
    <div class="modal-actions">
      <button id="pzMkSave" class="btn">บันทึกในเครื่องนี้</button>
      <button id="pzMkShare" class="btn btn-live">${ico('invite')} บันทึกและแชร์ (QR)</button>
    </div>
  `);
  const build = () => makePuzzle({ ...p, title: $('#pzMkTitle').value || 'โจทย์ของครู', goal: $('#pzMkGoal').value, hint: $('#pzMkHint').value, id: null });
  $('#pzMkSave').onclick = () => { const q = build(); addSavedPuzzles([q]); closeModal(); toast('บันทึกโจทย์แล้ว อยู่ใน "ฝึกโจทย์ → โจทย์จากครู"', 'ok'); };
  $('#pzMkShare').onclick = () => { const q = build(); addSavedPuzzles([q]); openShareModal([q]); };
}

export function openShareModal(list) {
  let link = `${location.origin}/?pz=${encodePuzzles(list)}`;
  let qrOk = true;
  openModal(`
    <div class="modal-head"><h3>${ico('invite')} แชร์โจทย์ ${list.length} ข้อ</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ให้นักเรียนสแกน QR หรือส่งลิงก์ทาง LINE เปิดแล้วเริ่มทำโจทย์ได้ทันที (โจทย์อยู่ในลิงก์ ไม่ต้องสร้างห้อง)</p>
    <div id="pzQrWrap" style="display:grid;place-items:center;padding:8px;background:#fff;border-radius:12px;width:fit-content;margin:0 auto;">
      <canvas id="pzQrCanvas" width="240" height="240"></canvas>
    </div>
    <small id="pzQrNote" class="pz-empty hidden">โจทย์ชุดนี้ยาวเกินกว่าจะใส่ใน QR ได้ ส่งเป็นลิงก์แทน หรือแชร์ทีละข้อ</small>
    <input class="input" readonly value="${escapeHtml(link)}">
    <div class="modal-actions">
      <button id="pzCopyLink" class="btn btn-primary">คัดลอกลิงก์</button>
    </div>
  `);
  try { renderQrToCanvas($('#pzQrCanvas'), link, 240); } catch (_) { qrOk = false; }
  if (!qrOk) { $('#pzQrWrap').classList.add('hidden'); $('#pzQrNote').classList.remove('hidden'); }
  $('#pzCopyLink').onclick = () => { navigator.clipboard?.writeText(link); toast('คัดลอกลิงก์โจทย์แล้ว', 'ok'); };
}

// A link like /?pz=... : keep the puzzles on this device and open the first one.
export function openPuzzleLink(code) {
  try {
    const list = decodePuzzles(code);
    addSavedPuzzles(list);
    startPuzzles(list, 0, 'โจทย์จากครู');
    toast(`ได้รับโจทย์จากครู ${list.length} ข้อ`, 'ok');
    return true;
  } catch (err) {
    toast(String(err.message || err), 'err');
    return false;
  }
}
