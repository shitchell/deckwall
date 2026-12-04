#!/usr/bin/env node
// Theme picker + editor check (v0.1 U5), standalone; U6 folds it into screenshot.mjs.
//
//   node tests/e2e/theme-editor.mjs
//
// Serves a throwaway data dir (static sources only; scripts/serve-demo generates its
// photos). On each Chromium build (newest Playwright Chromium, plus Chromium 106 at
// ~/.cache/deckwall/c106 when present), with a dashboard open in a second tab:
//   1. the picker renders a tile per theme; screenshot -> out/theme-picker-<build>.png;
//   2. Midnight's ⋮ menu -> "Edit a copy" opens an unsaved midnight-copy (exactly one
//      field per registry theme variable); its first Save creates it;
//   3. tapping the copy's tile applies it: the dashboard tab switches to it;
//   4. in the editor: --card-bg and --card-style: glass (the live preview follows),
//      plus --bg-image from the album browser (60 thumbnails at a time);
//      screenshot -> out/theme-editor-<build>.png;
//   5. Save -> the dashboard tab shows glass cards with the new --card-bg within 2 s;
//   6. sticky editor head + preview, per-field Default, Revert, the stale-save prompt
//      (Load theirs), the unsaved-changes guard; no console errors.
// Env: CHROMIUM_PATH (only that build), PLAYWRIGHT_CORE, PY.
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
const LIVE_MS = 2000;
const CARD_BG = '#aa3355';
const MANY = 70; // photos in the 'many' album (the browser renders 60 at a time)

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

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-editor-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'main', theme: 'midnight' });
  c('sources/num.json', { id: 'num', kind: 'static', value: 42 });
  c('sources/items.json', { id: 'items', kind: 'static', value: ['Milk', 'Bread', 'Water plants'] });
  c('cards/num.json', { id: 'num', source: 'num', view: 'bignum', title: 'Answer' });
  c('cards/items.json', { id: 'items', source: 'items', view: 'list', title: 'Shopping' });
  c('cards/note.json', { id: 'note', view: 'text', title: 'Note', options: { text: 'Theme editor check.' } });
  c('dashboards/main.json', { id: 'main', cards: ['num', 'items', 'note'] });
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

/** What the dashboard shows: theme id, the card's style and --card-bg. */
const dashProbe = (page) => page.evaluate(() => {
  const card = document.querySelector('.card[data-card="num"]');
  return {
    theme: document.documentElement.dataset.theme,
    cardStyle: card?.dataset.cardStyle,
    cardBg: getComputedStyle(document.documentElement).getPropertyValue('--card-bg').trim(),
  };
});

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
    const r = await fetch(base + p, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok && r.status !== 404) throw new Error(`${method} ${p}: ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };

  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });

    // A big album ('many'): serve-demo's dusk.jpg, MANY times.
    const dusk = fs.readFileSync(path.join(dataDir, 'albums', 'photos', 'dusk.jpg'));
    fs.mkdirSync(path.join(dataDir, 'albums', 'many'), { recursive: true });
    for (let i = 0; i < MANY; i += 1) fs.writeFileSync(path.join(dataDir, 'albums', 'many', `p${String(i).padStart(3, '0')}.jpg`), dusk);

    for (const [name, exe] of builds()) {
      // Each build starts from the same state.
      await api('DELETE', '/api/config/themes/midnight-copy');
      await api('PATCH', '/api/config/settings', { theme: 'midnight' });

      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const errors = [];
      const watch = (p, tag) => {
        p.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag}: ${m.text()}`); });
        p.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
      };
      const dash = await ctx.newPage();
      watch(dash, 'dashboard');
      await dash.goto(`${base}/`);
      await waitFor('dashboard on midnight', async () => (await dashProbe(dash)).theme === 'midnight');

      const set = await ctx.newPage();
      watch(set, 'settings');
      await set.goto(`${base}/settings#appearance`);
      await waitFor('picker', () => set.evaluate(() => document.getElementById('appearance-themes')?.dataset.themes === 'ready'));
      const tiles = await set.$$eval('.te-tile', (els) => els.map((e) => e.dataset.themeId));
      check(['midnight', 'daylight', 'glass', 'contrast'].every((id) => tiles.includes(id)), `picker shows the presets (${tiles.join(', ')})`);
      const tileVars = await set.$eval('.te-tile[data-theme-id="daylight"] .te-scope', (el) => getComputedStyle(el).backgroundColor);
      check(tileVars !== await set.$eval('.te-tile[data-theme-id="midnight"] .te-scope', (el) => getComputedStyle(el).backgroundColor),
        `tiles are styled by their own theme (daylight bg ${tileVars})`);
      await set.locator('#appearance-themes').screenshot({ path: path.join(OUT, `theme-picker-${name}.png`) });

      // Built-in: ⋮ -> "Edit a copy" opens an unsaved midnight-copy; the first Save creates it.
      await set.click('.te-tile[data-theme-id="midnight"] .te-more');
      const menu = await set.$$eval('.te-menu .te-menu-item', (els) => els.map((e) => e.textContent));
      check(!menu.some((t) => /Delete|Rename/.test(t)), `a preset's menu has no Rename/Delete (${menu.join(', ')})`);
      await set.click('.te-menu .te-menu-item >> text=Edit a copy');
      await set.waitForSelector('.te-editor[data-theme-id="midnight-copy"]');
      check(!(await api('GET', '/api/config/themes/midnight-copy'))?.vars, 'the copy is not created before its first Save');

      // Exact coverage: one field per registry theme variable, no duplicates.
      const reg = await api('GET', '/api/registry');
      const names = await set.$$eval('.te-editor .field', (els) => els.map((e) => e.dataset.name));
      const want = Object.keys(reg.themeVars);
      check(names.length === want.length && new Set(names).size === names.length && want.every((n) => names.includes(n)),
        `editor has exactly one field per registry theme variable (${names.length} fields, ${want.length} vars)`);

      await set.click('.te-editor .te-save');
      await waitFor('copy saved', async () => (await api('GET', '/api/config/themes/midnight-copy'))?.vars);
      await set.waitForSelector('.te-tile[data-theme-id="midnight-copy"]');
      check(true, 'the first Save created midnight-copy and its tile');

      // Apply the copy: the dashboard tab follows.
      await set.click('.te-tile[data-theme-id="midnight-copy"] .te-apply');
      await waitFor('dashboard on midnight-copy', async () => (await dashProbe(dash)).theme === 'midnight-copy');
      check(true, 'tapping a tile applies it on the dashboard');

      // Edit: card background + glass. The preview follows before saving.
      const bgField = set.locator('.te-editor .field[data-name="--card-bg"] .field-input .field-text');
      await bgField.fill(CARD_BG);
      await bgField.press('Tab');
      await set.selectOption('.te-editor .field[data-name="--card-style"] select', 'glass');
      const prev = await set.evaluate(() => {
        const live = document.querySelector('.te-live');
        return {
          bg: live.style.getPropertyValue('--card-bg'),
          inUse: live.querySelector('.te-in-use')?.dataset.cardStyle,
          dirty: document.querySelector('.te-editor').classList.contains('te-dirty'),
        };
      });
      check(prev.bg === CARD_BG && prev.inUse === 'glass' && prev.dirty, `preview follows unsaved edits (${JSON.stringify(prev)})`);
      check((await dashProbe(dash)).cardStyle === 'solid', 'the dashboard does not change before Save');

      // Background from the album browser: a big album shows 60 thumbnails, then more.
      await set.click('.te-editor .field[data-name="--bg-image"] .field-pick');
      await set.click('.te-albums .te-album >> text=many');
      await set.waitForSelector('.te-albums .te-photo img');
      const first = await set.$$eval('.te-albums .te-photo', (els) => els.length);
      // Scrolling the sheet brings the "Show more" sentinel into view, which loads the rest.
      const all = await waitFor('the rest of the album', () => set.evaluate((max) => {
        const body = document.querySelector('.te-albums-body');
        body.scrollTop = body.scrollHeight;
        const n = document.querySelectorAll('.te-albums .te-photo').length;
        return n === max && n;
      }, MANY));
      check(first === 60 && all === MANY, `album browser renders 60 at a time (${first}, then ${all} of ${MANY})`);
      await set.click('.te-albums .te-albums-back');
      await set.click('.te-albums .te-album >> text=photos');
      await waitFor('thumbnail loaded', () => set.$eval('.te-albums .te-photo img', (i) => i.complete && i.naturalWidth > 0));
      await set.screenshot({ path: path.join(OUT, `theme-albums-${name}.png`) });
      await set.click('.te-albums .te-photo >> nth=0');
      const bgImage = await set.evaluate(() => document.querySelector('.te-live').style.getPropertyValue('--bg-image'));
      check(/^url\("\/media\/photos\/[^"]+\?size=screen"\)$/.test(bgImage), `album pick sets --bg-image (${bgImage})`);
      await sleep(300);
      await set.locator('.te-editor').screenshot({ path: path.join(OUT, `theme-editor-${name}.png`) });

      // Save -> live on the dashboard tab within 2 s.
      const t0 = Date.now();
      await set.click('.te-editor .te-save');
      const after = await waitFor('dashboard reflects the saved theme', async () => {
        const p = await dashProbe(dash);
        return p.cardStyle === 'glass' && p.cardBg === CARD_BG && p;
      }, LIVE_MS, 50).catch((e) => ({ error: e.message }));
      const ms = Date.now() - t0;
      check(!after.error, `dashboard shows the saved theme within ${LIVE_MS} ms (${ms} ms; ${JSON.stringify(after)})`);
      const saved = await api('GET', '/api/config/themes/midnight-copy');
      check(saved.vars['--card-style'] === 'glass' && saved.vars['--card-bg'] === CARD_BG, 'server has the saved vars');
      await sleep(400);
      await dash.screenshot({ path: path.join(OUT, `theme-dashboard-${name}.png`) });
      const tileBg = await set.$eval('.te-tile[data-theme-id="midnight-copy"] .te-scope', (el) => el.style.getPropertyValue('--bg-image'));
      check(/\?size=thumb"\)$/.test(tileBg), `tiles use thumbnails for photo backgrounds (${tileBg})`);

      // Sticky: scrolled deep into the editor, its head sits under the app bar, the preview under it.
      const sticky = await set.evaluate(async () => {
        const ed = document.querySelector('.te-editor');
        window.scrollTo(0, ed.getBoundingClientRect().top + window.scrollY + 1500);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const r = (sel) => document.querySelector(sel).getBoundingClientRect();
        return { y: Math.round(window.scrollY), app: Math.round(r('.page-head').bottom), head: Math.round(r('.te-head').top),
          headBottom: Math.round(r('.te-head').bottom), prev: Math.round(r('.te-preview-wrap').top), vh: innerHeight };
      });
      check(sticky.y > 1000 && Math.abs(sticky.head - sticky.app) <= 8 && sticky.prev >= sticky.headBottom && sticky.prev < sticky.vh / 2,
        `editor head and preview stay in view while scrolling (${JSON.stringify(sticky)})`);
      await set.evaluate(() => window.scrollTo(0, 0));

      // Per-field reset: drops the override (button hides, draft dirty); Revert restores it.
      await set.click('.te-editor .field[data-name="--card-bg"] .te-reset');
      const rs = await set.evaluate(() => ({
        hidden: document.querySelector('.te-editor .field[data-name="--card-bg"] .te-reset').hidden,
        prev: document.querySelector('.te-live').style.getPropertyValue('--card-bg'),
        dirty: document.querySelector('.te-editor').classList.contains('te-dirty'),
      }));
      check(rs.hidden && rs.prev === reg.themeVars['--card-bg'].default && rs.dirty, `"Default" resets one field (${JSON.stringify(rs)})`);

      // Revert drops unsaved edits and the fields show the saved values again.
      await set.selectOption('.te-editor .field[data-name="--card-style"] select', 'outlined');
      await set.click('.te-editor .te-revert');
      const rv = await set.evaluate(() => ({
        sel: document.querySelector('.te-editor .field[data-name="--card-style"] select').value,
        bg: document.querySelector('.te-live').style.getPropertyValue('--card-bg'),
        dirty: document.querySelector('.te-editor').classList.contains('te-dirty'),
      }));
      check(rv.sel === 'glass' && rv.bg === CARD_BG && !rv.dirty, `Revert restores the saved values (${JSON.stringify(rv)})`);

      // Stale check: changed on "another screen", then Save here asks; Load theirs takes it.
      await api('PUT', '/api/config/themes/midnight-copy', { ...saved, label: 'Changed elsewhere' });
      await set.selectOption('.te-editor .field[data-name="--card-style"] select', 'tonal');
      await set.click('.te-editor .te-save');
      await set.waitForSelector('.te-confirm:not([hidden]) .te-theirs');
      check((await api('GET', '/api/config/themes/midnight-copy')).label === 'Changed elsewhere', 'a stale Save does not overwrite before asking');
      await set.click('.te-confirm .te-theirs');
      const theirs = await set.$eval('.te-editor .te-label-input', (i) => i.value);
      check(theirs === 'Changed elsewhere', `"Load theirs" loads the other screen's version (${theirs})`);

      // Unsaved guard: Close with an edit asks first.
      await set.selectOption('.te-editor .field[data-name="--card-style"] select', 'tonal');
      await set.click('.te-editor .te-close');
      check(await set.isVisible('.te-confirm .te-discard'), 'Close with unsaved changes asks to discard');
      await set.click('.te-confirm .te-discard');
      check(!(await set.$('.te-editor')), 'Discard closes the editor');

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
