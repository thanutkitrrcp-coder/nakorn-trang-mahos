// ============================================================================
// NAKORN TRANG MAHOS — Automated Rules & Notation Test Suite (TC-01 .. TC-08)
// Run with: npm test   (or: node --test tests/core.test.mjs)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Core from '../public/mahos-core.js';

const { P } = Core;

function emptyBoard() {
  return Array(32).fill(P.EMPTY);
}

function playSeq(board, startTurn, pairs) {
  const lines = { main: Core.newLine('main', 'แนวหลัก', board, startTurn) };
  let lineId = 'main';
  let ptr = -1;
  let curBoard = board.slice();
  let curTurn = startTurn;
  for (const [from, to] of pairs) {
    const res = Core.applyMoveToLines(lines, lineId, ptr, [from, to]);
    assert.equal(res.ok, true, `Expected legal move ${from + 1}-${to + 1}: ${res.message || ''}`);
    lineId = res.lineId;
    ptr = res.pointer;
    curBoard = res.board;
    curTurn = res.turn;
  }
  const chrono = Core.chronologyMoves(lines, lineId, ptr);
  const outcome = Core.rulesOutcome(curBoard, curTurn, chrono);
  return { lines, lineId, ptr, board: curBoard, turn: curTurn, chrono, outcome };
}

test('TC-01: บังคับกิน (Forced Capture) ปฏิเสธการเดินปกติเมื่อมีตากิน', () => {
  const b = emptyBoard();
  b[17] = P.RED;
  b[14] = P.BLACK;
  b[24] = P.RED;

  assert.equal(Core.validateCompleteMove(b, 'red', [24, 20]).ok, false);

  const cap = Core.validateCompleteMove(b, 'red', [17, 10]);
  assert.equal(cap.ok, true);
  assert.deepEqual(cap.captured, [14]);
  assert.equal(cap.notation, '18x11');
  assert.equal(cap.turnAfter, 'black');
});

test('TC-02: กินหลายต่อ (Multi-Capture) นับเป็น 1 Ply และบังคับกินจนสุดสาย', () => {
  const b = emptyBoard();
  b[25] = P.RED;
  b[22] = P.BLACK;
  b[14] = P.BLACK;

  assert.equal(Core.validateCompleteMove(b, 'red', [25, 18]).ok, false);

  const lines = { main: Core.newLine('main', 'แนวหลัก', b, 'red') };
  const res = Core.applyMoveToLines(lines, 'main', -1, [25, 18, 9]);
  assert.equal(res.ok, true);
  assert.equal(lines.main.moves.length, 1);
  assert.deepEqual(res.move.captured, [22, 14]);
  assert.equal(res.board[22], P.EMPTY);
  assert.equal(res.board[14], P.EMPTY);
  assert.equal(res.board[9], P.RED);
  assert.equal(res.turn, 'black');
  assert.equal(res.move.notation, '26x19x10');
});

test('TC-03: เบี้ยกินเข้าแถวฮอสต้องเปลี่ยนเป็นฮอสและหยุดทันที (ไม่กินต่อ)', () => {
  const b = emptyBoard();
  b[9] = P.RED;
  b[6] = P.BLACK;
  b[7] = P.BLACK;

  assert.equal(Core.validateCompleteMove(b, 'red', [9, 2, 11]).ok, false);

  const promo = Core.validateCompleteMove(b, 'red', [9, 2]);
  assert.equal(promo.ok, true);
  assert.equal(promo.promoted, true);
  assert.equal(promo.board[2], P.RED_KING);
  assert.equal(promo.board[7], P.BLACK);
  assert.equal(promo.notation, '10x3H');
  assert.equal(promo.turnAfter, 'black');
});

test('TC-04: ฮอสกินระยะไกล (Flying Capture) ลงจอดได้เฉพาะช่องถัดจากตัวที่ถูกกินทันที 1 ช่อง', () => {
  const b = emptyBoard();
  b[28] = P.RED_KING;
  b[17] = P.BLACK;

  assert.equal(Core.validateCompleteMove(b, 'red', [28, 10]).ok, false);
  assert.equal(Core.validateCompleteMove(b, 'red', [28, 7]).ok, false);

  const ok = Core.validateCompleteMove(b, 'red', [28, 14]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.captured, [17]);
  assert.equal(ok.board[14], P.RED_KING);
  assert.equal(ok.notation, '29x15');
});

test('TC-05: รีเซ็ตตัวนับกฎ 16 ก้าวทันทีเมื่อเดินเบี้ยหรือกินหมาก', () => {
  const b = emptyBoard();
  b[0] = P.RED_KING;
  b[28] = P.RED;
  b[31] = P.BLACK_KING;

  const afterKings = playSeq(b, 'red', [
    [0, 4], [31, 27],
    [4, 8], [27, 23],
    [8, 12], [23, 19]
  ]);
  assert.equal(afterKings.outcome.done, false);
  assert.equal(afterKings.outcome.count16, 6);

  const pawnMove = Core.applyMoveToLines(afterKings.lines, afterKings.lineId, afterKings.ptr, [28, 24]);
  assert.equal(pawnMove.ok, true);
  const chrono = Core.chronologyMoves(afterKings.lines, pawnMove.lineId, pawnMove.pointer);
  assert.equal(Core.rulesAuditTimeline(chrono).count16, 0);
});

test('TC-06: เสมออัตโนมัติเมื่อเดินฮอสครบ 32 Ply (ฝ่ายละ 16 ก้าว) โดยไม่กิน/ไม่เดินเบี้ย', () => {
  const b = emptyBoard();
  b[4] = P.RED_KING;
  b[15] = P.BLACK_KING;

  const redCycle = [4, 8, 12, 16, 20, 16, 12, 8];
  const blackCycle = [15, 11, 7, 3, 7, 11];
  const seq32 = [];
  for (let k = 0; k < 16; k++) {
    seq32.push([redCycle[k % 8], redCycle[(k + 1) % 8]]);
    seq32.push([blackCycle[k % 6], blackCycle[(k + 1) % 6]]);
  }

  const at31 = playSeq(b, 'red', seq32.slice(0, 31));
  assert.equal(at31.outcome.done, false);
  assert.equal(at31.outcome.count16, 31);

  const at32 = playSeq(b, 'red', seq32);
  assert.equal(at32.outcome.done, true);
  assert.equal(at32.outcome.reason, '16steps');
  assert.equal(at32.outcome.count16, 32);
});

test('TC-07: เสมออัตโนมัติเมื่อตำแหน่งกระดานและฝ่ายเดินซ้ำครบ 3 ครั้ง', () => {
  const b = emptyBoard();
  b[0] = P.RED_KING;
  b[31] = P.BLACK_KING;

  assert.notEqual(Core.positionKey(b, 'red'), Core.positionKey(b, 'black'));

  const seqRep = [
    [0, 4], [31, 27], [4, 0], [27, 31],
    [0, 4], [31, 27], [4, 0], [27, 31]
  ];
  const at2 = playSeq(b, 'red', seqRep.slice(0, 4));
  assert.equal(at2.outcome.done, false);
  assert.equal(at2.outcome.repeat, 2);

  const at3 = playSeq(b, 'red', seqRep);
  assert.equal(at3.outcome.done, true);
  assert.equal(at3.outcome.reason, 'repetition');
  assert.equal(at3.outcome.repeat, 3);
});

test('TC-08: ชนะทับกฎเสมอ (ตาที่ 32 ปิดทางจนอีกฝ่ายไม่มีตาเดินต้องตัดสินชนะ)', () => {
  const b = emptyBoard();
  b[2] = P.RED_KING;
  b[11] = P.RED_KING;
  b[14] = P.RED;
  b[17] = P.RED;
  b[20] = P.RED_KING;
  b[3] = P.BLACK_KING;

  const red2 = [20, 16, 12, 8, 4, 0, 5, 1, 6, 9, 13, 16, 20, 13, 6, 10];
  const seqWinOn32 = [];
  let bk = 3;
  for (let k = 0; k < 15; k++) {
    const nextBk = bk === 3 ? 7 : 3;
    seqWinOn32.push([bk, nextBk]);
    bk = nextBk;
    seqWinOn32.push([red2[k], red2[k + 1]]);
  }
  seqWinOn32.push([7, 3]);
  seqWinOn32.push([2, 7]);

  const res = playSeq(b, 'black', seqWinOn32);
  assert.equal(res.outcome.count16, 32);
  assert.equal(res.outcome.done, true);
  assert.equal(res.outcome.reason, 'win');
  assert.equal(res.outcome.result, 'ฝ่าย A ชนะ');
});

test('TXT v2.0: รองรับแนวเดินย่อยตั้งแต่ตาแรก (parentPointer = -1) และเส้นปากกา pen()', () => {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  const m1 = Core.applyMoveToLines(lines, 'main', -1, [24, 20], { badge: '★', comment: 'เปิดเกมมาตรฐาน' });
  const m2 = Core.applyMoveToLines(lines, 'main', m1.pointer, [7, 11]);
  Core.applyMoveToLines(lines, 'main', m2.pointer, [20, 16]);

  const v1 = Core.applyMoveToLines(lines, 'main', -1, [25, 21], { comment: 'แนวแยกตาแรก' });
  Core.applyMoveToLines(lines, v1.lineId, v1.pointer, [7, 11]);

  const penStroke = {
    id: 'pen1',
    type: 'pen',
    color: 'red',
    points: [{ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }, { x: 0.5, y: 0.6 }]
  };

  const txt = Core.serializeTxtV2({
    title: 'ทดสอบ Phase 2.5',
    playerA: 'ครูเอ',
    playerB: 'นักเรียนบี',
    goal: 'เปิดเกม',
    result: '-',
    notes: 'บันทึกครบ',
    lines,
    annotationSets: { 'main@0': [penStroke] }
  });

  assert.match(txt, /1\. 25-21★ \{เปิดเกมมาตรฐาน\} \(1\. 26-22 \{แนวแยกตาแรก\} 8-12\) 1\.\.\. 8-12/);
  assert.match(txt, /pen\(100,200;300,400;500,600, red\)/);

  const parsed = Core.parseTrainingText(txt);
  assert.equal(parsed.format, 'TXT2');
  assert.equal(parsed.lines.main.moves.length, 3);
  const subLines = Object.values(parsed.lines).filter(l => l.id !== 'main');
  assert.equal(subLines.length, 1);
  assert.equal(subLines[0].parentPointer, -1);
  assert.equal(subLines[0].moves[0].notation, '26-22');

  const restoredPen = (parsed.annotationSets['main@0'] || []).find(a => a.type === 'pen');
  assert.ok(restoredPen);
  assert.equal(restoredPen.color, 'red');
  assert.equal(restoredPen.points.length, 3);
});

test('TXT v1.0: ยังคงนำเข้าไฟล์เวอร์ชันเก่าได้ 100%', () => {
  const legacyPayload = {
    title: 'เกมเก่า v1',
    playerA: 'นักกีฬา 1',
    playerB: 'นักกีฬา 2',
    lines: { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') }
  };
  const raw = 'NAKORN TRANG MAHOS TRAINING ONLINE • TXT v1.0\n[DATA_JSON]\n' + JSON.stringify(legacyPayload);
  const parsed = Core.parseTrainingText(raw);
  assert.equal(parsed.format, 'TXT1');
  assert.equal(parsed.title, 'เกมเก่า v1');
});

// ============================================================================
// v5.6 Phase 2.6 regression tests
// ============================================================================
test('M5: id แนวเดินย่อยไม่ซ้ำ แม้สร้างหลายสายในมิลลิวินาทีเดียว', () => {
  const lines = {};
  for (let i = 0; i < 5000; i++) {
    const id = Core.newLineId(lines);
    assert.equal(lines[id], undefined);
    assert.match(id, /^[A-Za-z0-9_-]{1,40}$/);
    lines[id] = true;
  }
});

test('H1: safeId/safeAnnKey ปฏิเสธ HTML และชื่อที่ชน Object.prototype', () => {
  assert.equal(Core.isSafeId('v_abc-1'), true);
  assert.equal(Core.isSafeId('"><img>'), false);
  assert.equal(Core.isSafeId('__proto__'), false);
  assert.equal(Core.isSafeId('constructor'), false);
  assert.equal(Core.safeAnnKey('main@-1'), 'main@-1');
  assert.equal(Core.safeAnnKey('x"y@1'), '');
  assert.equal(Core.safeColor('red'), 'red');
  assert.equal(Core.safeColor('red)"/><script>'), 'gold');
  const clean = Core.sanitizeAnnotations([{ id: '"><svg onload=1>', type: 'arrow', color: 'x', x1: 0, y1: 0, x2: 1, y2: 1 }]);
  assert.match(clean[0].id, /^[A-Za-z0-9_-]+$/);
});

test('M7: rebuildLinesFromInput เล่นซ้ำทุกตาและตัดตาที่ผิดกติกา/ข้อมูลปลอมทิ้ง', () => {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  let r = Core.applyMoveToLines(lines, 'main', -1, [24, 20]);
  r = Core.applyMoveToLines(lines, 'main', 0, [7, 11]);
  const raw = Core.compactLines(lines);
  raw.main.moves[1].afterBoard = Array(32).fill(0);
  raw.main.moves.push({ path: [0, 31] });
  raw.__proto__ = { parentLineId: 'main', parentPointer: 0, moves: [] };
  const { lines: out } = Core.rebuildLinesFromInput(raw);
  assert.equal(out.main.moves.length, 2);
  assert.deepEqual(out.main.moves[1].afterBoard, lines.main.moves[1].afterBoard);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
});

test('M2: compactLines/hydrateLines ตัด beforeBoard แล้วสร้างคืนได้ตรงเดิม', () => {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  Core.applyMoveToLines(lines, 'main', -1, [24, 20]);
  Core.applyMoveToLines(lines, 'main', 0, [7, 11]);
  const compact = Core.compactLines(lines);
  assert.ok(compact.main.moves.every(m => !m.beforeBoard));
  assert.ok(JSON.stringify(compact).length < JSON.stringify(lines).length);
  const back = Core.hydrateLines(JSON.parse(JSON.stringify(compact)));
  assert.deepEqual(back.main.moves.map(m => m.beforeBoard), lines.main.moves.map(m => m.beforeBoard));
});

test('L12: TXT v5.3 เดิมที่แนวย่อยต่อจากตาสุดท้าย ต้องแตกเป็นแนวย่อย ไม่ต่อท้ายแนวหลัก', () => {
  const parsed = Core.parseTrainingText('1. 25-21 (8-12)');
  assert.equal(parsed.lines.main.moves.length, 1);
  const branches = Object.values(parsed.lines).filter(l => l.id !== 'main');
  assert.equal(branches.length, 1);
  assert.equal(branches[0].parentPointer, 0);
  assert.deepEqual(branches[0].moves[0].path, [7, 11]);
});

test('L13: ข้อความวาดที่มีขึ้นบรรทัดใหม่ไม่ทำให้ไฟล์ TXT เสีย', () => {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  const txt = Core.serializeTxtV2({
    lines,
    annotationSets: { 'main@-1': [{ id: 'a1', type: 'text', color: 'red', x: 0.56, y: 0.44, text: 'บรรทัดแรก\n[NOTE]\nบรรทัดสอง' }] }
  });
  const parsed = Core.parseTrainingText(txt);
  assert.equal(parsed.annotationSets['main@-1'][0].text, 'บรรทัดแรก [NOTE] บรรทัดสอง');
  assert.equal(parsed.notes, '');
});

test('H1: TXT v1.0 ที่มี id/สีอันตรายถูกล้างก่อนใช้งาน', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const obj = {
    lines: {
      main: { id: 'main', baseBoard: Core.initialBoard(), baseTurn: 'red', moves: [{ path: [24, 20] }] },
      [evil]: { id: evil, name: 'v', parentLineId: 'main', parentPointer: -1, moves: [{ path: [25, 21] }] }
    },
    annotationSets: { 'main@0': [{ id: evil, type: 'circle', color: evil, cx: 0.5, cy: 0.5, r: 0.1 }], [evil + '@0']: [{ type: 'circle' }] }
  };
  const text = 'NAKORN TRANG MAHOS TRAINING ONLINE • TXT v1.0\n[DATA_JSON]\n' + JSON.stringify(obj);
  const parsed = Core.parseTrainingText(text);
  for (const id of Object.keys(parsed.lines)) assert.match(id, /^[A-Za-z0-9_-]+$/);
  assert.equal(Object.keys(parsed.lines).length, 2);
  assert.deepEqual(Object.keys(parsed.annotationSets), ['main@0']);
  assert.equal(parsed.annotationSets['main@0'][0].color, 'gold');
});
