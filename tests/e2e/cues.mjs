#!/usr/bin/env node
// Update cues end to end (plan 2026-12-06-claude-status-and-cues, Task C8).
//
//   node tests/e2e/cues.mjs
//
// Serves a throwaway data dir: a `static` source `feed` (rows with ids) shown by a table
// card with cues {on: added, sound: ping, highlight: {style: tint, for: 3s}} on `main`,
// and a dashboard `other` without it. AudioContext is stubbed (page.addInitScript) so each
// oscillator start is recorded; document.visibilityState is made overridable so the screen
// can be "turned off". On each Chromium build (newest, plus Chromium 106 when present):
//   1. load: no sound, no .cue-tint (no cue on the first value);
//   2. PUT the source with one more row: .cue-tint on that row's [data-key] and one sound
//      (ping = one oscillator start); the highlight goes after its 3 s;
//   3. switch to `other`, PUT again (sound plays off-screen, nothing highlighted there),
//      switch back: the held highlight appears on the new row;
//   4. screen off (visibilityState hidden + visibilitychange), PUT: sound, no highlight;
//      screen on: the held highlight appears;
//   5. reload: no cue;
//   6. view-level sort (spec/sort.md): dashboard `sorted` has a table sorted by `since` as
//      time, newest first, across UTC offsets; rows render newest first with data-item still
//      the source index, and tapping row 0 toasts that row's own item and expands it there;
//   7. no console errors.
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
const HL_MS = 3000; // the card's highlight `for`
const PLAY_MS = 4000; // a sound plays when the player's 1 s burst window closes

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

const row = (n) => ({ id: `r${n}`, name: `Row ${n}` });
const rows = (n) => Array.from({ length: n }, (_, i) => row(i + 1));
const FEED = (n) => ({ id: 'feed', kind: 'static', value: rows(n) });
const CARD = {
  id: 'feed', source: 'feed', view: 'table', title: 'Feed', size: 't',
  options: { columns: ['id', 'name'] },
  cues: { on: 'added', sound: 'ping', highlight: { style: 'tint', for: `${HL_MS / 1000}s` } },
};

// Source order is not time order, and the offsets differ, so a string sort would be wrong.
const SESSIONS = [
  { id: 's-old', name: 'Old', since: '2026-12-06T15:59:42-05:00' }, // 20:59:42Z
  { id: 's-new', name: 'Newest', since: '2026-12-06T22:31:08.308Z' },
  { id: 's-mid', name: 'Middle', since: '2026-12-07T02:30:00+05:00' }, // 21:30Z
];
const SORTED_CARD = {
  id: 'sorted', source: 'sessions', view: 'table', title: 'Sorted', size: 't',
  options: { columns: ['name', 'since'], sort: { by: 'since', desc: true, as: 'time' } },
  items: { detail: 'detail of {{item.name}}', on: [{ gesture: 'tap', do: [{ toast: 'tapped {{item.name}}' }, 'expand'] }] },
};

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cues-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  // cooldown 0: each step's sound plays, however close together the steps run.
  c('settings.json', { discovery: { enabled: false }, dashboard: 'main', cues: { cooldown: '0s' } });
  c('sources/feed.json', FEED(2));
  c('cards/feed.json', CARD);
  c('cards/note.json', { id: 'note', view: 'text', title: 'Note', options: { text: 'No cue card here.' } });
  c('dashboards/main.json', { id: 'main', cards: ['feed', 'note'] });
  c('dashboards/other.json', { id: 'other', cards: ['note'] });
  c('sources/sessions.json', { id: 'sessions', kind: 'static', value: SESSIONS });
  c('cards/sorted.json', SORTED_CARD);
  c('dashboards/sorted.json', { id: 'sorted', cards: ['sorted'] });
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

// In the page before any app code: a recording AudioContext, and an overridable
// document.visibilityState (window.__setVisible(bool) flips it and fires visibilitychange).
function pageStubs() {
  window.__cueStarts = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} });
  class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.destination = {};
    }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createOscillator() {
      const o = { type: 'sine', frequency: param(), connect() {}, stop() {} };
      o.start = () => window.__cueStarts.push({ at: Date.now(), freq: o.frequency, type: o.type });
      return o;
    }
    createGain() { return { gain: param(), connect() {} }; }
  }
  window.AudioContext = FakeAudioContext;
  window.webkitAudioContext = FakeAudioContext;
  let visible = true;
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => !visible });
  window.__setVisible = (v) => {
    visible = !!v;
    document.dispatchEvent(new Event('visibilitychange'));
  };
}

/** What the page shows: sounds so far, tinted elements, the feed card's row keys, the cards. */
const probe = (page) => page.evaluate(() => ({
  sounds: window.__cueStarts.length,
  tinted: [...document.querySelectorAll('#grid .cue-tint')].map((e) => e.getAttribute('data-key') || e.className),
  keys: [...document.querySelectorAll('#grid .card[data-card="feed"] [data-key]')].map((e) => e.getAttribute('data-key')),
  cards: [...document.querySelectorAll('#grid > [data-card]')].map((e) => e.dataset.card),
}));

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
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const putFeed = (n) => api('PUT', '/api/config/sources/feed', FEED(n));
  const showDashboard = (id) => api('POST', '/api/screen', { dashboard: id });

  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });

    for (const [name, exe] of builds()) {
      // Each build starts from the same state: two rows, on main.
      await putFeed(2);
      await showDashboard('main');

      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addInitScript(pageStubs);
      const errors = [];
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));

      const onMain = async (n) => waitFor(`main with ${n} feed rows`, async () => {
        const p = await probe(page);
        return p.cards.includes('feed') && p.keys.length === n && p;
      });

      // 1. Load: the first value is silent.
      await page.goto(`${base}/`);
      await onMain(2);
      await sleep(PLAY_MS / 2);
      let p = await probe(page);
      check(p.sounds === 0 && p.tinted.length === 0, `load: no sound, no highlight (${JSON.stringify(p)})`);

      // 2. A new row: tint on it, one ping; gone after `for`.
      await putFeed(3);
      p = await waitFor('the new row tinted', async () => {
        const q = await probe(page);
        return q.tinted.includes('r3') && q;
      }, 10000).catch((e) => ({ error: e.message }));
      check(!p.error && p.tinted.length === 1, `new row: .cue-tint on [data-key="r3"] only (${JSON.stringify(p)})`);
      await page.screenshot({ path: path.join(OUT, `cues-tint-${name}.png`) });
      const s2 = await waitFor('one sound', async () => (await probe(page)).sounds >= 1 && (await probe(page)).sounds, PLAY_MS)
        .catch(() => 0);
      await sleep(1200); // anything else would have played by now
      p = await probe(page);
      check(s2 === 1 && p.sounds === 1, `new row: one sound (one oscillator start; ${p.sounds})`);
      const gone = await waitFor('the highlight to end', async () => (await probe(page)).tinted.length === 0, HL_MS + 3000)
        .then(() => true, () => false);
      check(gone, `the highlight ends after its ${HL_MS / 1000}s`);

      // 3. Off-screen (another dashboard): the sound plays, the highlight is held.
      await showDashboard('other');
      await waitFor('dashboard other', async () => !(await probe(page)).cards.includes('feed'));
      let before = (await probe(page)).sounds;
      await putFeed(4);
      const s3 = await waitFor('the off-screen sound', async () => (await probe(page)).sounds > before && (await probe(page)).sounds, PLAY_MS)
        .catch(() => before);
      p = await probe(page);
      check(s3 === before + 1 && p.tinted.length === 0, `off-screen: sound plays, nothing highlighted on other (${JSON.stringify(p)})`);
      await sleep(HL_MS + 500); // longer than `for`: a held highlight runs its full time on return
      await showDashboard('main');
      await onMain(4);
      p = await waitFor('the held highlight', async () => {
        const q = await probe(page);
        return q.tinted.includes('r4') && q;
      }, 5000).catch((e) => ({ error: e.message }));
      check(!p.error && p.tinted.length === 1, `back on main: the held highlight shows on r4 (${JSON.stringify(p)})`);
      await waitFor('the held highlight to end', async () => (await probe(page)).tinted.length === 0, HL_MS + 3000).catch(() => {});

      // 4. Screen off counts as not looking: the sound plays, the highlight waits for it on.
      await page.evaluate(() => window.__setVisible(false));
      before = (await probe(page)).sounds;
      await putFeed(5);
      await waitFor('the value while hidden', async () => (await api('GET', '/api/values')).feed?.value?.length === 5);
      const s4 = await waitFor('the screen-off sound', async () => (await probe(page)).sounds > before && (await probe(page)).sounds, PLAY_MS)
        .catch(() => before);
      p = await probe(page);
      check(s4 === before + 1 && p.tinted.length === 0, `screen off: sound plays, no highlight yet (${JSON.stringify(p)})`);
      await page.evaluate(() => window.__setVisible(true));
      p = await waitFor('the highlight after screen on', async () => {
        const q = await probe(page);
        return q.tinted.includes('r5') && q;
      }, 5000).catch((e) => ({ error: e.message }));
      check(!p.error && p.tinted.length === 1, `screen on: the held highlight shows on r5 (${JSON.stringify(p)})`);

      // 5. Reload: no cue (the new page's first value is a baseline).
      await page.reload();
      await onMain(5);
      await sleep(PLAY_MS / 2);
      p = await probe(page);
      check(p.sounds === 0 && p.tinted.length === 0, `reload: no sound, no highlight (${JSON.stringify(p)})`);

      // 6. View-level sort: newest first; a tap on row 0 acts on that row's own item.
      await showDashboard('sorted');
      const sortedRows = () => page.evaluate(() => [...document.querySelectorAll('#grid .card[data-card="sorted"] tbody tr')]
        .map((tr) => [tr.getAttribute('data-item'), tr.getAttribute('data-key'), tr.className, tr.textContent.trim()]));
      const order = await waitFor('the sorted table', async () => {
        const r = await sortedRows();
        return r.length === 3 && r;
      }).catch((e) => ({ error: e.message }));
      check(!order.error && JSON.stringify(order.map((r) => r.slice(0, 2)))
        === JSON.stringify([['1', 's-new'], ['2', 's-mid'], ['0', 's-old']]),
      `sorted table: newest first across offsets, data-item = source index (${JSON.stringify(order)})`);
      await page.click('#grid .card[data-card="sorted"] tbody tr:first-child'); // visual row 0
      const tapped = await waitFor('the tap toast and detail', async () => {
        const t = await page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');
        const r = await sortedRows();
        return t.includes('tapped') && r.length === 4 && { toast: t, rows: r };
      }, 5000).catch((e) => ({ error: e.message }));
      check(!tapped.error && tapped.toast.includes('tapped Newest') && !tapped.toast.includes('tapped Old'),
        `tap on sorted row 0: the toast names its own item (${JSON.stringify(tapped)})`);
      check(!tapped.error && tapped.rows[1][2].includes('row-detail') && tapped.rows[1][1] === 's-new'
        && tapped.rows[1][3] === 'detail of Newest',
      `tap on sorted row 0: its detail opens right under it (${JSON.stringify(tapped.rows || tapped)})`);
      await showDashboard('main');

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
