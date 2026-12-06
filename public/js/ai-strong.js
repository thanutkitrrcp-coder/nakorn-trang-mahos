// ============================================================================
// NAKORN TRANG MAHOS — Level 6 "ระดับประเทศ" engine (v5.12)
// A faster, stronger search than ai.js (levels 1-5 stay as they were):
//  - the board is changed in place (make / unmake) instead of copied for every move
//  - a transposition table remembers positions already searched (Zobrist keys)
//  - iterative deepening with principal-variation search, killer and history move ordering
//  - captures are compulsory, so a position with a capture pending is always searched further
//  - Nakorn Trang draw rules inside the search: 32 plies without a pawn move or capture, and a
//    repeated position, both score as a draw
//  - a richer evaluation: protected pawns, centre, runaway pawns, kings on long diagonals,
//    trading down when ahead, and in endings: hunt with the kings and keep making progress so
//    the win comes before the 16-step draw
// Pure ES module (no DOM): runs in the Web Worker, on the page, and in Node tests.
// ============================================================================
import * as Core from '../mahos-core.js';

const EMPTY = 0, RED = 1, RED_K = 2, BLACK = 3, BLACK_K = 4;
const WIN = 100000;
const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

// ---------------------------------------------------------------- board tables
const ROW = new Int8Array(32), COL = new Int8Array(32);
const NB = new Int8Array(32 * 4).fill(-1); // NB[s*4+d] = next square in direction d, -1 off board
for (let i = 0; i < 32; i++) {
  const [r, c] = Core.idxToRC(i);
  ROW[i] = r; COL[i] = c;
  for (let d = 0; d < 4; d++) NB[i * 4 + d] = Core.rcToIdx(r + DIRS[d][0], c + DIRS[d][1]);
}
const sideOf = (p) => (p === RED || p === RED_K) ? 1 : (p === BLACK || p === BLACK_K) ? 2 : 0; // 1 red, 2 black
const isKingP = (p) => p === RED_K || p === BLACK_K;

// Zobrist keys: two 32-bit halves per (piece, square) and for the side to move.
let seed = 0x9E3779B9;
const rand32 = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed | 0; };
const ZLO = new Int32Array(5 * 32), ZHI = new Int32Array(5 * 32);
for (let i = 0; i < 5 * 32; i++) { ZLO[i] = rand32(); ZHI[i] = rand32(); }
const ZSIDE_LO = rand32(), ZSIDE_HI = rand32();

// ---------------------------------------------------------------- evaluation tables
const CENTRE = new Int8Array(32);
const LONG_DIAG = new Int8Array(32);
for (let i = 0; i < 32; i++) {
  const r = ROW[i], c = COL[i];
  CENTRE[i] = (r >= 2 && r <= 5 && c >= 2 && c <= 5) ? 6 : ((r >= 1 && r <= 6 && c >= 1 && c <= 6) ? 2 : 0);
  // the two long diagonals (a1-h8 style): the strongest lines for a flying king
  LONG_DIAG[i] = (r + c === 7) || (r === c) ? 1 : 0;
}
const ADV = [0, 3, 7, 12, 18, 27, 40, 0]; // pawn bonus by steps advanced (0..6)
// CONE[side][s]: bit mask of squares a pawn on s could still meet on its way to the king row
const CONE = [null, new Uint32Array(32), new Uint32Array(32)];
for (let s0 = 0; s0 < 32; s0++) {
  for (const side of [1, 2]) {
    const dir = side === 1 ? -1 : 1;
    let mask = 0;
    for (let k = 1; k <= 7; k++) {
      const r = ROW[s0] + dir * k;
      if (r < 0 || r > 7) break;
      for (let c = COL[s0] - k; c <= COL[s0] + k; c++) {
        const t = Core.rcToIdx(r, c);
        if (t >= 0) mask |= (1 << t);
      }
    }
    CONE[side][s0] = mask >>> 0;
  }
}

export const STRONG_LEVEL = { id: 6, name: 'ระดับประเทศ', desc: 'คิดลึกตาละ 3-5 วินาที เล่นท้ายเกมเป็น สำหรับนักกีฬาเตรียมแข่งระดับประเทศ', timeMs: 3500 };

class Timeout extends Error {}

export class Engine {
  constructor(ttBits = 20) {
    this.b = new Int8Array(32);
    this.ttMask = (1 << ttBits) - 1;
    this.ttKey = new Int32Array(1 << ttBits);
    this.ttLo = new Int32Array(1 << ttBits);
    this.ttScore = new Int32Array(1 << ttBits);
    this.ttDepth = new Int8Array(1 << ttBits).fill(-128);
    this.ttFlag = new Uint8Array(1 << ttBits);   // 1 exact, 2 lower, 3 upper
    this.ttMove = new Int16Array(1 << ttBits);   // index into the generated move list
    this.history = new Int32Array(32 * 32);
    this.killers = new Int32Array(128 * 2).fill(-1);
    // positions since the last pawn move or capture (for the repetition draw), as Zobrist halves
    this.stLo = new Int32Array(1024); this.stHi = new Int32Array(1024);
    this.sp = 0; this.base = 0;
  }

  repeated() {
    for (let j = this.sp - 1; j >= this.base; j--) if (this.stLo[j] === this.lo && this.stHi[j] === this.hi) return true;
    return false;
  }

  // ------------------------------------------------------------ setup
  load(board, side) {
    for (let i = 0; i < 32; i++) this.b[i] = board[i];
    this.side = side === 'black' ? 2 : 1;
    this.lo = 0; this.hi = 0;
    for (let i = 0; i < 32; i++) if (this.b[i]) { this.lo ^= ZLO[this.b[i] * 32 + i]; this.hi ^= ZHI[this.b[i] * 32 + i]; }
    if (this.side === 2) { this.lo ^= ZSIDE_LO; this.hi ^= ZSIDE_HI; }
  }

  // ------------------------------------------------------------ move generation
  // A move: { from, to, path, caps, capVals, piece, promote }
  generate(side) {
    const b = this.b, out = [];
    for (let s = 0; s < 32; s++) {
      const p = b[s];
      if (sideOf(p) !== side) continue;
      this.capturesFrom(s, p, side, [s], [], [], out);
    }
    if (out.length) return out;
    for (let s = 0; s < 32; s++) {
      const p = b[s];
      if (sideOf(p) !== side) continue;
      if (isKingP(p)) {
        for (let d = 0; d < 4; d++) {
          let t = NB[s * 4 + d];
          while (t >= 0 && b[t] === EMPTY) {
            out.push({ from: s, to: t, path: [s, t], caps: [], capVals: [], piece: p, promote: false });
            t = NB[t * 4 + d];
          }
        }
      } else {
        const d0 = side === 1 ? 0 : 2;
        for (let d = d0; d < d0 + 2; d++) {
          const t = NB[s * 4 + d];
          if (t >= 0 && b[t] === EMPTY) {
            const promote = side === 1 ? ROW[t] === 0 : ROW[t] === 7;
            out.push({ from: s, to: t, path: [s, t], caps: [], capVals: [], piece: p, promote });
          }
        }
      }
    }
    return out;
  }

  // Capture chains, with captured pieces taken off at once (as the board does it).
  capturesFrom(s, p, side, path, caps, capVals, out) {
    const b = this.b;
    const enemy = side === 1 ? 2 : 1;
    let found = false;
    const king = isKingP(p);
    const dLo = king ? 0 : (side === 1 ? 0 : 2), dHi = king ? 4 : dLo + 2;
    for (let d = dLo; d < dHi; d++) {
      let m = NB[s * 4 + d];
      if (king) while (m >= 0 && b[m] === EMPTY) m = NB[m * 4 + d];
      if (m < 0 || sideOf(b[m]) !== enemy) continue;
      const t = NB[m * 4 + d];
      if (t < 0 || b[t] !== EMPTY) continue;
      found = true;
      const cv = b[m];
      b[m] = EMPTY; b[s] = EMPTY; b[t] = p;
      path.push(t); caps.push(m); capVals.push(cv);
      const promote = !king && (side === 1 ? ROW[t] === 0 : ROW[t] === 7);
      if (promote) out.push({ from: path[0], to: t, path: path.slice(), caps: caps.slice(), capVals: capVals.slice(), piece: p, promote: true });
      else this.capturesFrom(t, p, side, path, caps, capVals, out);
      path.pop(); caps.pop(); capVals.pop();
      b[t] = EMPTY; b[s] = p; b[m] = cv;
    }
    if (!found && path.length > 1) {
      out.push({ from: path[0], to: s, path: path.slice(), caps: caps.slice(), capVals: capVals.slice(), piece: p, promote: false });
    }
  }

  make(m) {
    const b = this.b;
    const np = m.promote ? (m.piece === RED ? RED_K : BLACK_K) : m.piece;
    b[m.from] = EMPTY;
    this.lo ^= ZLO[m.piece * 32 + m.from]; this.hi ^= ZHI[m.piece * 32 + m.from];
    for (let i = 0; i < m.caps.length; i++) {
      b[m.caps[i]] = EMPTY;
      this.lo ^= ZLO[m.capVals[i] * 32 + m.caps[i]]; this.hi ^= ZHI[m.capVals[i] * 32 + m.caps[i]];
    }
    b[m.to] = np;
    this.lo ^= ZLO[np * 32 + m.to] ^ ZSIDE_LO; this.hi ^= ZHI[np * 32 + m.to] ^ ZSIDE_HI;
    this.side = 3 - this.side;
  }

  unmake(m) {
    const b = this.b;
    const np = m.promote ? (m.piece === RED ? RED_K : BLACK_K) : m.piece;
    this.side = 3 - this.side;
    b[m.to] = EMPTY;
    this.lo ^= ZLO[np * 32 + m.to] ^ ZSIDE_LO; this.hi ^= ZHI[np * 32 + m.to] ^ ZSIDE_HI;
    for (let i = 0; i < m.caps.length; i++) {
      b[m.caps[i]] = m.capVals[i];
      this.lo ^= ZLO[m.capVals[i] * 32 + m.caps[i]]; this.hi ^= ZHI[m.capVals[i] * 32 + m.caps[i]];
    }
    b[m.from] = m.piece;
    this.lo ^= ZLO[m.piece * 32 + m.from]; this.hi ^= ZHI[m.piece * 32 + m.from];
  }

  // ------------------------------------------------------------ evaluation (for the side to move)
  evaluate(count16) {
    const b = this.b;
    let rMen = 0, rKings = 0, bMen = 0, bKings = 0, rPos = 0, bPos = 0;
    let redMask = 0, blackMask = 0;
    for (let s = 0; s < 32; s++) {
      const p = b[s];
      if (p === RED || p === RED_K) redMask |= (1 << s);
      else if (p) blackMask |= (1 << s);
    }
    for (let s = 0; s < 32; s++) {
      const p = b[s];
      if (!p) continue;
      const r = ROW[s];
      if (p === RED) {
        rMen++;
        rPos += ADV[7 - r] + CENTRE[s];
        if (r === 7) rPos += 6;                                     // home row guard
        // protected from behind: an enemy cannot land there to capture this pawn
        const b1 = NB[s * 4 + 2], b2 = NB[s * 4 + 3];
        if (b1 < 0 || sideOf(b[b1]) === 1) rPos += 3;
        if (b2 < 0 || sideOf(b[b2]) === 1) rPos += 3;
        // runaway pawn: nothing of the enemy in front of it
        if (r <= 3 && (CONE[1][s] & blackMask) === 0) rPos += 25 + (3 - r) * 10;
      } else if (p === BLACK) {
        bMen++;
        bPos += ADV[r] + CENTRE[s];
        if (r === 0) bPos += 6;
        const b1 = NB[s * 4 + 0], b2 = NB[s * 4 + 1];
        if (b1 < 0 || sideOf(b[b1]) === 2) bPos += 3;
        if (b2 < 0 || sideOf(b[b2]) === 2) bPos += 3;
        if (r >= 4 && (CONE[2][s] & redMask) === 0) bPos += 25 + (r - 4) * 10;
      } else if (p === RED_K) {
        rKings++;
        rPos += CENTRE[s] + LONG_DIAG[s] * 10;
      } else {
        bKings++;
        bPos += CENTRE[s] + LONG_DIAG[s] * 10;
      }
    }
    const kingVal = (rMen + bMen) <= 4 ? 340 : 300;
    const rMat = rMen * 100 + rKings * kingVal, bMat = bMen * 100 + bKings * kingVal;
    let score = rMat - bMat + rPos - bPos;
    const total = rMen + rKings + bMen + bKings;
    const diff = rMat - bMat;
    if (diff !== 0) score += Math.trunc(diff * (16 - total) / 32);   // ahead: trade down
    // Endings: the side ahead hunts with its kings and must keep making progress (16-step rule).
    if (total <= 9 && Math.abs(diff) >= 100) {
      const lead = diff > 0 ? 1 : 2;
      let hunt = 0;
      for (let s = 0; s < 32; s++) {
        if (!isKingP(b[s]) || sideOf(b[s]) !== lead) continue;
        let best = 14;
        for (let t = 0; t < 32; t++) {
          if (sideOf(b[t]) === 3 - lead) {
            const dist = Math.max(Math.abs(ROW[s] - ROW[t]), Math.abs(COL[s] - COL[t]));
            if (dist < best) best = dist;
          }
        }
        hunt += (7 - best) * 5;
      }
      const press = hunt - count16 * 4;
      score += lead === 1 ? press : -press;
    }
    return this.side === 1 ? score : -score;
  }

  // ------------------------------------------------------------ search
  orderMoves(moves, ttIdx, ply) {
    const k1 = this.killers[ply * 2], k2 = this.killers[ply * 2 + 1];
    const keys = new Array(moves.length);
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const code = m.from * 32 + m.to;
      let sc = this.history[code];
      if (i === ttIdx) sc += 1e9;
      if (m.caps.length) sc += 1e7 + m.caps.length * 1e5 + (m.capVals.some(isKingP) ? 5e4 : 0);
      if (m.promote) sc += 5e6;
      if (code === k1) sc += 2e6; else if (code === k2) sc += 1e6;
      keys[i] = { m, sc, i };
    }
    keys.sort((a, b) => b.sc - a.sc);
    return keys;
  }

  search(depth, alpha, beta, ply, count16) {
    if ((++this.nodes & 2047) === 0 && Date.now() > this.deadline) throw new Timeout();
    const alphaOrig = alpha;
    const slot = this.lo & this.ttMask;
    let ttIdx = -1;
    if (this.ttKey[slot] === this.hi && this.ttLo[slot] === this.lo) {
      ttIdx = this.ttMove[slot];
      if (!this.noTTcut && this.ttDepth[slot] >= depth && ply > 0) {
        let s = this.ttScore[slot];
        if (s > WIN - 1000) s -= ply; else if (s < -WIN + 1000) s += ply;
        const f = this.ttFlag[slot];
        if (f === 1) return s;
        if (f === 2 && s >= beta) return s;
        if (f === 3 && s <= alpha) return s;
      }
    }
    const moves = this.generate(this.side);
    if (!moves.length) return -WIN + ply;
    const capturing = moves[0].caps.length > 0;
    if (depth <= 0 && !capturing) return this.evaluate(count16);
    if (depth <= -12 || ply >= 120) return this.evaluate(count16);

    const ordered = this.orderMoves(moves, ttIdx, ply);
    let best = -Infinity, bestIdx = -1, first = true;
    for (const { m, i } of ordered) {
      const irr = m.caps.length > 0 || !isKingP(m.piece) || m.promote;
      const c16 = irr ? 0 : count16 + 1;
      this.make(m);
      let score;
      if (!irr && (c16 >= 32 || this.repeated())) {
        score = 0;
      } else {
        const savedBase = this.base;
        if (irr) this.base = this.sp;
        this.stLo[this.sp] = this.lo; this.stHi[this.sp] = this.hi; this.sp++;
        try {
          const nd = depth - 1;
          if (first) score = -this.search(nd, -beta, -alpha, ply + 1, c16);
          else {
            score = -this.search(nd, -alpha - 1, -alpha, ply + 1, c16);
            if (score > alpha && score < beta) score = -this.search(nd, -beta, -alpha, ply + 1, c16);
          }
        } finally {
          this.sp--;
          this.base = savedBase;
        }
      }
      this.unmake(m);
      first = false;
      if (score > best) { best = score; bestIdx = i; }
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (!m.caps.length) {
          const code = m.from * 32 + m.to;
          this.history[code] += depth * depth;
          if (this.killers[ply * 2] !== code) { this.killers[ply * 2 + 1] = this.killers[ply * 2]; this.killers[ply * 2] = code; }
        }
        break;
      }
    }
    // store
    let st = best;
    if (st > WIN - 1000) st += ply; else if (st < -WIN + 1000) st -= ply;
    if (depth >= this.ttDepth[slot] || this.ttKey[slot] !== this.hi) {
      this.ttKey[slot] = this.hi; this.ttLo[slot] = this.lo;
      this.ttScore[slot] = st; this.ttDepth[slot] = Math.max(-128, Math.min(127, depth));
      this.ttFlag[slot] = best <= alphaOrig ? 3 : (best >= beta ? 2 : 1);
      this.ttMove[slot] = bestIdx;
    }
    return best;
  }

  // ------------------------------------------------------------ root
  // opts: { timeMs, maxDepth, count16, seen: [board.join('')+side], random }
  think(board, side, opts = {}) {
    this.load(board, side);
    const rnd = typeof opts.random === 'function' ? opts.random : Math.random;
    const moves = this.generate(this.side);
    if (!moves.length) return null;
    const pathOf = (m) => m.path.slice();
    if (moves.length === 1 && !opts.exact) return { path: pathOf(moves[0]), score: 0, depth: 0, nodes: 0, forced: true };
    this.deadline = Date.now() + (opts.timeMs ?? STRONG_LEVEL.timeMs);
    this.nodes = 0;
    this.history.fill(0);
    this.killers.fill(-1);
    const count16 = Number(opts.count16) || 0;
    // positions seen since the last pawn move / capture, as Zobrist keys
    const baseLo = [], baseHi = [];
    const helper = new Engine(1);
    for (const k of (Array.isArray(opts.seen) ? opts.seen : []).slice(-60)) {
      const bb = String(k).slice(0, 32).split('').map(Number);
      const sd = String(k).slice(32);
      if (bb.length === 32) { helper.load(bb, sd); baseLo.push(helper.lo); baseHi.push(helper.hi); }
    }
    const resetStack = () => {
      for (let j = 0; j < baseLo.length; j++) { this.stLo[j] = baseLo[j]; this.stHi[j] = baseHi[j]; }
      this.sp = baseLo.length; this.base = 0;
    };
    let order = moves.map((m, i) => ({ m, i, sc: 0 }));
    order.sort((a, b) => b.m.caps.length - a.m.caps.length);
    let result = null;
    const maxDepth = opts.maxDepth || 64;
    // opts.exact (game analysis): every root move gets an exact score, returned in result.scores
    const exact = !!opts.exact;
    for (let depth = 1; depth <= maxDepth; depth++) {
      try {
        let alpha = -WIN - 1;
        const beta = WIN + 1;
        for (let k = 0; k < order.length; k++) {
          const o = order[k], m = o.m;
          const irr = m.caps.length > 0 || !isKingP(m.piece) || m.promote;
          const c16 = irr ? 0 : count16 + 1;
          this.make(m);
          let sc;
          resetStack();
          if (!irr && (c16 >= 32 || this.repeated())) {
            sc = 0;
            this.unmake(m);
          } else {
            if (irr) this.sp = this.base = 0;
            this.stLo[this.sp] = this.lo; this.stHi[this.sp] = this.hi; this.sp++;
            try {
              if (k === 0 || exact) sc = -this.search(depth - 1, -beta, exact ? WIN + 1 : -alpha, 1, c16);
              else {
                // Null-window test "is this move within 2 points of the best?" (T = 2). Only moves
                // that pass get an exact score; the rest keep an upper bound below best - 2, so the
                // random pick among near-equal moves can never choose a move that is really worse.
                const edge = alpha - 2;
                sc = -this.search(depth - 1, -edge, -(edge - 1), 1, c16);
                if (sc >= edge) sc = -this.search(depth - 1, -beta, -(edge - 1), 1, c16);
              }
            } finally {
              this.unmake(m);
            }
          }
          o.sc = sc;
          if (sc > alpha) alpha = sc;
        }
        order.sort((a, b) => b.sc - a.sc);
        const top = order.filter(o => o.sc >= order[0].sc - 2 && Math.abs(order[0].sc) < WIN - 1000);
        const pick = top.length > 1 ? top[Math.floor(rnd() * top.length)] : order[0];
        result = { path: pathOf(pick.m), score: order[0].sc, depth, nodes: this.nodes };
        if (exact) result.scores = order.map(o => ({ path: pathOf(o.m), score: o.sc }));
        if (Math.abs(order[0].sc) > WIN - 1000 && depth >= 4) break;
      } catch (e) {
        if (!(e instanceof Timeout)) throw e;
        // the moves searched so far at this depth were re-sorted only if the depth finished
        break;
      }
    }
    if (!result) result = { path: pathOf(order[0].m), score: 0, depth: 0, nodes: this.nodes };
    return result;
  }
}

let shared = null;
export function chooseMoveStrong(board, side, opts = {}) {
  if (!shared) shared = new Engine(opts.ttBits || 20);
  return shared.think(board, side, opts);
}
