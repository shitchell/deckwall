#!/usr/bin/env node
// End-to-end screenshots + behaviour checks for the demo (plan Task 16).
//
//   node tests/e2e/screenshot.mjs
//
// Boots scripts/serve-demo on a free port against a throwaway copy of examples/demo
// whose network sources are rewritten to a local stub server (deterministic, no
// network), drives Chromium with playwright-core, asserts, and writes PNGs to
// tests/e2e/out/ (the only output path). See tests/e2e/README.md for env overrides.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(HERE, 'out'); // absolute: never relative to the cwd
const HOME = os.homedir();
const PIN = '2468';

// ---------------------------------------------------------------- browser bits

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

const PW = process.env.PLAYWRIGHT_CORE
  || path.join(HOME, 'git/github.com/shitchell/playlite/node_modules/playwright-core');
const { chromium } = createRequire(import.meta.url)(PW);
const CHROME = process.env.CHROMIUM_PATH || newestChromium();
const TAG = process.env.SHOT_TAG ? `-${process.env.SHOT_TAG}` : '';

// ---------------------------------------------------------------- helpers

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

async function waitFor(what, fn, timeout = 20000, every = 200) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

let failures = 0;
function check(ok, msg) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures += 1;
}

// ---------------------------------------------------------------- stub network

// Keyed by the first path segment, which the config rewrite sets to the source id.
const STUB = {
  btc: () => ({ data: { amount: '97123.45', currency: 'USD', base: 'BTC' } }),
  weather: () => ({ current: { temperature_2m: 45.4, wind_speed_10m: 7.2, weather_code: 3 } }),
  iss: () => ({ latitude: 12.34, longitude: -45.67, altitude: 420.1, velocity: 27600.5 }),
  joke: () => ({ id: 'x', joke: 'I only know 25 letters of the alphabet. I don\'t know y.', status: 200 }),
  hn: (rest) => (rest === '/topstories.json'
    ? [4242]
    : { id: 4242, title: 'Show HN: deckwall, a wall of cards', url: 'https://example.com', score: 314, by: 'guy', descendants: 27 }),
};

function startStub() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const [, id, ...rest] = u.pathname.split('/');
    const fn = STUB[id];
    res.setHeader('Content-Type', 'application/json');
    if (!fn) {
      res.statusCode = 404;
      res.end('{"error":"no stub"}');
      return;
    }
    res.end(JSON.stringify(fn('/' + rest.join('/'))));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------- demo data

function readJSON(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function writeJSON(p, v) { fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); }

/** Copy examples/demo to `dir` and point every network source at the stub. */
function prepareData(dir, stub) {
  fs.cpSync(path.join(ROOT, 'examples', 'demo'), dir, { recursive: true });
  const srcDir = path.join(dir, 'config', 'sources');
  for (const f of fs.readdirSync(srcDir)) {
    const p = path.join(srcDir, f);
    const src = readJSON(p);
    if (src.kind === 'http') {
      const u = new URL(src.request.url);
      src.request.url = `${stub}/${src.id}${u.pathname}${u.search}`;
    } else if (src.kind === 'plugin' && src.plugin === 'hackernews') {
      src.options = { ...(src.options || {}), base: `${stub}/${src.id}` };
    } else {
      continue;
    }
    writeJSON(p, src);
  }
  // No UDP discovery chatter from a test server.
  const sp = path.join(dir, 'config', 'settings.json');
  writeJSON(sp, { ...readJSON(sp), discovery: { enabled: false } });
}

// ---------------------------------------------------------------- server

function startServer(dataDir, port) {
  const env = { ...process.env, DECKWALL_DEMO_DATA: dataDir };
  const py38 = path.join(HOME, '.pyenv/versions/3.8.20/bin/python');
  if (!env.PY && fs.existsSync(py38)) env.PY = py38; // the tablet runs 3.8
  const child = spawn(path.join(ROOT, 'scripts', 'serve-demo'), ['--port', String(port), '--host', '127.0.0.1'], {
    env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  return { child, log: () => log };
}

/** SIGTERM the server's process group, wait for it to exit, SIGKILL after 5 s. */
async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } };
  kill('SIGTERM');
  const timer = setTimeout(() => kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
}

// ---------------------------------------------------------------- main

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}${TAG}.png`) });

  let stub = null;
  let dataDir = null;
  let server = null;
  let browser = null;
  let base = '';
  let cleaned = null;
  // One cleanup for every exit path: normal end, failure, and Ctrl-C / SIGTERM.
  const cleanup = () => {
    cleaned = cleaned || (async () => {
      const bounded = (p) => Promise.race([p.catch(() => {}), sleep(10000)]);
      if (browser) await bounded(browser.close());
      if (server) await stopServer(server.child);
      if (stub) {
        stub.closeAllConnections?.();
        await bounded(new Promise((r) => stub.close(r)));
      }
      if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    })();
    return cleaned;
  };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(sig, () => {
      console.log(`\n${sig}: cleaning up`);
      cleanup().finally(() => process.exit(code));
    });
  }

  const api = async (method, p, body, headers = {}) => {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(base + p, init);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  };

  const errors = [];
  try {
    stub = await startStub();
    const stubUrl = `http://127.0.0.1:${stub.address().port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckwall-e2e-'));
    fs.rmSync(dataDir, { recursive: true }); // serve-demo copies only when absent; we copy ourselves
    prepareData(dataDir, stubUrl);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    server = startServer(dataDir, port);

    await waitFor('server health', async () => (await api('GET', '/api/health')).body?.ok, 30000);
    // The demo switches to the photos dashboard at night; pin `main` for the shots.
    await api('POST', '/api/screen', { dashboard: 'main' });

    console.log(`chromium: ${CHROME}`);
    // Our own signal handlers do the cleanup; playwright's would race them.
    browser = await chromium.launch({
      executablePath: CHROME, args: ['--no-sandbox'], handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    });
    console.log(`browser version: ${browser.version()}`);

    const expected = []; // [RegExp] console errors a step triggers on purpose
    async function newPage(viewport) {
      const ctx = await browser.newContext({ viewport });
      const page = await ctx.newPage();
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const text = `${m.text()} @ ${m.location()?.url || ''}`;
        if (expected.some((re) => re.test(text))) return;
        errors.push(`[${page.url()}] ${text}`);
      });
      page.on('pageerror', (e) => errors.push(`[${page.url()}] pageerror: ${e.message}`));
      page.on('dialog', (d) => d.accept());
      return page;
    }

    // ---- dashboard, landscape ------------------------------------------------
    const main = ['photos', 'btc', 'weather', 'todo', 'iss', 'hn', 'joke'];
    const land = await newPage({ width: 1280, height: 800 });
    await land.goto(base + '/');
    await waitFor('main sources ok', async () => {
      const v = (await api('GET', '/api/values')).body;
      return main.every((id) => v[id]?.state === 'ok') && v;
    }, 30000);

    const cardContent = (page) => page.$$eval('#grid .card', (cards) => cards.map((c) => {
      const body = c.querySelector('.card-body');
      const text = (body?.innerText || '').trim();
      const media = !!body?.querySelector('img, svg, iframe, canvas, [style*="background-image"]');
      return { id: c.dataset.card, ok: !!(text || media) };
    }));
    const cards = await waitFor('all cards have content', async () => {
      const c = await cardContent(land);
      return c.length === main.length && c.every((x) => x.ok) && c;
    }, 20000).catch(async (e) => { console.log(JSON.stringify(await cardContent(land))); throw e; });
    check(cards.length === main.length, `main dashboard renders ${cards.length} cards with content (${cards.map((c) => c.id).join(', ')})`);
    await sleep(1500); // slideshow fade-in
    await shot(land, 'dashboard-landscape');

    // ---- todo: focus the card, tap item 1, server sees it toggled -------------
    const todoBefore = (await api('GET', '/api/values')).body.todo.value;
    await land.click('.card[data-card="todo"] .card-title');
    await land.waitForSelector('.card[data-card="todo"].focused');
    await sleep(500); // focus zoom transition
    await land.click('.card[data-card="todo"] [data-item="0"]');
    const toggled = await waitFor('todo item 1 toggled on the server', async () => {
      const v = (await api('GET', '/api/values')).body.todo.value;
      return v[0].done !== todoBefore[0].done && v;
    }, 10000).catch(() => null);
    check(!!toggled, `tapping todo item 1 toggles it (${todoBefore[0].text}: ${todoBefore[0].done} -> ${toggled?.[0].done})`);
    await shot(land, 'dashboard-todo-focused');

    // ---- show overlay ---------------------------------------------------------
    await land.goto(base + '/');
    await land.waitForSelector('#grid .card');
    await api('POST', '/api/show', { title: 'Build', md: '**green** — all 42 checks passed', ttl: '2m' });
    const shown = await land.waitForSelector('.chrome-show', { state: 'visible', timeout: 10000 }).then(() => true, () => false);
    check(shown, 'show overlay appears after POST /api/show');
    await shot(land, 'show-overlay');
    await land.click('.chrome-show');
    const gone = await land.waitForSelector('.chrome-show', { state: 'hidden', timeout: 10000 }).then(() => true, () => false);
    const screen = (await api('GET', '/api/screen')).body;
    check(gone && screen.show === null, 'show overlay disappears on tap (and the server dismissed it)');

    // ---- dashboard, portrait --------------------------------------------------
    const port_ = await newPage({ width: 800, height: 1280 });
    await port_.goto(base + '/');
    const pc = await waitFor('portrait cards', async () => {
      const c = await cardContent(port_);
      return c.length === main.length && c.every((x) => x.ok) && c;
    }, 20000).catch(() => []);
    check(pc.length === main.length, `portrait renders ${pc.length} cards with content`);
    await sleep(1500);
    await shot(port_, 'dashboard-portrait');

    // ---- settings ---------------------------------------------------------------
    const st = await newPage({ width: 1280, height: 800 });
    await st.goto(base + '/settings');
    await st.waitForSelector('[data-section="settings"] textarea');
    const raw = JSON.parse(await st.inputValue('[data-section="settings"] textarea'));
    check(Array.isArray(raw.theme), 'settings editor shows the stored settings JSON');
    await st.click('[data-rule="theme"] button.why');
    const win = await st.$$eval('[data-rule="theme"] .rule-el', (els) => els.map((e) => e.classList.contains('winner')));
    const hour = await st.evaluate(() => new Date().getHours());
    const want = hour >= 7 && hour <= 18 ? 1 : 0;
    check(win[want] === true && win.filter(Boolean).length === 1, `"why?" highlights theme element ${want} at hour ${hour}`);
    check(await st.textContent(`[data-rule="theme"] .rule-el[data-index="${want}"] .tag`) === 'wins', 'theme winner is labelled "wins"');
    await st.click('[data-rule="menuIcon.style"] button.why');
    const merged = await st.$$eval('[data-rule="menuIcon.style"] .rule-el', (els) => els.map((e) => e.querySelector('.tag').textContent));
    check(JSON.stringify(merged) === '["merged",""]', `merge-style menuIcon.style marks every matching element "merged" (${JSON.stringify(merged)})`);
    await st.click('[data-rule="dashboard"] button.why');
    const dnote = await st.textContent('[data-rule="dashboard"] .note');
    check(/manually/.test(dnote) && /"main"/.test(dnote), 'dashboard "why?" says the held manual dashboard overrides the rule');
    check((await st.textContent('[data-rule="sourceEvery"]')).includes('no rules'), 'an empty spec shows "no rules"');
    await shot(st, 'settings');

    // 422 inline: an invalid settings value. Chromium logs the 422 as a console error.
    expected.push(/status of 422/);
    await st.fill('[data-section="settings"] textarea', JSON.stringify({ ...raw, auth: { pin: 'x' } }));
    await st.click('[data-section="settings"] button.save');
    const err422 = await st.waitForSelector('[data-section="settings"] .errors li', { timeout: 5000 }).then(() => true, () => false);
    check(err422, 'saving invalid settings shows the 422 details inline');
    expected.pop();

    // Source test panel (raw vs picked).
    await st.click('nav a[href="#sources"]');
    await st.click('[data-section="sources"] [data-id="weather"]');
    await st.click('[data-section="sources"] button.test');
    const picked = await st.waitForSelector('[data-section="sources"] .test-picked', { timeout: 10000 })
      .then((el) => el.textContent());
    check(/45\.4/.test(picked) && /"temp"/.test(picked), 'source Test shows the picked result');
    const rawTxt = await st.textContent('[data-section="sources"] .test-raw');
    check(/temperature_2m/.test(rawTxt), 'source Test shows the raw response');
    await shot(st, 'settings-source-test');

    // Card style is merge-style: weather's "--card-bg when data.temp < 50" (stub: 45.4).
    await st.click('nav a[href="#cards"]');
    await st.click('[data-section="cards"] [data-id="weather"]');
    await st.click('[data-section="cards"] [data-rule="style"] button.why');
    const cardTag = await st.textContent('[data-section="cards"] [data-rule="style"] .rule-el[data-index="0"] .tag');
    check(cardTag === 'merged', `card style "why?" uses the card's data and labels the match "merged" (${cardTag})`);

    for (const sec of ['secrets', 'auth', 'nodes', 'backups', 'plugins', 'logs']) {
      await st.click(`nav a[href="#${sec}"]`);
      await st.waitForSelector(`[data-section="${sec}"]:not([hidden])`);
    }
    await st.waitForSelector('[data-section="logs"] pre');
    check((await st.textContent('[data-section="plugins"]')).includes('hackernews'), 'plugins section lists hackernews');
    await st.click('nav a[href="#plugins"]');
    await shot(st, 'settings-plugins');

    // ---- albums -----------------------------------------------------------------
    const al = await newPage({ width: 1280, height: 800 });
    await al.goto(base + '/albums');
    await al.waitForSelector('[data-album="photos"]');
    await al.click('[data-album="photos"]');
    const thumbs = await waitFor('3 thumbnails loaded', () => al.$$eval('.thumbs img',
      (imgs) => imgs.length >= 3 && imgs.every((i) => i.complete && i.naturalWidth > 0) && imgs.length), 10000).catch(() => 0);
    check(thumbs >= 3, `albums page shows ${thumbs} loaded thumbnails`);
    await shot(al, 'albums');

    await al.fill('input.new-album', 'trip');
    await al.click('button.create-album');
    await al.waitForSelector('[data-album="trip"].active');
    const uploads = [];
    al.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/albums/trip/photos')) uploads.push(r.url()); });
    await al.setInputFiles('input[type=file]', ['sea.jpg', 'forest.jpg'].map((f) => path.join(dataDir, 'albums', 'photos', f)));
    const up = await waitFor('uploads show thumbnails', () => al.$$eval('.thumbs img',
      (imgs) => imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0)), 10000).catch(() => false);
    const tripPhotos = (await api('GET', '/api/albums/trip/photos')).body;
    const status = await al.$$eval('.upload-status li', (lis) => lis.map((l) => l.textContent));
    check(up && tripPhotos.length === 2 && uploads.length === 2, `create album + upload 2 photos, one request each (${uploads.length} requests)`);
    check(JSON.stringify(status) === '["sea.jpg: added","forest.jpg: added"]', `per-file upload status (${JSON.stringify(status)})`);
    const zip = await fetch(base + '/api/albums/trip/zip');
    check(zip.ok && (await zip.arrayBuffer()).byteLength > 100
      && (await al.getAttribute('a.zip', 'href')).endsWith('/api/albums/trip/zip'), 'zip link downloads the album');
    await shot(al, 'albums-upload');

    // ---- PIN: login box first ---------------------------------------------------
    // The dashboard pages stay open: their POST /api/client/state reports are exempt
    // from the PIN on a home node, so they must not log 401s either.
    const pin = await api('POST', '/api/auth/pin', { pin: PIN });
    check(pin.status === 200, 'PIN set through the API');

    // A page opened before the PIN existed: its next write gets 401 (logged by
    // Chromium), shows the login box, and retries after login.
    expected.push(/status of 401/);
    await al.fill('input.new-album', 'locked');
    await al.click('button.create-album');
    await al.waitForSelector('form.login input[type=password]');
    await al.fill('form.login input[type=password]', PIN);
    await al.click('form.login button');
    const retried = await al.waitForSelector('[data-album="locked"].active', { timeout: 10000 }).then(() => true, () => false);
    check(retried, 'a 401 mid-session shows the login box, then the write is retried');

    // Settings PUT after a 401: log in, re-read the stored settings, retry (unchanged).
    await st.click('nav a[href="#settings"]');
    await st.waitForSelector('[data-section="settings"]:not([hidden]) textarea');
    await st.click('[data-section="settings"] button.save');
    await st.waitForSelector('form.login input[type=password]');
    await st.fill('form.login input[type=password]', PIN);
    await st.click('form.login button');
    const saved = await waitFor('settings saved flash', async () => /settings saved/.test(await st.textContent('.flash')), 10000).catch(() => false);
    check(saved, 'a settings save that hit 401 re-reads the settings after login and retries');
    expected.pop();
    const lg = await newPage({ width: 1280, height: 800 });
    await lg.goto(base + '/settings');
    await lg.waitForSelector('form.login input[type=password]');
    const hiddenMain = await lg.$eval('main', (m) => m.hidden);
    check(hiddenMain, 'with a PIN set, settings shows only the login box');
    await shot(lg, 'settings-login');
    await lg.fill('form.login input[type=password]', PIN);
    await lg.click('form.login button');
    await lg.waitForSelector('[data-section="settings"] textarea');
    check(true, 'login with the PIN opens settings');

    check(errors.length === 0, `zero console errors${errors.length ? ':\n  ' + errors.join('\n  ') : ''}`);
  } catch (e) {
    if (errors.length) console.log('console errors so far:\n  ' + errors.join('\n  '));
    throw e;
  } finally {
    await cleanup();
    if (failures && server) console.log('--- server log ---\n' + server.log().slice(-3000));
  }
  console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
