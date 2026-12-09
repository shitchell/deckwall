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
// Phase 2 (the shared editors):
//  13. a source's `every` gets rules (Add rule…, a when and a value); an invalid `when`
//      blocks Save naming the field; fixed, it saves the rule list;
//  14. settings `cues.enabled` as a rule: add a quiet-hours row, the "now" mark sits on
//      the row that applies at this hour, Save, reload, the value is right; screenshot
//      -> out/settings-rule-desktop-<build>.png;
//  15. settings `gestures`: add a rule (swipe up from the bottom edge -> a toast whose
//      template keeps its leading space), Save, the API has it; screenshot ->
//      out/settings-gesture-desktop-<build>.png;
//  16. review fixes: a {when, ...keys} rule row's Value set to non-object JSON is refused
//      (Save names it, nothing saved); a gesture whose Do is "Apply a theme" with no theme
//      blocks Save naming Theme; a `js` action keeps multi-line code with '{{' as typed;
//  and at 601 px: out/settings-rule-portrait-<build>.png, out/settings-gesture-portrait-<build>.png.
// Phase 3 (the card form), in Cards -> Advanced -> Cards:
//  17. a new `table` card built with the form only: view, source, title, header off, a
//      bold column, a column with `drop`, an `action` column (a toast), a sort;
//  18. a focused overlay with different columns ("Copy the card's columns", then one
//      removed and one renamed, the header on);
//  19. update cues in Basic (When: new rows, a sound), in the same card and Save;
//  20. Save; the API has exactly the form's card; every edit fired a `configchange`
//      event with the whole card (the preview hook); a reload shows it;
//  21. the card renders on a dashboard: three rows in sort order, no header, the action
//      buttons;
//  22. a stack card's section table columns edited (a key changed, a column added), saved;
//  22b. (review) on that stack card, "Copy the card's columns" gives the overlay's section
//      columns as fields (the section view is the card's), edited and saved;
//  22c. (review) a Basic cues with rules left over: switching to Advanced keeps those
//      rules (and saves them), never the compiled Basic rule in their place;
//  23. an invalid chip `when` blocks Save, naming the field; nothing is saved;
//  screenshots: out/settings-cardform-table-{desktop,portrait}-<build>.png and
//  out/settings-cardform-stack-{desktop,portrait}-<build>.png (601 px).
// Phase 4 (the other kinds and the json settings), with forms only (the JSON tab is never
// opened, and no form field on these paths is a JSON box):
//  24. a new dashboard: two cards (the second moved up), title, theme, bare; Save; the
//      API has it. A dashboard with layouts shows them read-only (a map per orientation),
//      and "Show it on the screen" puts it on the screen;
//  25. a new menu: a title, a plain item, and an item built from a source action (`from`,
//      with an argument) whose Do runs a source action; Save; the API has it;
//  26. a new webhook: URL, a When from "Add a condition…", PUT, a header, a text body;
//      Save; the API has it; a bad When blocks Save, naming the field;
//  27. settings `server.allowedHosts` and `open.command` as lists, saved with their own
//      Save; `nodes` shows the paired satellite read-only;
//  28. a new theme: a variable, its css (a text box) and the picker tile's accent; Save;
//      a built-in's overlay edited in the form stores only its own changes (the file);
//  (24b. a form save keeps a layout saved meanwhile, as edit mode does);
//  screenshots: out/settings-{dashboard,menu,webhook}-{desktop,portrait}-<build>.png
//  (601 px: no horizontal scroll) and out/settings-theme-desktop-<build>.png.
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
  c('cards/note.json', { id: 'note', view: 'text', title: 'Note', source: 'num' });
  c('dashboards/lay.json', { id: 'lay', title: 'Laid out', cards: ['num', 'note'], layouts: {
    landscape: { grid: [4, 3], place: { num: [0, 0, 2, 3], note: [2, 0, 2, 2] } },
    portrait: { grid: [2, 6], place: { num: [0, 0, 2, 2] } } } });
  c('sources/rows.json', { id: 'rows', kind: 'static', value: [
    { id: 1, name: 'alpha', host: 'one', status: 'ok' },
    { id: 2, name: 'beta', host: 'two', status: 'running' },
    { id: 3, name: 'gamma', host: 'three', status: 'failed' }] });
  c('sources/groups.json', { id: 'groups', kind: 'static', value: { sources: [
    { label: 'First', count: 1, items: [{ id: 'a', from: 'x', text: 'one' }] },
    { label: 'Second', count: 1, items: [{ id: 'b', from: 'y', text: 'two' }] }] } });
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

// ---------------------------------------------------------------- Phase 3: the card form

const CED = '[data-panel="cards"] .editor';
const CF = (p) => `${CED} .field[data-path="${p}"]`;
const STACK_CARD = {
  id: 'stk', source: 'groups', view: 'stack', title: 'Groups',
  options: { each: 'data.sources', divider: true, section: {
    header: '**{{item.label}}**', view: 'table', data: 'item.items',
    options: { header: false, columns: [{ key: 'from', strong: true }, 'text'] } } },
};
const LEFTOVER_CARD = {
  id: 'lefto', view: 'list', source: 'rows',
  cues: { on: 'added', sound: 'ping', rules: [{ when: 'row.x == 1', sound: 'alert' }] },
};
const TABLE_CARD = {
  id: 'tbl', view: 'table', source: 'rows', title: 'Rows',
  options: {
    header: false,
    columns: [
      { key: 'name', strong: true },
      { key: 'host', drop: true },
      { type: 'action', do: { toast: 'done {{item.name}}' }, label: 'Mark' },
    ],
    sort: { by: 'name', desc: true },
  },
  focused: { options: { columns: [{ key: 'name', strong: true, label: 'Name' }, { key: 'host', drop: true }], header: true } },
  cues: { on: 'added', sound: 'ping' },
};

/** Phase 3: a table card and a stack card through the card form (steps 17-23). */
async function cardForm(page, name, api, base, watch) {
  const shotEd = async (file) => {
    await page.evaluate(() => { const f = document.querySelector('.flash'); if (f) f.hidden = true; });
    await page.locator(CED).screenshot({ path: path.join(OUT, file) });
  };
  const sel = (p, v) => page.selectOption(`${CF(p)} select`, v);
  const fill = async (p, v) => {
    await page.fill(`${CF(p)} input`, v);
    await page.press(`${CF(p)} input`, 'Tab');
  };
  const addTo = (listPath) => page.click(`${CED} .sf-list[data-path="${listPath}"] > button.sf-add`);
  // A folded list row (columns, chips…) is built when first opened.
  const openRow = async (p) => {
    const d = `${CED} details.sf-fold-row[data-fold="${p}"]`;
    await page.waitForSelector(d);
    if (!(await page.$eval(d, (e) => e.open))) await page.click(`${d} > summary`);
    // The row's form is built by the toggle event, which fires after the click.
    await page.waitForFunction((sel) => document.querySelector(sel)?.children.length > 2, d);
  };

  // 17. A new table card, through the form only.
  await page.goto(`${base}/settings#cards`);
  await page.reload();
  await page.waitForSelector('section[data-section="cards"][data-state="ready"]');
  if (!(await page.$eval('section[data-section="cards"] details.advanced', (d) => d.open))) {
    await page.click('section[data-section="cards"] details.advanced > summary');
  }
  await page.waitForSelector('[data-panel="cards"] .new-id');
  await page.evaluate(() => {
    window.__cardEvents = [];
    document.addEventListener('configchange', (e) => window.__cardEvents.push(e.detail));
  });
  await page.fill('[data-panel="cards"] .new-id', 'tbl');
  await page.click('[data-panel="cards"] .new-id + button');
  await page.waitForSelector(`${CF('view')} select`);
  check(/Pick a view/.test(await page.textContent(`${CED} .sf-ref-missing`)), 'a new card asks for a view before its options');
  await sel('view', 'table');
  await page.waitForSelector(`${CED} .sf-list[data-path="options.columns"]`);
  await sel('source', 'rows');
  await page.fill(`${CF('title')} input`, 'Rows');
  await page.press(`${CF('title')} input`, 'Tab');
  await page.uncheck(`${CF('options.header')} input[type=checkbox]`);
  await addTo('options.columns');
  await fill('options.columns[0].key', 'name');
  await page.check(`${CF('options.columns[0].strong')} input[type=checkbox]`);
  await addTo('options.columns');
  await fill('options.columns[1].key', 'host');
  await page.check(`${CF('options.columns[1].drop')} input[type=checkbox]`);
  await addTo('options.columns');
  await sel('options.columns[2].type', 'action');
  check(await page.isHidden(CF('options.columns[2].key')) && await page.isVisible(`${CF('options.columns[2].do#kind')} select`), 'an action column shows Do and hides Key');
  await sel('options.columns[2].do#kind', 'toast');
  await fill('options.columns[2].do.toast', 'done {{item.name}}');
  await fill('options.columns[2].label', 'Mark');
  await page.click(`${CED} .sf-sort[data-path="options.sort"] .sf-add-sort`);
  await fill('options.sort.by', 'name');
  await page.check(`${CF('options.sort.desc')} input[type=checkbox]`);

  // 18. A focused overlay with different columns.
  check(!(await page.isChecked(`${CF('focused.options.header')} input[type=checkbox]`)), "the overlay's header switch shows the card's (off)");
  await page.click(`${CED} .sf-overlay .sf-copy-columns`);
  await page.waitForSelector(`${CED} .sf-list[data-path="focused.options.columns"]`);
  await page.click(`${CED} .sf-list[data-path="focused.options.columns"] > .sf-rows > .sf-row[data-index="2"] > .sf-row-tools .sf-remove`);
  await openRow('focused.options.columns[0]');
  await fill('focused.options.columns[0].label', 'Name');
  await page.check(`${CF('focused.options.header')} input[type=checkbox]`);

  // 19. Update cues, Basic.
  await sel('cues.on', 'added');
  await sel('cues.sound', 'ping');
  await shotEd(`settings-cardform-table-desktop-${name}.png`);

  // 20. Save: the stored card is the form's; the preview hook saw every edit.
  await page.click(`${CED} button.save`);
  await waitFor('tbl saved', async () => (await api('GET', '/api/config/cards/tbl')) !== null).catch(() => {});
  const saved = await api('GET', '/api/config/cards/tbl');
  check(same(saved, TABLE_CARD), `the card saves exactly as built in the form (${JSON.stringify(saved)})`);
  const events = await page.evaluate(() => window.__cardEvents);
  check(events.length >= 15 && events.every((e) => e.kind === 'cards' && e.id === 'tbl')
    && same(events[events.length - 1].value, TABLE_CARD), `every edit fired configchange with the whole card (${events.length} events)`);
  await page.goto(`${base}/settings#cards/tbl`);
  await page.reload();
  await openRow('options.columns[2]');
  await openRow('focused.options.columns[0]');
  await page.waitForSelector(CF('options.columns[2].do.toast'));
  check(/Column 2: host/.test(await page.textContent(`${CED} details.sf-fold-row[data-fold="options.columns[1]"] > summary`)), 'a shut column row sums up its key');
  check(await page.inputValue(`${CF('options.columns[2].do.toast')} input`) === 'done {{item.name}}'
    && await page.inputValue(`${CF('focused.options.columns[0].label')} input`) === 'Name'
    && await page.inputValue(`${CF('cues.sound')} select`) === 'ping', 'after a reload the form shows the saved card');

  // 21. The card renders on a dashboard.
  await api('PUT', '/api/config/dashboards/main', { id: 'main', cards: ['num', 'tbl'] });
  const dash = await page.context().newPage();
  watch(dash);
  await dash.goto(`${base}/`);
  const shown = await waitFor('the tbl card renders', () => dash.evaluate(() => {
    const card = document.querySelector('#grid > [data-card="tbl"]');
    const rows = card ? [...card.querySelectorAll('tbody tr')] : [];
    if (rows.length !== 3) return null;
    return {
      head: !!card.querySelector('thead'),
      buttons: card.querySelectorAll('[data-col-action]').length,
      first: rows[0].textContent,
    };
  }), 15000).catch((e) => ({ error: e.message }));
  check(shown && !shown.head && shown.buttons === 3 && /gamma/.test(shown.first), `the form-built card renders on the dashboard: 3 rows sorted, no header, 3 buttons (${JSON.stringify(shown)})`);
  await dash.close();

  // 22. A stack card's section table columns.
  await page.goto(`${base}/settings#cards/stk`);
  await page.reload();
  await openRow('options.section.options.columns[1]');
  await page.waitForSelector(CF('options.section.options.columns[1]'));
  await fill('options.section.options.columns[1]', 'body');
  await addTo('options.section.options.columns');
  await fill('options.section.options.columns[2].key', 'at');
  await sel('options.section.options.columns[2].type', 'ago');
  await shotEd(`settings-cardform-stack-desktop-${name}.png`);
  await page.click(`${CED} button.save`);
  const wantStack = JSON.parse(JSON.stringify(STACK_CARD));
  wantStack.options.section.options.columns = [{ key: 'from', strong: true }, 'body', { key: 'at', type: 'ago' }];
  await waitFor('stk saved', async () => same(await api('GET', '/api/config/cards/stk'), wantStack)).catch(() => {});
  const savedStk = await api('GET', '/api/config/cards/stk');
  check(same(savedStk, wantStack), `a stack section's columns save, the string column kept a string (${JSON.stringify(savedStk.options.section.options.columns)})`);

  // 22b. Review fix: on a stack card, the overlay's copied section columns are fields.
  await page.click(`${CED} .sf-overlay .sf-copy-columns`);
  await openRow('focused.options.section.options.columns[0]');
  check(await page.isVisible(`${CF('focused.options.section.options.columns[0].key')} input`), "a stack overlay's copied section columns show as fields");
  await fill('focused.options.section.options.columns[0].key', 'who');
  await page.click(`${CED} button.save`);
  await waitFor('stk overlay saved', async () => (await api('GET', '/api/config/cards/stk'))?.focused?.options?.section?.options?.columns?.[0]?.key === 'who').catch(() => {});
  const stkF = (await api('GET', '/api/config/cards/stk')).focused;
  check(same(stkF, { options: { section: { options: { columns: [{ key: 'who', strong: true }, 'body', { key: 'at', type: 'ago' }] } } } }), `the stack overlay saves its own section columns (${JSON.stringify(stkF)})`);

  // 22c. Review fix: Basic -> Advanced keeps rules left in a Basic cues.
  await api('PUT', '/api/config/cards/lefto', LEFTOVER_CARD);
  await page.goto(`${base}/settings#cards/lefto`);
  await page.reload();
  await page.waitForSelector(`${CED} .sf-cues .cues-mode[data-mode="advanced"]`);
  await page.click(`${CED} .sf-cues .cues-mode[data-mode="advanced"]`);
  await page.waitForSelector(CF('cues.rules[0].when'));
  check(await page.inputValue(`${CF('cues.rules[0].when')} input`) === 'row.x == 1', 'switching to Advanced shows the rule that was already there');
  await page.click(`${CED} button.save`);
  await waitFor('lefto saved', async () => (await api('GET', '/api/config/cards/lefto'))?.cues?.mode === 'advanced').catch(() => {});
  const lefto = (await api('GET', '/api/config/cards/lefto')).cues;
  check(same(lefto, { mode: 'advanced', ...LEFTOVER_CARD.cues }), `the hand-written rule is kept, not replaced (${JSON.stringify(lefto)})`);

  // 23. An invalid chip `when` blocks Save.
  await page.goto(`${base}/settings#cards/tbl`);
  await page.reload();
  await page.waitForSelector(`${CED} .sf-list[data-path="chips"]`);
  await addTo('chips');
  await fill('chips[0].text', 'n');
  await page.fill(`${CF('chips[0].when')} input`, 'data.n >');
  await page.click(`${CED} button.save`);
  await waitFor('chip save refused', async () => /Fix Show when first/.test(await page.textContent(`${CED} > .errors`)));
  check(true, `an invalid chip when blocks Save, naming the field (${await page.textContent(`${CED} > .errors`)})`);
  check(same(await api('GET', '/api/config/cards/tbl'), TABLE_CARD), 'nothing was saved');

  // The K88's portrait width.
  await page.setViewportSize({ width: 601, height: 962 });
  for (const [id, shot] of [['tbl', 'table'], ['stk', 'stack']]) {
    await page.goto(`${base}/settings#cards/${id}`);
    await page.reload();
    if (await page.isVisible(`${CED} .ask-bar:not([hidden])`)) await page.click(`${CED} .ask-bar .ask-discard`);
    await page.waitForSelector(CF('view'));
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(over <= 0, `no horizontal scroll at 601 px in the ${shot} card form (${over})`);
    await shotEd(`settings-cardform-${shot}-portrait-${name}.png`);
  }
}

// ---------------------------------------------------------------- Phase 4: the other kinds

/** Keys sorted, so objects built in a different key order still compare equal. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const sameAnyOrder = (a, b) => same(canon(a), canon(b));

/** Phase 4: dashboards, menus, webhooks, themes and the json settings through forms (24-28). */
async function kindForms(page, name, api, base, dataDir) {
  await page.setViewportSize({ width: 1280, height: 900 }); // cardForm ends at 601 px
  const ED4 = (kind) => `[data-panel="${kind}"] .editor`;
  const at = (kind, p) => `${ED4(kind)} .field[data-path="${p}"]`;
  const hideFlash = () => page.evaluate(() => { const f = document.querySelector('.flash'); if (f) f.hidden = true; });
  // A viewport tall enough for the whole editor, so the shot isn't stitched under the
  // sticky app bar; the width (desktop or 601 px) is kept.
  const shot = async (kind, file) => {
    await hideFlash();
    const vp = page.viewportSize();
    const h = await page.$eval(ED4(kind), (e) => Math.ceil(e.getBoundingClientRect().height));
    await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h + 400) });
    await page.locator(ED4(kind)).screenshot({ path: path.join(OUT, file) });
    await page.setViewportSize(vp);
  };
  const fillIn = async (sel, v) => {
    await page.fill(sel, v);
    await page.press(sel, 'Tab');
  };
  /** The kind's panel, opened (its section's Advanced fold), editing a new object `id`. */
  const openNew = async (section, kind, id) => {
    await page.goto(`${base}/settings#${section}`);
    await page.reload();
    await page.waitForSelector(`section[data-section="${section}"][data-state="ready"]`);
    if (!(await page.$eval(`section[data-section="${section}"] details.advanced`, (d) => d.open))) {
      await page.click(`section[data-section="${section}"] details.advanced > summary`);
    }
    await page.waitForSelector(`[data-panel="${kind}"] .new-id`);
    await page.fill(`[data-panel="${kind}"] .new-id`, id);
    await page.click(`[data-panel="${kind}"] .new-id + button`);
    await page.waitForSelector(`${ED4(kind)} .form-pane`);
    check(await page.isVisible(`${ED4(kind)} .form-pane`), `a new ${kind.replace(/s$/, '')} opens in the Form tab`);
  };
  /** Nothing on this path needed JSON: the form shows no JSON box and no misfit. */
  const noJson = async (kind, what) => {
    const n = await page.$$eval(`${ED4(kind)} .form-pane .field-json, ${ED4(kind)} .form-pane .sf-misfit`,
      (els) => els.filter((e) => e.offsetParent !== null).length);
    check(n === 0, `${what}: no JSON box in the form (${n})`);
  };
  const saveAndGet = async (kind, id, want) => {
    await page.click(`${ED4(kind)} button.save`);
    await waitFor(`${kind}/${id} saved`, async () => sameAnyOrder(await api('GET', `/api/config/${kind}/${id}`), want)).catch(() => {});
    const got = await api('GET', `/api/config/${kind}/${id}`);
    check(sameAnyOrder(got, want), `${kind}/${id} saves as built in the form (${JSON.stringify(got)})`);
  };

  // 24. A dashboard.
  await openNew('dashboards', 'dashboards', 'wall');
  const addCard = () => page.click(`${ED4('dashboards')} .sf-list[data-path="cards"] > button.sf-add`);
  await addCard();
  await page.selectOption(`${at('dashboards', 'cards[0]')} select`, 'num');
  await addCard();
  await page.selectOption(`${at('dashboards', 'cards[1]')} select`, 'note');
  await page.click(`${ED4('dashboards')} .sf-list[data-path="cards"] > .sf-rows > .sf-row[data-index="1"] > .sf-row-tools .sf-up`);
  await fillIn(`${at('dashboards', 'title')} input`, 'Wall');
  await page.selectOption(`${at('dashboards', 'theme')} select`, 'glass');
  await page.check(`${at('dashboards', 'bare')} input[type=checkbox]`);
  await noJson('dashboards', 'the dashboard form');
  await saveAndGet('dashboards', 'wall', { id: 'wall', cards: ['note', 'num'], title: 'Wall', theme: 'glass', bare: true });
  await page.goto(`${base}/settings#dashboards/lay`);
  await page.reload();
  await page.waitForSelector(`${ED4('dashboards')} .sf-layouts .sf-layout-cell`);
  const lay = await page.$$eval(`${ED4('dashboards')} .sf-layouts .sf-layout`, (rows) => rows.map((r) => ({
    text: r.querySelector('.sf-layout-text').textContent,
    cells: r.querySelectorAll('.sf-layout-cell').length,
    missing: r.querySelector('.sf-layout-missing')?.textContent || '',
    inputs: r.querySelectorAll('input, select, textarea').length,
  })));
  check(/4 × 3 grid, 2 cards placed/.test(lay[0]?.text) && lay[0].cells === 2 && /1 card placed/.test(lay[1]?.text)
    && /Not placed: note/.test(lay[1].missing) && lay.every((r) => r.inputs === 0), `the layouts show read-only, per orientation (${JSON.stringify(lay)})`);
  await shot('dashboards', `settings-dashboard-desktop-${name}.png`);
  await page.click(`${ED4('dashboards')} .sf-show-dashboard`);
  await waitFor('lay on the screen', async () => (await api('GET', '/api/screen'))?.dashboard === 'lay').catch(() => {});
  check((await api('GET', '/api/screen')).dashboard === 'lay', '"Show it on the screen" shows the dashboard');
  await api('POST', '/api/screen', { dashboard: 'auto' });
  // A layout saved in edit mode while the form is open is kept by the form's Save.
  await page.goto(`${base}/settings#dashboards/lay`);
  await page.reload();
  await page.waitForSelector(`${at('dashboards', 'title')} input`);
  const before = await api('GET', '/api/config/dashboards/lay');
  const moved = { ...before.layouts, landscape: { grid: [4, 3], place: { num: [2, 0, 2, 3], note: [0, 0, 2, 2] } } };
  await api('PUT', '/api/config/dashboards/lay', { ...before, layouts: moved }); // as edit mode does
  await fillIn(`${at('dashboards', 'title')} input`, 'Laid out again');
  await page.click(`${ED4('dashboards')} button.save`);
  await waitFor('lay saved', async () => (await api('GET', '/api/config/dashboards/lay'))?.title === 'Laid out again').catch(() => {});
  const after = await api('GET', '/api/config/dashboards/lay');
  check(after.title === 'Laid out again' && same(after.layouts, moved), `a form save keeps a layout saved meanwhile (${JSON.stringify(after.layouts?.landscape)})`);
  // A layout edited in the JSON tab, then saved from the Form tab, is saved as edited.
  await page.goto(`${base}/settings#dashboards/lay`);
  await page.reload();
  await page.waitForSelector(`${at('dashboards', 'title')} input`);
  await page.click(`${ED4('dashboards')} .tab-json`);
  const TA4 = `${ED4('dashboards')} .json-pane textarea`;
  const inJson = JSON.parse(await page.inputValue(TA4));
  inJson.layouts.landscape.grid = [6, 4];
  await page.fill(TA4, JSON.stringify(inJson, null, 2));
  await page.click(`${ED4('dashboards')} .tab-form`);
  const mapText = await page.textContent(`${ED4('dashboards')} .sf-layouts .sf-layout-text`);
  check(/6 × 4 grid/.test(mapText), `the form's map shows the JSON tab's grid (${mapText})`);
  await page.click(`${ED4('dashboards')} button.save`);
  await waitFor('lay grid saved', async () => same((await api('GET', '/api/config/dashboards/lay'))?.layouts?.landscape?.grid, [6, 4])).catch(() => {});
  const jsonLaid = await api('GET', '/api/config/dashboards/lay');
  check(same(jsonLaid.layouts?.landscape?.grid, [6, 4]) && same(jsonLaid.layouts?.landscape?.place, moved.landscape.place),
    `a JSON-tab layout edit saved from the Form tab is kept (${JSON.stringify(jsonLaid.layouts?.landscape)})`);
  // ...and then, with no further JSON edit, edit mode's later layout is kept again.
  const moved2 = { ...jsonLaid.layouts, landscape: { grid: [3, 3], place: { num: [0, 0, 1, 1] } } };
  await page.goto(`${base}/settings#dashboards/lay`);
  await page.reload(); // a fresh editor (a save reloads the panel)
  await page.waitForSelector(`${at('dashboards', 'title')} input`);
  await api('PUT', '/api/config/dashboards/lay', { ...jsonLaid, layouts: moved2 });
  await fillIn(`${at('dashboards', 'title')} input`, 'Laid out thrice');
  await page.click(`${ED4('dashboards')} button.save`);
  await waitFor('lay saved again', async () => (await api('GET', '/api/config/dashboards/lay'))?.title === 'Laid out thrice').catch(() => {});
  const after2 = await api('GET', '/api/config/dashboards/lay');
  check(after2.title === 'Laid out thrice' && same(after2.layouts, moved2), `after that save, a layout saved meanwhile wins again (${JSON.stringify(after2.layouts?.landscape)})`);
  // "New" with an id that exists opens that object, never an empty one over it.
  await openNew('dashboards', 'dashboards', 'lay');
  const reopened = await page.inputValue(`${at('dashboards', 'title')} input`);
  const newFlash = await page.textContent('.flash');
  check(reopened === 'Laid out thrice' && /lay already exists: opened it/.test(newFlash), `"New" with an existing id opens it (${reopened}; ${newFlash})`);
  check(same(await api('GET', '/api/config/dashboards/lay'), after2), 'and nothing was overwritten');

  // 25. A menu with a dynamic `from` item.
  await openNew('cards', 'menus', 'acts');
  await fillIn(`${at('menus', 'title')} input`, '{{card.title}}');
  const addItem = () => page.click(`${ED4('menus')} .sf-list[data-path="items"] > button.sf-add`);
  await addItem();
  await fillIn(`${at('menus', 'items[0].label')} input`, 'Refresh');
  await addItem();
  await fillIn(`${at('menus', 'items[1].label')} input`, '→ {{entry.name}}');
  await page.selectOption(`${at('menus', 'items[1].do#kind')} select`, 'action');
  await fillIn(`${at('menus', 'items[1].do.action')} input`, 'transition');
  await page.click(`${ED4('menus')} fieldset[data-path="items[1]"] > details.sf-advanced > summary`);
  await page.click(`${ED4('menus')} .sf-optional-unset[data-path="items[1].from"] .sf-add-object`);
  await fillIn(`${at('menus', 'items[1].from.action')} input`, 'transitions');
  await page.fill(`${ED4('menus')} .sf-map[data-path="items[1].from.args"] .sf-new-key`, 'key');
  await page.click(`${ED4('menus')} .sf-map[data-path="items[1].from.args"] .sf-add-row .sf-add`);
  await fillIn(`${at('menus', 'items[1].from.args.key')} input`, '{{item.key}}');
  await noJson('menus', 'the menu form');
  await shot('menus', `settings-menu-desktop-${name}.png`);
  await saveAndGet('menus', 'acts', { id: 'acts', title: '{{card.title}}', items: [
    { label: 'Refresh', do: 'refresh' },
    { label: '→ {{entry.name}}', do: { action: 'transition' }, from: { action: 'transitions', args: { key: '{{item.key}}' } } }] });

  // 26. A webhook.
  await openNew('system', 'webhooks', 'notify');
  await fillIn(`${at('webhooks', 'url')} input`, 'http://127.0.0.1:9/hook/{{event.type}}');
  await page.selectOption(`${at('webhooks', 'when')} .sf-snippets`, "type == 'action.done'");
  await page.selectOption(`${at('webhooks', 'method')} select`, 'PUT');
  await page.fill(`${ED4('webhooks')} .sf-map[data-path="headers"] .sf-new-key`, 'X-Token');
  await page.click(`${ED4('webhooks')} .sf-map[data-path="headers"] .sf-add-row .sf-add`);
  await fillIn(`${at('webhooks', 'headers.X-Token')} input`, 'Bearer {{secret:tok}}');
  await page.selectOption(`${at('webhooks', 'body#mode')} select`, 'text');
  await page.fill(`${at('webhooks', 'body')} textarea`, 'done {{event.args.text}}');
  await page.locator(`${at('webhooks', 'body')} textarea`).blur();
  check(/→ done milk/.test(await page.textContent(`${at('webhooks', 'body')} .sf-preview`)), 'the body previews against a sample event');
  await noJson('webhooks', 'the webhook form');
  await shot('webhooks', `settings-webhook-desktop-${name}.png`);
  const wantHook = { id: 'notify', url: 'http://127.0.0.1:9/hook/{{event.type}}', when: "type == 'action.done'", method: 'PUT',
    headers: { 'X-Token': 'Bearer {{secret:tok}}' }, body: 'done {{event.args.text}}' };
  await saveAndGet('webhooks', 'notify', wantHook);
  // A fresh editor: a save reloads the panel, which could replace the form mid-edit.
  await page.goto(`${base}/settings#webhooks/notify`);
  await page.reload();
  await page.waitForSelector(`${at('webhooks', 'when')} input`);
  await page.fill(`${at('webhooks', 'when')} input`, "type ==");
  await page.click(`${ED4('webhooks')} button.save`);
  await waitFor('bad when refused', async () => /Fix When first/.test(await page.textContent(`${ED4('webhooks')} > .errors`))).catch(() => {});
  const whenErr = await page.textContent(`${ED4('webhooks')} > .errors`);
  check(/Fix When first/.test(whenErr), `a bad webhook When blocks Save, naming the field (${whenErr})`);
  check(sameAnyOrder(await api('GET', '/api/config/webhooks/notify'), wantHook), 'nothing was saved');

  // 27. The json settings as forms.
  const setting = (n) => `.field[data-name="${n}"]`;
  const openSection = async (section) => {
    await page.goto(`${base}/settings#${section}`);
    await page.reload();
    await page.waitForSelector(`section[data-section="${section}"][data-state="ready"]`);
    if (!(await page.$eval(`section[data-section="${section}"] details.advanced`, (d) => d.open))) {
      await page.click(`section[data-section="${section}"] details.advanced > summary`);
    }
  };
  await openSection('system');
  const AH = setting('server.allowedHosts');
  await page.click(`${AH} .sf-list[data-path="value"] > button.sf-add`);
  await fillIn(`${AH} .field[data-path="value[0]"] input`, 'kiosk.lan');
  await page.click(`${AH} .setting-save`);
  await waitFor('allowedHosts saved', async () => same((await api('GET', '/api/config/settings')).raw.server?.allowedHosts, ['kiosk.lan'])).catch(() => {});
  check(same((await api('GET', '/api/config/settings')).raw.server?.allowedHosts, ['kiosk.lan']), 'server.allowedHosts saves from its list');
  await openSection('nodes');
  const OC = setting('open.command');
  for (const [i, v] of [[0, 'xdg-open'], [1, '{url}']]) {
    await page.click(`${OC} .sf-list[data-path="value"] > button.sf-add`);
    await fillIn(`${OC} .field[data-path="value[${i}]"] input`, v);
  }
  await page.click(`${OC} .setting-save`);
  await waitFor('open.command saved', async () => same((await api('GET', '/api/config/settings')).raw.open?.command, ['xdg-open', '{url}'])).catch(() => {});
  check(same((await api('GET', '/api/config/settings')).raw.open?.command, ['xdg-open', '{url}']), 'open.command saves from its argument list');
  const nodesRO = await page.$$eval(`${setting('nodes')} input, ${setting('nodes')} textarea`, (els) => ({ n: els.length, off: els.every((e) => e.disabled), sat: els.some((e) => e.value === 'sat') }));
  check(nodesRO.n >= 2 && nodesRO.off && nodesRO.sat && !(await page.$(`${setting('nodes')} .sf-add`)), `nodes shows the paired satellite, read-only (${JSON.stringify(nodesRO)})`);

  // 28. A theme's css and picker tile.
  await openNew('appearance', 'themes', 'mytheme');
  await page.fill(`${ED4('themes')} .sf-theme-vars .sf-new-prop`, '--accent');
  await page.click(`${ED4('themes')} .sf-theme-vars .sf-add-prop`);
  await fillIn(`${ED4('themes')} .sf-prop[data-key="--accent"] .sf-prop-value .field-text`, '#ff8800');
  await page.click(`${ED4('themes')} .sf-body > .sf-object > details.sf-advanced > summary`);
  const css = '.card-title {\n  text-transform: uppercase;\n}\n';
  await page.fill(`${at('themes', 'css')} textarea`, css);
  await page.locator(`${at('themes', 'css')} textarea`).blur();
  await page.click(`${ED4('themes')} .sf-optional-unset[data-path="preview"] .sf-add-object`);
  await fillIn(`${at('themes', 'preview.accent')} .field-text`, '#ff8800');
  await noJson('themes', 'the theme form');
  await shot('themes', `settings-theme-desktop-${name}.png`);
  await saveAndGet('themes', 'mytheme', { id: 'mytheme', vars: { '--accent': '#ff8800' }, css, preview: { accent: '#ff8800' } });

  // A built-in's overlay saves only its own changes (the stored file, not the merged theme).
  await page.goto(`${base}/settings#themes/midnight`);
  await page.reload();
  await page.waitForSelector(`${at('themes', 'label')} input`);
  await fillIn(`${at('themes', 'label')} input`, 'Night');
  await page.click(`${ED4('themes')} button.save`);
  const file = path.join(dataDir, 'config', 'themes', 'midnight.json');
  await waitFor('overlay saved', async () => JSON.parse(fs.readFileSync(file, 'utf8')).label === 'Night').catch(() => {});
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  check(sameAnyOrder(stored, { id: 'midnight', vars: { '--accent': '#ff8800' }, label: 'Night' }),
    `the overlay file holds only its own changes (${JSON.stringify(stored)})`);

  // The K88's portrait width.
  await page.setViewportSize({ width: 601, height: 962 });
  for (const [kind, id, file] of [['dashboards', 'lay', 'dashboard'], ['menus', 'acts', 'menu'], ['webhooks', 'notify', 'webhook']]) {
    await page.goto(`${base}/settings#${kind}/${id}`);
    await page.reload();
    if (await page.isVisible(`${ED4(kind)} .ask-bar:not([hidden])`)) await page.click(`${ED4(kind)} .ask-bar .ask-discard`);
    await page.waitForSelector(`${ED4(kind)} .form-pane`);
    if (kind === 'menus') await page.click(`${ED4(kind)} details.sf-fold-row[data-fold="items[1]"] > summary`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(over <= 0, `no horizontal scroll at 601 px in the ${file} form (${over})`);
    await shot(kind, `settings-${file}-portrait-${name}.png`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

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
      for (const id of ['weather2', 'keep', 'hop', 'fresh', 'rk']) await api('DELETE', `/api/config/sources/${id}`);
      await api('DELETE', '/api/config/cards/tbl');
      await api('DELETE', '/api/config/cards/lefto');
      await api('PUT', '/api/config/cards/stk', STACK_CARD);
      await api('PUT', '/api/config/dashboards/main', { id: 'main', cards: ['num'] });
      await api('PUT', '/api/config/sources/rk', { id: 'rk', kind: 'static', value: 1, every: ['5m', { when: 'screen.on == false', slow: true }] });
      await api('PUT', '/api/config/sources/keep', { id: 'keep', kind: 'static', value: 1, custom: { a: [1, 2] }, every: '5m' });
      await api('PUT', '/api/config/sources/hop', { id: 'hop', kind: 'http', request: { url: stubUrl }, node: 'sat' });
      await api('PATCH', '/api/config/settings', { cues: { enabled: null }, gestures: null, server: { allowedHosts: null }, open: { command: null } });
      await api('DELETE', '/api/config/dashboards/wall');
      await api('DELETE', '/api/config/menus/acts');
      await api('DELETE', '/api/config/webhooks/notify');
      await api('DELETE', '/api/config/themes/mytheme');
      // An overlay of the built-in midnight (a user file with its id).
      writeJSON(path.join(dataDir, 'config', 'themes', 'midnight.json'), { id: 'midnight', vars: { '--accent': '#ff8800' } });
      await api('PUT', '/api/config/dashboards/lay', { id: 'lay', title: 'Laid out', cards: ['num', 'note'], layouts: {
        landscape: { grid: [4, 3], place: { num: [0, 0, 2, 3], note: [2, 0, 2, 2] } },
        portrait: { grid: [2, 6], place: { num: [0, 0, 2, 2] } } } });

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

      // 13. A source's `every` gets rules; an invalid `when` blocks Save, naming the field.
      await page.goto(`${base}/settings#sources/keep`);
      await page.reload();
      await page.waitForSelector(F('every'));
      await page.click(`${ED} .sf-rule[data-path="every"] .sf-add-rule`);
      await page.waitForSelector(F('every[1].when'));
      await page.fill(`${F('every[1].when')} input`, 'screen.on ==');
      check(/invalid expression/.test(await page.textContent(`${F('every[1].when')} .field-error`)), 'a bad `when` shows its parse error while typing');
      await page.click(`${ED} button.save`);
      await waitFor('save refused for the when', async () => /Fix Every rule 2: When first/.test(await page.textContent(`${ED} > .errors`)));
      check(true, `an invalid when blocks Save, naming the field (${await page.textContent(`${ED} > .errors`)})`);
      await page.fill(`${F('every[1].when')} input`, 'screen.on == false');
      await page.press(`${F('every[1].when')} input`, 'Tab');
      await page.fill(`${F('every[1].value')} input`, '10m');
      await page.press(`${F('every[1].value')} input`, 'Tab');
      await page.click(`${ED} button.save`);
      const wantEvery = [45, { when: 'screen.on == false', value: '10m' }];
      await waitFor('every rules saved', async () => same((await api('GET', '/api/config/sources/keep'))?.every, wantEvery)).catch(() => {});
      check(same((await api('GET', '/api/config/sources/keep')).every, wantEvery), `a source's every saves as rules (${JSON.stringify((await api('GET', '/api/config/sources/keep')).every)})`);

      // 14. cues.enabled as a rule: a quiet-hours row, the "now" mark, Save, reload.
      const CUES = 'section[data-section="dashboards"] .field[data-name="cues.enabled"]';
      const QUIET = 'time.hour >= 22 || time.hour < 7';
      await page.goto(`${base}/settings#dashboards`);
      await page.reload();
      await page.waitForSelector(`${CUES} .sf-add-rule`);
      await page.click(`${CUES} .sf-add-rule`);
      await page.waitForSelector(`${CUES} .field[data-path="value[1].when"] input`);
      await page.fill(`${CUES} .field[data-path="value[1].when"] input`, QUIET);
      await page.press(`${CUES} .field[data-path="value[1].when"] input`, 'Tab');
      await page.uncheck(`${CUES} .field[data-path="value[1].value"] input[type=checkbox]`);
      const quietNow = await page.evaluate(() => { const hr = new Date().getHours(); return hr >= 22 || hr < 7; });
      const nowMarks = await page.$$eval(`${CUES} .sf-rule-row`, (rows) => rows.map((r) => !r.querySelector('.sf-now').hidden));
      check(same(nowMarks, quietNow ? [false, true] : [true, false]), `the "now" mark sits on the row that applies at this hour (${JSON.stringify(nowMarks)}, quiet: ${quietNow})`);
      await page.evaluate(() => { document.querySelector('.flash').hidden = true; });
      await page.locator(CUES).screenshot({ path: path.join(OUT, `settings-rule-desktop-${name}.png`) });
      await page.click(`${CUES} .setting-save`);
      const wantCues = [true, { when: QUIET, value: false }];
      await waitFor('cues.enabled saved', async () => same((await api('GET', '/api/config/settings'))?.raw?.cues?.enabled, wantCues)).catch(() => {});
      check(same((await api('GET', '/api/config/settings')).raw.cues?.enabled, wantCues), 'cues.enabled saves as a rule list');
      await page.reload();
      await page.waitForSelector(`${CUES} .field[data-path="value[1].when"] input`);
      check(await page.inputValue(`${CUES} .field[data-path="value[1].when"] input`) === QUIET
        && !(await page.isChecked(`${CUES} .field[data-path="value[1].value"] input[type=checkbox]`))
        && await page.isChecked(`${CUES} .field[data-path="value[0]"] input[type=checkbox]`), 'after a reload the rule rows show the saved value');

      // 15. gestures: add a rule with an action; Save.
      const GEST = 'section[data-section="gestures"] .field[data-name="gestures"]';
      const nGest = (await api('GET', '/api/config/settings')).effective.gestures.length;
      await page.goto(`${base}/settings#gestures`);
      await page.reload();
      await page.click('section[data-section="gestures"] details.advanced > summary');
      await page.waitForSelector(`${GEST} .sf-gestures`);
      await page.click(`${GEST} .sf-gestures > button.sf-add`);
      const row = (p) => `${GEST} .field[data-path="value[${nGest}]${p}"]`;
      await page.waitForSelector(`${row('.gesture.type')} select`);
      await page.selectOption(`${row('.gesture.type')} select`, 'swipe');
      await page.selectOption(`${row('.gesture.dir')} select`, 'up');
      await page.selectOption(`${row('.gesture.zone')} select`, 'bottom-edge');
      await page.selectOption(`${row('.do#kind')} select`, 'toast');
      await page.fill(`${row('.do.toast')} input`, ' swiped {{ gesture.dir }}');
      await page.press(`${row('.do.toast')} input`, 'Tab');
      const wantGesture = { gesture: { type: 'swipe', dir: 'up', zone: 'bottom-edge' }, do: { toast: ' swiped {{ gesture.dir }}' } };
      await page.evaluate(() => { document.querySelector('.flash').hidden = true; });
      await page.locator(`${GEST} .sf-gestures > .sf-rows > .sf-row:last-child`).screenshot({ path: path.join(OUT, `settings-gesture-desktop-${name}.png`) });
      await page.click(`${GEST} .setting-save`);
      await waitFor('gestures saved', async () => (await api('GET', '/api/config/settings'))?.raw?.gestures?.length === nGest + 1).catch(() => {});
      const savedG = (await api('GET', '/api/config/settings')).raw.gestures || [];
      check(same(savedG[nGest], wantGesture), `the new gesture rule saves (${JSON.stringify(savedG[nGest])})`);
      check(savedG[nGest]?.do?.toast?.startsWith(' '), 'a template field keeps its leading space');

      // 16. Review fixes, end to end.
      // (1) a {when, ...keys} row's keys must stay an object
      await page.goto(`${base}/settings#sources/rk`);
      await page.reload();
      await page.waitForSelector(`${F('every[1].#keys')} textarea`);
      await page.fill(`${F('every[1].#keys')} textarea`, '5');
      await page.locator(`${F('every[1].#keys')} textarea`).blur();
      await page.click(`${ED} button.save`);
      await waitFor('keys edit refused', async () => /Fix Every rule 2: Value first/.test(await page.textContent(`${ED} > .errors`)));
      check(same((await api('GET', '/api/config/sources/rk')).every, ['5m', { when: 'screen.on == false', slow: true }]), 'a non-object keys edit is refused and nothing is saved');
      // (3) a half-built action blocks Save, naming the field; (2) js keeps multi-line code
      await page.goto(`${base}/settings#gestures`);
      await page.reload();
      await page.click('section[data-section="gestures"] details.advanced > summary');
      await page.waitForSelector(`${GEST} .sf-gestures`);
      await page.click(`${GEST} .sf-gestures > button.sf-add`);
      const row2 = (p) => `${GEST} .field[data-path="value[${nGest + 1}]${p}"]`;
      await page.waitForSelector(`${row2('.do#kind')} select`);
      await page.selectOption(`${row2('.do#kind')} select`, 'theme');
      await page.click(`${GEST} .setting-save`);
      await waitFor('half-built refused', async () => /Fix Theme first/.test(await page.textContent(`${GEST} .setting-error`)));
      check(((await api('GET', '/api/config/settings')).raw.gestures || []).length === nGest + 1, 'a gesture with an empty theme is not saved');
      const code = "const open = '{{';\napp.set('ui.x', open);";
      await page.selectOption(`${row2('.do#kind')} select`, 'js');
      await page.fill(`${row2('.do.js')} textarea`, code);
      await page.locator(`${row2('.do.js')} textarea`).blur();
      await page.click(`${GEST} .setting-save`);
      await waitFor('js gesture saved', async () => ((await api('GET', '/api/config/settings')).raw.gestures || []).length === nGest + 2).catch(() => {});
      const jsSaved = ((await api('GET', '/api/config/settings')).raw.gestures || [])[nGest + 1];
      check(jsSaved?.do?.js === code, `a js action keeps multi-line code with '{{' (${JSON.stringify(jsSaved?.do)})`);

      // 8. The K88's portrait width.
      await page.setViewportSize({ width: 601, height: 962 });
      for (const [hash, sel, shotName, fold] of [['dashboards', CUES, 'rule', false], ['gestures', GEST, 'gesture', true]]) {
        await page.goto(`${base}/settings#${hash}`);
        await page.reload();
        if (fold) await page.click(`section[data-section="${hash}"] details.advanced > summary`);
        await page.waitForSelector(`${sel} .sf-rule-row, ${sel} .sf-gestures`);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        check(over <= 0, `no horizontal scroll at 601 px in #${hash} (${over})`);
        await page.evaluate(() => { document.querySelector('.flash').hidden = true; });
        const target = fold ? `${sel} .sf-gestures > .sf-rows > .sf-row:last-child` : sel;
        await page.locator(target).screenshot({ path: path.join(OUT, `settings-${shotName}-portrait-${name}.png`) });
      }
      await page.goto(`${base}/settings#sources/weather2`);
      await page.reload(); // a hash change alone isn't a reload
      await page.waitForSelector(`${ED} .sf-plugin-options`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 0, `no horizontal scroll at 601 px (${overflow})`);
      await page.evaluate(() => { document.querySelector('.flash').hidden = true; });
      await page.locator(ED).screenshot({ path: path.join(OUT, `settings-forms-portrait-${name}.png`) });
      await page.setViewportSize({ width: 1280, height: 900 });

      await cardForm(page, name, api, base, watch);
      await kindForms(page, name, api, base, dataDir);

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
