// Update-cue sounds (plan 2026-12-06-claude-status-and-cues, Task C3): synthesized presets,
// a 1 s burst window that plays the highest-priority request, and a cooldown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, PRIORITY, createPlayer } from '../../app/ui/js/cues/sound.js';

// A clock plus timers: advance(ms) runs every due callback in time order.
function fakeClock() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; pending.set(id, { fn, at: now + (ms || 0) }); return id; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, t] = due[0];
        pending.delete(id);
        now = t.at;
        t.fn();
      }
      now = end;
    },
  };
}

// An AudioParam that records its value and scheduled events.
function fakeParam(v = 0) {
  const p = { value: v, events: [] };
  p.setValueAtTime = (val, t) => { p.events.push(['set', val, t]); };
  p.linearRampToValueAtTime = (val, t) => { p.events.push(['lin', val, t]); };
  p.exponentialRampToValueAtTime = (val, t) => { p.events.push(['exp', val, t]); };
  return p;
}

// A fake AudioContext that records oscillators and gains.
function fakeAudio({ state = 'running' } = {}) {
  const ac = {
    state, currentTime: 10, destination: { dest: true }, oscillators: [], gains: [], resumed: 0,
    createOscillator() {
      const o = { type: 'sine', frequency: fakeParam(440), connected: [], started: null, stopped: null };
      o.connect = (n) => { o.connected.push(n); return n; };
      o.start = (t) => { o.started = t; };
      o.stop = (t) => { o.stopped = t; };
      ac.oscillators.push(o);
      return o;
    },
    createGain() {
      const g = { gain: fakeParam(1), connected: [] };
      g.connect = (n) => { g.connected.push(n); return n; };
      ac.gains.push(g);
      return g;
    },
    resume() { ac.resumed += 1; ac.state = 'running'; return Promise.resolve(); },
  };
  return ac;
}

// The frequencies each oscillator starts at (its first setValueAtTime, else its value).
const freqs = (ac) => ac.oscillators.map((o) => {
  const set = o.frequency.events.find((e) => e[0] === 'set');
  return set ? set[1] : o.frequency.value;
});
// The highest gain value any envelope reaches.
const peak = (ac) => Math.max(...ac.gains.flatMap((g) => g.gain.events.map((e) => e[1])));

function setup(opts = {}) {
  const clock = fakeClock();
  const ac = fakeAudio(opts);
  let made = 0;
  const player = createPlayer({
    audioContext: () => { made += 1; return ac; },
    now: clock.now,
    setTimeout: clock.setTimeout,
    ...opts.player,
  });
  return { clock, ac, player, made: () => made };
}

const flush = () => new Promise((r) => setImmediate(r));

test('PRIORITY: alert > ping > chime > pop; every preset exists', () => {
  assert.deepEqual(PRIORITY, ['alert', 'ping', 'chime', 'pop']);
  assert.deepEqual(Object.keys(PRESETS).sort(), ['alert', 'chime', 'ping', 'pop']);
});

test('presets: frequencies, every oscillator stopped, envelopes never reach 0', () => {
  const expect = { chime: [660, 880], ping: [1320], pop: [400], alert: [520, 660, 880] };
  for (const [name, want] of Object.entries(expect)) {
    const ac = fakeAudio();
    PRESETS[name](ac, 10, 0.6);
    assert.deepEqual(freqs(ac), want, name);
    for (const o of ac.oscillators) {
      assert.ok(o.started >= 10, `${name} started`);
      assert.ok(o.stopped > o.started, `${name} stopped after start`);
      assert.ok(o.connected.length, `${name} connected`);
    }
    for (const g of ac.gains) {
      assert.ok(g.gain.events.every((e) => e[1] > 0), `${name} gain stays above 0`);
      assert.ok(g.connected.includes(ac.destination), `${name} reaches the destination`);
    }
  }
  const pop = fakeAudio();
  PRESETS.pop(pop, 0, 1);
  const sweep = pop.oscillators[0].frequency.events.find((e) => e[0] === 'exp');
  assert.deepEqual([sweep[1], sweep[2]], [120, 0.06]);
  const alert = fakeAudio();
  PRESETS.alert(alert, 0, 1);
  assert.ok(alert.oscillators.every((o) => o.type === 'square'));
});

test('a burst of pop, alert, chime within 1 s plays alert once, when the window closes', async () => {
  const { clock, ac, player } = setup();
  player.request('pop');
  clock.advance(300);
  player.request('alert');
  clock.advance(300);
  player.request('chime');
  clock.advance(399);
  assert.equal(ac.oscillators.length, 0, 'nothing before the window closes');
  clock.advance(1);
  await flush();
  assert.deepEqual(freqs(ac), [520, 660, 880]);
});

test('the context is created lazily, once', async () => {
  const { clock, player, made } = setup();
  assert.equal(made(), 0);
  player.request('ping', { cooldownMs: 0 });
  clock.advance(1000);
  player.request('ping', { cooldownMs: 0 });
  clock.advance(1000);
  await flush();
  assert.equal(made(), 1);
});

test('a request inside the cooldown is dropped; one after it plays', async () => {
  const { clock, ac, player } = setup();
  player.request('ping', { cooldownMs: 5000 });
  clock.advance(1000); // plays at t=1000
  await flush();
  assert.equal(ac.oscillators.length, 1);
  clock.advance(3000); // t=4000, inside the cooldown
  player.request('alert', { cooldownMs: 5000 });
  clock.advance(1000);
  await flush();
  assert.equal(ac.oscillators.length, 1, 'dropped');
  clock.advance(1000); // t=6000, past it
  player.request('pop', { cooldownMs: 5000 });
  clock.advance(1000);
  await flush();
  assert.deepEqual(freqs(ac), [1320, 400]);
});

test('the cooldown defaults to 5 s; cooldownMs 0 (the settings preview) never drops', async () => {
  const { clock, ac, player } = setup();
  player.request('pop');
  clock.advance(1000);
  player.request('pop');
  clock.advance(1000);
  await flush();
  assert.equal(ac.oscillators.length, 1, 'default cooldown drops');
  player.request('pop', { cooldownMs: 0 });
  clock.advance(1000);
  await flush();
  assert.equal(ac.oscillators.length, 2);
});

test('windowMs 0 plays on the next tick', async () => {
  const { clock, ac, player } = setup({ player: { windowMs: 0 } });
  player.request('pop', { cooldownMs: 0 });
  clock.advance(0);
  await flush();
  assert.equal(ac.oscillators.length, 1);
});

test('the volume scales the gain; it is clamped 0..1 and defaults to 0.6', async () => {
  const peakAt = async (volume) => {
    const { clock, ac, player } = setup();
    player.request('ping', volume === undefined ? {} : { volume });
    clock.advance(1000);
    await flush();
    return ac.gains.length ? peak(ac) : 0;
  };
  const full = await peakAt(1);
  const half = await peakAt(0.5);
  assert.ok(full > 0);
  assert.ok(Math.abs(half - full / 2) < 1e-9, 'half volume, half gain');
  assert.ok(Math.abs((await peakAt(undefined)) - full * 0.6) < 1e-9, 'default 0.6');
  assert.ok(Math.abs((await peakAt('x')) - full * 0.6) < 1e-9, 'junk -> default');
  assert.equal(await peakAt(7), full, 'clamped to 1');
  assert.equal(await peakAt(0), 0, 'volume 0 plays nothing');
  assert.equal(await peakAt(-1), 0, 'clamped to 0');
});

test('an unknown name is ignored and does not hold the window', async () => {
  const { clock, ac, player, made } = setup();
  player.request('kazoo');
  player.request(undefined);
  clock.advance(5000);
  await flush();
  assert.equal(ac.oscillators.length, 0);
  assert.equal(made(), 0, 'no context for nothing');
  player.request('pop');
  clock.advance(1000);
  await flush();
  assert.equal(ac.oscillators.length, 1);
});

test('a suspended context is resumed, then plays', async () => {
  const { clock, ac, player } = setup({ state: 'suspended' });
  player.request('chime');
  clock.advance(1000);
  assert.equal(ac.resumed, 1);
  await flush();
  assert.deepEqual(freqs(ac), [660, 880]);
});

test('a resume that rejects is swallowed', async () => {
  const { clock, ac, player } = setup({ state: 'suspended' });
  ac.resume = () => Promise.reject(new Error('no'));
  player.request('chime');
  clock.advance(1000);
  await flush();
  assert.equal(ac.oscillators.length, 0);
});

test('unlock() creates and resumes the context', async () => {
  const { ac, player, made } = setup({ state: 'suspended' });
  player.unlock();
  assert.equal(made(), 1);
  assert.equal(ac.resumed, 1);
  player.unlock();
  assert.equal(made(), 1, 'still one context');
});

test('no AudioContext at all: a silent no-op', () => {
  const clock = fakeClock();
  const player = createPlayer({ audioContext: null, now: clock.now, setTimeout: clock.setTimeout });
  player.unlock();
  player.request('alert');
  clock.advance(2000);
});

test('the default factory with no AudioContext in this runtime is a no-op', () => {
  const clock = fakeClock();
  const player = createPlayer({ now: clock.now, setTimeout: clock.setTimeout });
  player.unlock();
  player.request('alert');
  clock.advance(2000);
});

test('a factory that throws is a no-op, and is not retried', () => {
  const clock = fakeClock();
  let calls = 0;
  const player = createPlayer({
    audioContext: () => { calls += 1; throw new Error('blocked'); },
    now: clock.now, setTimeout: clock.setTimeout,
  });
  player.unlock();
  player.request('alert');
  clock.advance(2000);
  player.request('pop', { cooldownMs: 0 });
  clock.advance(2000);
  assert.equal(calls, 1);
});

test('a preset that throws mid-schedule does not break the player', async () => {
  const { clock, ac, player } = setup();
  const real = ac.createOscillator;
  ac.createOscillator = () => { throw new Error('boom'); };
  player.request('pop', { cooldownMs: 0 });
  clock.advance(1000);
  await flush();
  ac.createOscillator = real;
  player.request('pop', { cooldownMs: 0 });
  clock.advance(1000);
  await flush();
  assert.equal(ac.oscillators.length, 1);
});

test('unlock() resolves to whether the context ends up running', async () => {
  const ok = setup({ state: 'suspended' });
  assert.equal(await ok.player.unlock(), true);
  assert.equal(await ok.player.unlock(), true, 'already running');

  const stuck = setup({ state: 'suspended' });
  stuck.ac.resume = () => Promise.reject(new Error('no gesture'));
  assert.equal(await stuck.player.unlock(), false);

  const still = setup({ state: 'suspended' });
  still.ac.resume = () => Promise.resolve(); // resolves but the browser kept it suspended
  assert.equal(await still.player.unlock(), false);

  const none = createPlayer({ audioContext: null });
  assert.equal(await none.unlock(), false);
});
