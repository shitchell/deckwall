#!/usr/bin/env node
// Schema-driven source forms (graphical config, Phase 1), standalone.
//
//   node tests/e2e/settings-forms.mjs
//
// Serves a throwaway data dir with a local plugin (`echo`, with OPTIONS), a paired
// satellite that is offline, and a local HTTP stub for the http source. On each
// Chromium build (newest Playwright Chromium, plus Chromium 106 at
// ~/.cache/deckwall/c106 when present), in Data sources -> Advanced -> Sources:
//   1. a new `http` source is built with the form only (kind, URL, a header, every);
//   2. the JSON tab shows the same object; a JSON edit (pick) shows in the form; invalid
//      JSON blocks going back to the form;
//   3. Save, then GET via the API and a page reload: the source is intact;
//   4. Test shows the stub's value, picked;
//   5. switching kind to `plugin` + picking `echo` shows its OPTIONS as fields, and the
//      JSON tab matches; picking the offline satellite falls back to JSON options with a
//      note; screenshot -> out/settings-forms-desktop-<build>.png;
//   6. a source with unknown keys keeps them through a form edit and save;
//   7. saving an invalid source shows the server's error on the field;
//   8. the form at the K88's portrait width (601 px), screenshot ->
//      out/settings-forms-portrait-<build>.png; no console errors (run last);
//   9. switching to another source with unsaved edits asks in the page (Keep / Discard);
//  10. a rejected edit (bad JSON) blocks Save, naming the field, and the old value isn't
//      saved; a bare number in a duration saves as seconds;
//  11. after switching an http source with `node` to merge, the hidden-but-set `node` is
//      flagged, and the server's error for it shows at the top of the form;
//  12. a new static source's Value box starts empty, and saves.
// Env: CHROMIUM_PATH (only that build), PLAYWRIGHT_CORE, PY.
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

async function waitFor(what, fn, timeout = 15000, step = 100) {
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

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function writeJSON(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

const ECHO_PLUGIN = `
KIND = "echo"
OPTIONS = {
    "q": {"type": "string", "default": "all", "label": "Query"},
    "n": {"type": "number", "default": 5, "min": 1, "max": 50, "step": 1, "label": "Max items"},
    "loud": {"type": "bool", "default": False, "label": "Shout"},
    "what": {"type": "select", "default": "mail", "label": "What",
             "options": [{"value": "mail", "label": "Mail"}, {"value": "chat", "label": "Chat"}]},
    "deep": {"type": "string", "default": "", "label": "Deep setting", "level": "advanced"},
}


async def fetch(options, ctx):
    return dict(options)
`;

function makeData(deadPort) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-forms-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  // A paired satellite on a port nothing listens on: its plugin list can't be fetched.
  c('settings.json', { discovery: { enabled: false }, dashboard: 'main', nodes: { sat: { url: `http://127.0.0.1:${deadPort}` } } });
  c('sources/num.json', { id: 'num', kind: 'static', value: 42 });
  c('cards/num.json', { id: 'num', source: 'num', view: 'bignum', title: 'Answer' });
  c('dashboards/main.json', { id: 'main', cards: ['num'] });
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', 'echo.py'), ECHO_PLUGIN);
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

/** A local JSON stub for the http source (no network in tests). */
function startStub() {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ temp: 21.5, unit: 'C', headers: { accept: req.headers.accept || null } }));
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

// Selectors inside the sources editor.
const ED = '[data-panel="sources"] .editor';
const F = (p) => `${ED} .field[data-path="${p}"]`;
const FORM = `${ED} .form-pane`;
const TA = `${ED} .json-pane textarea`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const deadPort = await freePort();
  const dataDir = makeData(deadPort);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dataDir, port);
  const stub = await startStub();
  const stubUrl = `http://127.0.0.1:${stub.address().port}/now`;
  let browser = null;
  const cleanup = async () => {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server.child);
    stub.close();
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
    return r.status === 404 ? null : text ? JSON.parse(text) : null;
  };

  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    const schemas = await api('GET', '/api/schemas');
    check(schemas?.sources?.by === 'kind', 'GET /api/schemas serves the sources schema');

    for (const [name, exe] of builds()) {
      // Each build starts from the same state.
      for (const id of ['weather2', 'keep', 'hop', 'fresh']) await api('DELETE', `/api/config/sources/${id}`);
      await api('PUT', '/api/config/sources/keep', { id: 'keep', kind: 'static', value: 1, custom: { a: [1, 2] }, every: '5m' });
      await api('PUT', '/api/config/sources/hop', { id: 'hop', kind: 'http', request: { url: stubUrl }, node: 'sat' });

      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const errors = [];
      // A 422 (the invalid save) and a 502 (the offline satellite) are expected here.
      const expected = /Failed to load resource: the server responded with a status of (422|502)/;
      const watch = (p) => {
        p.on('console', (m) => { if (m.type() === 'error' && !expected.test(m.text())) errors.push(m.text()); });
        p.on('pageerror', (e) => errors.push(String(e)));
      };
      const page = await ctx.newPage();
      watch(page);
      const flash = () => page.textContent('.flash');
      const jsonTab = async () => {
        await page.click(`${ED} .tab-json`);
        return JSON.parse(await page.inputValue(TA));
      };
      const formTab = () => page.click(`${ED} .tab-form`);

      // 1. A new http source, through the form only.
      await page.goto(`${base}/settings#sources`);
      await page.waitForSelector('[data-panel="sources"] .new-id');
      await page.fill('[data-panel="sources"] .new-id', 'weather2');
      await page.click('[data-panel="sources"] .new-id + button');
      await page.waitForSelector(F('kind'));
      check(await page.isVisible(FORM), 'a new source opens in the Form tab');
      await page.selectOption(`${F('kind')} select`, 'http');
      await page.waitForSelector(F('request.url'));
      await page.fill(`${F('request.url')} input`, stubUrl);
      await page.fill(`${ED} .sf-map[data-path="request.headers"] .sf-new-key`, 'Accept');
      await page.click(`${ED} .sf-map[data-path="request.headers"] .sf-add-row .sf-add`);
      await page.fill(`${F('request.headers.Accept')} input`, 'application/json');
      await page.fill(`${F('every')} input`, '30s');
      await page.press(`${F('every')} input`, 'Tab');
      const want = { id: 'weather2', kind: 'http', request: { url: stubUrl, headers: { Accept: 'application/json' } }, every: '30s' };

      // 2. The JSON tab matches; a JSON edit shows in the form; bad JSON blocks the form.
      let shown = await jsonTab();
      check(same(shown, want), `the JSON tab shows the form's object (${JSON.stringify(shown)})`);
      await page.fill(TA, JSON.stringify({ ...want, pick: '$.temp' }, null, 2));
      await formTab();
      check(await page.inputValue(`${F('pick')} input`) === '$.temp', 'an edit in the JSON tab shows in the form');
      await page.click(`${ED} .tab-json`);
      await page.fill(TA, '{"id": "weather2", ');
      await formTab();
      const blocked = await page.isVisible(TA) && !(await page.isVisible(FORM));
      check(blocked && /Fix the JSON/.test(await page.textContent(`${ED} .json-error`)), 'invalid JSON keeps the JSON tab open, with the parse error');
      await page.fill(TA, JSON.stringify({ ...want, pick: '$.temp' }, null, 2));
      await formTab();
      check(await page.isVisible(FORM), 'fixed JSON lets the form show again');
      want.pick = '$.temp';

      // 3. Save; the API and a reload show it intact.
      await page.click(`${ED} button.save`);
      await waitFor('saved flash', async () => /weather2 saved/.test(await flash()));
      const saved = await api('GET', '/api/config/sources/weather2');
      check(same(saved, want), `the saved source is exactly the form's object (${JSON.stringify(saved)})`);
      await page.goto(`${base}/settings#sources/weather2`);
      await page.reload(); // a hash change alone isn't a reload
      await page.waitForSelector(F('request.url'));
      check(await page.inputValue(`${F('request.url')} input`) === stubUrl
        && await page.inputValue(`${F('request.headers.Accept')} input`) === 'application/json'
        && await page.inputValue(`${F('every')} input`) === '30s', 'after a reload the form shows the saved source');

      // 4. Test.
      await page.click(`${ED} button.test`);
      const picked = await page.waitForSelector(`${ED} .test-picked`, { timeout: 10000 }).then((e) => e.textContent());
      check(picked.trim() === '21.5', `Test shows the picked value (${picked.trim()})`);
      check(/application\/json/.test(await page.textContent(`${ED} .test-raw`)), 'Test sent the form\'s header');

      // 5. Kind -> plugin: echo's OPTIONS become fields.
      await page.selectOption(`${F('kind')} select`, 'plugin');
      await page.waitForSelector(`${F('plugin')} select`);
      check(await page.isHidden(F('request.url')).catch(() => true), 'the http fields go away');
      await page.selectOption(`${F('plugin')} select`, 'echo');
      await page.waitForSelector(`${ED} .sf-plugin-options`);
      check(await page.inputValue(`${F('options.q')} input`) === 'all'
        && await page.isVisible(`${F('options.n')} input[type=range]`)
        && await page.isVisible(`${F('options.loud')} input[type=checkbox]`)
        && await page.isVisible(`${F('options.what')} select`), 'the plugin\'s options show as text, slider, switch and select');
      await page.fill(`${F('options.q')} input`, 'mine');
      await page.press(`${F('options.q')} input`, 'Tab');
      await page.selectOption(`${F('options.what')} select`, 'chat');
      shown = await jsonTab();
      const wantPlugin = { id: 'weather2', kind: 'plugin', every: '30s', pick: '$.temp', plugin: 'echo', options: { q: 'mine', what: 'chat' } };
      check(same(shown, wantPlugin), `the JSON tab matches the plugin form (${JSON.stringify(shown)})`);
      await formTab();
      await page.evaluate(() => { document.querySelector('.flash').hidden = true; });
      await page.locator(ED).screenshot({ path: path.join(OUT, `settings-forms-desktop-${name}.png`) });
      await page.selectOption(`${F('node')} select`, 'sat');
      const note = await page.waitForSelector(`${ED} .sf-plugin-json .sf-note`, { timeout: 10000 }).then((e) => e.textContent());
      check(/Couldn't list the plugins of node sat/.test(note), `an offline satellite: JSON options with a note (${note})`);
      check(same(JSON.parse(await page.inputValue(`${ED} .sf-plugin-json textarea`)), { q: 'mine', what: 'chat' }), 'the options are kept as JSON');
      await page.selectOption(`${F('node')} select`, '');
      await page.waitForSelector(`${ED} .sf-plugin-options`);
      await page.click(`${ED} button.save`);
      await waitFor('plugin source saved', async () => (await api('GET', '/api/config/sources/weather2'))?.kind === 'plugin');
      check(same(await api('GET', '/api/config/sources/weather2'), wantPlugin), 'the plugin source saves as the form shows it');

      // 6. Unknown keys survive a form edit and a save.
      await page.goto(`${base}/settings#sources/keep`);
      await page.reload();
      await page.waitForSelector(F('value'));
      check(/Other fields \(1\)/.test(await page.textContent(`${ED} .sf-other summary`)), 'unknown keys are listed under "Other fields"');
      await page.fill(`${F('value')} textarea`, '2');
      await page.locator(`${F('value')} textarea`).blur();
      await page.click(`${ED} button.save`);
      await waitFor('keep saved', async () => /keep saved/.test(await flash()));
      const kept = await api('GET', '/api/config/sources/keep');
      check(same(kept, { id: 'keep', kind: 'static', value: 2, custom: { a: [1, 2] }, every: '5m' }), `unknown keys survive a form edit (${JSON.stringify(kept)})`);

      // 7. An invalid save shows the server's error on its field.
      await page.waitForSelector(F('value'));
      await page.selectOption(`${F('kind')} select`, 'http');
      await page.waitForSelector(F('request.url'));
      await page.click(`${ED} button.save`);
      const err = await page.waitForSelector(`${F('request.url')} .field-error:not([hidden])`, { timeout: 10000 }).then((e) => e.textContent());
      check(/request\.url/.test(err), `the 422 shows on the URL field (${err})`);
      check(same((await api('GET', '/api/config/sources/keep')).kind, 'static'), 'the invalid source was not saved');

      // 9. Unsaved edits: switching to another source asks in the page first.
      await page.click('[data-panel="sources"] .ids button[data-id="weather2"]');
      await page.waitForSelector(`${ED} .ask-bar:not([hidden])`);
      check(/Discard your unsaved changes to keep/.test(await page.textContent(`${ED} .ask-bar`)), 'switching away from unsaved edits asks first');
      await page.click(`${ED} .ask-bar .ask-keep`);
      check(/keep/.test(await page.textContent(`${ED} h3`)), '"Keep editing" stays on the source');
      await page.click('[data-panel="sources"] .ids button[data-id="weather2"]');
      await page.click(`${ED} .ask-bar .ask-discard`);
      await waitFor('weather2 opens', async () => /weather2/.test(await page.textContent(`${ED} h3`)));
      check(true, '"Discard" opens the other source');

      // 10. A rejected edit blocks Save (and names the field) instead of saving the old value.
      await page.goto(`${base}/settings#sources/keep`);
      await page.reload();
      await page.waitForSelector(F('value'));
      await page.fill(`${F('value')} textarea`, '{"a": 2,');
      await page.locator(`${F('value')} textarea`).blur();
      await page.click(`${ED} button.save`);
      await waitFor('save refused', async () => /Fix Value first/.test(await page.textContent(`${ED} > .errors`)));
      check(true, `Save with a rejected JSON edit is refused, naming the field (${await page.textContent(`${ED} > .errors`)})`);
      check(same((await api('GET', '/api/config/sources/keep')).value, 2), 'the old value was not saved');
      await page.fill(`${F('value')} textarea`, '{"a": 2}');
      await page.locator(`${F('value')} textarea`).blur();
      await page.fill(`${F('every')} input`, '45');
      await page.press(`${F('every')} input`, 'Tab');
      await page.click(`${ED} button.save`);
      await waitFor('keep saved again', async () => (await api('GET', '/api/config/sources/keep'))?.every === 45);
      check(same(await api('GET', '/api/config/sources/keep'), { id: 'keep', kind: 'static', value: { a: 2 }, custom: { a: [1, 2] }, every: 45 }),
        'fixed, it saves; a bare number in a duration is seconds');

      // 11. A 422 for a field hidden by showIf shows at the top; hidden-but-set keys are flagged.
      await page.goto(`${base}/settings#sources/hop`);
      await page.reload();
      await page.waitForSelector(F('request.url'));
      await page.selectOption(`${F('kind')} select`, 'merge');
      await page.waitForSelector(`${ED} .sf-hidden-set:not([hidden])`);
      check(/Run on/.test(await page.textContent(`${ED} .sf-hidden-set`)), `a hidden field still set is flagged (${await page.textContent(`${ED} .sf-hidden-set`)})`);
      await page.click(`${ED} button.save`);
      const topErr = await page.waitForSelector(`${ED} .sf-errors:not([hidden])`, { timeout: 10000 }).then((e) => e.textContent());
      check(/merge runs on the node/.test(topErr), `the hidden field's 422 shows at the top of the form (${topErr})`);
      await page.click(`${ED} .sf-remove-hidden`);
      check(!/"node"/.test(await jsonTab().then(JSON.stringify)), 'Remove drops the hidden key');
      await formTab();

      // 12. A new static source: the Value box starts empty, not "null".
      await page.fill('[data-panel="sources"] .new-id', 'fresh');
      await page.click('[data-panel="sources"] .new-id + button');
      if (await page.isVisible(`${ED} .ask-bar:not([hidden])`)) await page.click(`${ED} .ask-bar .ask-discard`);
      await page.waitForSelector(`${F('kind')} select`);
      await page.selectOption(`${F('kind')} select`, 'static');
      await page.waitForSelector(F('value'));
      check(await page.inputValue(`${F('value')} textarea`) === '', 'an unset JSON value is an empty box');
      await page.fill(`${F('value')} textarea`, '[1, 2]');
      await page.locator(`${F('value')} textarea`).blur();
      await page.click(`${ED} button.save`);
      await waitFor('fresh saved', async () => (await api('GET', '/api/config/sources/fresh')) !== null);
      check(same(await api('GET', '/api/config/sources/fresh'), { id: 'fresh', kind: 'static', value: [1, 2] }), 'the new static source saves its value');

      // 8. The K88's portrait width.
      await page.setViewportSize({ width: 601, height: 962 });
      await page.goto(`${base}/settings#sources/weather2`);
      await page.reload(); // a hash change alone isn't a reload
      await page.waitForSelector(`${ED} .sf-plugin-options`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 0, `no horizontal scroll at 601 px (${overflow})`);
      await page.evaluate(() => { document.querySelector('.flash').hidden = true; });
      await page.locator(ED).screenshot({ path: path.join(OUT, `settings-forms-portrait-${name}.png`) });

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
