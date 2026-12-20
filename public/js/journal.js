// ============================================================================
// NAKORN TRANG MAHOS — "สมุดเกมของฉัน" logic (v5.15)
// Pure functions (no DOM, no localStorage), tested in Node. Games played on this device are kept as
// TXT v2.0 text with a few facts (who, result, my side). A backup file carries the whole training
// record of this device (games, puzzles, reviews) to another device or keeps it safe.
// ============================================================================

export const GAMES_KEY = 'ntmto_games';
export const GAMES_MAX = 60;
export const BACKUP_HEADER = 'NAKORN TRANG MAHOS • BACKUP v1';

// Everything a backup carries. Arrays of records are merged by id (or key); the rest is copied
// only where this device has nothing yet.
export const BACKUP_KEYS = {
  ntmto_games: 'id',
  ntmto_mypuzzles: 'id',
  ntmto_puzzles: 'id',
  ntmto_reviews: 'key',
  ntmto_ext_games: 'id',
  ntmto_puzzles_done: 'set',
  ntmto_pz_stats: 'map',
  ntmto_daily: 'value',
  ntmto_homework: 'id',
  ntmto_team: 'value',
  ntmto_ai: 'value',
  ntmto_player_name: 'value'
};

// "ฝ่าย A ชนะ ..." → red, "ฝ่าย B ชนะ ..." → black, "เสมอ ..." → draw, else ''
export function outcomeOf(result) {
  const r = String(result || '');
  if (/เสมอ/.test(r)) return 'draw';
  if (/ฝ่าย A ชนะ/.test(r)) return 'red';
  if (/ฝ่าย B ชนะ/.test(r)) return 'black';
  return '';
}

// W / D / L for the person on this device, or '' when unknown (no side, or game not finished)
export function myResult(outcome, mySide) {
  if (!outcome || !mySide) return '';
  if (outcome === 'draw') return 'D';
  return outcome === mySide ? 'W' : 'L';
}

// Insert or replace (same id) and keep the newest `max` games, newest last.
export function upsertGame(list, rec, max = GAMES_MAX) {
  const out = (Array.isArray(list) ? list : []).filter(g => g && g.id !== rec.id);
  out.push(rec);
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return out.slice(-max);
}

// Totals per kind; games against the computer also per level.
export function journalStats(games) {
  const blank = () => ({ n: 0, W: 0, D: 0, L: 0 });
  const st = { all: blank(), ai: blank(), room: blank(), local: blank(), levels: {} };
  for (const g of games || []) {
    const bump = (o) => { o.n++; if (o[g.my] != null) o[g.my]++; };
    bump(st.all);
    if (st[g.kind]) bump(st[g.kind]);
    if (g.kind === 'ai' && g.level) bump(st.levels[g.level] || (st.levels[g.level] = blank()));
  }
  return st;
}

// ---------------------------------------------------------------- backup file
// read(key) → the stored string or null
export function makeBackup(read, now = new Date()) {
  const data = {};
  for (const key of Object.keys(BACKUP_KEYS)) {
    const raw = read(key);
    if (raw == null) continue;
    try { data[key] = JSON.parse(raw); } catch (_) { data[key] = raw; }
  }
  return BACKUP_HEADER + '\n' + JSON.stringify({ at: now.toISOString(), data });
}

export function readBackup(text) {
  const src = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!src.startsWith(BACKUP_HEADER)) throw new Error('ไม่ใช่ไฟล์สำรองข้อมูลของแอปนี้');
  let body;
  try { body = JSON.parse(src.slice(BACKUP_HEADER.length)); } catch (_) { throw new Error('ไฟล์สำรองข้อมูลเสียหรือไม่ครบ'); }
  if (!body || typeof body.data !== 'object' || !body.data) throw new Error('ไฟล์สำรองข้อมูลไม่มีข้อมูล');
  return body;
}

// Merge one key: returns the value to store (JSON-ready) or undefined to leave it as it is.
export function mergeKey(key, current, incoming) {
  const how = BACKUP_KEYS[key];
  if (!how || incoming == null) return undefined;
  if (how === 'set') {
    if (!Array.isArray(incoming)) return undefined;
    return [...new Set([...(Array.isArray(current) ? current : []), ...incoming])];
  }
  if (how === 'map') {
    if (typeof incoming !== 'object' || Array.isArray(incoming)) return undefined;
    const out = { ...(current && typeof current === 'object' ? current : {}) };
    for (const [id, v] of Object.entries(incoming)) {
      const mine = out[id];
      // keep the record that was practised most recently
      if (!mine || String(v?.last || '') > String(mine.last || '')) out[id] = v;
    }
    return out;
  }
  if (how === 'value') return current == null ? incoming : undefined;
  if (!Array.isArray(incoming)) return undefined;
  const out = Array.isArray(current) ? current.slice() : [];
  const seen = new Set(out.map(x => x && x[how]));
  for (const x of incoming) if (x && x[how] != null && !seen.has(x[how])) { out.push(x); seen.add(x[how]); }
  return out;
}
