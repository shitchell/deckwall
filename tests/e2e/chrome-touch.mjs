#!/usr/bin/env node
// Touch checks for the v0.1 chrome (drawer, card sheet, back gestures), with real touch
// input emulated over CDP (Input.dispatchTouchEvent), so Pointer Events, touch-action
// and pointercancel behave as on the tablet.
//
//   node tests/e2e/chrome-touch.mjs
//   CHROMIUM_PATH=~/.cache/deckwall/c106/chrome-linux/chrome SHOT_TAG=c106 node tests/e2e/chrome-touch.mjs
//
// Serves a throwaway copy of examples/demo (network sources pointed at a closed local
// port: no network), writes PNGs to tests/e2e/out/, exits non-zero on any failed check.
// DEBUG_TOUCH=1 logs the pointer/click/popstate sequence around the card-sheet steps.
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
const W = 1280;
const H = 800;

function newestChromium() {
  const cache = path.join(HOME, '.cache', 'ms-playwright');
  const dirs = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    for (const sub of ['chrome-linux64', 'chrome-linux']) {
      const p = path.join(cache, d, sub, 'chrome');
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error(`no Chromium under ${cache}`);
}

const PW = process.env.PLAYWRIGHT_CORE || path.join(HOME, 'git/github.com/shitchell/playlite/node_modules/playwright-core');
const { chromium } = createRequire(import.meta.url)(PW);
const CHROME = process.env.CHROMIUM_PATH || newestChromium();
const TAG = process.env.SHOT_TAG ? `-${process.env.SHOT_TAG}` : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2));

let failures = 0;
function check(ok, msg) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures += 1;
}

async function waitFor(fn, timeout = 5000, every = 50) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch {
      last = null;
    }
    await sleep(every);
  }
  return last;
}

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

function prepareData(dir) {
  fs.cpSync(path.join(ROOT, 'examples', 'demo'), dir, { recursive: true });
  const srcDir = path.join(dir, 'config', 'sources');
  for (const f of fs.readdirSync(srcDir)) {
    const p = path.join(srcDir, f);
    const src = readJSON(p);
    if (src.kind === 'http') src.request.url = 'http://127.0.0.1:9/';
    else if (src.kind === 'plugin') src.options = { ...(src.options || {}), base: 'http://127.0.0.1:9' };
    else continue;
    writeJSON(p, src);
  }
  const sp = path.join(dir, 'config', 'settings.json');
  writeJSON(sp, { ...readJSON(sp), theme: 'midnight', dashboard: 'main', discovery: { enabled: false } });
  // A dashboard of the two cards that defeat an edge swipe without the edge strips:
  // an html card (an iframe eats the touches) and a sideways-scrolling body.
  const cfg = path.join(dir, 'config');
  const wide = Array.from({ length: 40 }, (_, i) => `col${i}`).join('|').repeat(4);
  writeJSON(path.join(cfg, 'sources', 'framed.json'), { id: 'framed', kind: 'static', value: '<div style="height:100vh;background:#234;color:#fff">an iframe</div>' });
  writeJSON(path.join(cfg, 'sources', 'wide.json'), { id: 'wide', kind: 'static', value: wide });
  writeJSON(path.join(cfg, 'cards', 'framed.json'), { id: 'framed', source: 'framed', view: 'html', title: 'Framed', style: [{ '--card-pad': '0px' }] });
  writeJSON(path.join(cfg, 'cards', 'wide.json'), { id: 'wide', source: 'wide', view: 'text', title: 'Wide', style: [{ '--card-pad': '0px' }] });
  writeJSON(path.join(cfg, 'dashboards', 'touch.json'), {
    id: 'touch', cards: ['framed', 'wide'],
    layouts: { landscape: { grid: [2, 1], place: { framed: [0, 0, 1, 1], wide: [1, 0, 1, 1] } } },
  });
  // Row actions: a plugin source (no network) with a list value and a list-returning
  // action for a menu's `from` entry; the card, menu and dashboard are made via the API.
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', 'rowsplug.py'), [
    'KIND = "rowsplug"',
    '',
    'ROWS = [',
    '    {"id": "a", "title": "Alpha", "url": "https://example.invalid/a"},',
    '    {"id": "b", "title": "Beta", "url": "https://example.invalid/b"},',
    ']',
    '',
    '',
    'async def fetch(options, ctx):',
    '    return ROWS',
    '',
    '',
    'async def more(options, args, ctx):',
    '    return [{"name": "One"}, {"name": "Two"}]',
    '',
    '',
    'def boom(options, args, ctx):',
    '    raise RuntimeError("kaput")',
    '',
    '',
    'ACTIONS = {"more": more, "boom": boom}',
    '',
  ].join('\n'));
  writeJSON(path.join(cfg, 'sources', 'rows.json'), { id: 'rows', kind: 'plugin', plugin: 'rowsplug', actions: { more: { plugin: 'more' }, boom: { plugin: 'boom', refresh: false } } });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckwall-touch-'));
  fs.rmSync(dataDir, { recursive: true });
  prepareData(dataDir);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, DECKWALL_DEMO_DATA: dataDir };
  const py38 = path.join(HOME, '.pyenv/versions/3.8.20/bin/python');
  if (!env.PY && fs.existsSync(py38)) env.PY = py38;
  const server = spawn(path.join(ROOT, 'scripts', 'serve-demo'), ['--port', String(port), '--host', '127.0.0.1'], {
    env, cwd: ROOT, stdio: 'ignore', detached: true,
  });
  let browser = null;
  const api = async (method, p, body) => {
    const res = await fetch(base + p, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const t = await res.text();
    return t ? JSON.parse(t) : null;
  };
  try {
    await waitFor(async () => (await api('GET', '/api/health'))?.ok, 30000, 200);
    await api('POST', '/api/screen', { dashboard: 'main' });
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    console.log(`browser: ${browser.version()} (${CHROME})`);
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: true, isMobile: false });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })),
    });
    async function swipe(x0, y0, x1, y1, ms = 200, steps = 10) {
      await touch('touchStart', [[x0, y0]]);
      for (let i = 1; i <= steps; i++) {
        await sleep(ms / steps);
        await touch('touchMove', [[x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]]);
      }
      await touch('touchEnd', []);
    }
    async function tap(x, y) {
      await touch('touchStart', [[x, y]]);
      await sleep(40);
      await touch('touchEnd', []);
    }
    async function longpress(x, y) {
      await touch('touchStart', [[x, y]]);
      await sleep(900);
      await touch('touchEnd', []);
    }
    const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}${TAG}.png`) });
    const focused = () => page.evaluate(() => document.querySelector('.card.focused')?.dataset.card ?? null);
    const isOpen = (sel) => page.evaluate((s) => document.querySelector(s).classList.contains('open'), sel);
    const settled = () => sleep(450); // > --motion-medium
    const center = async (id) => {
      const r = await page.evaluate((i) => {
        const b = document.querySelector(`.card[data-card="${i}"]`).getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      }, id);
      return r;
    };

    // Long-press enters layout edit mode; its ⋯ button opens the card sheet.
    const btnCenter = (sel) => page.evaluate((q) => {
      const r = document.querySelector(q).getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, sel);
    async function sheetFor(id) {
      await longpress(...(await center(id)));
      await waitFor(() => page.evaluate(() => document.body.classList.contains('editing')));
      await tap(...(await btnCenter('.edit-ctx')));
    }

    await page.goto(base + '/');
    await page.waitForSelector('.card[data-card="todo"]');
    await sleep(800);
    const startLen = await page.evaluate(() => history.length);

    // ---- focus, then the edge-swipe Back gesture -------------------------------
    await tap(...(await center('todo')));
    check(await waitFor(async () => (await focused()) === 'todo'), 'tap focuses the todo card');
    await settled();
    const rect = await page.evaluate(() => document.querySelector('.card.focused').getBoundingClientRect().toJSON());
    check(rect.left >= 48 && rect.top >= 48 && W - rect.right >= 48 && H - rect.bottom >= 48,
      `zoom margin >= 48px all round (${Math.round(rect.left)},${Math.round(rect.top)} .. ${Math.round(W - rect.right)},${Math.round(H - rect.bottom)})`);
    const dim = await page.evaluate(() => getComputedStyle(document.querySelector('.chrome-backdrop')).opacity);
    check(dim === '1', `the focus backdrop is shown (opacity ${dim})`);
    await shot('touch-focused');
    await swipe(4, H / 2, 260, H / 2);
    check(await waitFor(async () => (await focused()) === null), 'swipe in from the left edge unfocuses');
    await settled();
    check(!(await isOpen('.chrome-drawer')), 'and does not open the drawer');

    await tap(...(await center('todo')));
    await waitFor(async () => (await focused()) === 'todo');
    await settled();
    await swipe(W - 4, H / 2, W - 260, H / 2);
    check(await waitFor(async () => (await focused()) === null), 'swipe in from the right edge unfocuses');
    await settled();

    // ---- tap outside -----------------------------------------------------------
    await tap(...(await center('todo')));
    await waitFor(async () => (await focused()) === 'todo');
    await settled();
    await tap(W / 2, 30); // the backdrop above the zoomed card
    check(await waitFor(async () => (await focused()) === null), 'tap on the backdrop outside the card unfocuses');
    await settled();

    // ---- fullscreen focus: the edge swipe over the card itself ------------------
    await api('PATCH', '/api/config/settings', { focus: { mode: 'fullscreen' } });
    await waitFor(() => page.evaluate(() => document.body.dataset.focusMode === 'fullscreen'));
    await tap(...(await center('todo')));
    await waitFor(async () => (await focused()) === 'todo');
    await settled();
    await swipe(4, H / 2, 260, H / 2);
    check(await waitFor(async () => (await focused()) === null), 'fullscreen: swipe in from the left edge (over the card) unfocuses');
    await settled();
    await tap(...(await center('todo')));
    await waitFor(async () => (await focused()) === 'todo');
    await settled();
    await swipe(W - 4, H / 2, W - 260, H / 2);
    check(await waitFor(async () => (await focused()) === null), 'fullscreen: swipe in from the right edge (over the card) unfocuses');
    await api('PATCH', '/api/config/settings', { focus: { mode: 'zoom' } });
    await settled();

    // ---- drawer: open and close by swipe ---------------------------------------
    await swipe(4, H / 2, 300, H / 2);
    check(await waitFor(() => isOpen('.chrome-drawer')), 'swipe in from the left edge opens the drawer');
    await settled();
    const dr = await page.evaluate(() => document.querySelector('.chrome-drawer').getBoundingClientRect().left);
    check(Math.abs(dr) < 1, `drawer slid fully in (left ${dr})`);
    check(await page.evaluate(() => !!document.querySelector('.chrome-drawer .chrome-item.current')), 'current dashboard highlighted');
    await shot('touch-drawer');
    await swipe(200, H / 2, 20, H / 2);
    check(await waitFor(async () => !(await isOpen('.chrome-drawer'))), 'swipe left on the drawer closes it');
    await settled();
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.chrome-drawer')).visibility === 'hidden'), 'closed drawer is hidden');

    // In from the right edge opens it too (Fully Kiosk keeps the left edge).
    await swipe(W - 4, H / 2, W - 300, H / 2);
    check(await waitFor(() => isOpen('.chrome-drawer')), 'swipe in from the right edge opens the drawer');
    await settled();
    await swipe(200, H / 2, 20, H / 2);
    await waitFor(async () => !(await isOpen('.chrome-drawer')));
    await settled();

    // ---- layout edit mode: resize by an edge, move with swap, ⋯, tap out ---------
    await api('PUT', '/api/config/dashboards/edit', {
      id: 'edit', cards: ['todo', 'weather', 'hn'],
      layouts: { landscape: { grid: [2, 2], place: { todo: [0, 0, 1, 1], weather: [1, 0, 1, 1], hn: [0, 1, 1, 1] } } },
    });
    await api('POST', '/api/screen', { dashboard: 'edit' });
    await waitFor(() => page.evaluate(() => document.body.dataset.dashboard === 'edit'));
    await settled();
    const placeOf = async (cid) => (await api('GET', '/api/config/dashboards/edit')).layouts.landscape.place[cid];
    const editing = () => page.evaluate(() => document.body.classList.contains('editing'));
    await longpress(...(await center('weather')));
    check(await waitFor(editing), 'long-press on a card enters edit mode');
    await shot('touch-edit');
    // weather's bottom edge down into the free cell: 1x2
    const [jx, jb] = await page.evaluate(() => {
      const r = document.querySelector('.edit-frame').getBoundingClientRect();
      return [r.left + r.width / 4, r.bottom];
    });
    await swipe(jx, jb, jx, H - 60, 400, 12);
    check(await waitFor(async () => JSON.stringify(await placeOf('weather')) === '[1,0,1,2]'), `dragging the bottom edge resizes and saves (${JSON.stringify(await placeOf('weather'))})`);
    await tap(20, H / 4); // the scrim, over todo: selects it (edit mode stays open)
    check(await waitFor(() => page.evaluate(() => document.querySelector('[data-card="todo"]')?.classList.contains('edit-target'))) && await editing(),
      'a tap through the scrim on another card selects it');
    await tap(...(await btnCenter('.edit-done')));
    check(await waitFor(async () => !(await editing())), 'the toolbar\'s Done leaves edit mode');
    // todo dragged by ✥ onto hn: they swap
    await longpress(...(await center('todo')));
    await waitFor(editing);
    await settled();
    const [mx, my] = await btnCenter('.edit-move');
    await touch('touchStart', [[mx, my]]);
    await sleep(80);
    for (let i = 1; i <= 12; i++) {
      await sleep(30);
      await touch('touchMove', [[mx, my + ((H / 2) * i) / 12]]);
    }
    await touch('touchEnd', []);
    check(await waitFor(async () => JSON.stringify(await placeOf('todo')) === '[0,1,1,1]' && JSON.stringify(await placeOf('hn')) === '[0,0,1,1]'), 'dragging ✥ onto another card swaps them');
    await tap(...(await btnCenter('.edit-done')));
    await waitFor(async () => !(await editing()));
    await api('POST', '/api/screen', { dashboard: 'main' });
    await waitFor(() => page.evaluate(() => document.body.dataset.dashboard === 'main'));
    await settled();

    // ---- two-finger swipes switch dashboards, with a toast; one finger doesn't --
    const touch2 = (type, pts) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })),
    });
    async function swipe2(dx, ms = 250, steps = 10) {
      const p0 = [[W / 2 - 60, H / 2], [W / 2 + 60, H / 2 + 30]];
      await touch2('touchStart', p0);
      for (let i = 1; i <= steps; i++) {
        await sleep(ms / steps);
        await touch2('touchMove', p0.map(([x, y]) => [x + (dx * i) / steps, y]));
      }
      await touch2('touchEnd', []);
    }
    const dashNow = () => page.evaluate(() => document.body.dataset.dashboard);
    const before = await dashNow();
    // The pager: mid-drag the neighbour shows in #peek beside the grid; a short drag
    // springs back, a long one lands on the neighbour.
    {
      const p0 = [[W / 2 - 60, H / 2], [W / 2 + 60, H / 2 + 30]];
      await touch2('touchStart', p0);
      for (let i = 1; i <= 8; i++) {
        await sleep(40);
        await touch2('touchMove', p0.map(([x, y]) => [x - 30 * i, y]));
      }
      const mid = await page.evaluate(() => {
        const pk = document.getElementById('peek');
        return { shown: getComputedStyle(pk).display !== 'none', cards: pk.querySelectorAll('.card').length,
          left: Math.round(pk.getBoundingClientRect().left), gridLeft: Math.round(document.getElementById('grid').getBoundingClientRect().left),
          paging: document.body.classList.contains('paging'),
          bg: getComputedStyle(pk).backgroundColor, noblur: document.body.classList.contains('paging-noblur') };
      });
      check(mid.shown && mid.cards > 0 && mid.paging, `mid-drag: the neighbour is rendered in #peek (${JSON.stringify(mid)})`);
      check(mid.gridLeft < -200 && mid.left < W && mid.left > 0, 'and both slide with the fingers');
      check(mid.bg === 'rgba(0, 0, 0, 0)' && !mid.noblur, `by default the wallpaper shows through and the blur stays (${mid.bg}, noblur ${mid.noblur})`);
      await sleep(400); // slow: no flick
      await touch2('touchMove', p0.map(([x, y]) => [x - 60, y]));
      await sleep(200);
      await touch2('touchEnd', []);
      await sleep(500);
      const back = await page.evaluate(() => ({ dash: document.body.dataset.dashboard, peek: getComputedStyle(document.getElementById('peek')).display, cards: document.getElementById('peek').children.length }));
      check(back.dash === before && back.peek === 'none' && back.cards === 0, `a short drag springs back and the peek is torn down (${JSON.stringify(back)})`);
    }
    await swipe(W / 2 + 200, H / 2, W / 2 - 200, H / 2);
    await sleep(400);
    check((await dashNow()) === before, `a one-finger swipe leaves the dashboard alone (${before})`);
    await swipe2(-320);
    check(await waitFor(async () => (await dashNow()) !== before), 'a two-finger swipe left switches dashboard');
    const after = await dashNow();
    const toastText = await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.chrome-toast')].map((t) => t.textContent).join('|')));
    check(toastText.includes(after), `the switch toasts the new dashboard (${toastText})`);
    await swipe2(320);
    check(await waitFor(async () => (await dashNow()) === before), 'a two-finger swipe right switches back');
    // Rapid switches: one toast, updated in place (unless dashboardSwitchToastStack).
    const toasts = () => page.evaluate(() => [...document.querySelectorAll('.chrome-toast')].map((t) => t.textContent));
    await sleep(4500); // let earlier toasts expire
    for (const d of ['photos', 'work', 'photos']) await api('POST', '/api/screen', { dashboard: d });
    await waitFor(async () => (await dashNow()) === 'photos');
    await sleep(300);
    const one = await toasts();
    check(one.length === 1 && one[0] === 'photos', `rapid switches leave one toast (${JSON.stringify(one)})`);
    await api('PATCH', '/api/config/settings', { screen: { dashboardSwitchToastStack: true } });
    await sleep(4500);
    for (const d of ['work', 'photos']) await api('POST', '/api/screen', { dashboard: d });
    // Wait for the toasts themselves: the dashboard was already 'photos' before these two
    // switches, so waiting for it returned at once, and 300 ms was sometimes too little
    // for both switches to arrive and render (seen once on the newest Chromium: []).
    const stacked = await waitFor(async () => ((await toasts()).length === 2 ? toasts() : null), 3000);
    check(stacked?.length === 2, `with dashboardSwitchToastStack they stack (${JSON.stringify(stacked ?? (await toasts()))})`);
    await api('PATCH', '/api/config/settings', { screen: { dashboardSwitchToastStack: false } });
    await api('POST', '/api/screen', { dashboard: 'main' });
    await waitFor(async () => (await dashNow()) === 'main');
    await settled();

    // ---- the circle gesture: opens the drawer, with a glitter trail -------------
    async function circle(cx, cy, r, ms = 700, steps = 36, turns = 1) {
      await touch('touchStart', [[cx + r, cy]]);
      let sparkled = false;
      for (let i = 1; i <= steps; i++) {
        await sleep(ms / steps);
        const a = (2 * Math.PI * turns * i) / steps;
        await touch('touchMove', [[cx + r * Math.cos(a), cy + r * Math.sin(a)]]);
        if (!sparkled) sparkled = await page.evaluate(() => getComputedStyle(document.querySelector('canvas.sparkles') || document.body).display === 'block');
      }
      await touch('touchEnd', []);
      return sparkled;
    }
    // over a card whose body scrolls (todo): the browser pans, pointer events cancel,
    // and the touch-event tracker still sees the whole circle
    const [tx, ty] = await center('todo');
    const sparkled = await circle(tx, ty, 90);
    check(sparkled, 'the circle stroke shows the glitter trail while drawing');
    check(await waitFor(() => isOpen('.chrome-drawer')), 'a circle over a card opens the drawer');
    check((await focused()) === null, 'and does not focus the card');
    await shot('touch-circle');
    await swipe(200, H / 2, 20, H / 2);
    await waitFor(async () => !(await isOpen('.chrome-drawer')));
    await settled();
    // a plain vertical drag: no trail, no drawer
    await swipe(W / 2, H / 2 + 150, W / 2, H / 2 - 150, 400, 12);
    await sleep(300);
    check(!(await isOpen('.chrome-drawer')), 'a vertical drag does not open the drawer');
    check(await page.evaluate(() => getComputedStyle(document.querySelector('canvas.sparkles')).display === 'none'), 'and leaves no trail');

    // Scrim swipe and scrim tap close it too.
    await tap(...(await page.evaluate(() => { const b = document.querySelector('.chrome-menu-icon').getBoundingClientRect(); return [b.left + 20, b.top + 20]; })));
    check(await waitFor(() => isOpen('.chrome-drawer')), 'the menu icon opens the drawer');
    await settled();
    await swipe(900, H / 2, 600, H / 2);
    check(await waitFor(async () => !(await isOpen('.chrome-drawer'))), 'swipe left on the scrim closes it');
    await settled();

    // Back closes the drawer and stays on the page.
    await swipe(4, H / 2, 300, H / 2);
    await waitFor(() => isOpen('.chrome-drawer'));
    await settled();
    await page.goBack();
    check(await waitFor(async () => !(await isOpen('.chrome-drawer'))), 'Back closes the drawer');
    check(new URL(page.url()).pathname === '/', `and stays on the dashboard (${page.url()})`);
    await settled();

    // Theme quick-pick (drawer stays open; the theme applies live).
    await swipe(4, H / 2, 300, H / 2);
    await waitFor(() => isOpen('.chrome-drawer'));
    await settled();
    const tile = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.chrome-theme')].find((x) => x.title !== 'Midnight' && !x.classList.contains('current'));
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { label: b.title, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (tile) {
      await tap(tile.x, tile.y);
      const s = await waitFor(async () => {
        const st = (await api('GET', '/api/config/settings')).raw;
        return st.theme !== 'midnight' && st.theme;
      });
      check(!!s, `theme quick-pick "${tile.label}" -> settings.theme = ${s}`);
      const applied = await waitFor(() => page.evaluate((id) => document.documentElement.dataset.theme === id, s));
      check(!!applied, 'and the dashboard switched to it live');
      check(await isOpen('.chrome-drawer'), 'drawer stays open after a quick-pick');
      await settled();
      await shot('touch-drawer-theme');
      await api('PATCH', '/api/config/settings', { theme: 'midnight' });
    } else {
      check(false, 'a second theme to quick-pick');
    }
    await tap(1000, H / 2); // the scrim
    check(await waitFor(async () => !(await isOpen('.chrome-drawer'))), 'tap on the scrim closes the drawer (plain theme)');
    await settled();

    // Quick-pick over a theme rule list asks before replacing it.
    const rules = ['midnight', { when: 'time.hour >= 0', value: 'midnight' }];
    await api('PATCH', '/api/config/settings', { theme: rules });
    await sleep(500);
    await swipe(4, H / 2, 300, H / 2);
    await waitFor(() => isOpen('.chrome-drawer'));
    await settled();
    const pickPt = async () => page.evaluate(() => {
      const b = [...document.querySelectorAll('.chrome-theme')].find((x) => x.title === 'Daylight');
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await tap(...(await pickPt()));
    const confirmText = await waitFor(() => page.evaluate(() => document.querySelector('.chrome-confirm')?.textContent));
    check(/replaces your time-of-day theme rules/.test(confirmText || ''), 'quick-pick over a rule list asks first');
    check(JSON.stringify((await api('GET', '/api/config/settings')).raw.theme) === JSON.stringify(rules), 'nothing written before confirming');
    await shot('touch-drawer-confirm');
    const btnPt = (label) => page.evaluate((l) => {
      const b = [...document.querySelectorAll('.chrome-confirm button')].find((x) => x.textContent === l);
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, label);
    await tap(...(await btnPt('Cancel')));
    check(await waitFor(() => page.evaluate(() => !document.querySelector('.chrome-confirm'))), 'Cancel dismisses the question');
    await tap(...(await pickPt()));
    await waitFor(() => page.evaluate(() => !!document.querySelector('.chrome-confirm')));
    await tap(...(await btnPt('Replace')));
    check(await waitFor(async () => (await api('GET', '/api/config/settings')).raw.theme === 'daylight'), 'Replace writes the plain id');
    await api('PATCH', '/api/config/settings', { theme: 'midnight' });

    // Keyboard: Escape closes, focus moved into the panel and restored after.
    await page.evaluate(() => document.querySelector('.chrome-menu-icon').focus());
    await page.keyboard.press('Escape');
    check(await waitFor(async () => !(await isOpen('.chrome-drawer'))), 'Escape closes the drawer');
    await settled();
    await page.keyboard.press('Enter'); // the focused menu icon
    await waitFor(() => isOpen('.chrome-drawer'));
    const a11y = await page.evaluate(() => ({
      inPanel: document.querySelector('.chrome-drawer').contains(document.activeElement),
      modal: document.querySelector('.chrome-drawer').getAttribute('aria-modal'),
    }));
    check(a11y.inPanel && a11y.modal === 'true', `drawer takes focus and is aria-modal (${JSON.stringify(a11y)})`);
    for (let i = 0; i < 40; i++) await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.querySelector('.chrome-drawer').contains(document.activeElement)), 'Tab stays inside the drawer');
    await page.keyboard.press('Escape');
    await waitFor(async () => !(await isOpen('.chrome-drawer')));
    check(await page.evaluate(() => document.activeElement === document.querySelector('.chrome-menu-icon')), 'focus returns to the menu icon');
    await settled();

    // ---- card sheet ------------------------------------------------------------
    if (process.env.DEBUG_TOUCH) {
      await page.evaluate(() => { window.__ev = []; for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'click', 'popstate']) (t === 'popstate' ? window : document).addEventListener(t, (e) => window.__ev.push(`${t}@${e.target.className || e.target.tagName}`), true); });
    }
    await sheetFor('btc');
    check(await waitFor(() => isOpen('.chrome-sheet')), 'long-press, then ⋯, opens the card sheet');
    check(!(await page.evaluate(() => document.body.classList.contains('editing'))), 'and leaves edit mode');
    if (process.env.DEBUG_TOUCH) console.log(await page.evaluate(() => JSON.stringify({ ev: window.__ev, st: history.state, sheet: document.querySelector('.chrome-sheet').className })));
    await settled();
    const labels = await page.$$eval('.chrome-sheet .chrome-item', (bs) => bs.map((b) => b.textContent));
    check(labels.includes('Hide until tomorrow') && labels.includes('Edit card'), `sheet items: ${labels.join(', ')}`);
    await shot('touch-sheet');
    await swipe(W / 2, H - 120, W / 2, H - 10, 200);
    check(await waitFor(async () => !(await isOpen('.chrome-sheet'))), 'swipe down closes the sheet');
    await settled();

    await sheetFor('btc');
    await waitFor(() => isOpen('.chrome-sheet'));
    await settled();
    const hideBtn = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.chrome-sheet .chrome-item')].find((x) => x.textContent === 'Hide until tomorrow');
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await tap(...hideBtn);
    const hidden = await waitFor(() => page.evaluate(() => {
      const c = document.querySelector('.card[data-card="btc"]');
      return c && getComputedStyle(c).display === 'none';
    }));
    check(!!hidden, '"Hide until tomorrow" hides the card');
    check(!(await isOpen('.chrome-sheet')), 'and closes the sheet');
    const hist = await page.evaluate(() => ({ len: history.length, state: history.state }));
    check(hist.state === null || !hist.state.menu, `no menu entry left in history (state ${JSON.stringify(hist.state)}, length ${hist.len} from ${startLen})`);

    // Focus from the sheet: the follow-up waits for the menu pop, so Back unfocuses.
    await sheetFor('todo');
    await waitFor(() => isOpen('.chrome-sheet'));
    await settled();
    const focusBtn = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.chrome-sheet .chrome-item')].find((x) => x.textContent === 'Focus');
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await tap(...focusBtn);
    check(await waitFor(async () => (await focused()) === 'todo'), 'sheet "Focus" focuses the card');
    if (process.env.DEBUG_TOUCH) console.log(await page.evaluate(() => JSON.stringify({ ev: window.__ev.slice(-8), st: history.state, len: history.length, sheet: document.querySelector('.chrome-sheet').className })));
    await settled();
    await page.goBack();
    check(await waitFor(async () => (await focused()) === null), 'then Back unfocuses it');
    check(new URL(page.url()).pathname === '/', 'still on the dashboard');

    // ---- edge swipes over an html (iframe) card and a sideways-scrolling card ----
    await api('POST', '/api/screen', { dashboard: 'touch' });
    await page.waitForSelector('.card[data-card="framed"] iframe');
    await page.waitForSelector('.card[data-card="wide"] .view-text');
    await sleep(500);
    const scrolls = await page.evaluate(() => {
      const b = document.querySelector('.card[data-card="wide"] .card-body');
      return b.scrollWidth > b.clientWidth;
    });
    check(scrolls, 'the wide card body scrolls sideways');
    // The hazard must be under the finger: in fullscreen the iframe / scroller reaches
    // the screen edge (checked below, per focused card).
    const underEdge = async (id) => page.evaluate(([i, w]) => {
      const sel = i === 'framed' ? 'iframe' : '.card-body';
      return [4, w - 4].every((x) => document.elementsFromPoint(x, 400).some((e) => e.matches(`.card[data-card="${i}"] ${sel}`)));
    }, [id, W]);
    for (const mode of ['zoom', 'fullscreen']) {
      await api('PATCH', '/api/config/settings', { focus: { mode } });
      await waitFor(() => page.evaluate((m) => document.body.dataset.focusMode === m, mode));
      for (const id of ['framed', 'wide']) {
        for (const [x0, x1, side] of [[4, 300, 'left'], [W - 4, W - 300, 'right']]) {
          await tap(...(await page.evaluate((i) => {
            const t = document.querySelector(`.card[data-card="${i}"] .card-title`).getBoundingClientRect();
            return [t.left + t.width / 2, t.top + t.height / 2];
          }, id)));
          await waitFor(async () => (await focused()) === id);
          await settled();
          if (mode === 'fullscreen' && side === 'left') check(await underEdge(id), `fullscreen: the ${id} card's ${id === 'framed' ? 'iframe' : 'scroller'} reaches both screen edges`);
          if (id === 'framed' && side === 'left' && mode === 'fullscreen') await shot('touch-focused-iframe');
          await swipe(x0, H / 2, x1, H / 2);
          check(await waitFor(async () => (await focused()) === null), `${mode}: ${side}-edge swipe unfocuses the ${id} card`);
          await settled();
        }
      }
    }
    await api('PATCH', '/api/config/settings', { focus: { mode: 'zoom' } });

    // ---- row actions: a row's panel (menus + from), row details, where links open ----
    await api('PUT', '/api/config/menus/demo-item', {
      id: 'demo-item', title: '{{item.title}}',
      items: [
        { label: 'Open {{item.title}}', do: { toast: 'opened {{item.title}}' } },
        { from: { action: 'more' }, label: '→ {{entry.name}}', do: { toast: 'picked {{entry.name}}' } },
        { from: { action: 'boom' }, label: 'never', do: 'refresh' },
        { label: 'Visit', do: { open: 'https://example.invalid/x' } },
        { label: 'Ask', do: { input: 'Name for {{item.title}}', then: { toast: 'asked {{input}}' } } },
      ],
    });
    await api('PUT', '/api/config/cards/rowcard', {
      id: 'rowcard', source: 'rows', view: 'list', title: 'Rows',
      items: {
        detail: '**Detail** for {{item.title}}',
        on: [
          { gesture: 'longpress', when: 'card.focused', do: { menu: 'demo-item' } },
          { gesture: 'tap', when: 'card.focused', do: 'expand' },
        ],
      },
    });
    await api('PUT', '/api/config/dashboards/rows', {
      id: 'rows', cards: ['rowcard'], layouts: { landscape: { grid: [1, 1], place: { rowcard: [0, 0, 1, 1] } } },
    });
    await api('POST', '/api/screen', { dashboard: 'rows' });
    await page.waitForSelector('.card[data-card="rowcard"] li[data-item="0"]');
    await sleep(500);
    const rowPt = (i) => page.evaluate((n) => {
      const r = document.querySelector(`.card[data-card="rowcard"] li[data-item="${n}"] .text`).getBoundingClientRect();
      return [r.left + Math.min(40, r.width / 2), r.top + r.height / 2];
    }, i);
    const sheetLabels = () => page.$$eval('.chrome-sheet .chrome-item', (bs) => bs.map((b) => b.textContent));
    const sheetBtn = (label) => page.evaluate((l) => {
      const b = [...document.querySelectorAll('.chrome-sheet .chrome-item')].find((x) => x.textContent === l);
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, label);
    const detailText = () => page.evaluate(() => document.querySelector('.card[data-card="rowcard"] .item-detail')?.textContent ?? null);
    const focusRows = async () => {
      await tap(...(await center('rowcard')));
      await waitFor(async () => (await focused()) === 'rowcard');
      await settled();
    };
    await focusRows();
    check((await focused()) === 'rowcard', 'rows: a tap on the unfocused card focuses it (no row rule fires)');
    check((await detailText()) === null, 'rows: and expands nothing');

    // long-press a row: its panel, with the `from` entries filled in when the action returns
    await longpress(...(await rowPt(0)));
    check(await waitFor(() => isOpen('.chrome-sheet')), 'rows: long-press on a row in a focused card opens its panel');
    const sTitle = await page.evaluate(() => document.getElementById('chrome-sheet-title')?.textContent);
    check(sTitle === 'Alpha', `rows: the panel is titled from the row (${sTitle})`);
    check((await sheetLabels()).includes('Open Alpha'), `rows: plain entries render with the row (${(await sheetLabels()).join(', ')})`);
    const fromOk = await waitFor(async () => { const l = await sheetLabels(); return l.includes('→ One') && l.includes('→ Two'); });
    check(!!fromOk, `rows: the from entry lists the action's results (${(await sheetLabels()).join(', ')})`);
    const fromErr = await waitFor(() => page.evaluate(() => {
      const b = [...document.querySelectorAll('.chrome-sheet .chrome-item.error')][0];
      return b ? b.textContent : null;
    }));
    check(/kaput/.test(fromErr || ''), `rows: a failing from action shows its error inline (${fromErr})`);
    await settled();
    await shot('touch-row-menu');
    await tap(...(await sheetBtn('→ Two')));
    check(await waitFor(async () => !(await isOpen('.chrome-sheet'))), 'rows: choosing an entry closes the panel');
    const picked = await waitFor(async () => (await toasts()).find((t) => t.includes('picked Two')));
    check(!!picked, `rows: and runs it with the entry (${JSON.stringify(await toasts())})`);
    check((await focused()) === 'rowcard', 'rows: the card stays focused');
    await settled();

    // the `input` action (chrome.ask): a row panel entry asks for text in the sheet
    const askOpen = () => page.evaluate(() => {
      const i = document.querySelector('.chrome-sheet .chrome-ask-input');
      return !!i && document.querySelector('.chrome-sheet').classList.contains('open') && document.activeElement === i;
    });
    await longpress(...(await rowPt(0)));
    await waitFor(() => isOpen('.chrome-sheet'));
    await settled();
    await tap(...(await sheetBtn('Ask')));
    check(!!(await waitFor(askOpen)), 'input: "Ask" opens the sheet with its text field focused');
    const askTitle = await page.evaluate(() => document.getElementById('chrome-sheet-title')?.textContent);
    check(askTitle === 'Name for Alpha', `input: the question is rendered with the row (${askTitle})`);
    await shot('touch-ask');
    await page.keyboard.type('zed');
    await page.keyboard.press('Enter');
    check(await waitFor(async () => !(await isOpen('.chrome-sheet'))), 'input: Enter closes the sheet');
    const asked = await waitFor(async () => (await toasts()).find((t) => t.includes('asked zed')));
    check(!!asked, `input: and runs \`then\` with {{input}} (${JSON.stringify(await toasts())})`);
    await settled();
    await longpress(...(await rowPt(0)));
    await waitFor(() => isOpen('.chrome-sheet'));
    await settled();
    await tap(...(await sheetBtn('Ask')));
    await waitFor(askOpen);
    await page.keyboard.type('nope');
    await page.goBack();
    check(await waitFor(async () => !(await isOpen('.chrome-sheet'))), 'input: Back cancels the question');
    await sleep(300);
    check(!(await toasts()).some((t) => t.includes('asked nope')), 'input: and runs nothing');
    check((await focused()) === 'rowcard', 'input: the card stays focused');
    await settled();

    // tap a row: its detail opens under it; tap again: gone
    await tap(...(await rowPt(0)));
    const det = await waitFor(detailText);
    check(/Detail for Alpha/.test(det || ''), `rows: a tap on a row in a focused card shows its detail (${det})`);
    check(await page.evaluate(() => !!document.querySelector('.card[data-card="rowcard"] .item-detail strong, .card[data-card="rowcard"] .item-detail b')), 'rows: the detail is markdown');
    await settled();
    await shot('touch-row-detail');
    await tap(...(await rowPt(0)));
    check(await waitFor(async () => (await detailText()) === null), 'rows: a second tap collapses it');
    await settled();
    // expanded, then unfocus: ui.expanded is cleared
    await tap(...(await rowPt(0)));
    await waitFor(detailText);
    await settled();
    await page.goBack();
    check(await waitFor(async () => (await focused()) === null), 'rows: Back unfocuses the card');
    await settled();
    await focusRows();
    await sleep(200);
    check((await detailText()) === null, 'rows: and re-focusing shows no expanded row');

    // where links open: a missing node toasts; local opens the page viewer, Back closes it
    const visit = async () => {
      await longpress(...(await rowPt(1)));
      await waitFor(() => isOpen('.chrome-sheet'));
      await settled();
      await tap(...(await sheetBtn('Visit')));
      await waitFor(async () => !(await isOpen('.chrome-sheet')));
    };
    await api('PATCH', '/api/config/settings', { links: { openIn: 'nosuchnode' } });
    await sleep(400);
    await visit();
    const sent = await waitFor(async () => (await toasts()).find((t) => t.includes('open on nosuchnode failed')));
    check(!!sent, `links: openIn a node that is not paired toasts the failure (${JSON.stringify(await toasts())})`);
    const fellBack = await waitFor(() => page.evaluate(() => !document.querySelector('[data-chrome="page"]').hidden));
    check(!!fellBack, 'links: and falls back to the local page viewer');
    await page.goBack();
    check(await waitFor(() => page.evaluate(() => document.querySelector('[data-chrome="page"]').hidden)), 'links: Back closes the fallback viewer');
    await settled();
    await api('PATCH', '/api/config/settings', { links: { openIn: 'local' } });
    await sleep(400);
    await visit();
    const viewer = await waitFor(() => page.evaluate(() => {
      const p = document.querySelector('[data-chrome="page"]');
      const f = p && p.querySelector('iframe');
      return p && !p.hidden && getComputedStyle(p).display !== 'none' && f ? f.getAttribute('src') : null;
    }));
    check(viewer === 'https://example.invalid/x', `links: openIn local shows the page viewer with the URL (${viewer})`);
    await shot('touch-page-viewer');
    await page.goBack();
    check(await waitFor(() => page.evaluate(() => document.querySelector('[data-chrome="page"]').hidden)), 'links: Back closes the viewer');
    check((await focused()) === 'rowcard', 'links: and leaves the card focused');
    await page.goBack();
    await waitFor(async () => (await focused()) === null);
    await api('PATCH', '/api/config/settings', { links: { openIn: 'local' } });
    await api('POST', '/api/screen', { dashboard: 'main' });
    await waitFor(async () => (await dashNow()) === 'main');
    await settled();

    check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
