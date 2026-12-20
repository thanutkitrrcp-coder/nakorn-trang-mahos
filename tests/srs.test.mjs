// ============================================================================
// NAKORN TRANG MAHOS — Spaced review + daily set tests (v5.16)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { recordAttempt, buildDailySet, finishDaily, currentStreak, doneToday, dueIds, addDays, dayOf } from '../public/js/srs.js';

const at = (day, h = 10) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, h); };

test('SR-01 boxes: right first time moves up, a mistake goes back to tomorrow', () => {
  let r = recordAttempt(null, { clean: true, ms: 9000, now: at('2026-12-20') });
  assert.deepEqual([r.box, r.due, r.ok, r.fail, r.bestMs], [1, '2026-12-21', 1, 0, 9000]);
  r = recordAttempt(r, { clean: true, ms: 5000, now: at('2026-12-21') });
  assert.deepEqual([r.box, r.due, r.bestMs], [2, '2026-12-24', 5000]);
  r = recordAttempt(r, { clean: true, now: at('2026-12-24') });
  assert.equal(r.due, '2026-12-31');
  r = recordAttempt(r, { clean: false, now: at('2026-12-31') });
  assert.deepEqual([r.box, r.due, r.fail, r.bestMs], [1, '2027-01-01', 1, 5000]);
  for (let i = 0; i < 9; i++) r = recordAttempt(r, { clean: true, now: at('2027-01-01') });
  assert.equal(r.box, 5);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(dayOf(at('2026-12-20', 23)), '2026-12-20');
});

test('SR-02 daily set: due reviews first (most overdue), then my mistakes, then the next level', () => {
  const stats = {
    b1: { box: 1, due: '2026-12-19', last: '2026-12-18T03:00:00Z' },
    b2: { box: 2, due: '2026-12-15', last: '2026-12-12T03:00:00Z' },
    b3: { box: 3, due: '2027-01-05', last: '2026-12-19T03:00:00Z' },
    gone: { box: 1, due: '2026-12-01' }
  };
  const pools = { mine: ['m1', 'm2'], levels: [['b1', 'b2', 'b3', 'n1'], ['n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8']] };
  const set = buildDailySet({ stats, pools, today: '2026-12-20' });
  assert.deepEqual(set.ids, ['b2', 'b1', 'm1', 'm2', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
  assert.equal(set.review, 2);
  assert.deepEqual(dueIds(stats, '2026-12-20'), ['gone', 'b2', 'b1']);
  const set2 = buildDailySet({ stats, pools, today: '2026-12-20', solved: new Set(['m1', 'n1']) });
  assert.deepEqual(set2.ids.slice(2, 5), ['m2', 'n2', 'n3']);
});

test('SR-03 streak counts days in a row with the set finished', () => {
  let d = { day: '2026-12-20', ids: ['a'] };
  d = finishDaily(d, '2026-12-20');
  assert.equal(d.streak, 1);
  assert.equal(finishDaily(d, '2026-12-20'), d);
  d = finishDaily({ ...d, day: '2026-12-21' }, '2026-12-21');
  assert.equal(d.streak, 2);
  assert.equal(currentStreak(d, '2026-12-22'), 2);
  assert.equal(currentStreak(d, '2026-12-23'), 0);
  d = finishDaily({ ...d, day: '2026-12-24' }, '2026-12-24');
  assert.equal(d.streak, 1);
  const stats = { a: { last: at('2026-12-24').toISOString() } };
  assert.deepEqual(doneToday({ ids: ['a', 'b'] }, stats, '2026-12-24'), ['a']);
});
