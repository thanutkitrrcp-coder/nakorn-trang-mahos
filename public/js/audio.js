// ============================================================================
// NAKORN TRANG MAHOS — Tactile Wood Foley Web Audio Synthesizer (v5.4.0)
// ============================================================================
import { app } from './state.js';

let audioCtx = null;

export function playWoodSound(kind = 'move') {
  if (!app.soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const jitter = 0.97 + Math.random() * 0.06;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'bandpass';

    if (kind === 'move') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(195 * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(75 * jitter, now + 0.055);
      filter.frequency.value = 520 * jitter;
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.22, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.connect(filter).connect(gain).connect(audioCtx.destination);
      osc.start(now); osc.stop(now + 0.075);
    } else if (kind === 'capture') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(280 * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(90 * jitter, now + 0.08);
      filter.frequency.value = 780 * jitter;
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.26, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(filter).connect(gain).connect(audioCtx.destination);
      osc.start(now); osc.stop(now + 0.1);
    } else if (kind === 'king') {
      [440, 660].forEach((freq, idx) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(freq * jitter, now + idx * 0.06);
        g.gain.setValueAtTime(0.001, now + idx * 0.06);
        g.gain.linearRampToValueAtTime(0.14, now + idx * 0.06 + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.28);
        o.connect(g).connect(audioCtx.destination);
        o.start(now + idx * 0.06); o.stop(now + idx * 0.06 + 0.3);
      });
    } else if (kind === 'tick') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(740, now);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now); osc.stop(now + 0.06);
    }
  } catch (_) {}
}
