#!/usr/bin/env node
// The `clock` and `units` settings, end to end: flipped in /settings, every surface follows
// without a reload.
//
//   node tests/e2e/units.mjs
//
// Serves a throwaway data dir with four cards on one dashboard:
//   - `clk`: a `clock` view (showLocal, no `format`, so it follows `clock`);
//   - `tbl`: a `table` with a `time` column and a `temp` column (raw ISO time and °C);
//   - `htm`: an `html` card whose frame has `data-temp="52" data-from="F"` and `data-time="now"`;
//   - `own`: `tbl` again, with the card override `options.units: "imperial"`.
// The browser runs in UTC. On each Chromium build (newest, plus Chromium 106 when present):
//   1. defaults (24h, metric): `clk` HH:MM; `tbl` 22:13 and 11°; the frame's 11° and HH:MM;
//      `own` 52°;
//   2. in a second page, /settings → System: Clock 12-hour and Units Imperial through the
//      real registry selects (each saves on change);
//   3. back on the dashboard, with no reload (a marker on `window` survives): `clk`
//      h:MM AM/PM; `tbl` 10:13 PM and 52°; the frame 52° and h:MM AM/PM; `own` 52°;
//   4. Units back to Metric: `tbl` 11°, `own` still 52° (the override holds);
//   5. a screenshot per build (units-<build>.png in tests/e2e/out);
//   6. no console errors.
// Env: CHROMIUM_PATH (only that build), SHOT_TAG, PLAYWRIGHT_CORE, PY.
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
const COLUMNS = [{ key: 't', type: 'time' }, { key: 'temp', type: 'temp' }];
const PAGE = '<span id="x" data-temp="52" data-from="F"></span> <span id="n" data-time="now"></span>';
const CARDS = [
  { id: 'clk', view: 'clock', title: 'Clock', options: { showLocal: true } },
  { id: 'tbl', source: 'rows', view: 'table', title: 'Table', options: { columns: COLUMNS } },
  { id: 'htm', source: 'page', view: 'html', title: 'Html' },
  { id: 'own', source: 'rows', view: 'table', title: 'Own', options: { columns: COLUMNS, units: 'imperial' } },
];

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'units-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'main' });
  c('sources/rows.json', { id: 'rows', kind: 'static', value: [{ t: '2023-11-14T22:13:00Z', temp: 11.1 }] });
  c('sources/page.json', { id: 'page', kind: 'static', value: PAGE });
  for (const card of CARDS) c(`cards/${card.id}.json`, card);
  c('dashboards/main.json', {
    id: 'main',
    cards: CARDS.map((x) => x.id),
    layouts: { landscape: { grid: [12, 8], place: { clk: [0, 0, 6, 4], tbl: [6, 0, 6, 4], htm: [0, 4, 6, 4], own: [6, 4, 6, 4] } } },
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

/** What each surface shows now. */
const read = async (page) => {
  const out = await page.evaluate(() => {
    const card = (id) => document.querySelector(`#grid > [data-card="${id}"]`);
    const cells = (id) => [...(card(id)?.querySelectorAll('tbody td') || [])].map((td) => td.textContent.trim());
    return {
      clk: card('clk')?.querySelector('.clock-big')?.textContent.trim() ?? null,
      tbl: cells('tbl'),
      own: cells('own'),
      origin: performance.timeOrigin,
      marker: window.__unitsMarker ?? null,
    };
  });
  const frame = page.frames().find((f) => f !== page.mainFrame() && f.parentFrame() === page.mainFrame());
  let x = null;
  let n = null;
  if (frame) {
    [x, n] = await frame.evaluate(() => [document.getElementById('x')?.textContent ?? null, document.getElementById('n')?.textContent ?? null]).catch(() => [null, null]);
  }
  return { ...out, x, n };
};

const HHMM = /^\d{2}:\d{2}$/;
const H12 = /^\d{1,2}:\d{2} (AM|PM)$/;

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
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const stored = async () => (await api('GET', '/api/config/settings')).effective;
  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    await api('POST', '/api/screen', { dashboard: 'main' });

    for (const [name, exe] of builds()) {
      await api('PATCH', '/api/config/settings', { clock: null, units: null });
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'], env: { ...process.env, TZ: 'UTC' } });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const errors = [];
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC' });
      const watch = (p) => {
        p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        p.on('pageerror', (e) => errors.push(String(e)));
      };
      const page = await ctx.newPage();
      watch(page);
      await page.goto(`${base}/`);
      await page.addStyleTag({ content: '.chrome-toasts { display: none !important; }' });

      // 1. defaults
      let s = await waitFor('the defaults on every surface', async () => {
        const r = await read(page);
        return HHMM.test(r.clk || '') && r.tbl[0] === '22:13' && r.tbl[1] === '11°' && r.x === '11°'
          && HHMM.test(r.n || '') && r.own[1] === '52°' && r;
      }).catch(async (e) => { console.log(e.message); return read(page); });
      check(HHMM.test(s.clk || ''), `${name}: 24h clock card shows HH:MM (${s.clk})`);
      check(s.tbl[0] === '22:13' && s.tbl[1] === '11°', `${name}: table time and temp columns, 24h metric (${s.tbl})`);
      check(s.x === '11°' && HHMM.test(s.n || ''), `${name}: html data-temp 11° and data-time HH:MM (${s.x}, ${s.n})`);
      check(s.own[0] === '22:13' && s.own[1] === '52°', `${name}: the card override shows imperial (${s.own})`);
      const origin = s.origin;
      await page.evaluate(() => { window.__unitsMarker = 'same page'; });

      // 2. flip both in /settings → System, through the real selects
      const sp = await ctx.newPage();
      watch(sp);
      await sp.goto(`${base}/settings#system`);
      await sp.waitForSelector('section[data-section="system"][data-state="ready"]');
      const sel = (n) => `section[data-section="system"] .field[data-name="${n}"] select`;
      await sp.selectOption(sel('clock'), '12h');
      await waitFor('clock saved', async () => (await stored()).clock === '12h');
      await sp.selectOption(sel('units'), 'imperial');
      await waitFor('units saved', async () => (await stored()).units === 'imperial');
      const raw = await stored();
      check(raw.clock === '12h' && raw.units === 'imperial', `${name}: /settings saved clock 12h and units imperial`);

      // 3. the dashboard follows without a reload
      s = await waitFor('12h imperial on every surface', async () => {
        const r = await read(page);
        return H12.test(r.clk || '') && r.tbl[0] === '10:13 PM' && r.tbl[1] === '52°' && r.x === '52°'
          && H12.test(r.n || '') && r;
      }).catch(async (e) => { console.log(e.message); return read(page); });
      check(s.marker === 'same page' && s.origin === origin, `${name}: no reload (marker ${s.marker}, timeOrigin kept)`);
      check(H12.test(s.clk || ''), `${name}: clock card follows 12h (${s.clk})`);
      check(s.tbl[0] === '10:13 PM' && s.tbl[1] === '52°', `${name}: table follows 12h and imperial (${s.tbl})`);
      check(s.x === '52°' && H12.test(s.n || ''), `${name}: html frame follows (${s.x}, ${s.n})`);
      check(s.own[0] === '10:13 PM' && s.own[1] === '52°', `${name}: the override card follows the clock, keeps imperial (${s.own})`);

      // 4. units back to metric: the override holds
      await sp.selectOption(sel('units'), 'metric');
      await waitFor('metric saved', async () => (await stored()).units === 'metric');
      s = await waitFor('metric again', async () => {
        const r = await read(page);
        return r.tbl[1] === '11°' && r.x === '11°' && r;
      }).catch(async (e) => { console.log(e.message); return read(page); });
      check(s.tbl[1] === '11°' && s.x === '11°', `${name}: back to metric (${s.tbl}, ${s.x})`);
      check(s.own[1] === '52°', `${name}: the card override still imperial (${s.own})`);
      check(s.marker === 'same page' && s.origin === origin, `${name}: still no reload`);

      // 5. a screenshot
      await page.screenshot({ path: path.join(OUT, `units-${name}.png`) });

      // 6. no console errors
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
