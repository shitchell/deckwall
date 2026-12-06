// Update-cue sounds (plan 2026-12-06-claude-status-and-cues, Task C3): presets synthesized
// with WebAudio (no audio files), and a player that collapses a burst of requests into one
// playback of the highest-priority sound, then holds off for a cooldown. The clock, timers
// and AudioContext factory are injectable, so it runs in node with fakes.
//
// Autoplay: on the K88 (Fully + WebView 106) a fresh page's AudioContext is already
// `running` with no gesture (design §C "Autoplay"). unlock() on the first touch is insurance
// for other browsers.
import { SOUND_PRIORITY } from './rules.js';

// Envelopes never ramp to 0: exponentialRampToValueAtTime can't reach it.
const FLOOR = 0.0001;

// One oscillator through its own gain envelope to the speakers. `to` sweeps the frequency;
// the oscillator is stopped just after its envelope ends, so nothing keeps running.
function tone(ac, t0, { type = 'sine', freq, to, dur, peak, attack = 0.005 }) {
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(FLOOR, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(FLOOR, peak), t0 + attack);
  g.gain.exponentialRampToValueAtTime(FLOOR, t0 + dur);
  o.connect(g);
  g.connect(ac.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

// Each preset: (ac, t0, gain) with gain = the volume (0..1). Add a preset here, then to
// rules.js SOUNDS/SOUND_PRIORITY and the Python config validation.
export const PRESETS = {
  // Two soft notes.
  chime: (ac, t0, gain) => {
    tone(ac, t0, { freq: 660, dur: 0.18, peak: 0.3 * gain, attack: 0.03 });
    tone(ac, t0 + 0.18, { freq: 880, dur: 0.18, peak: 0.3 * gain, attack: 0.03 });
  },
  // One bright tone.
  ping: (ac, t0, gain) => tone(ac, t0, { freq: 1320, dur: 0.35, peak: 0.3 * gain }),
  // A short bubble click.
  pop: (ac, t0, gain) => tone(ac, t0, { freq: 400, to: 120, dur: 0.06, peak: 0.4 * gain }),
  // A rising triple. Square is harsh, so it runs quieter.
  alert: (ac, t0, gain) => {
    [520, 660, 880].forEach((freq, i) =>
      tone(ac, t0 + i * 0.12, { type: 'square', freq, dur: 0.12, peak: 0.12 * gain }));
  },
};

// Highest first; the one list lives in rules.js.
export const PRIORITY = SOUND_PRIORITY;

export const DEFAULT_VOLUME = 0.6;
export const DEFAULT_COOLDOWN_MS = 5000;

const clampVolume = (v) => {
  const n = typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : DEFAULT_VOLUME;
};

// The browser's AudioContext, or null when there is none (old browser, or node).
function defaultFactory() {
  const g = typeof globalThis !== 'undefined' ? globalThis : {};
  const w = g.window || g;
  const Ctor = w.AudioContext || w.webkitAudioContext;
  return Ctor ? () => new Ctor() : null;
}

// createPlayer({audioContext, now, setTimeout, windowMs}) -> {request(name, opts), unlock()}
// - audioContext: a factory returning an AudioContext-like object; null (or a factory that
//   throws) makes the player a silent no-op.
// - request(name, {volume = 0.6, cooldownMs = 5000}): requests within windowMs (1 s) of the
//   first one collapse into one playback of the highest-priority name, when the window
//   closes. A request within cooldownMs of the last playback is dropped. Unknown names and
//   volume 0 are ignored.
export function createPlayer({
  audioContext = defaultFactory(),
  now = () => Date.now(),
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  windowMs = 1000,
} = {}) {
  let ac = null;
  let dead = typeof audioContext !== 'function';
  let pending = null; // {name, volume} of the best request in the open window
  let lastPlayed = -Infinity;

  // The context, created on first use; null if there is none or it can't be made.
  function context() {
    if (ac && ac.state === 'closed') ac = null;
    if (ac || dead) return ac;
    try {
      ac = audioContext() || null;
    } catch (e) {
      ac = null;
    }
    if (!ac) dead = true;
    return ac;
  }

  function play({ name, volume }) {
    const c = context();
    if (!c) return;
    const go = () => {
      try {
        PRESETS[name](c, c.currentTime || 0, volume);
      } catch (e) {
        // A broken node graph must not break the next cue.
      }
    };
    if (c.state === 'suspended' && typeof c.resume === 'function') {
      let resumed;
      try {
        resumed = c.resume();
      } catch (e) {
        return;
      }
      Promise.resolve(resumed).then(go, () => {});
    } else {
      go();
    }
  }

  function flush() {
    const p = pending;
    pending = null;
    if (!p) return;
    lastPlayed = now();
    play(p);
  }

  function request(name, { volume, cooldownMs } = {}) {
    if (dead || !Object.prototype.hasOwnProperty.call(PRESETS, name)) return;
    const vol = clampVolume(volume);
    if (vol <= 0) return;
    const cool = Number.isFinite(cooldownMs) ? Math.max(0, cooldownMs) : DEFAULT_COOLDOWN_MS;
    if (now() - lastPlayed < cool) return;
    const req = { name, volume: vol };
    if (!pending) {
      pending = req;
      setTimer(flush, windowMs);
    } else if (PRIORITY.indexOf(name) <= PRIORITY.indexOf(pending.name)) {
      pending = req; // higher (or same, newer) priority wins the window
    }
  }

  // Create the context and resume it. Call from a user gesture (a pointerup: Chromium
  // doesn't count touchstart as user activation). Resolves to whether the context is
  // running afterwards, so the caller can try again on a later gesture if not.
  function unlock() {
    const c = context();
    if (!c) return Promise.resolve(false);
    const running = () => c.state === 'running';
    if (c.state !== 'suspended' || typeof c.resume !== 'function') return Promise.resolve(running());
    let resumed;
    try {
      resumed = c.resume();
    } catch (e) {
      return Promise.resolve(false);
    }
    return Promise.resolve(resumed).then(running, () => false);
  }

  return { request, unlock };
}
