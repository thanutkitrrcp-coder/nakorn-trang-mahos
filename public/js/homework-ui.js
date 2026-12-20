// ============================================================================
// NAKORN TRANG MAHOS — Homework + team book screens (v5.17)
// Teacher: pick puzzles → link / QR for the class. Student: does them in Puzzle Drill, then shows
// a result QR (or sends the code in LINE). Teacher: scans or pastes the codes into "สมุดทีม" and sees
// who did what and which puzzles the class got wrong. All on the two devices; no server, no accounts.
// ============================================================================
import { app, hooks, $, $$, NAME_KEY, toast, escapeHtml, openModal, closeModal, ico } from './state.js';
import { renderQrToCanvas } from './qr.js';
import { openQrScanner } from './hub.js';
import { BUILTIN_PUZZLES, PUZZLE_LEVELS } from './puzzles-builtin.js';
import { fromBuiltin } from './puzzle.js';
import { startPuzzles, loadSavedPuzzles, puzzleEvents, getStreak } from './puzzle-play.js';
import {
  encodeHomework, decodeHomework, encodeResult, decodeResult, resultCodeFromText, newHomeworkId, scoreOf,
  emptyBook, addHomework, addResult, homeworkReport, MARK, HW_MAX_ITEMS
} from './homework.js';

const MY_HW_KEY = 'ntmto_homework';   // student: homework received on this device, with marks
const BOOK_KEY = 'ntmto_team';        // teacher: the team book
const MARK_ICON = { 2: '✓', 1: '△', 0: '✗' };

function load(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (_) { return fallback; }
}
function save(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (_) { toast('บันทึกในเครื่องไม่ได้ (พื้นที่เต็ม)', 'err'); return false; }
}
const loadMyHw = () => { const v = load(MY_HW_KEY, []); return Array.isArray(v) ? v : []; };
const loadBook = () => { const v = load(BOOK_KEY, null); return v && v.homeworks && Array.isArray(v.results) ? v : emptyBook(); };

let builtinById = null;
function builtinMap() {
  if (!builtinById) {
    builtinById = new Map();
    for (const b of BUILTIN_PUZZLES) { try { builtinById.set(b.id, fromBuiltin(b)); } catch (_) {} }
  }
  return builtinById;
}
function hwPuzzles(hw) {
  const map = builtinMap();
  return hw.items.map(it => (it.ref ? map.get(it.ref) : it.puzzle)).filter(Boolean);
}

// ================================================================= student
// A link /?hw=CODE: keep the homework on this device and start it.
export function openHomeworkLink(code) {
  let hw;
  try { hw = decodeHomework(code); } catch (err) { toast(err.message, 'err'); return false; }
  const list = loadMyHw();
  let rec = list.find(h => h.id === hw.id);
  if (!rec) {
    rec = { id: hw.id, title: hw.title, code, n: hwPuzzles(hw).length, marks: [], secs: 0, at: new Date().toISOString() };
    list.push(rec);
    save(MY_HW_KEY, list.slice(-30));
  }
  toast(`ได้รับการบ้าน "${hw.title}" ${rec.n} ข้อ`, 'ok');
  return startHomework(rec.id);
}

function startHomework(id) {
  const rec = loadMyHw().find(h => h.id === id);
  if (!rec) return false;
  let hw;
  try { hw = decodeHomework(rec.code); } catch (err) { toast(err.message, 'err'); return false; }
  const list = hwPuzzles(hw);
  if (!list.length) { toast('เปิดโจทย์ในการบ้านนี้ไม่ได้ ลองอัปเดตแอป', 'err'); return false; }
  const first = Math.max(0, list.findIndex((_, i) => rec.marks[i] == null));
  closeModal();
  startPuzzles(list, rec.marks.length >= list.length ? 0 : first, `การบ้าน: ${rec.title}`);
  app.puzzle.hw = { id: rec.id };
  hooks.renderAll();
  return true;
}

// Puzzle Drill tells us when a puzzle ends: the first ending of each homework puzzle counts.
puzzleEvents.finish = (pz, kind) => {
  if (!pz?.hw) return;
  const list = loadMyHw();
  const rec = list.find(h => h.id === pz.hw.id);
  if (!rec || rec.marks[pz.index] != null) return;
  rec.marks[pz.index] = kind === 'clean' ? MARK.CLEAN : kind === 'solved' ? MARK.SOLVED : MARK.MISSED;
  rec.secs = (rec.secs || 0) + Math.round((Date.now() - (pz.startedAt || Date.now())) / 1000);
  save(MY_HW_KEY, list);
  const done = rec.marks.filter(m => m != null).length;
  if (done >= rec.n) setTimeout(() => openResultModal(rec.id), 1200);
  else toast(`การบ้าน: ทำแล้ว ${done}/${rec.n} ข้อ`, 'ok');
};

function openResultModal(id) {
  const rec = loadMyHw().find(h => h.id === id);
  if (!rec) return;
  const marks = Array.from({ length: rec.n }, (_, i) => rec.marks[i] ?? MARK.MISSED);
  const sc = scoreOf(marks);
  const name = localStorage.getItem(NAME_KEY) || '';
  const left = rec.marks.filter(m => m != null).length < rec.n;
  openModal(`
    <div class="modal-head"><h3>${ico('flag')} ส่งผลการบ้านให้ครู</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note"><b>${escapeHtml(rec.title)}</b> • ทำได้ ${sc.solved}/${sc.n} ข้อ (ถูกตั้งแต่ครั้งแรก ${sc.clean} ข้อ)
      ${left ? '<br>ยังทำไม่ครบ ข้อที่ยังไม่ได้ทำจะนับว่ายังทำไม่ได้' : ''}</p>
    <div class="hw-marks">${marks.map((m, i) => `<span class="hw-mark m${m}" title="ข้อ ${i + 1}">${i + 1}<i>${MARK_ICON[m]}</i></span>`).join('')}</div>
    <label class="ai-side-field">ชื่อของคุณ (ที่ครูรู้จัก)<input id="hwName" class="input" maxlength="30" value="${escapeHtml(name)}" placeholder="เช่น ด.ช.ต้น ป.5/2"></label>
    <div id="hwOut" class="hidden" style="display:grid;gap:8px;justify-items:center;">
      <div style="padding:8px;background:#fff;border-radius:12px;"><canvas id="hwQr" width="220" height="220"></canvas></div>
      <small class="pz-empty">ให้ครูสแกน QR นี้ หรือกด คัดลอก แล้วส่งใน LINE</small>
      <input id="hwCode" class="input" readonly>
    </div>
    <div class="modal-actions">
      ${left ? '<button id="hwBack" class="btn">กลับไปทำต่อ</button>' : ''}
      <button id="hwMake" class="btn btn-live">สร้าง QR ส่งครู</button>
    </div>
  `);
  if ($('#hwBack')) $('#hwBack').onclick = () => startHomework(rec.id);
  $('#hwMake').onclick = () => {
    const nm = $('#hwName').value.trim();
    if (!nm) { $('#hwName').focus(); return toast('ใส่ชื่อก่อน ครูจะได้รู้ว่าเป็นของใคร', 'err'); }
    try { localStorage.setItem(NAME_KEY, nm); } catch (_) {}
    const code = encodeResult({ hwId: rec.id, name: nm, marks, secs: rec.secs, streak: getStreak() });
    const link = `${location.origin}/?hwr=${code}`;
    $('#hwOut').classList.remove('hidden');
    $('#hwCode').value = link;
    try { renderQrToCanvas($('#hwQr'), link, 220); } catch (_) {}
    $('#hwMake').textContent = 'คัดลอกลิงก์ผล';
    $('#hwMake').onclick = () => { navigator.clipboard?.writeText(link); toast('คัดลอกแล้ว ส่งให้ครูใน LINE ได้เลย', 'ok'); };
  };
}

// ================================================================= hub: both roles
export function openHomeworkHub() {
  const mine = loadMyHw().slice().reverse();
  const book = loadBook();
  const hws = Object.entries(book.homeworks).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)));
  openModal(`
    <div class="modal-head"><h3>${ico('flag')} การบ้าน</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <div class="menu-section">การบ้านที่ได้รับ (นักเรียน)</div>
    ${mine.length ? `<div class="ext-games">${mine.map(h => {
      const done = h.marks.filter(m => m != null).length;
      return `<div class="ext-game">
        <span class="ext-badge ${done >= h.n ? 'res-W' : 'res-N'}">${done}/${h.n}</span>
        <span class="ext-game-meta"><b>${escapeHtml(h.title)}</b><small>${done >= h.n ? 'ทำครบแล้ว' : 'ยังทำไม่ครบ'}</small></span>
        <span class="ext-game-btns">
          <button class="btn btn-sm" data-hwgo="${escapeHtml(h.id)}">${done ? 'ทำต่อ' : 'เริ่มทำ'}</button>
          <button class="btn btn-sm btn-coach" data-hwsend="${escapeHtml(h.id)}">ส่งผล</button>
        </span></div>`;
    }).join('')}</div>` : '<p class="pz-empty">สแกน QR หรือเปิดลิงก์การบ้านที่ครูส่งให้ การบ้านจะมาอยู่ตรงนี้</p>'}
    <div class="menu-section">สำหรับครู</div>
    <div class="pz-tools">
      <button id="hwCreate" class="btn btn-sm btn-live">สร้างการบ้านใหม่</button>
      <button id="hwScan" class="btn btn-sm">📷 สแกนผลจากนักเรียน</button>
      <button id="hwPaste" class="btn btn-sm">วางรหัสผล</button>
    </div>
    ${hws.length ? `<div class="ext-games" style="margin-top:8px;">${hws.map(([id, h]) => {
      const n = book.results.filter(r => r.hwId === id).length;
      return `<div class="ext-game">
        <span class="ext-badge res-N">${n} คน</span>
        <span class="ext-game-meta"><b>${escapeHtml(h.title)}</b><small>${h.n} ข้อ • รหัส ${escapeHtml(id)}</small></span>
        <span class="ext-game-btns"><button class="btn btn-sm btn-coach" data-hwrep="${escapeHtml(id)}">ดูผล</button></span></div>`;
    }).join('')}</div>` : '<p class="pz-empty">สมุดทีมยังว่าง สร้างการบ้านแล้วให้นักเรียนส่งผลกลับมา ผลเก็บในเครื่องครูเท่านั้น</p>'}
  `);
  $$('[data-hwgo]').forEach(b => { b.onclick = () => startHomework(b.dataset.hwgo); });
  $$('[data-hwsend]').forEach(b => { b.onclick = () => openResultModal(b.dataset.hwsend); });
  $$('[data-hwrep]').forEach(b => { b.onclick = () => openReport(b.dataset.hwrep); });
  $('#hwCreate').onclick = openCreateHomework;
  $('#hwScan').onclick = () => openQrScanner(
    (code) => receiveResult(code),
    { parse: resultCodeFromText, title: '📷 สแกนผลการบ้าน', hint: 'ส่องกล้องไปที่ QR ผลการบ้านบนจอนักเรียน', wrong: 'QR นี้ไม่ใช่ผลการบ้าน' }
  );
  $('#hwPaste').onclick = openPasteModal;
}

// ================================================================= teacher
function openCreateHomework() {
  const levels = [...new Set(BUILTIN_PUZZLES.map(b => b.level))].filter(l => PUZZLE_LEVELS[l]).sort((a, b) => a - b);
  const own = loadSavedPuzzles();
  openModal(`
    <div class="modal-head"><h3>${ico('flag')} สร้างการบ้าน</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">เลือกโจทย์ แล้วส่ง QR / ลิงก์ให้นักเรียน ทำเสร็จนักเรียนจะได้ QR ผลมาให้ครูสแกนเก็บในสมุดทีม (สูงสุด ${HW_MAX_ITEMS} ข้อ)</p>
    <label class="ai-side-field">ชื่อการบ้าน<input id="hwTitle" class="input" maxlength="60" placeholder="เช่น การบ้านสัปดาห์ที่ 3 ส่งกิน"></label>
    <label class="ai-side-field">โจทย์ในแอป
      <select id="hwLevel" class="select">
        <option value="0">ไม่ใช้</option>
        ${levels.map(l => `<option value="${l}">ระดับ ${l} ${escapeHtml(PUZZLE_LEVELS[l].name)} (${BUILTIN_PUZZLES.filter(b => b.level === l).length} ข้อ)</option>`).join('')}
      </select>
    </label>
    <div class="hw-range"><label>ข้อที่<input id="hwFrom" class="input" type="number" min="1" value="1"></label>
      <label>ถึง<input id="hwTo" class="input" type="number" min="1" value="10"></label></div>
    <label class="quick-check"><input id="hwOwn" type="checkbox"${own.length ? '' : ' disabled'}>
      <span>รวมโจทย์ของครูในเครื่องนี้ (${own.length} ข้อ${own.length > 8 ? ', ใช้ 8 ข้อล่าสุด' : ''})</span></label>
    <p id="hwCount" class="ai-modal-note"></p>
    <div class="modal-actions"><button class="btn close-modal">ยกเลิก</button><button id="hwGo" class="btn btn-live">สร้าง QR การบ้าน</button></div>
  `);
  $('#hwLevel').value = '1';
  const items = () => {
    const lv = Number($('#hwLevel').value);
    const out = [];
    if (lv) {
      const all = BUILTIN_PUZZLES.filter(b => b.level === lv);
      const from = Math.max(1, Number($('#hwFrom').value) || 1), to = Math.min(all.length, Number($('#hwTo').value) || all.length);
      for (let i = from - 1; i < to; i++) out.push({ ref: all[i].id });
    }
    if ($('#hwOwn').checked) for (const p of own.slice(-8)) out.push({ puzzle: p });
    return out.slice(0, HW_MAX_ITEMS);
  };
  const upd = () => { $('#hwCount').textContent = `รวม ${items().length} ข้อ`; };
  ['#hwLevel', '#hwFrom', '#hwTo', '#hwOwn'].forEach(s => { $(s).oninput = upd; $(s).onchange = upd; });
  upd();
  $('#hwGo').onclick = () => {
    const list = items();
    if (!list.length) return toast('ยังไม่ได้เลือกโจทย์', 'err');
    const lv = Number($('#hwLevel').value);
    const title = $('#hwTitle').value.trim() || (lv ? `การบ้าน ระดับ ${lv} ${PUZZLE_LEVELS[lv].name}` : 'การบ้านจากครู');
    const id = newHomeworkId();
    const code = encodeHomework({ id, title, items: list });
    save(BOOK_KEY, addHomework(loadBook(), { id, title, n: list.length, at: new Date().toISOString() }));
    openShareHomework(title, `${location.origin}/?hw=${code}`, list.length);
  };
}

function openShareHomework(title, link, n) {
  openModal(`
    <div class="modal-head"><h3>${ico('invite')} ${escapeHtml(title)}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">${n} ข้อ ให้นักเรียนสแกน QR หรือส่งลิงก์ทาง LINE ทำเสร็จแล้วนักเรียนจะได้ QR ผลมาให้ครูสแกน (เมนู การบ้าน → สแกนผลจากนักเรียน)</p>
    <div id="hwQrWrap" style="display:grid;place-items:center;padding:8px;background:#fff;border-radius:12px;width:fit-content;margin:0 auto;">
      <canvas id="hwQrC" width="240" height="240"></canvas></div>
    <small id="hwQrNote" class="pz-empty hidden">การบ้านยาวเกินกว่าจะใส่ใน QR ได้ ส่งเป็นลิงก์แทน หรือลดจำนวนโจทย์ของครู</small>
    <input class="input" readonly value="${escapeHtml(link)}">
    <div class="modal-actions"><button id="hwCopy" class="btn btn-primary">คัดลอกลิงก์</button></div>
  `);
  try { renderQrToCanvas($('#hwQrC'), link, 240); } catch (_) { $('#hwQrWrap').classList.add('hidden'); $('#hwQrNote').classList.remove('hidden'); }
  $('#hwCopy').onclick = () => { navigator.clipboard?.writeText(link); toast('คัดลอกลิงก์การบ้านแล้ว', 'ok'); };
}

function openPasteModal() {
  openModal(`
    <div class="modal-head"><h3>วางรหัสผลการบ้าน</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">วางลิงก์หรือรหัสผลที่นักเรียนส่งมาใน LINE ได้หลายอันพร้อมกัน (บรรทัดละอัน)</p>
    <textarea id="hwPasteIn" class="textarea" rows="6"></textarea>
    <div class="modal-actions"><button id="hwPasteGo" class="btn btn-live">เพิ่มลงสมุดทีม</button></div>
  `);
  $('#hwPasteGo').onclick = () => {
    const parts = $('#hwPasteIn').value.split(/[\s]+/).map(resultCodeFromText).filter(Boolean);
    if (!parts.length) return toast('ไม่พบรหัสผลการบ้าน', 'err');
    let ok = 0, last = null;
    for (const c of parts) { const r = receiveResult(c, { quiet: true }); if (r) { ok++; last = r; } }
    toast(ok ? `เพิ่มผล ${ok} คนลงสมุดทีมแล้ว` : 'รหัสผลไม่ถูกต้อง', ok ? 'ok' : 'err');
    if (last) openReport(last.hwId);
  };
}

// A result code (scanned, pasted or opened as /?hwr=...) → the team book on this device.
export function receiveResult(code, { quiet = false } = {}) {
  let res;
  try { res = decodeResult(code); } catch (err) { if (!quiet) toast(err.message, 'err'); return null; }
  const { book, replaced } = addResult(loadBook(), res);
  if (!save(BOOK_KEY, book)) return null;
  if (!quiet) {
    const sc = scoreOf(res.marks);
    toast(`${replaced ? 'อัปเดต' : 'บันทึก'}ผลของ ${res.name}: ทำได้ ${sc.solved}/${sc.n} ข้อ`, 'ok');
    openReport(res.hwId);
  }
  return res;
}

function fmtSecs(s) { return s >= 60 ? `${Math.floor(s / 60)} น. ${s % 60} วิ.` : `${s} วิ.`; }

function openReport(hwId) {
  const book = loadBook();
  const hw = book.homeworks[hwId] || { title: hwId, n: 0 };
  const { rows, items } = homeworkReport(book, hwId);
  const hard = items.filter(x => rows.length && x.notClean / rows.length >= 0.5).map(x => x.item);
  openModal(`
    <div class="modal-head"><h3>${ico('users')} ${escapeHtml(hw.title)}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ส่งผลแล้ว ${rows.length} คน • ✓ ถูกตั้งแต่ครั้งแรก △ ทำได้หลังพลาด/ใช้คำใบ้ ✗ ดูเฉลยหรือยังไม่ได้ทำ
      ${hard.length ? `<br><b>ข้อที่ควรสอนซ้ำในห้อง: ${hard.join(', ')}</b> (ครึ่งหนึ่งขึ้นไปไม่ถูกตั้งแต่ครั้งแรก)` : ''}</p>
    ${rows.length ? `<div class="hw-table-wrap"><table class="ext-table hw-table">
      <thead><tr><th>ชื่อ</th><th>ได้</th>${items.map(x => `<th>${x.item}</th>`).join('')}<th>เวลา</th><th>ฝึกต่อเนื่อง</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${escapeHtml(r.name)}</td><td><b>${r.score.solved}/${r.score.n}</b></td>
        ${items.map((_, k) => `<td class="hw-c m${r.marks[k] ?? 0}">${MARK_ICON[r.marks[k] ?? 0]}</td>`).join('')}
        <td>${fmtSecs(r.secs)}</td><td>${r.streak ? r.streak + ' วัน' : '-'}</td></tr>`).join('')}
        <tr class="hw-foot"><td>พลาด (คน)</td><td></td>${items.map(x => `<td>${x.notClean}</td>`).join('')}<td></td><td></td></tr>
      </tbody></table></div>` : '<p class="pz-empty">ยังไม่มีนักเรียนส่งผล</p>'}
    <div class="modal-actions">
      <button id="hwRepBack" class="btn">กลับ</button>
      ${rows.length ? '<button id="hwRepCsv" class="btn">⇩ ดาวน์โหลด CSV (เปิดใน Excel/Sheets)</button>' : ''}
    </div>
  `);
  $('#hwRepBack').onclick = openHomeworkHub;
  if ($('#hwRepCsv')) $('#hwRepCsv').onclick = () => {
    const head = ['ชื่อ', 'ทำได้', 'ถูกตั้งแต่ครั้งแรก', ...items.map(x => 'ข้อ ' + x.item), 'เวลา (วินาที)', 'ฝึกต่อเนื่อง (วัน)', 'ส่งเมื่อ'];
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [head, ...rows.map(r => [r.name, r.score.solved, r.score.clean, ...items.map((_, k) => MARK_ICON[r.marks[k] ?? 0]), r.secs, r.streak, r.at])]
      .map(row => row.map(esc).join(','));
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `homework_${hwId}.csv`;
    a.click();
  };
}
