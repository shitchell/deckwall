// The shared ticker (ticker.js): boundaries, batching, pause, robustness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTicker } from '../../app/ui/js/ticker.js';

function fakeClock(start) {
  let now = start;
  const timers = new Map();
  let next = 1;
  return {
    now: () => now,
    setTimeout: (fn, ms) => { timers.set(next, { fn, at: now + ms }); return next++; },
    clearTimeout: (id) => timers.delete(id),
    pending: () => timers.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

test('ticker: one timer, fires on boundaries, only due cards, stops when empty', () => {
  const clock = fakeClock(1_000_000_500); // half a second past a second boundary
  const fired = [];
  const t = createTicker({ ...clock, onTick: (ids) => fired.push([clock.now(), ids.sort()]) });
  t.set('sec', 1000);
  t.set('min', 60000);
  t.set('min2', 60000);
  assert.equal(clock.pending(), 1);
  clock.advance(600);
  assert.deepEqual(fired.map((f) => f[1]), [['sec']]);
  assert.ok(fired[0][0] >= 1_000_001_000 && fired[0][0] < 1_000_001_100);
  // 60 s later: every second for 'sec', the minute cards once at the minute boundary
  fired.length = 0;
  clock.advance(60000);
  const minuteFires = fired.filter((f) => f[1].includes('min'));
  assert.equal(minuteFires.length, 1);
  assert.deepEqual(minuteFires[0][1], ['min', 'min2', 'sec']); // one batch, one pass
  assert.equal(minuteFires[0][0] % 60000 < 100, true);
  assert.ok(fired.length >= 59 && fired.length <= 61);
  assert.equal(clock.pending(), 1);
  // removing cards: the minute timer only, then nothing at all
  t.set('sec', 0);
  fired.length = 0;
  clock.advance(5000);
  assert.equal(fired.length, 0);
  t.set('min', 0);
  t.set('min2', 0);
  assert.equal(clock.pending(), 0);
});

test('ticker: inactive (page hidden) stops the timer; reactivating resumes', () => {
  const clock = fakeClock(0);
  let n = 0;
  const t = createTicker({ ...clock, onTick: () => n++ });
  t.set('a', 1000);
  t.setActive(false);
  assert.equal(clock.pending(), 0);
  clock.advance(5000);
  assert.equal(n, 0);
  t.setActive(true);
  assert.equal(clock.pending(), 1);
  clock.advance(1000);
  assert.equal(n, 1);
});

test('ticker: a timer that fires early finds nothing due and re-arms', () => {
  const clock = fakeClock(0);
  let early = true;
  const fired = [];
  const t = createTicker({
    ...clock,
    // the first timer fires 300 ms before the boundary it was set for
    setTimeout: (fn, ms) => clock.setTimeout(fn, early ? ((early = false), ms - 300) : ms),
    onTick: (ids) => fired.push([clock.now(), ids]),
  });
  t.set('a', 1000);
  clock.advance(800);
  assert.deepEqual(fired, []);
  assert.equal(clock.pending(), 1, 're-armed after the early fire');
  clock.advance(300);
  assert.equal(fired.length, 1);
  assert.ok(fired[0][0] >= 1000);
});

test('ticker: a throwing onTick does not stop the timer', () => {
  const clock = fakeClock(500) /* mid-slot: the timer fires 5 ms past a boundary */;
  let n = 0;
  const t = createTicker({
    ...clock,
    onTick: () => {
      n++;
      if (n === 1) throw new Error('boom');
    },
  });
  t.set('a', 1000);
  assert.throws(() => clock.advance(1000), /boom/);
  assert.equal(clock.pending(), 1, 're-armed despite the throw');
  clock.advance(1000);
  assert.equal(n, 2);
});

function quiet(fn) {
  const warnings = [];
  const saved = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    fn();
  } finally {
    console.warn = saved;
  }
  return warnings;
}

test('ticker: a card failing 5 ticks in a row is unregistered, with one warning', () => {
  const clock = fakeClock(500) /* mid-slot: the timer fires 5 ms past a boundary */;
  const ticks = { bad: 0, ok: 0 };
  // onTick reports the ids whose render failed by returning them
  const t = createTicker({
    ...clock,
    onTick: (ids) => {
      for (const id of ids) ticks[id]++;
      return ids.filter((id) => id === 'bad');
    },
  });
  t.set('bad', 1000);
  t.set('ok', 1000);
  const warnings = quiet(() => clock.advance(10000));
  assert.equal(ticks.bad, 5);
  assert.equal(ticks.ok, 10);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /bad/);
  // the app re-registers on every draw; that is ignored until it is unregistered
  t.set('bad', 1000);
  clock.advance(3000);
  assert.equal(ticks.bad, 5);
  // once unregistered (hidden/removed) it may come back
  t.set('bad', 0);
  t.set('bad', 1000);
  clock.advance(1000);
  assert.equal(ticks.bad, 6);
});

test('ticker: failures must be consecutive; a throw counts for every due card', () => {
  const clock = fakeClock(500) /* mid-slot: the timer fires 5 ms past a boundary */;
  let n = 0;
  const t = createTicker({
    ...clock,
    onTick: () => {
      n++;
      if (n % 4) throw new Error('flaky'); // 3 failures, then a success
    },
  });
  t.set('a', 1000);
  const warnings = quiet(() => {
    for (let i = 0; i < 12; i++) {
      try {
        clock.advance(1000);
      } catch (e) {
        /* the throw propagates to the timer; the ticker still re-arms */
      }
    }
  });
  assert.equal(n, 12);
  assert.equal(warnings.length, 0);
  assert.equal(clock.pending(), 1);
});
