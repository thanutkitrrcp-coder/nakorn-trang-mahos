// ============================================================================
// NAKORN TRANG MAHOS — "ตรวจเกมนี้" screen (v5.14)
// The game on the board (the line being viewed) is checked move by move by level 6 on this device.
// Mistakes are listed with a small board (red arrow = the move played, green = a better move) and
// can be kept as personal puzzles ("โจทย์จากเกมของฉัน" in Puzzle Drill). Nothing is sent anywhere.
// ============================================================================
import * as Core from '/mahos-core.js';
import { app, hooks, $, $$, toast, escapeHtml, openModal, closeModal, ico, viewLineId, PALETTES, activePalette, getSeatDisplayName } from './state.js';
import { think, aiActive, openAiSetupModal } from './ai-play.js';
import { reviewJobs, judgeReview, reviewSummary, reviewKey, mistakePuzzle, severityLabel, lossLabel, REVIEW_SPEEDS } from './review.js';
import { addMyPuzzles, myPuzzleIds, startPuzzles } from './puzzle-play.js';

const STORE_KEY = 'ntmto_reviews';   // finished reviews on this device (newest last)
const STORE_MAX = 20;
const SIDE_NAME = { red: 'ฝ่าย A', black: 'ฝ่าย B' };

let runSeq = 0;

// ---------------------------------------------------------------- the game on the board
// Moves of the line being viewed, from the start of the game to the end of that line.
function lineMoves() {
  const path = Core.buildHistoryPath(app.lines, viewLineId());
  let prev = app.lines.main?.baseBoard;
  return path.map(({ move }) => {
    const m = Array.isArray(move.beforeBoard) ? move : { ...move, beforeBoard: prev ? prev.slice() : null };
    prev = move.afterBoard;
    return m;
  });
}

function playerName(side) {
  if (app.room.online) return getSeatDisplayName(side);
  return side === 'red' ? app.playerA : app.playerB;
}

// The side this person most likely wants checked: theirs against the computer or in their seat.
function defaultSide() {
  if (aiActive() && !app.ai.ext) return Core.opponent(app.ai.side);
  if (aiActive() && app.ai.ext) return app.ai.side;
  const me = app.room.me?.memberId;
  if (app.room.online && me) {
    if (app.room.seats?.red?.memberId === me) return 'red';
    if (app.room.seats?.black?.memberId === me) return 'black';
  }
  return 'both';
}

function blockedReason() {
  if (app.puzzle?.active && !app.room.online) return 'ตอนทำโจทย์ใช้การตรวจเกมไม่ได้';
  if (app.room.online && app.mode === 'match' && app.status === 'playing') return 'ห้องแข่งขัน: ตรวจเกมได้เมื่อจบเกมแล้ว';
  if (aiActive() && app.status === 'playing') return 'จบเกมกับคอมพิวเตอร์ก่อน (ยอมแพ้หรือเล่นให้จบ) แล้วค่อยตรวจ';
  return '';
}

// ---------------------------------------------------------------- saved reviews
function loadStore() {
  try { const v = JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
}
function saveReview(rec) {
  const list = loadStore().filter(r => r.key !== rec.key);
  list.push(rec);
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-STORE_MAX))); } catch (_) { /* full: keep it in memory only */ }
}
function findReview(key) {
  return loadStore().find(r => r.key === key) || null;
}

// ---------------------------------------------------------------- entry point
export function openReviewModal(opts = {}) {
  const why = blockedReason();
  if (why) return toast(why, 'err');
  const moves = lineMoves();
  if (moves.length < 2) return toast('ยังไม่มีตาเดินให้ตรวจ เล่นสักพักก่อน', 'err');
  const def = ['red', 'black', 'both'].includes(opts?.side) ? opts.side : defaultSide();
  const sideOpt = (v, label) => `<label class="fb-topic"><input type="radio" name="rvSide" value="${v}"${v === def ? ' checked' : ''}> ${label}</label>`;
  openModal(`
    <div class="modal-head"><h3>${ico('bulb')} ตรวจเกมนี้</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">คอมพิวเตอร์ระดับ 6 คิดซ้ำทุกตาของฝ่ายที่เลือก (${moves.length} ตาในเกม) แล้วบอกว่าตาไหนพลาดและควรเดินอะไร
      ตาที่พลาดเก็บเป็นโจทย์ไว้ฝึกต่อได้ คิดในเครื่องนี้ ไม่ต้องใช้เน็ต</p>
    <div class="menu-section">ตรวจฝ่ายไหน</div>
    <div class="fb-topics" role="radiogroup" aria-label="ฝ่ายที่ตรวจ">
      ${sideOpt('red', `${SIDE_NAME.red} (${escapeHtml(playerName('red'))})`)}
      ${sideOpt('black', `${SIDE_NAME.black} (${escapeHtml(playerName('black'))})`)}
      ${sideOpt('both', 'ทั้งสองฝ่าย')}
    </div>
    <div class="menu-section">ความละเอียด</div>
    <div class="fb-topics" role="radiogroup" aria-label="ความละเอียด">
      <label class="fb-topic"><input type="radio" name="rvSpeed" value="fast" checked> เร็ว (ตาละ 1 วินาที)</label>
      <label class="fb-topic"><input type="radio" name="rvSpeed" value="deep"> ละเอียด (ตาละ 2.5 วินาที)</label>
    </div>
    <p id="rvEstimate" class="ai-modal-note"></p>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="rvGo" class="btn btn-live">${ico('bulb')} เริ่มตรวจ</button>
    </div>
  `);
  const pick = () => {
    const side = (document.querySelector('input[name="rvSide"]:checked') || {}).value || 'both';
    const speed = (document.querySelector('input[name="rvSpeed"]:checked') || {}).value || 'fast';
    return { sides: side === 'both' ? ['red', 'black'] : [side], speed };
  };
  const estimate = () => {
    const { sides, speed } = pick();
    const jobs = reviewJobs(moves, sides);
    const key = reviewKey(moves, sides);
    const done = findReview(key);
    $('#rvEstimate').textContent = done
      ? 'เกมนี้เคยตรวจไว้แล้ว กดเพื่อดูผลเดิม'
      : `ต้องคิด ${jobs.length} ตา ประมาณ ${Math.max(1, Math.ceil(jobs.length * REVIEW_SPEEDS[speed] / 60000))} นาที`;
    $('#rvGo').innerHTML = done ? `${ico('bulb')} ดูผลตรวจ` : `${ico('bulb')} เริ่มตรวจ`;
  };
  $$('input[name="rvSide"], input[name="rvSpeed"]').forEach(i => { i.onchange = estimate; });
  estimate();
  $('#rvGo').onclick = () => {
    const { sides, speed } = pick();
    const key = reviewKey(moves, sides);
    const done = findReview(key);
    if (done && (done.speed === 'deep' || speed === 'fast')) return showResult(done);
    runReview(moves, sides, speed);
  };
}

// ---------------------------------------------------------------- the search
async function runReview(moves, sides, speed) {
  const jobs = reviewJobs(moves, sides);
  const key = reviewKey(moves, sides);
  const ms = REVIEW_SPEEDS[speed] || REVIEW_SPEEDS.fast;
  const rec = {
    key, at: new Date().toISOString(), speed, sides,
    title: String(app.title || '').slice(0, 80),
    names: { red: playerName('red'), black: playerName('black') },
    plies: moves.length,
    jobs: jobs.map(j => ({ side: j.side })),
    mistakes: []
  };
  if (!jobs.length) {
    rec.summary = reviewSummary(jobs, []);
    saveReview(rec);
    return showResult(rec);
  }
  const run = ++runSeq;
  openModal(`
    <div class="modal-head"><h3>${ico('bulb')} กำลังตรวจเกม</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">คิดตาละ ${ms / 1000} วินาที ทั้งหมด ${jobs.length} ตา เปิดหน้านี้ค้างไว้ (ปิดหน้าต่างนี้ = หยุดตรวจ)</p>
    <div class="ext-progress"><i id="rvProg" style="width:0%"></i></div>
    <p id="rvProgText" class="ai-modal-note">0 / ${jobs.length}</p>
    <div class="modal-actions"><button id="rvStop" class="btn">หยุด</button></div>
  `);
  let stopped = false;
  $('#rvStop').onclick = () => { stopped = true; closeModal(); };
  for (let k = 0; k < jobs.length; k++) {
    if (stopped || run !== runSeq || !$('#rvProg')) return;
    const job = jobs[k];
    try {
      const res = await think(job.board, job.side, { level: 6, timeMs: ms, exact: true, count16: job.count16, seen: job.seen });
      const m = judgeReview(job, res);
      if (m) rec.mistakes.push(m);
    } catch (err) {
      window.NTReport?.report?.('error', 'review: ' + String(err && err.message || err), { stack: err && err.stack });
      return toast('ตรวจเกมไม่สำเร็จ: ' + String(err && err.message || err), 'err');
    }
    if ($('#rvProg')) {
      $('#rvProg').style.width = `${Math.round(100 * (k + 1) / jobs.length)}%`;
      $('#rvProgText').textContent = `${k + 1} / ${jobs.length} • พบตาที่พลาด ${rec.mistakes.length}`;
    }
  }
  if (run !== runSeq) return;
  rec.summary = reviewSummary(jobs, rec.mistakes);
  saveReview(rec);
  showResult(rec);
}

// ---------------------------------------------------------------- result
function summaryHtml(rec) {
  return ['red', 'black'].filter(s => rec.summary?.[s]).map(s => {
    const x = rec.summary[s];
    return `<div class="rv-sum">
      <b>${SIDE_NAME[s]} ${escapeHtml(rec.names?.[s] || '')}</b>
      <span class="rv-acc ${x.accuracy >= 90 ? 'good' : x.accuracy >= 75 ? 'mid' : 'low'}">แม่นยำ ${x.accuracy}%</span>
      <small>ตรวจ ${x.checked} ตา • พลาด ${x.mistakes} • พลาดหนัก ${x.blunders}</small>
    </div>`;
  }).join('');
}

function showResult(rec) {
  const ms = (rec.mistakes || []).slice().sort((a, b) => a.ply - b.ply);
  const kept = myPuzzleIds();
  const puzzles = ms.map(m => { try { return mistakePuzzle(m); } catch (_) { return null; } });
  const canBoard = !app.room.online;
  openModal(`
    <div class="modal-head"><h3>${ico('bulb')} ผลตรวจเกม</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <div class="rv-sums">${summaryHtml(rec)}</div>
    <p class="ai-modal-note">${ms.length
      ? `พบ ${ms.length} ตาที่พลาด ลูกศรแดง = ตาที่เดิน ลูกศรเขียว = ตาที่ดีกว่า (ระดับ 6 คิด${rec.speed === 'deep' ? 'แบบละเอียด' : 'แบบเร็ว'})`
      : 'ไม่พบตาที่พลาดชัดเจน เล่นได้ดีมาก! (ลองตรวจแบบละเอียดหรือเล่นกับระดับที่สูงขึ้น)'}</p>
    <div class="rv-list">
      ${ms.map((m, i) => `
        <div class="rv-item ${m.severity}">
          ${miniBoardSvg(m)}
          <div class="rv-meta">
            <b>ตาที่ ${m.moveNo} • ${SIDE_NAME[m.side]} • <span class="rv-sev">${severityLabel(m)}</span></b>
            <span>เดิน <s>${escapeHtml(m.played)}</s> → ควรเดิน <b class="rv-best">${escapeHtml(m.best)}</b></span>
            <small>${escapeHtml(lossLabel(m))}</small>
            <span class="rv-btns">
              ${canBoard ? `<button class="btn btn-sm" data-rvsee="${m.ply}">ดูบนกระดาน</button>` : ''}
              ${canBoard ? `<button class="btn btn-sm" data-rvplay="${i}">เล่นจากตรงนี้กับคอมพิวเตอร์</button>` : ''}
              ${puzzles[i] ? `<button class="btn btn-sm${kept.has(puzzles[i].id) ? '' : ' btn-coach'}" data-rvkeep="${i}"${kept.has(puzzles[i].id) ? ' disabled' : ''}>${kept.has(puzzles[i].id) ? '✓ เก็บเป็นโจทย์แล้ว' : 'เก็บเป็นโจทย์'}</button>` : ''}
            </span>
          </div>
        </div>`).join('')}
    </div>
    <div class="modal-actions">
      ${rec.speed !== 'deep' ? '<button id="rvDeep" class="btn">ตรวจละเอียดอีกครั้ง</button>' : ''}
      ${ms.length ? `<button id="rvKeepAll" class="btn btn-live">${canBoard ? 'เก็บทุกตาเป็นโจทย์ แล้วฝึกเลย' : 'เก็บทุกตาเป็นโจทย์'}</button>` : ''}
    </div>
  `);
  $$('[data-rvsee]').forEach(b => { b.onclick = () => seeOnBoard(Number(b.dataset.rvsee)); });
  $$('[data-rvplay]').forEach(b => {
    b.onclick = () => {
      const m = ms[Number(b.dataset.rvplay)];
      const board = typeof m.board === 'string' ? m.board.split('').map(Number) : m.board.slice();
      openAiSetupModal({ from: { board, turn: m.side, label: `ตำแหน่งก่อนตาที่ ${m.moveNo}` } });
    };
  });
  $$('[data-rvkeep]').forEach(b => {
    b.onclick = () => {
      const p = puzzles[Number(b.dataset.rvkeep)];
      if (!p) return;
      addMyPuzzles([p]);
      b.disabled = true; b.classList.remove('btn-coach'); b.textContent = '✓ เก็บเป็นโจทย์แล้ว';
      toast('เก็บแล้ว อยู่ใน ฝึกโจทย์ → โจทย์จากเกมของฉัน', 'ok');
    };
  });
  if ($('#rvDeep')) $('#rvDeep').onclick = () => {
    const moves = lineMoves();
    if (reviewKey(moves, rec.sides) !== rec.key) return toast('เกมบนกระดานเปลี่ยนไปแล้ว เปิด ตรวจเกมนี้ ใหม่', 'err');
    runReview(moves, rec.sides, 'deep');
  };
  if ($('#rvKeepAll')) $('#rvKeepAll').onclick = () => {
    const list = puzzles.filter(Boolean);
    const added = addMyPuzzles(list);
    if (!canBoard) {
      closeModal();
      return toast(`เก็บโจทย์ใหม่ ${added} ข้อ ฝึกได้ที่ ฝึกโจทย์ → โจทย์จากเกมของฉัน (เมื่อออกจากห้อง)`, 'ok');
    }
    closeModal();
    startPuzzles(list, 0, 'ตาที่พลาดในเกมนี้');
    toast(added ? `เก็บโจทย์ใหม่ ${added} ข้อแล้ว เริ่มฝึกได้เลย` : 'เริ่มฝึกตาที่พลาดในเกมนี้', 'ok');
  };
}

// Show the position before the mistake on the real board (games on this device only).
function seeOnBoard(ply) {
  const path = Core.buildHistoryPath(app.lines, viewLineId());
  closeModal();
  if (ply <= 0) hooks.navigateTo('main', -1);
  else if (path[ply - 1]) hooks.navigateTo(path[ply - 1].lineId, path[ply - 1].pointer);
}

// ---------------------------------------------------------------- small board picture
// The side to move is at the bottom. Red arrow: the move played; green arrow: the better move.
export function miniBoardSvg(m) {
  const board = typeof m.board === 'string' ? m.board.split('').map(Number) : m.board;
  const flip = m.side === 'black';
  const pal = PALETTES[activePalette()] || PALETTES.neo;
  const C = 12;
  const at = (idx) => {
    let [r, c] = Core.idxToRC(idx);
    if (flip) { r = 7 - r; c = 7 - c; }
    return [c * C + C / 2, r * C + C / 2];
  };
  let sq = '';
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    if ((r + c) % 2 === 1) sq += `<rect x="${c * C}" y="${r * C}" width="${C}" height="${C}" class="rv-dark"/>`;
  }
  let pcs = '';
  board.forEach((v, i) => {
    if (!v) return;
    const [x, y] = at(i);
    const red = v === 1 || v === 2;
    pcs += `<circle cx="${x}" cy="${y}" r="4.6" fill="${red ? pal.aB : pal.bB}" stroke="${red ? pal.aD : pal.bD}" stroke-width="0.8"/>`;
    if (v === 2 || v === 4) pcs += `<circle cx="${x}" cy="${y}" r="2.2" fill="none" stroke="#ffd34d" stroke-width="1.2"/>`;
  });
  const arrow = (path, cls) => {
    if (!Array.isArray(path) || path.length < 2) return '';
    const pts = path.map(at).map(p => p.join(',')).join(' ');
    return `<polyline points="${pts}" class="${cls}" marker-end="url(#rvHead-${cls})"/>`;
  };
  return `<svg class="rv-board" viewBox="0 0 96 96" role="img" aria-label="ตำแหน่งก่อนตาที่พลาด">
    <defs>
      <marker id="rvHead-rv-played" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="3.2" markerHeight="3.2" orient="auto"><path d="M0,0L6,3L0,6z" fill="#ff4d6d"/></marker>
      <marker id="rvHead-rv-bestline" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="3.2" markerHeight="3.2" orient="auto"><path d="M0,0L6,3L0,6z" fill="#22d36b"/></marker>
    </defs>
    <rect width="96" height="96" class="rv-light"/>${sq}${pcs}
    ${arrow(m.playedPath, 'rv-played')}${arrow(m.bestPath, 'rv-bestline')}
  </svg>`;
}
