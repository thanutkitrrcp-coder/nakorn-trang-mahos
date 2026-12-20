// ============================================================================
// NAKORN TRANG MAHOS — Spaced review + daily set (v5.16)
// Pure functions (no DOM, no localStorage), tested in Node.
// Every puzzle attempt moves the puzzle between "boxes" (Leitner): solved right the first time →
// next box, seen again later (1, 3, 7, 14, 30 days); a mistake, a hint or the answer → box 1,
// seen again tomorrow. The daily set = puzzles due for review first, then new ones.
// ============================================================================

export const INTERVAL_DAYS = [0, 1, 3, 7, 14, 30];
export const DAILY_SIZE = 10;
export const DAILY_REVIEW_MAX = 7;

// Local calendar day as YYYY-MM-DD (a school day, not UTC)
export function dayOf(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + n));
}
function daysBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
}

// One attempt. clean = solved with no wrong move, no hint, no answer shown.
// Returns the new record { box, due, ok, fail, last, bestMs }.
export function recordAttempt(prev, { clean, ms = 0, now = new Date() }) {
  const today = dayOf(now);
  const p = prev || { box: 0, ok: 0, fail: 0 };
  const box = clean ? Math.min(INTERVAL_DAYS.length - 1, (p.box || 0) + 1) : 1;
  const rec = {
    box,
    due: addDays(today, INTERVAL_DAYS[box]),
    ok: (p.ok || 0) + (clean ? 1 : 0),
    fail: (p.fail || 0) + (clean ? 0 : 1),
    last: now.toISOString()
  };
  const best = clean && ms > 0 ? (p.bestMs ? Math.min(p.bestMs, ms) : ms) : p.bestMs;
  if (best) rec.bestMs = Math.round(best);
  return rec;
}

// Ids due today or earlier, most overdue first (only ids in `known`, when given).
export function dueIds(stats, today, known = null) {
  return Object.entries(stats || {})
    .filter(([id, s]) => s && s.due && s.due <= today && (!known || known.has(id)))
    .sort((a, b) => a[1].due.localeCompare(b[1].due) || (a[1].box || 0) - (b[1].box || 0))
    .map(([id]) => id);
}

// The set for today. pools: { mine: [ids], levels: [[ids of level 1], [level 2], ...] }
// New puzzles: my own mistakes first, then the first level that still has unseen puzzles.
// `solved` = ids solved before (older versions kept only that): not offered again as new.
export function buildDailySet({ stats, pools, today, size = DAILY_SIZE, solved = null }) {
  const known = new Set([...(pools.mine || []), ...(pools.levels || []).flat(), ...(pools.extra || [])]);
  const review = dueIds(stats, today, known).slice(0, DAILY_REVIEW_MAX);
  const ids = [...review];
  const seen = (id) => !!(stats && stats[id]) || !!(solved && solved.has(id));
  const fill = (list) => { for (const id of list || []) { if (ids.length >= size) return; if (!seen(id) && !ids.includes(id)) ids.push(id); } };
  fill(pools.mine);
  for (const lv of pools.levels || []) fill(lv);
  return { day: today, ids, review: review.length };
}

// Streak of days in a row with the daily set finished. daily = { day, ids, streak, lastDone }
export function finishDaily(daily, today) {
  if (!daily || daily.lastDone === today) return daily;
  const cont = daily.lastDone && daysBetween(daily.lastDone, today) === 1;
  return { ...daily, lastDone: today, streak: cont ? (daily.streak || 0) + 1 : 1 };
}
export function currentStreak(daily, today) {
  if (!daily || !daily.lastDone) return 0;
  const gap = daysBetween(daily.lastDone, today);
  return gap <= 1 ? (daily.streak || 0) : 0;
}

// Which of today's set were practised today.
export function doneToday(daily, stats, today) {
  return (daily?.ids || []).filter(id => stats?.[id]?.last && dayOf(stats[id].last) === today);
}
