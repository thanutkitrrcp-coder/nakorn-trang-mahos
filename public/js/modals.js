// ============================================================================
// NAKORN TRANG MAHOS — Modals: Invite/QR, Members/Host Transfer, Rename, TXT
// ============================================================================
import * as Core from '/mahos-core.js';
import {
  app, hooks, $, $$, toast, escapeHtml, openModal, closeModal,
  isHost, isPrivileged, getSeatExportName, syncSavedLocalName,
  applyThemeAndPalette, ico, setMoveHints,
  PALETTE_ORDER, PALETTE_NAMES, activePalette, choosePalette, canChoosePalette, viewState
} from './state.js';
import { renderQrToCanvas } from './qr.js';
import { openMakePuzzleModal, openPuzzleList } from './puzzle-play.js';
import { openExtScoreboard } from './ext-match.js';
import { openReviewModal } from './review-ui.js';
import { openJournal } from './journal-ui.js';
import { openAiSetupModal, positionPlayable } from './ai-play.js';
import { renderBoard } from './board.js';
import { playSound } from './audio.js';
import { wsSend, createOnlineRoom, joinOnlineRoom } from './ws.js';
import { requireName } from './hub.js';

export function openRenameModal({ side = null, targetMemberId = null, currentName = '', title = '✎ แก้ไขชื่อผู้เล่น' } = {}) {
  const defaultVal = (currentName && !currentName.startsWith('ว่าง (')) ? currentName : '';
  openModal(`
    <div class="modal-head"><h3>${escapeHtml(title)}</h3><button class="btn btn-sm close-modal">×</button></div>
    <label style="font-size:12px;">ชื่อที่ต้องการแสดงในห้อง (สูงสุด 40 ตัวอักษร)
      <input id="renameModalInput" class="input" maxlength="40" value="${escapeHtml(defaultVal)}" placeholder="กรอกชื่อผู้เล่น..." style="margin-top:6px;">
    </label>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="renameSaveBtn" class="btn btn-coach">บันทึกชื่อ</button>
    </div>
  `);
  const inp = $('#renameModalInput');
  setTimeout(() => { inp?.focus(); inp?.select(); }, 30);
  const submit = () => {
    const name = (inp?.value || '').trim().slice(0, 40);
    if (!name) return toast('กรุณากรอกชื่อผู้เล่น', 'err');
    closeModal();
    if (!app.room.online) {
      if (side === 'black') app.playerB = name;
      else { app.playerA = name; syncSavedLocalName(name); }
      hooks.renderAll({ skipBoard: true });
      toast(`เปลี่ยนชื่อเป็น "${name}" แล้ว`, 'ok');
      return;
    }
    const payload = { type: 'rename', name };
    if (side) payload.seat = side;
    if (targetMemberId) payload.targetMemberId = targetMemberId;
    wsSend(payload);
    const editingSelf = (!side && (!targetMemberId || targetMemberId === app.room.me?.memberId)) ||
      (side && app.room.seats?.[side]?.memberId === app.room.me?.memberId);
    if (editingSelf) syncSavedLocalName(name);
    toast(`เปลี่ยนชื่อเป็น "${name}" แล้ว`, 'ok');
  };
  $('#renameSaveBtn').onclick = submit;
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') closeModal();
  });
}

export function openMatchCreateModal() {
  openModal(`
    <div class="modal-head"><h3>⚔ สร้างห้องจำลองการแข่งขัน</h3><button class="btn btn-sm close-modal">×</button></div>
    <label style="font-size:12px;">ชื่อผู้สร้างห้อง<input id="mHostName" class="input" value="${escapeHtml($('#hubNameInput')?.value || 'ผู้เล่น A')}" style="margin-top:4px;"></label>
    <label style="font-size:12px;">รูปแบบเวลา (นาฬิกาฝั่งเซิร์ฟเวอร์)
      <select id="mClockPreset" class="select" style="margin-top:4px;">
        <option value="perMove:120:0">2 นาที / ตา</option>
        <option value="perMove:60:0">1 นาที / ตา</option>
        <option value="total:300:3">5 นาที + 3 วินาที/ตา (เวลารวม)</option>
        <option value="total:600:5">10 นาที + 5 วินาที/ตา (เวลารวม)</option>
        <option value="none:0:0">ไม่จับเวลา</option>
      </select>
    </label>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="mCreateGo" class="btn btn-primary">สร้างห้องแข่งขัน</button>
    </div>
  `);
  $('#mCreateGo').onclick = () => {
    const [type, baseSec, incSec] = $('#mClockPreset').value.split(':');
    if ($('#hubNameInput')) $('#hubNameInput').value = $('#mHostName').value.trim() || 'ผู้เล่น A';
    closeModal();
    createOnlineRoom({ mode: 'match', clock: { type, baseSec: Number(baseSec), incSec: Number(incSec) } });
  };
}

export function openInviteModal() {
  const link = `${location.origin}/?room=${encodeURIComponent(app.room.code)}`;
  openModal(`
    <div class="modal-head"><h3>⌁ เชิญสมาชิกเข้าห้อง ${escapeHtml(app.room.code)}</h3><button class="btn btn-sm close-modal">×</button></div>
    <p style="margin:0;font-size:13px;color:var(--text-2);">ส่งลิงก์หรือให้สแกน QR Code ด้านล่างเพื่อเข้าร่วมห้องทันที</p>
    <input class="input" readonly value="${escapeHtml(link)}">
    <div style="display:grid;place-items:center;padding:8px;background:#fff;border-radius:12px;width:fit-content;margin:0 auto;">
      <canvas id="inviteQrCanvas" width="210" height="210"></canvas>
    </div>
    ${isPrivileged() ? `
      <label style="font-size:12px;">ลิงก์ Google Meet ประจำห้อง (ซิงก์ให้ทุกคนกดเข้าได้)
        <div style="display:flex;gap:6px;margin-top:4px;">
          <input id="roomMeetInput" class="input" placeholder="https://meet.google.com/..." value="${escapeHtml(app.room.meetUrl)}">
          <button id="saveRoomMeetBtn" class="btn btn-sm btn-live">บันทึก</button>
        </div>
      </label>
    ` : ''}
    <div class="modal-actions">
      <button id="copyCodeBtn" class="btn">คัดลอกรหัส ${escapeHtml(app.room.code)}</button>
      <button id="copyLinkBtn" class="btn btn-primary">คัดลอกลิงก์เชิญ</button>
    </div>
  `);
  $('#copyCodeBtn').onclick = () => { navigator.clipboard?.writeText(app.room.code); toast('คัดลอกรหัสห้องแล้ว', 'ok'); };
  $('#copyLinkBtn').onclick = () => { navigator.clipboard?.writeText(link); toast('คัดลอกลิงก์เชิญแล้ว', 'ok'); };
  if ($('#saveRoomMeetBtn')) {
    $('#saveRoomMeetBtn').onclick = () => {
      const meet = $('#roomMeetInput').value.trim();
      if (meet && !/^https:\/\//i.test(meet)) return toast('ลิงก์ต้องขึ้นต้นด้วย https://', 'err');
      wsSend({ type: 'seat_action', action: 'set_meet', meetUrl: meet });
      toast('อัปเดตลิงก์ Google Meet ให้ทั้งห้องแล้ว', 'ok');
    };
  }
  try {
    renderQrToCanvas($('#inviteQrCanvas'), link, 210);
  } catch (err) {
    console.error('QR render error:', err);
  }
}

export function openMembersModal() {
  const host = isHost();
  const priv = isPrivileged();
  const myId = app.room.me?.memberId;
  const rows = app.room.participants.map(p => {
    const isMe = p.memberId === myId;
    const canRename = isMe || priv;
    const badge = p.isHost ? '👑 เจ้าของห้อง' : (p.role === 'coach' ? 'ครู' : (p.seat === 'red' ? 'ผู้เล่น A' : p.seat === 'black' ? 'ผู้เล่น B' : 'ผู้ชม'));
    return `<div class="member-row">
      <div>
        <b>${escapeHtml(p.name)}</b>${isMe ? ' <span style="font-size:10px;color:var(--accent-coach);">(คุณ)</span>' : ''} <span style="font-size:11px;color:${p.online ? '#46d493' : 'var(--text-muted)'};">● ${p.online ? 'ออนไลน์' : 'ออฟไลน์'}</span>
        <div style="font-size:11px;color:var(--text-muted);">${badge}</div>
      </div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;">
        ${canRename ? `<button class="btn btn-sm" data-mrename="${escapeHtml(p.memberId)}" data-mname="${escapeHtml(p.name)}">✎ แก้ชื่อ</button>` : ''}
        ${host ? `<button class="btn btn-sm" data-mseat="red" data-mid="${escapeHtml(p.memberId)}">ฝ่าย A</button>
        <button class="btn btn-sm" data-mseat="black" data-mid="${escapeHtml(p.memberId)}">ฝ่าย B</button>
        ${p.isHost ? '' : `<button class="btn btn-sm" data-mrole="coach" data-mid="${escapeHtml(p.memberId)}">Coach</button>
        <button class="btn btn-sm" data-mrole="observer" data-mid="${escapeHtml(p.memberId)}">ผู้ชม</button>
        <button class="btn btn-sm btn-coach" data-mtransfer="${escapeHtml(p.memberId)}" data-mname="${escapeHtml(p.name)}" title="โอนสิทธิ์เจ้าของห้องให้คนนี้">👑 ให้เป็นเจ้าของห้อง</button>
        <button class="btn btn-danger btn-sm" data-mkick="${escapeHtml(p.memberId)}">นำออก</button>`}` : ''}
      </div>
    </div>`;
  }).join('');

  openModal(`
    <div class="modal-head"><h3>👥 สมาชิกในห้อง (${app.room.participants.length} คน)</h3><button class="btn btn-sm close-modal">×</button></div>
    <div style="display:grid;gap:8px;">${rows}</div>
    ${host ? `
      <div class="modal-actions" style="justify-content:space-between;">
        <button id="swapSeatsBtn" class="btn btn-sm">⇅ สลับฝ่าย A / B</button>
        <button id="togglePolicyBtn" class="btn btn-sm">${app.room.joinPolicy === 'observer-only' ? '🔒 รับคนใหม่เป็นผู้ชมเท่านั้น' : '🔓 เปิดเลือกผู้เล่น/ผู้ชม'}</button>
      </div>
    ` : ''}
  `);
  $$('[data-mrename]').forEach(b => b.onclick = () => {
    const mid = b.dataset.mrename;
    openRenameModal({
      targetMemberId: mid,
      currentName: b.dataset.mname || '',
      title: mid === myId ? '✎ แก้ไขชื่อของคุณ' : '✎ แก้ไขชื่อสมาชิก'
    });
  });
  if (host) {
    $$('[data-mseat]').forEach(b => b.onclick = () => { wsSend({ type: 'seat_action', action: 'assign_seat', targetMemberId: b.dataset.mid, seat: b.dataset.mseat }); closeModal(); });
    $$('[data-mrole]').forEach(b => b.onclick = () => { wsSend({ type: 'seat_action', action: 'set_role', targetMemberId: b.dataset.mid, role: b.dataset.mrole }); closeModal(); });
    $$('[data-mkick]').forEach(b => b.onclick = () => { wsSend({ type: 'seat_action', action: 'remove_member', targetMemberId: b.dataset.mkick }); closeModal(); });
    $$('[data-mtransfer]').forEach(b => b.onclick = () => {
      const targetId = b.dataset.mtransfer;
      const targetName = b.dataset.mname || 'สมาชิก';
      openModal(`
        <div class="modal-head"><h3>👑 ยืนยันการโอนเจ้าของห้อง</h3><button class="btn btn-sm close-modal">×</button></div>
        <p style="margin:0;font-size:13px;color:var(--text-2);">ต้องการให้ <b>${escapeHtml(targetName)}</b> เป็นเจ้าของห้องหรือไม่? (คุณยังเป็นครูช่วยสอนต่อได้)</p>
        <div class="modal-actions">
          <button class="btn close-modal">ยกเลิก</button>
          <button id="confirmTransferGo" class="btn btn-coach">ยืนยันโอนสิทธิ์</button>
        </div>
      `);
      $('#confirmTransferGo').onclick = () => {
        wsSend({ type: 'seat_action', action: 'transfer_host', targetMemberId: targetId });
        closeModal();
        toast(`${targetName} เป็นเจ้าของห้องแล้ว`, 'ok');
      };
    });
    $('#swapSeatsBtn').onclick = () => { wsSend({ type: 'seat_action', action: 'swap_seats' }); closeModal(); };
    $('#togglePolicyBtn').onclick = () => {
      wsSend({ type: 'seat_action', action: 'set_policy', policy: app.room.joinPolicy === 'observer-only' ? 'choose' : 'observer-only' });
      closeModal();
    };
  }
}

const MAX_TXT_CHARS = 120 * 1024;

export function loadParsedSession(parsed, rawText = null) {
  const main = parsed.lines.main;
  const lastPtr = main.moves.length - 1;
  const board = lastPtr >= 0 ? main.moves[lastPtr].afterBoard.slice() : main.baseBoard.slice();
  const turn = lastPtr >= 0 ? main.moves[lastPtr].turnAfter : main.baseTurn;
  if (app.room.online && isPrivileged()) {
    // M1/M7: send only the TXT text; the server parses it and checks every move itself.
    const text = rawText != null ? String(rawText) : Core.serializeTxtV2(parsed);
    if (text.length > MAX_TXT_CHARS) {
      toast('ไฟล์ TXT ใหญ่เกินไปสำหรับห้องออนไลน์ (สูงสุดประมาณ 120,000 ตัวอักษร)', 'err');
      return false;
    }
    if (!wsSend({ type: 'load_txt', text })) {
      toast('ยังไม่ได้เชื่อมต่อห้อง กรุณารอสักครู่แล้วลองใหม่', 'err');
      return false;
    }
    return true;
  }
  app.title = parsed.title;
  app.playerA = parsed.playerA;
  app.playerB = parsed.playerB;
  app.goal = parsed.goal;
  app.result = parsed.result || '';
  app.status = parsed.result ? 'finished' : 'playing';
  app.notes = parsed.notes || '';
  app.lines = parsed.lines;
  app.activeLineId = 'main';
  app.pointer = lastPtr;
  app.board = board;
  app.turn = turn;
  app.lastMove = lastPtr >= 0 ? {
    from: main.moves[lastPtr].path[Math.max(0, main.moves[lastPtr].path.length - 2)],
    to: main.moves[lastPtr].path[main.moves[lastPtr].path.length - 1]
  } : null;
  app.annotationSets = parsed.annotationSets || {};
  app.coachMode = { active: false, lineId: 'main', pointer: lastPtr };
  hooks.renderAll();
  return true;
}

export function openTxtModal(initialTab = 'export') {
  const txtContent = Core.serializeTxtV2({
    title: app.title,
    playerA: getSeatExportName('red'),
    playerB: getSeatExportName('black'),
    goal: app.goal,
    result: app.result,
    notes: app.notes,
    lines: app.lines,
    annotationSets: app.annotationSets
  });

  openModal(`
    <div class="modal-head"><h3>▣ บันทึก / แชร์เกม (TXT v2.0)</h3><button class="btn btn-sm close-modal">×</button></div>
    <div class="tab-strip">
      <button id="tabExpBtn" class="btn btn-sm ${initialTab === 'export' ? 'btn-coach' : ''}">ส่งออก / คัดลอก</button>
      <button id="tabImpBtn" class="btn btn-sm ${initialTab === 'import' ? 'btn-coach' : ''}">นำเข้า / วางข้อความ</button>
    </div>
    <div id="paneExport" class="${initialTab === 'export' ? '' : 'hidden'}" style="display:grid;gap:8px;">
      <input id="txtTitleIn" class="input" value="${escapeHtml(app.title)}" placeholder="ชื่อการฝึก">
      <textarea id="txtOutBox" class="textarea" rows="10" readonly style="font-family:monospace;font-size:12px;">${escapeHtml(txtContent)}</textarea>
      <div class="modal-actions">
        <button id="copyTxtBtn" class="btn btn-coach">📋 คัดลอกส่ง LINE</button>
        <button id="dlTxtBtn" class="btn btn-primary">⇩ ดาวน์โหลด .txt</button>
      </div>
    </div>
    <div id="paneImport" class="${initialTab === 'import' ? '' : 'hidden'}" style="display:grid;gap:8px;">
      <p style="margin:0;font-size:12px;color:var(--text-muted);">วางข้อความ TXT v2.0, TXT v1.0 เดิม หรือลำดับตาเดิน (เช่น 1. 25-21 8-12)</p>
      <textarea id="txtInBox" class="textarea" rows="9" placeholder="วางข้อความที่นี่..."></textarea>
      <div class="modal-actions" style="justify-content:space-between;">
        <label class="btn btn-sm">📂 เลือกไฟล์ .txt<input id="txtFileIn" type="file" accept=".txt,text/plain" hidden></label>
        <button id="importGoBtn" class="btn btn-live">▶ เปิดบนกระดาน</button>
      </div>
    </div>
  `);

  const switchT = (t) => {
    $('#paneExport').classList.toggle('hidden', t !== 'export');
    $('#paneImport').classList.toggle('hidden', t !== 'import');
    $('#tabExpBtn').classList.toggle('btn-coach', t === 'export');
    $('#tabImpBtn').classList.toggle('btn-coach', t === 'import');
  };
  $('#tabExpBtn').onclick = () => switchT('export');
  $('#tabImpBtn').onclick = () => switchT('import');
  $('#txtTitleIn').oninput = () => {
    app.title = $('#txtTitleIn').value.trim() || 'การฝึกซ้อมหมากฮอสไทย';
    $('#txtOutBox').value = Core.serializeTxtV2({
      title: app.title,
      playerA: getSeatExportName('red'),
      playerB: getSeatExportName('black'),
      goal: app.goal,
      result: app.result,
      notes: app.notes,
      lines: app.lines,
      annotationSets: app.annotationSets
    });
  };
  $('#copyTxtBtn').onclick = () => { navigator.clipboard?.writeText($('#txtOutBox').value); toast('คัดลอก TXT v2.0 แล้ว พร้อมส่งในแชท', 'ok'); };
  $('#dlTxtBtn').onclick = () => {
    const blob = new Blob(['\uFEFF' + $('#txtOutBox').value], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mahos_${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    toast('ดาวน์โหลดไฟล์ TXT v2.0 แล้ว', 'ok');
  };
  $('#txtFileIn').onchange = async (e) => {
    const file = e.target.files[0];
    if (file) $('#txtInBox').value = await file.text();
  };
  $('#importGoBtn').onclick = () => {
    try {
      const raw = $('#txtInBox').value;
      const parsed = Core.parseTrainingText(raw);
      if (!loadParsedSession(parsed, raw)) return;
      closeModal();
      hooks.enterWorkspace();
      toast(`นำเข้าบันทึกเกม (${parsed.format}) เรียบร้อย`, 'ok');
    } catch (err) {
      toast('นำเข้าไม่สำเร็จ: ' + err.message, 'err');
    }
  };
}

export function openMoreModal() {
  // v5.6.3: plain Thai labels and line icons; on phones Resign / New game live here (with a confirm step)
  const online = app.room.online;
  const priv = isPrivileged();
  const g = hooks.gameControls ? hooks.gameControls() : {};
  const mob = window.innerWidth <= 960;
  const row = (id, icon, label, cls = '') => `<button id="${id}" class="btn menu-row ${cls}">${ico(icon)}<span>${label}</span></button>`;
  openModal(`
    <div class="modal-head"><h3>${ico('more')} เมนู</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <div class="menu-list">
      ${mob && (g.newGameRole || g.decideRole) ? `<div class="menu-section">เกมนี้</div>
        ${g.decideRole ? row('mResign', 'flag', 'ยอมแพ้', 'btn-danger') : ''}
        ${g.newGameRole ? row('mNewGame', 'restart', 'เริ่มเกมใหม่') : ''}` : ''}
      <div class="menu-section">ห้องและไฟล์</div>
      ${online
        ? row('mRenameMe', 'pen', `แก้ชื่อของฉัน (${escapeHtml(app.room.me?.name || '')})`)
        : row('mRenameA', 'pen', `แก้ชื่อผู้เล่น A (${escapeHtml(app.playerA)})`) + row('mRenameB', 'pen', `แก้ชื่อผู้เล่น B (${escapeHtml(app.playerB)})`)}
      ${!online ? row('mGoOnline', 'globe', 'เปิดกระดานนี้เป็นห้องออนไลน์', 'btn-live') : ''}
      ${online ? row('mInvite', 'invite', 'เชิญนักเรียน / QR Code / Google Meet') : ''}
      ${online ? row('mMembers', 'users', `คนในห้อง (${app.room.participants.length})`) : ''}
      ${priv ? row('mSetup', 'setup', 'ตั้งกระดาน / ทำโจทย์ฝึก') : ''}
      ${!online && !app.puzzle?.active && !app.ai?.ext ? row('mAiHere', 'robot', 'เล่นต่อกับคอมพิวเตอร์จากตำแหน่งนี้') : ''}
      ${row('mJournal', 'file', 'สมุดเกมของฉัน / สำรองข้อมูลการฝึก')}
      ${!app.puzzle?.active || online ? row('mReview', 'bulb', 'ตรวจเกมนี้ หาตาที่พลาด (เก็บเป็นโจทย์ได้)') : ''}
      ${!online && !app.puzzle?.active ? row('mMakePuzzle', 'puzzle', 'บันทึกกระดานนี้เป็นโจทย์ / แชร์ QR') : ''}
      ${!online ? row('mPuzzles', 'puzzle', 'ฝึกโจทย์ (Puzzle Drill)') : ''}
      ${!online ? row('mExt', 'robot', 'ทดสอบกับ AI ภายนอก / ตารางคะแนน') : ''}
      ${row('mTxt', 'file', 'ไฟล์เกม: บันทึก / ส่งออก / นำเข้า (TXT)')}
      ${app.pwaPrompt ? row('mPwaInstall', 'down', 'ติดตั้งแอปลงหน้าจอโฮม') : ''}
      <div class="menu-section">การแสดงผล</div>
      ${app.mode !== 'match' ? row('mHints', 'hints', `จุดช่วยเดิน: ${app.moveHints ? 'เปิดอยู่' : 'ปิดอยู่'}`) : ''}
      ${row('mFocus', 'smooth', `โหมดลื่นไหล (ลดเอฟเฟกต์): ${app.matchFocus ? 'เปิด' : 'ปิด'}`)}
      ${row('mTheme', app.theme === 'daylight' ? 'moon' : 'sun', app.theme === 'daylight' ? 'เปลี่ยนเป็นสีมืด' : 'เปลี่ยนเป็นสีสว่าง')}
      <label class="menu-field">${ico('sound')} ความดังเสียง <span id="mVolumeVal">${Math.round(app.volume * 100)}%</span>${app.soundOn ? '' : ' (ปิดเสียงอยู่)'}
        <input id="mVolume" type="range" min="0" max="100" step="5" value="${Math.round(app.volume * 100)}" style="width:100%;margin-top:4px;accent-color:#38e8ff;">
      </label>
      <label class="menu-field">${ico('palette')} สีตัวหมาก${app.room.online ? (canChoosePalette() ? ' (เปลี่ยนให้ทั้งห้อง)' : ' (ครูเป็นผู้เลือก)') : ''}
        <select id="mPalette" class="select" style="margin-top:4px;"${canChoosePalette() ? '' : ' disabled'}>
          ${PALETTE_ORDER.map(id => `<option value="${id}">${PALETTE_NAMES[id]}</option>`).join('')}
        </select>
      </label>
      <div class="menu-section">ช่วยปรับปรุงแอป</div>
      ${row('mFeedback', 'feedback', 'แจ้งปัญหา / ข้อเสนอแนะ')}
      <div class="menu-version">เวอร์ชัน ${escapeHtml(Core.APP_VERSION)}</div>
    </div>
  `);
  $('#mFeedback').onclick = () => { closeModal(); openFeedbackModal(); };
  $('#mPalette').value = activePalette();
  $('#mVolume').oninput = () => { app.volume = Number($('#mVolume').value) / 100; $('#mVolumeVal').textContent = $('#mVolume').value + '%'; };
  $('#mVolume').onchange = () => { localStorage.setItem('ntmto_volume', String(app.volume)); playSound('move'); };
  $('#mPalette').onchange = () => {
    if (!choosePalette($('#mPalette').value)) $('#mPalette').value = activePalette();
    else if (app.room.online) toast('เปลี่ยนสีตัวหมากให้ทั้งห้องแล้ว', 'ok');
  };
  if ($('#mResign')) { $('#mResign').disabled = !g.resignNow; $('#mResign').onclick = () => { closeModal(); confirmResign(); }; }
  if ($('#mNewGame')) { $('#mNewGame').disabled = !g.newGameNow; $('#mNewGame').onclick = () => { closeModal(); confirmNewGame(); }; }
  if ($('#mRenameMe')) $('#mRenameMe').onclick = () => openRenameModal({ targetMemberId: app.room.me?.memberId, currentName: app.room.me?.name || '', title: '✎ แก้ไขชื่อของคุณ' });
  if ($('#mRenameA')) $('#mRenameA').onclick = () => openRenameModal({ side: 'red', currentName: app.playerA, title: '✎ แก้ไขชื่อผู้เล่นฝ่าย A' });
  if ($('#mRenameB')) $('#mRenameB').onclick = () => openRenameModal({ side: 'black', currentName: app.playerB, title: '✎ แก้ไขชื่อผู้เล่นฝ่าย B' });
  if ($('#mPwaInstall')) $('#mPwaInstall').onclick = () => { closeModal(); hooks.triggerPwaInstall(); };
  if ($('#mGoOnline')) $('#mGoOnline').onclick = () => { closeModal(); createOnlineRoom({ mode: 'practice', fromCurrentBoard: true }); };
  if ($('#mInvite')) $('#mInvite').onclick = () => { closeModal(); openInviteModal(); };
  if ($('#mMembers')) $('#mMembers').onclick = () => { closeModal(); openMembersModal(); };
  if ($('#mSetup')) $('#mSetup').onclick = () => { closeModal(); hooks.toggleSetupMode(); };
  $('#mTxt').onclick = () => { closeModal(); openTxtModal('export'); };
  if ($('#mMakePuzzle')) $('#mMakePuzzle').onclick = () => openMakePuzzleModal();
  if ($('#mReview')) $('#mReview').onclick = () => openReviewModal();
  $('#mJournal').onclick = () => openJournal();
  if ($('#mAiHere')) $('#mAiHere').onclick = () => {
    if (!positionPlayable(app.board, app.turn)) return toast('ตำแหน่งนี้จบเกมแล้ว หรือฝ่ายที่ต้องเดินไม่มีตาเดิน', 'err');
    openAiSetupModal({ from: { board: app.board.slice(), turn: app.turn, label: 'ตำแหน่งบนกระดานตอนนี้' } });
  };
  if ($('#mPuzzles')) $('#mPuzzles').onclick = () => openPuzzleList();
  if ($('#mExt')) $('#mExt').onclick = () => openExtScoreboard();
  if ($('#mHints')) $('#mHints').onclick = () => {
    setMoveHints(!app.moveHints); closeModal(); renderBoard(); hooks.renderAll?.({ skipBoard: true });
    toast(app.moveHints ? 'เปิดจุดช่วยเดินแล้ว' : 'ปิดจุดช่วยเดินแล้ว');
  };
  $('#mFocus').onclick = () => { app.matchFocus = !app.matchFocus; applyThemeAndPalette(); closeModal(); };
  $('#mTheme').onclick = () => { hooks.toggleTheme(); closeModal(); };
}

// v5.8.1 (Phase 2.7 item 31): a teacher or student can tell us about a problem during the class pilot.
// Goes through window.NTReport.feedback → POST /api/report (kind "feedback") → Cloudflare Workers Logs.
const FEEDBACK_TOPICS = [
  ['stuck', 'กดไม่ได้ / เกมค้าง'],
  ['rules', 'กติกาหรือการนับผิด'],
  ['connection', 'หลุด / ต่อห้องไม่ได้ / ช้า'],
  ['screen', 'หน้าจอแสดงผิด / อ่านยาก'],
  ['idea', 'อยากให้เพิ่ม / ปรับ'],
  ['other', 'อื่น ๆ']
];

export function openFeedbackModal() {
  openModal(`
    <div class="modal-head"><h3>${ico('feedback')} แจ้งปัญหา / ข้อเสนอแนะ</h3><button class="btn btn-sm close-modal" aria-label="ปิด">×</button></div>
    <p style="margin:0 0 8px;font-size:13px;color:var(--text-2);">เลือกเรื่องแล้วเล่าสั้น ๆ ว่าเกิดอะไรขึ้น ระบบจะส่งเวอร์ชันแอป รหัสห้อง และรุ่นเครื่องไปด้วย <b>ไม่ต้องใส่ชื่อจริงหรือเบอร์โทร</b></p>
    <div class="fb-topics" role="radiogroup" aria-label="เรื่องที่แจ้ง">
      ${FEEDBACK_TOPICS.map(([id, label], i) => `<label class="fb-topic"><input type="radio" name="fbTopic" value="${id}"${i === 0 ? ' checked' : ''}> ${label}</label>`).join('')}
    </div>
    <textarea id="fbText" class="input" rows="4" maxlength="400" placeholder="เช่น กดเดินเบี้ยแล้วไม่ขยับ ตอนตาที่ 12" style="margin-top:8px;width:100%;resize:vertical;"></textarea>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="fbSend" class="btn btn-primary">ส่ง</button>
    </div>
  `);
  $('#fbSend').onclick = () => {
    const topic = (document.querySelector('input[name="fbTopic"]:checked') || {}).value || 'other';
    const text = $('#fbText').value.trim();
    if (!text && topic === 'other') { $('#fbText').focus(); return toast('ช่วยเล่าสั้น ๆ ว่าเกิดอะไรขึ้น', 'err'); }
    const vs = viewState();
    const sender = window.NTReport && window.NTReport.feedback;
    const ok = sender ? sender(topic, text, {
      status: app.status,
      ply: vs.pointer + 1,
      line: vs.lineId === 'main' ? 'main' : 'variation',
      online: !!app.room.online
    }) : false;
    closeModal();
    if (ok === 'queued') toast('ตอนนี้ออฟไลน์อยู่ จะส่งให้เองเมื่อกลับมาออนไลน์', 'ok');
    else if (ok) toast('ส่งแล้ว ขอบคุณครับ', 'ok');
    else toast('ส่งไม่ได้ตอนนี้ (ส่งได้ไม่เกิน 5 ครั้งต่อการเปิดแอป)', 'err');
  };
}

export function confirmNewGame() {
  if (!isPrivileged()) return toast('เฉพาะครูเท่านั้นที่เริ่มเกมใหม่ได้', 'err');
  openModal(`
    <div class="modal-head"><h3>${ico('restart')} เริ่มเกมใหม่</h3><button class="btn btn-sm close-modal">×</button></div>
    <p style="margin:0;font-size:13px;color:var(--text-2);">ล้างกระดานและประวัติการเดินทั้งหมด เพื่อเริ่มเกมใหม่จากตำแหน่งมาตรฐาน 8 ต่อ 8 หรือไม่?</p>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="confirmResetGo" class="btn btn-primary">ยืนยันเริ่มเกมใหม่</button>
    </div>
  `);
  $('#confirmResetGo').onclick = () => {
    closeModal();
    if (app.room.online) {
      wsSend({ type: 'reset_board', board: Core.initialBoard(), turn: 'red' });
    } else {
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
      app.setupMode = false;
      hooks.renderAll();
    }
    toast('เริ่มเกมใหม่เรียบร้อย', 'ok');
  };
}

export function confirmDraw() {
  if (app.status !== 'playing') return;
  if (app.room.online) {
    openModal(`
      <div class="modal-head"><h3>${ico('draw')} ขอเสมอ</h3><button class="btn btn-sm close-modal">×</button></div>
      <p style="margin:0;font-size:13px;color:var(--text-2);">ระบบจะส่งคำขอเสมอไปให้อีกฝ่ายกดยอมรับหรือปฏิเสธ</p>
      <div class="modal-actions">
        <button class="btn close-modal">ยกเลิก</button>
        <button id="sendDrawGo" class="btn btn-coach">ส่งคำขอเสมอ</button>
      </div>
    `);
    $('#sendDrawGo').onclick = () => { closeModal(); wsSend({ type: 'decision', kind: 'offer-draw' }); };
    return;
  }
  openModal(`
    <div class="modal-head"><h3>½ บันทึกผลเสมอ</h3><button class="btn btn-sm close-modal">×</button></div>
    <p style="margin:0;font-size:13px;color:var(--text-2);">ยืนยันจบเกมด้วยผล "เสมอโดยตกลงกัน" หรือไม่?</p>
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="offDrawGo" class="btn btn-coach">ยืนยันเสมอ</button>
    </div>
  `);
  $('#offDrawGo').onclick = () => {
    closeModal();
    app.status = 'finished';
    app.result = 'เสมอโดยตกลงกัน';
    hooks.renderAll();
    toast('บันทึกผลเสมอแล้ว', 'ok');
  };
}

export function confirmResign() {
  if (app.status !== 'playing') return;
  const defaultSide = app.room.online && app.room.me?.seat ? app.room.me.seat : app.turn;
  const canChooseSide = !app.room.online || (isPrivileged() && app.mode === 'practice');
  openModal(`
    <div class="modal-head"><h3>${ico('flag')} ยืนยันยอมแพ้</h3><button class="btn btn-sm close-modal">×</button></div>
    ${canChooseSide ? `
      <label style="font-size:12px;">เลือกฝ่ายที่ยอมแพ้
        <select id="resignSideSel" class="select" style="margin-top:4px;">
          <option value="red" ${defaultSide === 'red' ? 'selected' : ''}>ฝ่าย A ยอมแพ้ (ฝ่าย B ชนะ)</option>
          <option value="black" ${defaultSide === 'black' ? 'selected' : ''}>ฝ่าย B ยอมแพ้ (ฝ่าย A ชนะ)</option>
        </select>
      </label>
    ` : `<p style="margin:0;font-size:13px;color:var(--text-2);">ยืนยันยอมแพ้? เกมจะจบทันทีและบันทึกผลให้อีกฝ่ายชนะ</p>`}
    <div class="modal-actions">
      <button class="btn close-modal">ยกเลิก</button>
      <button id="confirmResignGo" class="btn btn-danger">ยืนยันยอมแพ้</button>
    </div>
  `);
  $('#confirmResignGo').onclick = () => {
    const side = $('#resignSideSel') ? $('#resignSideSel').value : defaultSide;
    closeModal();
    if (app.room.online) {
      wsSend({ type: 'decision', kind: 'resign', side });
    } else {
      app.status = 'finished';
      app.result = side === 'red' ? 'ฝ่าย B ชนะ (ฝ่าย A ยอมแพ้)' : 'ฝ่าย A ชนะ (ฝ่าย B ยอมแพ้)';
      hooks.renderAll();
      toast(app.result, 'ok');
    }
  };
}

export async function openDirectJoinDialog(code) {
  try {
    const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
    const data = await resp.json();
    if (!data.ok) throw new Error(data.message || 'ไม่พบห้องนี้');
    const l = data.lobby;
    const canPlay = l.playerSlots > 0 && l.joinPolicy !== 'observer-only';
    openModal(`
      <div class="modal-head"><h3>🔗 เข้าร่วมห้อง ${escapeHtml(l.code)}</h3><button class="btn btn-sm close-modal">×</button></div>
      <div style="font-size:13px;color:var(--text-2);background:var(--bg-chip);padding:10px;border-radius:10px;">
        <div>Host: <b>${escapeHtml(l.hostName)}</b> • โหมด: <b>${l.mode === 'match' ? 'แข่งขัน' : 'ฝึกสอน'}</b></div>
        <div style="margin-top:4px;">ฝ่าย A: <b>${escapeHtml(l.seats.red?.name || l.seatLabels?.red || 'ว่าง')}</b> | ฝ่าย B: <b>${escapeHtml(l.seats.black?.name || l.seatLabels?.black || 'ว่าง')}</b> | ผู้ชม: ${l.observerCount}</div>
      </div>
      <label style="font-size:12px;">ชื่อของคุณ <span class="req">*</span><input id="djName" class="input" maxlength="40" placeholder="พิมพ์ชื่อจริงของคุณ" value="${escapeHtml($('#hubNameInput')?.value.trim() || '')}" style="margin-top:4px;"></label>
      <small id="djNameError" class="quick-error hidden" role="alert">กรุณาใส่ชื่อก่อนเข้าห้อง</small>
      <div style="display:flex;gap:10px;">
        <label style="flex:1;padding:10px;border:1px solid var(--line);border-radius:10px;display:flex;gap:8px;align-items:center;">
          <input type="radio" name="djRole" value="player" ${canPlay ? 'checked' : 'disabled'}> <span><b>ผู้เล่น</b></span>
        </label>
        <label style="flex:1;padding:10px;border:1px solid var(--line);border-radius:10px;display:flex;gap:8px;align-items:center;">
          <input type="radio" name="djRole" value="observer" ${canPlay ? '' : 'checked'}> <span><b>ผู้ชม</b></span>
        </label>
      </div>
      <div class="modal-actions">
        <button class="btn close-modal">ยกเลิก</button>
        <button id="djGo" class="btn btn-live">เข้าร่วมห้อง</button>
      </div>
    `);
    $('#djGo').onclick = () => {
      const name = requireName($('#djName'), $('#djNameError'));
      if (!name) return;
      const role = document.querySelector('input[name="djRole"]:checked')?.value || 'observer';
      joinOnlineRoom(code, name, role);
    };
  } catch (e) {
    toast(e.message, 'err');
  }
}
