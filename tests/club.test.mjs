// ============================================================================
// NAKORN TRANG MAHOS — Club store tests (v5.18, Phase 3). Plain Node: npm test
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { makeCtx } from './helpers/fake-do.mjs';

register('./helpers/cf-hooks.mjs', import.meta.url);
const { ClubStore, sha256Hex } = await import('../src/club.js');
const Club = await import('../public/js/club.js');

const CODE = 'TEST-CODE-ABCD-2345';
const HASH = await sha256Hex(CODE);

function newStore() {
  const ctx = makeCtx();
  return { ctx, store: new ClubStore(ctx, { CLUB_SETUP_HASH: HASH }) };
}
async function call(store, method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await store.fetch(new Request('https://club.internal/api/club' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: res.status, data: await res.json() };
}
async function teacher(store) {
  const r = await call(store, 'POST', '/setup', { body: { code: CODE.toLowerCase().replace(/-/g, ' '), password: 'kru-secret-1' } });
  assert.equal(r.data.ok, true);
  return r.data.token;
}
async function athlete(store, t, extra = {}) {
  const r = await call(store, 'POST', '/athletes', { token: t, body: { nickname: 'บอส', fullName: 'ด.ช. ทดสอบ', classroom: 'ป.5/1', birthYear: 2558, consent: { guardian: 'แม่', date: '2026-12-01' }, ...extra } });
  assert.equal(r.data.ok, true);
  assert.match(r.data.pin, /^\d{6}$/);
  return r.data;
}

test('setup needs the right code; then login works and wrong passwords are counted', async () => {
  const { store } = newStore();
  assert.equal((await call(store, 'GET', '/status')).data.ready, false);
  assert.equal((await call(store, 'POST', '/setup', { body: { code: 'WRNG-WRNG-WRNG-WRNG', password: 'abcdefgh' } })).status, 403);
  assert.equal((await call(store, 'POST', '/setup', { body: { code: CODE, password: 'short' } })).status, 400);
  const t = await teacher(store);
  const st = await call(store, 'GET', '/status', { token: t });
  assert.deepEqual([st.data.ready, st.data.teacher], [true, true]);
  assert.equal((await call(store, 'POST', '/login', { body: { password: 'nope-nope' } })).status, 403);
  const ok = await call(store, 'POST', '/login', { body: { password: 'kru-secret-1' } });
  assert.equal(ok.data.ok, true);
  for (let i = 0; i < 8; i++) await call(store, 'POST', '/login', { body: { password: 'x' + i } });
  assert.equal((await call(store, 'POST', '/login', { body: { password: 'kru-secret-1' } })).status, 429);
});

test('nobody but the teacher can read athletes', async () => {
  const { store } = newStore();
  const t = await teacher(store);
  const a = await athlete(store, t);
  assert.equal((await call(store, 'GET', '/athletes')).status, 401);
  assert.equal((await call(store, 'GET', '/athletes', { token: 'x'.repeat(43) })).status, 401);
  assert.equal((await call(store, 'GET', '/athletes/' + a.athlete.id)).status, 401);
  assert.equal((await call(store, 'GET', '/export')).status, 401);
  // a student's device token is not a teacher session
  const link = await call(store, 'POST', '/link', { body: { pin: a.pin } });
  assert.equal((await call(store, 'GET', '/athletes', { token: link.data.token })).status, 401);
  const list = await call(store, 'GET', '/athletes', { token: t });
  assert.equal(list.data.athletes.length, 1);
  assert.equal(list.data.athletes[0].pinHash, undefined);
  // logout ends the session
  await call(store, 'POST', '/logout', { token: t });
  assert.equal((await call(store, 'GET', '/athletes', { token: t })).status, 401);
});

test('PIN links a device only with consent; sync merges; new PIN unlinks old devices', async () => {
  const { store } = newStore();
  const t = await teacher(store);
  const a = await athlete(store, t, { consent: null });
  const noConsent = await call(store, 'POST', '/link', { body: { pin: a.pin } });
  assert.equal(noConsent.status, 409);
  await call(store, 'PATCH', '/athletes/' + a.athlete.id, { token: t, body: { consent: { guardian: 'พ่อ', date: '2026-12-02' } } });
  assert.equal((await call(store, 'POST', '/link', { body: { pin: '000000' === a.pin ? '111111' : '000000' } })).status, 403);
  const link = await call(store, 'POST', '/link', { body: { pin: a.pin } });
  assert.equal(link.data.ok, true);
  const dev = link.data.token;
  const g1 = { id: 'G_1', at: '2026-12-10T10:00:00Z', kind: 'ai', level: 3, my: '', plies: 10, result: '', txt: 'x' };
  await call(store, 'POST', '/sync', { token: dev, body: { data: { ntmto_games: [g1], ntmto_pz_stats: { h101: { box: 2, ok: 2, fail: 0, last: '2026-12-10T10:00:00Z' } }, evil_key: 'x' } } });
  await call(store, 'POST', '/sync', { token: dev, body: { data: { ntmto_games: [{ ...g1, my: 'W', result: 'ฝ่าย A ชนะ', plies: 30 }] } } });
  const full = await call(store, 'GET', '/athletes/' + a.athlete.id + '?today=2026-12-11', { token: t });
  assert.equal(full.data.data.ntmto_games.length, 1);
  assert.equal(full.data.data.ntmto_games[0].my, 'W');
  assert.equal(full.data.data.evil_key, undefined);
  assert.equal(full.data.summary.games.ai.W, 1);
  assert.equal(full.data.summary.aiTop, 3);
  // new PIN: the old device can no longer send
  const re = await call(store, 'POST', '/athletes/' + a.athlete.id + '/pin', { token: t });
  assert.notEqual(re.data.pin, undefined);
  assert.equal((await call(store, 'POST', '/sync', { token: dev, body: { data: {} } })).status, 401);
  assert.equal((await call(store, 'POST', '/link', { body: { pin: a.pin } })).status, re.data.pin === a.pin ? 200 : 403);
});

test('deleting an athlete removes every key about them', async () => {
  const { ctx, store } = newStore();
  const t = await teacher(store);
  const a = await athlete(store, t);
  const link = await call(store, 'POST', '/link', { body: { pin: a.pin } });
  await call(store, 'POST', '/sync', { token: link.data.token, body: { data: { ntmto_games: [{ id: 'G1', at: '2026-01-01' }] } } });
  assert.equal((await call(store, 'DELETE', '/athletes/' + a.athlete.id, { token: t })).data.ok, true);
  const left = [...ctx.storage.map.keys()].filter(k => !['teacher', 'sessions', 'fails', 'usedSetup'].includes(k));
  assert.deepEqual(left, []);
});

test('profile cleaning keeps only club fields and strips markup', () => {
  const r = Club.cleanProfile({ nickname: ' <b>ต้น</b> ', classroom: 'ม.1', phone: '0812345678', birthYear: 1800, consent: { guardian: 'x', date: 'bad' } });
  assert.equal(r.ok, true);
  assert.equal(r.profile.nickname, 'b ต้น /b');
  assert.equal(r.profile.phone, undefined);
  assert.equal(r.profile.birthYear, null);
  assert.equal(r.profile.consent, null);
  assert.equal(Club.cleanProfile({}).ok, false);
});

test('buildDelta sends only new or changed records', () => {
  const store = {
    ntmto_games: JSON.stringify([{ id: 'a', at: '1', plies: 5 }, { id: 'b', at: '2', plies: 9 }]),
    ntmto_pz_stats: JSON.stringify({ h101: { box: 1, ok: 0, fail: 1, last: 'x' } }),
    ntmto_daily: JSON.stringify({ day: '2026-12-01', streak: 2 })
  };
  const read = (k) => store[k] ?? null;
  const d1 = Club.buildDelta(read, {});
  assert.equal(d1.data.ntmto_games.length, 2);
  assert.equal(d1.count, 4);
  const d2 = Club.buildDelta(read, d1.next);
  assert.equal(d2.count, 0);
  store.ntmto_games = JSON.stringify([{ id: 'a', at: '1', plies: 5 }, { id: 'b', at: '3', plies: 20, result: 'จบ' }]);
  const d3 = Club.buildDelta(read, d1.next);
  assert.deepEqual(d3.data.ntmto_games.map(g => g.id), ['b']);
  assert.equal(d3.count, 1);
});

test('athleteSummary: games, puzzle levels, reviews, streak', () => {
  const s = Club.athleteSummary({
    ntmto_games: [
      { kind: 'ai', level: 2, my: 'W', at: '2026-12-09T01:00:00Z' },
      { kind: 'ai', level: 4, my: 'L', at: '2026-12-10T01:00:00Z' },
      { kind: 'room', my: 'D', at: '2026-12-10T02:00:00Z' }
    ],
    ntmto_pz_stats: { h301: { box: 4, ok: 3, fail: 1, due: '2026-12-20', last: '2026-12-10T03:00:00Z' }, M_x: { box: 1, ok: 0, fail: 1, due: '2026-12-09' } },
    ntmto_mypuzzles: [{ id: 'M_x' }, { id: 'M_y' }],
    ntmto_reviews: [{ at: '1', sides: ['red'], summary: { red: { accuracy: 80 } } }, { at: '2', sides: ['red', 'black'], summary: { red: { accuracy: 10 } } }],
    ntmto_daily: { lastDone: '2026-12-10', streak: 4 }
  }, '2026-12-11');
  assert.equal(s.games.all.n, 3);
  assert.equal(s.aiTop, 2);
  assert.equal(s.puzzles.levels[3].ok, 3);
  assert.equal(s.puzzles.mastered, 1);
  assert.equal(s.puzzles.due, 1);
  assert.equal(s.puzzles.rate, 60);
  assert.equal(s.puzzles.mineTried, 1);
  assert.equal(s.reviews.avg, 80);
  assert.equal(s.streak, 4);
  assert.equal(s.active14, 2);
});

test('setup code works once; the recovery code resets the password and is replaced each time', async () => {
  const { store } = newStore();
  const first = await call(store, 'POST', '/setup', { body: { code: CODE, password: 'kru-secret-1' } });
  assert.equal(first.data.ok, true);
  assert.match(first.data.recoveryCode, /^([A-HJ-NP-Z2-9]{4}-){5}[A-HJ-NP-Z2-9]{4}$/);
  // the setup code is retired
  assert.equal((await call(store, 'POST', '/setup', { body: { code: CODE, password: 'attacker-pw' } })).status, 403);
  assert.equal((await call(store, 'POST', '/login', { body: { password: 'kru-secret-1' } })).data.ok, true);
  // forgot password: recovery code (any case / spacing) sets a new one and signs everyone out
  const reset = await call(store, 'POST', '/setup', { body: { code: first.data.recoveryCode.toLowerCase().replace(/-/g, ' '), password: 'kru-secret-2' } });
  assert.equal(reset.data.ok, true);
  assert.notEqual(reset.data.recoveryCode, first.data.recoveryCode);
  assert.equal((await call(store, 'GET', '/athletes', { token: first.data.token })).status, 401);
  assert.equal((await call(store, 'POST', '/setup', { body: { code: first.data.recoveryCode, password: 'again-again' } })).status, 403);
  // a new recovery code needs the password and retires the previous one
  assert.equal((await call(store, 'POST', '/recovery', { token: reset.data.token, body: { password: 'wrong-pw' } })).status, 403);
  const rc = await call(store, 'POST', '/recovery', { token: reset.data.token, body: { password: 'kru-secret-2' } });
  assert.equal(rc.data.ok, true);
  assert.equal((await call(store, 'POST', '/setup', { body: { code: reset.data.recoveryCode, password: 'again-again' } })).status, 403);
  const st = await call(store, 'GET', '/status', { token: reset.data.token });
  assert.equal(st.data.hasRecovery, true);
  assert.equal((await call(store, 'GET', '/status')).data.hasRecovery, undefined);
});

test('v5.19: error reports are kept for the teacher only, newest first, capped', async () => {
  const { MAX_REPORTS } = await import('../src/club.js');
  const { store } = newStore();
  const t = await teacher(store);
  const post = (body) => store.fetch(new Request('https://club.internal/_inbox/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  assert.equal((await post({ kind: 'error', msg: 'boom', appVersion: '5.19.0', dev: { ua: 'Mozilla/5.0 (Linux; Android 13) Chrome/120' } })).status, 200);
  await post({ kind: 'feedback', msg: 'กดเดินแล้วค้าง', topic: 'stuck' });
  assert.equal((await call(store, 'GET', '/reports')).status, 401);
  const r = await call(store, 'GET', '/reports', { token: t });
  assert.equal(r.data.latest, 2);
  assert.deepEqual(r.data.reports.map(x => x.msg), ['กดเดินแล้วค้าง', 'boom']);
  for (let i = 0; i < MAX_REPORTS + 5; i++) await post({ kind: 'ws', msg: 'drop ' + i });
  const r2 = await call(store, 'GET', '/reports', { token: t });
  assert.equal(r2.data.reports.length, MAX_REPORTS);
  assert.equal(r2.data.reports[0].msg, 'drop ' + (MAX_REPORTS + 4));
  assert.equal((await call(store, 'DELETE', '/reports')).status, 401);
  assert.equal((await call(store, 'DELETE', '/reports', { token: t })).data.ok, true);
  assert.equal((await call(store, 'GET', '/reports', { token: t })).data.reports.length, 0);
});
