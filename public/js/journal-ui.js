// ============================================================================
// NAKORN TRANG MAHOS — "สมุดเกมของฉัน" screen (v5.15)
// Every game on this device is kept by itself: when it ends, and when the player leaves with a
// game in progress. Open a game again, check it for mistakes, or back up the whole training record
// of this device to a file. Kept in this browser only; nothing goes to the server.
// ============================================================================
import * as Core from '/mahos-core.js';
import { app, hooks, $, $$, toast, escapeHtml, openModal, closeModal, ico, getSeatExportName, newClientId } from './state.js';
import { aiActive, stopAi } from './ai-play.js';
import { stopPuzzle } from './puzzle-play.js';
import { loadParsedSession } from './modals.js';
import { openReviewModal } from './review-ui.js';
import { reviewKey } from './review.js';
import { GAMES_KEY, GAMES_MAX, BACKUP_KEYS, outcomeOf, myResult, upsertGame, journalStats, makeBackup, readBackup, mergeKey } from './journal.js';

const MIN_PLIES_FINISHED = 4;   // a finished game shorter than this is not worth keeping
const MIN_PLIES_LEFT = 8;       // a game left unfinished is kept from this length
const RESULT_NAME = { W: 'ชนะ', D: 'เสมอ', L: 'แพ้' };

let cur = null;          // { id, sig } of the game on the board
let lastSaved = '';      // `${id}|${plies}|${result}` of the last save, to save each state once

export function loadGames() {
  try { const v = JSON.parse(localStorage.getItem(GAMES_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
}
function storeGames(list) {
  try { localStorage.setItem(GAMES_KEY, JSON.stringify(list)); return true; } catch (_) {
    // full: drop the oldest half and try once more
    try { localStorage.setItem(GAMES_KEY, JSON.stringify(list.slice(-Math.ceil(list.length / 2)))); return true; } catch (__) { return false; }
  }
}

// ---------------------------------------------------------------- what is on the board
function kindNow() {
  if (app.puzzle?.active && !app.room.online) return null;   // puzzles have their own record
  if (aiActive()) return app.ai.ext ? null : 'ai';           // external tests have their own table
  return app.room.online ? 'room' : 'local';
}
function mySideNow(kind) {
  if (kind === 'ai') return Core.opponent(app.ai.side);
  if (kind === 'room') {
    const me = app.room.me?.memberId;
    if (me && app.room.seats?.red?.memberId === me) return 'red';
    if (me && app.room.seats?.black?.memberId === me) return 'black';
  }
  return '';
}

// The game identity follows its start position and first move: a new game (or a game started
// again from the opening with another first move) gets a new record; rewinding keeps the same one.
function track() {
  const main = app.lines?.main;
  if (!main || !main.moves.length) { cur = null; return null; }
  const sig = main.baseBoard.join('') + main.baseTurn + (main.moves[0].path || []).join('-') + '@' + (app.room.code || '');
  if (!cur || cur.sig !== sig) cur = { id: newClientId('G_'), sig };
  return cur;
}

export function saveCurrentGame({ leaving = false } = {}) {
  const kind = kindNow();
  if (!kind || app.setupMode) return false;
  const g = track();
  if (!g) return false;
  const plies = app.lines.main.moves.length;
  const finished = app.status !== 'playing';
  if (finished ? plies < MIN_PLIES_FINISHED : (!leaving || plies < MIN_PLIES_LEFT)) return false;
  const stamp = `${g.id}|${plies}|${app.result || ''}`;
  if (stamp === lastSaved) return false;
  const playerA = app.room.online ? getSeatExportName('red') : app.playerA;
  const playerB = app.room.online ? getSeatExportName('black') : app.playerB;
  const mySide = mySideNow(kind);
  const outcome = finished ? outcomeOf(app.result) : '';
  const rec = {
    id: g.id,
    at: new Date().toISOString(),
    kind,
    title: String(app.title || '').slice(0, 80),
    playerA: String(playerA || '').slice(0, 40),
    playerB: String(playerB || '').slice(0, 40),
    mySide,
    level: kind === 'ai' ? app.ai.level : undefined,
    fromPosition: kind === 'ai' && app.ai.fromPosition ? true : undefined,
    room: kind === 'room' ? app.room.code : undefined,
    result: finished ? String(app.result || '').slice(0, 80) : '',
    my: myResult(outcome, mySide),
    plies,
    txt: Core.serializeTxtV2({
      title: app.title, playerA, playerB, goal: app.goal, result: app.result,
      notes: app.notes, lines: { main: app.lines.main }, annotationSets: {}
    })
  };
  if (!storeGames(upsertGame(loadGames(), rec))) return false;
  lastSaved = stamp;
  return true;
}

// Called after every render: keep a game once when it ends (cheap when nothing changed).
export function journalTick() {
  if (app.screen !== 'game' || app.status === 'playing') return;
  const g = track();
  if (!g) return;
  if (`${g.id}|${app.lines.main.moves.length}|${app.result || ''}` === lastSaved) return;
  saveCurrentGame();
}

// ---------------------------------------------------------------- the list
function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch (_) { return String(iso || '').slice(0, 16); }
}
function kindLabel(g) {
  if (g.kind === 'ai') return `คอมพิวเตอร์ ระดับ ${g.level || '-'}${g.fromPosition ? ' (จากตำแหน่ง)' : ''}`;
  if (g.kind === 'room') return `ห้องออนไลน์ ${escapeHtml(g.room || '')}`;
  return 'ฝึกในเครื่อง';
}
function reviewedAccuracy(g) {
  if (!g.mySide) return null;
  try {
    const parsed = Core.parseTrainingText(g.txt);
    const key = reviewKey(parsed.lines.main.moves, [g.mySide]);
    const list = JSON.parse(localStorage.getItem('ntmto_reviews') || '[]');
    const r = list.find(x => x.key === key);
    return r?.summary?.[g.mySide]?.accuracy ?? null;
  } catch (_) { return null; }
}

export function openJournal() {
  saveCurrentGame({ leaving: true }); // the game on the board now shows up in the list too
  const games = loadGames().slice().reverse();
  const st = journalStats(games);
  const levels = Object.keys(st.levels).filter(l => st.levels[l].W + st.levels[l].D + st.levels[l].L).sort((a, b) => a - b);
  const wdl = (o) => `ชนะ ${o.W} เสมอ ${o.D} แพ้ ${o.L}`;
  openModal(`
    <div class="modal-head"><h3>${ico('file')} สมุดเกมของฉัน</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">เกมที่เล่นบนเครื่องนี้ถูกเก็บให้อัตโนมัติ (ล่าสุด ${GAMES_MAX} เกม) เปิดดูซ้ำ หรือกด ตรวจ เพื่อหาตาที่พลาดแล้วเก็บเป็นโจทย์
      ข้อมูลอยู่ในเครื่องนี้เท่านั้น กด สำรองข้อมูล เก็บไว้กันหาย หรือย้ายไปเครื่องอื่น</p>
    ${games.length ? `<div class="jn-stats">
      <span><b>${st.all.n}</b> เกม</span>
      ${st.ai.n ? `<span>กับคอมพิวเตอร์: ${wdl(st.ai)}</span>` : ''}
      ${st.room.n ? `<span>ห้องออนไลน์: ${st.room.n} เกม${st.room.W + st.room.D + st.room.L ? ` (${wdl(st.room)})` : ''}</span>` : ''}
    </div>
    ${levels.length ? `<div class="jn-levels">${levels.map(l => `<span class="jn-lv">ระดับ ${l}: ${st.levels[l].W}-${st.levels[l].D}-${st.levels[l].L}</span>`).join('')}</div>` : ''}` : ''}
    <div class="ext-games jn-list">
      ${games.length ? games.map(g => {
        const acc = reviewedAccuracy(g);
        return `
        <div class="ext-game">
          <span class="ext-badge res-${g.my || 'N'}">${g.my ? RESULT_NAME[g.my] : (g.result ? 'จบ' : 'ค้าง')}</span>
          <span class="ext-game-meta"><b>${escapeHtml(g.playerA)} พบ ${escapeHtml(g.playerB)}</b>
            <small>${fmtDate(g.at)} • ${kindLabel(g)} • ${g.plies} ตา${g.result ? ' • ' + escapeHtml(g.result) : ''}${acc != null ? ` • แม่นยำ ${acc}%` : ''}</small></span>
          <span class="ext-game-btns">
            <button class="btn btn-sm" data-jopen="${escapeHtml(g.id)}">เปิด</button>
            <button class="btn btn-sm btn-coach" data-jrev="${escapeHtml(g.id)}">ตรวจ</button>
            <button class="btn btn-sm btn-danger" data-jdel="${escapeHtml(g.id)}" aria-label="ลบ">×</button>
          </span>
        </div>`;
      }).join('') : '<p class="ai-modal-note">ยังไม่มีเกม เล่นกับคอมพิวเตอร์ ฝึกในเครื่อง หรือเล่นในห้องออนไลน์ให้จบ เกมจะมาอยู่ที่นี่</p>'}
    </div>
    <div class="modal-actions">
      <button id="jnBackup" class="btn">${ico('down')} สำรองข้อมูลการฝึก</button>
      <label class="btn">${ico('file')} กู้คืนจากไฟล์<input id="jnRestore" type="file" accept=".txt,.json,text/plain,application/json" hidden></label>
    </div>
  `);
  $$('[data-jopen]').forEach(b => { b.onclick = () => openGame(b.dataset.jopen, false); });
  $$('[data-jrev]').forEach(b => { b.onclick = () => openGame(b.dataset.jrev, true); });
  $$('[data-jdel]').forEach(b => {
    b.onclick = () => {
      storeGames(loadGames().filter(g => g.id !== b.dataset.jdel));
      openJournal();
    };
  });
  $('#jnBackup').onclick = downloadBackup;
  $('#jnRestore').onchange = async (e) => {
    const f = e.target.files?.[0];
    if (f) restoreBackup(await f.text());
  };
}

function openGame(id, review) {
  const g = loadGames().find(x => x.id === id);
  if (g) openGameRecord(g, review);
}

// v5.18: also used by the teacher to open a game an athlete sent to the club.
export function openGameRecord(g, review) {
  if (!g || typeof g.txt !== 'string') return;
  if (app.room.online) return toast('ออกจากห้องออนไลน์ก่อน แล้วค่อยเปิดเกมจากสมุด', 'err');
  let parsed;
  try { parsed = Core.parseTrainingText(g.txt); } catch (err) { return toast('เปิดเกมไม่สำเร็จ: ' + err.message, 'err'); }
  stopAi();
  stopPuzzle({ keepBoard: true });
  app.mode = 'practice';
  app.setupMode = false;
  closeModal();
  if (!loadParsedSession(parsed, g.txt)) return;
  app.flipped = g.mySide === 'black';
  app.manualFlip = false;
  // The opened copy is not saved again as it is; playing on from it is kept as a new game.
  track();
  lastSaved = `${cur?.id}|${app.lines.main.moves.length}|${app.result || ''}`;
  hooks.enterWorkspace();
  if (review) setTimeout(() => openReviewModal({ side: g.mySide || 'both' }), 60);
}

// ---------------------------------------------------------------- backup / restore
function downloadBackup() {
  saveCurrentGame({ leaving: true });
  const text = makeBackup((k) => localStorage.getItem(k));
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `mahos_backup_${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  toast('ดาวน์โหลดไฟล์สำรองแล้ว เก็บไว้ใน Drive หรือส่งเข้า LINE ตัวเองได้', 'ok');
}

function restoreBackup(text) {
  let body;
  try { body = readBackup(text); } catch (err) { return toast(err.message, 'err'); }
  let changed = 0;
  for (const key of Object.keys(BACKUP_KEYS)) {
    if (!(key in body.data)) continue;
    const raw = localStorage.getItem(key);
    let current = null;
    if (raw != null) { try { current = JSON.parse(raw); } catch (_) { current = raw; } }
    let next = mergeKey(key, current, body.data[key]);
    if (next === undefined) continue;
    if (key === GAMES_KEY) next = next.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-GAMES_MAX * 2);
    try {
      localStorage.setItem(key, typeof next === 'string' ? next : JSON.stringify(next));
      changed++;
    } catch (_) { return toast('พื้นที่ในเครื่องเต็ม กู้คืนได้ไม่ครบ', 'err'); }
  }
  toast(changed ? `กู้คืนข้อมูลการฝึกแล้ว (รวมกับข้อมูลเดิมในเครื่องนี้)` : 'ไม่มีอะไรใหม่ในไฟล์นี้', 'ok');
  openJournal();
}

// Keep a game in progress when the page is closed or hidden for good.
window.addEventListener('pagehide', () => { try { saveCurrentGame({ leaving: true }); } catch (_) {} });
