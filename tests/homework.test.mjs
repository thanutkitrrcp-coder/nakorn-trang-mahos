// ============================================================================
// NAKORN TRANG MAHOS — Homework link / result code / team book tests (v5.17)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Core from '../public/mahos-core.js';
import { BUILTIN_PUZZLES } from '../public/js/puzzles-builtin.js';
import { makePuzzle } from '../public/js/puzzle.js';
import { encodeQrMatrix } from '../public/js/qr.js';
import { encodeHomework, decodeHomework, encodeResult, decodeResult, resultCodeFromText, addHomework, addResult, homeworkReport, emptyBook, scoreOf } from '../public/js/homework.js';

const own = makePuzzle({ board: Core.initialBoard(), turn: 'red', solution: [[25, 21]], title: 'โจทย์ครู ส่งกิน' });

test('HW-01 homework link keeps order, refs and the teacher\'s own puzzles; fits a QR', () => {
  const refs = BUILTIN_PUZZLES.slice(0, 20).map(b => ({ ref: b.id }));
  const items = [refs[0], { puzzle: own }, ...refs.slice(1)];
  const code = encodeHomework({ id: 'abc123', title: 'การบ้านสัปดาห์ที่ 3', items });
  const hw = decodeHomework(code);
  assert.equal(hw.id, 'abc123');
  assert.equal(hw.title, 'การบ้านสัปดาห์ที่ 3');
  assert.equal(hw.items.length, 21);
  assert.equal(hw.items[0].ref, BUILTIN_PUZZLES[0].id);
  assert.equal(hw.items[1].puzzle.id, own.id);
  assert.equal(hw.items[2].ref, BUILTIN_PUZZLES[1].id);
  const link = 'https://nakorn-trang-mahos.thanutkitrrcp.workers.dev/?hw=' + code;
  assert.ok(encodeQrMatrix(link), 'homework link must fit in one QR code');
  assert.throws(() => decodeHomework('xyz'), /การบ้าน/);
});

test('HW-02 result code round trip, checksum and link form', () => {
  const code = encodeResult({ hwId: 'abc123', name: 'ด.ช.ต้น | ป.5', marks: [2, 1, 0, 2], secs: 312.4, streak: 3 });
  const r = decodeResult(code);
  assert.deepEqual(r, { hwId: 'abc123', name: 'ด.ช.ต้น ป.5', marks: [2, 1, 0, 2], secs: 312, streak: 3 });
  assert.equal(resultCodeFromText('https://x.dev/?hwr=' + code), code);
  assert.equal(resultCodeFromText(code), code);
  // change one mark → refused
  const bad = Buffer.from(Buffer.from(code, 'base64url').toString('latin1').replace('|2102|', '|2222|'), 'latin1').toString('base64url');
  assert.throws(() => decodeResult(bad), /ถูกแก้ไข|ไม่ถูกต้อง/);
  assert.ok(encodeQrMatrix('https://nakorn-trang-mahos.thanutkitrrcp.workers.dev/?hwr=' + code));
});

test('HW-03 team book: same student replaces, report finds the hard puzzles', () => {
  let book = addHomework(emptyBook(), { id: 'abc123', title: 'การบ้าน', n: 3, at: '2026-12-20' });
  ({ book } = addResult(book, { hwId: 'abc123', name: 'ต้น', marks: [2, 0, 1], secs: 100, streak: 1 }));
  ({ book } = addResult(book, { hwId: 'abc123', name: 'ฝน', marks: [2, 1, 2], secs: 90, streak: 0 }));
  const again = addResult(book, { hwId: 'abc123', name: ' ต้น ', marks: [2, 2, 1], secs: 80, streak: 2 });
  assert.equal(again.replaced, true);
  book = again.book;
  const rep = homeworkReport(book, 'abc123');
  assert.deepEqual(rep.rows.map(r => r.name), ['ต้น', 'ฝน']); // same points: faster first
  assert.deepEqual(rep.items.map(x => x.notClean), [0, 1, 1]);
  assert.deepEqual(scoreOf([2, 1, 0]), { solved: 2, clean: 1, n: 3, points: 3, max: 6 });
});
