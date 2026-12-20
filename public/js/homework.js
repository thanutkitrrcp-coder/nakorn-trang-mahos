// ============================================================================
// NAKORN TRANG MAHOS — Homework links + result codes + team book (v5.17)
// Pure functions (no DOM, no localStorage), tested in Node. No accounts and no server:
//   teacher → student: a link / QR with the puzzles (/?hw=...)
//   student → teacher: a short result code / QR (/?hwr=...) that the teacher scans or pastes
//   the teacher's "สมุดทีม" keeps the results on the teacher's own device only.
// ============================================================================
import { base64urlEncode, base64urlDecode, puzzleChunk, puzzleFromChunk } from './puzzle.js';

export const HW_MAX_ITEMS = 24;
const ID_RE = /^[a-z0-9]{4,10}$/;
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f|~,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function newHomeworkId(rnd = Math.random) {
  let s = '';
  for (let i = 0; i < 6; i++) s += '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(rnd() * 36)];
  return s;
}

function hash36(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36).padStart(4, '0').slice(-4);
}

// ---------------------------------------------------------------- teacher → student
// items: [{ ref: 'h101' }] for puzzles built into the app, or [{ puzzle }] for the teacher's own.
// Text: "H1|id|title|ref,ref,...~P1|...~P1|..." (own puzzles after the "~").
export function encodeHomework({ id, title, items }) {
  const list = items.slice(0, HW_MAX_ITEMS);
  // keep the order: a ref is "h101", an own puzzle is "#0", "#1" (its place after the "~")
  const own = [];
  const order = list.map(it => {
    if (it.ref) return clean(it.ref, 12);
    own.push(puzzleChunk(it.puzzle));
    return '#' + (own.length - 1);
  });
  const head = ['H1', id, clean(title, 60), order.join(',')].join('|');
  return base64urlEncode([head, ...own].join('~'));
}

// Returns { id, title, items: [{ ref } | { puzzle }] }; resolving refs is up to the app.
export function decodeHomework(code) {
  let text;
  try { text = base64urlDecode(String(code || '').trim()); } catch (_) { throw new Error('ลิงก์การบ้านไม่ถูกต้องหรือไม่ครบ'); }
  const [head, ...own] = text.split('~');
  const f = head.split('|');
  if (f[0] !== 'H1' || !ID_RE.test(f[1] || '')) throw new Error('ลิงก์การบ้านไม่ถูกต้องหรือไม่ครบ');
  const items = [];
  for (const tok of String(f[3] || '').split(',').slice(0, HW_MAX_ITEMS)) {
    if (/^#\d+$/.test(tok)) {
      const p = puzzleFromChunk(own[Number(tok.slice(1))]);
      if (p) items.push({ puzzle: p });
    } else if (/^[a-z0-9_-]{1,12}$/i.test(tok)) items.push({ ref: tok });
  }
  if (!items.length) throw new Error('การบ้านนี้ไม่มีโจทย์');
  return { id: f[1], title: clean(f[2], 60) || 'การบ้าน', items };
}

// ---------------------------------------------------------------- student → teacher
// marks: one digit per puzzle: 2 = right first time, 1 = solved after a mistake or hint,
// 0 = answer shown or not done. Text: "R1|hwId|name|marks|seconds|streak|check".
export const MARK = { CLEAN: 2, SOLVED: 1, MISSED: 0 };

export function encodeResult({ hwId, name, marks, secs = 0, streak = 0 }) {
  const body = ['R1', hwId, clean(name, 30) || 'นักเรียน', marks.map(m => (m === 2 || m === 1 ? m : 0)).join(''),
    Math.max(0, Math.round(secs)), Math.max(0, Math.round(streak))].join('|');
  return base64urlEncode(body + '|' + hash36(body));
}

export function decodeResult(code) {
  let text;
  try { text = base64urlDecode(String(code || '').trim()); } catch (_) { throw new Error('รหัสผลการบ้านไม่ถูกต้อง'); }
  const f = text.split('|');
  if (f.length !== 7 || f[0] !== 'R1' || !ID_RE.test(f[1]) || !/^[012]{1,24}$/.test(f[3])) throw new Error('รหัสผลการบ้านไม่ถูกต้อง');
  if (hash36(f.slice(0, 6).join('|')) !== f[6]) throw new Error('รหัสผลการบ้านไม่ครบหรือถูกแก้ไข');
  const marks = f[3].split('').map(Number);
  return { hwId: f[1], name: f[2], marks, secs: Number(f[4]) || 0, streak: Number(f[5]) || 0 };
}

// A result code from a scanned QR: the link /?hwr=CODE or the bare code.
export function resultCodeFromText(raw) {
  const text = String(raw || '').trim();
  try { const u = new URL(text); const c = u.searchParams.get('hwr'); if (c) return c.trim(); } catch (_) {}
  return /^[A-Za-z0-9_-]{8,200}$/.test(text) ? text : '';
}

export function scoreOf(marks) {
  const solved = marks.filter(m => m > 0).length;
  const clean1 = marks.filter(m => m === 2).length;
  return { solved, clean: clean1, n: marks.length, points: marks.reduce((a, m) => a + m, 0), max: marks.length * 2 };
}

// ---------------------------------------------------------------- the teacher's team book
// book = { homeworks: { id: { title, n, at } }, results: [{ hwId, name, marks, secs, streak, at }] }
export function emptyBook() { return { homeworks: {}, results: [] }; }

export function addHomework(book, { id, title, n, at }) {
  const b = { homeworks: { ...(book?.homeworks || {}) }, results: (book?.results || []).slice() };
  b.homeworks[id] = { title, n, at };
  return b;
}

// The same student sending the same homework again replaces the older result.
export function addResult(book, res, at = new Date().toISOString()) {
  const b = { homeworks: { ...(book?.homeworks || {}) }, results: (book?.results || []).slice() };
  const key = (r) => r.hwId + '\u0000' + r.name.trim().toLowerCase();
  const i = b.results.findIndex(r => key(r) === key(res));
  const rec = { ...res, name: String(res.name || '').trim(), at };
  const replaced = i >= 0;
  if (replaced) b.results[i] = rec; else b.results.push(rec);
  if (!b.homeworks[res.hwId]) b.homeworks[res.hwId] = { title: 'การบ้าน ' + res.hwId, n: res.marks.length, at };
  return { book: b, replaced };
}

// One homework: students best first, and for each puzzle how many did not get it right first time.
export function homeworkReport(book, hwId) {
  const rows = (book?.results || []).filter(r => r.hwId === hwId)
    .map(r => ({ ...r, score: scoreOf(r.marks) }))
    .sort((a, b) => b.score.points - a.score.points || a.secs - b.secs || a.name.localeCompare(b.name, 'th'));
  const n = Math.max(book?.homeworks?.[hwId]?.n || 0, ...rows.map(r => r.marks.length));
  const items = Array.from({ length: n }, (_, k) => ({
    item: k + 1,
    missed: rows.filter(r => !(r.marks[k] > 0)).length,
    notClean: rows.filter(r => r.marks[k] !== 2).length
  }));
  return { rows, items };
}
