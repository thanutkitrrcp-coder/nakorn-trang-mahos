// ============================================================================
// NAKORN TRANG MAHOS — Sparring AI Web Worker (v5.9)
// Thinks off the page's main thread, so the board stays smooth while the computer searches.
// Runs fully on the device: nothing is sent to the server.
// ============================================================================
import { chooseMove } from './ai.js';

self.onmessage = (e) => {
  const { id, board, side, opts } = e.data || {};
  try {
    const res = chooseMove(board, side, opts || {});
    self.postMessage({ id, ok: true, res });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
