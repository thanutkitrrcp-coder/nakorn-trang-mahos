// ============================================================================
// NAKORN TRANG MAHOS — Club athlete records (v5.18, Phase 3)
// Pure functions (no DOM, no localStorage, no fetch), used by the app AND the server, tested in Node.
// A student's device that has been linked with the PIN from the teacher sends its training record
// to the club store. Only the teacher can read it back. What is sent is the training record the
// device already keeps (games, reviews, puzzle practice, homework); nothing else.
// ============================================================================

// key → how records are identified. 'id'/'key' = array of records with that id field,
// 'map' = object of per-puzzle records, 'set' = array of ids, 'value' = kept as one value.
export const SYNC_KEYS = {
  ntmto_games: 'id',
  ntmto_reviews: 'key',
  ntmto_mypuzzles: 'id',
  ntmto_homework: 'id',
  ntmto_pz_stats: 'map',
  ntmto_puzzles_done: 'set',
  ntmto_daily: 'value'
};

// Most records the club keeps per athlete and per key (newest kept)
export const SERVER_CAPS = {
  ntmto_games: 200,
  ntmto_reviews: 120,
  ntmto_mypuzzles: 300,
  ntmto_homework: 100,
  ntmto_pz_stats: 3000,
  ntmto_puzzles_done: 3000
};

export const PROFILE_LIMITS = { nickname: 30, fullName: 80, classroom: 30, note: 300, guardian: 80, consentNote: 120 };
export const PIN_LENGTH = 6;
export const SYNC_MAX_BYTES = 900 * 1024;

// ---------------------------------------------------------------- what changed on the device
// A short signature per record: when it changes, the record is sent again.
function recSig(how, rec) {
  if (rec == null) return '';
  if (how === 'map') return String(rec.last || '') + '|' + (rec.box ?? '') + '|' + (rec.ok ?? '') + '|' + (rec.fail ?? '');
  try { return String(JSON.stringify(rec).length) + ':' + (rec.at || rec.last || '') + ':' + (rec.plies ?? '') + ':' + (rec.result ?? '') + ':' + (Array.isArray(rec.marks) ? rec.marks.join('') : ''); } catch (_) { return '?'; }
}

function parse(raw) {
  if (raw == null) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

// read(key) → stored string or null. sent = { key: { recordId: sig } | sig } from the last
// successful sync. Returns { data, next, count }: data = only what is new or changed,
// next = the `sent` to keep once the server has accepted data.
export function buildDelta(read, sent = {}) {
  const data = {};
  const next = {};
  let count = 0;
  for (const [key, how] of Object.entries(SYNC_KEYS)) {
    const v = parse(read(key));
    if (v == null) continue;
    const before = sent[key];
    if (how === 'id' || how === 'key') {
      if (!Array.isArray(v)) continue;
      const seen = (before && typeof before === 'object') ? before : {};
      const mark = {};
      const out = [];
      for (const r of v) {
        if (!r || r[how] == null) continue;
        const id = String(r[how]);
        const s = recSig(how, r);
        mark[id] = s;
        if (seen[id] !== s) out.push(r);
      }
      next[key] = mark;
      if (out.length) { data[key] = out; count += out.length; }
    } else if (how === 'map') {
      if (typeof v !== 'object' || Array.isArray(v)) continue;
      const seen = (before && typeof before === 'object') ? before : {};
      const mark = {};
      const out = {};
      let n = 0;
      for (const [id, r] of Object.entries(v)) {
        const s = recSig(how, r);
        mark[id] = s;
        if (seen[id] !== s) { out[id] = r; n++; }
      }
      next[key] = mark;
      if (n) { data[key] = out; count += n; }
    } else {
      const s = JSON.stringify(v);
      next[key] = s.length + ':' + hashStr(s);
      if (before !== next[key]) { data[key] = v; count++; }
    }
  }
  return { data, next, count };
}

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------- server side merge
function recTime(r) { return String(r?.at || r?.last || ''); }

// Merge what a device sent into what the club already has for one key. Records with the same id
// are replaced by the incoming one (a game saved again when it ended, homework with more marks).
export function mergeSynced(key, current, incoming) {
  const how = SYNC_KEYS[key];
  if (!how || incoming == null) return current;
  const cap = SERVER_CAPS[key] || 500;
  if (how === 'id' || how === 'key') {
    if (!Array.isArray(incoming)) return current;
    const map = new Map();
    for (const r of Array.isArray(current) ? current : []) if (r && r[how] != null) map.set(String(r[how]), r);
    for (const r of incoming) if (r && typeof r === 'object' && r[how] != null) map.set(String(r[how]), r);
    return [...map.values()].sort((a, b) => recTime(a).localeCompare(recTime(b))).slice(-cap);
  }
  if (how === 'map') {
    if (typeof incoming !== 'object' || Array.isArray(incoming)) return current;
    const out = { ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}) };
    for (const [id, r] of Object.entries(incoming)) {
      if (!r || typeof r !== 'object' || String(id).length > 40) continue;
      const mine = out[id];
      if (!mine || recTime(r) >= recTime(mine)) out[id] = r;
    }
    const ids = Object.keys(out);
    if (ids.length > cap) {
      ids.sort((a, b) => recTime(out[a]).localeCompare(recTime(out[b])));
      for (const id of ids.slice(0, ids.length - cap)) delete out[id];
    }
    return out;
  }
  if (how === 'set') {
    if (!Array.isArray(incoming)) return current;
    return [...new Set([...(Array.isArray(current) ? current : []), ...incoming.filter(x => typeof x === 'string' && x.length <= 40)])].slice(-cap);
  }
  return incoming;
}

// ---------------------------------------------------------------- profile checks
export function cleanText(v, max) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Returns { ok, profile } or { ok:false, message }. Only the fields the club needs for training.
export function cleanProfile(input, { requireNickname = true } = {}) {
  const p = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const f of ['nickname', 'fullName', 'classroom', 'note']) {
    if (f in p) out[f] = cleanText(p[f], PROFILE_LIMITS[f]);
  }
  if ('birthYear' in p) {
    const y = Number(p.birthYear);
    // Buddhist (2540+) or Common Era years are both accepted; stored as entered
    out.birthYear = Number.isInteger(y) && ((y >= 1990 && y <= 2100) || (y >= 2533 && y <= 2643)) ? y : null;
  }
  if ('consent' in p) {
    const c = p.consent;
    if (c && typeof c === 'object' && cleanText(c.guardian, PROFILE_LIMITS.guardian) && /^\d{4}-\d{2}-\d{2}$/.test(String(c.date || ''))) {
      out.consent = { guardian: cleanText(c.guardian, PROFILE_LIMITS.guardian), date: String(c.date), note: cleanText(c.note, PROFILE_LIMITS.consentNote) };
    } else {
      out.consent = null;
    }
  }
  if (requireNickname && !out.nickname) return { ok: false, message: 'กรุณาใส่ชื่อเล่นของนักกีฬา' };
  if ('nickname' in out && !out.nickname) return { ok: false, message: 'ชื่อเล่นว่างไม่ได้' };
  return { ok: true, profile: out };
}

// ---------------------------------------------------------------- what the teacher sees
const blank = () => ({ n: 0, W: 0, D: 0, L: 0 });

export function builtinLevelOf(id) {
  const m = /^h(\d)\d\d$/.exec(String(id || ''));
  return m ? Number(m[1]) : 0;
}

function dayOfIso(iso) { return String(iso || '').slice(0, 10); }

// data = { key: value } as stored by the club for one athlete. today = 'YYYY-MM-DD'.
export function athleteSummary(data = {}, today = new Date().toISOString().slice(0, 10)) {
  const games = Array.isArray(data.ntmto_games) ? data.ntmto_games : [];
  const g = { all: blank(), ai: blank(), room: blank(), local: blank(), levels: {} };
  for (const x of games) {
    const bump = (o) => { o.n++; if (o[x.my] != null) o[x.my]++; };
    bump(g.all);
    if (g[x.kind]) bump(g[x.kind]);
    if (x.kind === 'ai' && x.level) bump(g.levels[x.level] || (g.levels[x.level] = blank()));
  }
  const aiTop = Object.keys(g.levels).map(Number).filter(l => g.levels[l].W > 0).sort((a, b) => b - a)[0] || 0;

  // Game reviews: accuracy of the side that was checked (one-side reviews only)
  const reviews = (Array.isArray(data.ntmto_reviews) ? data.ntmto_reviews : [])
    .filter(r => r && Array.isArray(r.sides) && r.sides.length === 1 && r.summary?.[r.sides[0]])
    .map(r => ({ at: r.at, title: r.title, ...r.summary[r.sides[0]] }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const acc = reviews.map(r => Number(r.accuracy)).filter(Number.isFinite);
  const avg = (a) => (a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length) : null);

  // Puzzles
  const stats = data.ntmto_pz_stats && typeof data.ntmto_pz_stats === 'object' ? data.ntmto_pz_stats : {};
  const pz = { tried: 0, ok: 0, fail: 0, mastered: 0, due: 0, levels: {}, mine: 0, mineTried: 0 };
  for (const [id, s] of Object.entries(stats)) {
    if (!s) continue;
    pz.tried++;
    pz.ok += s.ok || 0;
    pz.fail += s.fail || 0;
    if ((s.box || 0) >= 4) pz.mastered++;
    if (s.due && s.due <= today) pz.due++;
    const lv = builtinLevelOf(id);
    if (lv) {
      const L = pz.levels[lv] || (pz.levels[lv] = { tried: 0, ok: 0, fail: 0 });
      L.tried++; L.ok += s.ok || 0; L.fail += s.fail || 0;
    }
  }
  const mine = Array.isArray(data.ntmto_mypuzzles) ? data.ntmto_mypuzzles : [];
  pz.mine = mine.length;
  pz.mineTried = mine.filter(p => p && stats[p.id]).length;
  const solvedSet = Array.isArray(data.ntmto_puzzles_done) ? data.ntmto_puzzles_done.length : 0;
  pz.solvedEver = Math.max(solvedSet, Object.values(stats).filter(s => s && s.ok > 0).length);
  pz.rate = pz.ok + pz.fail ? Math.round(100 * pz.ok / (pz.ok + pz.fail)) : null;

  // Streak (same rule as srs.currentStreak, without importing it into the server)
  const daily = data.ntmto_daily;
  let streak = 0;
  if (daily && daily.lastDone) {
    const gap = Math.round((Date.parse(today) - Date.parse(daily.lastDone)) / 86400000);
    streak = gap <= 1 ? (daily.streak || 0) : 0;
  }

  // Homework
  const hw = (Array.isArray(data.ntmto_homework) ? data.ntmto_homework : []).map(h => {
    const marks = Array.isArray(h.marks) ? h.marks : [];
    return { id: h.id, title: h.title, n: h.n || marks.length, done: marks.filter(m => m != null).length, clean: marks.filter(m => m === 2).length, at: h.at };
  });

  // Days with any practice in the last 14 days
  const days = new Set();
  for (const x of games) days.add(dayOfIso(x.at));
  for (const s of Object.values(stats)) if (s?.last) days.add(dayOfIso(s.last));
  const since = new Date(Date.parse(today) - 13 * 86400000).toISOString().slice(0, 10);
  const active14 = [...days].filter(d => d && d >= since && d <= today).length;
  const lastActive = [...days].filter(Boolean).sort().pop() || '';

  return {
    games: g, aiTop,
    reviews: { n: reviews.length, avg: avg(acc), recent: avg(acc.slice(-5)), list: reviews.slice(-10) },
    puzzles: pz, streak, homework: hw, active14, lastActive
  };
}
