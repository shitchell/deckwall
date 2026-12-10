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

    // ---- work dashboard: the world clock (clock view + strftime) ---------------
    await api('POST', '/api/screen', { dashboard: 'work' });
    const world = await waitFor('world clock rows', () => land.$$eval('.card[data-card="world"] .clock-row', (rows) => {
      const r = rows.map((x) => [x.querySelector('.clock-label')?.textContent, x.querySelector('.clock-time')?.textContent]);
      return r.length === 3 && r.every(([, t]) => /\d/.test(t || '')) && r;
    }), 10000).catch(() => null);
    const bigClock = await land.$eval('.card[data-card="world"] .clock-big', (e) => e.textContent).catch(() => '');
    check(!!world && /\d/.test(bigClock), `the world-clock card renders 3 zone rows (${JSON.stringify(world)}, local ${bigClock})`);
    await shot(land, 'dashboard-work');
    await api('POST', '/api/screen', { dashboard: 'main' });

    // ---- ?fps=1: the debug fps overlay (off without the flag) ------------------
    const fpsPage = await newPage({ width: 1280, height: 800 });
    await fpsPage.goto(base + '/?fps=1');
    const fpsText = await fpsPage.waitForFunction(() => /^\d+ fps$/.test(document.querySelector('.fps-overlay')?.textContent || '')
      && document.querySelector('.fps-overlay').textContent, null, { timeout: 10000 }).then((h) => h.jsonValue(), () => null);
    check(!!fpsText && !(await land.$('.fps-overlay')), `?fps=1 shows the fps overlay (${fpsText}); without it there is none`);
    await fpsPage.context().close();

    // ---- settings ---------------------------------------------------------------
    // Sections render async; data-state="ready" marks a finished render.
    const ready = (page, sec) => page.waitForSelector(`section[data-section="${sec}"][data-state="ready"]:not([hidden])`);
    const goSection = async (page, sec) => {
      await page.click(`nav.rail a[href="#${sec}"]`);
      await ready(page, sec);
    };
    const openFold = (page, sec) => page.$eval(`section[data-section="${sec}"] details.advanced`, (d) => { d.open = true; });

    const st = await newPage({ width: 1280, height: 800 });
    await st.goto(base + '/settings');
    await ready(st, 'appearance');
    const rail = await st.$$eval('nav.rail a', (as) => as.map((a) => a.textContent));
    check(rail.join(',') === 'Appearance,Dashboards,Cards,Data sources,Todo,Photos,Gestures,Nodes,Security,System',
      `the rail lists the registry's settings groups (${rail.join(', ')})`);
    check(!!(await st.$('section[data-section="appearance"] #appearance-themes')), 'Appearance exposes the #appearance-themes mount');
    const pageTheme = await st.evaluate(() => ({ id: document.documentElement.dataset.theme, m3: [...document.styleSheets].some((x) => /m3\.css$/.test(x.href || '')) }));
    const wantTheme = (() => { const hr = new Date().getHours(); return hr >= 7 && hr <= 18 ? 'daylight' : 'midnight'; })();
    check(pageTheme.id === wantTheme && pageTheme.m3, `the settings page wears the settings theme "${wantTheme}" and m3.css (${JSON.stringify(pageTheme)})`);
    // refresh() (for U5): re-applies the theme from fresh config, keeps #appearance-themes.
    await st.$eval('#appearance-themes', (m) => { m.marker = 1; });
    await api('PATCH', '/api/config/settings', { theme: 'contrast' });
    const refreshed = await st.evaluate(async () => {
      const mod = await import('/ui/js/settings.js');
      await mod.refresh();
      return { id: document.documentElement.dataset.theme, kept: document.querySelector('#appearance-themes')?.marker === 1 };
    });
    await api('POST', '/api/config/undo');
    await st.evaluate(() => import('/ui/js/settings.js').then((m) => m.refresh()));
    check(refreshed.id === 'contrast' && refreshed.kept, `refresh() re-applies the theme and keeps the #appearance-themes mount (${JSON.stringify(refreshed)})`);
    const themeFolded = await st.$eval('section[data-section="appearance"] .field[data-name="theme"]',
      (f) => !!f.closest('details.advanced') && !f.closest('details.advanced').open);
    check(themeFolded, 'the advanced "theme" setting sits in Appearance\'s closed Advanced fold');

    // "why?" next to rule-type settings (value rules: one winner; merge rules: all matches).
    await openFold(st, 'appearance');
    await st.click('.field[data-name="theme"] [data-rule="theme"] button.why');
    const win = await st.$$eval('[data-rule="theme"] .rule-el', (els) => els.map((e) => e.classList.contains('winner')));
    const hour = await st.evaluate(() => new Date().getHours());
    const want = hour >= 7 && hour <= 18 ? 1 : 0;
    check(win[want] === true && win.filter(Boolean).length === 1, `"why?" highlights theme element ${want} at hour ${hour}`);
    check(await st.textContent(`[data-rule="theme"] .rule-el[data-index="${want}"] .tag`) === 'wins', 'theme winner is labelled "wins"');
    await st.click('[data-rule="menuIcon.style"] button.why');
    const merged = await st.$$eval('[data-rule="menuIcon.style"] .rule-el', (els) => els.map((e) => e.querySelector('.tag').textContent));
    check(JSON.stringify(merged) === '["merged",""]', `merge-style menuIcon.style marks every matching element "merged" (${JSON.stringify(merged)})`);
    await shot(st, 'settings-appearance-advanced');

    await goSection(st, 'dashboards');
    const dashField = await st.$eval('section[data-section="dashboards"] .field[data-name="dashboard"]', (f) => ({
      basic: !f.closest('details'), choices: !!f.querySelector('button.sf-add-rule, .sf-rule-row'),
    }));
    check(dashField.basic && dashField.choices, `the basic "dashboard" setting gets the rule editor (${JSON.stringify(dashField)})`);
    await st.click('[data-rule="dashboard"] button.why');
    const dnote = await st.textContent('[data-rule="dashboard"] .note');
    check(/manually/.test(dnote) && /"main"/.test(dnote), 'dashboard "why?" says the held manual dashboard overrides the rule');
    await goSection(st, 'data-sources');
    await openFold(st, 'data-sources');
    check((await st.textContent('[data-rule="sourceEvery"]')).includes('no rules'), 'an empty spec shows "no rules"');
    const basicSrc = await st.$eval('[data-panel="sourceList"] [data-source="weather"]', (li) => ({
      basic: !li.closest('details'), ok: !!li.querySelector('.dot.state-ok'), when: li.querySelector('.source-when').textContent,
    }));
    check(basicSrc.basic && basicSrc.ok && /updated/.test(basicSrc.when), `Data sources lists each source in the basic area with its state (${JSON.stringify(basicSrc)})`);
    await st.click('[data-panel="sourceList"] [data-source="weather"] button.test');
    const basicPicked = await st.waitForSelector('[data-panel="sourceList"] [data-source="weather"] .test-picked', { timeout: 10000 })
      .then((el) => el.textContent(), () => '');
    check(/45\.4/.test(basicPicked), 'the basic source list\'s Test button shows the picked result');
    await shot(st, 'settings-data-sources');

    // A basic control saves on commit (PATCH, dotted key expanded); the toast's Undo reverts it.
    await goSection(st, 'gestures');
    const lp = 'section[data-section="gestures"] .field[data-name="longPressMs"] input.field-number';
    await st.fill(lp, '750');
    await st.press(lp, 'Tab');
    const lpSaved = await waitFor('longPressMs saved', async () => (await api('GET', '/api/config/settings')).body.raw.longPressMs === 750, 5000).catch(() => false);
    check(lpSaved, 'a basic control saves on blur via PATCH /api/config/settings (longPressMs 750)');
    await st.waitForSelector('.flash:not([hidden]) .flash-action');
    check(/saved/.test(await st.textContent('.flash')), `a toast confirms the save (${await st.textContent('.flash')})`);
    await shot(st, 'settings');
    await st.click('.flash .flash-action');
    const lpUndone = await waitFor('longPressMs undone', async () => !('longPressMs' in (await api('GET', '/api/config/settings')).body.raw), 5000).catch(() => false);
    const lpShown = await waitFor('field shows the default', async () => (await st.inputValue(lp)) === '600', 5000).catch(() => false);
    check(lpUndone && lpShown, 'the toast\'s Undo reverts it (POST /api/config/undo) and the field shows the default');
    check(/Undid the Long-press time change/.test(await st.textContent('.flash')), `the undo toast says what it undid (${await st.textContent('.flash')})`);

    // Undo belongs to its own change: after a newer change, it refuses instead of undoing that.
    await st.fill(lp, '700');
    await st.press(lp, 'Tab');
    await waitFor('longPressMs 700', async () => (await api('GET', '/api/config/settings')).body.raw.longPressMs === 700, 5000);
    await st.waitForSelector('.flash:not([hidden]) .flash-action');
    await api('PATCH', '/api/config/settings', { swipeMinPx: 61 });
    await st.click('.flash .flash-action');
    const refused = await waitFor('undo refused', async () => /Not undone/.test(await st.textContent('.flash')), 5000).catch(() => false);
    const after = (await api('GET', '/api/config/settings')).body.raw;
    check(refused && after.longPressMs === 700 && after.swipeMinPx === 61, `a stale Undo says so and undoes nothing (${await st.textContent('.flash')})`);
    await api('POST', '/api/config/undo');
    await api('POST', '/api/config/undo');
    const clean = (await api('GET', '/api/config/settings')).body.raw;
    check(!('longPressMs' in clean) && !('swipeMinPx' in clean), 'cleanup: both changes undone through the API');

    // System -> Advanced: the stored-settings JSON editor; 422 inline. Chromium logs the 422.
    await goSection(st, 'system');
    await openFold(st, 'system');
    await st.waitForSelector('[data-panel="settings"] textarea.json');
    const raw = JSON.parse(await st.inputValue('[data-panel="settings"] textarea.json'));
    check(Array.isArray(raw.theme), 'the stored settings JSON editor (System, Advanced) shows the stored settings');
    expected.push(/status of 422/);
    await st.fill('[data-panel="settings"] textarea.json', JSON.stringify({ ...raw, auth: { pin: 'x' } }));
    await st.click('[data-panel="settings"] button.save');
    const err422 = await st.waitForSelector('[data-panel="settings"] .errors li', { timeout: 5000 }).then(() => true, () => false);
    check(err422, 'saving invalid settings shows the 422 details inline');
    expected.pop();

    // Source test panel (raw vs picked), reached by a #kind/id deep link.
    await st.evaluate(() => { location.hash = '#sources/weather'; });
    await st.waitForSelector('[data-panel="sources"] [data-id="weather"].active');
    await st.click('[data-panel="sources"] button.test');
    const picked = await st.waitForSelector('[data-panel="sources"] .test-picked', { timeout: 10000 })
      .then((el) => el.textContent());
    check(/45\.4/.test(picked) && /"temp"/.test(picked), 'source Test (opened by #sources/weather) shows the picked result');
    const rawTxt = await st.textContent('[data-panel="sources"] .test-raw');
    check(/temperature_2m/.test(rawTxt), 'source Test shows the raw response');
    await shot(st, 'settings-source-test');

    // Card style is merge-style: weather's "--card-bg when data.temp < 50" (stub: 45.4).
    // #cards/<id> is the drawer's "edit card" link.
    await st.evaluate(() => { location.hash = '#cards/weather'; });
    await st.waitForSelector('[data-panel="cards"] [data-id="weather"].active');
    await st.click('[data-panel="cards"] [data-rule="style"] button.why');
    const cardTag = await st.textContent('[data-panel="cards"] [data-rule="style"] .rule-el[data-index="0"] .tag');
    check(cardTag === 'merged', `card style "why?" uses the card's data and labels the match "merged" (${cardTag})`);

    for (const [sec, panel] of [['security', 'secrets'], ['security', 'pin'], ['security', 'tokens'], ['nodes', 'paired'],
      ['nodes', 'discovery'], ['cards', 'menus'], ['system', 'health'], ['system', 'webhooks'], ['system', 'backups'], ['system', 'plugins'], ['system', 'logs']]) {
      await goSection(st, sec);
      await openFold(st, sec);
      await st.waitForSelector(`[data-panel="${panel}"] h3`);
    }
    await st.waitForSelector('[data-panel="logs"] pre');
    check((await st.textContent('[data-panel="plugins"]')).includes('hackernews'), 'plugins panel (System, Advanced) lists hackernews');
    await st.$eval('[data-panel="plugins"]', (p) => p.scrollIntoView());
    await shot(st, 'settings-plugins');
    const basics = await st.evaluate(() => Object.fromEntries(['pin', 'tokens', 'paired', 'discovery', 'health', 'backups', 'logs']
      .map((p) => [p, !document.querySelector(`[data-panel="${p}"]`).closest('details')])));
    check(JSON.stringify(basics) === JSON.stringify({ pin: true, tokens: false, paired: true, discovery: false, health: true, backups: true, logs: false }),
      `common tasks are basic, the rest Advanced (${JSON.stringify(basics)})`);
    check(/deckwall \d/.test(await st.textContent('[data-panel="health"]')), 'System shows the server version and health');
    await goSection(st, 'photos');
    // Photos has basic settings now (photos.fit / photos.letterbox): shown outside the
    // Advanced fold, which stays shut. (No group is all-advanced any more.)
    const photos = await st.$eval('section[data-section="photos"]', (sec) => ({
      fold: sec.querySelector('details.advanced').open,
      basic: [...sec.querySelectorAll('select')].filter((s) => !s.closest('details'))
        .map((s) => [...s.options].map((o) => o.value).join('|')),
    }));
    check(!photos.fold && photos.basic.includes('cover|contain') && photos.basic.includes('black|transparent|blur'),
      `Photos shows the fit and letterbox selects as basic settings, Advanced folded (${JSON.stringify(photos)})`);
    await shot(st, 'settings-photos');
    await goSection(st, 'security');
    await shot(st, 'settings-security');

    // Unsaved typing survives switching sections (no re-render of a dirty section).
    await goSection(st, 'gestures');
    await st.evaluate(() => { location.hash = '#cards/weather'; });
    await ready(st, 'cards');
    await st.waitForSelector('[data-panel="cards"] [data-id="weather"].active');
    await st.fill('[data-panel="cards"] .field[data-path="title"] input', 'unsaved title');
    await goSection(st, 'gestures');
    await st.click('nav.rail a[href="#cards"]');
    await ready(st, 'cards');
    check((await st.inputValue('[data-panel="cards"] .field[data-path="title"] input')) === 'unsaved title', 'unsaved typing in a section survives leaving and coming back');

    // Narrow: portrait tablet and phone get a top tab bar instead of the rail.
    for (const [name, viewport] of [['portrait', { width: 800, height: 1280 }], ['phone', { width: 390, height: 844 }]]) {
      const np = await newPage(viewport);
      await np.goto(base + '/settings#gestures');
      await ready(np, 'gestures');
      const geo = await np.evaluate(() => {
        const [a, b] = [...document.querySelectorAll('nav.rail a')].map((x) => x.getBoundingClientRect());
        const sec = document.querySelector('section[data-section="gestures"]').getBoundingClientRect();
        const railBox = document.querySelector('nav.rail').getBoundingClientRect();
        const act = document.querySelector('nav.rail a.active').getBoundingClientRect();
        return { row: b.left > a.left && Math.abs(b.top - a.top) < 2, above: railBox.bottom <= sec.top + 1, scroll: document.documentElement.scrollWidth - innerWidth,
          activeInView: act.left >= railBox.left - 1 && act.right <= railBox.right + 1 };
      });
      check(geo.row && geo.above && geo.scroll <= 0 && geo.activeInView, `${name}: the rail is a top tab bar with the active tab in view, no sideways page scroll (${JSON.stringify(geo)})`);
      await shot(np, `settings-${name}`);
      await np.context().close();
    }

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
    // A settings page opened before the PIN existed, for the PATCH-after-401 check below.
    const pp = await newPage({ width: 1280, height: 800 });
    await pp.goto(base + '/settings#gestures');
    await ready(pp, 'gestures');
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
    await goSection(st, 'system');
    await openFold(st, 'system');
    await st.waitForSelector('[data-panel="settings"] textarea.json');
    // The editor still holds the invalid text from the 422 step (unsaved typing is kept).
    await st.fill('[data-panel="settings"] textarea.json', JSON.stringify(raw, null, 2));
    await st.click('[data-panel="settings"] button.save');
    await st.waitForSelector('form.login input[type=password]');
    await st.fill('form.login input[type=password]', PIN);
    await st.click('form.login button');
    const saved = await waitFor('settings saved flash', async () => /settings saved/.test(await st.textContent('.flash')), 10000).catch(() => false);
    check(saved, 'a settings save that hit 401 re-reads the settings after login and retries');

    // A basic control's PATCH after a 401: log in, then the same save is retried.
    await pp.fill(lp, '800');
    await pp.press(lp, 'Tab');
    await pp.waitForSelector('form.login input[type=password]');
    await pp.fill('form.login input[type=password]', PIN);
    await pp.click('form.login button');
    const patched = await waitFor('longPressMs 800 after login', async () => (await api('GET', '/api/config/settings')).body.raw.longPressMs === 800, 10000).catch(() => false);
    check(patched && !(await pp.$eval('main', (m) => m.hidden)), 'a basic setting save that hit 401 shows the login box, then retries the PATCH');
    expected.pop();
    const lg = await newPage({ width: 1280, height: 800 });
    await lg.goto(base + '/settings');
    await lg.waitForSelector('form.login input[type=password]');
    const hiddenMain = await lg.$eval('main', (m) => m.hidden);
    check(hiddenMain, 'with a PIN set, settings shows only the login box');
    await shot(lg, 'settings-login');
    await lg.fill('form.login input[type=password]', PIN);
    await lg.click('form.login button');
    await ready(lg, 'appearance');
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
