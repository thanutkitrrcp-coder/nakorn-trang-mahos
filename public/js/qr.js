// ============================================================================
// NAKORN TRANG MAHOS — Built-in ISO/IEC 18004 QR Code Generator (ECC-M, V1-10)
// ============================================================================
const QR_EXP = new Uint8Array(512);
const QR_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    QR_EXP[i] = x;
    QR_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) QR_EXP[i] = QR_EXP[i - 255];
})();

const QR_VER_M = [
  [1, 10, [[1, 16]], []],
  [2, 16, [[1, 28]], [6, 18]],
  [3, 26, [[1, 44]], [6, 22]],
  [4, 18, [[2, 32]], [6, 26]],
  [5, 24, [[2, 43]], [6, 30]],
  [6, 16, [[4, 27]], [6, 34]],
  [7, 18, [[4, 31]], [6, 22, 38]],
  [8, 22, [[2, 38], [2, 39]], [6, 24, 42]],
  [9, 22, [[3, 36], [2, 37]], [6, 26, 46]],
  [10, 26, [[4, 43], [1, 44]], [6, 28, 50]],
  // v5.10: larger codes for Puzzle Drill share links
  [11, 30, [[1, 50], [4, 51]], [6, 30, 54]],
  [12, 22, [[6, 36], [2, 37]], [6, 32, 58]],
  [13, 22, [[8, 37], [1, 38]], [6, 34, 62]],
  [14, 24, [[4, 40], [5, 41]], [6, 26, 46, 66]],
  [15, 24, [[5, 41], [5, 42]], [6, 26, 48, 70]]
];

function qrGfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : QR_EXP[QR_LOG[a] + QR_LOG[b]];
}

function qrRsEncode(data, ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const nxt = new Array(poly.length + 1).fill(0);
    const f = QR_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      nxt[j] ^= poly[j];
      nxt[j + 1] ^= qrGfMul(poly[j], f);
    }
    poly = nxt;
  }
  const rem = data.concat(new Array(ecLen).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = rem[i];
    if (coef !== 0) {
      for (let j = 1; j < poly.length; j++) rem[i + j] ^= qrGfMul(poly[j], coef);
    }
  }
  return rem.slice(data.length);
}

export function encodeQrMatrix(text) {
  const raw = new TextEncoder().encode(String(text || ''));
  let spec = null;
  for (const s of QR_VER_M) {
    const totalData = s[2].reduce((a, [c, d]) => a + c * d, 0);
    const cciBits = s[0] <= 9 ? 8 : 16;
    if (4 + cciBits + raw.length * 8 <= totalData * 8) { spec = s; break; }
  }
  if (!spec) throw new Error('QR payload too long');
  const [v, ecLen, blocks, align] = spec;
  const totalData = blocks.reduce((a, [c, d]) => a + c * d, 0);
  const cciBits = v <= 9 ? 8 : 16;

  const bits = [];
  const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(0b0100, 4);
  push(raw.length, cciBits);
  for (const b of raw) push(b, 8);
  push(0, Math.min(4, totalData * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataCw.push(val);
  }
  const pads = [0xEC, 0x11];
  let pi = 0;
  while (dataCw.length < totalData) dataCw.push(pads[pi++ & 1]);

  const dataBlocks = [], ecBlocks = [];
  let offset = 0;
  for (const [cnt, dlen] of blocks) {
    for (let k = 0; k < cnt; k++) {
      const blk = dataCw.slice(offset, offset + dlen);
      offset += dlen;
      dataBlocks.push(blk);
      ecBlocks.push(qrRsEncode(blk, ecLen));
    }
  }

  const codewords = [];
  const maxD = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) if (i < blk.length) codewords.push(blk[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const blk of ecBlocks) codewords.push(blk[i]);
  }

  const size = 17 + 4 * v;
  const mat = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r0 + dr, c0 + dc, inOuter && (onBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  for (let ir = 0; ir < align.length; ir++) {
    for (let ic = 0; ic < align.length; ic++) {
      if ((ir === 0 && ic === 0) || (ir === 0 && ic === align.length - 1) || (ir === align.length - 1 && ic === 0)) continue;
      const r0 = align[ir], c0 = align[ic];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r0 + dr, c0 + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  for (let i = 0; i < 9; i++) { if (i !== 6) { setFunc(8, i, 0); setFunc(i, 8, 0); } }
  for (let i = 0; i < 8; i++) { setFunc(8, size - 1 - i, 0); setFunc(size - 1 - i, 8, 0); }
  setFunc(size - 8, 8, 1);

  if (v >= 7) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
    const vbits = (v << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  const cwBits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) cwBits.push((cw >> i) & 1);
  }
  let bi = 0, up = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = up ? (size - 1 - step) : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (!isFunc[r][c]) mat[r][c] = bi < cwBits.length ? cwBits[bi++] : 0;
      }
    }
    up = !up;
  }

  const maskFn = (m, r, c) => {
    if (m === 0) return (r + c) % 2 === 0;
    if (m === 1) return r % 2 === 0;
    if (m === 2) return c % 3 === 0;
    if (m === 3) return (r + c) % 3 === 0;
    if (m === 4) return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    if (m === 5) return ((r * c) % 2) + ((r * c) % 3) === 0;
    if (m === 6) return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  };

  const drawFormat = (g, m) => {
    const data = (0b00 << 3) | m;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const fbits = ((data << 10) | rem) ^ 0x5412;
    for (let i = 0; i < 6; i++) g[8][i] = (fbits >> (14 - i)) & 1;
    g[8][7] = (fbits >> 8) & 1;
    g[8][8] = (fbits >> 7) & 1;
    g[7][8] = (fbits >> 6) & 1;
    for (let i = 0; i < 6; i++) g[5 - i][8] = (fbits >> (5 - i)) & 1;
    for (let i = 0; i < 8; i++) g[8][size - 1 - i] = (fbits >> i) & 1;
    for (let i = 0; i < 7; i++) g[size - 7 + i][8] = (fbits >> (14 - i)) & 1;
  };

  let bestGrid = null, bestPen = Infinity;
  for (let m = 0; m < 8; m++) {
    const g = mat.map(row => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskFn(m, r, c)) g[r][c] ^= 1;
      }
    }
    drawFormat(g, m);
    let pen = 0, dark = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 0; c < size; c++) {
        dark += g[r][c];
        if (c > 0) {
          if (g[r][c] === g[r][c - 1]) { run++; if (run === 5) pen += 3; else if (run > 5) pen += 1; }
          else run = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (g[r][c] === g[r - 1][c]) { run++; if (run === 5) pen += 3; else if (run > 5) pen += 1; }
        else run = 1;
      }
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const s = g[r][c] + g[r][c + 1] + g[r + 1][c] + g[r + 1][c + 1];
        if (s === 0 || s === 4) pen += 3;
      }
    }
    pen += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    if (pen < bestPen) { bestPen = pen; bestGrid = g; }
  }
  return bestGrid;
}

export function renderQrToCanvas(canvas, text, pxSize = 216) {
  if (!canvas) return;
  const grid = encodeQrMatrix(text);
  const n = grid.length;
  const margin = 4;
  const total = n + margin * 2;
  const scale = Math.max(2, Math.floor(pxSize / total));
  const actual = total * scale;
  canvas.width = actual;
  canvas.height = actual;
  canvas.style.width = pxSize + 'px';
  canvas.style.height = pxSize + 'px';
  canvas.style.imageRendering = 'pixelated';
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, actual, actual);
  ctx.fillStyle = '#09151a';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) {
        ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
      }
    }
  }
}
