// clock view: world-clock rows, offset/day hints, DOM built once, shared tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import clock, { hints, offsetHint } from '../../app/ui/js/views/clock.js';

// Local zone for hints. Imports are hoisted, but nothing uses Date at load.
process.env.TZ = 'UTC';
const doc = installFakeDOM();
const NOW = 1700000000; // 2023-11-14 22:13:20 UTC (local, here)
const card = (options) => ({ id: 'world', view: 'clock', options });
const texts = (el, sel) => [...el.querySelectorAll(sel)].map((e) => e.textContent);

test('offsetHint: whole hours, half hours, zero', () => {
  assert.equal(offsetHint(13 * 60), '+13h');
  assert.equal(offsetHint(-5 * 60), '-5h');
  assert.equal(offsetHint(5 * 60 + 30), '+5h30');
  assert.equal(offsetHint(-(9 * 60 + 30)), '-9h30');
  assert.equal(offsetHint(0), '+0h');
});

test('hints: offset vs local and tomorrow/yesterday (local = UTC)', () => {
  assert.deepEqual(hints(NOW, 'Asia/Manila'), { offset: '+8h', day: 'tomorrow' }); // 06:13 next day
  assert.deepEqual(hints(NOW, 'America/New_York'), { offset: '-5h', day: 'today' }); // 17:13 same day
  assert.deepEqual(hints(NOW, '+05:30'), { offset: '+5h30', day: 'tomorrow' }); // 03:43
});

test('hints: yesterday, and DST changes the offset', () => {
  const early = Date.UTC(2024, 6, 4, 2, 0) / 1000; // 02:00 UTC = 22:00 EDT the day before
  assert.deepEqual(hints(early, 'America/New_York'), { offset: '-4h', day: 'yesterday' });
  assert.deepEqual(hints(NOW, 'UTC'), { offset: '+0h', day: 'today' });
  assert.equal(hints(NOW, 'Not/AZone'), null);
});

test('render: one row per zone, local on top, hints; update reuses the DOM', () => {
  const el = doc.createElement('div');
  const c = card({
    showLocal: true,
    showDate: true,
    zones: [{ label: 'Atlanta', tz: 'America/New_York' }, { tz: 'Asia/Manila' }, { label: 'Bad', tz: 'Nope/Nope' }],
  });
  clock.render(el, null, c, { now: NOW });
  assert.deepEqual(texts(el, '.clock-label'), ['Atlanta', 'Manila', 'Bad']);
  assert.deepEqual(texts(el, '.clock-time'), ['17:13', '06:13', '--:--']);
  assert.deepEqual(texts(el, '.clock-hint'), ['Tue 14 Nov · -5h · today', 'Wed 15 Nov · +8h · tomorrow', '']);
  assert.equal(el.querySelector('.clock-big').textContent, '22:13');
  assert.equal(el.querySelector('.clock-big').parentNode, el.querySelector('.clock-local'));
  assert.equal(el.querySelector('.clock-date').textContent, 'Tue 14 Nov');

  const row = el.querySelector('.clock-row');
  clock.update(el, null, c, { now: NOW + 120 });
  assert.equal(el.querySelector('.clock-row'), row, 'same nodes, only text changes');
  assert.deepEqual(texts(el, '.clock-time'), ['17:15', '06:15', '--:--']);
});

test('render: defaults (time per the clock pref, hint on, no local, no date); hint:false hides hints', () => {
  const el = doc.createElement('div');
  clock.render(el, null, card({ zones: [{ tz: 'Asia/Taipei' }] }), { now: NOW });
  assert.equal(el.querySelector('.clock-local'), null);
  assert.deepEqual(texts(el, '.clock-hint'), ['+8h · tomorrow']);
  clock.update(el, null, card({ hint: false, format: '%H:%M:%S', zones: [{ tz: 'Asia/Taipei' }] }), { now: NOW });
  assert.deepEqual(texts(el, '.clock-time'), ['06:13:20']);
  assert.deepEqual(texts(el, '.clock-hint'), ['']);
});

test('tick: per second only when the format shows seconds', () => {
  assert.equal(clock.tick(card({})), 60000);
  assert.equal(clock.tick(card({ format: '%I:%M %p' })), 60000);
  assert.equal(clock.tick(card({ format: '%H:%M:%S' })), 1000);
});

test('hints: accepts an already resolved Zoned (no second zone lookup)', async () => {
  const { tz } = await import('../../app/ui/js/template.js');
  assert.deepEqual(hints(NOW, tz(NOW, 'Asia/Manila')), { offset: '+8h', day: 'tomorrow' });
  assert.equal(hints(NOW, null), null);
});

test('opts: a card without options gets one shared frozen object', async () => {
  const { opts } = await import('../../app/ui/js/views/util.js');
  const a = opts({ id: 'a' });
  assert.equal(a, opts({ id: 'b' }));
  assert.equal(a, opts(null));
  assert.ok(Object.isFrozen(a));
  assert.deepEqual(a, {});
  const o = { format: '%H' };
  assert.equal(opts({ options: o }), o);
});

test('render: a card without options keeps its DOM across ticks', () => {
  const el = doc.createElement('div');
  clock.render(el, null, { id: 'bare', view: 'clock' }, { now: NOW });
  const root = el.querySelector('.view-clock');
  clock.update(el, null, { id: 'bare', view: 'clock' }, { now: NOW + 60 });
  assert.equal(el.querySelector('.view-clock'), root);
});

test('render: a zone extra template shows data per row (e.g. temperature), updated with the data', () => {
  const el = doc.createElement('div');
  const c = card({
    zones: [
      { label: 'Atlanta', tz: 'America/New_York', extra: '{{data[0].t|round:0}}°' },
      { label: 'Manila', tz: 'Asia/Manila', extra: '{{data[1].t|round:0}}°' },
      { label: 'Plain', tz: 'Asia/Taipei' },
    ],
  });
  clock.render(el, [{ t: 61.4 }, { t: 80.6 }], c, { now: NOW });
  assert.deepEqual(texts(el, '.clock-extra'), ['61°', '81°']);
  assert.equal(el.querySelectorAll('.clock-row')[2].querySelector('.clock-extra'), null);
  const row = el.querySelector('.clock-row');
  clock.update(el, [{ t: 59 }, { t: 82 }], c, { now: NOW });
  assert.equal(el.querySelector('.clock-row'), row, 'same nodes');
  assert.deepEqual(texts(el, '.clock-extra'), ['59°', '82°']);
  // no data yet (source not loaded): no extra text, the time still shows
  clock.update(el, null, c, { now: NOW });
  assert.deepEqual(texts(el, '.clock-extra'), ['', '']);
  assert.deepEqual(texts(el, '.clock-time'), ['17:13', '06:13', '06:13']);
});

test('render: extra may be a value rule spec over ui (e.g. a °C/°F toggle)', () => {
  const el = doc.createElement('div');
  const extra = ['{{data[0].t|round}}°F', { when: 'ui.celsius', value: '{{data[0].t|celsius|round}}°C' }];
  const c = card({ zones: [{ label: 'Atlanta', tz: 'America/New_York', extra }] });
  clock.render(el, [{ t: 61.4 }], c, { now: NOW, ui: {} });
  assert.deepEqual(texts(el, '.clock-extra'), ['61°F']);
  clock.update(el, [{ t: 61.4 }], c, { now: NOW, ui: { celsius: true } });
  assert.deepEqual(texts(el, '.clock-extra'), ['16°C']);
  clock.update(el, [{ t: 61.4 }], c, { now: NOW });
  assert.deepEqual(texts(el, '.clock-extra'), ['61°F'], 'no ui in ctx: the plain element');
});

// ---------------------------------------------------------------- units (clock setting)
test('units: no format follows the clock pref (local and zone rows)', () => {
  const el = doc.createElement('div');
  const c = card({ showLocal: true, zones: [{ label: 'Atlanta', tz: 'America/New_York' }] });
  clock.render(el, null, c, { now: NOW, prefs: { clock: '12h', units: 'metric' } });
  assert.equal(el.querySelector('.clock-big').textContent, '10:13 PM');
  assert.deepEqual(texts(el, '.clock-time'), ['5:13 PM']);
  clock.update(el, null, c, { now: NOW, prefs: { clock: '24h', units: 'metric' } });
  assert.equal(el.querySelector('.clock-big').textContent, '22:13');
  assert.deepEqual(texts(el, '.clock-time'), ['17:13']);
});

test('units: an explicit format wins over the clock pref', () => {
  const el = doc.createElement('div');
  clock.render(el, null, card({ showLocal: true, format: '%H:%M' }), { now: NOW, prefs: { clock: '12h' } });
  assert.equal(el.querySelector('.clock-big').textContent, '22:13');
});

test('units: showDate goes through the date kind (no zero-padded day)', () => {
  const el = doc.createElement('div');
  const dec9 = Date.UTC(2025, 11, 9, 12, 0) / 1000; // Tue 9 Dec 2025, noon UTC
  clock.render(el, null, card({ showLocal: true, showDate: true, hint: false, zones: [{ tz: 'UTC' }] }), { now: dec9 });
  assert.equal(el.querySelector('.clock-date').textContent, 'Tue 9 Dec');
  assert.deepEqual(texts(el, '.clock-hint'), ['Tue 9 Dec']);
});

test('units: zone extra templates follow the units pref', () => {
  const el = doc.createElement('div');
  const c = card({ zones: [{ label: 'Atlanta', tz: 'America/New_York', extra: '{{data[0].t|temp}}' }] });
  clock.render(el, [{ t: 11.1 }], c, { now: NOW, prefs: { clock: '24h', units: 'imperial' } });
  assert.deepEqual(texts(el, '.clock-extra'), ['52°']);
  clock.update(el, [{ t: 11.1 }], c, { now: NOW, prefs: { clock: '24h', units: 'metric' } });
  assert.deepEqual(texts(el, '.clock-extra'), ['11°']);
});
