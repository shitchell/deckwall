#!/usr/bin/env node
// card.focus ("expand" | "magnify" | false), end to end.
//
//   node tests/e2e/magnify.mjs
//
// Serves a throwaway data dir with three cards on one dashboard:
//   - `clock`: a `clock` view (a big local time and three zones) with focus "magnify";
//   - `note`: a `text` card with focus false;
//   - `plain`: a `text` card with no focus key (the expand baseline).
// On each Chromium build (newest, plus Chromium 106 when present), at the K88's CSS
// viewports (961×601 and 601×961, DPR 1.33) and at 1280×800:
//   1. the expand baseline: `plain` focused fills the focus box, which matches the zoom
//      rule (inset by max(5vw/5vh, focus.margin px));
//   2. magnify, by a touch tap and by POST /api/screen {focus}: once the focus-in
//      animation is done the clock is centred (±2 px), keeps its grid aspect ratio (±1%),
//      touches the box on one axis (±2 px), fits inside it, has an inline scale > 1, keeps
//      its layout size (offsetWidth/Height = the grid size), and its rows sit at the same
//      places relative to the card, scaled (no re-layout);
//   3. unfocus (a tap on the backdrop, or POST {focus: null}): back to the grid rect
//      (±1 px), no `magnify` class, no inline width/height/scale/border-radius;
//   4. focus false: a tap on `note` doesn't focus it (no `.focused`, no history entry);
//   5. rotation: magnified, then the viewport swaps orientation: centred again, and it
//      fits the new box with the new grid rect's aspect ratio, without replaying the
//      focus-in animation;
//   6. settings.focus.mode "fullscreen" (PATCH /api/config/settings): the magnified card
//      fits the whole viewport;
//   7. no console errors.
// Card screenshots: magnify-<viewport>-<build>.png (and magnify-<viewport>-fullscreen-
// <build>.png) in $MAGNIFY_SHOTS (default tests/e2e/out), to check text stays sharp
// after scaling. Env: CHROMIUM_PATH (only that build), SHOT_TAG, PLAYWRIGHT_CORE, PY.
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
const SHOTS = process.env.MAGNIFY_SHOTS || OUT;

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

const MARGIN = 48; // settings.focus.margin (the default, written explicitly)
const CARDS = [
  {
    id: 'clock', view: 'clock', title: 'World', focus: 'magnify',
    options: {
      showLocal: true,
      zones: [{ label: 'London', tz: 'Europe/London' }, { label: 'Manila', tz: 'Asia/Manila' }, { label: 'Denver', tz: 'America/Denver' }],
    },
  },
  { id: 'note', source: 'note', view: 'text', title: 'Note', focus: false },
  { id: 'plain', source: 'plain', view: 'text', title: 'Plain' },
];

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magnify-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'main', focus: { mode: 'zoom', margin: MARGIN } });
  c('sources/note.json', { id: 'note', kind: 'static', value: 'Tapping me does nothing.' });
  c('sources/plain.json', { id: 'plain', kind: 'static', value: 'I expand to the focus box.' });
  for (const card of CARDS) c(`cards/${card.id}.json`, card);
  c('dashboards/main.json', {
    id: 'main',
    cards: ['clock', 'note', 'plain'],
    layouts: {
      landscape: { grid: [12, 8], place: { clock: [0, 0, 3, 3], note: [4, 0, 3, 3], plain: [8, 0, 3, 3] } },
      portrait: { grid: [8, 12], place: { clock: [0, 0, 4, 3], note: [4, 0, 4, 3], plain: [0, 4, 4, 3] } },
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

/** A card's geometry: its rect, layout size, inline styles, and its body's children relative to it. */
const probe = (page, id) => page.evaluate((id) => {
  const el = document.querySelector(`#grid > [data-card="${id}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const kids = [...el.querySelectorAll('.card-title, .clock-big, .clock-row')].map((k) => {
    const b = k.getBoundingClientRect();
    return { x: (b.left - r.left) / r.width, y: (b.top - r.top) / r.height, w: b.width / r.width, h: b.height / r.height };
  });
  return {
    focused: el.classList.contains('focused'),
    magnify: el.classList.contains('magnify'),
    rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    ow: el.offsetWidth,
    oh: el.offsetHeight,
    inline: { width: el.style.width, height: el.style.height, scale: el.style.scale, radius: el.style.borderRadius },
    scale: parseFloat(el.style.scale) || null,
    animating: el.getAnimations().some((a) => a.playState === 'running'),
    rows: el.querySelectorAll('.clock-row').length,
    kids,
    vw: innerWidth,
    vh: innerHeight,
  };
}, id);

/** Wait until the card's focus state is `want` and no animation runs on it, then probe it. */
async function settle(page, id, want) {
  await waitFor(`${id} ${want ? 'focused' : 'unfocused'}`, async () => {
    const q = await probe(page, id);
    return q && q.focused === want;
  });
  await sleep(300); // > --motion-medium (250ms), so the focus-in keyframes have run
  return waitFor(`${id} still`, async () => {
    const q = await probe(page, id);
    return q && !q.animating && q;
  });
}

/** The zoom-mode focus box from the rule (base.css + chrome.js focusCss), or the viewport. */
function ruleBox(vw, vh, mode) {
  if (mode === 'fullscreen') return { x: 0, y: 0, w: vw, h: vh };
  const ix = Math.max(0.05 * vw, MARGIN);
  const iy = Math.max(0.05 * vh, MARGIN);
  return { x: ix, y: iy, w: vw - 2 * ix, h: vh - 2 * iy };
}

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const fmt = (r) => `${r.x.toFixed(1)},${r.y.toFixed(1)} ${r.w.toFixed(1)}×${r.h.toFixed(1)}`;

/** Checks 1(a)-(d) and the no-re-layout check for a magnified card vs its grid probe. */
function checkMagnified(tag, m, grid, box) {
  const r = m.rect;
  check(m.focused && m.magnify, `${tag}: focused with the magnify class`);
  check(near(r.x + r.w / 2, m.vw / 2, 2) && near(r.y + r.h / 2, m.vh / 2, 2),
    `${tag}: centred in the viewport (centre ${(r.x + r.w / 2).toFixed(1)},${(r.y + r.h / 2).toFixed(1)} vs ${m.vw / 2},${m.vh / 2})`);
  const a = r.w / r.h;
  const ga = grid.rect.w / grid.rect.h;
  check(Math.abs(a / ga - 1) <= 0.01, `${tag}: grid aspect ratio kept (${a.toFixed(4)} vs ${ga.toFixed(4)})`);
  check(near(r.w, box.w, 2) || near(r.h, box.h, 2), `${tag}: touches the focus box on one axis (${fmt(r)} in box ${fmt(box)})`);
  check(r.w <= box.w + 1 && r.h <= box.h + 1 && r.x >= box.x - 1 && r.y >= box.y - 1
    && r.x + r.w <= box.x + box.w + 1 && r.y + r.h <= box.y + box.h + 1, `${tag}: fits inside the focus box`);
  check(m.scale > 1, `${tag}: inline scale > 1 (${m.inline.scale})`);
  check(near(r.w / m.scale, grid.rect.w, 1) && near(r.h / m.scale, grid.rect.h, 1),
    `${tag}: rect / scale = the grid size (${(r.w / m.scale).toFixed(1)}×${(r.h / m.scale).toFixed(1)} vs ${grid.rect.w.toFixed(1)}×${grid.rect.h.toFixed(1)})`);
  check(near(m.ow, grid.ow, 1) && near(m.oh, grid.oh, 1), `${tag}: layout size unchanged (${m.ow}×${m.oh} vs ${grid.ow}×${grid.oh})`);
  const same = m.rows === grid.rows && m.kids.length === grid.kids.length
    && m.kids.every((k, i) => ['x', 'y', 'w', 'h'].every((p) => Math.abs(k[p] - grid.kids[i][p]) <= 0.005));
  check(same, `${tag}: the body has not re-laid out (${m.rows} rows; title, big time and rows at the same relative places)${same ? '' : `: ${JSON.stringify(m.kids)} vs ${JSON.stringify(grid.kids)}`}`);
}

function checkUnfocused(tag, u, grid) {
  const r = u.rect;
  const g = grid.rect;
  check(!u.focused && !u.magnify, `${tag}: unfocused, no magnify class`);
  check(near(r.x, g.x, 1) && near(r.y, g.y, 1) && near(r.w, g.w, 1) && near(r.h, g.h, 1), `${tag}: back to the grid rect (${fmt(r)} vs ${fmt(g)})`);
  check(!u.inline.width && !u.inline.height && !u.inline.scale && !u.inline.radius,
    `${tag}: no inline width/height/scale/radius left (${JSON.stringify(u.inline)})`);
}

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
  const api = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${await res.text()}`);
    return res;
  };
  const screen = (body) => api('POST', '/api/screen', body);
  const focusMode = (mode) => api('PATCH', '/api/config/settings', { focus: { mode } });
  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    await screen({ dashboard: 'main' });

    for (const [name, exe] of builds()) {
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const errors = [];
      const sizes = [
        ['k88-landscape', { width: 961, height: 601 }, 1.33125],
        ['k88-portrait', { width: 601, height: 961 }, 1.33125],
        ['landscape', { width: 1280, height: 800 }, 1],
      ];
      for (const [vp, viewport, dpr] of sizes) {
        const tag = `${vp} ${name}`;
        const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, hasTouch: true });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        const cdp = await ctx.newCDPSession(page);
        const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
        const tap = async (x, y) => {
          await touch('touchStart', [[x, y]]);
          await sleep(40);
          await touch('touchEnd', []);
        };
        const centre = (q) => [q.rect.x + q.rect.w / 2, q.rect.y + q.rect.h / 2];

        await page.goto(`${base}/`);
        await waitFor('the clock rows', async () => (await probe(page, 'clock'))?.rows === 3);
        await waitFor('the text cards', () => page.evaluate(() => ['note', 'plain'].every((id) => document.querySelector(`#grid > [data-card="${id}"] .view-text`))));
        await page.addStyleTag({ content: '.chrome-toasts { display: none !important; }' });
        await sleep(300);
        const grid = await probe(page, 'clock');
        const plainGrid = await probe(page, 'plain');

        // 1. the expand baseline, which is also the focus box
        await screen({ focus: 'plain' });
        const pf = await settle(page, 'plain', true);
        const rb = ruleBox(pf.vw, pf.vh, 'zoom');
        check(['x', 'y', 'w', 'h'].every((p) => near(pf.rect[p], rb[p], 1)), `${tag}: expand fills the focus box (${fmt(pf.rect)} vs rule ${fmt(rb)})`);
        check(!pf.magnify && !pf.inline.scale, `${tag}: an expand card gets no magnify class or scale`);
        const box = pf.rect;
        await screen({ focus: null });
        checkUnfocused(`${tag} expand unfocus`, await settle(page, 'plain', false), plainGrid);

        // 2/3. magnify by a tap, unfocus by a tap on the backdrop
        await tap(...centre(grid));
        let m = await settle(page, 'clock', true);
        checkMagnified(`${tag} tap`, m, grid, box);
        await page.locator('#grid > [data-card="clock"]').screenshot({ path: path.join(SHOTS, `magnify-${vp}-${name}.png`) });
        await tap(m.vw / 2, m.rect.y / 2); // the backdrop above the card (zoom: >= 48 px)
        checkUnfocused(`${tag} tap outside`, await settle(page, 'clock', false), grid);

        // 2/3. magnify by the API, unfocus by the API
        await screen({ focus: 'clock' });
        m = await settle(page, 'clock', true);
        checkMagnified(`${tag} api`, m, grid, box);
        await screen({ focus: null });
        checkUnfocused(`${tag} api unfocus`, await settle(page, 'clock', false), grid);

        // 4. focus false
        const note = await probe(page, 'note');
        const hist = await page.evaluate(() => [history.length, JSON.stringify(history.state)]);
        await tap(...centre(note));
        await sleep(600);
        const after = await page.evaluate(() => ({
          focused: [...document.querySelectorAll('.card.focused')].map((e) => e.dataset.card),
          hist: [history.length, JSON.stringify(history.state)],
        }));
        check(after.focused.length === 0, `${tag}: a tap on a focus:false card focuses nothing (${after.focused})`);
        check(JSON.stringify(after.hist) === JSON.stringify(hist), `${tag}: ... and pushes no focus history entry (${after.hist} vs ${hist})`);

        // 5. rotation
        const rot = { width: viewport.height, height: viewport.width };
        await screen({ focus: 'clock' });
        await settle(page, 'clock', true);
        // the re-measure toggles `focused`; it must not replay the focus-in animation (a flash)
        await page.evaluate(() => {
          const el = document.querySelector('#grid > [data-card="clock"]');
          window.__focusInStarts = 0;
          el.addEventListener('animationstart', (e) => {
            if (e.target === el && e.animationName === 'm3-focus-in') window.__focusInStarts += 1;
          });
        });
        await page.setViewportSize(rot);
        await waitFor('the new viewport', async () => (await probe(page, 'clock')).vw === rot.width);
        await sleep(400);
        m = await settle(page, 'clock', true);
        const starts = await page.evaluate(() => window.__focusInStarts);
        check(starts === 0, `${tag}: rotating a magnified card doesn't replay the focus-in animation (${starts} starts)`);
        const rbox = ruleBox(m.vw, m.vh, 'zoom');
        await screen({ focus: null });
        const rgrid = await settle(page, 'clock', false);
        checkMagnified(`${tag} rotated to ${rot.width}×${rot.height}`, m, rgrid, rbox);
        await page.setViewportSize(viewport);
        await waitFor('the viewport back', async () => (await probe(page, 'clock')).vw === viewport.width);
        await sleep(400);
        const back = await settle(page, 'clock', false);
        check(near(back.rect.w, grid.rect.w, 1) && near(back.rect.h, grid.rect.h, 1), `${tag}: grid rect restored after rotating back`);

        // 6. fullscreen
        await focusMode('fullscreen');
        await waitFor('focus mode fullscreen', () => page.evaluate(() => document.body.dataset.focusMode === 'fullscreen'));
        await screen({ focus: 'clock' });
        m = await settle(page, 'clock', true);
        checkMagnified(`${tag} fullscreen`, m, grid, ruleBox(m.vw, m.vh, 'fullscreen'));
        await page.locator('#grid > [data-card="clock"]').screenshot({ path: path.join(SHOTS, `magnify-${vp}-fullscreen-${name}.png`) });
        await screen({ focus: null });
        checkUnfocused(`${tag} fullscreen unfocus`, await settle(page, 'clock', false), grid);
        await focusMode('zoom');
        await waitFor('focus mode zoom', () => page.evaluate(() => document.body.dataset.focusMode === 'zoom'));
        await ctx.close();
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
