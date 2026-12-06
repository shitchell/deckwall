#!/usr/bin/env node
// The counters view end to end.
//
//   node tests/e2e/counters.mjs
//
// Serves a throwaway data dir: one `static` source of counts (including 123456789012) and
// four counters cards on an 8×4 landscape / 4×8 portrait grid: `narrow` (1 grid column),
// `unread` (the m365 Unread card at 2 columns), `wide` (5 columns, labels, abbreviation,
// a zero, text, an unknown icon, a missing value) and `huge` (the big count unabbreviated).
// On each Chromium build (newest, plus Chromium 106 when present), in landscape (1280×800)
// and portrait (800×1280):
//   1. narrow has one column of tiles, stacked; wide has several (they wrap with the card)
//      and fills the width; unread puts its two side by side;
//   2. in every card the tiles are equal in size and inside the card body;
//   3. no count overflows its tile (scrollWidth <= clientWidth on the count and the tile);
//   4. the expected texts: 1k / 123B abbreviated, the full number unabbreviated, a dash;
//   5. the K88's real Unread placement (601×961 at DPR 1.33): tiles side by side, fitting
//      (portrait; the landscape placement has no body height left, so only a screenshot);
//   6. no console errors.
// Card screenshots: counters-<card>-<orientation>-<build>.png in $COUNTERS_SHOTS (default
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
const SHOTS = process.env.COUNTERS_SHOTS || OUT; // where the counters-*.png card shots go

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

const SRC = { id: 'counts', kind: 'static', value: { teams: { count: 4 }, mail: { count: 1048 }, big: 123456789012, none: 0 } };
const UNREAD = [
  { icon: 'chat', value: '{{data.teams.count}}', label: 'Teams' },
  { icon: 'mail', value: '{{data.mail.count}}', label: 'Outlook' },
];
const counters = (id, title, options) => ({ id, source: 'counts', view: 'counters', title, options });
const CARDS = [
  // a narrow card: one column, the tiles stacked
  counters('narrow', 'Narrow', { items: UNREAD }),
  // the Unread card at a 1×1 size of a 4-column grid
  counters('unread', 'Unread', { items: UNREAD }),
  // a wide card: several columns; abbreviation, zero (dimmed), text, an unknown icon, labels
  counters('wide', 'Wide', {
    labels: true,
    items: [
      ...UNREAD,
      { icon: 'build', value: '{{data.big}}', label: 'Builds' },
      { icon: 'bell', value: '{{data.none}}', label: 'Alerts' },
      { icon: 'PRs', value: 'busy', label: 'Pull requests' },
      { icon: 'star', value: '{{data.nope}}', label: 'Stars' },
    ],
  }),
  // an egregious count, unabbreviated, beside two small ones
  counters('huge', 'Huge', {
    abbreviate: false,
    items: [{ icon: 'ticket', value: '{{data.big}}', label: 'Tickets' }, ...UNREAD],
  }),
];

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counters-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'main' });
  c('sources/counts.json', SRC);
  for (const card of CARDS) c(`cards/${card.id}.json`, card);
  // The K88's work dashboard (2026-12-06): Unread at 2/8 × 4/32 (portrait) and 3/20 × 1/12
  // (landscape), at the tablet's CSS viewport (601×961, DPR 1.33). The card is short, so
  // its tiles go side by side (the 75cqh cap on the tile width) rather than stacking.
  c('cards/k88.json', counters('k88', 'Unread', { items: UNREAD }));
  c('dashboards/k88.json', {
    id: 'k88',
    cards: ['k88'],
    layouts: {
      portrait: { grid: [8, 32], place: { k88: [0, 8, 2, 4] } },
      landscape: { grid: [20, 12], place: { k88: [0, 0, 3, 1] } },
    },
  });
  c('dashboards/main.json', {
    id: 'main',
    cards: CARDS.map((x) => x.id),
    layouts: {
      landscape: { grid: [8, 4], place: { narrow: [0, 0, 1, 2], unread: [1, 0, 2, 1], wide: [3, 0, 5, 1], huge: [1, 1, 3, 2] } },
      portrait: { grid: [4, 8], place: { narrow: [0, 0, 1, 2], unread: [1, 0, 1, 1], wide: [0, 2, 4, 2], huge: [1, 1, 2, 1] } },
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


/** Geometry of every counters card on the page. */
const probe = (page) => page.evaluate(() => {
  const out = {};
  for (const card of document.querySelectorAll('#grid > [data-card]')) {
    const body = card.querySelector('.card-body');
    const b = body.getBoundingClientRect();
    out[card.dataset.card] = {
      body: { w: Math.round(b.width), h: Math.round(b.height) },
      tiles: [...card.querySelectorAll('.counter')].map((t) => {
        const r = t.getBoundingClientRect();
        const v = t.querySelector('.counter-value');
        return {
          key: t.getAttribute('data-key'),
          text: v.textContent,
          title: t.getAttribute('title'),
          x: Math.round(r.left - b.left), y: Math.round(r.top - b.top),
          w: Math.round(r.width), h: Math.round(r.height),
          inside: r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5,
          valueFits: v.scrollWidth <= v.clientWidth,
          tileFits: t.scrollWidth <= t.clientWidth,
          fontPx: parseFloat(getComputedStyle(v).fontSize),
        };
      }),
    };
  }
  return out;
});

const columns = (tiles) => new Set(tiles.map((t) => t.x)).size;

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
      const errors = [];
      for (const [orient, viewport] of [['landscape', { width: 1280, height: 800 }], ['portrait', { width: 800, height: 1280 }]]) {
        const ctx = await browser.newContext({ viewport });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/`);
        await waitFor('four counters cards with tiles', async () => {
          const q = await probe(page);
          return ['narrow', 'unread', 'wide', 'huge'].every((id) => q[id]?.tiles.length) && q;
        });
        await sleep(300); // fonts and layout settle
        const g = await probe(page);
        const tag = `${orient} ${name}`;

        // 1. wrapping
        const n = g.narrow.tiles;
        check(columns(g.unread.tiles) === 2, `${tag}: unread (${g.unread.body.w}×${g.unread.body.h}) puts both tiles side by side`);
        check(columns(n) === 1 && n[1].y > n[0].y, `${tag}: narrow (${g.narrow.body.w}px) has 1 column, tiles stacked (${JSON.stringify(n.map((t) => [t.x, t.y]))})`);
        check(columns(g.wide.tiles) >= 3, `${tag}: wide (${g.wide.body.w}px) wraps into ${columns(g.wide.tiles)} columns (>= 3)`);
        // auto-fit: a row that isn't full still spans the card (no empty tracks at the end)
        const lastRight = Math.max(...g.wide.tiles.map((t) => t.x + t.w));
        check(g.wide.body.w - lastRight <= 2, `${tag}: wide tiles fill the card's width (${lastRight} of ${g.wide.body.w}px)`);

        for (const [id, c] of Object.entries(g)) {
          // 2. equal tiles, inside the body
          const ws = new Set(c.tiles.map((t) => t.w));
          const hs = new Set(c.tiles.map((t) => t.h));
          const spread = (s) => Math.max(...s) - Math.min(...s);
          check(spread(ws) <= 1 && spread(hs) <= 1, `${tag}: ${id} tiles are equal (${[...ws]}×${[...hs]})`);
          check(c.tiles.every((t) => t.inside), `${tag}: ${id} tiles sit inside the card body`);
          // 3. no overflow
          const bad = c.tiles.filter((t) => !t.valueFits || !t.tileFits);
          check(!bad.length, `${tag}: ${id} counts fit their tiles${bad.length ? ` (overflow: ${JSON.stringify(bad)})` : ''}`);
        }

        // 4. texts
        const text = (id, key) => g[id].tiles.find((t) => t.key === key);
        check(text('unread', 'Outlook').text === '1k' && text('unread', 'Outlook').title === 'Outlook: 1,048', `${tag}: 1048 shows as 1k, tooltip "Outlook: 1,048"`);
        check(text('wide', 'Builds').text === '123B', `${tag}: 123456789012 abbreviates to 123B`);
        check(text('wide', 'Stars').text === '–', `${tag}: a missing value shows a dash`);
        const huge = text('huge', 'Tickets');
        check(huge.text === '123456789012' && huge.fontPx < text('huge', 'Teams').fontPx, `${tag}: the unabbreviated big count is shown whole, in a smaller font (${huge.fontPx}px vs ${text('huge', 'Teams').fontPx}px)`);

        await page.screenshot({ path: path.join(OUT, `counters-${orient}-${name}.png`) });
        for (const id of ['narrow', 'unread', 'wide', 'huge']) {
          await page.locator(`#grid > [data-card="${id}"]`).screenshot({ path: path.join(SHOTS, `counters-${id}-${orient}-${name}.png`) });
        }
        console.log(`  sizes (${tag}): ${Object.entries(g).map(([id, c]) => `${id} ${c.body.w}×${c.body.h} cols=${columns(c.tiles)}`).join(', ')}`);
        await ctx.close();
      }
      // The K88's own sizes: screenshots to look at, and the portrait fit.
      await fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dashboard: 'k88' }) });
      for (const [orient, viewport] of [['portrait', { width: 601, height: 961 }], ['landscape', { width: 961, height: 601 }]]) {
        const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1.33125 });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/`);
        await waitFor('the k88 cards', async () => (await probe(page)).k88?.tiles.length === 2);
        await sleep(300);
        const g = await probe(page);
        for (const id of ['k88']) {
          const c = g[id];
          console.log(`  k88 ${orient} ${id}: body ${c.body.w}×${c.body.h}, cols=${columns(c.tiles)}, tiles ${c.tiles[0].w}×${c.tiles[0].h}, font ${c.tiles.map((t) => t.fontPx.toFixed(1))}px`);
          if (orient === 'portrait') {
            check(c.tiles.every((t) => t.inside && t.valueFits && t.tileFits), `k88 portrait ${name}: ${id} tiles fit inside the card`);
          }
          await page.locator(`#grid > [data-card="${id}"]`).screenshot({ path: path.join(SHOTS, `counters-${id}-${orient}-${name}.png`) });
        }
        if (orient === 'portrait') check(columns(g.k88.tiles) === 2, `k88 portrait ${name}: the short card puts both tiles in one row`);
        await ctx.close();
      }
      await fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dashboard: 'main' }) });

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
