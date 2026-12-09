#!/usr/bin/env node
// The Outlook calendar cards end to end, on `static` sources holding the m365 plugin's
// `what: calendar` shape (docs/satellites.md): {value, label, range, count, items, days}.
//
//   node tests/e2e/calendar.mjs
//
// On each Chromium build (newest, plus Chromium 106 when present), at the K88's CSS
// viewports (601×961 portrait and 961×601 landscape, DPR 1.33), with three cards:
//   1. day (`table`, header: false: a state icon, the time, the subject, online or in
//      person): rows in time order, the in-progress meeting marked (circle-half in the
//      accent colour, the others hollow circles), the long subject cut short, nothing
//      overflowing sideways; unfocused, a tap focuses the card; focused, a tap expands
//      the row's detail (organizer, invitees, notes, Join), whose link opens the meeting
//      in the local page viewer, as does a focused long-press; without `notes` (the
//      plugin's previews: false) the detail has none; with no meetings, the `empty` text;
//   2. week (`stack` over `data.days`, a headerless table per day): one section per day
//      Monday to Sunday, headers "<label> ∙ <count>", empty days with the `empty` text,
//      and a focused tap on a row shows its detail;
//   3. month (`calendar`, maxPerDay 2): 4-6 rows of 7 cells, the weekday header Monday
//      first, today ringed in the accent colour, today's 4 meetings as 2 lines and "+2",
//      a tap on a meeting line resolving to that meeting (toast), no cell content
//      sticking out of its cell sideways;
//   4. no console errors.
// Card screenshots: calendar-<day|week|month>-<portrait|landscape>-<build>.png in
// $CALENDAR_SHOTS (default tests/e2e/out). Env: CHROMIUM_PATH (only that build), SHOT_TAG,
// PLAYWRIGHT_CORE, PY.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(HERE, 'out');
const HOME = os.homedir();
const SHOTS = process.env.CALENDAR_SHOTS || OUT; // where the calendar-*.png card shots go

const PW = process.env.PLAYWRIGHT_CORE
  || path.join(HOME, 'git/github.com/shitchell/playlite/node_modules/playwright-core');
const { chromium } = createRequire(import.meta.url)(PW);

function newestChromium() {
  const cache = path.join(HOME, '.cache', 'ms-playwright');
  const dirs = fs.readdirSync(cache)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    for (const sub of ['chrome-linux64', 'chrome-linux']) {
      const p = path.join(cache, d, sub, 'chrome');
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error(`no Chromium under ${cache}`);
}

function builds() {
  if (process.env.CHROMIUM_PATH) return [[process.env.SHOT_TAG || 'custom', process.env.CHROMIUM_PATH]];
  const out = [['newest', newestChromium()]];
  const c106 = path.join(HOME, '.cache/deckwall/c106/chrome-linux/chrome');
  if (fs.existsSync(c106)) out.push(['c106', c106]);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(what, fn, timeout = 20000, step = 100) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(step);
  }
  throw new Error(`timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

let failures = 0;
function check(ok, msg) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures += 1;
}

function writeJSON(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}


// ---------------------------------------------------------------- the plugin's shape
// Built around the real local clock (the browser runs in the same zone), as the plugin
// would (examples/satellite-work/plugins/m365.py, _calendar).
const pad = (n) => String(n).padStart(2, '0');
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayLabel = (d) => `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
function iso(d) {
  const off = -d.getTimezoneOffset();
  const a = Math.abs(off);
  return `${dateStr(d)}T${hm(d)}:00${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
const BASE = new Date();
BASE.setSeconds(0, 0);
const atMin = (m) => new Date(BASE.getTime() + m * 60000);
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

function meeting(id, subject, start, mins, extra = {}) {
  const end = new Date(start.getTime() + mins * 60000);
  const now = Date.now();
  const running = start.getTime() <= now && now < end.getTime();
  const sameDay = dateStr(start) === dateStr(end);
  const join = extra.online ? `https://example.invalid/join/${id}` : null;
  return {
    id, subject, start: iso(start), end: iso(end), all_day: false,
    time: sameDay ? `${hm(start)}–${hm(end)}` : `${hm(start)}–${DOW[end.getDay()]} ${hm(end)}`,
    location: extra.location || '', online: !!extra.online, join_url: join,
    url: join || `https://example.invalid/owa/${id}`, url_label: join ? 'Join' : 'Open in Outlook',
    where: [extra.location || '', extra.online ? 'online' : ''].filter(Boolean).join(' ∙ '),
    organizer: { name: 'Ada Lovelace', email: 'ada@example.com' },
    attendees: [
      { name: 'Grace Hopper', email: 'grace@example.com', type: 'required', response: 'accepted' },
      { name: 'Rosalind Franklin', email: 'rosalind@example.com', type: 'optional', response: 'tentative' },
    ],
    attendees_text: 'Grace Hopper (accepted)\nRosalind Franklin (tentative, optional)',
    notes: `Agenda for ${subject}:\n1. Numbers\n2. Risks`,
    show_as: 'busy', now: running, state: running ? 'now' : end.getTime() <= now ? 'past' : 'upcoming',
  };
}
// What the plugin sends with `previews: false`: no notes.
const noNotes = (m) => { const { notes, ...rest } = m; return rest; };

// Today's remaining meetings (past: hide): one running, three later.
const TODAY_ITEMS = [
  meeting('m-now', 'Sprint planning', atMin(-20), 60, { location: 'Room 4' }),
  meeting('m-1', 'Design review', atMin(120), 30, { online: true }),
  meeting('m-2', '1:1 with Grace', atMin(240), 30),
  meeting('m-3', 'Quarterly business review with the extended leadership team and partners', atMin(300), 60, { online: true }),
];
const TODAY = midnight(BASE);
const day = (d, items) => ({ date: dateStr(d), label: dayLabel(d), count: items.length, items });
const shape = (range, items, days) => ({
  value: items.length, label: `meetings left ${range === 'day' ? 'today' : `this ${range}`}`, range,
  today: dateStr(TODAY), start: iso(days.length ? midnight(new Date(`${days[0].date}T00:00`)) : TODAY),
  end: iso(addDays(new Date(`${days[days.length - 1].date}T00:00`), 1)), count: items.length, items, days,
});

const DAY_VALUE = shape('day', TODAY_ITEMS, [day(TODAY, TODAY_ITEMS)]);
const PRIVATE_ITEMS = TODAY_ITEMS.map(noNotes);
const PRIVATE_DAY_VALUE = shape('day', PRIVATE_ITEMS, [day(TODAY, PRIVATE_ITEMS)]);
const EMPTY_DAY_VALUE = shape('day', [], [day(TODAY, [])]);

const MONDAY = addDays(TODAY, -((TODAY.getDay() + 6) % 7));
const WEEK_DAYS = [];
const WEEK_ITEMS = [];
for (let i = 0; i < 7; i += 1) {
  const d = addDays(MONDAY, i);
  let items = [];
  if (dateStr(d) === dateStr(TODAY)) items = TODAY_ITEMS;
  else if (i % 3 === 0) items = [meeting(`w-${i}`, `Team sync ${i}`, new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10), 30)];
  WEEK_ITEMS.push(...items);
  WEEK_DAYS.push(day(d, items));
}
const WEEK_VALUE = shape('week', WEEK_ITEMS, WEEK_DAYS);

// The month: today has 4 meetings (over maxPerDay 2), another day one.
const FIRST = new Date(TODAY.getFullYear(), TODAY.getMonth(), 1);
const OTHER = TODAY.getDate() === 15 ? 16 : 15;
const MONTH_DAYS = [];
const MONTH_ITEMS = [];
for (let d = FIRST; d.getMonth() === FIRST.getMonth(); d = addDays(d, 1)) {
  let items = [];
  if (dateStr(d) === dateStr(TODAY)) items = TODAY_ITEMS;
  else if (d.getDate() === OTHER) items = [meeting('m-mid', 'Release retro', new Date(d.getFullYear(), d.getMonth(), d.getDate(), 11), 60)];
  MONTH_ITEMS.push(...items);
  MONTH_DAYS.push(day(d, items));
}
const MONTH_VALUE = shape('month', MONTH_ITEMS, MONTH_DAYS);

const src = (id, value) => ({ id, kind: 'static', value });

// ---------------------------------------------------------------- the cards
// The recommended cards (docs/config.md, "Calendar cards"); the month's tap toasts what
// it resolved instead of opening it.
// A focused tap on a day or week row expands this detail; the link in it (and a focused
// long-press) opens the meeting.
const DETAIL = "[{{item.url_label}}]({{item.url}}) ∙ {{item.time}} ∙ {{item.where|default:'no location'}}  \n"
  + '**Organizer:** {{item.organizer.name}} ∙ {{item.organizer.email}}  \n'
  + "**Invitees ({{item.attendees|count}}):**  \n{{item.attendees_text|default:'none'|breaks}}\n\n{{item.notes|breaks}}";
const MEETING_ITEMS = {
  detail: DETAIL,
  on: [
    { gesture: 'tap', when: 'card.focused', do: 'expand' },
    { gesture: 'longpress', when: 'card.focused', do: { open: '{{item.url}}' } },
  ],
};
const DAY_CARD = {
  id: 'today', source: 'cal-day', title: 'Today ∙ {{data.count}}', view: 'table',
  options: {
    header: false, empty: 'No more meetings today',
    columns: [
      { key: 'state', type: 'icon', label: '', icons: { now: 'circle-half', upcoming: 'circle', past: 'circle-check' }, colors: { now: 'var(--accent)', upcoming: 'var(--muted)', past: 'var(--muted)' } },
      { key: 'time', nowrap: true },
      { key: 'subject', strong: true, ellipsis: true },
      { key: 'online', type: 'icon', label: '', icons: { true: 'video', false: 'users' } },
    ],
  },
  items: MEETING_ITEMS,
};
const WEEK_CARD = {
  id: 'week', source: 'cal-week', title: 'This week ∙ {{data.count}}', view: 'stack',
  options: {
    each: 'data.days',
    section: {
      header: '**{{item.label}}** ∙ {{item.count}}', view: 'table', data: 'item.items', empty: 'No meetings',
      options: { header: false, columns: [{ key: 'time', nowrap: true }, { key: 'subject', strong: true, ellipsis: true }] },
    },
  },
  items: MEETING_ITEMS,
};
const MONTH_CARD = {
  id: 'month', source: 'cal-month', title: 'This month ∙ {{data.count}}', view: 'calendar',
  options: { maxPerDay: 2 },
  items: { on: [{ gesture: 'tap', do: { toast: 'tap {{item.id}} {{item.url}}' } }] },
};

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'work', links: { openIn: 'local' } });
  c('sources/cal-day.json', src('cal-day', DAY_VALUE));
  c('sources/cal-week.json', src('cal-week', WEEK_VALUE));
  c('sources/cal-month.json', src('cal-month', MONTH_VALUE));
  c('cards/today.json', DAY_CARD);
  c('cards/week.json', WEEK_CARD);
  c('cards/month.json', MONTH_CARD);
  c('dashboards/work.json', {
    id: 'work',
    cards: ['today', 'week', 'month'],
    layouts: {
      portrait: { grid: [8, 32], place: { today: [0, 0, 8, 7], week: [0, 7, 8, 12], month: [0, 19, 8, 13] } },
      landscape: { grid: [20, 12], place: { today: [0, 0, 8, 5], week: [0, 5, 8, 7], month: [8, 0, 12, 12] } },
    },
  });
  return dir;
}
function startServer(dataDir, port) {
  const env = { ...process.env, DECKWALL_DEMO_DATA: dataDir };
  const py38 = path.join(HOME, '.pyenv/versions/3.8.20/bin/python');
  if (!env.PY && fs.existsSync(py38)) env.PY = py38;
  const child = spawn(path.join(ROOT, 'scripts', 'serve-demo'), ['--port', String(port), '--host', '127.0.0.1'], {
    env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  return { child, log: () => log };
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } };
  kill('SIGTERM');
  const timer = setTimeout(() => kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
}


const sel = (id) => `#grid > [data-card="${id}"]`;
const screen = (base, body) => fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const putSource = (base, s) => fetch(`${base}/api/config/sources/${s.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clearToasts = (page) => page.evaluate(() => { for (const t of document.querySelectorAll('.chrome-toast')) t.remove(); });
const toastText = (page) => page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');

const probeDay = (page) => page.evaluate((s) => {
  const body = document.querySelector(`${s} .card-body`);
  if (!body) return null;
  const rows = [...body.querySelectorAll('tbody tr')];
  const subj = rows.map((r) => r.querySelector('td[data-col="subject"]'));
  return {
    title: document.querySelector(`${s} .card-title`)?.textContent ?? null,
    keys: rows.map((r) => r.getAttribute('data-key')),
    times: rows.map((r) => r.querySelector('td[data-col="time"]').textContent),
    state: rows.map((r) => r.querySelector('td[data-col="state"] svg')?.getAttribute('data-icon') ?? null),
    stateColor: rows.map((r) => getComputedStyle(r.querySelector('td[data-col="state"] .cell-icon-box')).color),
    where: rows.map((r) => r.querySelector('td[data-col="online"] svg')?.getAttribute('data-icon') ?? null),
    cut: subj.map((td) => td.scrollWidth > td.clientWidth),
    oneLine: rows.every((r) => r.getBoundingClientRect().height < 40),
    empty: body.querySelector('.table-empty')?.textContent ?? null,
    overflow: body.scrollWidth > body.clientWidth + 1,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  };
}, sel('today'));

const probeWeek = (page) => page.evaluate((s) => {
  const body = document.querySelector(`${s} .card-body`);
  if (!body) return null;
  const secs = [...body.querySelectorAll('.stack-section')];
  return {
    headers: secs.map((x) => x.querySelector('.stack-header')?.textContent ?? null),
    rows: secs.map((x) => [...x.querySelectorAll('tbody tr')].map((r) => r.getAttribute('data-key'))),
    empties: secs.map((x) => x.querySelector('.stack-empty')?.textContent ?? null),
    overflow: body.scrollWidth > body.clientWidth + 1,
  };
}, sel('week'));

const probeMonth = (page) => page.evaluate((s) => {
  const body = document.querySelector(`${s} .card-body`);
  const root = body?.querySelector('.view-calendar');
  if (!root) return null;
  const weeks = [...root.querySelectorAll('.cal-week')];
  const cells = [...root.querySelectorAll('.cal-cell')];
  const today = cells.filter((c) => c.classList.contains('today'));
  const sticksOut = [];
  for (const c of cells) {
    const r = c.getBoundingClientRect();
    if (c.scrollWidth > c.clientWidth + 1) sticksOut.push(`${c.getAttribute('data-date')} scroll`);
    for (const k of c.children) {
      const b = k.getBoundingClientRect();
      if (b.left < r.left - 0.5 || b.right > r.right + 0.5) sticksOut.push(`${c.getAttribute('data-date')} ${k.className}`);
    }
  }
  const tc = today[0];
  return {
    head: [...root.querySelectorAll('.cal-dow')].map((d) => d.textContent),
    rows: weeks.map((w) => w.querySelectorAll('.cal-cell').length),
    today: today.map((c) => c.getAttribute('data-date')),
    ring: tc ? getComputedStyle(tc).boxShadow : null,
    todayLines: tc ? [...tc.querySelectorAll('.cal-event')].map((e) => [e.getAttribute('data-key'), e.textContent]) : [],
    todayMore: tc?.querySelector('.cal-more')?.textContent ?? null,
    // today's lines and +N are whole inside the cell (not clipped at its bottom)
    todayClipped: tc ? [...tc.querySelectorAll('.cal-event, .cal-more')].filter((k) => k.getBoundingClientRect().bottom > tc.getBoundingClientRect().bottom + 0.5).map((k) => k.className) : [],
    times: tc ? [...tc.querySelectorAll('.cal-time')].map((k) => k.textContent) : [],
    sticksOut,
    rootFits: root.getBoundingClientRect().height <= body.getBoundingClientRect().height + 1,
    overflow: body.scrollWidth > body.clientWidth + 1,
  };
}, sel('month'));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const dataDir = makeData();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dataDir, port);
  let browser = null;
  const cleanup = async () => {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server.child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(sig, () => cleanup().finally(() => process.exit(code)));
  }
  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });

    for (const [name, exe] of builds()) {
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      for (const [size, vp] of [['portrait', { width: 601, height: 961 }], ['landscape', { width: 961, height: 601 }]]) {
        const tag = `${size} ${name}`;
        await putSource(base, src('cal-day', DAY_VALUE));
        const errors = [];
        const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1.33125 });
        // the page viewer loads the opened url: answer it locally
        await ctx.route('https://example.invalid/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>meeting</p>' }));
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/`);

        // 1. day
        let d = await waitFor('the day table', async () => { const q = await probeDay(page); return q && q.keys.length === 4 && q; });
        await sleep(300);
        d = await probeDay(page);
        check(d.title === 'Today ∙ 4', `${tag}: day title (${d.title})`);
        check(same(d.keys, ['m-now', 'm-1', 'm-2', 'm-3']), `${tag}: day rows in time order (${d.keys})`);
        check(same(d.times, TODAY_ITEMS.map((m) => m.time)), `${tag}: day times (${d.times})`);
        check(same(d.state, ['circle-half', 'circle', 'circle', 'circle']), `${tag}: the in-progress meeting is marked (${d.state})`);
        check(d.stateColor[0] !== d.stateColor[1], `${tag}: in the accent colour (${d.stateColor[0]} vs ${d.stateColor[1]})`);
        check(same(d.where, ['users', 'video', 'users', 'video']), `${tag}: online / in-person icons (${d.where})`);
        check(d.cut[3] && !d.cut[0], `${tag}: the long subject is cut short, the short one isn't (${d.cut})`);
        check(d.oneLine, `${tag}: every day row is one line`);
        check(!d.overflow, `${tag}: nothing overflows the day card sideways`);

        // 2. week
        const w = await waitFor('the week stack', async () => { const q = await probeWeek(page); return q && q.headers.length === 7 && q; });
        check(same(w.headers, WEEK_DAYS.map((x) => `${x.label} ∙ ${x.count}`)), `${tag}: one week section per day with its count (${w.headers})`);
        check(same(w.rows, WEEK_DAYS.map((x) => x.items.map((m) => m.id))), `${tag}: each day's meetings (${JSON.stringify(w.rows)})`);
        check(same(w.empties, WEEK_DAYS.map((x) => (x.items.length ? null : 'No meetings'))), `${tag}: empty days show the empty text (${w.empties})`);
        check(!w.overflow, `${tag}: nothing overflows the week card sideways`);

        // 3. month
        const m = await waitFor('the month grid', async () => probeMonth(page));
        check(same(m.head, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']), `${tag}: weekday header (${m.head})`);
        check(m.rows.length >= 4 && m.rows.length <= 6 && m.rows.every((n) => n === 7), `${tag}: ${m.rows.length} rows of 7 cells (${m.rows})`);
        check(same(m.today, [dateStr(TODAY)]), `${tag}: today is marked (${m.today})`);
        check(/inset/.test(m.ring || '') && !/none/.test(m.ring || 'none'), `${tag}: today has an inset ring (${m.ring})`);
        check(same(m.todayLines.map((x) => x[0]), ['m-now', 'm-1']) && m.todayLines[1][1].endsWith(TODAY_ITEMS[1].subject)
          && same(m.times, TODAY_ITEMS.slice(0, 2).map((x) => x.time.split('–')[0])),
        `${tag}: today's first 2 meetings as lines, start time and subject (${JSON.stringify(m.todayLines)})`);
        check(m.todayMore === '+2', `${tag}: and +2 (${m.todayMore})`);
        check(m.todayClipped.length === 0, `${tag}: today's lines and +2 fit the cell's height (clipped: ${m.todayClipped})`);
        check(m.sticksOut.length === 0, `${tag}: nothing sticks out of a cell sideways (${m.sticksOut.slice(0, 5)})`);
        check(m.rootFits && !m.overflow, `${tag}: the grid fits the month card`);

        await clearToasts(page);
        for (const id of ['today', 'week', 'month']) {
          await page.locator(sel(id)).screenshot({ path: path.join(SHOTS, `calendar-${id === 'today' ? 'day' : id}-${size}-${name}.png`) });
        }

        // a tap on today's second meeting line in the month, then on the other day's
        await page.click(`${sel('month')} .cal-cell.today .cal-event[data-item="1"]`);
        let t = await waitFor('the month tap toast', async () => { const x = await toastText(page); return x.includes('tap ') && x; }).catch((e) => e.message);
        check(t.includes(`tap m-1 ${TODAY_ITEMS[1].url}`), `${tag}: a tap on a month line resolves to that meeting (${t})`);
        await clearToasts(page);
        await page.click(`${sel('month')} .cal-cell:not(.today) .cal-event`);
        t = await waitFor('the second month tap toast', async () => { const x = await toastText(page); return x.includes('tap ') && x; }).catch((e) => e.message);
        check(t.includes('tap m-mid https://example.invalid/owa/m-mid'), `${tag}: and on another day's line to that one (${t})`);
        await clearToasts(page);

        // unfocused, a tap on a day row focuses the card; focused, it expands the detail
        const dayRow = (k) => `${sel('today')} tbody tr[data-key="${k}"]:not(.row-detail) td[data-col="subject"]`;
        const isFocused = (id) => page.evaluate((s) => !!document.querySelector(s)?.classList.contains('focused'), sel(id));
        const detailOf = (id) => page.evaluate((s) => [...document.querySelectorAll(`${s} .item-detail`)].map((x) => x.innerText), sel(id));
        await page.click(dayRow('m-1'));
        check(await waitFor('the day card to focus', () => isFocused('today')).catch(() => false), `${tag}: an unfocused tap focuses the day card`);
        await sleep(600); // the focus transition
        check((await detailOf('today')).length === 0, `${tag}: and expands nothing`);
        await page.click(dayRow('m-1'));
        const det = await waitFor('the day detail', async () => (await detailOf('today'))[0]).catch((e) => e.message);
        check(/Organizer: Ada Lovelace/.test(det) && /Grace Hopper \(accepted\)/.test(det) && /Agenda for Design review:/.test(det) && /\bJoin\b/.test(det) && /online/.test(det)
          && /Grace Hopper \(accepted\)\s*\n\s*Rosalind Franklin/.test(det) && /Agenda for Design review:\s*\n/.test(det),
          `${tag}: a focused tap shows the detail: organizer, invitees and notes line by line, Join, online (${JSON.stringify(det)})`);
        const detRow = await page.evaluate((s) => document.querySelector(`${s} tr.row-detail`)?.previousElementSibling?.getAttribute('data-key'), sel('today'));
        check(detRow === 'm-1', `${tag}: right under that row (${detRow})`);
        const linkColor = await page.evaluate((s) => {
          const a = document.querySelector(`${s} .item-detail a`);
          const probe = document.createElement('span');
          probe.style.color = 'var(--accent)';
          document.body.appendChild(probe);
          const want = getComputedStyle(probe).color;
          probe.remove();
          return a ? [getComputedStyle(a).color, want] : null;
        }, sel('today'));
        check(linkColor && linkColor[0] === linkColor[1], `${tag}: the detail's link is in the accent colour (${linkColor})`);
        await sleep(400); // the detail's open animation
        await page.locator(`${sel('today')} .card-body`).screenshot({ path: path.join(SHOTS, `calendar-day-detail-${size}-${name}.png`) });
        // the link in the detail opens the meeting in the page viewer
        await page.click(`${sel('today')} .item-detail a`);
        const pageSrc = () => page.evaluate(() => {
          const p = document.querySelector('[data-chrome="page"]');
          const f = p && p.querySelector('iframe');
          return p && !p.hidden && f ? f.getAttribute('src') : null;
        });
        let viewer = await waitFor('the page viewer', pageSrc).catch((e) => e.message);
        check(viewer === TODAY_ITEMS[1].url, `${tag}: the detail's Join link opens the meeting (${viewer})`);
        await page.goBack();
        await waitFor('the viewer to close', () => page.evaluate(() => document.querySelector('[data-chrome="page"]').hidden)).catch(() => false);
        // a focused long-press on a row opens it too
        const box = await page.locator(dayRow('m-2')).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await sleep(900);
        await page.mouse.up();
        viewer = await waitFor('the page viewer (long-press)', pageSrc).catch((e) => e.message);
        check(viewer === TODAY_ITEMS[2].url, `${tag}: a focused long-press on a row opens it (${viewer})`);
        await page.goBack();
        await waitFor('the viewer to close', () => page.evaluate(() => document.querySelector('[data-chrome="page"]').hidden)).catch(() => false);

        // privacy: with previews: false the plugin sends no notes, and the detail has none
        await putSource(base, src('cal-day', PRIVATE_DAY_VALUE));
        await waitFor('the private data', async () => { const q = await probeDay(page); return q && q.keys.length === 4; });
        await sleep(300);
        if (!(await detailOf('today')).length) await page.click(dayRow('m-1'));
        const priv = await waitFor('the private detail', async () => (await detailOf('today'))[0]).catch((e) => e.message);
        check(/Organizer: Ada Lovelace/.test(priv) && !/Agenda/.test(priv), `${tag}: with previews off the detail has no notes (${JSON.stringify(priv)})`);
        await page.goBack(); // unfocus
        await waitFor('the day card to unfocus', async () => !(await isFocused('today'))).catch(() => false);

        // the week: focused, a tap on a row expands its detail too
        await screen(base, { focus: 'week' });
        await waitFor('the week card to focus', () => isFocused('week'));
        await sleep(600);
        await page.click(`${sel('week')} .stack-section[data-section="${WEEK_DAYS.findIndex((x) => x.items.length)}"] tbody tr:first-child td[data-col="subject"]`);
        const wd = await waitFor('the week detail', async () => (await detailOf('week'))[0]).catch((e) => e.message);
        check(/Organizer: Ada Lovelace/.test(wd) && /Agenda for/.test(wd), `${tag}: a focused tap on a week row shows its detail (${JSON.stringify(wd.slice(0, 80))})`);
        await screen(base, { focus: null });
        await waitFor('the week card to unfocus', async () => !(await isFocused('week'))).catch(() => false);

        // no meetings left: the empty text
        await putSource(base, src('cal-day', EMPTY_DAY_VALUE));
        const e = await waitFor('the empty day', async () => { const q = await probeDay(page); return q && q.empty && q; }).catch(() => null);
        check(e && e.empty === 'No more meetings today' && e.keys.length === 0 && e.title === 'Today ∙ 0', `${tag}: no meetings left shows the empty text (${e && [e.empty, e.title]})`);

        check(errors.length === 0, `${tag}: no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
        await ctx.close();
      }
      await browser.close();
      browser = null;
    }
  } finally {
    await cleanup();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
