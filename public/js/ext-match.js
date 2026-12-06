// ============================================================================
// NAKORN TRANG MAHOS — "ทดสอบกับ AI ภายนอก" external test matches (v5.13)
// The teacher plays another program by hand in another tab or device: our computer's moves are
// copied there, the other program's replies are tapped in here. This app never contacts any
// other site. Games, results and analysis stay in localStorage on this device; the teacher can
// export them as TXT (game log) and as a test set of mistake positions to send to the developer.
// ============================================================================
import * as Core from '/mahos-core.js';
import { app, hooks, $, $$, toast, escapeHtml, openModal, closeModal, ico } from './state.js';
import { AI_LEVELS, levelInfo } from './ai.js';
import { startAiGame, stopAi, think, aiActive } from './ai-play.js';
import { stopPuzzle } from './puzzle-play.js';
import { loadParsedSession } from './modals.js';
import { analysisJobs, judgeMove, lossLabel, testsetText, scoreTable, gamesToLog, logToGames } from './ext-analysis.js';

const GAMES_KEY = 'ntmto_ext_games';
const PREF_KEY = 'ntmto_ext_prefs';
const MAX_GAMES = 400;
const RESULT_NAME = { W: 'ชนะ', D: 'เสมอ', L: 'แพ้' };

// ---------------------------------------------------------------- storage
export function loadGames() {
  try {
    const list = JSON.parse(localStorage.getItem(GAMES_KEY) || '[]');
    return Array.isArray(list) ? list.filter(g => g && g.id && g.txt) : [];
  } catch (_) { return []; }
}
function saveGames(list) {
  const trimmed = list.slice(0, MAX_GAMES);
  try { localStorage.setItem(GAMES_KEY, JSON.stringify(trimmed)); return true; }
  catch (_) { toast('พื้นที่เก็บในเครื่องเต็ม ลองส่งออก TXT แล้วลบเกมเก่าบางเกม', 'err'); return false; }
}
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null') || {};
    return { opponent: String(p.opponent || ''), level: levelInfo(p.level ?? 6).id, aiSide: p.aiSide === 'black' ? 'black' : 'red' };
  } catch (_) { return { opponent: '', level: 6, aiSide: 'red' }; }
}
function savePrefs(p) { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (_) {} }

function download(name, text) {
  const blob = new Blob(['﻿' + text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------- start a test game
export function openExtSetupModal() {
  const p = loadPrefs();
  const opponents = [...new Set(loadGames().map(g => g.opponent))].slice(0, 12);
  openModal(`
    <div class="modal-head"><h3>${ico('robot')} ทดสอบกับ AI ภายนอก</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <ol class="ext-howto">
      <li>เปิดโปรแกรมคู่แข่งในอีกแท็บหรืออีกเครื่อง แล้วให้ครูเล่นแทนคอมพิวเตอร์ของเรา</li>
      <li>ตาของเรา: ตาเดินจะขึ้นตัวใหญ่ด้านบนกระดาน ให้ไปเดินตามนั้นในโปรแกรมคู่แข่ง</li>
      <li>ตาของคู่แข่ง: แตะตาเดินที่คู่แข่งเดินบนกระดานนี้ (เดินได้เฉพาะตาที่ถูกกติกา พิมพ์ผิดกด ย้อน)</li>
      <li>จบเกม กด บันทึกผล แล้วดูตารางคะแนนและวิเคราะห์ตาที่พลาดได้</li>
    </ol>
    <p class="ai-modal-note">แอปนี้ไม่เชื่อมต่อเว็บอื่นเลย ทุกอย่างเก็บไว้ในเครื่องนี้ ช่องที่ 1-32 ของเราอาจเรียงไม่เหมือนโปรแกรมคู่แข่ง ให้ดูตำแหน่งบนกระดานเป็นหลัก</p>
    <label class="ai-side-field">ชื่อคู่แข่ง (เช่น ชื่อโปรแกรมและระดับ)
      <input id="extOppIn" class="input" maxlength="40" list="extOppList" placeholder="เช่น HosBase Invincible II" value="${escapeHtml(p.opponent)}">
      <datalist id="extOppList">${opponents.map(o => `<option value="${escapeHtml(o)}">`).join('')}</datalist>
    </label>
    <label class="ai-side-field">คอมพิวเตอร์ของเรา
      <select id="extLevelSel" class="select">
        ${AI_LEVELS.filter(Boolean).map(l => `<option value="${l.id}" ${l.id === p.level ? 'selected' : ''}>ระดับ ${l.id} ${escapeHtml(l.name)}</option>`).join('')}
      </select>
    </label>
    <label class="ai-side-field">ของเราเล่นฝ่าย
      <select id="extSideSel" class="select">
        <option value="red" ${p.aiSide === 'red' ? 'selected' : ''}>ฝ่าย A (เดินก่อน)</option>
        <option value="black" ${p.aiSide === 'black' ? 'selected' : ''}>ฝ่าย B (เดินหลัง)</option>
      </select>
    </label>
    <div class="modal-actions">
      <button id="extBoardBtn" class="btn">ตารางคะแนน</button>
      <button id="extGoBtn" class="btn btn-live">${ico('play')} เริ่มเกมทดสอบ</button>
    </div>
  `);
  $('#extBoardBtn').onclick = () => openExtScoreboard();
  $('#extGoBtn').onclick = () => {
    const opponent = $('#extOppIn').value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!opponent) { $('#extOppIn').focus(); return toast('ใส่ชื่อคู่แข่งก่อน', 'err'); }
    const pref = { opponent, level: Number($('#extLevelSel').value) || 6, aiSide: $('#extSideSel').value === 'black' ? 'black' : 'red' };
    savePrefs(pref);
    closeModal();
    startExtGame(pref);
  };
}

function startExtGame({ opponent, level, aiSide }) {
  stopPuzzle();
  startAiGame({ level, side: aiSide === 'red' ? 'black' : 'red', ext: { opponent } });
  toast(aiSide === 'red' ? 'ระดับ ' + level + ' เดินก่อน รอดูตาเดินด้านบนกระดาน' : `แตะตาแรกที่ ${opponent} เดิน`, 'ok');
}

// ---------------------------------------------------------------- record the result
function guessResult() {
  if (app.status === 'playing') return '';
  const r = app.result || '';
  if (r.includes('เสมอ')) return 'D';
  const winner = r.includes('ฝ่าย A ชนะ') ? 'red' : r.includes('ฝ่าย B ชนะ') ? 'black' : '';
  if (!winner) return '';
  return winner === app.ai.side ? 'W' : 'L';
}

export function openExtResultModal() {
  const ext = app.ai?.ext;
  if (!aiActive() || !ext) return;
  const prev = ext.savedId ? loadGames().find(g => g.id === ext.savedId) : null;
  const guess = prev?.result || guessResult();
  const plies = Core.chronologyMoves(app.lines, app.activeLineId, app.pointer).length;
  const opt = (v, label) => `<label class="ext-res-opt res-${v}"><input type="radio" name="extRes" value="${v}" ${guess === v ? 'checked' : ''}><span>${label}</span></label>`;
  openModal(`
    <div class="modal-head"><h3>${ico('flag')} บันทึกผลการทดสอบ</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">${app.status === 'playing' ? 'เกมบนกระดานนี้ยังไม่จบ ถ้าคู่แข่งยอมแพ้หรือโปรแกรมตัดสินแล้ว เลือกผลได้เลย' : 'กระดานนี้ตัดสินว่า: ' + escapeHtml(app.result || '-')} (${plies} ตาเดิน)</p>
    <div class="ext-res-row" role="radiogroup" aria-label="ผลของคอมพิวเตอร์เรา">
      ${opt('W', 'ของเราชนะ')}${opt('D', 'เสมอ')}${opt('L', 'ของเราแพ้')}
    </div>
    <label class="ai-side-field">ชื่อคู่แข่ง
      <input id="extResOpp" class="input" maxlength="40" value="${escapeHtml(prev?.opponent || ext.opponent)}">
    </label>
    <label class="ai-side-field">หมายเหตุ (ไม่บังคับ)
      <input id="extResNote" class="input" maxlength="200" placeholder="เช่น คู่แข่งยอมแพ้ / โปรแกรมตัดสินเสมอ" value="${escapeHtml(prev?.note || '')}">
    </label>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="extResSave" class="btn btn-live">บันทึก</button>
    </div>
  `);
  $('#extResSave').onclick = () => {
    const result = document.querySelector('input[name="extRes"]:checked')?.value;
    if (!result) return toast('เลือกผลก่อน', 'err');
    const opponent = $('#extResOpp').value.trim().slice(0, 40) || ext.opponent;
    const note = $('#extResNote').value.trim().slice(0, 200);
    const ourName = `คอมพิวเตอร์ ระดับ ${app.ai.level}`;
    const resultText = `${ourName} ${RESULT_NAME[result]}` + (result === 'D' ? '' : ` ${opponent}`);
    if (app.status === 'playing') { app.status = 'finished'; app.result = resultText; }
    ext.opponent = opponent;
    if (app.ai.side === 'red') app.playerB = opponent; else app.playerA = opponent;
    const txt = Core.serializeTxtV2({
      title: `ทดสอบ: ระดับ ${app.ai.level} พบ ${opponent}`, playerA: app.playerA, playerB: app.playerB,
      goal: 'ทดสอบกับ AI ภายนอก', result: app.result || resultText, notes: note,
      lines: { main: app.lines.main }, annotationSets: {}
    });
    const games = loadGames();
    const rec = {
      id: ext.savedId || `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: prev?.at || new Date().toISOString(),
      opponent, level: app.ai.level, aiSide: app.ai.side, result, reason: app.result || '',
      plies, note, txt
    };
    const at = games.findIndex(g => g.id === rec.id);
    if (at >= 0) games.splice(at, 1);
    games.unshift(rec);
    if (!saveGames(games)) return;
    ext.savedId = rec.id;
    closeModal();
    hooks.renderAll({ skipBoard: true });
    openExtScoreboard({ highlight: rec.id });
    toast('บันทึกผลแล้ว', 'ok');
  };
}

// ---------------------------------------------------------------- scoreboard
export function openExtScoreboard({ highlight = null } = {}) {
  const games = loadGames();
  const table = scoreTable(games);
  const mistakes = games.reduce((n, g) => n + (g.mistakes?.length || 0), 0);
  const dateTh = (iso) => { try { return new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }); } catch (_) { return ''; } };
  openModal(`
    <div class="modal-head"><h3>${ico('robot')} ตารางคะแนน ทดสอบกับ AI ภายนอก</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    ${table.length ? `
    <div class="ext-table-wrap"><table class="ext-table">
      <thead><tr><th>คู่แข่ง</th><th>ระดับเรา</th><th>เกม</th><th>ชนะ</th><th>เสมอ</th><th>แพ้</th><th>คะแนน</th></tr></thead>
      <tbody>${table.map(r => `<tr><td>${escapeHtml(r.opponent)}</td><td>${r.level}</td><td>${r.n}</td><td class="res-W">${r.W}</td><td class="res-D">${r.D}</td><td class="res-L">${r.L}</td><td><b>${r.pct}%</b></td></tr>`).join('')}</tbody>
    </table></div>
    <p class="ai-modal-note">คะแนน = (ชนะ + ครึ่งหนึ่งของเสมอ) ÷ จำนวนเกม</p>` : '<p class="ai-modal-note">ยังไม่มีเกมที่บันทึกไว้ในเครื่องนี้</p>'}
    <div class="ext-games">
      ${games.slice(0, 60).map(g => `
        <div class="ext-game ${g.id === highlight ? 'is-new' : ''}" data-id="${escapeHtml(g.id)}">
          <span class="ext-badge res-${g.result}">${RESULT_NAME[g.result]}</span>
          <span class="ext-game-meta"><b>${escapeHtml(g.opponent)}</b><small>${dateTh(g.at)} • ระดับ ${g.level} ฝ่าย ${g.aiSide === 'red' ? 'A' : 'B'} • ${g.plies} ตา${g.mistakes ? ` • พลาด ${g.mistakes.length} ตา` : ''}</small></span>
          <span class="ext-game-btns">
            <button class="btn btn-sm" data-act="open">เปิด</button>
            ${g.result !== 'W' || g.mistakes ? `<button class="btn btn-sm btn-coach" data-act="analyze">${g.mistakes ? 'ผลวิเคราะห์' : 'วิเคราะห์'}</button>` : ''}
            <button class="btn btn-sm btn-icon" data-act="del" aria-label="ลบเกมนี้">×</button>
          </span>
        </div>`).join('')}
      ${games.length > 60 ? `<p class="ai-modal-note">แสดง 60 เกมล่าสุดจาก ${games.length} เกม (ส่งออก TXT ได้ครบทุกเกม)</p>` : ''}
    </div>
    <div class="modal-actions ext-actions">
      <button id="extNewBtn" class="btn btn-live">${ico('play')} เกมทดสอบใหม่</button>
      <button id="extExpBtn" class="btn" ${games.length ? '' : 'disabled'}>⇩ ส่งออก TXT</button>
      <label class="btn">📂 นำเข้า TXT<input id="extImpIn" type="file" accept=".txt,text/plain" hidden></label>
      <button id="extSetBtn" class="btn btn-coach" ${mistakes ? '' : 'disabled'}>⇩ ชุดตำแหน่งที่พลาด (${mistakes})</button>
    </div>
  `);
  $('#extNewBtn').onclick = () => openExtSetupModal();
  $('#extExpBtn').onclick = () => { download(`mahos_ext_matches_${today()}.txt`, gamesToLog(loadGames())); toast('ส่งออกไฟล์บันทึกการทดสอบแล้ว', 'ok'); };
  $('#extImpIn').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const incoming = logToGames(await file.text());
      const list = loadGames();
      const have = new Set(list.map(g => g.id));
      const added = incoming.filter(g => !have.has(g.id));
      list.push(...added);
      list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      if (!saveGames(list)) return;
      toast(`นำเข้า ${added.length} เกม (ซ้ำ ${incoming.length - added.length} เกม)`, 'ok');
      openExtScoreboard();
    } catch (err) { toast('นำเข้าไม่สำเร็จ: ' + err.message, 'err'); }
  };
  $('#extSetBtn').onclick = () => {
    const items = [];
    for (const g of loadGames()) for (const m of (g.mistakes || [])) items.push({ ...m, opponent: g.opponent, level: g.level, at: g.at });
    download(`mahos_ai_testset_${today()}.txt`, testsetText(items));
    toast(`ส่งออก ${items.length} ตำแหน่งแล้ว ส่งไฟล์นี้ให้ผู้พัฒนาเพื่อปรับปรุงระดับ 6 ได้`, 'ok');
  };
  $$('.ext-game').forEach(row => {
    const id = row.dataset.id;
    row.querySelectorAll('button[data-act]').forEach(b => {
      b.onclick = () => {
        const g = loadGames().find(x => x.id === id);
        if (!g) return;
        if (b.dataset.act === 'open') openGameOnBoard(g);
        else if (b.dataset.act === 'analyze') g.mistakes ? showAnalysis(g) : runAnalysis(g);
        else if (b.dataset.act === 'del') {
          if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'ลบ?'; b.classList.add('btn-danger'); return; }
          saveGames(loadGames().filter(x => x.id !== id));
          openExtScoreboard();
        }
      };
    });
  });
}

function openGameOnBoard(g, ply = null) {
  try {
    const parsed = Core.parseTrainingText(g.txt);
    stopAi(); stopPuzzle();
    app.room.online = false;
    app.mode = 'practice';
    app.setupMode = false;
    if (!loadParsedSession(parsed, g.txt)) return;
    app.flipped = g.aiSide === 'black';
    app.manualFlip = false;
    if (ply != null) {
      // show the position just before the chosen move
      const moves = app.lines.main.moves;
      const p = Math.max(-1, Math.min(moves.length - 1, ply - 1));
      app.pointer = p;
      app.board = (p >= 0 ? moves[p].afterBoard : app.lines.main.baseBoard).slice();
      app.turn = p >= 0 ? moves[p].turnAfter : app.lines.main.baseTurn;
      app.lastMove = p >= 0 ? { from: moves[p].path[moves[p].path.length - 2], to: moves[p].path[moves[p].path.length - 1] } : null;
      app.coachMode = { active: false, lineId: 'main', pointer: p };
    }
    closeModal();
    hooks.enterWorkspace();
  } catch (err) { toast('เปิดเกมไม่สำเร็จ: ' + err.message, 'err'); }
}

// ---------------------------------------------------------------- analysis
let analysisRun = 0;
async function runAnalysis(g) {
  if (aiActive() && app.screen === 'game' && app.status === 'playing') return toast('จบหรือหยุดเกมที่กำลังเล่นกับคอมพิวเตอร์ก่อน', 'err');
  let parsed;
  try { parsed = Core.parseTrainingText(g.txt); } catch (err) { return toast('อ่านเกมไม่สำเร็จ', 'err'); }
  const jobs = analysisJobs(parsed.lines.main.moves, g.aiSide);
  if (!jobs.length) return toast('เกมนี้ไม่มีตาเดินของคอมพิวเตอร์เรา', 'err');
  const msPer = 2500;
  const run = ++analysisRun;
  openModal(`
    <div class="modal-head"><h3>${ico('bulb')} กำลังวิเคราะห์</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ระดับ 6 คิดซ้ำทุกตาที่ของเราเดิน ตาละ ${msPer / 1000} วินาที (${jobs.length} ตา ประมาณ ${Math.ceil(jobs.length * msPer / 60000)} นาที) เปิดหน้านี้ค้างไว้</p>
    <div class="ext-progress"><i id="extProg" style="width:0%"></i></div>
    <p id="extProgText" class="ai-modal-note">0 / ${jobs.length}</p>
    <div class="modal-actions"><button id="extStopBtn" class="btn">หยุด</button></div>
  `);
  let stopped = false;
  $('#extStopBtn').onclick = () => { stopped = true; closeModal(); };
  const found = [];
  const t0 = Date.now();
  for (let k = 0; k < jobs.length; k++) {
    if (stopped || run !== analysisRun || !$('#extProg')) return;
    const job = jobs[k];
    try {
      const res = await think(job.board, job.side, { level: 6, timeMs: msPer, exact: true, count16: job.count16, seen: job.seen });
      const m = judgeMove(job, res);
      if (m) found.push(m);
    } catch (err) {
      return toast('วิเคราะห์ไม่สำเร็จ: ' + String(err && err.message || err), 'err');
    }
    if ($('#extProg')) {
      $('#extProg').style.width = `${Math.round(100 * (k + 1) / jobs.length)}%`;
      $('#extProgText').textContent = `${k + 1} / ${jobs.length} • พบตาที่พลาด ${found.length}`;
    }
  }
  const list = loadGames();
  const rec = list.find(x => x.id === g.id);
  if (!rec) return;
  rec.mistakes = found;
  rec.analyzedMs = Date.now() - t0;
  saveGames(list);
  showAnalysis(rec);
}

function showAnalysis(g) {
  const ms = g.mistakes || [];
  openModal(`
    <div class="modal-head"><h3>${ico('bulb')} ผลวิเคราะห์: ${RESULT_NAME[g.result]} ${escapeHtml(g.opponent)}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">${ms.length ? `พบ ${ms.length} ตาที่ระดับ ${g.level} ของเราเดินพลาด (ระดับ 6 คิดซ้ำนานกว่าตอนเล่น) แตะ ดู เพื่อเปิดตำแหน่งนั้นบนกระดาน` : 'ระดับ 6 ไม่พบตาที่พลาดชัดเจน คู่แข่งอาจคิดได้ลึกกว่า ลองส่งเกมนี้ (ส่งออก TXT) ให้ผู้พัฒนาดูต่อได้'}</p>
    <div class="ext-games">
      ${ms.map((m, i) => `
        <div class="ext-game">
          <span class="ext-badge res-L">ตา ${m.moveNo}</span>
          <span class="ext-game-meta"><b>เดิน ${escapeHtml(m.played)} → ควร ${escapeHtml(m.best)}</b><small>${lossLabel(m)}</small></span>
          <span class="ext-game-btns"><button class="btn btn-sm" data-ply="${m.ply}">ดู</button></span>
        </div>`).join('')}
    </div>
    <div class="modal-actions">
      <button id="extReBtn" class="btn">วิเคราะห์ใหม่</button>
      <button id="extBackBtn" class="btn btn-coach">กลับตารางคะแนน</button>
    </div>
  `);
  $$('.ext-game button[data-ply]').forEach(b => { b.onclick = () => openGameOnBoard(g, Number(b.dataset.ply)); });
  $('#extReBtn').onclick = () => runAnalysis(g);
  $('#extBackBtn').onclick = () => openExtScoreboard();
}

hooks.extResult = openExtResultModal;
