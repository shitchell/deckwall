#!/usr/bin/env node
// Table options and the card `focused` overlay, end to end.
//
//   node tests/e2e/table-focus.mjs
//
// Serves a throwaway data dir: a `static` source of Jira-like rows ({items, total}, one
// with a very long summary, `updated` as ISO-8601 with a -05:00 offset and milliseconds,
// as the jira plugin returns it) and two cards on the K88's work-dashboard placement
// (portrait [4,12,4,13] of [8,32]; landscape [13,5,7,7] of [20,12]):
//   - `jira`: a compact table (header: false; an icon column for the status category,
//     the key strong, the summary with ellipsis) whose `focused` overlay shows the full
//     table (Status, Key, Summary, Updated as `ago`) and another title;
//   - `swap`: a `list` whose `focused` overlay switches the view to `table`.
// On each Chromium build (newest, plus Chromium 106 when present), at the K88's CSS
// viewport (601×961 / 961×601, DPR 1.33) and at 1280×800:
//   1. compact: no header row; every row is one line tall (the long one too); the long
//      summary cell is cut short (scrollWidth > clientWidth); nothing overflows the card
//      body; the icon cells hold the mapped icons; the key is bold;
//   2. focusing jira (POST /api/screen focus) shows the header, the four columns, the full
//      status text and a relative "Updated", and the overlay's title; unfocusing restores
//      the compact table and title;
//   3. focusing swap turns its list into a table; unfocusing restores the list;
//   4. no console errors.
// Card screenshots: jira-compact-<orientation>-<build>.png and jira-focused-<orientation>-
// <build>.png in $TABLE_SHOTS (default tests/e2e/out). Env: CHROMIUM_PATH (only that
// build), SHOT_TAG, PLAYWRIGHT_CORE, PY.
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
const SHOTS = process.env.TABLE_SHOTS || OUT; // where the jira-*.png card shots go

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

// ISO-8601 with milliseconds and a -05:00 offset, `h` hours ago (what the jira plugin returns).
function jiraTime(h) {
  const d = new Date(Date.now() - h * 3600 * 1000 - 5 * 3600 * 1000);
  return d.toISOString().replace('Z', '-05:00');
}

const ROWS = [
  { key: 'OPS-1234', title: 'Rotate the staging database credentials and update every consumer that still reads the old secret from the vault', status: 'In Review', category: 'indeterminate', category_name: 'In Progress', updated: jiraTime(3), url: 'https://example.invalid/browse/OPS-1234' },
  { key: 'OPS-77', title: 'Short one', status: 'To Do', category: 'new', category_name: 'To Do', updated: jiraTime(30), url: 'https://example.invalid/browse/OPS-77' },
  { key: 'WEB-9', title: 'Ship it', status: 'Done', category: 'done', category_name: 'Done', updated: jiraTime(0.5), url: 'https://example.invalid/browse/WEB-9' },
];
const SRC = { id: 'jira', kind: 'static', value: { items: ROWS, total: 3 } };
const COMPACT = {
  header: false,
  columns: [
    { key: 'category', type: 'icon', icons: { new: 'circle', indeterminate: 'circle-half', done: 'circle-check' }, colors: { new: 'var(--muted)', indeterminate: 'var(--accent)', done: 'var(--ok)' } },
    { key: 'key', strong: true },
    { key: 'title', ellipsis: true },
  ],
};
const FULL = {
  header: true,
  columns: [
    { key: 'status', label: 'Status' },
    { key: 'key', label: 'Key', strong: true, nowrap: true },
    { key: 'title', label: 'Summary' },
    { key: 'updated', label: 'Updated', type: 'ago' },
  ],
};
const CARDS = [
  {
    id: 'jira', source: 'jira', view: 'table', title: 'Jira', options: COMPACT,
    chips: [{ corner: 'tr', text: '{{data.total}}' }],
    focused: { title: 'Jira: all mine', options: FULL },
  },
  { id: 'swap', source: 'jira', view: 'list', title: 'Swap', options: { lead: '{{item.key}}' }, focused: { view: 'table', options: FULL } },
];

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'table-focus-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'work' });
  c('sources/jira.json', SRC);
  for (const card of CARDS) c(`cards/${card.id}.json`, card);
  c('dashboards/work.json', {
    id: 'work',
    cards: ['jira', 'swap'],
    layouts: {
      portrait: { grid: [8, 32], place: { jira: [4, 12, 4, 13], swap: [0, 12, 4, 13] } },
      landscape: { grid: [20, 12], place: { jira: [13, 5, 7, 7], swap: [0, 5, 7, 7] } },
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



/** The geometry and content of a card's table (or list). */
const probe = (page, id) => page.evaluate((id) => {
  const card = document.querySelector(`#grid > [data-card="${id}"]`);
  if (!card) return null;
  const body = card.querySelector('.card-body');
  const b = body.getBoundingClientRect();
  const table = body.querySelector('table');
  const rows = table ? [...table.querySelectorAll('tbody tr')] : [];
  return {
    focused: card.classList.contains('focused'),
    title: card.querySelector('.card-title').textContent,
    view: card.dataset.view,
    list: !!body.querySelector('ul, ol'),
    hasTable: !!table,
    ths: table ? [...table.querySelectorAll('th')].map((t) => t.textContent) : [],
    thead: !!(table && table.querySelector('thead')),
    body: { w: Math.round(b.width), cw: body.clientWidth, sw: body.scrollWidth },
    tableW: table ? Math.round(table.getBoundingClientRect().width) : 0,
    lineH: table && rows[0] ? parseFloat(getComputedStyle(rows[0].querySelector('td')).lineHeight) || parseFloat(getComputedStyle(rows[0].querySelector('td')).fontSize) * 1.3 : 0,
    rows: rows.map((r) => {
      const tds = [...r.querySelectorAll('td')];
      const ell = r.querySelector('td.cell-ellipsis');
      const strong = r.querySelector('td.cell-strong');
      return {
        h: Math.round(r.getBoundingClientRect().height),
        texts: tds.map((td) => td.textContent),
        icon: r.querySelector('td.cell-icon svg')?.getAttribute('data-icon') ?? null,
        iconLabel: r.querySelector('td.cell-icon .cell-icon-box')?.getAttribute('aria-label') ?? null,
        ellCut: ell ? ell.scrollWidth > ell.clientWidth : null,
        ellRight: ell ? Math.round(ell.getBoundingClientRect().right) : null,
        strongW: strong ? Number(getComputedStyle(strong).fontWeight) : null,
      };
    }),
    bodyRight: Math.round(b.right),
  };
}, id);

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
  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    await screen(base, { dashboard: 'work' });

    for (const [name, exe] of builds()) {
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const errors = [];
      const sizes = [
        ['k88-portrait', { width: 601, height: 961 }, 1.33125],
        ['k88-landscape', { width: 961, height: 601 }, 1.33125],
        ['landscape', { width: 1280, height: 800 }, 1],
      ];
      for (const [orient, viewport, dpr] of sizes) {
        const tag = `${orient} ${name}`;
        const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/`);
        await waitFor('the jira table', async () => (await probe(page, 'jira'))?.rows.length === 3);
        // The dashboard-switch toast may cover a card; it isn't what is being shot.
        await page.addStyleTag({ content: '.chrome-toasts { display: none !important; }' });
        await sleep(300);

        // 1. compact
        let g = await probe(page, 'jira');
        check(!g.thead && g.ths.length === 0, `${tag}: compact table has no header row`);
        const hs = g.rows.map((r) => r.h);
        check(Math.max(...hs) - Math.min(...hs) <= 1 && Math.max(...hs) < g.lineH * 2, `${tag}: every compact row is one line tall (${hs} px, line ${g.lineH.toFixed(1)} px)`);
        check(g.rows[0].ellCut === true, `${tag}: the long summary is cut short (scrollWidth > clientWidth)`);
        check(g.rows[1].ellCut === false, `${tag}: a short summary is not cut`);
        check(g.tableW <= g.body.cw + 1 && g.body.sw <= g.body.cw && g.rows.every((r) => r.ellRight <= g.bodyRight + 1), `${tag}: nothing overflows the card body (table ${g.tableW}, body ${g.body.cw}/${g.body.sw})`);
        check(JSON.stringify(g.rows.map((r) => r.icon)) === JSON.stringify(['circle-half', 'circle', 'circle-check']), `${tag}: status-category icons (${g.rows.map((r) => r.icon)})`);
        check(g.rows[0].iconLabel === 'indeterminate', `${tag}: the icon's label is the raw value`);
        check(g.rows.every((r) => r.strongW >= 600), `${tag}: the key is bold (${g.rows.map((r) => r.strongW)})`);
        check(g.title === 'Jira', `${tag}: compact title`);
        await page.locator('#grid > [data-card="jira"]').screenshot({ path: path.join(SHOTS, `jira-compact-${orient}-${name}.png`) });

        // 2. focused
        await screen(base, { focus: 'jira' });
        await waitFor('jira focused with a header', async () => {
          const q = await probe(page, 'jira');
          return q.focused && q.thead && q;
        });
        await sleep(500); // the focus zoom transition
        g = await probe(page, 'jira');
        check(JSON.stringify(g.ths) === JSON.stringify(['Status', 'Key', 'Summary', 'Updated']), `${tag}: focused shows the full header (${g.ths})`);
        check(g.rows[0].texts[0] === 'In Review' && g.rows[0].texts[2] === ROWS[0].title, `${tag}: focused shows the full status and summary`);
        check(g.rows.every((r) => /ago$|^now$/.test(r.texts[3])), `${tag}: focused shows Updated as relative time (${g.rows.map((r) => r.texts[3])})`);
        check(g.rows[0].texts[3] === '3h ago', `${tag}: the -05:00 timestamp reads as 3h ago (${g.rows[0].texts[3]})`);
        check(g.title === 'Jira: all mine', `${tag}: focused title from the overlay (${g.title})`);
        await page.locator('#grid > [data-card="jira"]').screenshot({ path: path.join(SHOTS, `jira-focused-${orient}-${name}.png`) });
        await screen(base, { focus: null });
        await waitFor('jira compact again', async () => {
          const q = await probe(page, 'jira');
          return !q.focused && !q.thead && q.rows.length === 3 && q;
        });
        g = await probe(page, 'jira');
        check(g.title === 'Jira' && g.rows[0].icon === 'circle-half', `${tag}: unfocus restores the compact table and title`);

        // 3. a view switch
        let s = await probe(page, 'swap');
        check(s.view === 'list' && s.list && !s.hasTable, `${tag}: swap is a list unfocused`);
        await screen(base, { focus: 'swap' });
        s = await waitFor('swap focused as a table', async () => {
          const q = await probe(page, 'swap');
          return q.focused && q.hasTable && q;
        });
        check(s.view === 'table' && !s.list && s.rows.length === 3, `${tag}: focusing swap switches it to a table`);
        await screen(base, { focus: null });
        s = await waitFor('swap a list again', async () => {
          const q = await probe(page, 'swap');
          return !q.focused && q.list && q;
        });
        check(s.view === 'list' && !s.hasTable, `${tag}: unfocus restores the list`);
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
