#!/usr/bin/env node
// The overflow fade end to end: a scroller with more content below its bottom edge gets
// `fade-bottom` (a 2-stop -webkit-mask-image), which goes once it is scrolled to the end.
//
//   node tests/e2e/overflow-fade.mjs
//
// Serves a throwaway data dir with four cards on a 4x4 grid (one cell each): `long` (a
// text card with 40 lines from a static source), `short` (one word), `logs` (a logtail of
// the same 40 lines; its <pre> scrolls itself and sticks to the bottom) and `zero` (long,
// with style --fade-size: 0). On each Chromium build (newest, plus Chromium 106 when
// present), at the K88's portrait CSS viewport (601x961, DPR 1.33) and at 1280x800:
//   1. long: the .card-body has fade-bottom and a gradient -webkit-mask-image;
//   2. scrolled to the end: no fade (and no mask); scrolled back up: the fade returns;
//   3. short never has it;
//   4. logs: its <pre> starts at the bottom (no fade); scrolled up, it fades;
//   5. zero: overflowing, but its computed -webkit-mask-image is none;
//   6. after a PUT of the long card's source with short content, its fade goes;
//      (the source is restored before the next viewport);
//   7. no console errors.
// Card screenshots: fade-long-<size>-<build>.png in $FADE_SHOTS (default tests/e2e/out).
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
const SHOTS = process.env.FADE_SHOTS || OUT; // where the fade-*.png card shots go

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

const LONG = Array.from({ length: 40 }, (_, i) => `line ${i + 1}: some text that makes the card scroll`).join('\n');
const SOURCES = [
  { id: 'longsrc', kind: 'static', value: LONG },
  { id: 'shortsrc', kind: 'static', value: 'short' },
  { id: 'logsrc', kind: 'static', value: LONG },
];
const CARDS = [
  { id: 'long', source: 'longsrc', view: 'text', title: 'Long' },
  { id: 'short', source: 'shortsrc', view: 'text', title: 'Short' },
  { id: 'logs', source: 'logsrc', view: 'logtail', title: 'Logs' },
  // --fade-size: 0 turns the fade off (the mask's calc is invalid, so no mask at all)
  { id: 'zero', source: 'logsrc', view: 'text', title: 'Zero', style: { '--fade-size': '0' } },
];
const PLACE = { long: [0, 0, 1, 1], short: [1, 0, 1, 1], logs: [2, 0, 1, 1], zero: [3, 0, 1, 1] };

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overflow-fade-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'work' });
  for (const s of SOURCES) c(`sources/${s.id}.json`, s);
  for (const card of CARDS) c(`cards/${card.id}.json`, card);
  c('dashboards/work.json', {
    id: 'work',
    cards: CARDS.map((x) => x.id),
    layouts: { portrait: { grid: [4, 4], place: PLACE }, landscape: { grid: [4, 4], place: PLACE } },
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

/** The fade state of a card's scroller (its .card-body, or a selector inside it). */
const probe = (page, id, inner = null) => page.evaluate(([id, inner]) => {
  const card = document.querySelector(`#grid > [data-card="${id}"]`);
  if (!card) return null;
  const body = card.querySelector('.card-body');
  const el = inner ? body.querySelector(inner) : body;
  if (!el) return null;
  const cs = getComputedStyle(el);
  return {
    fade: el.classList.contains('fade-bottom'),
    mask: cs.getPropertyValue('-webkit-mask-image') || cs.webkitMaskImage || '',
    more: el.scrollHeight - el.clientHeight - el.scrollTop,
    text: body.textContent.slice(0, 20),
  };
}, [id, inner]);

const scrollTo = (page, id, where, inner = null) => page.evaluate(([id, where, inner]) => {
  const body = document.querySelector(`#grid > [data-card="${id}"] .card-body`);
  const el = inner ? body.querySelector(inner) : body;
  el.scrollTop = where === 'end' ? el.scrollHeight : where;
}, [id, where, inner]);

const screen = (base, body) => fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const putSource = (base, src) => fetch(`${base}/api/config/sources/${src.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(src) });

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
        ['landscape', { width: 1280, height: 800 }, 1],
      ];
      for (const [orient, viewport, dpr] of sizes) {
        const tag = `${orient} ${name}`;
        const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/`);
        await waitFor('the long card', async () => (await probe(page, 'long'))?.text.startsWith('line 1'));
        await page.addStyleTag({ content: '.chrome-toasts { display: none !important; }' });

        // 1. a long card fades
        let g = await waitFor('long fades', async () => { const q = await probe(page, 'long'); return q.fade && q; }).catch(() => null);
        g = g || await probe(page, 'long');
        check(g.more > 1 && g.fade, `${tag}: long card overflows (${Math.round(g.more)} px more) and has fade-bottom`);
        check(/gradient/.test(g.mask), `${tag}: its -webkit-mask-image is a gradient (${g.mask})`);
        await page.locator('#grid > [data-card="long"]').screenshot({ path: path.join(SHOTS, `fade-long-${orient}-${name}.png`) });

        // 2. scrolled to the end, and back
        await scrollTo(page, 'long', 'end');
        g = await waitFor('long unfaded at the end', async () => { const q = await probe(page, 'long'); return !q.fade && q; }).catch(() => null);
        check(!!g && g.more <= 1, `${tag}: scrolled to the end, the fade goes`);
        check(!!g && g.mask === 'none', `${tag}: and the mask with it (${g && g.mask})`);
        await scrollTo(page, 'long', 0);
        g = await waitFor('long fades again', async () => { const q = await probe(page, 'long'); return q.fade && q; }).catch(() => null);
        check(!!g, `${tag}: scrolled back up, the fade returns`);

        // 3. a short card never fades
        g = await probe(page, 'short');
        check(!g.fade && g.mask === 'none' && g.more <= 1, `${tag}: short card has no fade (${g.mask})`);

        // 4. logtail's own <pre>
        g = await probe(page, 'logs', '.view-logtail');
        check(!!g && g.more <= 1 && !g.fade, `${tag}: logtail starts at the bottom, no fade`);
        await scrollTo(page, 'logs', 0, '.view-logtail');
        g = await waitFor('logtail fades scrolled up', async () => { const q = await probe(page, 'logs', '.view-logtail'); return q.fade && q; }).catch(() => null);
        check(!!g && /gradient/.test(g.mask), `${tag}: logtail scrolled up fades`);
        g = await probe(page, 'logs');
        check(!g.fade, `${tag}: logtail's card body itself doesn't fade (its pre scrolls)`);

        // 5. --fade-size: 0
        g = await probe(page, 'zero');
        check(g.more > 1 && g.fade && g.mask === 'none', `${tag}: --fade-size: 0 means no mask, though fade-bottom is on (${g.mask})`);

        // 6. new data that fits: the fade goes
        await putSource(base, { id: 'longsrc', kind: 'static', value: 'now short' });
        g = await waitFor('long card short', async () => { const q = await probe(page, 'long'); return q.text.startsWith('now short') && !q.fade && q; }).catch(() => null);
        check(!!g, `${tag}: after the source turns short, the fade goes`);
        await putSource(base, SOURCES[0]);
        g = await waitFor('long card long again', async () => { const q = await probe(page, 'long'); return q.text.startsWith('line 1') && q.fade && q; }).catch(() => null);
        check(!!g, `${tag}: long again, the fade is back`);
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
