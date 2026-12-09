// calendar view: a month grid of days, e.g. the m365 plugin's `days` (what: calendar,
// range: month; docs/satellites.md). Data: {days: [{date: "YYYY-MM-DD", items: [...]}]}
// or that list itself. The grid runs from the first to the last dated day, padded to
// whole weeks (a month gives 4-6 rows, a week one); without days, the month of today.
//   options.weekStart  the first column's day: "mon" (default), "sun", ... (3+ letters)
//   options.maxPerDay  meeting lines per day (default 2); "+N" beside the day number
//   options.titles     false: a count per day instead of lines (small cards)
// Each cell is div.cal-cell[data-date], with classes `outside` (padding, not a day of
// the data), `today` and `past` (before today; today is the browser's local date from
// ctx.now). A meeting line is div.cal-event[data-item=<index in that day's items>]
// [data-key=<its id>], inside a cell whose data-scope is that day's items
// ("data.days.3.items"), so a tap resolves to that meeting (gestures.js scopeData) and
// the card's items.on rules (e.g. open {{item.url}}) see it. Lines show the start time
// (from `time`, "09:30–10:00"; none for all-day ones; hidden by CSS in a narrow cell) and
// the subject, one line each, ellipsized. One DOM build per render; no timers.
import { h, toStr, opts, isObj, itemKey } from './util.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['weekStart', 'maxPerDay', 'titles'];

const DAY_MS = 86400000;
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DOW_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A day name ("mon", "Sunday") -> 0 (Sun) .. 6 (Sat); anything else -> 1 (Monday). */
export function weekStartIndex(v) {
  const i = DOW.indexOf(toStr(v).trim().slice(0, 3).toLowerCase());
  return i < 0 ? 1 : i;
}

// "YYYY-MM-DD" -> days since the epoch (UTC calendar arithmetic, no zones), or null.
function dayNumber(s) {
  const m = DATE_RE.exec(typeof s === 'string' ? s : '');
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ms) ? null : Math.round(ms / DAY_MS);
}

const pad = (n) => String(n).padStart(2, '0');
const utc = (n) => new Date(n * DAY_MS);
const dateOf = (n) => {
  const d = utc(n);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** Epoch seconds -> the browser's local date, "YYYY-MM-DD". */
export function localDate(seconds) {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A meeting's start time for its line: `time` up to the dash; '' for an all-day one. */
export function startTime(item) {
  if (!isObj(item) || item.all_day === true) return '';
  const t = toStr(item.time).split('–')[0].trim();
  return /^\d{1,2}:\d{2}$/.test(t) ? t : '';
}

/**
 * The grid -> {head: [7 weekday labels], weeks: [[7 cells]]}; a cell is
 * {date, day, index (into `days`, or -1), outside, today, past}.
 * `at`: {weekStart, today: "YYYY-MM-DD"}.
 */
export function calendarCells(days, at = {}) {
  const ws = weekStartIndex(at.weekStart);
  const today = typeof at.today === 'string' ? at.today : '';
  const byDay = new Map();
  (Array.isArray(days) ? days : []).forEach((d, i) => {
    const n = isObj(d) ? dayNumber(d.date) : null;
    if (n !== null && !byDay.has(n)) byDay.set(n, i);
  });
  let first;
  let last;
  if (byDay.size) {
    const ns = [...byDay.keys()];
    first = Math.min(...ns);
    last = Math.max(...ns);
  } else {
    const t = utc(dayNumber(today) ?? Math.floor(Date.now() / DAY_MS));
    first = Math.round(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1) / DAY_MS);
    last = Math.round(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1) / DAY_MS) - 1;
  }
  const dow = (n) => utc(n).getUTCDay();
  const start = first - ((dow(first) - ws + 7) % 7);
  const end = last + ((ws + 6 - dow(last)) % 7);
  const weeks = [];
  for (let w = start; w <= end; w += 7) {
    const week = [];
    for (let n = w; n < w + 7; n += 1) {
      const date = dateOf(n);
      const inData = byDay.has(n);
      week.push({
        date,
        day: utc(n).getUTCDate(),
        index: inData ? byDay.get(n) : -1,
        outside: byDay.size ? !inData : n < first || n > last,
        today: date === today,
        past: !!today && date < today,
      });
    }
    weeks.push(week);
  }
  const head = [];
  for (let i = 0; i < 7; i += 1) head.push(DOW_LABEL[(ws + i) % 7]);
  return { head, weeks };
}

function maxPerDayOf(o) {
  const n = o.maxPerDay;
  return Number.isInteger(n) && n >= 0 ? n : 2;
}

function eventLine(item, j) {
  const cls = ['cal-event'];
  if (isObj(item) && item.all_day === true) cls.push('all-day');
  if (isObj(item) && item.now === true) cls.push('now');
  if (isObj(item) && (item.past === true || item.state === 'past')) cls.push('past');
  const line = h('div', cls.join(' '));
  line.setAttribute('data-item', String(j));
  line.setAttribute('data-key', itemKey(item, j));
  const subject = toStr(isObj(item) ? item.subject ?? item.title ?? '' : item);
  const time = startTime(item);
  const full = isObj(item) && item.time ? `${toStr(item.time)} ${subject}` : subject;
  if (full) line.setAttribute('title', full);
  if (time) line.appendChild(h('span', 'cal-time', time));
  line.appendChild(h('span', 'cal-subject', subject));
  return line;
}

function render(el, data, card, ctx) {
  const o = opts(card);
  const list = Array.isArray(data) ? data : isObj(data) && Array.isArray(data.days) ? data.days : [];
  const scope = Array.isArray(data) ? 'data' : 'data.days';
  const titles = o.titles !== false;
  const perDay = maxPerDayOf(o);
  const now = ctx?.now ?? Date.now() / 1000;
  const { head, weeks } = calendarCells(list, { weekStart: o.weekStart, today: localDate(now) });
  const root = h('div', titles ? 'view-calendar' : 'view-calendar no-titles');
  const headRow = h('div', 'cal-head');
  for (const name of head) headRow.appendChild(h('div', 'cal-dow', name));
  root.appendChild(headRow);
  const body = h('div', 'cal-weeks');
  body.style.gridTemplateRows = `repeat(${weeks.length}, minmax(0, 1fr))`;
  for (const week of weeks) {
    const row = h('div', 'cal-week');
    for (const c of week) {
      const cls = ['cal-cell'];
      if (c.outside) cls.push('outside');
      if (c.today) cls.push('today');
      if (c.past) cls.push('past');
      const cell = h('div', cls.join(' '));
      cell.setAttribute('data-date', c.date);
      // the day number and "+N" share the top line, so a short cell keeps its lines
      const top = h('div', 'cal-top');
      top.appendChild(h('span', 'cal-num', c.day));
      cell.appendChild(top);
      const day = c.index >= 0 ? list[c.index] : null;
      const items = isObj(day) && Array.isArray(day.items) ? day.items : [];
      if (c.index >= 0) cell.setAttribute('data-scope', `${scope}.${c.index}.items`);
      if (titles) {
        const shown = Math.min(items.length, perDay);
        for (let j = 0; j < shown; j += 1) cell.appendChild(eventLine(items[j], j));
        const more = items.length - shown;
        if (more > 0) {
          const m = h('span', 'cal-more', `+${more}`);
          m.setAttribute('title', `${more} more`);
          top.appendChild(m);
        }
      } else if (items.length) {
        cell.appendChild(h('div', 'cal-count', items.length));
      }
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
  root.appendChild(body);
  el.replaceChildren(root);
}

export default { render, update: render };
