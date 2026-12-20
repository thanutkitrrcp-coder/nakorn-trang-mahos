// ============================================================================
// NAKORN TRANG MAHOS — Club athlete records, screens (v5.18, Phase 3)
// Student: link this device once with the PIN from the teacher; the training record then goes to
//   the club by itself (only what changed). The student cannot read anything back from the club.
// Teacher: sign in with the club password, add athletes (profile + parent consent), hand out PINs,
//   and read each athlete's training record. Records are never kept on the teacher's device.
// Everything shown here may come from a student's device: always escapeHtml.
// ============================================================================
import { $, $$, toast, escapeHtml, openModal, closeModal, ico } from './state.js';
import { buildDelta, PIN_LENGTH, SYNC_MAX_BYTES, PROFILE_LIMITS } from './club.js';
import { PUZZLE_LEVELS } from './puzzles-builtin.js';
import { openGameRecord } from './journal-ui.js';

const DEVICE_KEY = 'ntmto_club_device';   // { token, nickname, at, lastSync }
const SENT_KEY = 'ntmto_club_sent';       // what the club already has (see club.js buildDelta)
const TEACHER_KEY = 'ntmto_club_teacher'; // teacher session token on the teacher's device
const REP_SEEN_KEY = 'ntmto_reports_seen'; // v5.19: newest report number the teacher has opened
const SYNC_EVERY_MS = 2 * 60 * 1000;
const BATCH = 40;                         // records per request for long lists

const RESULT_NAME = { W: 'ชนะ', D: 'เสมอ', L: 'แพ้' };

function loadJson(key, fb) { try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v ?? fb; } catch (_) { return fb; } }
function saveJson(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {} }
export function clubDevice() { const d = loadJson(DEVICE_KEY, null); return d && d.token ? d : null; }

async function api(method, path, { body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try {
    res = await fetch('/api/club' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  } catch (_) {
    return { ok: false, offline: true, message: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่' };
  }
  let data = {};
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, ...data, ok: !!data.ok && res.ok };
}

function fmtDate(iso, withTime = true) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('th-TH', withTime ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', year: '2-digit' });
  } catch (_) { return String(iso).slice(0, 16); }
}
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ================================================================= student: sync
let syncing = null;
let lastTry = 0;

// Sends what changed since the last sync. Quiet unless `loud`.
export async function clubSync({ loud = false } = {}) {
  const dev = clubDevice();
  if (!dev) return false;
  if (syncing) return syncing;
  syncing = (async () => {
    lastTry = Date.now();
    const sent = loadJson(SENT_KEY, {});
    const { data, next, count } = buildDelta((k) => localStorage.getItem(k), sent);
    if (!count) {
      saveJson(SENT_KEY, next);
      if (loud) toast('ข้อมูลการฝึกส่งถึงครูครบแล้ว', 'ok');
      return true;
    }
    // split long lists so one request stays small on school Wi-Fi
    const batches = [];
    let cur = {};
    let size = 0;
    const push = () => { if (Object.keys(cur).length) batches.push(cur); cur = {}; size = 0; };
    for (const [key, v] of Object.entries(data)) {
      const parts = Array.isArray(v) && v.length > BATCH ? Array.from({ length: Math.ceil(v.length / BATCH) }, (_, i) => v.slice(i * BATCH, i * BATCH + BATCH)) : [v];
      for (const part of parts) {
        const n = JSON.stringify(part).length;
        if (n > SYNC_MAX_BYTES) continue; // one record too big to send: skip it
        if (size + n > SYNC_MAX_BYTES * 0.8) push();
        cur[key] = Array.isArray(part) && Array.isArray(cur[key]) ? cur[key].concat(part) : part;
        size += n;
        if (Array.isArray(part)) push();
      }
    }
    push();
    for (const b of batches) {
      const r = await api('POST', '/sync', { token: dev.token, body: { data: b } });
      if (!r.ok) {
        if (r.unlinked) {
          localStorage.removeItem(DEVICE_KEY);
          localStorage.removeItem(SENT_KEY);
          renderLinkButton();
          toast('เครื่องนี้ถูกยกเลิกการเชื่อมกับชมรมแล้ว (ครูออก PIN ใหม่) ขอ PIN ใหม่จากครู', 'err');
        } else if (loud) toast(r.message || 'ส่งข้อมูลไม่สำเร็จ', 'err');
        return false;
      }
      if (r.nickname) dev.nickname = r.nickname;
    }
    dev.lastSync = new Date().toISOString();
    saveJson(DEVICE_KEY, dev);
    saveJson(SENT_KEY, next);
    renderLinkButton();
    if (loud) toast(`ส่งข้อมูลการฝึกให้ครูแล้ว (${count} รายการ)`, 'ok');
    return true;
  })();
  try { return await syncing; } finally { syncing = null; }
}

export function startClubAutoSync() {
  renderLinkButton();
  if (!clubDevice()) return;
  setTimeout(() => clubSync(), 4000);
  setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine !== false) clubSync(); }, SYNC_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && Date.now() - lastTry > 20000) clubSync();
  });
}

function renderLinkButton() {
  const b = $('#hubClubLinkBtn');
  if (!b) return;
  const dev = clubDevice();
  b.textContent = dev ? `🔗 ชมรม: ${dev.nickname || 'เชื่อมแล้ว'}` : '🔗 เชื่อมกับชมรม (PIN)';
}

// ================================================================= student: link screen
export function openClubLink() {
  const dev = clubDevice();
  if (dev) {
    openModal(`
      <div class="modal-head"><h3>${ico('users')} เชื่อมกับชมรมแล้ว</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
      <p class="ai-modal-note">เครื่องนี้ส่งผลการฝึกให้ครูในชื่อ <b>${escapeHtml(dev.nickname || '')}</b> อัตโนมัติ
        (เกมในสมุดเกม ผลตรวจเกม โจทย์ที่ฝึก ชุดฝึกวันนี้ และการบ้าน) ครูเท่านั้นที่เปิดดูได้</p>
      <p class="ai-modal-note">ส่งล่าสุด: ${escapeHtml(fmtDate(dev.lastSync))}</p>
      <div class="modal-actions">
        <button id="clubUnlink" class="btn btn-danger">เลิกเชื่อมเครื่องนี้</button>
        <button id="clubSyncNow" class="btn btn-live">ส่งตอนนี้</button>
      </div>`);
    $('#clubSyncNow').onclick = async () => { $('#clubSyncNow').disabled = true; await clubSync({ loud: true }); openClubLink(); };
    $('#clubUnlink').onclick = async () => {
      const btn = $('#clubUnlink');
      if (!btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = 'กดอีกครั้งเพื่อยืนยัน'; return; }
      await api('POST', '/unlink', { token: dev.token });
      localStorage.removeItem(DEVICE_KEY);
      localStorage.removeItem(SENT_KEY);
      renderLinkButton();
      closeModal();
      toast('เลิกเชื่อมแล้ว ข้อมูลในเครื่องนี้ยังอยู่ครบ', 'ok');
    };
    return;
  }
  openModal(`
    <div class="modal-head"><h3>${ico('users')} เชื่อมกับชมรม</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ใส่ PIN ${PIN_LENGTH} หลักที่ครูให้ แล้วผลการฝึกบนเครื่องนี้ (เกม ผลตรวจเกม โจทย์ การบ้าน) จะส่งให้ครูอัตโนมัติ
      เพื่อให้ครูดูพัฒนาการและช่วยวางแผนการฝึก ครูเท่านั้นที่เปิดดูได้ คนอื่นและตัวนักเรียนเองดูข้อมูลบนเซิร์ฟเวอร์ไม่ได้</p>
    <input id="clubPin" class="input room-code-in" inputmode="numeric" autocomplete="one-time-code" maxlength="${PIN_LENGTH}" placeholder="PIN ${PIN_LENGTH} หลัก">
    <div class="modal-actions"><button class="btn close-modal">ยกเลิก</button><button id="clubLinkGo" class="btn btn-live">เชื่อม</button></div>`);
  $('#clubPin').focus();
  const go = async () => {
    const pin = $('#clubPin').value.replace(/\D/g, '');
    if (pin.length !== PIN_LENGTH) return toast(`PIN ต้องมี ${PIN_LENGTH} หลัก`, 'err');
    $('#clubLinkGo').disabled = true;
    const r = await api('POST', '/link', { body: { pin } });
    $('#clubLinkGo').disabled = false;
    if (!r.ok) return toast(r.message || 'เชื่อมไม่สำเร็จ', 'err');
    saveJson(DEVICE_KEY, { token: r.token, nickname: r.nickname, at: new Date().toISOString(), lastSync: '' });
    localStorage.removeItem(SENT_KEY);
    renderLinkButton();
    closeModal();
    toast(`เชื่อมแล้ว สวัสดี ${r.nickname}`, 'ok');
    clubSync({ loud: true });
    startClubAutoSyncOnce();
  };
  $('#clubLinkGo').onclick = go;
  $('#clubPin').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}
let autoStarted = false;
function startClubAutoSyncOnce() { if (!autoStarted) { autoStarted = true; startClubAutoSync(); } }
export function initClub() { autoStarted = true; startClubAutoSync(); }

// ================================================================= teacher
const tToken = () => localStorage.getItem(TEACHER_KEY) || '';
let hasRecovery = true;
async function tApi(method, path, body) {
  const r = await api(method, path, { body, token: tToken() });
  if (r.signedOut) { localStorage.removeItem(TEACHER_KEY); toast('หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่', 'err'); openClubTeacher(); }
  return r;
}

export async function openClubTeacher() {
  openModal(`<div class="modal-head"><h3>${ico('users')} นักกีฬาของชมรม</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div><p class="ai-modal-note">กำลังโหลด…</p>`);
  const st = await api('GET', '/status', { token: tToken() });
  if (!st.ok) return openModal(`<div class="modal-head"><h3>${ico('users')} นักกีฬาของชมรม</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div><p class="ai-modal-note">${escapeHtml(st.message || 'โหลดไม่สำเร็จ')}</p>`);
  hasRecovery = !!st.hasRecovery;
  if (st.teacher) return openRoster();
  if (!st.ready) return openSetup(false);
  openLogin();
}

function openLogin() {
  openModal(`
    <div class="modal-head"><h3>${ico('users')} เข้าสู่ระบบครู</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ข้อมูลนักกีฬาเปิดได้เฉพาะครูผู้ดูแลชมรมเท่านั้น</p>
    <form id="clubLoginForm" autocomplete="on">
      <input type="text" name="username" value="ครูชมรม" autocomplete="username" hidden>
      <input id="clubPw" class="input" type="password" autocomplete="current-password" placeholder="รหัสผ่านครู">
      <div class="modal-actions"><button type="button" id="clubForgot" class="btn btn-sm">ลืมรหัสผ่าน</button><button class="btn btn-live">เข้าสู่ระบบ</button></div>
    </form>`);
  $('#clubPw').focus();
  $('#clubLoginForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await api('POST', '/login', { body: { password: $('#clubPw').value } });
    if (!r.ok) return toast(r.message || 'เข้าสู่ระบบไม่สำเร็จ', 'err');
    localStorage.setItem(TEACHER_KEY, r.token);
    openRoster();
  };
  $('#clubForgot').onclick = () => openSetup(true);
}

function openSetup(reset) {
  openModal(`
    <div class="modal-head"><h3>${ico('users')} ${reset ? 'ตั้งรหัสผ่านครูใหม่' : 'ตั้งรหัสผ่านครูครั้งแรก'}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">${reset
      ? 'ใส่ <b>รหัสกู้คืน</b> ที่ได้ตอนตั้งรหัสผ่าน (24 ตัว) แล้วตั้งรหัสผ่านใหม่ เครื่องอื่นที่เข้าสู่ระบบไว้จะถูกออกจากระบบทั้งหมด (ถ้ายังไม่เคยได้รหัสกู้คืน ใช้รหัสตั้งค่าชมรมที่ยังไม่เคยใช้แทน)'
      : 'ใส่ <b>รหัสตั้งค่าชมรม</b> (24 ตัว ที่ได้จากผู้พัฒนา) แล้วตั้งรหัสผ่านของครู รหัสตั้งค่าใช้ได้ครั้งเดียว หลังจากนั้นระบบจะให้รหัสกู้คืนของครูเอง'}</p>
    <form id="clubSetupForm" autocomplete="on">
      <input type="text" name="username" value="ครูชมรม" autocomplete="username" hidden>
      <label class="ai-side-field">${reset ? 'รหัสกู้คืน' : 'รหัสตั้งค่าชมรม'}<input id="clubCode" class="input" autocapitalize="characters" spellcheck="false" autocomplete="off" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"></label>
      <label class="ai-side-field">รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)<input id="clubPw1" class="input" type="password" autocomplete="new-password"></label>
      <label class="ai-side-field">พิมพ์รหัสผ่านอีกครั้ง<input id="clubPw2" class="input" type="password" autocomplete="new-password"></label>
      <div class="modal-actions"><button class="btn btn-live">บันทึกรหัสผ่าน</button></div>
    </form>`);
  $('#clubSetupForm').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#clubPw1').value !== $('#clubPw2').value) return toast('รหัสผ่านสองช่องไม่ตรงกัน', 'err');
    const r = await api('POST', '/setup', { body: { code: $('#clubCode').value, password: $('#clubPw1').value } });
    if (!r.ok) return toast(r.message || 'ตั้งรหัสผ่านไม่สำเร็จ', 'err');
    localStorage.setItem(TEACHER_KEY, r.token);
    toast('ตั้งรหัสผ่านแล้ว', 'ok');
    showRecoveryCode(r.recoveryCode);
  };
}

// The recovery code is made by the server and shown here only, once. It never goes through chat.
function showRecoveryCode(code) {
  hasRecovery = true;
  openModal(`
    <div class="modal-head"><h3>🔑 รหัสกู้คืนของครู</h3></div>
    <p class="ai-modal-note">ใช้รหัสนี้ตั้งรหัสผ่านใหม่เมื่อลืมรหัสผ่าน <b>แสดงครั้งเดียว</b> ระบบเก็บไว้แบบเข้ารหัส ผู้พัฒนาก็ดูไม่ได้
      จดลงกระดาษเก็บในที่ปลอดภัย หรือบันทึกในโปรแกรมจัดการรหัสผ่าน อย่าส่งทาง LINE หรือเก็บในรูปภาพ
      ถ้าใช้รหัสนี้แล้ว ระบบจะออกรหัสใหม่ให้แทน</p>
    <div class="club-pin club-code">${escapeHtml(code)}</div>
    <label class="quick-check"><input id="rcSaved" type="checkbox"><span>ฉันจดรหัสกู้คืนเก็บไว้แล้ว</span></label>
    <div class="modal-actions"><button id="rcCopy" class="btn">คัดลอก</button><button id="rcDone" class="btn btn-live" disabled>ไปที่รายชื่อนักกีฬา</button></div>`);
  $('#rcCopy').onclick = () => { navigator.clipboard?.writeText(code); toast('คัดลอกแล้ว วางในโปรแกรมจัดการรหัสผ่าน', 'ok'); };
  $('#rcSaved').onchange = () => { $('#rcDone').disabled = !$('#rcSaved').checked; };
  $('#rcDone').onclick = openRoster;
}

function openNewRecovery() {
  openModal(`
    <div class="modal-head"><h3>🔑 ออกรหัสกู้คืนใหม่</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">รหัสกู้คืนเดิม (ถ้ามี) จะใช้ไม่ได้อีก ใส่รหัสผ่านครูเพื่อยืนยัน</p>
    <form id="rcForm" autocomplete="on">
      <input type="text" name="username" value="ครูชมรม" autocomplete="username" hidden>
      <input id="rcPw" class="input" type="password" autocomplete="current-password" placeholder="รหัสผ่านครู">
      <div class="modal-actions"><button type="button" id="rcBack" class="btn">ย้อนกลับ</button><button class="btn btn-live">ออกรหัสใหม่</button></div>
    </form>`);
  $('#rcBack').onclick = openRoster;
  $('#rcForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await tApi('POST', '/recovery', { password: $('#rcPw').value });
    if (!r.ok) return toast(r.message || 'ไม่สำเร็จ', 'err');
    showRecoveryCode(r.recoveryCode);
  };
}

// ---------------------------------------------------------------- roster
async function openRoster() {
  const [r, rep] = await Promise.all([tApi('GET', '/athletes?today=' + today()), api('GET', '/reports', { token: tToken() })]);
  if (!r.ok) { if (!r.signedOut) toast(r.message || 'โหลดรายชื่อไม่สำเร็จ', 'err'); return; }
  const seenSeq = Number(localStorage.getItem(REP_SEEN_KEY) || 0);
  const newReps = rep.ok ? (rep.reports || []).filter(x => x.seq > seenSeq).length : 0;
  const list = r.athletes || [];
  const need = list.filter(a => !a.consent).length;
  openModal(`
    <div class="modal-head"><h3>${ico('users')} นักกีฬาของชมรม (${list.length})</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ข้อมูลอยู่บนเซิร์ฟเวอร์ของชมรม เปิดดูได้เฉพาะเมื่อเข้าสู่ระบบครู ไม่ถูกเก็บไว้ในเครื่องนี้
      นักกีฬาใส่ PIN ที่เมนู 🔗 เชื่อมกับชมรม แล้วผลการฝึกจะส่งมาเอง${hasRecovery ? '' : '<br><b>ยังไม่มีรหัสกู้คืน กด 🔑 รหัสกู้คืนใหม่ เพื่อใช้ตอนลืมรหัสผ่าน</b>'}${need ? `<br><b>${need} คนยังไม่มีใบยินยอมผู้ปกครอง จึงยังเชื่อมไม่ได้</b>` : ''}</p>
    <div class="pz-tools">
      <button id="clubAdd" class="btn btn-sm btn-live">+ เพิ่มนักกีฬา</button>
      <button id="clubReports" class="btn btn-sm${newReps ? ' btn-danger' : ''}">⚠ รายงานปัญหา${newReps ? ` (ใหม่ ${newReps})` : ''}</button>
      <button id="clubConsentForm" class="btn btn-sm">🖨 ใบยินยอมผู้ปกครอง</button>
      <button id="clubExport" class="btn btn-sm">⬇ ดาวน์โหลดข้อมูลทั้งหมด</button>
      <button id="clubPwChange" class="btn btn-sm">เปลี่ยนรหัสผ่าน</button>
      <button id="clubRecovery" class="btn btn-sm${hasRecovery ? '' : ' btn-live'}">🔑 รหัสกู้คืนใหม่</button>
      <button id="clubLogout" class="btn btn-sm">ออกจากระบบ</button>
    </div>
    <div class="ext-games club-list">
      ${list.length ? list.map(a => {
        const s = a.summary || {};
        const bits = [
          a.classroom ? escapeHtml(a.classroom) : '',
          `${s.games || 0} เกม`,
          s.aiTop ? `ชนะคอมฯ ถึงระดับ ${s.aiTop}` : '',
          s.puzzlesTried ? `โจทย์ ${s.puzzlesTried} ข้อ ถูก ${s.puzzleRate ?? '-'}%` : '',
          s.accuracy != null ? `แม่นยำ ${s.accuracy}%` : '',
          s.streak ? `ฝึกต่อเนื่อง ${s.streak} วัน` : '',
          `ฝึก ${s.active14 || 0}/14 วัน`
        ].filter(Boolean).join(' • ');
        return `<div class="ext-game">
          <span class="ext-badge ${a.consent ? (a.devices ? 'res-W' : 'res-N') : 'res-L'}">${a.consent ? (a.devices ? 'เชื่อม' : 'รอ PIN') : 'รอยินยอม'}</span>
          <span class="ext-game-meta"><b>${escapeHtml(a.nickname)}${a.fullName ? ` <small>(${escapeHtml(a.fullName)})</small>` : ''}</b>
            <small>${bits}</small><small>ส่งข้อมูลล่าสุด ${escapeHtml(fmtDate(a.lastSync))}</small></span>
          <span class="ext-game-btns"><button class="btn btn-sm btn-coach" data-ath="${escapeHtml(a.id)}">เปิด</button></span>
        </div>`;
      }).join('') : '<p class="pz-empty">ยังไม่มีนักกีฬา กด + เพิ่มนักกีฬา แล้วบันทึกใบยินยอมผู้ปกครอง จะได้ PIN ให้นักกีฬา</p>'}
    </div>`);
  $$('[data-ath]').forEach(b => { b.onclick = () => openAthlete(b.dataset.ath); });
  $('#clubAdd').onclick = () => openProfileForm(null);
  $('#clubReports').onclick = openReports;
  $('#clubConsentForm').onclick = printConsentForm;
  $('#clubExport').onclick = exportAll;
  $('#clubPwChange').onclick = openPasswordChange;
  $('#clubRecovery').onclick = openNewRecovery;
  $('#clubLogout').onclick = async () => { await tApi('POST', '/logout'); localStorage.removeItem(TEACHER_KEY); closeModal(); toast('ออกจากระบบแล้ว', 'ok'); };
}

function profileFields(a) {
  const v = (x) => escapeHtml(x ?? '');
  const c = a?.consent || {};
  return `
    <label class="ai-side-field">ชื่อเล่น *<input id="cfNick" class="input" maxlength="${PROFILE_LIMITS.nickname}" value="${v(a?.nickname)}"></label>
    <label class="ai-side-field">ชื่อ-นามสกุล<input id="cfFull" class="input" maxlength="${PROFILE_LIMITS.fullName}" value="${v(a?.fullName)}"></label>
    <div class="hw-range">
      <label>ชั้น / ห้อง<input id="cfClass" class="input" maxlength="${PROFILE_LIMITS.classroom}" value="${v(a?.classroom)}" placeholder="ป.5/1"></label>
      <label>ปีเกิด (พ.ศ.)<input id="cfYear" class="input" type="number" min="2533" max="2643" value="${v(a?.birthYear)}" placeholder="2558"></label>
    </div>
    <label class="ai-side-field">บันทึกของครู (จุดเด่น จุดที่ต้องฝึก)<textarea id="cfNote" class="textarea" rows="3" maxlength="${PROFILE_LIMITS.note}">${v(a?.note)}</textarea></label>
    <div class="menu-section">ความยินยอมของผู้ปกครอง (ต้องมีก่อนเชื่อมเครื่อง)</div>
    <div class="hw-range">
      <label>ผู้ปกครองที่ลงชื่อ<input id="cfGuard" class="input" maxlength="${PROFILE_LIMITS.guardian}" value="${v(c.guardian)}" placeholder="เช่น นางสมใจ (แม่)"></label>
      <label>วันที่ลงชื่อ<input id="cfDate" class="input" type="date" value="${v(c.date)}"></label>
    </div>
    <label class="ai-side-field">หมายเหตุใบยินยอม<input id="cfCNote" class="input" maxlength="${PROFILE_LIMITS.consentNote}" value="${v(c.note)}" placeholder="เช่น ใบกระดาษเก็บในแฟ้มชมรม"></label>`;
}
function readProfileFields() {
  const guardian = $('#cfGuard').value.trim(), date = $('#cfDate').value;
  return {
    nickname: $('#cfNick').value, fullName: $('#cfFull').value, classroom: $('#cfClass').value,
    birthYear: $('#cfYear').value ? Number($('#cfYear').value) : null, note: $('#cfNote').value,
    consent: guardian && date ? { guardian, date, note: $('#cfCNote').value } : null
  };
}

function openProfileForm(a) {
  openModal(`
    <div class="modal-head"><h3>${a ? 'แก้ไขข้อมูล ' + escapeHtml(a.nickname) : 'เพิ่มนักกีฬา'}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">เก็บเท่าที่ใช้ในการฝึก ไม่ต้องใส่เลขบัตรประชาชน เบอร์โทร หรือที่อยู่</p>
    ${profileFields(a)}
    <div class="modal-actions"><button id="cfBack" class="btn">ย้อนกลับ</button><button id="cfSave" class="btn btn-live">บันทึก</button></div>`);
  $('#cfBack').onclick = () => (a ? openAthlete(a.id) : openRoster());
  $('#cfSave').onclick = async () => {
    const body = readProfileFields();
    if (!body.consent && ($('#cfGuard').value.trim() || $('#cfDate').value)) {
      return toast('ใส่ทั้งชื่อผู้ปกครองและวันที่ลงชื่อ', 'err');
    }
    const r = a ? await tApi('PATCH', '/athletes/' + a.id, body) : await tApi('POST', '/athletes', body);
    if (!r.ok) return toast(r.message || 'บันทึกไม่สำเร็จ', 'err');
    if (r.pin) return showPin(r.athlete, r.pin);
    toast('บันทึกแล้ว', 'ok');
    openAthlete(r.athlete.id);
  };
}

function showPin(a, pin) {
  openModal(`
    <div class="modal-head"><h3>PIN ของ ${escapeHtml(a.nickname)}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">ให้นักกีฬาเปิดแอปบนเครื่องของตัวเอง กด 🔗 เชื่อมกับชมรม แล้วใส่ PIN นี้
      PIN แสดงครั้งเดียว ถ้าลืมให้กด ออก PIN ใหม่ (เครื่องที่เชื่อมด้วย PIN เดิมจะหยุดส่ง)</p>
    <div class="club-pin">${escapeHtml(pin)}</div>
    ${a.consent ? '' : '<p class="ai-modal-note"><b>ยังไม่มีใบยินยอมผู้ปกครอง</b> PIN จะใช้ได้หลังครูบันทึกใบยินยอม</p>'}
    <div class="modal-actions"><button id="pinCopy" class="btn">คัดลอก</button><button id="pinDone" class="btn btn-live">เสร็จ</button></div>`);
  $('#pinCopy').onclick = () => { navigator.clipboard?.writeText(pin); toast('คัดลอก PIN แล้ว', 'ok'); };
  $('#pinDone').onclick = () => openAthlete(a.id);
}

// ---------------------------------------------------------------- one athlete
let shown = null; // { athlete, data } of the athlete on screen (memory only)

async function openAthlete(id) {
  const r = await tApi('GET', '/athletes/' + id + '?today=' + today());
  if (!r.ok) { if (!r.signedOut) toast(r.message || 'โหลดไม่สำเร็จ', 'err'); return; }
  shown = { athlete: r.athlete, data: r.data };
  const a = r.athlete, s = r.summary;
  const wdl = (o) => `${o.W}-${o.D}-${o.L}`;
  const games = (r.data.ntmto_games || []).slice().reverse();
  const lvls = Object.keys(s.games.levels).sort((x, y) => x - y);
  const pzl = Object.keys(s.puzzles.levels).sort((x, y) => x - y);
  openModal(`
    <div class="modal-head"><h3>${escapeHtml(a.nickname)}${a.classroom ? ` <small>${escapeHtml(a.classroom)}</small>` : ''}</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">${a.fullName ? escapeHtml(a.fullName) + ' • ' : ''}${a.birthYear ? 'เกิด ' + escapeHtml(a.birthYear) + ' • ' : ''}
      ${a.consent ? `ยินยอมโดย ${escapeHtml(a.consent.guardian)} (${escapeHtml(a.consent.date)})` : '<b>ยังไม่มีใบยินยอม</b>'}
      • เครื่องที่เชื่อม ${a.devices || 0} • ส่งล่าสุด ${escapeHtml(fmtDate(a.lastSync))}</p>
    ${a.note ? `<p class="club-note">${escapeHtml(a.note)}</p>` : ''}
    <div class="menu-section">ภาพรวม</div>
    <div class="jn-stats">
      <span>ฝึก <b>${s.active14}</b>/14 วันล่าสุด</span>
      <span>ฝึกต่อเนื่อง <b>${s.streak}</b> วัน</span>
      <span>เกม <b>${s.games.all.n}</b> (ชนะ-เสมอ-แพ้ ${wdl(s.games.all)})</span>
      <span>ความแม่นยำเฉลี่ย <b>${s.reviews.avg ?? '-'}</b>${s.reviews.avg != null ? '%' : ''}${s.reviews.recent != null ? ` (5 เกมหลัง ${s.reviews.recent}%)` : ''}</span>
    </div>
    ${lvls.length ? `<div class="jn-levels">${lvls.map(l => `<span class="jn-lv">คอมฯ ระดับ ${escapeHtml(l)}: ${wdl(s.games.levels[l])}</span>`).join('')}</div>` : ''}
    <div class="menu-section">โจทย์</div>
    <div class="jn-stats">
      <span>ฝึกแล้ว <b>${s.puzzles.tried}</b> ข้อ</span>
      <span>ถูกครั้งแรก <b>${s.puzzles.rate ?? '-'}</b>${s.puzzles.rate != null ? '%' : ''}</span>
      <span>จำได้แม่น <b>${s.puzzles.mastered}</b> ข้อ</span>
      <span>ถึงรอบทบทวน ${s.puzzles.due} ข้อ</span>
      <span>โจทย์จากเกมตัวเอง ${s.puzzles.mineTried}/${s.puzzles.mine}</span>
    </div>
    ${pzl.length ? `<div class="jn-levels">${pzl.map(l => {
      const L = s.puzzles.levels[l]; const t = L.ok + L.fail;
      return `<span class="jn-lv">ระดับ ${escapeHtml(l)} ${escapeHtml(PUZZLE_LEVELS[l]?.name || '')}: ${L.tried} ข้อ${t ? `, ถูก ${Math.round(100 * L.ok / t)}%` : ''}</span>`;
    }).join('')}</div>` : ''}
    ${s.homework.length ? `<div class="menu-section">การบ้าน</div><div class="jn-levels">${s.homework.slice(-8).reverse().map(h =>
      `<span class="jn-lv">${escapeHtml(h.title)}: ${h.done}/${h.n}${h.done ? ` (ถูกครั้งแรก ${h.clean})` : ''}</span>`).join('')}</div>` : ''}
    <div class="menu-section">เกมล่าสุด (${games.length})</div>
    <div class="ext-games">
      ${games.length ? games.slice(0, 60).map(g => `<div class="ext-game">
        <span class="ext-badge res-${/^[WDL]$/.test(g.my) ? g.my : 'N'}">${g.my ? RESULT_NAME[g.my] || '-' : (g.result ? 'จบ' : 'ค้าง')}</span>
        <span class="ext-game-meta"><b>${escapeHtml(g.playerA)} พบ ${escapeHtml(g.playerB)}</b>
          <small>${escapeHtml(fmtDate(g.at))} • ${g.kind === 'ai' ? `คอมพิวเตอร์ ระดับ ${escapeHtml(g.level || '-')}` : g.kind === 'room' ? 'ห้องออนไลน์' : 'ฝึกในเครื่อง'} • ${escapeHtml(g.plies)} ตา</small></span>
        <span class="ext-game-btns"><button class="btn btn-sm" data-gopen="${escapeHtml(g.id)}">เปิด</button><button class="btn btn-sm btn-coach" data-grev="${escapeHtml(g.id)}">ตรวจ</button></span>
      </div>`).join('') : '<p class="pz-empty">ยังไม่มีเกมส่งมา</p>'}
    </div>
    <div class="modal-actions club-actions">
      <button id="athBack" class="btn">← รายชื่อ</button>
      <button id="athEdit" class="btn">แก้ไขข้อมูล / ใบยินยอม</button>
      <button id="athPin" class="btn">ออก PIN ใหม่</button>
      <button id="athDel" class="btn btn-danger">ลบนักกีฬาและข้อมูลทั้งหมด</button>
    </div>`);
  const openG = (gid, review) => {
    const g = (shown?.data.ntmto_games || []).find(x => x.id === gid);
    if (g) openGameRecord(g, review);
  };
  $$('[data-gopen]').forEach(b => { b.onclick = () => openG(b.dataset.gopen, false); });
  $$('[data-grev]').forEach(b => { b.onclick = () => openG(b.dataset.grev, true); });
  $('#athBack').onclick = openRoster;
  $('#athEdit').onclick = () => openProfileForm(a);
  $('#athPin').onclick = async () => {
    const btn = $('#athPin');
    if (!btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = 'ยืนยัน: เครื่องเดิมจะหยุดส่ง'; return; }
    const p = await tApi('POST', `/athletes/${a.id}/pin`);
    if (p.ok) showPin(p.athlete, p.pin); else toast(p.message || 'ไม่สำเร็จ', 'err');
  };
  $('#athDel').onclick = async () => {
    const btn = $('#athDel');
    if (!btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = `ยืนยันลบ ${a.nickname} (กู้คืนไม่ได้)`; return; }
    const d = await tApi('DELETE', '/athletes/' + a.id);
    if (!d.ok) return toast(d.message || 'ลบไม่สำเร็จ', 'err');
    shown = null;
    toast('ลบข้อมูลทั้งหมดของนักกีฬาคนนี้แล้ว', 'ok');
    openRoster();
  };
}

// ---------------------------------------------------------------- tools
// ================================================================= v5.19: error reports
// Crashes caught on any phone (report.js) and notes typed with "แจ้งปัญหา" in the ⋮ menu.
// Same message = one row with a count, so a class of 20 phones hitting one bug shows as one line.
const KIND_TH = { error: 'แอปขัดข้อง', rejection: 'แอปขัดข้อง', boot_fail: 'เปิดแอปไม่ขึ้น', ws: 'การเชื่อมต่อ', sw: 'ออฟไลน์/แคช', feedback: 'แจ้งปัญหา', other: 'อื่น ๆ' };
const TOPIC_TH = { stuck: 'กดแล้วค้าง', rules: 'กติกาผิด', connection: 'เน็ต/หลุด', screen: 'หน้าจอแสดงผิด', idea: 'ข้อเสนอแนะ', other: 'อื่น ๆ' };
const ROLE_TH = { host: 'ครูเจ้าของห้อง', coach: 'ผู้ช่วยครู', player: 'ผู้เล่น', observer: 'ผู้ชม', local: 'เล่นในเครื่อง', joining: 'กำลังเข้าห้อง' };
export function deviceLabel(ua = '') {
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : 'อื่น ๆ';
  const br = /Line\//.test(ua) ? 'LINE' : /FBAN|FBAV/.test(ua) ? 'Facebook' : /SamsungBrowser/.test(ua) ? 'Samsung' : /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : '';
  return br ? `${os} • ${br}` : os;
}
export function groupReports(list = []) {
  const groups = new Map();
  for (const r of list) {
    const isNote = r.kind === 'feedback';
    const k = isNote ? 'note:' + r.seq : (r.kind === 'rejection' ? 'error' : r.kind) + '|' + r.msg;
    const g = groups.get(k) || { kind: r.kind, msg: r.msg, topic: r.topic, n: 0, first: r.at, last: r.at, lastSeq: r.seq, versions: new Set(), devices: new Set(), rooms: new Set(), roles: new Set(), sample: r };
    g.n++;
    if (r.at < g.first) g.first = r.at;
    if (r.at > g.last) { g.last = r.at; g.lastSeq = r.seq; }
    if (r.appVersion) g.versions.add(r.appVersion);
    g.devices.add(deviceLabel(r.dev?.ua));
    if (r.room) g.rooms.add(r.room);
    if (r.role && ROLE_TH[r.role]) g.roles.add(ROLE_TH[r.role]);
    groups.set(k, g);
  }
  return [...groups.values()].sort((a, b) => b.lastSeq - a.lastSeq);
}

async function openReports() {
  const r = await tApi('GET', '/reports');
  if (!r.ok) { if (!r.signedOut) toast(r.message || 'โหลดรายงานไม่สำเร็จ', 'err'); return; }
  const list = r.reports || [];
  const seenSeq = Number(localStorage.getItem(REP_SEEN_KEY) || 0);
  localStorage.setItem(REP_SEEN_KEY, String(r.latest || 0));
  const groups = groupReports(list);
  const notes = groups.filter(g => g.kind === 'feedback');
  const errs = groups.filter(g => g.kind !== 'feedback');
  const row = (g) => {
    const isNew = g.lastSeq > seenSeq;
    const label = g.kind === 'feedback' ? (TOPIC_TH[g.topic] || 'แจ้งปัญหา') : (KIND_TH[g.kind] || 'อื่น ๆ');
    const where = [
      g.n > 1 ? `${g.n} ครั้ง` : '',
      [...g.devices].slice(0, 3).join(' / '),
      [...g.roles].slice(0, 2).join(', '),
      g.rooms.size ? 'ห้อง ' + [...g.rooms].slice(0, 3).join(', ') : '',
      g.versions.size ? 'v' + [...g.versions].slice(0, 2).join(', v') : ''
    ].filter(Boolean).join(' • ');
    return `<div class="ext-game">
      <span class="ext-badge ${g.kind === 'feedback' ? 'res-N' : 'res-L'}">${escapeHtml(label)}</span>
      <span class="ext-game-meta"><b>${isNew ? '🆕 ' : ''}${escapeHtml(g.msg)}</b>
        <small>${escapeHtml(where)}</small><small>ล่าสุด ${escapeHtml(fmtDate(g.last))}${g.n > 1 ? ` (ครั้งแรก ${escapeHtml(fmtDate(g.first))})` : ''}</small></span>
    </div>`;
  };
  openModal(`
    <div class="modal-head"><h3>⚠ รายงานปัญหา (${list.length})</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p class="ai-modal-note">รวมสิ่งที่เครื่องของนักกีฬาและครูส่งมาเอง: แอปขัดข้อง เปิดแอปไม่ขึ้น เน็ตหลุด และข้อความจากปุ่ม "แจ้งปัญหา" ในเมนู ⋮
      ไม่มีชื่อหรือรหัสผ่าน เก็บไว้ ${list.length ? `${list.length} รายการล่าสุด (สูงสุด 300)` : 'สูงสุด 300 รายการล่าสุด'}<br>
      ถ้าต้องการให้ช่วยแก้ กด "คัดลอกส่งให้ผู้พัฒนา" แล้ววางในแชต</p>
    <div class="pz-tools">
      <button id="repBack" class="btn btn-sm">← รายชื่อ</button>
      ${list.length ? '<button id="repCopy" class="btn btn-sm btn-live">📋 คัดลอกส่งให้ผู้พัฒนา</button><button id="repClear" class="btn btn-sm btn-danger">ล้างทั้งหมด</button>' : ''}
    </div>
    <div class="ext-games club-list">
      ${list.length ? `
        ${notes.length ? `<h4>ข้อความแจ้งปัญหา (${notes.length})</h4>${notes.map(row).join('')}` : ''}
        ${errs.length ? `<h4>แอปรายงานเอง (${errs.length} เรื่อง)</h4>${errs.map(row).join('')}` : ''}`
        : '<p class="pz-empty">ยังไม่มีรายงาน ดีมาก! ถ้าเด็กเจอปัญหา ให้กด ⋮ แล้ว "แจ้งปัญหา" ข้อความจะมาอยู่ที่นี่</p>'}
    </div>`);
  $('#repBack').onclick = openRoster;
  if (!list.length) return;
  $('#repCopy').onclick = async () => {
    const text = 'รายงานปัญหา หมากฮอสนครตรัง (' + list.length + ' รายการ)\n' + JSON.stringify(list.slice(0, 60).map(({ dev, ...x }) => ({ ...x, device: deviceLabel(dev?.ua), ua: dev?.ua, screen: dev?.screen, net: dev?.net })), null, 1);
    try { await navigator.clipboard.writeText(text); toast('คัดลอกแล้ว นำไปวางในแชตได้เลย', 'ok'); }
    catch (_) { toast('คัดลอกไม่ได้ในเบราว์เซอร์นี้', 'err'); }
  };
  $('#repClear').onclick = async () => {
    const btn = $('#repClear');
    if (!btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = 'กดอีกครั้งเพื่อล้าง'; return; }
    const d = await tApi('DELETE', '/reports');
    if (d.ok) { toast('ล้างรายงานแล้ว', 'ok'); openReports(); }
  };
}

async function exportAll() {
  const r = await tApi('GET', '/export');
  if (!r.ok) return toast(r.message || 'ดาวน์โหลดไม่สำเร็จ', 'err');
  const blob = new Blob([JSON.stringify(r, null, 1)], { type: 'application/json;charset=utf-8' });
  const el = document.createElement('a');
  el.href = URL.createObjectURL(blob);
  el.download = `club_athletes_${today()}.json`;
  el.click();
  setTimeout(() => URL.revokeObjectURL(el.href), 5000);
  toast('ดาวน์โหลดแล้ว ไฟล์นี้มีข้อมูลเด็ก เก็บในที่ปลอดภัย', 'ok');
}

function openPasswordChange() {
  openModal(`
    <div class="modal-head"><h3>เปลี่ยนรหัสผ่านครู</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <form id="pwForm" autocomplete="on">
      <input type="text" name="username" value="ครูชมรม" autocomplete="username" hidden>
      <label class="ai-side-field">รหัสผ่านเดิม<input id="pwOld" class="input" type="password" autocomplete="current-password"></label>
      <label class="ai-side-field">รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)<input id="pwNew" class="input" type="password" autocomplete="new-password"></label>
      <div class="modal-actions"><button type="button" id="pwBack" class="btn">ย้อนกลับ</button><button class="btn btn-live">บันทึก</button></div>
    </form>`);
  $('#pwBack').onclick = openRoster;
  $('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await tApi('POST', '/password', { oldPassword: $('#pwOld').value, password: $('#pwNew').value });
    if (!r.ok) return toast(r.message || 'เปลี่ยนไม่สำเร็จ', 'err');
    localStorage.setItem(TEACHER_KEY, r.token);
    toast('เปลี่ยนรหัสผ่านแล้ว เครื่องอื่นถูกออกจากระบบ', 'ok');
    openRoster();
  };
}

// A printable consent form for parents (Thai PDPA: a child's data needs the parent's consent).
function printConsentForm() {
  const w = window.open('', '_blank');
  if (!w) return toast('เบราว์เซอร์บล็อกหน้าต่างใหม่ อนุญาตป๊อปอัปแล้วลองอีกครั้ง', 'err');
  w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><title>หนังสือให้ความยินยอม</title>
  <style>body{font-family:'Sarabun','TH Sarabun New',sans-serif;font-size:16px;line-height:1.7;max-width:720px;margin:24px auto;padding:0 20px;color:#111}
  h1{font-size:20px;text-align:center}ul{padding-left:22px}.line{display:inline-block;min-width:240px;border-bottom:1px dotted #333}
  .sign{margin-top:28px;display:grid;grid-template-columns:1fr 1fr;gap:24px}@media print{button{display:none}}</style></head><body>
  <h1>หนังสือให้ความยินยอมในการเก็บข้อมูลการฝึกซ้อม<br>ชมรมหมากฮอสนครตรัง</h1>
  <p>ข้าพเจ้า <span class="line"></span> เป็นผู้ปกครองของ <span class="line"></span> ชั้น <span class="line" style="min-width:90px"></span></p>
  <p>ชมรมใช้แอป "นครตรัง หมากฮอส" ในการฝึกซ้อม และขอเก็บข้อมูลต่อไปนี้ <b>เพื่อติดตามและพัฒนาการฝึกซ้อมของนักกีฬาเท่านั้น</b></p>
  <ul>
    <li>ชื่อเล่น ชื่อ-นามสกุล ชั้นเรียน และปีเกิด (ใช้จัดรุ่นการแข่งขัน)</li>
    <li>ผลการฝึกในแอป ได้แก่ บันทึกเกม ผลการตรวจเกม ผลการฝึกโจทย์ ชุดฝึกประจำวัน และการบ้าน</li>
    <li>บันทึกของครูผู้ฝึกสอนเกี่ยวกับจุดเด่นและสิ่งที่ควรฝึกเพิ่ม</li>
  </ul>
  <p>ข้อมูลเก็บบนเซิร์ฟเวอร์ของชมรม <b>ครูผู้ดูแลชมรมเพียงคนเดียวเป็นผู้เปิดดูได้</b> ไม่เปิดเผยหรือส่งต่อให้ผู้อื่น
  ไม่เก็บเลขบัตรประชาชน ที่อยู่ หรือเบอร์โทรศัพท์ของนักเรียน ข้อมูลจะถูกลบเมื่อนักกีฬาออกจากชมรม หรือเมื่อผู้ปกครองขอ</p>
  <p>ผู้ปกครองขอดูข้อมูล ขอแก้ไข หรือขอถอนความยินยอมและให้ลบข้อมูลได้ทุกเมื่อ โดยแจ้งครูผู้ดูแลชมรม</p>
  <p>☐ ยินยอม &nbsp;&nbsp; ☐ ไม่ยินยอม (นักกีฬายังใช้แอปฝึกได้ตามปกติ แต่ผลการฝึกจะอยู่ในเครื่องของนักกีฬาเท่านั้น)</p>
  <div class="sign"><div>ลงชื่อ <span class="line" style="min-width:180px"></span> ผู้ปกครอง<br>วันที่ <span class="line" style="min-width:180px"></span></div>
  <div>ลงชื่อ <span class="line" style="min-width:180px"></span> ครูผู้ดูแลชมรม<br>วันที่ <span class="line" style="min-width:180px"></span></div></div>
  <p><button onclick="print()">พิมพ์</button></p></body></html>`);
  w.document.close();
}
