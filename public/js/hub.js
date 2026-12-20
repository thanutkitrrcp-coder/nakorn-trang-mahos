// ============================================================================
// NAKORN TRANG MAHOS — Hub helpers (v5.6.2): required name, QR scan-to-join, rules & how-to
// ============================================================================
import { $, NAME_KEY, toast, escapeHtml, openModal, closeModal } from './state.js';

const CODE_RE = /^[A-Z0-9]{6}$/;

// ---------------------------------------------------------------------------
// Name: must be typed before joining (no shared default like "ผู้เล่น")
// ---------------------------------------------------------------------------
export function requireName(input, errorEl) {
  const name = String(input?.value || '').trim().slice(0, 40);
  if (!name) {
    input?.classList.add('is-invalid');
    errorEl?.classList.remove('hidden');
    input?.focus();
    toast('กรุณาใส่ชื่อของคุณก่อนเข้าห้อง', 'err');
    return '';
  }
  input.classList.remove('is-invalid');
  errorEl?.classList.add('hidden');
  localStorage.setItem(NAME_KEY, name);
  if ($('#hubNameInput') && $('#hubNameInput') !== input) $('#hubNameInput').value = name;
  return name;
}

// ---------------------------------------------------------------------------
// Room code from a scanned QR: the invite link (/?room=CODE) or a bare code
// ---------------------------------------------------------------------------
export function roomCodeFromQr(raw) {
  const text = String(raw || '').trim();
  try {
    const url = new URL(text);
    const code = (url.searchParams.get('room') || '').trim().toUpperCase();
    if (CODE_RE.test(code)) return code;
  } catch (_) {}
  const bare = text.toUpperCase();
  return CODE_RE.test(bare) ? bare : '';
}

// ---------------------------------------------------------------------------
// QR scanner: camera + BarcodeDetector where the browser has it (Chrome/Android,
// Edge, Samsung Internet). Elsewhere (e.g. iPhone Safari) explain how to use the
// phone's own camera app, which opens the invite link straight into the room.
// ---------------------------------------------------------------------------
let scanStream = null;
let scanTimer = 0;

function stopScan() {
  if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
  if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
}

function openScanFallback(reason) {
  openModal(`
    <div class="modal-head"><h3>📷 สแกน QR เข้าห้อง</h3><button class="btn btn-sm close-modal">×</button></div>
    ${reason ? `<p class="scan-note">${escapeHtml(reason)}</p>` : ''}
    <ol class="rules-list">
      <li>เปิดแอป <b>กล้อง</b> ของโทรศัพท์</li>
      <li>ส่องไปที่ QR Code บนจอของครู</li>
      <li>แตะลิงก์ที่ขึ้นมา แอปจะเปิดหน้าเข้าห้องให้ทันที</li>
    </ol>
    <p class="scan-note">หรือพิมพ์รหัสห้อง 6 ตัวที่อยู่ใต้ QR ลงในช่อง "รหัสห้อง"</p>
    <div class="modal-actions"><button class="btn btn-primary close-modal">เข้าใจแล้ว</button></div>
  `);
}

// v5.17: opts { parse, title, hint, wrong } lets the same scanner read other QR codes (homework results).
export async function openQrScanner(onCode, opts = {}) {
  const parse = opts.parse || roomCodeFromQr;
  const canDetect = 'BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia;
  if (!canDetect) return openScanFallback('เบราว์เซอร์นี้สแกนในแอปไม่ได้ ใช้กล้องของโทรศัพท์แทนได้เลย');

  let detector;
  try {
    const formats = await window.BarcodeDetector.getSupportedFormats?.();
    if (formats && !formats.includes('qr_code')) throw new Error('no qr');
    detector = new window.BarcodeDetector({ formats: ['qr_code'] });
  } catch (_) {
    return openScanFallback('เบราว์เซอร์นี้สแกนในแอปไม่ได้ ใช้กล้องของโทรศัพท์แทนได้เลย');
  }

  openModal(`
    <div class="modal-head"><h3>${escapeHtml(opts.title || '📷 สแกน QR เข้าห้อง')}</h3><button class="btn btn-sm close-modal" id="scanCloseX">×</button></div>
    <div class="scan-box"><video id="scanVideo" playsinline muted></video><div class="scan-frame"></div></div>
    <p class="scan-note" id="scanStatus">${escapeHtml(opts.hint || 'ส่องกล้องไปที่ QR Code บนจอของครู')}</p>
    <div class="modal-actions"><button class="btn close-modal">ยกเลิก</button></div>
  `);
  // Stop the camera however the dialog is closed
  const root = $('#modalRoot');
  const observer = new MutationObserver(() => {
    if (!root.querySelector('#scanVideo')) { stopScan(); observer.disconnect(); }
  });
  observer.observe(root, { childList: true });

  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (_) {
    observer.disconnect();
    return openScanFallback('เปิดกล้องไม่ได้ (อาจยังไม่ได้อนุญาตให้ใช้กล้อง)');
  }
  const video = $('#scanVideo');
  if (!video) { stopScan(); return; }
  video.srcObject = scanStream;
  try { await video.play(); } catch (_) {}

  const tick = async () => {
    scanTimer = 0;
    if (!scanStream || !$('#scanVideo')) return;
    try {
      const found = await detector.detect(video);
      for (const f of found) {
        const code = parse(f.rawValue);
        if (code) {
          stopScan();
          observer.disconnect();
          closeModal();
          onCode(code);
          return;
        }
        if (f.rawValue && $('#scanStatus')) $('#scanStatus').textContent = opts.wrong || 'QR นี้ไม่ใช่ลิงก์เข้าห้อง ลองสแกน QR ของห้องอีกครั้ง';
      }
    } catch (_) {}
    scanTimer = setTimeout(tick, 250);
  };
  tick();
}

// ---------------------------------------------------------------------------
// Rules & how-to (from the locked rules spec in mahos-core.js)
// ---------------------------------------------------------------------------
export function openRulesModal() {
  openModal(`
    <div class="modal-head"><h3>📖 กติกาและวิธีเล่น</h3><button class="btn btn-sm close-modal">×</button></div>
    <div class="rules-body">
      <h4>กติกาหมากฮอสไทย (นครตรัง)</h4>
      <ul class="rules-list">
        <li>กระดาน 8×8 เล่นเฉพาะช่องสีเข้ม ฝ่ายละ 8 ตัว <b>ฝ่าย A (แดง) เดินก่อน</b></li>
        <li><b>เบี้ย</b> เดินเฉียงไปข้างหน้าทีละ 1 ช่อง และกินไปข้างหน้าเท่านั้น</li>
        <li><b>บังคับกิน</b> ถ้ามีตัวที่กินได้ต้องกิน และถ้ากินต่อได้ต้องกินต่อให้หมดในตาเดียว</li>
        <li>เบี้ยที่ไปถึงแถวสุดท้ายฝั่งตรงข้ามจะกลายเป็น <b>ฮอส</b> และจบตาทันที (กินต่อไม่ได้ในตานั้น)</li>
        <li><b>ฮอส</b> เดินและกินแนวเฉียงได้หลายช่อง เมื่อกินต้องลงช่องที่ติดหลังตัวที่ถูกกินทันที</li>
        <li><b>ชนะ</b> เมื่อกินหมากอีกฝ่ายหมด หรืออีกฝ่ายไม่มีตาเดิน</li>
        <li><b>เสมอ</b> เมื่อเดินครบ 32 ตา (ฝ่ายละ 16) โดยไม่มีการเดินเบี้ย การกิน หรือการเลื่อนเป็นฮอส หรือเมื่อตำแหน่งเดิมเกิดซ้ำ 3 ครั้ง</li>
      </ul>
      <h4>นักเรียน: เข้าห้องของครู</h4>
      <ul class="rules-list">
        <li>ใส่ชื่อจริงของคุณ แล้วใส่รหัสห้อง 6 ตัวที่ครูให้ หรือกด "สแกน QR เข้าห้อง"</li>
        <li>แตะหมากที่จะเดิน แล้วแตะช่องปลายทาง (หรือลากหมากไปวาง) ตัวที่เดินได้จะมีจุดบอกทาง</li>
        <li>ถ้าหลุดจากห้อง กด "กลับเข้าห้อง" ที่หน้าแรกได้เลย</li>
      </ul>
      <h4>ครู: เปิดห้องเรียน</h4>
      <ul class="rules-list">
        <li>กด "สร้างห้องออนไลน์" แล้วกด "เชิญ" เพื่อแสดง QR Code และรหัสห้องให้นักเรียน</li>
        <li>"สอนสดบนกระดาน" ใช้วาดลูกศรและอธิบายบนกระดาน "ตั้งกระดาน / โจทย์" ใช้จัดตำแหน่งโจทย์ฝึก</li>
      </ul>
    </div>
    <div class="modal-actions"><button class="btn btn-primary close-modal">ปิด</button></div>
  `);
}
