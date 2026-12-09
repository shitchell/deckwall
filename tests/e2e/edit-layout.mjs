#!/usr/bin/env node
// Layout edit mode on a fine grid, end to end, with real touch input over CDP.
//
//   node tests/e2e/edit-layout.mjs
//
// Serves a throwaway data dir with the user's `work` dashboard layouts: portrait
// [32, 128] (the six places below) and a landscape [20, 12], on plain `text` cards.
// On each Chromium build (newest, plus Chromium 106 when present):
//   at the K88's portrait CSS viewport (601×961, DPR 1.33):
//   1. every row track is > 0 px and every card is inside the viewport (127 grid gaps
//      of 10 px used to be more than the screen: rows were 0 px and cards below ~row 95
//      were drawn off-screen);
//   2. long-press world, drag ✥ so the card's top-left lands 0.3 cell past a target
//      cell's corner: the snap preview (.edit-snap) shows the target while dragging and
//      is hidden after; the saved place (GET the dashboard) is that cell. Once to a
//      target in the upper half, once near the bottom; every card still on screen;
//   3. resize: claude-status's bottom edge dragged down into world, wiggling ±1–2 cells
//      across world's top: the card's height never returns to its start height
//      mid-drag, and the result stops at world;
//   4a. long-press world and, without lifting, drag it so its top-left lands 0.3 cell
//      past a free target cell: the card follows the finger, the snap preview shows the
//      target during the drag and is hidden after, the saved place is the target, and
//      edit mode is still open after the release (frame on the card); then ✥ in that
//      same edit session moves it again;
//   4b. long-press and release without moving (a jitter inside the slop): no move, no
//      preview, edit mode open;
//   4c. a top-row card (ado-builds): the ✥ / ⋯ tools are inside the viewport, and ✥ is
//      what a touch there hits;
//   4d. long-press with the finger drifting 8 px during the hold, then ±3 px of jitter
//      after it fires, release: nothing moves (the slop counts from where the finger was
//      when the long-press fired);
//   4e. an overflowing autoflow dashboard (no layout yet) mid long-press move: a config
//      PUT of another card re-renders the grid, and the card stays under the finger; the
//      drop lands where the preview showed;
//   4f. a bare autoflow dashboard: its rows are --auto-row tall (not + --gap);
//   4g. rotating mid-edit ends edit mode and shows the landscape layout;
//   5. the toolbar, on a [4, 6] dashboard whose layout lacks one of its cards (p3, size w):
//      a. the drawer's Edit layout opens edit mode with the tray listing p3 (the toolbar
//         is inside the viewport, every button >= 44 px); a tap on p3 saves it at the
//         first free spot at its natural size, draws it and selects it;
//      b. Remove takes p3 off the layout (still in `cards`), back into the tray;
//      c. dragging p3 from the tray onto row 4 shows the snap preview there and saves it;
//      d. Grid: + a row keeps every place ([4, 7]); − is refused (toast) once it would
//         cut p3, at [4, 5];
//      e. a tap through the scrim on a card selects it; on empty space it leaves;
//      f. Auto…: an in-page prompt that mentions undo, then layouts.portrait is deleted
//         and the dashboard autoflows;
//      g. on autoflow, the drawer's Edit layout offers Create layout, which saves the
//         layout with every card;
//      h. a place for an id not in `cards` is listed under Missing, blocks a row shrink
//         (refused with a toast naming it), and its Remove frees the room;
//      (d and f also check that another screen's landscape layout, PUT mid-edit, survives
//      the portrait saves and Auto…)
//   at 1280×800 and 961×601:
//   4. the landscape [20, 12] cards' rects equal (±0.5 px) what the old grid-gap layout
//      gave (left = g + c(W - g)/n, width = k(W - g)/n - g, g = --gap), so spacing
//      cards by margins changed nothing for a grid that fit;
//   5. no console errors.
// Screenshots: edit-layout-<step>-<build>.png in tests/e2e/out. Env: CHROMIUM_PATH (only
// that build), SHOT_TAG, PLAYWRIGHT_CORE, PY.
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

async function waitFor(what, fn, timeout = 10000, step = 50) {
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

// The user's work dashboard, portrait (2026-12-07): grid [32, 128].
const PORTRAIT = {
  grid: [32, 128],
  place: {
    'ado-builds': [0, 0, 32, 20],
    'jira-mine': [0, 20, 27, 23],
    m365: [27, 20, 5, 23],
    today: [0, 43, 18, 23],
    'claude-status': [0, 66, 18, 29],
    world: [18, 75, 14, 20],
  },
};
const LANDSCAPE = {
  grid: [20, 12],
  place: {
    'ado-builds': [0, 0, 13, 5],
    'jira-mine': [13, 5, 7, 7],
    m365: [13, 0, 7, 5],
    today: [0, 5, 4, 7],
    'claude-status': [4, 5, 5, 7],
    world: [9, 5, 4, 7],
  },
};
const IDS = Object.keys(PORTRAIT.place);
const FLOW = Array.from({ length: 10 }, (_, i) => `f${i + 1}`); // 5 rows of 2 in portrait: overflows
const TRAY_IDS = ['p1', 'p2', 'p3'];
const TRAY = { id: 'tray', cards: TRAY_IDS, layouts: { portrait: { grid: [4, 6], place: { p1: [0, 0, 2, 2], p2: [2, 0, 2, 2] } } } };

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-layout-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'work' });
  for (const id of IDS) {
    c(`sources/${id}.json`, { id, kind: 'static', value: id });
    c(`cards/${id}.json`, { id, source: id, view: 'text', title: id });
  }
  c('dashboards/work.json', { id: 'work', cards: IDS, layouts: { portrait: PORTRAIT, landscape: LANDSCAPE } });
  // Autoflow dashboards (no layouts) with more cards than the screen holds: one plain, one bare.
  for (const id of FLOW) {
    c(`sources/${id}.json`, { id, kind: 'static', value: id });
    c(`cards/${id}.json`, { id, source: id, view: 'text', title: id });
  }
  c('dashboards/flow.json', { id: 'flow', cards: FLOW });
  // The toolbar: a laid-out dashboard with a card (p3, size w) that has no place.
  for (const id of TRAY_IDS) {
    c(`sources/${id}.json`, { id, kind: 'static', value: id });
    c(`cards/${id}.json`, { id, source: id, view: 'text', title: id, ...(id === 'p3' ? { size: 'w' } : {}) });
  }
  c('dashboards/tray.json', TRAY);
  c('dashboards/bareflow.json', { id: 'bareflow', cards: FLOW, bare: true });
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

/**
 * The grid's geometry as the browser computed it: its rect, padding, the track sizes
 * (px, from the computed template) and every card's rect.
 */
const geometry = (page) => page.evaluate(() => {
  const g = document.getElementById('grid');
  const cs = getComputedStyle(g);
  const r = g.getBoundingClientRect();
  const cards = {};
  for (const el of g.querySelectorAll(':scope > .card')) {
    const b = el.getBoundingClientRect();
    cards[el.dataset.card] = { left: b.left, top: b.top, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
  }
  const tracks = (t) => t.split(' ').filter(Boolean).map(parseFloat);
  return {
    left: r.left, top: r.top, width: r.width, height: r.height,
    padL: parseFloat(cs.paddingLeft), padT: parseFloat(cs.paddingTop),
    cols: tracks(cs.gridTemplateColumns), rows: tracks(cs.gridTemplateRows),
    gap: parseFloat(cs.getPropertyValue('--gap')),
    vw: innerWidth, vh: innerHeight, cards,
  };
});

// Track start positions (px, viewport) from the computed track sizes.
const starts = (origin, sizes) => sizes.reduce((acc, s) => [...acc, acc[acc.length - 1] + s], [origin]);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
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
  const api = async (method, p, body) => {
    const res = await fetch(base + p, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const t = await res.text();
    return t ? JSON.parse(t) : null;
  };
  const savedPlace = async (orientation, id) => (await api('GET', '/api/config/dashboards/work')).layouts[orientation].place[id];
  const reset = () => api('PUT', '/api/config/dashboards/work', { id: 'work', cards: IDS, layouts: { portrait: PORTRAIT, landscape: LANDSCAPE } });

  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    await api('POST', '/api/screen', { dashboard: 'work' });

    for (const [name, exe] of builds()) {
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const errors = [];
      const open = async (viewport, dpr) => {
        const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, hasTouch: true, isMobile: false });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/`);
        await waitFor('the cards', () => page.evaluate((n) => document.querySelectorAll('#grid > .card').length === n, IDS.length));
        // The dashboard-switch toast may cover a card; it isn't what is being tested.
        await page.addStyleTag({ content: '.chrome-toasts { display: none !important; }' });
        await sleep(400);
        return { ctx, page };
      };
      const shot = (page, step) => page.screenshot({ path: path.join(OUT, `edit-layout-${step}-${name}.png`) });

      // ---- portrait 32 x 128 at the K88's CSS viewport -----------------------------
      await reset();
      const { ctx, page } = await open({ width: 601, height: 961 }, 1.33125);
      const cdp = await ctx.newCDPSession(page);
      const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
      const longpress = async (x, y) => {
        await touch('touchStart', [[x, y]]);
        await sleep(900);
        await touch('touchEnd', []);
      };
      const tap = async (x, y) => {
        await touch('touchStart', [[x, y]]);
        await sleep(40);
        await touch('touchEnd', []);
      };
      const editing = () => page.evaluate(() => document.body.classList.contains('editing'));
      // The toolbar's Done (it is at the bottom, or at the top when the card is under it).
      const centre = (sel) => page.evaluate((q) => {
        const el = document.querySelector(q);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 ? [r.left + r.width / 2, r.top + r.height / 2] : null;
      }, sel);
      const tapOn = async (sel) => {
        const c = await waitFor(sel, () => centre(sel), 3000);
        await tap(...c);
      };
      const leave = () => tapOn('.edit-done');
      const rectOf = (sel) => page.evaluate((q) => {
        const el = document.querySelector(q);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom, visible: !el.hidden && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 };
      }, sel);
      const allOnScreen = (g, tag) => {
        const off = Object.entries(g.cards).filter(([, r]) => r.left < -0.5 || r.top < -0.5 || r.right > g.vw + 0.5 || r.bottom > g.vh + 0.5 || r.height < 1);
        check(off.length === 0, `${tag}: every card is inside the viewport${off.length ? ` (off: ${off.map(([id, r]) => `${id}@${Math.round(r.top)}..${Math.round(r.bottom)}`).join(', ')})` : ''}`);
      };

      let g = await geometry(page);
      check(g.rows.length === 128 && g.rows.every((h) => h > 0), `portrait: all 128 row tracks are > 0 px (min ${Math.min(...g.rows).toFixed(2)}, max ${Math.max(...g.rows).toFixed(2)})`);
      allOnScreen(g, 'portrait');
      await shot(page, 'portrait');

      // 2. move world with ✥, to a target in the upper half, then one near the bottom.
      for (const [label, target] of [['upper half', [18, 43]], ['near the bottom', [0, 100]]]) {
        g = await geometry(page);
        const cw = g.cols[0];
        const ch = g.rows[0];
        const xs = starts(g.left + g.padL, g.cols);
        const ys = starts(g.top + g.padT, g.rows);
        const m = (g.cards.world.left - xs[(await savedPlace('portrait', 'world'))[0]]); // the card's margin
        const w = g.cards.world;
        await longpress(w.left + w.width / 2, w.top + w.height / 2);
        await waitFor('edit mode', editing);
        await sleep(300);
        const btn = await rectOf('.edit-move');
        const bx = btn.left + btn.width / 2;
        const by = btn.top + btn.height / 2;
        // Where the card's top-left (its margin box) should go: 0.3 cell past the target corner.
        const dx = xs[target[0]] + 0.3 * cw - (w.left - m);
        const dy = ys[target[1]] + 0.3 * ch - (w.top - m);
        await touch('touchStart', [[bx, by]]);
        await sleep(60);
        const steps = 12;
        for (let i = 1; i <= steps; i++) {
          await sleep(25);
          await touch('touchMove', [[bx + (dx * i) / steps, by + (dy * i) / steps]]);
        }
        await sleep(100);
        const snap = await rectOf('.edit-snap');
        const want = { left: xs[target[0]] + m, top: ys[target[1]] + m };
        check(!!snap && snap.visible && Math.abs(snap.left - want.left) <= 1 && Math.abs(snap.top - want.top) <= 1,
          `move to ${label}: the snap preview shows the target cell while dragging (${snap ? `${snap.visible ? 'shown' : 'hidden'} at ${Math.round(snap.left)},${Math.round(snap.top)}` : 'none'}; want ${Math.round(want.left)},${Math.round(want.top)})`);
        if (label === 'near the bottom') await shot(page, 'moving');
        await touch('touchEnd', []);
        const saved = await waitFor('the saved move', async () => {
          const p = await savedPlace('portrait', 'world');
          return p[0] === target[0] && p[1] === target[1] ? p : null;
        }, 3000).catch(() => null);
        const now = await savedPlace('portrait', 'world');
        check(!!saved, `move to ${label}: saved place is the target cell [${target}] (got ${JSON.stringify(now)})`);
        const after = await rectOf('.edit-snap');
        check(!after || !after.visible, `move to ${label}: the snap preview is hidden after the drop`);
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);
        g = await geometry(page);
        allOnScreen(g, `after the move to ${label}`);
      }
      await shot(page, 'moved');

      // 3. resize claude-status's bottom edge into world (now at [0, 100]), wiggling.
      {
        g = await geometry(page);
        const ys = starts(g.top + g.padT, g.rows);
        const c = g.cards['claude-status'];
        const startH = c.height;
        await longpress(c.left + c.width / 2, c.top + c.height / 2);
        await waitFor('edit mode', editing);
        await sleep(300);
        const frame = await rectOf('.edit-frame');
        const x = frame.left + frame.width / 4;
        await touch('touchStart', [[x, frame.bottom]]);
        await sleep(60);
        const heights = [];
        let retitled = false;
        const mid = (row) => (ys[row] + ys[row + 1]) / 2;
        // free rows 95..99, then world from row 100: wiggle across that boundary
        for (const row of [96, 97, 98, 99, 100, 101, 99, 100, 98, 102, 99, 101, 100]) {
          await touch('touchMove', [[x, mid(row)]]);
          await sleep(40);
          heights.push((await geometry(page)).cards['claude-status'].height);
          if (row === 101 && !retitled) {
            // A config change mid-drag re-renders the whole grid from the stored layout
            // (as any config or screen event on a live dashboard does).
            retitled = true;
            await api('PUT', '/api/config/cards/today', { id: 'today', source: 'today', view: 'text', title: 'today!' });
            await waitFor('the re-render', () => page.evaluate(() => document.querySelector('[data-card="today"] .card-title')?.textContent === 'today!'));
            heights.push((await geometry(page)).cards['claude-status'].height);
          }
        }
        await touch('touchEnd', []);
        const back = heights.filter((h) => Math.abs(h - startH) < 0.5).length;
        const uniq = [...new Set(heights.map((h) => h.toFixed(1)))];
        check(back === 0, `resize: the height never returns to its start (${startH.toFixed(1)} px) mid-drag (heights: ${uniq.join(', ')})`);
        const p = await waitFor('the saved resize', async () => {
          const q = await savedPlace('portrait', 'claude-status');
          return JSON.stringify(q) !== JSON.stringify(PORTRAIT.place['claude-status']) ? q : null;
        }, 3000).catch(() => null);
        check(JSON.stringify(p) === '[0,66,18,34]', `resize: the bottom edge stops at world (saved ${JSON.stringify(p)})`);
        await shot(page, 'resized');
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);
        allOnScreen(await geometry(page), 'after the resize');
      }

      // 4a-c. long-press then drag without lifting; long-press alone; top-row tools.
      {
        await reset();
        await waitFor('the reset layout', async () => {
          const q = (await geometry(page)).cards;
          return Math.abs(q['claude-status'].height - g.cards['claude-status'].height) > 1 || null;
        }, 3000).catch(() => null);
        await sleep(300);
        g = await geometry(page);
        const xs = starts(g.left + g.padL, g.cols);
        const ys = starts(g.top + g.padT, g.rows);
        const cw = g.cols[0];
        const ch = g.rows[0];
        const w = g.cards.world;
        const m = w.left - xs[PORTRAIT.place.world[0]];
        check(Math.abs(w.top - m - ys[PORTRAIT.place.world[1]]) < 1, `long-press drag: the layout was reset (world at row ${PORTRAIT.place.world[1]})`);
        const target = [18, 45]; // free: cols 18-31, rows 43-74
        const x0 = w.left + w.width / 2;
        const y0 = w.top + w.height / 2;
        const dx = xs[target[0]] + 0.3 * cw - (w.left - m);
        const dy = ys[target[1]] + 0.3 * ch - (w.top - m);
        await touch('touchStart', [[x0, y0]]);
        await sleep(900);
        check(await editing(), 'long-press drag: edit mode is on while the finger is still down');
        const steps = 12;
        for (let i = 1; i <= steps; i++) {
          await sleep(25);
          await touch('touchMove', [[x0 + (dx * i) / steps, y0 + (dy * i) / steps]]);
        }
        await sleep(100);
        const snap = await rectOf('.edit-snap');
        const want = { left: xs[target[0]] + m, top: ys[target[1]] + m };
        check(!!snap && snap.visible && Math.abs(snap.left - want.left) <= 1 && Math.abs(snap.top - want.top) <= 1,
          `long-press drag: the snap preview shows the target while dragging (${snap ? `${snap.visible ? 'shown' : 'hidden'} at ${Math.round(snap.left)},${Math.round(snap.top)}` : 'none'}; want ${Math.round(want.left)},${Math.round(want.top)})`);
        const mid = await rectOf('[data-card="world"]');
        const fr = await rectOf('.edit-frame');
        check(Math.abs(mid.left - (w.left + dx)) <= 1 && Math.abs(mid.top - (w.top + dy)) <= 1 && Math.abs(fr.top - mid.top) <= 1,
          `long-press drag: the card and its frame follow the finger (card at ${Math.round(mid.left)},${Math.round(mid.top)}, frame top ${Math.round(fr.top)}; want ${Math.round(w.left + dx)},${Math.round(w.top + dy)})`);
        await shot(page, 'longpress-drag');
        await touch('touchEnd', []);
        const saved = await waitFor('the saved long-press move', async () => {
          const p = await savedPlace('portrait', 'world');
          return p[0] === target[0] && p[1] === target[1] ? p : null;
        }, 3000).catch(() => null);
        check(!!saved, `long-press drag: saved place is the target [${target}] (got ${JSON.stringify(await savedPlace('portrait', 'world'))})`);
        await sleep(200);
        const after = await rectOf('.edit-snap');
        check(!after || !after.visible, 'long-press drag: the snap preview is hidden after the drop');
        check(await editing(), 'long-press drag: edit mode is still open after the release');
        const card = await rectOf('[data-card="world"]');
        const frame = await rectOf('.edit-frame');
        check(frame.visible && Math.abs(frame.left - card.left) <= 1 && Math.abs(frame.top - card.top) <= 1 && Math.abs(frame.width - card.width) <= 1,
          `long-press drag: the frame sits on the dropped card (frame ${Math.round(frame.left)},${Math.round(frame.top)}; card ${Math.round(card.left)},${Math.round(card.top)})`);
        // ✥ in the same session: 5 rows further down.
        const btn = await rectOf('.edit-move');
        const bx = btn.left + btn.width / 2;
        const by = btn.top + btn.height / 2;
        await touch('touchStart', [[bx, by]]);
        await sleep(60);
        for (let i = 1; i <= 6; i++) {
          await sleep(25);
          await touch('touchMove', [[bx, by + (5 * ch * i) / 6]]);
        }
        await sleep(60);
        await touch('touchEnd', []);
        const again = await waitFor('the ✥ move after a long-press drag', async () => {
          const p = await savedPlace('portrait', 'world');
          return p[0] === 18 && p[1] === 50 ? p : null;
        }, 3000).catch(() => null);
        check(!!again, `✥ after a long-press drag: moves the card again (saved ${JSON.stringify(await savedPlace('portrait', 'world'))})`);
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);

        // 4b. long-press, a jitter inside the slop, release.
        g = await geometry(page);
        const before = await savedPlace('portrait', 'today');
        const t = g.cards.today;
        const tx = t.left + t.width / 2;
        const ty = t.top + t.height / 2;
        await touch('touchStart', [[tx, ty]]);
        await sleep(900);
        await touch('touchMove', [[tx + 4, ty + 3]]);
        await sleep(40);
        await touch('touchEnd', []);
        await sleep(400);
        const still = await rectOf('[data-card="today"]');
        const snapB = await rectOf('.edit-snap');
        check(await editing(), 'long-press without a drag: edit mode is open');
        check(JSON.stringify(await savedPlace('portrait', 'today')) === JSON.stringify(before)
          && Math.abs(still.left - t.left) < 0.5 && Math.abs(still.top - t.top) < 0.5 && (!snapB || !snapB.visible),
          `long-press without a drag: nothing moved and no preview (today at ${Math.round(still.left)},${Math.round(still.top)})`);
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);

        // 4c. a top-row card's tools.
        const a = g.cards['ado-builds'];
        await longpress(a.left + a.width / 2, a.top + a.height / 2);
        await waitFor('edit mode', editing);
        await sleep(300);
        const tools = await rectOf('.edit-tools');
        const mv = await rectOf('.edit-move');
        const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className || null, [mv.left + mv.width / 2, mv.top + mv.height / 2]);
        check(tools.top >= 0 && tools.left >= 0 && tools.left + tools.width <= g.vw && hit === 'edit-move',
          `top-row card: the tools are inside the viewport (top ${Math.round(tools.top)}; a touch on ✥ hits ${hit})`);
        await shot(page, 'top-row-tools');
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);

        // 4d. long-press with the finger drifting ~8 px during the hold (inside the slop,
        // so still a long-press), then ±3 px of jitter after it fires, release: the
        // handoff's slop counts from where the finger was when the long-press fired, so
        // nothing moves (it used to count from the landing point: 11 px = one row saved).
        // world (at [18, 50] after 4a) has free rows above it, so a one-row move would be valid.
        g = await geometry(page);
        const beforeD = await savedPlace('portrait', 'world');
        const d = g.cards.world;
        const dx0 = d.left + d.width / 2;
        const dy0 = d.top + d.height / 2;
        await touch('touchStart', [[dx0, dy0]]);
        for (const [ms, off] of [[150, -3], [150, -6], [150, -8]]) {
          await sleep(ms);
          await touch('touchMove', [[dx0, dy0 + off]]);
        }
        await sleep(500);
        check(await editing(), 'long-press with drift: still a long-press (edit mode is on, finger down)');
        for (const off of [-11, -5, -10, -6, -11]) {
          await sleep(40);
          await touch('touchMove', [[dx0, dy0 + off]]);
        }
        await sleep(40);
        await touch('touchEnd', []);
        await sleep(400);
        const stillD = await rectOf('[data-card="world"]');
        check(JSON.stringify(await savedPlace('portrait', 'world')) === JSON.stringify(beforeD)
          && Math.abs(stillD.top - d.top) < 0.5 && Math.abs(stillD.left - d.left) < 0.5,
          `long-press with drift, then jitter: nothing moved (saved ${JSON.stringify(await savedPlace('portrait', 'world'))}, was ${JSON.stringify(beforeD)}; top ${stillD.top.toFixed(1)}, was ${d.top.toFixed(1)})`);
        check(await editing(), 'long-press with drift, then jitter: plain edit mode');
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);
      }

      // 4e. an autoflow dashboard (overflowing: its frozen layout is squeezed onto the
      // screen) mid-move: a re-render (a config PUT of another object) must not bring the
      // autoflow layout back under the finger, and the drop lands where it was previewed.
      {
        const show = async (dash, n) => {
          await api('POST', '/api/screen', { dashboard: dash });
          await waitFor(`dashboard ${dash}`, () => page.evaluate(([id, k]) => document.body.dataset.dashboard === id
            && document.querySelectorAll('#grid > .card').length === k, [dash, n]));
          await sleep(400);
        };
        await show('flow', FLOW.length);
        const at = (await geometry(page)).cards.f5;
        const fx = at.left + at.width / 2;
        const fy = at.top + at.height / 2;
        await touch('touchStart', [[fx, fy]]);
        await sleep(900);
        check(await editing(), 'autoflow: long-press enters edit mode');
        const base = await rectOf('[data-card="f5"]'); // the frozen layout's place
        const steps = [[0, 15], [0, 30], [0, 45]];
        for (const [ox, oy] of steps) {
          await sleep(30);
          await touch('touchMove', [[fx + ox, fy + oy]]);
        }
        await sleep(100);
        const midA = await rectOf('[data-card="f5"]');
        await api('PUT', '/api/config/cards/f1', { id: 'f1', source: 'f1', view: 'text', title: 'f1!' });
        await waitFor('the re-render', () => page.evaluate(() => document.querySelector('[data-card="f1"] .card-title')?.textContent === 'f1!'));
        await sleep(100);
        const midB = await rectOf('[data-card="f5"]');
        check(Math.abs(midB.top - midA.top) <= 1 && Math.abs(midB.left - midA.left) <= 1 && Math.abs(midA.top - (base.top + 45)) <= 1,
          `autoflow mid-move: a re-render leaves the card under the finger (top ${midA.top.toFixed(1)} -> ${midB.top.toFixed(1)}, want ${(base.top + 45).toFixed(1)})`);
        await touch('touchMove', [[fx, fy + 120]]); // past half a row (~190 px here): onto f7, a swap
        await sleep(100);
        const snapF = await rectOf('.edit-snap');
        await touch('touchEnd', []);
        const savedF = await waitFor('the saved autoflow move', async () => {
          const dsh = await api('GET', '/api/config/dashboards/flow');
          const p = dsh.layouts && dsh.layouts.portrait ? dsh.layouts.portrait.place.f5 : null;
          return p && p[1] === 3 ? p : null; // one row down, from [0, 2]
        }, 3000).catch(() => null);
        await sleep(300);
        const landed = await rectOf('[data-card="f5"]');
        check(!!savedF && !!snapF && snapF.visible && Math.abs(landed.top - snapF.top) <= 1 && Math.abs(landed.left - snapF.left) <= 1,
          `autoflow: the drop lands where it was previewed (saved ${JSON.stringify(savedF)}; card ${landed.left.toFixed(1)},${landed.top.toFixed(1)}, preview ${snapF ? `${snapF.left.toFixed(1)},${snapF.top.toFixed(1)}` : 'none'})`);
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await sleep(300);

        // 4f. a bare autoflow dashboard: cards have no margins, so rows are --auto-row
        // tall, as on main (not + --gap).
        await show('bareflow', FLOW.length);
        const bf = await page.evaluate(() => {
          const gr = document.getElementById('grid');
          const probe = document.createElement('div');
          probe.style.height = 'var(--auto-row)';
          document.body.append(probe);
          const autoRow = probe.getBoundingClientRect().height;
          probe.remove();
          return { rows: getComputedStyle(gr).gridTemplateRows.split(' ').map(parseFloat), autoRow, scroll: gr.scrollHeight };
        });
        check(bf.rows.length === 5 && bf.rows.every((h) => Math.abs(h - bf.autoRow) < 0.5) && Math.abs(bf.scroll - 5 * bf.autoRow) < 1,
          `bare autoflow: rows are --auto-row (${bf.autoRow.toFixed(1)} px) tall (rows ${bf.rows.map((h) => h.toFixed(1)).join(', ')}; scrollHeight ${bf.scroll})`);

        // 4g. rotation mid-edit: edit mode ends and the new orientation's layout shows.
        await show('work', IDS.length);
        await reset();
        await sleep(300);
        g = await geometry(page);
        const r = g.cards.today;
        await longpress(r.left + r.width / 2, r.top + r.height / 2);
        await waitFor('edit mode', editing);
        await sleep(300);
        await page.setViewportSize({ width: 961, height: 601 });
        const rotated = await waitFor('edit mode to end after the rotation', async () => !(await editing()), 3000).then(() => true, () => false);
        await sleep(300);
        const gl = await geometry(page);
        check(rotated && gl.cols.length === LANDSCAPE.grid[0] && gl.rows.length === LANDSCAPE.grid[1],
          `rotation mid-edit: edit mode ends (${rotated}) and the landscape [${LANDSCAPE.grid}] layout shows ([${gl.cols.length}, ${gl.rows.length}])`);
        await page.setViewportSize({ width: 601, height: 961 });
        await sleep(300);
      }

      // 5. the toolbar: the tray, Remove, the grid size, automatic layout, Create layout.
      {
        const show = async (dash, n) => {
          await api('POST', '/api/screen', { dashboard: dash });
          await waitFor(`dashboard ${dash} with ${n} cards`, () => page.evaluate(([id, k]) => document.body.dataset.dashboard === id
            && document.querySelectorAll('#grid > .card').length === k, [dash, n]));
          await sleep(300);
        };
        const trayDash = () => api('GET', '/api/config/dashboards/tray');
        const portrait = async () => ((await trayDash()).layouts || {}).portrait || null;
        const drawn = () => page.evaluate(() => [...document.querySelectorAll('#grid > .card')].map((e) => e.dataset.card).sort());
        const chips = () => page.evaluate(() => [...document.querySelectorAll('.edit-panel:not([hidden]) .edit-chip')].map((e) => e.dataset.card));
        const tapText = async (sel, text) => {
          const c = await waitFor(`${sel} "${text}"`, () => page.evaluate(([q, t]) => {
            const el = [...document.querySelectorAll(q)].find((e) => e.textContent.trim() === t);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return r.width > 0 ? [r.left + r.width / 2, r.top + r.height / 2] : null;
          }, [sel, text]), 3000);
          await tap(...c);
        };
        const editFromDrawer = async () => {
          await tapOn('.chrome-menu-icon');
          await sleep(400);
          await tapText('.chrome-drawer .chrome-item', 'Edit layout');
          await waitFor('edit mode from the drawer', editing, 3000);
          await sleep(300);
        };
        const framedOn = async (cid) => {
          const f = await rectOf('.edit-frame');
          const c = await rectOf(`[data-card="${cid}"]`);
          return !!f && !!c && f.visible && Math.abs(f.left - c.left) <= 1 && Math.abs(f.top - c.top) <= 1 && Math.abs(f.width - c.width) <= 1;
        };
        await api('PUT', '/api/config/dashboards/tray', TRAY);
        await show('tray', 2);

        // 5a. the drawer's Edit layout: the tray is open and lists p3; a tap places it.
        await editFromDrawer();
        check(JSON.stringify(await chips()) === '["p3"]', `toolbar: edit mode from the drawer opens the tray listing the unplaced card (${JSON.stringify(await chips())})`);
        const barR = await rectOf('.edit-bar');
        check(barR && barR.visible && barR.left >= 0 && barR.left + barR.width <= 601.5 && barR.bottom <= 961.5,
          `toolbar: inside the 601 px viewport (${barR ? `${Math.round(barR.left)},${Math.round(barR.top)} ${Math.round(barR.width)}x${Math.round(barR.height)}` : 'none'})`);
        const small = await page.evaluate(() => [...document.querySelectorAll('.edit-bar button')]
          .filter((b) => b.getBoundingClientRect().width > 0)
          .filter((b) => b.getBoundingClientRect().height < 44 || b.getBoundingClientRect().width < 44).map((b) => b.className));
        check(small.length === 0, `toolbar: every button is at least 44 x 44 px (${small.join(', ') || 'all'})`);
        await shot(page, 'toolbar-tray');
        await tapOn('.edit-chip[data-card="p3"]');
        const placed = await waitFor('p3 placed', async () => {
          const l = await portrait();
          return l && l.place.p3 ? l.place.p3 : null;
        }, 3000).catch(() => null);
        // size w = 2 autoflow columns (all 4 tracks) x 1 autoflow row (22vh + gap = 221 px
        // = 1.4 tracks of 158.5 px -> 1): the first free spot is row 2.
        check(JSON.stringify(placed) === '[0,2,4,1]', `tray tap: p3 saved at the first free spot at its natural size (${JSON.stringify(placed)})`);
        await waitFor('p3 drawn', async () => (await drawn()).includes('p3'), 3000).catch(() => null);
        await sleep(200);
        check((await drawn()).join() === 'p1,p2,p3', `tray tap: p3 is drawn (${(await drawn()).join()})`);
        check(await framedOn('p3'), 'tray tap: the placed card is selected (framed)');

        // 5b. Remove from this layout: back to the tray.
        await tapOn('.edit-remove');
        const removed = await waitFor('p3 removed', async () => {
          const l = await portrait();
          return l && !('p3' in l.place) ? l : null;
        }, 3000).catch(() => null);
        check(!!removed && (await trayDash()).cards.includes('p3'), 'Remove: p3 loses its place but stays in the dashboard\'s cards');
        await waitFor('p3 gone', async () => !(await drawn()).includes('p3'), 3000).catch(() => null);
        check(!(await drawn()).includes('p3') && JSON.stringify(await chips()) === '["p3"]', `Remove: p3 is not drawn and is back in the tray (${JSON.stringify(await chips())})`);

        // 5c. drag p3 from the tray onto row 4 (the card is centred on the finger).
        {
          const g5 = await geometry(page);
          const ys = starts(g5.top + g5.padT, g5.rows);
          const from = await centre('.edit-chip[data-card="p3"]');
          const to = [300, (ys[4] + ys[5]) / 2];
          await touch('touchStart', [from]);
          await sleep(60);
          const steps = 10;
          for (let i = 1; i <= steps; i++) {
            await sleep(25);
            await touch('touchMove', [[from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps]]);
          }
          await sleep(100);
          const sn = await rectOf('.edit-snap');
          check(!!sn && sn.visible && Math.abs(sn.top - (ys[4] + 5)) <= 1, `tray drag: the snap preview shows row 4 (${sn ? `${sn.visible ? 'shown' : 'hidden'} at top ${Math.round(sn.top)}` : 'none'}; want ${Math.round(ys[4] + 5)})`);
          await shot(page, 'tray-drag');
          await touch('touchEnd', []);
          const at = await waitFor('p3 dropped', async () => {
            const l = await portrait();
            return l && l.place.p3 ? l.place.p3 : null;
          }, 3000).catch(() => null);
          check(JSON.stringify(at) === '[0,4,4,1]', `tray drag: p3 saved where it was dropped (${JSON.stringify(at)})`);
          await waitFor('p3 drawn', async () => (await drawn()).includes('p3'), 3000).catch(() => null);
          check((await drawn()).join() === 'p1,p2,p3', 'tray drag: p3 is drawn');
        }

        // 5d. the grid: + a row keeps every card; shrinking is refused once it would cut p3.
        // Meanwhile another screen gives the dashboard a landscape layout: the portrait
        // saves here must keep it.
        const LAND = { grid: [3, 2], place: { p1: [0, 0, 1, 1] } };
        {
          const now = await trayDash();
          await api('PUT', '/api/config/dashboards/tray', { ...now, layouts: { ...now.layouts, landscape: LAND } });
          await sleep(500); // the screen receives it
        }
        await tapOn('.edit-grid-btn');
        await sleep(200);
        await shot(page, 'toolbar-grid');
        await tapOn('[data-step="1+"]');
        let lay = await waitFor('the grid grown', async () => {
          const l = await portrait();
          return l && l.grid[1] === 7 ? l : null;
        }, 3000).catch(() => null);
        check(!!lay && JSON.stringify(lay.place) === JSON.stringify({ p1: [0, 0, 2, 2], p2: [2, 0, 2, 2], p3: [0, 4, 4, 1] }),
          `grid +1 row: [4, 7] with every place kept (${JSON.stringify(lay)})`);
        check(JSON.stringify((await trayDash()).layouts.landscape) === JSON.stringify(LAND),
          `another screen's landscape layout survives the portrait save (${JSON.stringify((await trayDash()).layouts.landscape)})`);
        await sleep(300);
        g = await geometry(page);
        check(g.rows.length === 7 && Object.keys(g.cards).sort().join() === 'p1,p2,p3', `grid +1 row: 7 row tracks and all three cards drawn (${g.rows.length}; ${Object.keys(g.cards).join()})`);
        for (let i = 0; i < 3; i++) {
          await tapOn('[data-step="1-"]');
          await sleep(400);
        }
        lay = await portrait();
        const toastText = await page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');
        check(JSON.stringify(lay.grid) === '[4,5]' && Object.keys(lay.place).length === 3 && /p3 uses the last row/.test(toastText),
          `grid shrink: stops at [4, 5] where p3 would be cut, with a toast (${JSON.stringify(lay.grid)}; "${toastText.slice(0, 80)}")`);
        await tapOn('.edit-grid-btn'); // close the panel

        // 5e. a tap through the scrim selects a card; one on empty space leaves.
        g = await geometry(page);
        const p1 = g.cards.p1;
        await tap(p1.left + p1.width / 2, p1.top + p1.height / 2);
        await sleep(300);
        check(await editing() && await framedOn('p1'), 'scrim tap on a card: it is selected');
        const ys5 = starts(g.top + g.padT, g.rows);
        await tap(300, (ys5[2] + ys5[3]) / 2); // row 2: empty
        check(await waitFor('edit mode to end', async () => !(await editing()), 3000).then(() => true, () => false), 'scrim tap on empty space: edit mode ends');
        await sleep(300);

        // 5f. Use automatic layout: the in-page prompt, then the layout is gone and the cards flow.
        const q = g.cards.p2;
        await longpress(q.left + q.width / 2, q.top + q.height / 2);
        await waitFor('edit mode', editing);
        await sleep(300);
        await tapOn('.edit-auto-btn');
        await sleep(200);
        const prompt = await page.evaluate(() => document.querySelector('.edit-confirm')?.textContent || '');
        check(/undo/i.test(prompt) && !!(await portrait()), `automatic layout: an in-page prompt that mentions undo, nothing deleted yet ("${prompt.slice(0, 60)}…")`);
        await shot(page, 'auto-prompt');
        await tapOn('.edit-auto-yes');
        const gone = await waitFor('the layout deleted', async () => ((await portrait()) ? null : true), 3000).catch(() => false);
        await sleep(400);
        const flows = await page.evaluate(() => document.getElementById('grid').classList.contains('autoflow'));
        check(gone && flows && !(await editing()) && (await drawn()).join() === 'p1,p2,p3',
          `automatic layout: layouts.portrait deleted (${gone}), the dashboard autoflows (${flows}) with every card, edit mode ended`);
        check(JSON.stringify(((await trayDash()).layouts || {}).landscape) === JSON.stringify(LAND),
          'automatic layout: only portrait is deleted; the landscape layout stays');

        // 5g. on autoflow: Edit layout from the drawer, then Create layout.
        await editFromDrawer();
        const label = await page.evaluate(() => document.querySelector('.edit-auto-btn').textContent);
        check(label === 'Create layout', `autoflow: the toolbar offers Create layout ("${label}")`);
        await shot(page, 'toolbar-autoflow');
        await tapOn('.edit-auto-btn');
        const made = await waitFor('the layout created', portrait, 3000).catch(() => null);
        check(!!made && Object.keys(made.place).sort().join() === 'p1,p2,p3' && made.grid[0] === 2,
          `Create layout: saved with every card (${JSON.stringify(made)})`);
        await sleep(300);
        check(await editing() && (await page.evaluate(() => document.querySelector('.edit-auto-btn').textContent)) === 'Auto…', 'Create layout: still editing; the button now offers Auto…');
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));

        // 5h. Missing places: one for an id not in `cards` (gone, in the last row) is listed
        // under Missing; a row shrink is refused naming it (no invalid PUT); Remove clears
        // it, and then the shrink works.
        await api('PUT', '/api/config/dashboards/tray', {
          ...TRAY,
          layouts: { portrait: { grid: [4, 6], place: { p1: [0, 0, 2, 2], p2: [2, 0, 2, 2], p3: [0, 2, 4, 1], gone: [3, 5, 1, 1] } } },
        });
        await waitFor('the tray layout', async () => (await drawn()).join() === 'p1,p2,p3', 3000).catch(() => null);
        await sleep(300);
        await editFromDrawer();
        const missText = await page.evaluate(() => document.querySelector('.edit-panel:not([hidden]) .edit-missing')?.textContent || '');
        check(/gone/.test(missText), `Missing: the tray opens and lists gone ("${missText.slice(0, 80)}")`);
        await shot(page, 'toolbar-missing');
        await tapOn('.edit-grid-btn');
        await tapOn('[data-step="1-"]');
        await sleep(400);
        const toastM = await page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');
        check(JSON.stringify((await portrait()).grid) === '[4,6]' && /gone \(Cards → Missing\)/.test(toastM),
          `Missing: a shrink that would cut gone is refused, naming it ("${toastM.slice(-90)}")`);
        await tapOn('.edit-tray-btn');
        await tapOn('.edit-missing-remove[data-card="gone"]');
        const freed = await waitFor('gone removed', async () => {
          const l = await portrait();
          return l && !('gone' in l.place) ? l : null;
        }, 3000).catch(() => null);
        check(!!freed && Object.keys(freed.place).sort().join() === 'p1,p2,p3', `Missing: Remove deletes gone's place only (${JSON.stringify(freed && freed.place)})`);
        await tapOn('.edit-grid-btn');
        await tapOn('[data-step="1-"]');
        const shrunk = await waitFor('the shrink', async () => {
          const l = await portrait();
          return l && l.grid[1] === 5 ? l : null;
        }, 3000).catch(() => null);
        check(!!shrunk, `Missing: after Remove the row shrink saves [4, 5] (${JSON.stringify(shrunk && shrunk.grid)})`);
        await leave();
        await waitFor('edit mode to end', async () => !(await editing()));
        await show('work', IDS.length);
      }
      await ctx.close();

      // ---- 4. landscape [20, 12]: the same rects as the old grid-gap layout ----------
      await reset();
      for (const viewport of [{ width: 1280, height: 800 }, { width: 961, height: 601 }]) {
        const o = await open(viewport, viewport.width === 961 ? 1.33125 : 1);
        g = await geometry(o.page);
        const [n, rows] = LANDSCAPE.grid;
        const gap = g.gap;
        const old = (c, r, k, l) => ({
          left: gap + (c * (viewport.width - gap)) / n,
          top: gap + (r * (viewport.height - gap)) / rows,
          width: (k * (viewport.width - gap)) / n - gap,
          height: (l * (viewport.height - gap)) / rows - gap,
        });
        let worst = 0;
        for (const [id, p] of Object.entries(LANDSCAPE.place)) {
          const want = old(...p);
          const got = g.cards[id];
          for (const k of ['left', 'top', 'width', 'height']) worst = Math.max(worst, Math.abs(want[k] - got[k]));
        }
        check(gap === 10 && worst <= 0.5, `landscape ${viewport.width}x${viewport.height}: card rects equal the grid-gap layout (worst ${worst.toFixed(3)} px, --gap ${gap})`);
        allOnScreen(g, `landscape ${viewport.width}x${viewport.height}`);
        if (viewport.width === 1280) await shot(o.page, 'landscape');
        await o.ctx.close();
      }

      check(errors.length === 0, `${name}: no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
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
