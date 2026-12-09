#!/usr/bin/env node
// Droppable table columns (`drop`), end to end.
//
//   node tests/e2e/table-drop.mjs
//
// Serves a throwaway data dir with one `static` source of session-like rows and a card
// whose compact table matches a session-status card: status, name (strong, ellipsis),
// host ({drop: true}), an icon column and updated (`ago`, nowrap), with a header row.
// Its `focused` overlay has its own full column list (Name, Project, Host, Updated), with
// no drop. The card spans half the grid's width, so the viewport width sets its width.
// On each Chromium build (newest, plus Chromium 106 when present):
//   1. narrow (820 px wide): the host column is gone: no Host header, no host cells
//      shown, no leftover width (the name column spans to the next column); the names
//      are not cut short; nothing overflows the card body; forcing the host cells back
//      would cut a name (so the drop was needed);
//   2. wide (1400 px): the host column is back (header and every cell), names not cut;
//   3. resizing the viewport narrow -> wide -> narrow -> wide flips it each time;
//   4. a data update (a new static value) keeps the decision right at either width;
//   5. focusing the card shows the overlay's Host column even when narrow;
//   6. no console errors (ResizeObserver loop errors included).
// Card screenshots: drop-<narrow|wide>-<build>.png in $TABLE_SHOTS (default
// tests/e2e/out). Env: CHROMIUM_PATH (only that build), SHOT_TAG, PLAYWRIGHT_CORE, PY.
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
const SHOTS = process.env.TABLE_SHOTS || OUT;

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

// Viewport widths: the card spans half of it. At NARROW the name + host don't both fit
// (the name would be cut), but the name alone does; at WIDE everything fits.
const NARROW = 820;
const WIDE = 1400;
const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
const rowsOf = (extra = []) => [
  { status: 'running', name: 'fix flaky tests', host: 'build-server-north', via: 'tmux', updated: ago(3) },
  { status: 'waiting', name: 'docs pass', host: 'laptop-upstairs', via: 'rc', updated: ago(42) },
  ...extra,
];
const src = (rows) => ({ id: 'sessions', kind: 'static', value: { items: rows } });
const COMPACT = {
  header: true,
  columns: [
    { key: 'status', type: 'status', label: '' },
    { key: 'name', label: 'Name', strong: true, ellipsis: true },
    { key: 'host', label: 'Host', drop: true },
    { key: 'via', type: 'icon', label: '', icons: { tmux: 'circle', rc: 'video' }, fallback: 'circle' },
    { key: 'updated', label: 'Updated', type: 'ago', nowrap: true },
  ],
};
const FULL = {
  header: true,
  columns: [
    { key: 'name', label: 'Name' },
    { key: 'project', label: 'Project' },
    { key: 'host', label: 'Host' },
    { key: 'updated', label: 'Updated', type: 'ago' },
  ],
};
const CARD = { id: 'sessions', source: 'sessions', view: 'table', title: 'Sessions', options: COMPACT, focused: { options: FULL } };

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'table-drop-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'work' });
  c('sources/sessions.json', src(rowsOf()));
  c('cards/sessions.json', CARD);
  const place = { grid: [8, 8], place: { sessions: [0, 0, 4, 4] } };
  c('dashboards/work.json', { id: 'work', cards: ['sessions'], layouts: { portrait: place, landscape: place } });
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

/** What the card's table shows: visible headers, visible host cells, cut names, overflow. */
const probe = (page) => page.evaluate(() => {
  const card = document.querySelector('#grid > [data-card="sessions"]');
  if (!card) return null;
  const body = card.querySelector('.card-body');
  const table = body.querySelector('table');
  if (!table) return null;
  const shown = (e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
  const rows = [...table.querySelectorAll('tbody tr')];
  const hosts = [...table.querySelectorAll('td[data-col="host"]')];
  const names = [...table.querySelectorAll('td[data-col="name"]')];
  const vias = [...table.querySelectorAll('td[data-col="via"]')];
  return {
    focused: card.classList.contains('focused'),
    ths: [...table.querySelectorAll('th')].filter(shown).map((t) => t.textContent),
    rows: rows.length,
    hostShown: hosts.filter(shown).length,
    hostCells: hosts.length,
    namesCut: names.filter((td) => td.scrollWidth > td.clientWidth).length,
    // no leftover width: the name cell ends where the next shown cell begins
    gap: names.length && vias.length ? Math.round(vias[0].getBoundingClientRect().left - names[0].getBoundingClientRect().right) : null,
    hostLeft: hosts.length && shown(hosts[0]) ? Math.round(hosts[0].getBoundingClientRect().left) : null,
    overflow: body.scrollWidth > body.clientWidth,
    cardW: Math.round(card.getBoundingClientRect().width),
  };
});

const screen = (base, body) => fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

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
  const setRows = async (rows) => {
    const r = await fetch(`${base}/api/config/sources/sessions`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(src(rows)) });
    if (!r.ok) throw new Error(`PUT source: ${r.status}`);
  };
  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    await screen(base, { dashboard: 'work' });

    for (const [name, exe] of builds()) {
      await setRows(rowsOf());
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const errors = [];
      const ctx = await browser.newContext({ viewport: { width: NARROW, height: 700 }, deviceScaleFactor: 1.33125 });
      const page = await ctx.newPage();
      // ResizeObserver loop notices are window error events; collect them too.
      await page.addInitScript(() => {
        window.__errs = [];
        window.addEventListener('error', (e) => window.__errs.push(String(e.message || e)));
      });
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`${base}/`);
      await waitFor('the sessions table', async () => (await probe(page))?.rows === 2);
      await page.addStyleTag({ content: '.chrome-toasts { display: none !important; }' });
      await sleep(300);

      const narrow = async (label) => {
        await page.setViewportSize({ width: NARROW, height: 700 });
        const g = await waitFor(`${label}: host dropped`, async () => {
          const q = await probe(page);
          return q && q.hostShown === 0 && q;
        }, 5000).catch(() => null) || await probe(page);
        check(g.hostShown === 0 && g.hostCells === 2, `${name} ${label}: no host cells shown at card width ${g.cardW} (${g.hostShown}/${g.hostCells})`);
        check(!g.ths.includes('Host') && g.ths.includes('Name'), `${name} ${label}: no Host header (${g.ths})`);
        check(g.namesCut === 0, `${name} ${label}: names not cut short once host is gone (${g.namesCut} cut)`);
        check(g.gap !== null && g.gap <= 1, `${name} ${label}: no leftover width between name and the next column (gap ${g.gap})`);
        check(!g.overflow, `${name} ${label}: nothing overflows the card body`);
        // The drop was needed: with the host forced back, a name is cut (or it overflows).
        const forced = await page.evaluate(() => {
          const t = document.querySelector('#grid > [data-card="sessions"] table');
          const cells = [...t.querySelectorAll('.col-dropped')];
          cells.forEach((c) => c.classList.remove('col-dropped'));
          const cut = [...t.querySelectorAll('td[data-col="name"]')].some((td) => td.scrollWidth > td.clientWidth);
          const body = t.closest('.card-body');
          const over = body.scrollWidth > body.clientWidth;
          cells.forEach((c) => c.classList.add('col-dropped'));
          return cut || over;
        });
        check(forced, `${name} ${label}: with the host shown a name would be cut (the drop was needed)`);
        return g;
      };
      const wide = async (label) => {
        await page.setViewportSize({ width: WIDE, height: 800 });
        const g = await waitFor(`${label}: host shown`, async () => {
          const q = await probe(page);
          return q && q.hostShown === 2 && q;
        }, 5000).catch(() => null) || await probe(page);
        check(g.hostShown === 2, `${name} ${label}: every host cell shown at card width ${g.cardW} (${g.hostShown}/${g.hostCells})`);
        check(g.ths.includes('Host'), `${name} ${label}: the Host header is back (${g.ths})`);
        check(g.namesCut === 0, `${name} ${label}: names not cut short (${g.namesCut} cut)`);
        check(!g.overflow, `${name} ${label}: nothing overflows the card body`);
        return g;
      };
      const shot = (tag) => page.locator('#grid > [data-card="sessions"]').screenshot({ path: path.join(SHOTS, `drop-${tag}-${name}.png`) });

      // 1-2. narrow, then wide
      await narrow('narrow');
      await shot('narrow');
      await wide('wide');
      await shot('wide');
      // 3. back and forth
      await narrow('narrow again');
      await wide('wide again');

      // 4. a data update keeps the decision right (a row with a longer host)
      await setRows(rowsOf([{ status: 'ok', name: 'third', host: 'another-long-hostname', via: 'tmux', updated: ago(90) }]));
      await waitFor('the third row', async () => (await probe(page))?.rows === 3);
      let g = await probe(page);
      check(g.hostShown === 3 && !g.overflow, `${name} update wide: host still shown on every row (${g.hostShown}/3)`);
      await page.setViewportSize({ width: NARROW, height: 700 });
      g = await waitFor('host dropped after update', async () => {
        const q = await probe(page);
        return q && q.hostShown === 0 && q;
      }, 5000).catch(() => null) || await probe(page);
      check(g.hostShown === 0 && g.rows === 3 && !g.ths.includes('Host'), `${name} update narrow: host dropped on every row (${g.hostShown}/3)`);
      await setRows(rowsOf());
      await waitFor('two rows again', async () => (await probe(page))?.rows === 2);
      g = await probe(page);
      check(g.hostShown === 0 && g.namesCut === 0, `${name} update narrow: still dropped after a re-render`);

      // 5. the focused overlay has its own columns: Host shows, narrow or not
      await screen(base, { focus: 'sessions' });
      g = await waitFor('focused', async () => {
        const q = await probe(page);
        return q && q.focused && q.ths.includes('Project') && q;
      });
      check(JSON.stringify(g.ths) === JSON.stringify(['Name', 'Project', 'Host', 'Updated']), `${name} focused: the overlay's columns, Host included (${g.ths})`);
      await screen(base, { focus: null });
      g = await waitFor('unfocused', async () => {
        const q = await probe(page);
        return q && !q.focused && !q.ths.includes('Project') && q;
      });
      await sleep(300);
      g = await probe(page);
      check(g.hostShown === 0 && !g.ths.includes('Host'), `${name} unfocused narrow: host dropped again (${g.ths})`);

      // 6. errors
      const winErrs = await page.evaluate(() => window.__errs);
      const all = errors.concat(winErrs);
      check(all.length === 0, `${name}: no console or window errors${all.length ? `: ${all.join(' | ')}` : ''}`);
      await ctx.close();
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
