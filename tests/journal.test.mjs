// ============================================================================
// NAKORN TRANG MAHOS — Game journal + backup tests (v5.15)
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { outcomeOf, myResult, upsertGame, journalStats, makeBackup, readBackup, mergeKey, BACKUP_HEADER } from '../public/js/journal.js';

test('JN-01 result text → outcome → my result', () => {
  assert.equal(outcomeOf('ฝ่าย A ชนะ'), 'red');
  assert.equal(outcomeOf('ฝ่าย B ชนะ (ฝ่าย A ยอมแพ้)'), 'black');
  assert.equal(outcomeOf('เสมอ: ตำแหน่งกระดานซ้ำครบ 3 ครั้ง'), 'draw');
  assert.equal(outcomeOf(''), '');
  assert.equal(myResult('red', 'red'), 'W');
  assert.equal(myResult('red', 'black'), 'L');
  assert.equal(myResult('draw', 'black'), 'D');
  assert.equal(myResult('red', ''), '');
});

test('JN-02 upsert replaces the same game and keeps the newest', () => {
  let list = [];
  for (let i = 0; i < 5; i++) list = upsertGame(list, { id: 'g' + i, at: `2026-12-0${i + 1}` }, 3);
  assert.deepEqual(list.map(g => g.id), ['g2', 'g3', 'g4']);
  list = upsertGame(list, { id: 'g3', at: '2026-12-09', plies: 40 }, 3);
  assert.deepEqual(list.map(g => g.id), ['g2', 'g4', 'g3']);
  assert.equal(list[2].plies, 40);
  const st = journalStats([{ kind: 'ai', level: 3, my: 'W' }, { kind: 'ai', level: 3, my: 'L' }, { kind: 'room', my: '' }]);
  assert.equal(st.all.n, 3);
  assert.deepEqual(st.levels[3], { n: 2, W: 1, D: 0, L: 1 });
  assert.equal(st.room.n, 1);
});

test('JN-03 backup round trip and merge without losing data on this device', () => {
  const store = {
    ntmto_games: JSON.stringify([{ id: 'a', at: '1' }]),
    ntmto_puzzles_done: JSON.stringify(['p1']),
    ntmto_player_name: 'ครูนัด',
    other_key: 'x'
  };
  const text = makeBackup(k => store[k] ?? null, new Date('2026-12-20T00:00:00Z'));
  assert.ok(text.startsWith(BACKUP_HEADER));
  const body = readBackup('\uFEFF' + text);
  assert.equal(body.data.other_key, undefined);
  assert.equal(body.data.ntmto_player_name, 'ครูนัด');
  assert.deepEqual(mergeKey('ntmto_games', [{ id: 'b', at: '2' }], body.data.ntmto_games).map(g => g.id), ['b', 'a']);
  assert.deepEqual(mergeKey('ntmto_puzzles_done', ['p2', 'p1'], body.data.ntmto_puzzles_done), ['p2', 'p1']);
  assert.equal(mergeKey('ntmto_player_name', 'นักเรียน', 'ครูนัด'), undefined);
  assert.equal(mergeKey('ntmto_player_name', null, 'ครูนัด'), 'ครูนัด');
  assert.deepEqual(mergeKey('ntmto_pz_stats', { x: { last: '2026-12-01', box: 1 } }, { x: { last: '2026-12-05', box: 3 }, y: { last: '1' } }),
    { x: { last: '2026-12-05', box: 3 }, y: { last: '1' } });
  assert.throws(() => readBackup('hello'), /ไม่ใช่ไฟล์สำรอง/);
});
