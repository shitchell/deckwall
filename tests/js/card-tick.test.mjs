// Ticking cards whose templates render `now`: card.nowTickOf + the shared ticker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import { createTicker } from '../../app/ui/js/ticker.js';

const doc = installFakeDOM();
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
const { renderCard, nowTickOf } = await import('../../app/ui/js/card.js');

test('nowTickOf: title, chips and template view options; memoised per card object', () => {
  assert.equal(nowTickOf({ id: 'a', view: 'text', title: 'Hi' }), 0);
  assert.equal(nowTickOf({ id: 'a', view: 'text', title: "{{ now | strftime:'%H:%M' }}" }), 60000);
  const chips = [{ text: 'x' }, { when: 'online', value: { text: "{{ now | strftime:'%S' }}" } }];
  assert.equal(nowTickOf({ id: 'a', view: 'text', chips }), 1000);
  const tpl = { template: "{{ now | strftime:'%H:%M:%S' }}" };
  assert.equal(nowTickOf({ id: 'a', view: 'template', options: tpl }), 1000);
  // options.template only counts for the template view
  assert.equal(nowTickOf({ id: 'a', view: 'text', options: tpl }), 0);
  // the clock view ticks without any template: per minute, per second with %S
  assert.equal(nowTickOf({ id: 'w', view: 'clock', options: { zones: [] } }), 60000);
  assert.equal(nowTickOf({ id: 'w', view: 'clock', options: { format: '%H:%M:%S' } }), 1000);
  // the fastest of title/chips and the view wins
  const mixed = { id: 'w', view: 'clock', title: "{{ now | strftime:'%S' }}", options: {} };
  assert.equal(nowTickOf(mixed), 1000);
});

test('renderCard re-renders a clock body when its slot changes', () => {
  process.env.TZ = 'UTC';
  const el = doc.createElement('div');
  const card = { id: 'w', view: 'clock', options: { zones: [{ tz: '+08:00' }], hint: false } };
  renderCard(el, card, { now: 1700000000 });
  const time = () => el.querySelector('.clock-time').textContent;
  assert.equal(time(), '06:13');
  renderCard(el, card, { now: 1700000030 }); // same minute: body untouched
  assert.equal(time(), '06:13');
  renderCard(el, card, { now: 1700000060 });
  assert.equal(time(), '06:14');
});

test('renderCard re-renders a template body that uses now when its slot changes', () => {
  const el = doc.createElement('div');
  const card = { id: 'clock', view: 'template', options: { template: "{{ now | strftime_utc:'%H:%M:%S' }}" } };
  renderCard(el, card, { now: 1700000000 });
  const body = () => el.querySelector('.card-body').textContent;
  assert.equal(body(), '22:13:20');
  renderCard(el, card, { now: 1700000001.5 });
  assert.equal(body(), '22:13:21');
  // a title that uses now re-renders too (titles always do)
  const t = { id: 't', view: 'nope', title: "{{ now | strftime_utc:'%M' }}" };
  renderCard(el, t, { now: 1700000000 });
  assert.equal(el.querySelector('.card-title').textContent, '13');
});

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
