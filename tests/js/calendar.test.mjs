// calendar view: a month grid of the m365 plugin's `days` (what: calendar), with up to
// maxPerDay meeting lines per day and "+N", today and past days marked, and meeting lines
// that resolve to their meeting when tapped (data-scope + data-item, gestures.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import { itemFromElement, scopeData } from '../../app/ui/js/gestures.js';
import { calendarCells, weekStartIndex, localDate, startTime } from '../../app/ui/js/views/calendar.js';

const calendar = (await import('../../app/ui/js/views/calendar.js')).default;
const { views: registry } = await import('../../app/ui/js/views/index.js');

const meeting = (id, time, subject, extra = {}) => ({ id, time, subject, url: `https://o/${id}`, ...extra });
// December 2026 starts on a Tuesday and has 31 days.
function december(items = {}) {
  const days = [];
  for (let d = 1; d <= 31; d += 1) {
    const date = `2026-12-${String(d).padStart(2, '0')}`;
    const list = items[d] || [];
    days.push({ date, label: date, count: list.length, items: list });
  }
  return { value: 0, label: 'meetings this month', range: 'month', days };
}
const DATA = december({
  3: [meeting('a', '09:00–09:30', 'Standup')],
  8: [
    meeting('b', 'all day', 'Holiday', { all_day: true }),
    meeting('c', '09:30–10:30', 'Planning', { now: true, state: 'now' }),
    meeting('d', '14:00–15:00', 'Review'),
    meeting('e', '16:00–17:00', 'Retro'),
  ],
});
// Tue 8 Dec 2026 10:00 local
const NOW = new Date(2026, 11, 8, 10, 0).getTime() / 1000;
const card = (options = {}) => ({ id: 'cal', view: 'calendar', options });
const rows = (el) => el.querySelectorAll('.cal-week');
const cells = (el) => el.querySelectorAll('.cal-cell');

test('calendar is a registered view', () => {
  assert.equal(registry.calendar.default, calendar);
});

test('weekStartIndex: day names (any case, 3+ letters) -> 0..6, Monday by default', () => {
  assert.equal(weekStartIndex(undefined), 1);
  assert.equal(weekStartIndex('mon'), 1);
  assert.equal(weekStartIndex('Sunday'), 0);
  assert.equal(weekStartIndex('sat'), 6);
  assert.equal(weekStartIndex('nope'), 1);
});

test('localDate and startTime', () => {
  assert.equal(localDate(NOW), '2026-12-08');
  assert.equal(startTime(meeting('x', '09:30–10:00', 's')), '09:30');
  assert.equal(startTime(meeting('x', '23:30–Tue 00:30', 's')), '23:30');
  assert.equal(startTime(meeting('x', 'all day', 's', { all_day: true })), '');
  assert.equal(startTime({}), '');
});

test('calendarCells: a month starting mid-week gets leading days, whole weeks, Monday first', () => {
  const { head, weeks } = calendarCells(DATA.days, { weekStart: 'mon', today: '2026-12-08' });
  assert.deepEqual(head, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(weeks.length, 5); // Mon 30 Nov .. Sun 3 Jan
  for (const w of weeks) assert.equal(w.length, 7);
  const first = weeks[0][0];
  assert.deepEqual([first.date, first.day, first.outside, first.index], ['2026-11-30', 30, true, -1]);
  assert.deepEqual([weeks[0][1].date, weeks[0][1].index, weeks[0][1].outside], ['2026-12-01', 0, false]);
  const last = weeks[4][6];
  assert.deepEqual([last.date, last.outside], ['2027-01-03', true]);
  assert.deepEqual([weeks[4][3].date, weeks[4][3].index], ['2026-12-31', 30]);
  const flat = weeks.flat();
  assert.deepEqual(flat.filter((c) => c.today).map((c) => c.date), ['2026-12-08']);
  // past: days before today (the leading November day too); today itself is not past
  assert.deepEqual(flat.filter((c) => c.past).map((c) => c.date).slice(-2), ['2026-12-06', '2026-12-07']);
  assert.equal(flat.filter((c) => c.past).length, 8);
});

test('calendarCells: weekStart sun moves the leading days and the header; a month can take 6 rows', () => {
  const { head, weeks } = calendarCells(DATA.days, { weekStart: 'sun', today: '2026-12-08' });
  assert.deepEqual(head, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  assert.equal(weeks.length, 5); // Sun 29 Nov .. Sat 2 Jan
  assert.equal(weeks[0][0].date, '2026-11-29');
  // August 2026 starts on a Saturday: 6 rows Sunday-first
  const aug = [];
  for (let d = 1; d <= 31; d += 1) aug.push({ date: `2026-08-${String(d).padStart(2, '0')}`, items: [] });
  assert.equal(calendarCells(aug, { weekStart: 'sun' }).weeks.length, 6);
  assert.equal(calendarCells(aug, { weekStart: 'mon' }).weeks.length, 6);
});

test('calendarCells: a week of days is one row; no days falls back to the month of today', () => {
  const week = DATA.days.slice(6, 13); // Mon 7 .. Sun 13
  assert.equal(calendarCells(week, { weekStart: 'mon' }).weeks.length, 1);
  // February 2027 runs Mon 1 .. Sun 28: exactly 4 rows
  const { weeks } = calendarCells([], { weekStart: 'mon', today: '2027-02-10' });
  assert.equal(weeks.length, 4);
  const flat = weeks.flat();
  assert.ok(flat.every((c) => c.index === -1 && !c.outside));
  assert.deepEqual([flat[0].date, flat[27].date], ['2027-02-01', '2027-02-28']);
});

test('render: a header row and one row of 7 cells per week, with day numbers', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  calendar.render(el, DATA, card(), { now: NOW });
  const root = el.querySelector('.view-calendar');
  assert.ok(root);
  assert.deepEqual(el.querySelectorAll('.cal-dow').map((d) => d.textContent), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(rows(el).length, 5);
  for (const r of rows(el)) assert.equal(r.querySelectorAll('.cal-cell').length, 7);
  const all = cells(el);
  assert.equal(all[0].querySelector('.cal-num').textContent, '30');
  assert.ok(all[0].classList.contains('outside'));
  assert.equal(all[0].getAttribute('data-scope'), null);
  assert.equal(all[1].getAttribute('data-date'), '2026-12-01');
  assert.equal(all[1].getAttribute('data-scope'), 'data.days.0.items');
});

test('render: today is marked, earlier days are past', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  calendar.render(el, DATA, card(), { now: NOW });
  const all = cells(el);
  const today = all.filter((c) => c.classList.contains('today'));
  assert.deepEqual(today.map((c) => c.getAttribute('data-date')), ['2026-12-08']);
  assert.ok(all[7].classList.contains('past')); // Mon 7 Dec
  assert.ok(!today[0].classList.contains('past'));
  assert.ok(!all[9].classList.contains('past')); // Wed 9 Dec
});

test('render: up to maxPerDay meeting lines (start time + subject), then +N', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  calendar.render(el, DATA, card(), { now: NOW });
  const tue8 = cells(el)[8];
  const lines = tue8.querySelectorAll('.cal-event');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].querySelector('.cal-time'), null); // all day: no time
  assert.equal(lines[0].querySelector('.cal-subject').textContent, 'Holiday');
  assert.ok(lines[0].classList.contains('all-day'));
  assert.equal(lines[1].querySelector('.cal-time').textContent, '09:30');
  assert.equal(lines[1].querySelector('.cal-subject').textContent, 'Planning');
  assert.ok(lines[1].classList.contains('now'));
  assert.equal(lines[1].getAttribute('title'), '09:30–10:30 Planning');
  const more = tue8.querySelector('.cal-more');
  assert.equal(more.textContent, '+2');
  assert.equal(more.getAttribute('title'), '2 more');
  assert.equal(tue8.querySelector('.cal-top').querySelector('.cal-more'), more); // beside the number
  // maxPerDay 4 shows all four, and no +N
  calendar.render(el, DATA, card({ maxPerDay: 4 }), { now: NOW });
  assert.equal(cells(el)[8].querySelectorAll('.cal-event').length, 4);
  assert.equal(cells(el)[8].querySelector('.cal-more'), null);
  // maxPerDay 0: only +N
  calendar.render(el, DATA, card({ maxPerDay: 0 }), { now: NOW });
  assert.equal(cells(el)[8].querySelectorAll('.cal-event').length, 0);
  assert.equal(cells(el)[8].querySelector('.cal-more').textContent, '+4');
});

test('render: meeting lines carry data-item/data-key, and a tap resolves to that meeting', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  el.setAttribute('data-card', 'cal');
  calendar.render(el, DATA, card({ maxPerDay: 4 }), { now: NOW });
  const lines = cells(el)[8].querySelectorAll('.cal-event');
  assert.deepEqual(lines.map((l) => l.getAttribute('data-item')), ['0', '1', '2', '3']);
  assert.deepEqual(lines.map((l) => l.getAttribute('data-key')), ['b', 'c', 'd', 'e']);
  const item = itemFromElement(lines[2], scopeData(lines[2], DATA));
  assert.equal(item.id, 'd');
  assert.equal(item.url, 'https://o/d');
  const standup = cells(el)[3].querySelector('.cal-event'); // Thu 3 Dec
  assert.equal(itemFromElement(standup, scopeData(standup, DATA)).id, 'a');
});

test('render: titles false shows a count per day instead of lines', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  calendar.render(el, DATA, card({ titles: false }), { now: NOW });
  assert.equal(el.querySelectorAll('.cal-event').length, 0);
  assert.equal(el.querySelectorAll('.cal-more').length, 0);
  assert.deepEqual(el.querySelectorAll('.cal-count').map((c) => c.textContent), ['1', '4']);
  assert.ok(el.querySelector('.view-calendar').classList.contains('no-titles'));
});

test('render: a plain list of days works (scope data.<i>.items); bad data renders an empty month', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  calendar.render(el, DATA.days, card(), { now: NOW });
  assert.equal(cells(el)[8].getAttribute('data-scope'), 'data.7.items');
  calendar.render(el, null, card(), { now: NOW });
  assert.ok(rows(el).length >= 4);
  assert.equal(el.querySelectorAll('.cal-event').length, 0);
  calendar.render(el, { days: [null, { date: 'nope' }, 7] }, card(), { now: NOW });
  assert.ok(rows(el).length >= 4);
});

test('render: text goes in as text', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const evil = december({ 8: [meeting('x', '09:00–10:00', '<img src=x onerror=alert(1)>')] });
  calendar.render(el, evil, card(), { now: NOW });
  assert.ok(!el.innerHTML.includes('<img'));
  assert.ok(el.innerHTML.includes('&lt;img'));
});

// ---------------------------------------------------------------- units (clock setting)
// Local times (no offset), so they read the same in any zone.
const timed = (extra = {}) => meeting('t', '22:13–23:00', 'Late', { start: '2026-12-08T22:13:00', end: '2026-12-08T23:00:00', ...extra });

test('startTime: from `start` through units (clock pref); `time` when start is missing; all-day empty', () => {
  assert.equal(startTime(timed(), { clock: '12h', units: 'metric' }), '10:13 PM');
  assert.equal(startTime(timed(), { clock: '24h', units: 'metric' }), '22:13');
  assert.equal(startTime(meeting('x', '09:30–10:00', 's')), '09:30');
  assert.equal(startTime(timed({ all_day: true }), { clock: '12h' }), '');
  assert.equal(startTime(timed({ start: 'garbage' }), { clock: '12h' }), '22:13', 'unparseable start: the plugin time');
});

test('render: a 12h card shows start times and a start–end tooltip through units', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = december({ 8: [timed()] });
  calendar.render(el, data, card(), { now: NOW, prefs: { clock: '12h', units: 'metric' } });
  const line = el.querySelector('.cal-event');
  assert.equal(line.querySelector('.cal-time').textContent, '10:13 PM');
  assert.equal(line.getAttribute('title'), '10:13 PM–11:00 PM Late');
  calendar.render(el, data, card(), { now: NOW, prefs: { clock: '24h', units: 'metric' } });
  assert.equal(el.querySelector('.cal-event').getAttribute('title'), '22:13–23:00 Late');
  // no start/end: the plugin's own time string
  calendar.render(el, DATA, card(), { now: NOW, prefs: { clock: '12h' } });
  assert.equal(el.querySelector('.cal-event').getAttribute('title'), '09:00–09:30 Standup');
});

test('calendarCells: the weekday header comes from units (date kind, weekday variant)', () => {
  const { head } = calendarCells(DATA.days, { weekStart: 'sun', today: '2026-12-08', prefs: { clock: '12h' } });
  assert.deepEqual(head, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
});
