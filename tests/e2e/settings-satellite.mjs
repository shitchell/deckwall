#!/usr/bin/env node
// Editing a satellite from the home node's settings page (app/node_config.py), standalone.
//
//   node tests/e2e/settings-satellite.mjs
//
// Starts a real satellite (`deckwall serve --role satellite`, a temp data dir, a plugin
// only it has) and a home node (another temp data dir), pairs them with the token the
// satellite prints, and gives the home a same-id copy of a source that runs on the
// satellite. On each Chromium build (newest Playwright Chromium, plus Chromium 106 at
// ~/.cache/deckwall/c106 when present):
//   1. "Editing:" offers this node and the satellite; picking it shows the banner
//      ("Editing satellite sat"), #node=sat in the URL, and only the satellite's groups;
//      screenshot -> out/settings-satellite-desktop-<build>.png;
//   2. a new satellite source built with the form only: kind plugin, the satellite's own
//      plugin and its OPTIONS as fields; the note about the home's same-id copy; Save;
//      the satellite's file and API have it, the home's copy is untouched;
//   3. an edit to it, saved; Test runs it on the satellite (its plugin, its value);
//      screenshot -> out/settings-satellite-source-desktop-<build>.png;
//   4. a satellite setting (server.allowedHosts, a list) saved with its own Save: the
//      satellite's settings have it, the home's don't; home-only settings aren't shown;
//      its recent changes list it;
//   4b. a satellite todo provider added in its Todo group (the map form), saved: the
//      satellite's settings and GET /api/todo/providers have it, the home's don't;
//   5. a satellite secret set: the satellite has it (names only), the home doesn't;
//   5b. a satellite webhook built with the form (System -> Advanced -> Webhooks: the
//      satellite's own schema, its `when` snippets), saved: the satellite's file has it,
//      the home has none; a bad `when` sent through the proxy is refused (422) unsaved;
//   6. with an unsaved edit, a node switch asks in the page (Keep editing / Discard);
//      "Back to this node" shows every group again;
//   7. at the K88's portrait width (601 px): the banner and the source form, no
//      horizontal scroll; screenshots -> out/settings-satellite-portrait-<build>.png
//      and out/settings-satellite-source-portrait-<build>.png; no console errors.
// Then, once: a PIN is set and the home restarts on 0.0.0.0, and from this machine's LAN
// address (not loopback, so not the kiosk) a satellite write without a login is refused
// and nothing changes on the satellite; with a login it goes through. (Skipped when the
// machine has no non-loopback IPv4 address.)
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
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const sameAnyOrder = (a, b) => same(canon(a), canon(b));
const readJSON = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);

function writeJSON(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

// Only the satellite has this plugin: its options form and its Test prove where they ran.
const SAT_PLUGIN = `
KIND = "satecho"
OPTIONS = {
    "q": {"type": "string", "default": "all", "label": "Query"},
    "n": {"type": "number", "default": 5, "min": 1, "max": 50, "step": 1, "label": "Max items"},
}


async def fetch(options, ctx):
    return {"ran_on": "satellite", "q": options.get("q", "all")}
`;

function makeDirs() {
  const sat = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-sat-'));
  writeJSON(path.join(sat, 'config', 'settings.json'), { discovery: { enabled: false }, node: { name: 'sat' } });
  fs.mkdirSync(path.join(sat, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(sat, 'plugins', 'satecho.py'), SAT_PLUGIN);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-home-'));
  writeJSON(path.join(home, 'config', 'settings.json'), { discovery: { enabled: false }, node: { name: 'hub' }, dashboard: 'main' });
  writeJSON(path.join(home, 'config', 'sources', 'num.json'), { id: 'num', kind: 'static', value: 42 });
  writeJSON(path.join(home, 'config', 'cards', 'num.json'), { id: 'num', source: 'num', view: 'bignum', title: 'Answer' });
  writeJSON(path.join(home, 'config', 'dashboards', 'main.json'), { id: 'main', cards: ['num'] });
  return { sat, home };
}

function startServer(dataDir, port, extra = [], host = '127.0.0.1') {
  const env = { ...process.env };
  const py38 = path.join(HOME, '.pyenv/versions/3.8.20/bin/python');
  if (!env.PY && fs.existsSync(py38)) env.PY = py38;
  const child = spawn(path.join(ROOT, 'bin', 'deckwall'), ['serve', '--data', dataDir, '--port', String(port), '--host', host, ...extra], {
    env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  return { child, log: () => log };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } };
  kill('SIGTERM');
  const timer = setTimeout(() => kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
}

/** A non-loopback IPv4 address of this machine, or null. */
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}

/** fetch + JSON with a status: {status, body}. */
async function call(base, method, p, body, headers = {}) {
  const r = await fetch(base + p, {
    method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: r.status, body: parsed, headers: r.headers };
}

const ED = '[data-panel="sources"] .editor';
const F = (p) => `${ED} .field[data-path="${p}"]`;
const setting = (n) => `.field[data-name="${n}"]`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const dirs = makeDirs();
  const satPort = await freePort();
  const homePort = await freePort();
  const satBase = `http://127.0.0.1:${satPort}`;
  const base = `http://127.0.0.1:${homePort}`;
  const sat = startServer(dirs.sat, satPort, ['--role', 'satellite']);
  let home = startServer(dirs.home, homePort);
  let browser = null;
  const cleanup = async () => {
    if (browser) await browser.close().catch(() => {});
    await stopServer(home.child);
    await stopServer(sat.child);
    fs.rmSync(dirs.sat, { recursive: true, force: true });
    fs.rmSync(dirs.home, { recursive: true, force: true });
  };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(sig, () => cleanup().finally(() => process.exit(code)));
  }

  try {
    await waitFor('home', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => { throw new Error(`${e.message}\n${home.log()}`); });
    // The satellite prints its generated node token once, on stderr.
    const token = await waitFor('the satellite\'s token', async () => /Pair with: deckwall nodes pair \S+ \S+ (\S+)/.exec(sat.log())?.[1], 30000)
      .catch((e) => { throw new Error(`${e.message}\n${sat.log()}`); });
    const bearer = { authorization: `Bearer ${token}` };
    const satApi = (method, p, body) => call(satBase, method, p, body, bearer);
    const api = (method, p, body) => call(base, method, p, body);
    check((await call(satBase, 'GET', '/api/config')).status === 401, 'the satellite answers nothing without its token');
    const paired = await api('POST', '/api/nodes/pair', { name: 'sat', url: satBase, token });
    check(paired.status === 201 && !JSON.stringify(paired.body).includes(token), 'the home pairs the satellite (the token is not echoed)');
    // The home's copy of a source that runs on the satellite (its options go over the satellite's).
    const homeCopy = { id: 'jobs', kind: 'plugin', plugin: 'satecho', node: 'sat', options: { q: 'from-home' } };
    check((await api('PUT', '/api/config/sources/jobs', homeCopy)).status === 200, "the home has a same-id copy with node: sat");

    const satFile = (...p) => path.join(dirs.sat, 'config', ...p);
    for (const [name, exe] of builds()) {
      // Each build starts from the same satellite state.
      await satApi('DELETE', '/api/config/sources/jobs');
      await satApi('PATCH', '/api/config/settings', { server: { allowedHosts: null } });
      await satApi('PATCH', '/api/config/settings', { todo: { providers: null } });
      await satApi('DELETE', '/api/secrets/sat_tok');
      await satApi('DELETE', '/api/config/webhooks/notify');

      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const errors = [];
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      const flash = () => page.textContent('.flash');
      const hideFlash = () => page.evaluate(() => { const f = document.querySelector('.flash'); if (f) f.hidden = true; });
      const openAdvanced = async (section) => {
        await page.waitForSelector(`section[data-section="${section}"][data-state="ready"]`);
        if (!(await page.$eval(`section[data-section="${section}"] details.advanced`, (d) => d.open))) {
          await page.click(`section[data-section="${section}"] details.advanced > summary`);
        }
      };
      const visibleGroups = () => page.$$eval('nav.rail a', (as) => as.filter((a) => !a.hidden).map((a) => a.dataset.group));

      // 1. The selector and the banner.
      await page.goto(`${base}/settings`);
      await page.waitForSelector('section[data-state="ready"]');
      await page.waitForSelector('.node-bar:not([hidden]) select.node-select');
      const choices = await page.$$eval('.node-select option', (os) => os.map((o) => [o.value, o.textContent]));
      // (Until the home has heard from it this run, the satellite is listed as offline.)
      check(same(choices.map((c) => c[0]), ['', 'sat']) && choices[0][1] === 'this node (hub)' && /^sat( \(offline\))?$/.test(choices[1][1]),
        `"Editing:" offers this node and the satellite (${JSON.stringify(choices)})`);
      check(await page.isHidden('.node-banner'), 'no banner while editing this node');
      await page.selectOption('.node-select', 'sat');
      await page.waitForSelector('.node-banner:not([hidden])');
      await page.waitForSelector('section[data-section="data-sources"][data-state="ready"]');
      const banner = await page.textContent('.node-banner');
      check(/Editing satellite sat/.test(banner) && /deckwall \d/.test(banner), `the banner names the satellite and its version (${banner.slice(0, 80)})`);
      check(/^#node=sat/.test(await page.evaluate(() => location.hash)), 'the selection is in the URL hash');
      const groups = await visibleGroups();
      check(same(groups, ['Data sources', 'Todo', 'Nodes', 'Security', 'System']), `only the satellite's groups show (${groups})`);
      await hideFlash();
      await page.screenshot({ path: path.join(OUT, `settings-satellite-desktop-${name}.png`) });

      // 2. A new satellite source, with the form only.
      await openAdvanced('data-sources');
      await page.waitForSelector('[data-panel="sources"] .new-id');
      await page.fill('[data-panel="sources"] .new-id', 'jobs');
      await page.click('[data-panel="sources"] .new-id + button');
      await page.waitForSelector(F('kind'));
      const note = await page.textContent(`${ED} .copy-note`).catch(() => '');
      check(/home's copy passes options to this one/.test(note), `the note about the home's same-id copy (${note})`);
      check(await page.getAttribute(`${ED} .copy-note a`, 'href') === '#sources/jobs', "it links to the home's copy");
      await page.selectOption(`${F('kind')} select`, 'plugin');
      await page.waitForSelector(`${F('plugin')} select`);
      const plugins = await page.$$eval(`${F('plugin')} select option`, (os) => os.map((o) => o.value).filter(Boolean));
      check(plugins.includes('satecho'), `the plugin list is the satellite's (${plugins})`);
      check(!(await page.$(`${F('node')} select option[value="sat"]`)) && await page.isHidden(F('node')), 'a satellite source has no "Run on" to pick');
      await page.selectOption(`${F('plugin')} select`, 'satecho');
      await page.waitForSelector(`${ED} .sf-plugin-options`);
      check(await page.inputValue(`${F('options.q')} input`) === 'all', "the satellite plugin's OPTIONS show as fields");
      await page.fill(`${F('options.q')} input`, 'from-form');
      await page.press(`${F('options.q')} input`, 'Tab');
      await page.fill(`${F('every')} input`, '1m');
      await page.press(`${F('every')} input`, 'Tab');
      await page.click(`${ED} button.save`);
      await waitFor('jobs saved', async () => /jobs saved/.test(await flash())).catch(() => {});
      const want = { id: 'jobs', kind: 'plugin', plugin: 'satecho', options: { q: 'from-form' }, every: '1m' };
      const onDisk = readJSON(satFile('sources', 'jobs.json'));
      check(same(onDisk, want), `the satellite's file has the form's source (${JSON.stringify(onDisk)})`);
      check(same((await satApi('GET', '/api/config/sources/jobs')).body, want), "the satellite's API has it");
      check(same((await api('GET', '/api/config/sources/jobs')).body, homeCopy), "the home's copy is untouched");

      // 3. Edit, save, Test (on the satellite).
      await page.fill(`${F('options.q')} input`, 'edited');
      await page.press(`${F('options.q')} input`, 'Tab');
      await page.click(`${ED} button.save`);
      await waitFor('edit saved', async () => readJSON(satFile('sources', 'jobs.json'))?.options?.q === 'edited').catch(() => {});
      check(readJSON(satFile('sources', 'jobs.json'))?.options?.q === 'edited', 'an edit saves on the satellite');
      await page.click(`${ED} button.test`);
      const raw = await page.waitForSelector(`${ED} .test-raw`, { timeout: 15000 }).then((e) => e.textContent()).catch(() => '');
      let ran = null;
      try { ran = JSON.parse(raw); } catch { /* shown below */ }
      check(same(ran, { ran_on: 'satellite', q: 'edited' }), `Test runs it on the satellite (${raw.trim()})`);
      await hideFlash();
      await page.locator(ED).screenshot({ path: path.join(OUT, `settings-satellite-source-desktop-${name}.png`) });

      // 4. A satellite setting.
      await page.goto(`${base}/settings#node=sat/system`);
      await page.reload();
      await openAdvanced('system');
      const AH = setting('server.allowedHosts');
      await page.waitForSelector(AH);
      check(!(await page.$(setting('debug.fpsOverlay'))) && !(await page.$(setting('auth.sessionDays'))), 'home-only settings are not shown');
      check(!!(await page.$(setting('update.mode'))) && !!(await page.$('[data-panel="update"] .update-status')), "the satellite's update settings and status show");
      await page.click(`${AH} .sf-list[data-path="value"] > button.sf-add`);
      await page.fill(`${AH} .field[data-path="value[0]"] input`, 'sat.lan');
      await page.press(`${AH} .field[data-path="value[0]"] input`, 'Tab');
      await page.click(`${AH} .setting-save`);
      const satHosts = () => readJSON(satFile('settings.json'))?.server?.allowedHosts;
      await waitFor('allowedHosts saved', async () => same(satHosts(), ['sat.lan'])).catch(() => {});
      check(same(satHosts(), ['sat.lan']), `server.allowedHosts saves in the satellite's settings (${JSON.stringify(satHosts())})`);
      check(same((await satApi('GET', '/api/config/settings')).body.effective.server.allowedHosts, ['sat.lan']), "the satellite's API has it");
      check(same((await api('GET', '/api/config/settings')).body.effective.server.allowedHosts, []), "the home's settings don't");
      await waitFor('the change listed', async () => /a settings change/.test(await page.textContent('[data-panel="backups"]'))).catch(() => {});
      check(/a settings change/.test(await page.textContent('[data-panel="backups"]')), "the satellite's recent changes list it");

      // 4b. The satellite's todo providers (its own Todo group), built with the map form.
      await page.goto(`${base}/settings#node=sat/todo`);
      await page.reload();
      const TP = setting('todo.providers');
      await page.waitForSelector(TP);
      check((await visibleGroups()).includes('Todo'), 'the satellite shows its Todo group');
      await page.fill(`${TP} input.sf-new-key`, 'text');
      await page.click(`${TP} button.sf-add`);
      await page.fill(`${TP} .field[data-path="value.text.kind"] input`, 'text');
      await page.fill(`${TP} .field[data-path="value.text.path"] input`, '~/todo.md');
      await page.press(`${TP} .field[data-path="value.text.path"] input`, 'Tab');
      await page.click(`${TP} .setting-save`);
      const satTodo = () => readJSON(satFile('settings.json'))?.todo?.providers;
      await waitFor('todo.providers saved', async () => same(satTodo(), { text: { kind: 'text', path: '~/todo.md' } })).catch(() => {});
      check(same(satTodo(), { text: { kind: 'text', path: '~/todo.md' } }), `todo.providers saves in the satellite's settings (${JSON.stringify(satTodo())})`);
      check(same((await api('GET', '/api/config/settings')).body.effective.todo.providers, {}), "the home's todo providers don't change");
      check(same((await satApi('GET', '/api/todo/providers')).body?.providers?.map?.((p) => p.name), ['text']), 'the satellite serves the new provider');

      // 5. A satellite secret.
      await page.goto(`${base}/settings#node=sat/secrets`);
      await page.reload();
      await page.waitForSelector('[data-panel="secrets"] input[aria-label="Secret name"]');
      await page.fill('[data-panel="secrets"] input[aria-label="Secret name"]', 'sat_tok');
      await page.fill('[data-panel="secrets"] input[aria-label="Secret value"]', 'v-0123456789');
      await page.click('[data-panel="secrets"] .row button');
      await waitFor('secret listed', async () => /sat_tok/.test(await page.textContent('[data-panel="secrets"] table').catch(() => ''))).catch(() => {});
      const satNames = (await satApi('GET', '/api/secrets')).body.names;
      check(satNames.includes('sat_tok'), `the satellite has the secret (${satNames})`);
      check(!(await api('GET', '/api/secrets')).body.names.includes('sat_tok'), "the home doesn't");
      check(!(await page.content()).includes('v-0123456789'), 'the value is never shown');

      // 5b. A satellite webhook (a satellite runs its own: action.done / action.failed).
      const WH = '[data-panel="webhooks"] .editor';
      const WF = (p) => `${WH} .field[data-path="${p}"]`;
      await page.goto(`${base}/settings#node=sat/system`);
      await page.reload();
      await openAdvanced('system');
      await page.waitForSelector('[data-panel="webhooks"] .new-id');
      await page.fill('[data-panel="webhooks"] .new-id', 'notify');
      await page.click('[data-panel="webhooks"] .new-id + button');
      await page.waitForSelector(`${WF('url')} input`);
      await page.fill(`${WF('url')} input`, 'http://127.0.0.1:9/sat/{{event.type}}');
      await page.press(`${WF('url')} input`, 'Tab');
      await page.selectOption(`${WF('when')} .sf-snippets`, "type == 'action.failed'");
      await page.click(`${WH} button.save`);
      const satHook = () => readJSON(satFile('webhooks', 'notify.json'));
      const wantSatHook = { id: 'notify', url: 'http://127.0.0.1:9/sat/{{event.type}}', when: "type == 'action.failed'" };
      await waitFor('webhook saved', async () => sameAnyOrder(satHook(), wantSatHook)).catch(() => {});
      check(sameAnyOrder(satHook(), wantSatHook), `a webhook made in the form saves in the satellite's file (${JSON.stringify(satHook())})`);
      check((await api('GET', '/api/config/webhooks/notify')).status === 404, 'the home has no such webhook');
      const badWhen = await api('PUT', '/api/nodes/sat/config/webhooks/notify', { ...wantSatHook, when: 'type ==' });
      check(badWhen.status === 422 && sameAnyOrder(satHook(), wantSatHook), `a bad when is parsed on save through the proxy and refused (${badWhen.status})`);

      // 6. Back to this node; unsaved edits ask first (Keep editing stays, Discard goes).
      await page.goto(`${base}/settings#node=sat/sources/jobs`);
      await page.reload();
      await page.waitForSelector(`${F('options.q')} input`);
      await page.fill(`${F('options.q')} input`, 'unsaved');
      await page.press(`${F('options.q')} input`, 'Tab');
      await page.selectOption('.node-select', '');
      await page.waitForSelector('.node-ask:not([hidden])');
      check(/Discard your unsaved changes on sat/.test(await page.textContent('.node-ask')), 'switching node with unsaved edits asks in the page');
      await page.click('.node-ask .ask-keep');
      check(/^#node=sat/.test(await page.evaluate(() => location.hash)) && await page.inputValue('.node-select') === 'sat'
        && await page.inputValue(`${F('options.q')} input`) === 'unsaved', '"Keep editing" stays on the satellite with the edit');
      await page.click('.node-banner .node-home');
      await page.waitForSelector('.node-ask:not([hidden])');
      await page.click('.node-ask .ask-discard');
      await page.waitForSelector('.node-banner[hidden]', { state: 'attached' });
      check(readJSON(satFile('sources', 'jobs.json'))?.options?.q === 'edited', 'the discarded edit was not saved');
      await waitFor('all groups', async () => (await visibleGroups()).length === 10).catch(() => {});
      check((await visibleGroups()).length === 10 && await page.inputValue('.node-select') === '', 'back on this node, every group shows');

      // 7. The K88's portrait width.
      await page.setViewportSize({ width: 601, height: 962 });
      await page.goto(`${base}/settings#node=sat/sources/jobs`);
      await page.reload();
      await page.waitForSelector(`${F('options.q')} input`);
      check(await page.inputValue(`${F('options.q')} input`) === 'edited', "a #node=sat/sources/jobs link opens the satellite's source");
      await hideFlash();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(OUT, `settings-satellite-portrait-${name}.png`) });
      await page.locator(ED).screenshot({ path: path.join(OUT, `settings-satellite-source-portrait-${name}.png`) });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      check(wide <= 601, `no horizontal scroll at 601 px (${wide})`);

      check(errors.length === 0, `no console errors (${errors.join(' | ')})`);
      await browser.close();
      browser = null;
    }

    // Not the kiosk: a write needs a login. Set a PIN first, then listen on the LAN.
    const lan = lanAddress();
    if (!lan) {
      console.log('skip the non-kiosk checks: no non-loopback IPv4 address');
    } else {
      check((await api('POST', '/api/auth/pin', { pin: '2468' })).status === 200, 'a PIN is set on the home');
      await stopServer(home.child);
      home = startServer(dirs.home, homePort, [], '0.0.0.0');
      const lanBase = `http://${lan}:${homePort}`;
      await waitFor('home on the LAN', async () => (await fetch(`${lanBase}/api/health`)).ok, 30000).catch((e) => { throw new Error(`${e.message}\n${home.log()}`); });
      const before = readJSON(satFile('sources', 'jobs.json'));
      const put = (headers) => call(lanBase, 'PUT', '/api/nodes/sat/config/sources/jobs', { id: 'jobs', kind: 'static', value: 'hijacked' }, headers);
      const refused = await put();
      check(refused.status === 401 || refused.status === 403, `a satellite write from ${lan} without a login is refused (${refused.status} ${JSON.stringify(refused.body)})`);
      const sec = await call(lanBase, 'PUT', '/api/nodes/sat/secrets/x', { value: 'v' });
      check(sec.status === 401 || sec.status === 403, `so is a satellite secret (${sec.status})`);
      check(same(readJSON(satFile('sources', 'jobs.json')), before), 'nothing changed on the satellite');
      check((await call(lanBase, 'GET', '/api/nodes/sat/config')).status === 401, "its config isn't readable without a login either (a PIN is set)");
      const login = await call(lanBase, 'POST', '/api/login', { pin: '2468' });
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
      const ok = await put({ cookie });
      check(login.status === 200 && ok.status === 200 && readJSON(satFile('sources', 'jobs.json'))?.value === 'hijacked', `with a login it goes through (${ok.status})`);
    }
  } catch (e) {
    console.log(`FAIL ${e.stack || e}`);
    failures += 1;
  } finally {
    await cleanup();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main();
