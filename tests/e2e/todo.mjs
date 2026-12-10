#!/usr/bin/env node
// Todo lists across nodes (app/todo/, the `todo` source kind and view), standalone.
//
//   node tests/e2e/todo.mjs
//
// Starts a real satellite (`deckwall serve --role satellite`, node `sat`, a text provider
// on its own todo.md) and a home node (node `home1`, its own text provider), pairs them
// with the token the satellite prints, and saves (through the API, so `addTo` is checked
// against both nodes) a source `todo-main` = {kind: todo, from: [home1:text, sat:text],
// addTo: home1:text} shown by a `todo` card. The home listens on 0.0.0.0 when this
// machine has a LAN address, so a request from that address is not the kiosk.
// Once: a toggle of a satellite item from the LAN address without a login is refused (403)
// and the satellite's file is unchanged.
// On each Chromium build (newest Playwright Chromium, plus Chromium 106 at
// ~/.cache/deckwall/c106 when present), at the K88's portrait size (601×961, DPR 1.33),
// from fresh files:
//   1. order: open items first (home1's, then sat's: `from` order, file order), children
//      under their parent with a 1/2 count, done items last; a provider tag per row; a
//      checklist line inside a fenced code block is not an item;
//   2. a tap focuses the card; the ➕ row shows at the top; typing and Enter adds the item
//      (in home1's file with its id comment), the field stays focused and empty;
//   3. a tap on an open row checks it: struck through, moved below the open rows, `[x]` and
//      `d:` in the file;
//   4. cascade: checking a parent's last open child (on the satellite) checks the parent;
//   5. long-press -> Add sub-item -> the input sheet: the sub-item shows indented under its
//      parent, which gets 0/1, and is in the satellite's file, indented;
//   6. long-press -> Remove asks first (one tap removes nothing), a second tap removes it
//      from the list and the file;
//   7. text typed in the ➕ row survives a data update (an edit of the file by hand,
//      then a refresh): its value and its focus stay;
//   8. offline: with addTo = sat:text and text typed in the ➕ row, the satellite is
//      killed and the source refreshed: its rows stay, greyed, with their tag; a tap on
//      one doesn't toggle it; the ➕ row says "sat:text is offline", and Enter keeps the
//      text and adds nothing; screenshot -> out/todo-<build>.png; no console errors.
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

function writeJSON(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

// The text provider's stamp: local time, minutes (app/todo/text.py STAMP).
const pad = (n) => String(n).padStart(2, '0');
function stamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function homeTodo() {
  const hourAgo = stamp(Date.now() - 3600e3);
  return [
    '# Home',
    '',
    '- [ ] Buy milk',
    `- [x] Old done <!-- id:old1 c:${hourAgo} d:${hourAgo} -->`,
    '',
    '```',
    '- [ ] Fenced, not an item',
    '```',
    '',
  ].join('\n');
}

function satTodo() {
  const twoHoursAgo = stamp(Date.now() - 7200e3);
  return [
    '- [ ] Sat parent <!-- id:sp01 -->',
    '  - [ ] Sat child A <!-- id:sca1 -->',
    `  - [x] Sat child B <!-- id:scb1 d:${twoHoursAgo} -->`,
    '- [ ] Sat other <!-- id:so01 -->',
    '',
  ].join('\n');
}

function makeDirs() {
  const sat = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-sat-'));
  writeJSON(path.join(sat, 'config', 'settings.json'), {
    discovery: { enabled: false }, node: { name: 'sat' }, todo: { providers: { text: { kind: 'text', path: 'todo.md' } } },
  });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-home-'));
  writeJSON(path.join(home, 'config', 'settings.json'), {
    discovery: { enabled: false }, node: { name: 'home1' }, dashboard: 'main',
    todo: { providers: { text: { kind: 'text', path: 'todo.md' } } },
  });
  writeJSON(path.join(home, 'config', 'cards', 'todo.json'), { id: 'todo', source: 'todo-main', view: 'todo', title: 'Todo' });
  writeJSON(path.join(home, 'config', 'dashboards', 'main.json'), { id: 'main', cards: ['todo'] });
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
  return { status: r.status, body: parsed };
}

const CARD = '.card[data-card="todo"]';
const SOURCE = (addTo) => ({ id: 'todo-main', kind: 'todo', from: ['home1:text', 'sat:text'], addTo });

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const dirs = makeDirs();
  const satPort = await freePort();
  const homePort = await freePort();
  const satBase = `http://127.0.0.1:${satPort}`;
  const base = `http://127.0.0.1:${homePort}`;
  const lan = lanAddress();
  let sat = startServer(dirs.sat, satPort, ['--role', 'satellite']);
  const home = startServer(dirs.home, homePort, [], lan ? '0.0.0.0' : '127.0.0.1');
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

  const homeFile = path.join(dirs.home, 'todo.md');
  const satFile = path.join(dirs.sat, 'todo.md');
  const readFile = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
  const lineOf = (p, text) => readFile(p).split('\n').find((l) => l.includes(text)) || '';
  const api = (method, p, body) => call(base, method, p, body);
  const value = async () => (await api('GET', '/api/values')).body?.['todo-main']?.value;
  const satUp = async () => {
    await waitFor('the satellite', async () => (await fetch(`${satBase}/api/health`)).ok, 30000)
      .catch((e) => { throw new Error(`${e.message}\n${sat.log()}`); });
  };
  const resetFiles = () => {
    fs.writeFileSync(homeFile, homeTodo());
    fs.writeFileSync(satFile, satTodo());
    for (const d of [dirs.home, dirs.sat]) fs.rmSync(path.join(d, 'todo.done.md'), { force: true });
  };

  try {
    resetFiles();
    await waitFor('home', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => { throw new Error(`${e.message}\n${home.log()}`); });
    await satUp();
    // The satellite prints its generated node token once, on stderr (it keeps it across restarts).
    const token = await waitFor('the satellite\'s token', async () => /Pair with: deckwall nodes pair \S+ \S+ (\S+)/.exec(sat.log())?.[1], 30000)
      .catch((e) => { throw new Error(`${e.message}\n${sat.log()}`); });
    check((await api('POST', '/api/nodes/pair', { name: 'sat', url: satBase, token })).status === 201, 'the home pairs the satellite');
    const noSuch = await api('PUT', '/api/config/sources/todo-main', { ...SOURCE('home1:text'), from: ['home1:text', 'sat:nope'] });
    check(noSuch.status === 422 && same(noSuch.body?.details, ["from: sat has no todo provider 'nope'"]),
      `a save naming a provider the satellite doesn't have is refused, after asking it (${noSuch.status} ${JSON.stringify(noSuch.body)})`);
    const saved = await api('PUT', '/api/config/sources/todo-main', SOURCE('home1:text'));
    check(saved.status === 200, `todo-main saves (from home1:text + sat:text, addTo home1:text) (${saved.status} ${JSON.stringify(saved.body)})`);

    // Not the kiosk, no login: a satellite write through the home is refused.
    if (!lan) {
      console.log('skip the non-kiosk check: no non-loopback IPv4 address');
    } else {
      const lanBase = `http://${lan}:${homePort}`;
      await waitFor('home on the LAN', async () => (await fetch(`${lanBase}/api/health`)).ok, 10000);
      const before = readFile(satFile);
      const r = await call(lanBase, 'POST', '/api/sources/todo-main/actions/toggle', { args: { provider: 'sat:text', id: 'so01' } });
      check(r.status === 403 && /kiosk or a login/.test(JSON.stringify(r.body)), `a toggle of a satellite item from ${lan} without a login is refused (${r.status} ${JSON.stringify(r.body)})`);
      check(readFile(satFile) === before, "and the satellite's file is unchanged");
    }

    for (const [name, exe] of builds()) {
      // Each build starts from the same files, the satellite up, addTo home1:text.
      if (sat.child.exitCode !== null || sat.child.signalCode !== null) sat = startServer(dirs.sat, satPort, ['--role', 'satellite']);
      await satUp();
      resetFiles();
      await api('PUT', '/api/config/sources/todo-main', SOURCE('home1:text'));
      await waitFor('a fresh value', async () => {
        await api('POST', '/api/sources/todo-main/refresh');
        const v = await value();
        return v && v.addTo === 'home1:text' && v.providers.every((p) => p.state === 'ok') && v.items.length === 6;
      }, 20000);

      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
      console.log(`\n# ${name}: Chromium ${browser.version()}`);
      const ctx = await browser.newContext({ viewport: { width: 601, height: 961 }, deviceScaleFactor: 1.33125 });
      const errors = [];
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));

      /** The card's rows, in order: {text, done, offline, indent, count, tag}. */
      const rows = () => page.$$eval(`${CARD} .view-todo li.item`, (lis) => lis.map((li) => ({
        text: li.querySelector('.text')?.textContent || '',
        done: li.classList.contains('done'),
        offline: li.classList.contains('offline'),
        indent: parseFloat(getComputedStyle(li).paddingLeft) || 0,
        count: li.querySelector('.count')?.textContent || '',
        tag: li.querySelector('.tag')?.textContent || '',
      })));
      const texts = async () => (await rows()).map((r) => r.text);
      const row = async (t) => (await rows()).find((r) => r.text === t);
      const rowLoc = (t) => page.locator(`${CARD} .view-todo li.item`).filter({ has: page.locator('.text', { hasText: new RegExp(`^${t}$`) }) });
      const tapRow = (t) => rowLoc(t).click();
      const longpress = async (t) => {
        const box = await rowLoc(t).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await sleep(900);
        await page.mouse.up();
      };
      const sheetOpen = () => page.evaluate(() => !!document.querySelector('.chrome-sheet')?.classList.contains('open'));
      const sheetLabels = () => page.$$eval('.chrome-sheet .chrome-item', (bs) => bs.map((b) => b.textContent));
      const sheetBtn = (label) => page.locator('.chrome-sheet .chrome-item', { hasText: label });
      const INPUT = `${CARD} .add-row input`;
      const inputState = () => page.evaluate((s) => {
        const i = document.querySelector(s);
        return i ? { value: i.value, focused: document.activeElement === i, readOnly: i.readOnly } : null;
      }, INPUT);

      // 1. Order, tags, counts.
      await page.goto(`${base}/`);
      await page.waitForSelector(`${CARD} .view-todo li.item`);
      await waitFor('six rows', async () => (await rows()).length === 6).catch(() => {});
      let r = await rows();
      check(same(r.map((x) => x.text), ['Buy milk', 'Sat parent', 'Sat child A', 'Sat child B', 'Sat other', 'Old done']),
        `open first (home1's, then sat's), children under their parent, done last (${JSON.stringify(r.map((x) => x.text))})`);
      check(same(r.map((x) => x.tag), ['home1', 'sat', 'sat', 'sat', 'sat', 'home1']), `a provider tag per row (${r.map((x) => x.tag)})`);
      check(r[1].count === '1/2' && r[2].indent > r[1].indent && r[3].done && r[5].done, `the parent has 1/2, its children are indented, done rows are marked (${JSON.stringify(r.slice(1, 4))})`);
      check(!(await page.textContent(CARD)).includes('Fenced'), 'a checklist line in a fenced code block is not an item');
      check(!(await page.$(`${CARD} .add-row`)), 'no ➕ row while the card is not focused');

      // 2. Focus, then add through the ➕ row.
      await tapRow('Buy milk');
      await waitFor('the card to focus', () => page.evaluate((s) => document.querySelector(s)?.classList.contains('focused'), CARD));
      await page.waitForSelector(`${CARD} .add-row input`, { state: 'visible' });
      check(!(await row('Buy milk')).done, 'the tap that focused the card toggled nothing');
      check(await page.evaluate((s) => document.querySelector(`${s} .view-todo`).firstElementChild?.classList.contains('add-row'), CARD),
        'focused, the ➕ row shows at the top');
      await page.click(INPUT);
      await page.keyboard.type('Call mum');
      await page.keyboard.press('Enter');
      await waitFor('the new row', async () => (await texts()).includes('Call mum')).catch(() => {});
      check(same((await texts()).slice(0, 2), ['Buy milk', 'Call mum']), `the new item shows after home1's open items (${await texts()})`);
      const st = await inputState();
      check(st && st.value === '' && st.focused, `the field stays focused and empty (${JSON.stringify(st)})`);
      check(/^- \[ \] Call mum <!-- id:[a-z0-9]{4} c:\S+ -->$/.test(lineOf(homeFile, 'Call mum')), `home1's file has it with its comment (${lineOf(homeFile, 'Call mum')})`);
      check(/^- \[ \] Buy milk <!-- id:t[a-z0-9]{5} -->$/.test(lineOf(homeFile, 'Buy milk')), `the hand-typed line got its comment on that write (${lineOf(homeFile, 'Buy milk')})`);
      check(readFile(homeFile).includes('```\n- [ ] Fenced, not an item\n```'), 'the fenced block is kept as it was');

      // 3. Toggle.
      await tapRow('Buy milk');
      // The tapped row flips at once (optimistic); the order comes with the refresh.
      const afterToggle = ['Call mum', 'Sat parent', 'Sat child A', 'Sat child B', 'Sat other', 'Buy milk', 'Old done'];
      await waitFor('Buy milk moved', async () => same(await texts(), afterToggle)).catch(() => {});
      r = await rows();
      check(same(r.map((x) => x.text), afterToggle),
        `a checked row moves below the open rows, newest done first (${JSON.stringify(r.map((x) => [x.text, x.done]))})`);
      check(/^- \[x\] Buy milk <!-- id:\S+ d:\S+ -->$/.test(lineOf(homeFile, 'Buy milk')), `the file has [x] and d: (${lineOf(homeFile, 'Buy milk')})`);
      const strike = await page.evaluate((s) => {
        const li = [...document.querySelectorAll(`${s} .view-todo li.item`)].find((x) => x.querySelector('.text')?.textContent === 'Buy milk');
        return li ? getComputedStyle(li.querySelector('.text')).textDecorationLine : null;
      }, CARD);
      check(/line-through/.test(strike), `a done row is struck through (${strike})`);

      // 4. Cascade: the parent's last open child (on the satellite).
      await tapRow('Sat child A');
      await waitFor('the parent checked', async () => (await row('Sat parent'))?.done).catch(() => {});
      r = await rows();
      check((await row('Sat parent'))?.done && (await row('Sat child A'))?.done, `checking the last open child checks its parent (${JSON.stringify(r.map((x) => [x.text, x.done]))})`);
      check(/^- \[x\] Sat parent/.test(lineOf(satFile, 'Sat parent')) && /^ {2}- \[x\] Sat child A/.test(lineOf(satFile, 'Sat child A')),
        `the satellite's file has both checked (${lineOf(satFile, 'Sat parent')} | ${lineOf(satFile, 'Sat child A')})`);
      check((await row('Sat parent'))?.count === '2/2', `the parent shows 2/2 (${(await row('Sat parent'))?.count})`);

      // 5. A sub-item: long-press -> Add sub-item -> the input sheet.
      await longpress('Sat other');
      await waitFor('the row menu', sheetOpen).catch(() => {});
      const labels = await sheetLabels();
      check(same(labels, ['Add sub-item', 'Remove']), `the row menu has what the provider supports (${labels})`);
      check((await page.textContent('#chrome-sheet-title')) === 'Sat other', 'its title is the row');
      await sheetBtn('Add sub-item').click();
      const asking = await waitFor('the input sheet', () => page.evaluate(() => {
        const i = document.querySelector('.chrome-sheet .chrome-ask-input');
        return !!i && document.activeElement === i && document.querySelector('.chrome-sheet').classList.contains('open');
      })).catch(() => false);
      check(asking, 'Add sub-item opens the input sheet with its field focused');
      check((await page.textContent('#chrome-sheet-title')) === 'Add a sub-item to Sat other', 'the question names the row');
      await page.keyboard.type('Sub one');
      await page.keyboard.press('Enter');
      await waitFor('the sub-item', async () => (await texts()).includes('Sub one')).catch(() => {});
      r = await rows();
      const iOther = r.findIndex((x) => x.text === 'Sat other');
      check(r[iOther + 1]?.text === 'Sub one' && r[iOther + 1].indent > r[iOther].indent, `the sub-item shows indented under its parent (${JSON.stringify(r.slice(iOther, iOther + 2))})`);
      await waitFor('0/1', async () => (await row('Sat other'))?.count === '0/1').catch(() => {});
      check((await row('Sat other'))?.count === '0/1', `the parent shows 0/1 (${(await row('Sat other'))?.count})`);
      const satLines = readFile(satFile).split('\n');
      const so = satLines.findIndex((l) => l.includes('Sat other'));
      check(/^ {2}- \[ \] Sub one <!-- id:/.test(satLines[so + 1] || ''), `the satellite's file has it, indented under its parent (${satLines[so + 1]})`);
      check(await sheetOpen() === false, 'the sheet closed');

      // 6. Remove: asks first.
      await longpress('Call mum');
      await waitFor('the row menu', sheetOpen).catch(() => {});
      await sheetBtn('Remove').click();
      await sleep(400);
      check(readFile(homeFile).includes('Call mum') && (await texts()).includes('Call mum'), 'one tap on Remove removes nothing');
      check(/Tap again to confirm/.test(await page.textContent('.chrome-sheet .chrome-item.confirming').catch(() => '')), 'it asks to tap again');
      await page.locator('.chrome-sheet .chrome-item.confirming').click();
      await waitFor('the row gone', async () => !(await texts()).includes('Call mum')).catch(() => {});
      check(!(await texts()).includes('Call mum'), 'a second tap removes it from the list');
      check(!readFile(homeFile).includes('Call mum'), 'and from the file');

      // 7. Typed text survives a data update.
      await waitFor('the sheet closed', async () => !(await sheetOpen())).catch(() => {});
      await page.click(INPUT);
      await page.keyboard.type('half-typed');
      fs.appendFileSync(homeFile, '- [ ] Added by hand\n');
      await api('POST', '/api/sources/todo-main/refresh');
      await waitFor('the hand-added row', async () => (await texts()).includes('Added by hand')).catch(() => {});
      check((await texts()).includes('Added by hand'), 'a line added to the file by hand shows after a refresh');
      const kept = await inputState();
      check(kept && kept.value === 'half-typed' && kept.focused, `typed text and focus survive the data update (${JSON.stringify(kept)})`);
      await page.fill(INPUT, '');

      // 8. Offline: addTo on the satellite, text typed, then the satellite goes away.
      check((await api('PUT', '/api/config/sources/todo-main', SOURCE('sat:text'))).status === 200, 'addTo changes to sat:text');
      await waitFor('addTo sat:text', async () => (await value())?.addTo === 'sat:text');
      await page.click(INPUT);
      await page.keyboard.type('keep me');
      await stopServer(sat.child);
      await waitFor('sat offline', async () => {
        await api('POST', '/api/sources/todo-main/refresh');
        const v = await value();
        return v && v.addToState === 'offline';
      }, 20000).catch(() => {});
      await waitFor('greyed rows', async () => (await row('Sat other'))?.offline).catch(() => {});
      r = await rows();
      const satRows = r.filter((x) => x.tag === 'sat');
      check(satRows.length === 5 && satRows.every((x) => x.offline) && r.filter((x) => x.tag === 'home1').every((x) => !x.offline),
        `the satellite's rows stay, greyed, with their tag (${JSON.stringify(r.map((x) => [x.text, x.tag, x.offline]))})`);
      const opacity = await rowLoc('Sat other').evaluate((e) => Number(getComputedStyle(e).opacity));
      check(opacity < 1, `greyed (opacity ${opacity})`);
      await tapRow('Sat other');
      await sleep(1200);
      check(!(await row('Sat other'))?.done, 'a tap on an offline row does not toggle it');
      check(await page.evaluate((s) => document.querySelector(s)?.classList.contains('focused'), CARD), 'the card stays focused');
      const hint = await page.textContent(`${CARD} .add-row .add-hint`);
      check(hint === 'sat:text is offline', `the ➕ row says the addTo is offline (${hint})`);
      const before = await texts();
      await page.click(INPUT);
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await sleep(1200);
      const off = await inputState();
      check(off && off.value === 'keep me' && off.readOnly, `the typed text is kept (${JSON.stringify(off)})`);
      check(same(await texts(), before), 'and nothing is added');
      await page.locator(CARD).screenshot({ path: path.join(OUT, `todo-${name}.png`) });

      check(errors.length === 0, `no console errors (${errors.join(' | ')})`);
      await browser.close();
      browser = null;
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
