// Dev tool (not loaded by the app): searches random positions for harder, original combinations
// (sacrifices, long chains, king tactics, 2-5 move lines) and checks each one with the engine.
// node tools/gen-hard.mjs <seconds> <seed>  → JSON lines on stdout
import * as Core from '../public/mahos-core.js';
import { scoreMoves } from '../public/js/ai.js';

const [secs = 300, seed0 = 1] = process.argv.slice(2).map(Number);
let s = seed0 >>> 0;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const P = Core.P;
const DEEP = 7, MARGIN = 150, STEP_MARGIN = 120;
const value = (b, side) => b.reduce((n, p) => n + (Core.sideOf(p) === side ? (Core.isKing(p) ? 3 : 1) : 0), 0);

function randomPosition() {
  const b = Array(32).fill(0);
  const put = (p, rowLo, rowHi) => {
    for (let k = 0; k < 40; k++) {
      const r = rowLo + Math.floor(rnd() * (rowHi - rowLo + 1));
      const i = r * 4 + Math.floor(rnd() * 4);
      if (!b[i]) { b[i] = p; return; }
    }
  };
  const nR = 3 + Math.floor(rnd() * 6), nB = 3 + Math.floor(rnd() * 6);
  for (let k = 0; k < nR; k++) put(P.RED, 1, 7);   // A pawns never stand on row 0 (they would be kings)
  for (let k = 0; k < nB; k++) put(P.BLACK, 0, 6);
  if (rnd() < 0.3) put(P.RED_KING, 0, 7);
  if (rnd() < 0.3) put(P.BLACK_KING, 0, 7);
  return b;
}

function line(board, side) {
  const out = [];
  let b = board, turn = side;
  for (let k = 0; k < 10; k++) {
    const sc = scoreMoves(b, turn, Math.max(3, DEEP - k));
    if (!sc.length) break;
    if (turn === side && sc.length > 1 && sc[0].score - sc[1].score < STEP_MARGIN) {
      if (k === 0) return null;
      break;
    }
    out.push(sc[0].path);
    b = sc[0].board; turn = Core.opponent(turn);
    if (!Core.sideHasMove(b, turn)) break;
  }
  if (out.length % 2 === 0) out.pop();
  return out;
}

const end = Date.now() + secs * 1000;
let tried = 0;
while (Date.now() < end) {
  tried++;
  const b = randomPosition();
  const side = rnd() < 0.5 ? 'red' : 'black';
  const opp = Core.opponent(side);
  if (!Core.sideHasMove(b, side) || !Core.sideHasMove(b, opp)) continue;
  if (Core.allCaptures(b, opp).length && !Core.allCaptures(b, side).length) continue; // opponent "to move" threat is fine, but keep it tidy
  const quick = scoreMoves(b, side, 4);
  if (quick.length < 3) continue;
  if (quick[0].score < 150 || quick[0].score - quick[1].score < MARGIN) continue;
  const deep = scoreMoves(b, side, DEEP);
  if (deep[0].score - deep[1].score < MARGIN || deep[0].score < 150) continue;
  const pv = line(b, side);
  if (!pv || !pv.length) continue;
  // features of the answer line
  let bb = b, t = side, sac = 0, maxChain = 0, king = false, capMe = 0, capThem = 0;
  for (let i = 0; i < pv.length; i++) {
    const v = Core.validateCompleteMove(bb, t, pv[i]);
    if (t === side) { capMe += v.captured.length; maxChain = Math.max(maxChain, v.captured.length); if (Core.isKing(bb[pv[i][0]]) || v.promoted) king = true; }
    else { capThem += v.captured.length; if (v.captured.length) sac++; }
    bb = v.board; t = v.turnAfter;
  }
  const out = Core.rulesOutcome(bb, t, []);
  const win = out.done && out.reason === 'win' && ((/ฝ่าย A/.test(out.result) ? 'red' : 'black') === side);
  const gain = (value(bb, side) - value(b, side)) - (value(bb, opp) - value(b, opp));
  const firstQuiet = !Core.allCaptures(b, side).length;
  if (!win && capMe - capThem < 2) continue;
  console.log(JSON.stringify({ board: b.join(''), turn: side, pv, capMe, capThem, sac, maxChain, king, win, gain, firstQuiet,
    studentMoves: Math.ceil(pv.length / 2), pieces: b.filter(Boolean).length, margin: deep[0].score - deep[1].score, nLegal: deep.length }));
}
console.error('tried', tried);
