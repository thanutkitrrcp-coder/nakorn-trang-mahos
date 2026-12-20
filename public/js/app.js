// ============================================================================
// NAKORN TRANG MAHOS — Main App Controller, History, Clocks & PWA Boot (v5.6.3)
// ============================================================================
import * as Core from '/mahos-core.js';
import {
  app, hooks, $, $$, NAME_KEY, toast, escapeHtml,
  isHost, isPrivileged, getSeatDisplayName, canEditSeatName,
  viewLineId, viewPointer, viewState, nodeKey, applyThemeAndPalette, ico, setMoveHints,
  PALETTE_ORDER, PALETTE_NAMES, activePalette, choosePalette,
  teachingModeAllowed, drawToolsOpen, drawingActive
} from './state.js';
import { playWoodSound, playSound, haptic } from './audio.js';
import {
  buildBoardGrid, updateBoardSize, renderBoard, renderAnnotations,
  pushAnnotations, bindBoardPointer, bindAnnotationPointer
} from './board.js';
import {
  wsSend, sendNavigation, sendMove, connectRoomWS, disconnectRoomWS, leaveRoomForGood, createOnlineRoom,
  joinOnlineRoom, resumeSavedRoom, loadSavedSession, clearSavedSession
} from './ws.js';
import { requireName, openQrScanner, openRulesModal } from './hub.js';
import { aiTick, aiActive, aiUndo, showHint, openAiSetupModal, stopAi } from './ai-play.js';
import { openReviewModal } from './review-ui.js';
import { journalTick, saveCurrentGame, openJournal } from './journal-ui.js';
import { openHomeworkHub, openHomeworkLink, receiveResult } from './homework-ui.js';
import { openClubLink, openClubTeacher, initClub } from './club-ui.js';
import { openExtSetupModal, openExtResultModal, openExtScoreboard } from './ext-match.js';
import { puzzleActive, renderPuzzleBar, bindPuzzleBar, onLocalMove, puzzleUndo, stopPuzzle, openPuzzleList, openPuzzleLink } from './puzzle-play.js';
import {
  openRenameModal, openMatchCreateModal, openInviteModal,
  openMembersModal, openTxtModal, openMoreModal,
  confirmNewGame, confirmDraw, confirmResign, openDirectJoinDialog
} from './modals.js';

let lastTickSec = -1;

// ================= RENDERING: WORKSPACE, HISTORY & CLOCKS =================
function updateHostOfflineBanner() {
  const banner = $('#hostOfflineBanner');
  if (!banner) return;
  const show = app.room.online && !app.room.hostOnline && !isHost();
  banner.classList.toggle('hidden', !show);
  if (!show) return;

  const now = Date.now() + app.room.serverOffsetMs;
  const elapsed = app.room.hostOfflineSince ? Math.max(0, now - app.room.hostOfflineSince) : 0;
  const remainSec = Math.max(0, Math.ceil((30000 - elapsed) / 1000));
  const myRole = app.room.me?.role;
  const canClaimRole = myRole === 'coach' || !!app.room.me?.seat;
  const claimBtn = $('#claimHostBtn');

  if (remainSec > 0) {
    $('#hostOfflineText').textContent = `เจ้าของห้องหลุดชั่วคราว (รับเป็นเจ้าของห้องแทนได้ในอีก ${remainSec} วินาที)`;
    if (claimBtn) {
      claimBtn.classList.toggle('hidden', !canClaimRole);
      claimBtn.disabled = true;
    }
  } else {
    $('#hostOfflineText').textContent = 'เจ้าของห้องหลุดเกิน 30 วินาที กดรับเป็นเจ้าของห้องแทนได้';
    if (claimBtn) {
      claimBtn.classList.toggle('hidden', !canClaimRole);
      claimBtn.disabled = false;
    }
  }
}

// v5.6.1: sounds for game end (win / lose / draw) and an incoming draw offer.
// They play on the change itself, so re-renders, history jumps and re-joins stay quiet.
let lastSoundStatus = null;
let lastOfferKey = null;
function endSoundKind() {
  const res = app.result || '';
  if (/เสมอ/.test(res)) return 'draw';
  const mySeat = app.room.online ? app.room.me?.seat : null;
  if (!mySeat) return 'win'; // offline board / coach / spectator: a neutral "game over" fanfare
  const winner = /ฝ่าย A ชนะ/.test(res) ? 'red' : (/ฝ่าย B ชนะ/.test(res) ? 'black' : null);
  return winner === mySeat ? 'win' : 'lose';
}
function playStateChangeSounds() {
  const offer = app.room.online ? app.room.decision?.offer : null;
  const offerKey = offer ? `${offer.byMemberId}:${offer.at}` : null;
  if (offerKey && offerKey !== lastOfferKey && offer.byMemberId !== app.room.me?.memberId) playSound('offer');
  lastOfferKey = offerKey;
  if (lastSoundStatus === 'playing' && app.status === 'finished') setTimeout(() => playSound(endSoundKind()), 250);
  lastSoundStatus = app.status;
}

// v5.6.3 (item 6): online "your turn" cue when the opponent's move arrives:
// a short glass chime, a light vibration (Android) and a pulse on the player's own bar.
// Sound and vibration follow the sound switch; the pulse is skipped by reduced-motion.
let lastMyTurn = null;
function myTurnNow() {
  const r = app.room;
  if (!r.online || !r.me?.seat || app.status !== 'playing' || app.coachMode.active || app.setupMode) return false;
  if (app.mode === 'match' && !r.sessionStarted) return false;
  return app.turn === r.me.seat && !app.pendingCapture;
}
function cueMyTurn() {
  const mine = myTurnNow();
  if (mine && lastMyTurn === false) {
    setTimeout(() => { playSound('turn'); haptic('turn'); }, 220); // after the opponent's move sound
    const bar = (app.flipped ? app.room.me.seat === 'red' : app.room.me.seat === 'black') ? $('#topPlayerBar') : $('#botPlayerBar');
    bar.classList.remove('turn-pulse');
    void bar.offsetWidth; // restart the animation
    bar.classList.add('turn-pulse');
    clearTimeout(cueMyTurn.t);
    cueMyTurn.t = setTimeout(() => bar.classList.remove('turn-pulse'), 2200);
  }
  lastMyTurn = app.room.online ? mine : null;
}

export function renderAll(opts = {}) {
  const vs = viewState();

  const online = app.room.online;
  const priv = isPrivileged();
  playStateChangeSounds();

  // Auto-flip for Black player unless manually flipped
  if (online && !app.manualFlip) {
    const seat = app.room.me?.seat;
    if (seat === 'black') app.flipped = true;
    else if (seat === 'red') app.flipped = false;
  }

  document.body.classList.toggle('coach-mode', app.coachMode.active);
  document.body.classList.toggle('is-priv', priv);
  document.body.classList.toggle('ws-online', online);
  document.body.classList.toggle('coach-drawing', drawingActive());

  // Top status pills
  // H5: show clearly when the room connection is down (moves are queued until it is back)
  const linkUp = !online || app.room.connected;
  const queued = app.room.pendingMoves.length;
  $('#roomPill').className = 'status-pill ' + (online && linkUp ? 'live' : 'offline');
  $('#roomPillText').textContent = !online
    ? 'ฝึกออฟไลน์'
    : (linkUp ? `ห้อง ${app.room.code}` : `กำลังเชื่อมต่อ…${queued ? ` (ค้าง ${queued} ตา)` : ''}`);
  document.body.classList.toggle('ws-reconnecting', online && !linkUp);
  $('#statePill').className = 'status-pill ' + (app.coachMode.active ? 'coach' : 'live');
  const compactTop = window.innerWidth <= 480;
  $('#statePillText').textContent = app.setupMode
    ? 'ตั้งกระดาน'
    : (app.coachMode.active
        ? 'ดูย้อนหลัง'
        : (app.mode === 'match' ? (compactTop ? 'แข่งขัน' : 'จำลองแข่งขัน') : (compactTop ? 'เล่นจริง' : 'โหมดเล่นจริง')));

  // Role-based controls (v5.6.3 item 1: controls a role can never use are hidden, not greyed out)
  $('#goOnlineBtn').classList.toggle('hidden', online);
  $('#inviteBtn').classList.toggle('hidden', !online);
  // item 3: on phones the invite button stays in the top bar for the host / coach
  $('#inviteBtn').classList.toggle('mob-show', online && priv);
  $('#membersBtn').classList.toggle('mob-show', online);
  $('#membersBtn').classList.toggle('hidden', !online);
  $('#memberCountTop').textContent = app.room.participants.length || 1;
  $('#meetBtn').classList.toggle('hidden', !online || (!app.room.meetUrl && !priv));
  $('#setupTopBtn').classList.toggle('hidden', !priv || (app.mode === 'match' && app.status === 'playing' && app.room.sessionStarted));

  // v5.12.3: one board. In practice the button opens the drawing tools on the real board;
  // only a match room keeps a separate review board (rewinding a match would restart it).
  const review = teachingModeAllowed();
  const showCoach = priv && !(review && app.status === 'playing' && !app.coachMode.active);
  $('#coachToggleBtn').classList.toggle('hidden', !showCoach);
  $('#mobCoachBtn').classList.toggle('hidden', !showCoach);
  if (review || app.coachMode.active) {
    $('#coachToggleBtn').innerHTML = app.coachMode.active ? `${ico('play')} กลับเกม` : `${ico('teach')} ดูย้อนหลัง`;
    $('#coachToggleBtn').className = app.coachMode.active ? 'btn btn-live' : 'btn btn-coach';
    $('#mobCoachBtn').innerHTML = app.coachMode.active ? `${ico('play')}กลับเกม` : `${ico('teach')}ย้อนดู`;
  } else {
    $('#coachToggleBtn').innerHTML = app.drawTools ? `${ico('pen')} ปิดเครื่องมือวาด` : `${ico('pen')} วาด`;
    $('#coachToggleBtn').className = app.drawTools ? 'btn btn-live' : 'btn btn-coach';
    $('#mobCoachBtn').innerHTML = app.drawTools ? `${ico('pen')}ปิดวาด` : `${ico('pen')}วาด`;
  }

  $('#coachCapsule').classList.toggle('hidden', !drawToolsOpen());
  const showPlayHere = app.coachMode.active && priv && app.mode !== 'match';
  if ($('#playHereBtn')) $('#playHereBtn').classList.toggle('hidden', !showPlayHere);
  if ($('#playHereSep')) $('#playHereSep').classList.toggle('hidden', !showPlayHere);
  $('#setupBar').classList.toggle('hidden', !app.setupMode);
  if ($('#railHintsBtn')) {
    $('#railHintsBtn').classList.toggle('hidden', app.mode === 'match');
    $('#railHintsBtn').classList.toggle('active', !!app.moveHints && app.mode !== 'match');
  }
  if ($('#railFocusBtn')) $('#railFocusBtn').classList.toggle('active', !!app.matchFocus);
  // Update History Column Headers (Side A vs Side B)
  if ($('#histHeadA')) $('#histHeadA').textContent = `A: ${getSeatDisplayName('red').replace(/^ว่าง \(|\)$/g, '')}`;
  if ($('#histHeadB')) $('#histHeadB').textContent = `B: ${getSeatDisplayName('black').replace(/^ว่าง \(|\)$/g, '')}`;

  // Player Bars
  const redName = getSeatDisplayName('red');
  const blackName = getSeatDisplayName('black');
  const redOnline = online ? !!app.room.seats.red?.online : true;
  const blackOnline = online ? !!app.room.seats.black?.online : true;
  const redReady = online ? !!app.room.seats.red?.ready : true;
  const blackReady = online ? !!app.room.seats.black?.ready : true;
  const waitMatch = online && app.mode === 'match' && !app.room.sessionStarted;

  const topIsRed = app.flipped;
  const topSide = topIsRed ? 'red' : 'black';
  const botSide = topIsRed ? 'black' : 'red';
  const canEditTop = canEditSeatName(topSide);
  const canEditBot = canEditSeatName(botSide);

  $('#topAvatar').className = 'avatar ' + (topIsRed ? 'a' : 'b');
  $('#topAvatar').childNodes[0].textContent = topIsRed ? 'A' : 'B';
  $('#topPresence').className = 'presence-dot ' + ((topIsRed ? redOnline : blackOnline) ? 'online' : '');
  $('#topName').textContent = topIsRed ? redName : blackName;
  $('#topName').classList.toggle('editable', canEditTop);
  $('#topEditNameBtn').classList.toggle('hidden', !canEditTop);
  $('#topSub').textContent = topIsRed ? 'ฝ่าย A • เดินก่อน' : 'ฝ่าย B • เดินหลัง';
  $('#topTurnTag').classList.toggle('hidden', vs.turn !== topSide);
  $('#topPlayerBar').classList.toggle('active-turn', vs.turn === topSide && app.status === 'playing');
  $('#topReadyTag').classList.toggle('hidden', !waitMatch);
  $('#topReadyTag').textContent = (topIsRed ? redReady : blackReady) ? 'พร้อม' : 'รอพร้อม';
  $('#topReadyTag').classList.toggle('ok', topIsRed ? redReady : blackReady);

  $('#botAvatar').className = 'avatar ' + (topIsRed ? 'b' : 'a');
  $('#botAvatar').childNodes[0].textContent = topIsRed ? 'B' : 'A';
  $('#botPresence').className = 'presence-dot ' + ((topIsRed ? blackOnline : redOnline) ? 'online' : '');
  $('#botName').textContent = topIsRed ? blackName : redName;
  $('#botName').classList.toggle('editable', canEditBot);
  $('#botEditNameBtn').classList.toggle('hidden', !canEditBot);
  $('#botSub').textContent = topIsRed ? 'ฝ่าย B • เดินหลัง' : 'ฝ่าย A • เดินก่อน';
  $('#botTurnTag').classList.toggle('hidden', vs.turn !== botSide);
  $('#botPlayerBar').classList.toggle('active-turn', vs.turn === botSide && app.status === 'playing');
  $('#botReadyTag').classList.toggle('hidden', !waitMatch);
  $('#botReadyTag').textContent = (topIsRed ? blackReady : redReady) ? 'พร้อม' : 'รอพร้อม';
  $('#botReadyTag').classList.toggle('ok', topIsRed ? blackReady : redReady);

  // Match Wait Banner
  $('#matchWaitBanner').classList.toggle('hidden', !waitMatch);
  if (waitMatch) {
    const both = redReady && blackReady && app.room.seats.red && app.room.seats.black;
    $('#matchWaitText').textContent = both ? 'ทั้งสองฝ่ายพร้อมแล้ว! เจ้าของห้องกดเริ่มแข่งได้เลย' : 'โหมดแข่งขัน: รอผู้เล่น A และ B กดพร้อม';
    $('#readyMatchBtn').classList.toggle('hidden', !app.room.me?.seat);
    $('#readyMatchBtn').textContent = app.room.me?.ready ? '✓ พร้อมแล้ว' : '○ กดพร้อม';
    $('#startMatchBtn').classList.toggle('hidden', !isHost());
    $('#startMatchBtn').disabled = !both; // server enforces the same rule (L8)
  }

  // Host Offline / Takeover Banner
  updateHostOfflineBanner();

  // v5.6.3 (item 8): draw-rule counter on the board edge (16-step count in plies, and repetitions)
  renderDrawCounter(vs);

  // Draw Offer Banner
  const offer = online ? app.room.decision?.offer : null;
  const showOffer = !!offer && app.status === 'playing';
  $('#decisionBanner').classList.toggle('hidden', !showOffer);
  if (showOffer) {
    const mine = offer.byMemberId === app.room.me?.memberId;
    const canAnswer = !mine && (!!app.room.me?.seat || (priv && app.mode === 'practice'));
    $('#decisionText').textContent = mine ? 'คุณส่งคำขอเสมอแล้ว รออีกฝ่ายตอบรับ...' : `${offer.byName} ขอเสมอ — คุณต้องการยอมรับหรือไม่?`;
    $('#acceptDrawBtn').classList.toggle('hidden', !canAnswer);
    $('#declineDrawBtn').classList.toggle('hidden', !canAnswer);
    $('#withdrawDrawBtn').classList.toggle('hidden', !mine);
  }

  // Result Banner
  const showResult = !app.setupMode && app.status === 'finished' && !!app.result;
  $('#resultBanner').classList.toggle('hidden', !showResult);
  if (showResult) $('#resultBannerText').textContent = `🏆 จบเกม: ${app.result}`;

  // Game decision buttons. Role decides visibility; the moment (game over, offer pending) decides enabled.
  const g = gameControls();
  $('#deskNewGameBtn').classList.toggle('hidden', !g.newGameRole);
  $('#deskNewGameBtn').disabled = !g.newGameNow;
  $('#bannerResetBtn').classList.toggle('hidden', !g.newGameRole);
  ['#deskDrawBtn', '#mobDrawBtn'].forEach(s => { $(s).classList.toggle('hidden', !g.decideRole); $(s).disabled = !g.drawNow; });
  $('#deskResignBtn').classList.toggle('hidden', !g.decideRole);
  $('#deskResignBtn').disabled = !g.resignNow;
  ['#undoBtn', '#mobUndoBtn'].forEach(s => { $(s).classList.toggle('hidden', !g.undoRole); $(s).disabled = !g.undoNow; });
  $('.game-decision-grid').classList.toggle('hidden', !g.newGameRole && !g.decideRole);
  $('.game-decision-grid').style.gridTemplateColumns = `repeat(${(g.newGameRole ? 1 : 0) + (g.decideRole ? 2 : 0)}, 1fr)`;
  cueMyTurn();

  renderHistory();
  renderAnnotations();
  renderClocks();
  updateBoardSize();
  if (!opts.skipBoard) renderBoard();
  aiTick(); // v5.9: the computer moves when it is its turn
  journalTick(); // v5.15: keep a finished game in สมุดเกมของฉัน
  renderPuzzleBar(); // v5.10
}

// Who may use which game control (role) and whether it works right now (moment).
export function gameControls() {
  const online = app.room.online;
  const priv = isPrivileged();
  const vs = viewState();
  const offer = online ? app.room.decision?.offer : null;
  const pz = !online && !!app.puzzle?.active; // v5.10: a puzzle has no draw / resign / new game
  const decideRole = !pz && (!online || !!app.room.me?.seat || (priv && app.mode === 'practice'));
  const playingNow = !app.setupMode && app.status === 'playing' && (!online || app.room.sessionStarted);
  const matchLive = online && app.mode === 'match' && app.room.sessionStarted && app.status === 'playing';
  return {
    decideRole,
    drawNow: decideRole && playingNow && !offer,
    resignNow: decideRole && playingNow,
    newGameRole: priv && !pz,
    newGameNow: priv && !pz && !matchLive,
    undoRole: priv && app.mode !== 'match',
    // a variation at its first position can still step back into the line it came from
    undoNow: priv && app.mode !== 'match' && (vs.pointer >= 0 || vs.lineId !== 'main' || !!app.pendingCapture)
  };
}

function renderDrawCounter(vs) {
  const el = $('#drawCounter');
  if (!el) return;
  const chrono = Core.chronologyMoves(app.lines, vs.lineId, vs.pointer);
  const audit = Core.rulesAuditTimeline(chrono);
  // v5.8.1 (item 30): also stays up after a draw by these rules, so players can see why the game ended
  const drawEnd = app.status === 'finished' && (audit.count16 >= 32 || audit.repeat >= 3);
  const show = !app.setupMode && (app.status === 'playing' || drawEnd) && (audit.count16 > 0 || audit.repeat >= 2);
  el.classList.toggle('hidden', !show);
  if (!show) return;
  const c = Math.min(32, audit.count16);
  const left = 32 - c;
  $('#drawCount16').classList.toggle('hidden', c === 0);
  $('#drawCount16').textContent = `นับ 16 ก้าว ${c}/32`;
  $('#drawRepeat').classList.toggle('hidden', audit.repeat < 2);
  $('#drawRepeat').textContent = `ท่าซ้ำ ${audit.repeat}/3`;
  el.classList.toggle('warn', (c > 0 && left <= 6) || audit.repeat >= 2);
  el.title = `กฎเสมอ: ไม่มีการกินหรือเดินเบี้ยครบ 32 ตา (ฝ่ายละ 16 ก้าว) = เสมอ • เหลืออีก ${left} ตา\nตำแหน่งเดิมซ้ำครบ 3 ครั้ง = เสมอ`;
}

export function renderHistory() {
  const curLineId = viewLineId();
  const curPtr = viewPointer();

  const tabs = $('#lineTabs');
  tabs.innerHTML = Object.values(app.lines).map(l =>
    `<button class="line-tab ${l.id === curLineId ? 'active' : ''}" data-lid="${escapeHtml(l.id)}">${l.id === 'main' ? '● ' : '⑂ '}${escapeHtml(l.name)} (${l.moves.length})</button>`
  ).join('');
  $$('#lineTabs .line-tab').forEach(b => b.onclick = () => selectLine(b.dataset.lid));

  const path = Core.buildHistoryPath(app.lines, curLineId);
  const list = $('#movesList');
  list.innerHTML = '';

  let activeIdx = 0;
  if (curPtr >= 0) {
    const found = path.findIndex(x => x.lineId === curLineId && x.pointer === curPtr);
    activeIdx = found >= 0 ? found + 1 : path.length;
  } else {
    const l = app.lines[curLineId];
    if (l && l.parentLineId) {
      const found = path.findIndex(x => x.lineId === l.parentLineId && x.pointer === l.parentPointer);
      activeIdx = found >= 0 ? found + 1 : 0;
    }
  }

  // v5.8: where the shown path leaves a line that still goes on, offer a chip back to that old line
  const oldLineAt = new Map();
  for (let l = app.lines[curLineId], guard = 0; l && l.parentLineId && guard < 64; guard++) {
    const parent = app.lines[l.parentLineId];
    if (!parent) break;
    if (parent.moves.length - 1 > l.parentPointer) oldLineAt.set(parent.id + '@' + l.parentPointer, parent);
    l = parent;
  }
  const oldLineChip = (parent, ptr) => {
    const btn = document.createElement('button');
    btn.className = 'move-branch-chip old-line';
    btn.textContent = `↩ ทางเดิม: ${parent.name} (อีก ${parent.moves.length - 1 - ptr} ตา)`;
    btn.title = 'กลับไปดู/เล่นต่อทางเดิมจากจุดนี้';
    btn.onclick = () => navigateTo(parent.id, ptr + 1);
    return btn;
  };

  if (!path.length) {
    list.innerHTML = '<div style="padding:22px;text-align:center;color:var(--text-muted);font-size:12px;">ยังไม่มีบันทึกการเดินหมาก</div>';
  } else {
    // Also show root-level variations branching before move 1 (parentPointer === -1)
    const rootBranches = Object.values(app.lines).filter(l => l.parentLineId === curLineId && l.parentPointer === -1 && l.id !== curLineId);
    rootBranches.forEach(ch => {
      const chBtn = document.createElement('button');
      chBtn.className = 'move-branch-chip';
      chBtn.textContent = `⑂ ${ch.name} (แยกตาที่ 1 • ${ch.moves.length} ตา)`;
      chBtn.onclick = () => selectLine(ch.id);
      list.appendChild(chBtn);
    });
    for (const [k, parent] of oldLineAt) if (k.endsWith('@-1')) list.appendChild(oldLineChip(parent, -1));

    for (let i = 0; i < path.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'move-row';
      const no = document.createElement('div');
      no.className = 'move-no';
      no.textContent = (Math.floor(i / 2) + 1) + '.';
      row.appendChild(no);

      [i, i + 1].forEach(k => {
        const item = path[k];
        if (!item) { row.appendChild(document.createElement('div')); return; }
        const sideCls = item.move.side === 'black' ? 'side-b' : 'side-a';
        const isCap = item.move.notation.includes('x');
        const btn = document.createElement('button');
        btn.className = `move-btn ${sideCls}` + (isCap ? ' is-capture' : '') + (k + 1 === activeIdx ? ' active' : '');
        const tag = item.move.promoted ? 'ฮอส' : (isCap ? 'กิน' : '');
        btn.innerHTML = `<span>${escapeHtml(item.move.notation)}</span><span style="display:inline-flex;align-items:center;gap:3px;">${tag ? `<small class="move-tag-pill">${tag}</small>` : ''}<span style="color:var(--accent-coach);">${escapeHtml(item.move.badge || '')}</span></span>`;
        btn.onclick = () => navigateTo(item.lineId, item.pointer);
        row.appendChild(btn);
      });
      list.appendChild(row);

      for (let k = i; k < Math.min(i + 2, path.length); k++) {
        const item = path[k];
        if (item.move.comment) {
          const sideCls = item.move.side === 'black' ? 'side-b' : 'side-a';
          const sideLbl = item.move.side === 'black' ? 'B' : 'A';
          const note = document.createElement('div');
          note.className = `move-comment-note ${sideCls}`;
          note.textContent = `[${sideLbl}] ${item.move.comment}`;
          list.appendChild(note);
        }
        const children = Object.values(app.lines).filter(l => l.parentLineId === item.lineId && l.parentPointer === item.pointer && l.id !== curLineId);
        children.forEach(ch => {
          const chBtn = document.createElement('button');
          chBtn.className = 'move-branch-chip';
          chBtn.textContent = `⑂ ${ch.name} (${ch.moves.length} ตา)`;
          chBtn.onclick = () => selectLine(ch.id);
          list.appendChild(chBtn);
        });
        const back = oldLineAt.get(item.lineId + '@' + item.pointer);
        if (back) list.appendChild(oldLineChip(back, item.pointer));
      }
    }
  }

  $('#historySlider').max = String(path.length);
  $('#historySlider').value = String(activeIdx);
  if ($('#historyStepBadge')) $('#historyStepBadge').textContent = `ตา ${activeIdx} / ${path.length}`;

  const curMove = curPtr >= 0 ? app.lines[curLineId]?.moves[curPtr] : null;
  const showMeta = isPrivileged() && !!curMove;
  $('#moveMetaEditor').classList.toggle('hidden', !showMeta);
  $('#moveCommentInput').value = curMove?.comment || '';
  $('#moveCommentInput').disabled = !curMove;
  $('#saveMoveCommentBtn').disabled = !curMove;
  $$('.badge-opt').forEach(b => {
    b.disabled = !curMove;
    b.classList.toggle('active', !!curMove && curMove.badge === b.dataset.badge);
  });
}

function selectLine(lineId) {
  if (!app.lines[lineId]) return;
  const line = app.lines[lineId];
  navigateTo(lineId, line.moves.length - 1);
}

let navDebounceTimer = null;
// v5.8: in practice, tapping any earlier move moves the real game there, so play can go on at once.
// The next move opens a new variation by itself and the old line stays in the history.
// Online only the teacher may do it (the whole room follows). In match mode, and while the
// teacher is in teaching mode, browsing stays a view that does not change the game.
function navigateTo(lineId, pointer) {
  const line = app.lines[lineId];
  if (!line) return;
  const ptr = Math.max(-1, Math.min(line.moves.length - 1, pointer));
  app.selected = null; app.legalTargets = []; app.pendingCapture = null;
  if (app.room.online) {
    if (!isPrivileged()) return toast('เฉพาะครูย้อนดูหรือย้อนเกมให้ทั้งห้องได้', 'err');
    if (!app.coachMode.active && app.mode !== 'match') {
      setLocalLivePosition(lineId, ptr);
      renderAll();
      clearTimeout(navDebounceTimer);
      navDebounceTimer = setTimeout(() => sendNavigation({ type: 'seek', lineId, pointer: ptr }), 35);
      return;
    }
    const needEnterCoach = !app.coachMode.active;
    app.coachMode = { active: true, lineId, pointer: ptr };
    renderAll();
    clearTimeout(navDebounceTimer);
    navDebounceTimer = setTimeout(() => {
      if (needEnterCoach) wsSend({ type: 'toggle_coach', active: true });
      sendNavigation({ type: 'coach_navigate', lineId, pointer: ptr });
    }, 35);
  } else {
    if (app.coachMode.active) app.coachMode = { active: true, lineId, pointer: ptr };
    else setLocalLivePosition(lineId, ptr);
    renderAll();
  }
}

// Put the real game at (lineId, ptr) on this screen. "Finished" only if that position itself ends the game.
function setLocalLivePosition(lineId, ptr) {
  const line = app.lines[lineId];
  app.activeLineId = lineId;
  app.pointer = ptr;
  if (ptr < 0) {
    app.board = line.baseBoard.slice();
    app.turn = line.baseTurn;
    app.lastMove = null;
  } else {
    const m = line.moves[ptr];
    app.board = m.afterBoard.slice();
    app.turn = m.turnAfter;
    app.lastMove = { from: m.path[Math.max(0, m.path.length - 2)], to: m.path[m.path.length - 1] };
  }
  const out = Core.rulesOutcome(app.board, app.turn, Core.chronologyMoves(app.lines, lineId, ptr));
  app.status = out.done ? 'finished' : 'playing';
  app.result = out.done ? out.result : '';
}

// v5.8: leave teaching mode and carry on the real game from the position on the board.
function playFromHere() {
  if (!isPrivileged() || !app.coachMode.active || app.mode === 'match') return;
  const { lineId, pointer } = app.coachMode;
  if (app.room.online) {
    wsSend({ type: 'toggle_coach', active: false, playFromHere: true });
  } else {
    app.coachMode = { active: false, lineId, pointer };
    app.selected = null; app.legalTargets = []; app.pendingCapture = null;
    if (app.lines[lineId]) setLocalLivePosition(lineId, Math.max(-1, Math.min(app.lines[lineId].moves.length - 1, pointer)));
    renderAll();
  }
  toast('เล่นต่อจากตาที่แสดงอยู่ เดินตาใหม่จะเปิดทางแยกให้เอง', 'ok');
}

function jumpHistoryStep(delta) {
  const path = Core.buildHistoryPath(app.lines, viewLineId());
  const curIdx = Number($('#historySlider').value) || 0;
  jumpHistoryIndex(Math.max(0, Math.min(path.length, curIdx + delta)));
}

function jumpHistoryIndex(idx) {
  const path = Core.buildHistoryPath(app.lines, viewLineId());
  const n = Math.max(0, Math.min(path.length, idx));
  if (n === 0) navigateTo('main', -1);
  else navigateTo(path[n - 1].lineId, path[n - 1].pointer);
}

function formatClock(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function renderClocks() {
  if (app.screen === 'game' && app.room.online && !app.room.hostOnline && !isHost()) {
    updateHostOfflineBanner();
  }
  const c = app.room.clock;
  if (!app.room.online || !c || c.type === 'none') {
    if ($('#topClock')) { $('#topClock').textContent = '∞'; $('#topClock').className = 'clock-box'; }
    if ($('#botClock')) { $('#botClock').textContent = '∞'; $('#botClock').className = 'clock-box'; }
    return;
  }
  const now = Date.now() + app.room.serverOffsetMs;
  const running = !c.paused && app.room.sessionStarted && app.status === 'playing' && !app.coachMode.active && c.runningSince > 0;
  const elapsed = running ? Math.max(0, now - c.runningSince) : 0;
  const redMs = app.turn === 'red' ? Math.max(0, c.redMs - elapsed) : c.redMs;
  const blackMs = app.turn === 'black' ? Math.max(0, c.blackMs - elapsed) : c.blackMs;

  const topMs = app.flipped ? redMs : blackMs;
  const botMs = app.flipped ? blackMs : redMs;
  const topActive = running && app.turn === (app.flipped ? 'red' : 'black');
  const botActive = running && app.turn === (app.flipped ? 'black' : 'red');

  $('#topClock').textContent = formatClock(topMs);
  $('#botClock').textContent = formatClock(botMs);
  $('#topClock').className = 'clock-box' + (topActive ? ' active' : '') + (topActive && topMs <= 10000 ? ' low' : '');
  $('#botClock').className = 'clock-box' + (botActive ? ' active' : '') + (botActive && botMs <= 10000 ? ' low' : '');

  const activeMs = app.turn === 'red' ? redMs : blackMs;
  if (running && activeMs > 0 && activeMs <= 10000) {
    const s = Math.ceil(activeMs / 1000);
    if (s !== lastTickSec) { lastTickSec = s; playWoodSound('tick'); }
  } else {
    lastTickSec = -1;
  }
}

// ================= NAVIGATION & MODES =================
export function enterWorkspace() {
  app.screen = 'game';
  $('#hubScreen').classList.add('hidden');
  $('#gameScreen').classList.remove('hidden');
  renderAll();
  requestAnimationFrame(updateBoardSize);
}

export function leaveToHub() {
  saveCurrentGame({ leaving: true }); // v5.15: a game in progress is kept too
  stopAi();
  stopPuzzle();
  leaveRoomForGood(); // v5.17.1: take this name off the room's list
  disconnectRoomWS(true);
  document.body.classList.remove('mobile-history-open', 'coach-mode', 'coach-drawing');
  lastMyTurn = null;
  app.screen = 'hub';
  $('#gameScreen').classList.add('hidden');
  $('#hubScreen').classList.remove('hidden');
  checkResumeCard();
  initClub(); // v5.18: a device linked to the club sends its training record by itself
}

export function toggleTheme() {
  app.theme = app.theme === 'daylight' ? 'dark' : 'daylight';
  localStorage.setItem('ntmto_theme', app.theme);
  applyThemeAndPalette();
}

function toggleSound() {
  app.soundOn = !app.soundOn;
  localStorage.setItem('ntmto_sound', app.soundOn ? 'on' : 'off');
  applyThemeAndPalette();
  if (app.soundOn) playWoodSound('move');
}

function toggleCoachMode() {
  if (!isPrivileged()) return;
  // v5.12.3: practice rooms (and the offline board) have no teaching board: toggle the drawing tools
  if (!teachingModeAllowed() && !app.coachMode.active) {
    app.drawTools = !app.drawTools;
    app.coachTool = 'move';
    document.querySelectorAll('[data-ctool]').forEach(x => x.classList.toggle('active', x.dataset.ctool === 'move'));
    renderAll();
    return;
  }
  if (app.mode === 'match' && app.status === 'playing') return toast('ไม่อนุญาตเปิดโหมดสอนระหว่างการแข่งขัน', 'err');
  const next = !app.coachMode.active;
  if (app.room.online) {
    wsSend({ type: 'toggle_coach', active: next });
  } else {
    app.coachMode = { active: next, lineId: app.activeLineId, pointer: app.pointer };
    app.coachTool = 'move';
    app.selected = null; app.legalTargets = []; app.pendingCapture = null;
    renderAll();
  }
}

export function toggleSetupMode() {
  if (!isPrivileged()) return;
  app.setupMode = !app.setupMode;
  if (app.setupMode) {
    app.coachMode.active = false;
    app.selected = null; app.legalTargets = []; app.pendingCapture = null;
    $('#setupTurnSelect').value = app.turn;
  }
  renderAll();
}

function checkResumeCard() {
  const saved = loadSavedSession();
  if (saved) {
    $('#hubResumeBar').classList.remove('hidden');
    $('#hubResumeText').textContent = `ห้อง ${saved.code} (${saved.name || ''})`;
  } else {
    $('#hubResumeBar').classList.add('hidden');
  }
}

// ================= PWA REGISTRATION & INSTALL =================
async function triggerPwaInstall() {
  if (!app.pwaPrompt) return;
  app.pwaPrompt.prompt();
  try { await app.pwaPrompt.userChoice; } catch (_) {}
  app.pwaPrompt = null;
  $('#hubInstallBtn')?.classList.add('hidden');
}

function setupPWA() {
  if ('serviceWorker' in navigator) {
    // L11: the service worker reads its cache version from this query string (single source: Core.APP_VERSION)
    navigator.serviceWorker.register('/sw.js?v=' + encodeURIComponent(Core.APP_VERSION))
      .catch((e) => window.NTReport?.report('sw', 'service worker register failed: ' + (e?.message || e)));
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    app.pwaPrompt = e;
    $('#hubInstallBtn')?.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    app.pwaPrompt = null;
    $('#hubInstallBtn')?.classList.add('hidden');
    toast('ติดตั้งแอป Mahos Trang ลงเครื่องเรียบร้อย', 'ok');
  });
}

// ================= WIRE HOOKS & BIND EVENTS =================
hooks.renderAll = renderAll;
hooks.navigateTo = navigateTo;
hooks.gameControls = gameControls;
hooks.renderHistory = renderHistory;
hooks.renderClocks = renderClocks;
hooks.enterWorkspace = enterWorkspace;
hooks.leaveToHub = leaveToHub;
hooks.toggleTheme = toggleTheme;
hooks.toggleSetupMode = toggleSetupMode;
hooks.openInviteModal = openInviteModal;
hooks.triggerPwaInstall = triggerPwaInstall;
hooks.wsSend = wsSend;
hooks.sendMove = sendMove;

function loadExtCount() {
  try { return JSON.parse(localStorage.getItem('ntmto_ext_games') || '[]').length; } catch (_) { return 0; }
}

function bindEvents() {
  // Hub events
  $('#hubInstallBtn').onclick = triggerPwaInstall;
  $('#hubThemeBtn').onclick = toggleTheme;
  $('#themeTopBtn').onclick = toggleTheme;
  $('#hubSoundBtn').onclick = toggleSound;
  $('#soundTopBtn').onclick = toggleSound;

  $('#hubVsAiBtn').onclick = openAiSetupModal;
  $('#hubPuzzleBtn').onclick = openPuzzleList;
  $('#hubJournalBtn').onclick = openJournal;
  $('#hubHomeworkBtn').onclick = openHomeworkHub;
  $('#hubClubBtn').onclick = openClubTeacher;      // v5.18: athletes (teacher only)
  $('#hubClubLinkBtn').onclick = openClubLink;     // v5.18: student links this device with a PIN
  hooks.openHomework = openHomeworkHub;
  bindPuzzleBar();
  hooks.afterLocalMove = onLocalMove;
  $('#aiHintBtn').onclick = showHint;
  $('#aiLevelBtn').onclick = openAiSetupModal;
  $('#extResultBtn').onclick = openExtResultModal;
  $('#aiReviewBtn').onclick = openReviewModal;
  $('#hubExtBtn').onclick = () => (loadExtCount() ? openExtScoreboard() : openExtSetupModal());
  $('#hubStartCoachBtn').onclick = () => {
    stopAi(); stopPuzzle();
    app.room.online = false;
    app.mode = 'practice';
    app.setupMode = false;
    app.playerA = $('#hubNameInput').value.trim() || 'ผู้เล่น A';
    app.coachMode = { active: false, lineId: app.activeLineId, pointer: app.pointer };
    app.drawTools = true; // v5.12.3: teach live = the real board with the drawing tools open
    app.coachTool = 'move';
    enterWorkspace();
  };
  $('#hubStartPracticeBtn').onclick = () => {
    stopAi(); stopPuzzle();
    app.room.online = false;
    app.mode = 'practice';
    app.setupMode = false;
    app.playerA = $('#hubNameInput').value.trim() || 'ผู้เล่น A';
    enterWorkspace();
  };
  $('#hubCreateOnlineBtn').onclick = () => createOnlineRoom({ mode: 'practice' });
  $('#hubMatchBtn').onclick = openMatchCreateModal;
  $('#hubSetupBtn').onclick = () => {
    stopAi(); stopPuzzle();
    app.room.online = false;
    app.mode = 'practice';
    app.setupMode = true;
    enterWorkspace();
  };
  $('#hubImportBtn').onclick = () => openTxtModal('import');
  // v5.6.2: join form (Enter in either field submits); name is required, code is 6 characters
  $('#hubJoinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = requireName($('#hubNameInput'), $('#hubNameError'));
    if (!name) return;
    const code = $('#hubCodeInput').value.trim().toUpperCase();
    if (!code) { $('#hubCodeInput').focus(); return toast('กรุณากรอกรหัสห้อง หรือกดสแกน QR', 'err'); }
    joinOnlineRoom(code, name, $('#hubJoinObserver').checked ? 'observer' : 'player');
  });
  $('#hubNameInput').addEventListener('input', () => {
    if ($('#hubNameInput').value.trim()) {
      $('#hubNameInput').classList.remove('is-invalid');
      $('#hubNameError').classList.add('hidden');
    }
  });
  $('#hubCodeInput').addEventListener('input', () => {
    const el = $('#hubCodeInput');
    const clean = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (clean !== el.value) el.value = clean;
  });
  $('#hubScanBtn').onclick = () => openQrScanner((code) => {
    $('#hubCodeInput').value = code;
    openDirectJoinDialog(code);
  });
  $('#hubRulesBtn').onclick = openRulesModal;

  $('#hubResumeBtn').onclick = () => {
    const saved = loadSavedSession();
    if (saved) resumeSavedRoom(saved);
  };
  $('#hubForgetBtn').onclick = () => { clearSavedSession(); checkResumeCard(); };

  // Topbar events
  $('#backHubBtn').onclick = leaveToHub;
  $('#goOnlineBtn').onclick = () => createOnlineRoom({ mode: 'practice', fromCurrentBoard: true });
  $('#inviteBtn').onclick = openInviteModal;
  $('#membersBtn').onclick = openMembersModal;
  $('#meetBtn').onclick = () => {
    if (app.room.meetUrl && /^https:\/\//i.test(app.room.meetUrl)) window.open(app.room.meetUrl, '_blank', 'noopener');
    else openInviteModal();
  };
  $('#setupTopBtn').onclick = toggleSetupMode;
  $('#txtTopBtn').onclick = () => openTxtModal('export');
  $('#moreTopBtn').onclick = openMoreModal;

  // Claim Host button when Host is offline > 30s
  $('#claimHostBtn').onclick = () => wsSend({ type: 'seat_action', action: 'claim_host' });

  // Coach mode & drawing tools
  $('#coachToggleBtn').onclick = toggleCoachMode;
  $('#mobCoachBtn').onclick = toggleCoachMode;
  $$('[data-ctool]').forEach(b => b.onclick = () => {
    app.coachTool = b.dataset.ctool;
    $$('[data-ctool]').forEach(x => x.classList.toggle('active', x === b));
    renderAll();
  });
  $$('[data-ccolor]').forEach(b => b.onclick = () => {
    app.coachColor = b.dataset.ccolor;
    $$('[data-ccolor]').forEach(x => x.classList.toggle('active', x === b));
  });
  if ($('#playHereBtn')) $('#playHereBtn').onclick = playFromHere;
  $('#annoUndoBtn').onclick = () => {
    const k = nodeKey();
    if (app.annoUndo[k]?.length) {
      app.annotationSets[k] = app.annoUndo[k].pop();
      pushAnnotations();
    }
  };
  $('#annoClearBtn').onclick = () => {
    app.annotationSets[nodeKey()] = [];
    pushAnnotations();
  };

  // Setup tools
  $$('[data-stool]').forEach(b => b.onclick = () => {
    app.setupTool = b.dataset.stool;
    $$('[data-stool]').forEach(x => x.classList.toggle('active', x === b));
  });
  $('#setupClearBtn').onclick = () => { app.board = Array(32).fill(0); renderBoard(); };
  $('#setupDoneBtn').onclick = () => {
    const turn = $('#setupTurnSelect').value;
    stopPuzzle({ keepBoard: true }); // a new position is no longer the puzzle
    app.setupMode = false;
    if (app.room.online) {
      wsSend({ type: 'reset_board', board: app.board.slice(), turn });
    } else {
      app.turn = turn;
      app.lines = { main: Core.newLine('main', 'แนวหลัก', app.board, turn) };
      app.activeLineId = 'main';
      app.pointer = -1;
      app.lastMove = null;
      app.status = 'playing';
      app.result = '';
      renderAll();
    }
    toast('ตั้งตำแหน่งหมากเรียบร้อย', 'ok');
  };

  // Left Rail Icon Quick Controls
  if ($('#railPaletteBtn')) $('#railPaletteBtn').onclick = () => {
    const next = PALETTE_ORDER[(PALETTE_ORDER.indexOf(activePalette()) + 1) % PALETTE_ORDER.length];
    if (choosePalette(next)) toast(app.room.online ? `เปลี่ยนสีตัวหมากทั้งห้องเป็น ${PALETTE_NAMES[next]}` : 'เปลี่ยนชุดสีตัวหมากแล้ว');
  };
  if ($('#railHintsBtn')) $('#railHintsBtn').onclick = () => {
    if (app.mode === 'match') return toast('โหมดแข่งขันปิดจุดช่วยเดิน', 'err');
    setMoveHints(!app.moveHints);
    $('#railHintsBtn').classList.toggle('active', app.moveHints);
    renderBoard();
    toast(app.moveHints ? 'เปิดจุดช่วยเดินแล้ว' : 'ปิดจุดช่วยเดินแล้ว');
  };
  if ($('#railFocusBtn')) $('#railFocusBtn').onclick = () => {
    app.matchFocus = !app.matchFocus;
    $('#railFocusBtn').classList.toggle('active', app.matchFocus);
    applyThemeAndPalette();
    toast(app.matchFocus ? 'เปิดโหมดลื่นไหลแล้ว (ลดเอฟเฟกต์)' : 'ปิดโหมดลื่นไหลแล้ว');
  };
  if ($('#railFlipBtn')) $('#railFlipBtn').onclick = () => {
    app.manualFlip = true;
    app.flipped = !app.flipped;
    renderAll();
  };

  // Board controls & 3 Separate Game Decision Buttons
  const doUndo = () => {
    if (app.pendingCapture) { app.pendingCapture = null; app.selected = null; app.legalTargets = []; renderBoard(); return; }
    // v5.13.3: online, "ย้อนตา" steps back on this screen at once, like the ‹ button (the server
    // follows with the step number, v5.12.1). It used to wait for the server and step from
    // wherever the server was, so a few quick taps on a slow connection showed nothing and
    // then landed several moves back, often at the start.
    if (app.room.online) jumpHistoryStep(-1);
    else if (puzzleActive() && !app.coachMode.active) puzzleUndo(); // v5.10
    else if (aiActive() && !app.coachMode.active) aiUndo(() => jumpHistoryStep(-1)); // v5.9: back to the student's turn
    else jumpHistoryStep(-1);
  };
  const doFlip = () => { app.manualFlip = true; app.flipped = !app.flipped; renderAll(); };
  $('#undoBtn').onclick = doUndo;
  $('#mobUndoBtn').onclick = doUndo;
  $('#mobFlipBtn').onclick = doFlip;
  // v5.6.3 (item 4): on phones the move history is a half-height bottom sheet; the board shrinks
  // above it so it stays visible while stepping through moves.
  $('#mobHistoryBtn').onclick = () => setHistorySheet(!document.body.classList.contains('mobile-history-open'));
  $('#closeMobileHistoryBtn').onclick = () => setHistorySheet(false);

  $('#deskNewGameBtn').onclick = confirmNewGame;
  $('#bannerResetBtn').onclick = confirmNewGame;
  $('#bannerTxtBtn').onclick = () => openTxtModal('export');
  $('#deskDrawBtn').onclick = confirmDraw;
  $('#mobDrawBtn').onclick = confirmDraw;
  $('#deskResignBtn').onclick = confirmResign;

  // Online Draw Responses & Match Ready
  $('#acceptDrawBtn').onclick = () => wsSend({ type: 'decision', kind: 'accept-draw' });
  $('#declineDrawBtn').onclick = () => wsSend({ type: 'decision', kind: 'decline-draw' });
  $('#withdrawDrawBtn').onclick = () => wsSend({ type: 'decision', kind: 'withdraw-draw' });
  $('#readyMatchBtn').onclick = () => wsSend({ type: 'seat_action', action: 'ready' });
  $('#startMatchBtn').onclick = () => wsSend({ type: 'seat_action', action: 'start_match' });

  // Replay Controls
  $('#navStartBtn').onclick = () => jumpHistoryIndex(0);
  $('#navPrevBtn').onclick = () => jumpHistoryStep(-1);
  $('#navNextBtn').onclick = () => jumpHistoryStep(1);
  $('#navEndBtn').onclick = () => jumpHistoryIndex(Core.buildHistoryPath(app.lines, viewLineId()).length);
  $('#historySlider').oninput = (e) => jumpHistoryIndex(Number(e.target.value));
  $('#navPlayBtn').onclick = () => {
    if (app.replayTimer) {
      clearInterval(app.replayTimer); app.replayTimer = null; $('#navPlayBtn').innerHTML = ico('play'); return;
    }
    const path = Core.buildHistoryPath(app.lines, viewLineId());
    if (!path.length) return;
    if (Number($('#historySlider').value) >= path.length) jumpHistoryIndex(0);
    $('#navPlayBtn').innerHTML = ico('pause');
    app.replayTimer = setInterval(() => {
      const cur = Number($('#historySlider').value);
      if (cur >= path.length) {
        clearInterval(app.replayTimer); app.replayTimer = null; $('#navPlayBtn').innerHTML = ico('play'); return;
      }
      jumpHistoryIndex(cur + 1);
    }, 780);
  };

  // Move comment & badge editor
  const saveMeta = (badgeVal) => {
    const lid = viewLineId(), ptr = viewPointer();
    const m = app.lines[lid]?.moves[ptr];
    if (!m) return;
    if (badgeVal !== undefined) m.badge = m.badge === badgeVal ? '' : badgeVal;
    m.comment = $('#moveCommentInput').value.trim();
    renderHistory();
    if (app.room.online && isPrivileged()) {
      wsSend({ type: 'move_meta', lineId: lid, pointer: ptr, comment: m.comment, badge: m.badge });
    }
    toast('บันทึกหมายเหตุตาเดินแล้ว', 'ok');
  };
  $('#saveMoveCommentBtn').onclick = () => saveMeta();
  $$('.badge-opt').forEach(b => b.onclick = () => saveMeta(b.dataset.badge));

  // Player Name Editing on Top & Bottom Player Bars
  const triggerSeatRename = (barPos) => {
    const side = (barPos === 'top') ? (app.flipped ? 'red' : 'black') : (app.flipped ? 'black' : 'red');
    if (!canEditSeatName(side)) return;
    const sideLabel = side === 'red' ? 'ฝ่าย A' : 'ฝ่าย B';
    openRenameModal({
      side,
      currentName: getSeatDisplayName(side),
      title: `✎ แก้ไขชื่อผู้เล่น (${sideLabel})`
    });
  };
  $('#topEditNameBtn').onclick = (e) => { e.stopPropagation(); triggerSeatRename('top'); };
  $('#botEditNameBtn').onclick = (e) => { e.stopPropagation(); triggerSeatRename('bot'); };
  $('#topName').onclick = () => triggerSeatRename('top');
  $('#botName').onclick = () => triggerSeatRename('bot');
  $('#hubNameInput').addEventListener('change', () => {
    const v = $('#hubNameInput').value.trim();
    if (v) localStorage.setItem(NAME_KEY, v);
  });

  window.addEventListener('resize', () => { updateBoardSize(); if (app.screen === 'game') renderAll({ skipBoard: true }); });
  window.addEventListener('orientationchange', () => setTimeout(() => { updateBoardSize(); if (app.screen === 'game') renderAll(); }, 180));

  // Reconnect WebSocket immediately when mobile returns from background
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && app.room.online) {
      if (!app.room.ws || app.room.ws.readyState !== WebSocket.OPEN) {
        app.room.reconnectAttempts = 0;
        connectRoomWS();
      } else {
        wsSend({ type: 'ping', clientTime: Date.now() });
      }
    }
  });

  bindBoardPointer();
  bindAnnotationPointer();
  bindLongPressTips();
}

function setHistorySheet(open) {
  document.body.classList.toggle('mobile-history-open', open);
  $('#closeMobileHistoryBtn').classList.toggle('hidden', !open);
  $('#mobHistoryBtn').setAttribute('aria-expanded', String(open));
  requestAnimationFrame(() => {
    updateBoardSize();
    renderBoard();
    const cur = $('#movesList .move-btn.active');
    if (open && cur) cur.scrollIntoView({ block: 'nearest' });
  });
}

// v5.6.3 (item 9): icon-only buttons (top bar, coach tools) show their label on long-press (touch);
// mouse users get the native title tooltip. A long-press does not also click the button.
function bindLongPressTips() {
  let timer = null, bubble = null, shownFor = null;
  const hide = () => { clearTimeout(timer); timer = null; if (bubble) { bubble.remove(); bubble = null; } };
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const btn = e.target.closest('[data-tip]');
    if (!btn) return;
    hide();
    timer = setTimeout(() => {
      bubble = document.createElement('div');
      bubble.className = 'tip-bubble';
      bubble.textContent = btn.dataset.tip;
      document.body.appendChild(bubble);
      const r = btn.getBoundingClientRect();
      const bw = bubble.offsetWidth;
      const left = Math.max(6, Math.min(window.innerWidth - bw - 6, r.left + r.width / 2 - bw / 2));
      const below = r.top < 90;
      bubble.style.left = left + 'px';
      bubble.style.top = (below ? r.bottom + 8 : r.top - bubble.offsetHeight - 8) + 'px';
      shownFor = btn;
      if (navigator.vibrate && app.soundOn) try { navigator.vibrate(8); } catch (_) {}
    }, 480);
  }, { passive: true });
  ['pointerup', 'pointercancel', 'scroll'].forEach(t => document.addEventListener(t, () => {
    clearTimeout(timer); timer = null;
    if (bubble) setTimeout(hide, 900);
  }, { passive: true, capture: true }));
  document.addEventListener('click', (e) => {
    if (shownFor && e.target.closest('[data-tip]') === shownFor) { e.preventDefault(); e.stopPropagation(); }
    shownFor = null;
  }, true);
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-tip]')) e.preventDefault(); });
}

// ================= BOOT & AUTO-REJOIN =================
async function boot() {
  const savedLocalName = localStorage.getItem(NAME_KEY);
  if (savedLocalName && $('#hubNameInput')) {
    $('#hubNameInput').value = savedLocalName;
    app.playerA = savedLocalName;
  }

  // L11: version labels come from Core.APP_VERSION
  const shortVer = 'v' + Core.APP_VERSION.split('.').slice(0, 2).join('.');
  document.querySelectorAll('.ver-tag').forEach(el => { el.textContent = 'v' + Core.APP_VERSION; });
  document.title = `นครตรัง หมากฮอส ${shortVer}`;

  buildBoardGrid();
  applyThemeAndPalette();
  bindEvents();
  setupPWA();
  setInterval(renderClocks, 200);
  checkResumeCard();

  // Phase 2.7 (item 29): tell the error reporter the app started, and what to attach to a report.
  // Only role / room code / mode / screen — never names or tokens.
  window.NTReport?.ready(() => ({
    version: Core.APP_VERSION,
    role: app.room.online ? (app.room.me?.role || 'joining') : 'local',
    room: app.room.online ? app.room.code : '',
    mode: app.mode,
    screen: app.screen
  }), Core.APP_VERSION);

  // v5.17: homework from the teacher (?hw=...) and a student's result opened on the teacher's device (?hwr=...)
  const qs = new URLSearchParams(location.search);
  if (qs.get('hw')) {
    history.replaceState(null, '', location.pathname);
    if (openHomeworkLink(qs.get('hw'))) return;
  }
  if (qs.get('hwr')) {
    history.replaceState(null, '', location.pathname);
    receiveResult(qs.get('hwr'));
    return;
  }

  // v5.10: a puzzle link from a teacher (?pz=...) opens Puzzle Drill straight away
  const pzCode = new URLSearchParams(location.search).get('pz');
  if (pzCode) {
    history.replaceState(null, '', location.pathname); // keep the address bar short; puzzles are saved
    if (openPuzzleLink(pzCode)) return;
  }

  // Phase 2.5 Auto-Rejoin on Page Refresh / Deep Link (?room=XXXXXX)
  const urlRoom = (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase();
  const saved = loadSavedSession();

  if (urlRoom) {
    $('#hubCodeInput').value = urlRoom;
    if (saved && saved.code === urlRoom) {
      const ok = await resumeSavedRoom(saved, { silentFail: true });
      if (ok) return;
    }
    setTimeout(() => openDirectJoinDialog(urlRoom), 100);
  }
}

boot();
