// ============================================================================
// NAKORN TRANG MAHOS — Glass Sound Set (Web Audio, no sound files) (v5.6.1)
// Every sound is synthesised from soft sine "glass" partials, so it matches the
// clear-glass pieces and never sounds harsh. One master gain = the volume slider.
// Light vibration (Android) on capture and promotion. Both follow the sound switch.
// ============================================================================
import { app } from './state.js';

let audioCtx = null;
let master = null;

function ctx() {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  if (!master) {
    master = audioCtx.createGain();
    master.connect(audioCtx.destination);
  }
  // Perceived loudness is roughly quadratic, so the slider feels even
  const v = Math.max(0, Math.min(1, Number(app.volume)));
  master.gain.value = v * v;
  return audioCtx;
}

// A glass "tink": a few inharmonic sine partials with a fast attack and a ringing decay
function glass(at, freq, { gain = 0.14, decay = 0.18, partials = [[1, 1], [2.76, 0.32], [5.4, 0.1]] } = {}) {
  const ac = audioCtx;
  partials.forEach(([ratio, rel]) => {
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * ratio, at);
    const peak = gain * rel;
    const d = decay / Math.sqrt(ratio); // higher partials fade first, like real glass
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, at + d);
    o.connect(g).connect(master);
    o.start(at);
    o.stop(at + d + 0.02);
  });
}

// A soft bell tone for melodies (win / lose / draw / offer)
function bell(at, freq, gain = 0.1, decay = 0.6) {
  glass(at, freq, { gain, decay, partials: [[1, 1], [2, 0.18], [3.01, 0.06]] });
}

export function haptic(kind) {
  if (!app.soundOn || !navigator.vibrate) return;
  try {
    if (kind === 'capture') navigator.vibrate(25);
    else if (kind === 'king') navigator.vibrate([30, 40, 30]);
    else if (kind === 'turn') navigator.vibrate(18);
  } catch (_) {}
}

export function playSound(kind = 'move') {
  if (!app.soundOn) return;
  try {
    ctx();
    const now = audioCtx.currentTime + 0.005;
    const j = 0.97 + Math.random() * 0.06;

    switch (kind) {
      case 'move':
        glass(now, 1650 * j, { gain: 0.16, decay: 0.14 });
        break;
      case 'capture':
        // two soft glass clinks instead of the old harsh buzz
        glass(now, 1180 * j, { gain: 0.17, decay: 0.24 });
        glass(now + 0.055, 1760 * j, { gain: 0.11, decay: 0.2 });
        haptic('capture');
        break;
      case 'king':
        [1046.5, 1318.5, 1568, 2093].forEach((f, i) => bell(now + i * 0.07, f, 0.09, 0.55));
        haptic('king');
        break;
      case 'turn':
        // v5.6.3: "your turn" — two quick rising glass notes, short and soft
        glass(now, 1318.5, { gain: 0.1, decay: 0.16 });
        glass(now + 0.09, 1975.5, { gain: 0.09, decay: 0.22 });
        break;
      case 'tick':
        glass(now, 1500, { gain: 0.06, decay: 0.06, partials: [[1, 1]] });
        break;
      case 'illegal': {
        // short, low, muffled "bonk" — clearly "no", but not alarming
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        const f = audioCtx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = 900;
        o.type = 'triangle';
        o.frequency.setValueAtTime(220, now);
        o.frequency.exponentialRampToValueAtTime(150, now + 0.12);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.16, now + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
        o.connect(f).connect(g).connect(master);
        o.start(now); o.stop(now + 0.18);
        break;
      }
      case 'offer':
        bell(now, 1318.5, 0.1, 0.45);
        bell(now + 0.16, 1046.5, 0.1, 0.6);
        break;
      case 'win':
        [523.25, 659.25, 784, 1046.5].forEach((f, i) => bell(now + i * 0.11, f, 0.11, i === 3 ? 1.2 : 0.5));
        bell(now + 0.33, 1568, 0.05, 1.2);
        break;
      case 'lose':
        [784, 622.25, 523.25].forEach((f, i) => bell(now + i * 0.17, f, 0.09, i === 2 ? 0.9 : 0.45));
        break;
      case 'draw':
        bell(now, 880, 0.09, 0.45);
        bell(now + 0.2, 880, 0.09, 0.7);
        break;
    }
  } catch (_) {}
}

// Older modules call it by its v5.4 name
export const playWoodSound = playSound;
