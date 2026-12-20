// ============================================================================
// NAKORN TRANG MAHOS — Room server tests (v5.6, Phase 2.6 items 2–22)
// Runs on plain Node (no Cloudflare runtime needed): npm test
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { makeCtx, FakeWS } from './helpers/fake-do.mjs';

register('./helpers/cf-hooks.mjs', import.meta.url);
const Worker = await import('../src/worker.js');
const Core = await import('../public/mahos-core.js');
const { MahosRoom, sanitizeEphemeral } = Worker;
const { P } = Core;

const EVIL = '"><img src=x onerror=alert(1)>';

// ---------- helpers ----------
async function call(room, path, body) {
  const res = await room.fetch(new Request('https://room.internal' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: res.status, data: await res.json() };
}

async function newRoom(body = {}) {
  const ctx = makeCtx();
  const room = new MahosRoom(ctx, {});
  const created = await call(room, '/create', { code: 'TEST01', hostName: 'ครู', ...body });
  assert.equal(created.data.ok, true);
  return { ctx, room, host: created.data };
}

async function connect(room, ctx, token) {
  const ws = new FakeWS(ctx);
  ctx.acceptWebSocket(ws);
  ws.serializeAttachment({ memberId: null, at: Date.now() });
  await room.webSocketMessage(ws, JSON.stringify({ type: 'auth', token }));
  return ws;
}

const send = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));

// Complete legal move paths (with full capture chains) for the side to move
function legalPaths(board, turn) {
  const out = [];
  const forced = Core.allCaptures(board, turn);
  if (!forced.length) {
    for (let i = 0; i < 32; i++) {
      if (Core.sideOf(board[i]) === turn) for (const t of Core.getNormalMoves(board, i)) out.push([i, t.to]);
    }
    return out;
  }
  for (const { from } of forced) {
    const walk = (path) => {
      const r = Core.validateCompleteMove(board, turn, path);
      if (r.ok) { out.push(path); return; }
      const b = board.slice();
      // replay prefix to find continuations
      let cur = path[0];
      for (let k = 1; k < path.length; k++) {
        const t = Core.getCaptures(b, cur).find(x => x.to === path[k]);
        const pc = b[cur]; b[cur] = 0; b[t.to] = pc; b[t.captured] = 0; cur = t.to;
      }
      for (const t of Core.getCaptures(b, cur)) walk([...path, t.to]);
    };
    walk([from]);
  }
  return out;
}

function playGame(plies) {
  const lines = { main: Core.newLine('main', 'แนวหลัก', Core.initialBoard(), 'red') };
  let ptr = -1, board = Core.initialBoard(), turn = 'red';
  for (let i = 0; i < plies; i++) {
    const paths = legalPaths(board, turn);
    if (!paths.length) break;
    const res = Core.applyMoveToLines(lines, 'main', ptr, paths[i % paths.length]);
    assert.equal(res.ok, true);
    ptr = res.pointer; board = res.board; turn = res.turn;
  }
  return lines;
}

// ---------- tests ----------
test('L3: socket must authenticate with the first message; bad token gets 4401', async () => {
  const { ctx, room, host } = await newRoom();
  const anon = new FakeWS(ctx);
  ctx.acceptWebSocket(anon);
  anon.serializeAttachment({ memberId: null, at: Date.now() });
  await send(room, anon, { type: 'rename', name: 'x' });
  assert.equal(anon.closedCode, 4401);

  const bad = await connect(room, ctx, 'not-a-token');
  assert.equal(bad.closedCode, 4401);
  assert.equal(bad.last('auth_fail').reason, 'unauthorized');

  const ok = await connect(room, ctx, host.token);
  assert.ok(ok.last('auth_ok'));
  const st = ok.last('state');
  assert.ok(st.room.lines.main, 'first state after auth carries the full tree');
  assert.equal(st.room.me.isHost, true);
});

test('H1/M7: server rebuilds lines from paths — unsafe ids, fake boards and illegal moves are dropped', async () => {
  const lines = playGame(6);
  const evilLines = Core.compactLines(lines);
  evilLines.main.moves[2].afterBoard = Array(32).fill(2); // forged board must be ignored
  evilLines[EVIL] = { id: EVIL, name: '<b>x</b>', parentLineId: 'main', parentPointer: 1, moves: [{ path: lines.main.moves[2].path }] };
  evilLines.__proto__x = { parentLineId: 'main', parentPointer: 0, moves: [{ path: [0, 31] }] }; // illegal move
  const { room, host } = await newRoom({
    lines: evilLines,
    annotationSets: { [`main@1`]: [{ id: EVIL, type: 'circle', color: 'red" onload="x', cx: 0.5, cy: 0.5, r: 0.1 }], [`${EVIL}@0`]: [{ type: 'circle' }] }
  });
  const r = room.room;
  for (const id of Object.keys(r.lines)) assert.match(id, /^[A-Za-z0-9_-]{1,40}$/);
  assert.equal(r.lines.main.moves.length, 6);
  assert.deepEqual(r.lines.main.moves[2].afterBoard, lines.main.moves[2].afterBoard);
  const branch = Object.values(r.lines).find(l => l.name === '<b>x</b>');
  assert.ok(branch, 'branch kept with a fresh safe id');
  assert.equal(r.lines.__proto__x.moves.length, 0, 'illegal move dropped');
  const ann = r.annotationSets['main@1'][0];
  assert.match(ann.id, /^[A-Za-z0-9_-]+$/);
  assert.equal(ann.color, 'gold');
  for (const k of Object.keys(r.annotationSets)) assert.match(k, /^[A-Za-z0-9_-]{1,40}@-?\d+$/);
  assert.ok(host.room.lines.main.moves.every(m => !('beforeBoard' in m)), 'wire format is compact (no beforeBoard)');
});

test('H2/M6: ephemeral data is rebuilt; unknown kinds, bad colors and observer hops are dropped', async () => {
  assert.equal(sanitizeEphemeral('stroke', { type: 'arrow', color: EVIL, start: { x: 2, y: '<' }, cur: {} }).data.color, 'gold');
  assert.deepEqual(sanitizeEphemeral('stroke', { type: 'arrow', color: 'red', start: { x: 2, y: 0.5 }, cur: { x: 0.1, y: 0.2 } }).data.start, { x: 1, y: 0.5 });
  assert.equal(sanitizeEphemeral('script', {}).ok, false);
  assert.equal(sanitizeEphemeral('hop', { from: 3, to: 99 }).ok, false);

  const { ctx, room, host } = await newRoom();
  const hostWs = await connect(room, ctx, host.token);
  const obs = (await call(room, '/join', { name: 'ผู้ชม', desiredRole: 'observer' })).data;
  const obsWs = await connect(room, ctx, obs.token);
  hostWs.clear();
  await send(room, obsWs, { type: 'ephemeral', kind: 'hop', data: { from: 21, to: 17 } });
  await send(room, obsWs, { type: 'ephemeral', kind: 'stroke', data: { type: 'pen', color: 'red', points: [] } });
  assert.equal(hostWs.sent.filter(m => m.type === 'ephemeral').length, 0);

  obsWs.clear();
  await send(room, hostWs, { type: 'ephemeral', kind: 'stroke', data: { type: 'pen', color: EVIL, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } });
  const ev = obsWs.last('ephemeral');
  assert.equal(ev.data.color, 'gold');
  await send(room, hostWs, { type: 'ephemeral', kind: 'laser', data: { x: 0.5, y: 0.5, junk: 'x'.repeat(5000) } });
  assert.equal(obsWs.sent.filter(m => m.kind === 'laser').length, 0, 'oversized ephemeral dropped');
});

async function matchRoom() {
  const { ctx, room, host } = await newRoom({ mode: 'match', clock: { type: 'perMove', baseSec: 60 } });
  const p2 = (await call(room, '/join', { name: 'นักเรียน', desiredRole: 'player' })).data;
  const hostWs = await connect(room, ctx, host.token);
  const p2Ws = await connect(room, ctx, p2.token);
  return { ctx, room, host, p2, hostWs, p2Ws };
}

test('L8: a match starts only with two seated players who are both ready', async () => {
  const { room, hostWs, p2Ws } = await matchRoom();
  await send(room, hostWs, { type: 'seat_action', action: 'start_match' });
  assert.match(hostWs.last('error').message, /กดพร้อม/);
  assert.equal(room.room.sessionStarted, false);
  await send(room, hostWs, { type: 'seat_action', action: 'ready' });
  await send(room, p2Ws, { type: 'seat_action', action: 'ready' });
  await send(room, hostWs, { type: 'seat_action', action: 'start_match' });
  assert.equal(room.room.sessionStarted, true);
  assert.equal(room.room.clock.paused, false);
});

test('H3: in a live match the Host cannot resign for the opponent, reset the board, change the clock or swap seats', async () => {
  const { room, hostWs, p2Ws } = await matchRoom();
  await send(room, hostWs, { type: 'seat_action', action: 'ready' });
  await send(room, p2Ws, { type: 'seat_action', action: 'ready' });
  await send(room, hostWs, { type: 'seat_action', action: 'start_match' });

  for (const cmd of [
    { type: 'reset_board', board: Core.initialBoard(), turn: 'red' },
    { type: 'load_txt', text: '1. 22-18' },
    { type: 'seat_action', action: 'set_clock', clock: { type: 'perMove', baseSec: 7200 } },
    { type: 'seat_action', action: 'swap_seats' }
  ]) {
    hostWs.clear();
    await send(room, hostWs, cmd);
    assert.ok(hostWs.last('error'), 'rejected: ' + JSON.stringify(cmd).slice(0, 40));
  }
  assert.equal(room.room.clock.baseSec, 60);
  assert.equal(room.room.status, 'playing');

  await send(room, hostWs, { type: 'decision', kind: 'resign', side: 'black' });
  assert.equal(room.room.status, 'finished');
  assert.match(room.room.result, /ฝ่าย A ยอมแพ้/, 'Host (seat A) can only resign for their own side');
});

test('H4: a rejected move sends the authoritative state back; duplicates are acknowledged (H5)', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  ws.clear();
  await send(room, ws, { type: 'move', mutationId: 'm1', path: [24, 16] }); // illegal
  assert.equal(ws.last('error').rejected, true);
  const st = ws.last('state');
  assert.equal(st.lastEvent, 'rejected');
  assert.equal(st.mutationId, 'm1');
  assert.ok(st.room.lines, 'resync state includes lines');

  const legal = legalPaths(Core.initialBoard(), 'red')[0];
  await send(room, ws, { type: 'move', mutationId: 'm2', path: legal });
  assert.equal(room.room.pointer, 0);
  ws.clear();
  await send(room, ws, { type: 'move', mutationId: 'm2', path: legal }); // re-sent after reconnect
  assert.equal(room.room.pointer, 0, 'not applied twice');
  assert.ok(ws.last('ack'));
});

test('M1: a long TXT (> 32 KB) loads into an online room via load_txt and is validated on the server', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  const lines = playGame(60);
  const comment = 'บันทึกยาว '.repeat(28); // 280 chars, Thai = 3 bytes each in UTF-8
  lines.main.moves.forEach(m => { m.comment = comment; });
  const text = Core.serializeTxtV2({ title: 'เกมยาว', lines, notes: 'ทดสอบ' });
  assert.ok(lines.main.moves.length >= 30, 'long game: ' + lines.main.moves.length);
  const payload = JSON.stringify({ type: 'load_txt', text });
  assert.ok(new TextEncoder().encode(payload).length > 32 * 1024, 'payload bigger than the old 32 KB cap');
  await room.webSocketMessage(ws, payload);
  assert.equal(room.room.lines.main.moves.length, lines.main.moves.length);
  assert.equal(room.room.title, 'เกมยาว');

  ws.clear();
  await send(room, ws, { type: 'load_txt', text: '1. 22-18 2. 9-14 3. 21-25' }); // illegal third move
  assert.match(ws.last('error').message, /นำเข้าไม่สำเร็จ/);
});

test('M2: a failed storage write reloads the room from storage instead of keeping a half-applied change', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  ctx.storage.failNextPut = true;
  await send(room, ws, { type: 'move', mutationId: 'x1', path: legalPaths(Core.initialBoard(), 'red')[0] });
  assert.match(ws.last('error').message, /บันทึกข้อมูลไม่สำเร็จ/);
  const fresh = await room.loadRoom();
  assert.equal(fresh.lines.main.moves.length, 0, 'memory matches storage again');
  assert.equal(ws.last('state').lastEvent, 'resync');
});

test('M3: after the 72 h TTL with a tab still open, the alarm re-checks hourly (not every second)', async () => {
  const { ctx, room, host } = await newRoom();
  await connect(room, ctx, host.token);
  room.room.lastActivityAt = Date.now() - 73 * 3600 * 1000;
  await room.alarm();
  assert.ok(ctx.storage.alarm - Date.now() > 50 * 60 * 1000);
  assert.ok(ctx.storage.map.has('meta'), 'room kept while a socket is open');

  ctx.sockets = [];
  room.room.lastActivityAt = Date.now() - 73 * 3600 * 1000;
  await room.alarm();
  assert.equal(ctx.storage.map.size, 0, 'deleted once nobody is connected');
});

test('M4: offline observers are pruned when the room is full', async () => {
  const { room } = await newRoom();
  for (let i = 0; i < 59; i++) await call(room, '/join', { name: 'ผู้ชม' + i, desiredRole: 'observer' });
  assert.equal((await call(room, '/join', { name: 'คนที่ 61', desiredRole: 'observer' })).status, 403);
  for (const p of Object.values(room.room.participants)) if (p.role === 'observer') p.lastSeenAt = p.joinedAt = Date.now() - 11 * 60 * 1000;
  const r = await call(room, '/join', { name: 'นักเรียนใหม่', desiredRole: 'player' });
  assert.equal(r.data.ok, true);
});

test('L1: someone can take over Host when the Host never connected', async () => {
  const { ctx, room } = await newRoom();
  const p2 = (await call(room, '/join', { name: 'ผู้ช่วย', desiredRole: 'player' })).data;
  const ws = await connect(room, ctx, p2.token);
  room.room.createdAt -= 31000;
  room.room.hostOfflineSince -= 31000;
  await send(room, ws, { type: 'seat_action', action: 'claim_host' });
  assert.equal(room.room.hostMemberId, p2.memberId);
});

test('L7: undo after a finished practice game restarts the clock', async () => {
  const { ctx, room, host } = await newRoom({ clock: { type: 'perMove', baseSec: 30 } });
  const ws = await connect(room, ctx, host.token);
  await send(room, ws, { type: 'move', mutationId: 'a', path: legalPaths(Core.initialBoard(), 'red')[0] });
  await send(room, ws, { type: 'decision', kind: 'resign' });
  assert.equal(room.room.clock.paused, true);
  await send(room, ws, { type: 'undo' });
  assert.equal(room.room.status, 'playing');
  assert.equal(room.room.clock.paused, false);
  assert.ok(room.room.clock.runningSince > 0);
});

test('L9: broadcasts without tree changes omit lines; revisions tell clients when to resync', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  ws.clear();
  await send(room, ws, { type: 'rename', name: 'ครูใหม่' });
  const st = ws.last('state');
  assert.equal(st.room.lines, undefined);
  assert.equal(st.room.me.name, 'ครูใหม่');
  assert.equal(typeof st.room.linesRev, 'number');
  await send(room, ws, { type: 'move', mutationId: 'q', path: legalPaths(Core.initialBoard(), 'red')[0] });
  const mv = ws.last('state');
  assert.ok(mv.room.lines);
  assert.equal(mv.room.linesRev, st.room.linesRev + 1);
  ws.clear();
  await send(room, ws, { type: 'resync' });
  assert.ok(ws.last('state').room.lines);
});

test('v5.8: teacher seeks back in practice, the next move opens a variation and keeps the old line', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  let b = Core.initialBoard(), t = 'red';
  for (let i = 0; i < 3; i++) {
    const path = legalPaths(b, t)[0];
    await send(room, ws, { type: 'move', mutationId: 'm' + i, path });
    b = room.room.board; t = room.room.turn;
  }
  assert.equal(room.room.lines.main.moves.length, 3);
  await send(room, ws, { type: 'seek', lineId: 'main', pointer: 0 });
  assert.equal(room.room.pointer, 0);
  assert.equal(room.room.coachMode.active, false);
  assert.equal(room.room.status, 'playing');
  const at = room.room.lines.main.moves[0];
  assert.deepEqual(room.room.board, at.afterBoard);
  const alt = legalPaths(at.afterBoard, at.turnAfter).find(p => !Core.samePath(p, room.room.lines.main.moves[1].path));
  await send(room, ws, { type: 'move', mutationId: 'alt', path: alt });
  assert.notEqual(room.room.activeLineId, 'main');
  assert.equal(room.room.lines[room.room.activeLineId].parentPointer, 0);
  assert.equal(room.room.lines.main.moves.length, 3); // old line kept
});

test('v5.8: students cannot seek, match mode cannot seek', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  await send(room, ws, { type: 'move', mutationId: 'a', path: legalPaths(Core.initialBoard(), 'red')[0] });
  const st = (await call(room, '/join', { name: 'นักเรียน', desiredRole: 'player' })).data;
  const sws = await connect(room, ctx, st.token);
  await send(room, sws, { type: 'seek', lineId: 'main', pointer: -1 });
  assert.equal(room.room.pointer, 0);
  room.room.mode = 'match';
  await send(room, ws, { type: 'seek', lineId: 'main', pointer: -1 });
  assert.equal(room.room.pointer, 0);
});

test('v5.12.3: practice rooms have one board; a room left on a teaching board continues from it', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = await connect(room, ctx, host.token);
  await send(room, ws, { type: 'move', mutationId: 'a', path: legalPaths(Core.initialBoard(), 'red')[0] });
  await send(room, ws, { type: 'move', mutationId: 'b', path: legalPaths(room.room.board, room.room.turn)[0] });
  ws.clear();
  await send(room, ws, { type: 'toggle_coach', active: true });
  assert.equal(room.room.coachMode.active, false);
  assert.ok(ws.last('error'));
  // A room saved by an older version while on a teaching board (teacher showing the start position)
  room.room.coachMode = { active: true, presenterId: host.memberId, lineId: 'main', pointer: -1 };
  await room.loadRoom(); // every command loads the room first
  assert.equal(room.room.coachMode.active, false);
  assert.equal(room.room.pointer, -1);
  assert.equal(room.room.turn, 'red');
  assert.deepEqual(room.room.board, Core.initialBoard());
  assert.equal(room.room.lines.main.moves.length, 2); // the moves stay in the history
  // ...and the next move from there opens a variation on the real game
  await send(room, ws, { type: 'move', mutationId: 'c', path: legalPaths(Core.initialBoard(), 'red')[1] });
  assert.notEqual(room.room.activeLineId, 'main');
  assert.equal(room.room.coachMode.active, false);
});

test('v5.12.3: match rooms keep the review board, and still not during a live match', async () => {
  const { ctx, room, host } = await newRoom({ mode: 'match' });
  const ws = await connect(room, ctx, host.token);
  await send(room, ws, { type: 'toggle_coach', active: true });
  assert.equal(room.room.coachMode.active, true); // match not started yet
  await send(room, ws, { type: 'toggle_coach', active: false });
  room.room.sessionStarted = true;
  room.room.status = 'playing';
  await send(room, ws, { type: 'toggle_coach', active: true });
  assert.equal(room.room.coachMode.active, false);
});

test('M8 support / coach_navigate rejects prototype keys safely', async () => {
  const { ctx, room, host } = await newRoom({ mode: 'match' });
  const ws = await connect(room, ctx, host.token);
  await send(room, ws, { type: 'toggle_coach', active: true });
  assert.equal(room.room.coachMode.active, true);
  await send(room, ws, { type: 'coach_navigate', lineId: '__proto__', pointer: 3 });
  assert.equal(room.room.coachMode.lineId, 'main');
  await send(room, ws, { type: 'move_meta', lineId: 'constructor', pointer: 0, comment: 'x' });
  assert.equal(ws.last('error'), undefined);
});

test('L5: body size is checked on the real stream, not only the header', async () => {
  const big = new ReadableStream({
    start(c) { for (let i = 0; i < 300; i++) c.enqueue(new Uint8Array(1024).fill(32)); c.close(); }
  });
  const req = new Request('https://x.test/api/rooms', { method: 'POST', body: big, duplex: 'half', headers: { 'CF-Connecting-IP': '9.9.9.9' } });
  const res = await Worker.default.fetch(req, {});
  assert.equal(res.status, 413);
});

test('L4: rate limit uses the Cloudflare binding when present, memory fallback otherwise', async () => {
  let calls = 0;
  const env = { CREATE_LIMITER: { limit: async () => ({ success: ++calls < 3 }) } };
  const req = new Request('https://x.test/api/rooms', { method: 'POST', headers: { 'CF-Connecting-IP': '1.2.3.4' } });
  assert.equal(await Worker.checkRateLimit(env, 'create', req), true);
  assert.equal(await Worker.checkRateLimit(env, 'create', req), true);
  assert.equal(await Worker.checkRateLimit(env, 'create', req), false);
  let ok = 0;
  for (let i = 0; i < 40; i++) if (await Worker.checkRateLimit({}, 'join', new Request('https://x.test', { headers: { 'CF-Connecting-IP': '5.6.7.8' } }))) ok++;
  assert.equal(ok, 30);
});

test('Upgrade safety: a v5.5 tab (token in URL) keeps receiving full states with beforeBoard', async () => {
  const { ctx, room, host } = await newRoom();
  const ws = new FakeWS(ctx);
  ctx.acceptWebSocket(ws);
  ws.serializeAttachment({ memberId: null, at: Date.now() });
  await room.authenticateSocket(ws, host.token, true);
  await send(room, ws, { type: 'move', mutationId: 'L', path: legalPaths(Core.initialBoard(), 'red')[0] });
  await send(room, ws, { type: 'rename', name: 'ครู' });
  const st = ws.last('state');
  assert.ok(st.room.lines.main.moves[0].beforeBoard, 'full move data');
  assert.ok(st.room.annotationSets);
});

// ---------- Phase 2.7 (item 29): client error reports ----------
function reportReq(body, headers = {}) {
  return new Request('https://mahos.test/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': headers.ip || '9.9.9.' + Math.floor(Math.random() * 250), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

async function captureConsole(fn) {
  const logs = [];
  const orig = { error: console.error, warn: console.warn, log: console.log };
  console.error = (o) => logs.push({ level: 'error', o });
  console.warn = (o) => logs.push({ level: 'warn', o });
  console.log = (o) => logs.push({ level: 'info', o });
  try { return { res: await fn(), logs }; } finally { Object.assign(console, orig); }
}

test('Reports: a crash report is logged as an indexed object with no name, token or IP', async () => {
  const { res, logs } = await captureConsole(() => Worker.default.fetch(reportReq({
    kind: 'error', msg: 'TypeError: x is undefined', v: '5.7.0', role: 'player', room: 'ab-c12',
    stack: 'at f (/js/board.js:10:5)\n'.repeat(200), dev: { ua: 'Android', nested: { a: 1 }, online: true },
    name: 'สมชาย', token: 'SECRET'
  }), {}));
  assert.equal(res.status, 204);
  assert.equal(logs.length, 1);
  const { level, o } = logs[0];
  assert.equal(level, 'error');
  assert.equal(o.tag, 'client_report');
  assert.equal(o.role, 'player');
  assert.equal(o.room, 'ABC12');
  assert.equal(o.serverVersion, Core.APP_VERSION);
  assert.ok(o.stack.length <= 1501);
  assert.equal(o.dev.nested, undefined, 'only flat values kept');
  const text = JSON.stringify(o);
  assert.ok(!text.includes('สมชาย') && !text.includes('SECRET') && !text.includes('9.9.9.'));
});

test('Reports: WS problems are warnings; bad input, other sites, big bodies and floods are refused', async () => {
  let r = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'ws', msg: 'reconnect failing', role: 'hacker' }), {}));
  assert.equal(r.res.status, 204);
  assert.equal(r.logs[0].level, 'warn');
  assert.equal(r.logs[0].o.role, 'other');

  r = await captureConsole(() => Worker.default.fetch(reportReq('not json'), {}));
  assert.equal(r.res.status, 400);
  r = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'error' }), {}));
  assert.equal(r.res.status, 400, 'empty message');
  r = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'error', msg: 'x' }, { Origin: 'https://evil.test' }), {}));
  assert.equal(r.res.status, 403);
  r = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'error', msg: 'x'.repeat(10000) }), {}));
  assert.equal(r.res.status, 413);
  const get = await Worker.default.fetch(new Request('https://mahos.test/api/report'), {});
  assert.equal(get.status, 405);

  let ok = 0;
  await captureConsole(async () => {
    for (let i = 0; i < 30; i++) {
      const res = await Worker.default.fetch(reportReq({ kind: 'error', msg: 'e' + i }, { ip: '7.7.7.7' }), {});
      if (res.status === 204) ok++;
    }
  });
  assert.equal(ok, 20, '20 reports per minute per IP');
});

test('Room colours: the teacher picks the piece colours for everyone; students cannot; late joiners get them', async () => {
  const { ctx, room, host } = await newRoom({ palette: 'pearl' });
  assert.equal(host.room.palette, 'pearl');
  const p2 = (await call(room, '/join', { name: 'นักเรียน', desiredRole: 'player' })).data;
  assert.equal(p2.room.palette, 'pearl');
  const hostWs = await connect(room, ctx, host.token);
  const p2Ws = await connect(room, ctx, p2.token);

  await send(room, hostWs, { type: 'seat_action', action: 'set_palette', palette: 'green' });
  assert.equal(p2Ws.last('state').room.palette, 'green');
  assert.equal(hostWs.last('state').room.palette, 'green');

  p2Ws.clear();
  await send(room, p2Ws, { type: 'seat_action', action: 'set_palette', palette: 'blue' });
  assert.match(p2Ws.last('error').message, /ครูเป็นผู้เลือก/);
  assert.equal(room.room.palette, 'green');

  await send(room, hostWs, { type: 'seat_action', action: 'set_palette', palette: '__proto__' });
  assert.equal(room.room.palette, 'green');

  // Saved with the room, so it survives a reload and reaches someone who joins later
  room.room = null;
  const late = (await call(room, '/join', { name: 'มาสาย', desiredRole: 'observer' })).data;
  assert.equal(late.room.palette, 'green');
});

test('Room colours: unknown colours fall back to the default set; old rooms read as the default', async () => {
  const { room, host } = await newRoom({ palette: 'rainbow' });
  assert.equal(host.room.palette, 'neo');
  delete room.room.palette;
  assert.equal(room.publicRoom(room.room).palette, 'neo');
});

test('Reports (v5.8.1): a typed "แจ้งปัญหา" note is logged at info level with a known topic only', async () => {
  let r = await captureConsole(() => Worker.default.fetch(reportReq({
    kind: 'feedback', topic: 'stuck', msg: 'กดเดินเบี้ยแล้วไม่ขยับ ตาที่ 12', role: 'player', room: 'QWE234',
    data: { status: 'playing', ply: 12, online: true }
  }), {}));
  assert.equal(r.res.status, 204);
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0].level, 'info');
  const o = r.logs[0].o;
  assert.equal(o.tag, 'client_report');
  assert.equal(o.kind, 'feedback');
  assert.equal(o.topic, 'stuck');
  assert.equal(o.msg, 'กดเดินเบี้ยแล้วไม่ขยับ ตาที่ 12');
  assert.equal(o.data.ply, 12);

  r = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'feedback', topic: '<script>', msg: 'x' }), {}));
  assert.equal(r.logs[0].o.topic, 'other');
  r = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'error', topic: 'stuck', msg: 'x' }), {}));
  assert.equal(r.logs[0].o.topic, undefined, 'topic only on feedback');
});

test('v5.12.1: history steps are echoed with their number so the teacher screen does not jump back', async () => {
  const { ctx, room, host } = await newRoom({ mode: 'practice' });
  const ws = await connect(room, ctx, host.token);
  let b = Core.initialBoard(), t = 'red';
  for (let i = 0; i < 3; i++) {
    await send(room, ws, { type: 'move', mutationId: 'n' + i, path: legalPaths(b, t)[0] });
    b = room.room.board; t = room.room.turn;
  }
  const st = (await call(room, '/join', { name: 'คนดู', desiredRole: 'observer' })).data;
  const ows = await connect(room, ctx, st.token);
  room.room.mode = 'match'; // the review board is only in match rooms (v5.12.3), not during a live match
  room.room.status = 'finished';
  await send(room, ws, { type: 'toggle_coach', active: true });
  ws.clear(); ows.clear();
  await send(room, ws, { type: 'coach_navigate', lineId: 'main', pointer: 1, navSeq: 7 });
  let m = ws.last('state');
  assert.equal(m.navSeq, 7);
  assert.equal(m.navBy, host.memberId);
  assert.equal(m.lastEvent, 'navigate');
  assert.equal(ows.last('state').room.coachMode.pointer, 1); // the room still follows the teacher
  await send(room, ws, { type: 'toggle_coach', active: false });
  room.room.mode = 'practice';
  room.room.status = 'playing';
  ws.clear();
  await send(room, ws, { type: 'seek', lineId: 'main', pointer: 0, navSeq: 8 });
  m = ws.last('state');
  assert.equal(m.navSeq, 8);
  assert.equal(room.room.pointer, 0);
  ws.clear();
  await send(room, ws, { type: 'seek', lineId: 'main', pointer: 1, navSeq: 'x' }); // bad number: no echo
  assert.equal(ws.last('state').navSeq, undefined);
});

test('v5.17.1: leaving the room takes the name off the list and frees the seat; the Host stays', async () => {
  const { ctx, room, host } = await newRoom({ mode: 'practice' });
  const hostWs = await connect(room, ctx, host.token);
  const st = (await call(room, '/join', { name: 'นักเรียน', desiredRole: 'player' })).data;
  const ob = (await call(room, '/join', { name: 'คนดู', desiredRole: 'observer' })).data;
  const stWs = await connect(room, ctx, st.token);
  const obWs = await connect(room, ctx, ob.token);
  const names = () => hostWs.last('state').room.participants.map(p => p.name).sort();
  assert.deepEqual(names(), ['ครู', 'คนดู', 'นักเรียน'].sort());

  await send(room, obWs, { type: 'leave' });
  assert.equal(obWs.last('left').removed, true);
  assert.equal(obWs.closedCode, 1000);
  await room.webSocketClose(obWs);
  assert.deepEqual(names(), ['ครู', 'นักเรียน'].sort());

  const seat = room.room.participants[st.memberId].seat;
  assert.ok(seat);
  await send(room, stWs, { type: 'leave' });
  await room.webSocketClose(stWs);
  assert.deepEqual(names(), ['ครู']);
  assert.equal(room.room.seats[seat], null);
  assert.equal(room.room.participants[st.memberId], undefined);
  const again = await connect(room, ctx, st.token); // the old token no longer works
  assert.equal(again.closedCode, 4401);

  // the Host leaving keeps the room's owner
  const hostTab = await connect(room, ctx, host.token);
  hostWs.close(1001); await room.webSocketClose(hostWs);
  await send(room, hostTab, { type: 'leave' });
  assert.equal(hostTab.last('left').removed, false);
  assert.ok(room.room.participants[host.memberId]);
});

test('v5.17.1: a player in a live match keeps the seat when leaving; a second tab keeps the member', async () => {
  const { ctx, room, hostWs, p2, p2Ws } = await matchRoom();
  await send(room, hostWs, { type: 'seat_action', action: 'ready' });
  await send(room, p2Ws, { type: 'seat_action', action: 'ready' });
  await send(room, hostWs, { type: 'seat_action', action: 'start_match' });
  assert.equal(room.room.status, 'playing');
  await send(room, p2Ws, { type: 'leave' });
  assert.equal(p2Ws.last('left').removed, false);
  assert.ok(room.room.participants[p2.memberId].seat);

  const ob = (await call(room, '/join', { name: 'ดู', desiredRole: 'observer' })).data;
  const tab1 = await connect(room, ctx, ob.token);
  await connect(room, ctx, ob.token);
  await send(room, tab1, { type: 'leave' });
  assert.equal(tab1.last('left').removed, false);
  assert.ok(room.room.participants[ob.memberId]);
});

test('v5.17.1: someone who closes the app drops off the list after a minute, and comes back on reconnect', async () => {
  const { ctx, room, host } = await newRoom({ mode: 'practice' });
  const hostWs = await connect(room, ctx, host.token);
  const ob = (await call(room, '/join', { name: 'คนดู', desiredRole: 'observer' })).data;
  const obWs = await connect(room, ctx, ob.token);
  const names = () => hostWs.last('state').room.participants.map(p => p.name);
  assert.ok(names().includes('คนดู'));

  await room.webSocketClose(obWs); // the runtime can still list the closing socket here
  obWs.close(1001);
  assert.ok(names().includes('คนดู'), 'still listed (offline) during the grace time');
  const hideAt = room.room.participants[ob.memberId].lastSeenAt + 60 * 1000;
  assert.ok(ctx.storage.alarm <= hideAt + 1000, 'an alarm is set for the end of the grace time');

  room.room.participants[ob.memberId].lastSeenAt -= 61 * 1000;
  hostWs.clear();
  await room.alarm();
  assert.ok(hostWs.last('state'), 'the alarm sends the new list');
  assert.deepEqual(names(), ['ครู']);
  assert.equal(hostWs.last('state').room.memberCount, 1);

  await connect(room, ctx, ob.token); // phone wakes up: same membership, back on the list
  assert.ok(names().includes('คนดู'));
});

test('v5.19: a report is also copied to the club store; browsers cannot reach the store inbox', async () => {
  const seen = [];
  const env = { CLUB_STORE: { idFromName: (n) => n, get: () => ({ fetch: async (req) => { seen.push({ url: req.url, body: await req.text() }); return new Response('{"ok":true}'); } }) } };
  const waits = [];
  const { res } = await captureConsole(() => Worker.default.fetch(reportReq({ kind: 'feedback', topic: 'stuck', msg: 'กระดานค้าง', v: '5.19.0' }), env, { waitUntil: (p) => waits.push(p) }));
  assert.equal(res.status, 204);
  await Promise.all(waits);
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0].url).pathname, '/_inbox/report');
  const copy = JSON.parse(seen[0].body);
  assert.equal(copy.msg, 'กระดานค้าง');
  assert.equal(copy.topic, 'stuck');
  assert.equal(copy.tag, undefined);
  seen.length = 0;
  const r = await Worker.default.fetch(new Request('https://x.test/api/club/_inbox/report', { method: 'POST', body: '{"kind":"error","msg":"fake"}' }), env, {});
  assert.equal(r.status, 404);
  assert.equal(seen.length, 0);
});
