#!/usr/bin/env node
// The generic `sources` shape end to end: an Unread card whose compact view is `counters`
// with `each: "data.sources"` and whose `focused` overlay is a `stack` of one table per
// source, on a `static` source with 2 and then 3 sources, so nothing is hard-coded.
//
//   node tests/e2e/unread.mjs
//
// On each Chromium build (newest, plus Chromium 106 when present), at the K88's portrait
// CSS viewport (601×961, DPR 1.33), with the card on the K88's Unread placement
// ([0,29,4,3] of [8,32]):
//   1. compact: one tile per source (data-key = the source id), with its count;
//   2. focused (POST /api/screen focus): one section per source, each header
//      "<label> ∙ <count>", an hr.stack-divider between sections only, rows newest first
//      (across UTC offsets), nothing overflowing the card body sideways;
//   3. a tap on the first row of section 2 toasts that row's own id and url (items.on);
//   4. the `action` column (first, a ✓ button per row): a tap on the ✓ of section 2's
//      first row POSTs `mark-read` with that row's own id and kind (not another row's),
//      runs no row rule (no tap toast), and dims the row while it runs; a failing one
//      toasts the error and undims its row. The source's `mark-read` is an http action
//      to a local stub (a static source has no plugin), slow enough to see the dimming;
//   5. every section's last row has no bottom border (the divider or the card edge ends
//      it); the other rows keep theirs;
//   6. after a PUT of the source with a third source: 3 tiles, 3 sections, 2 dividers, and
//      the empty source shows its header and the `empty` text;
//   7. no console errors.
// Card screenshots: unread-<compact|focused>-<2|3>-<build>.png in $UNREAD_SHOTS (default
// tests/e2e/out). Env: CHROMIUM_PATH (only that build), SHOT_TAG, PLAYWRIGHT_CORE, PY.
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
const SHOTS = process.env.UNREAD_SHOTS || OUT; // where the unread-*.png card shots go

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

// ISO-8601 `m` minutes ago, with a given UTC offset in hours (so sorting must read times).
function ago(m, offset = 0) {
  const d = new Date(Date.now() - m * 60000 + offset * 3600000);
  const iso = d.toISOString();
  if (!offset) return iso;
  const sign = offset < 0 ? '-' : '+';
  const hh = String(Math.abs(offset)).padStart(2, '0');
  return iso.replace('Z', `${sign}${hh}:00`);
}

const CHATS = {
  id: 'teams', label: 'Chats', icon: 'chat', count: 3,
  items: [
    { id: 'c-grp', at: ago(42), from: 'Bob Builder', context: 'Release crew', kind: 'group', text: 'Pushed the hotfix; can someone sanity-check staging before I tag it?', url: 'https://example.invalid/chat/c-grp' },
    { id: 'c-1on1', at: ago(3, -5), from: 'Ada Lovelace', context: '', kind: 'oneOnOne', text: 'Got a minute? The quarterly numbers look off by one somewhere in the engine.', url: 'https://example.invalid/chat/c-1on1' },
    { id: 'c-meet', at: ago(95), from: 'Grace Hopper', context: 'Sprint review', kind: 'meeting', text: 'Notes from the review are in the wiki. Action items: ' + 'fix the flaky test, rotate the keys, update the runbook and tell the on-call rota about it. '.repeat(2).trim(), url: 'https://example.invalid/chat/c-meet' },
  ],
};
const MAIL = {
  id: 'mail', label: 'Emails', icon: 'mail', count: 1048,
  items: [
    { id: 'm-old', at: ago(600), from: 'Payroll', context: 'Your December payslip', kind: 'email', text: 'Your payslip for December is ready to view.', url: 'https://example.invalid/mail/m-old' },
    { id: 'm-new', at: ago(12, 2), from: 'Linus', context: 'Re: kernel build', kind: 'email', text: 'The build passes now; the warning was a stale header.', url: 'https://example.invalid/mail/m-new' },
    { id: 'm-mid', at: ago(130), from: 'Margaret Hamilton', context: 'Launch checklist', kind: 'email', text: 'Attached is the checklist. Please review section 3 before Friday.', url: 'https://example.invalid/mail/m-mid' },
  ],
};
const MENTIONS = { id: 'mentions', label: 'Mentions', icon: 'bell', count: 0, items: [] };
// Newest first, per source (what the stack's sort must give).
const ORDER = { teams: ['c-1on1', 'c-grp', 'c-meet'], mail: ['m-new', 'm-mid', 'm-old'], mentions: [] };

// The source's actions: `mark-read` is an http action to the local stub (set in main).
const ACTIONS = {};
const SRC2 = { id: 'm365', kind: 'static', value: { value: 1051, label: 'unread', sources: [CHATS, MAIL] }, actions: ACTIONS };
const SRC3 = { id: 'm365', kind: 'static', value: { value: 1051, label: 'unread', sources: [CHATS, MAIL, MENTIONS] }, actions: ACTIONS };

// The mark-read stub: records each call, answers after STUB_MS (so the dimmed row can be
// seen), and fails (500) for the ids in `failIds`.
const STUB_MS = 1500;
function startStub() {
  const calls = [];
  const failIds = new Set();
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* recorded as null */ }
      calls.push(parsed);
      setTimeout(() => {
        const bad = parsed && failIds.has(parsed.id);
        res.writeHead(bad ? 500 : 204, bad ? { 'content-type': 'application/json' } : {});
        res.end(bad ? JSON.stringify({ error: 'stub refused' }) : undefined);
      }, STUB_MS);
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, calls, failIds, port: srv.address().port })));
}

// The recommended card (docs/config.md, "stack"), except that a row tap toasts what it
// resolved instead of opening the url.
const CARD = {
  id: 'm365', source: 'm365', title: 'Unread', view: 'counters',
  options: { each: 'data.sources' },
  focused: {
    view: 'stack',
    options: {
      each: 'data.sources',
      divider: true,
      section: {
        header: '**{{item.label}}** ∙ {{item.count}}',
        view: 'table',
        data: 'item.items',
        empty: 'Nothing unread',
        options: {
          header: false,
          sort: { by: 'at', desc: true, as: 'time' },
          columns: [
            { type: 'action', icon: 'check', label: 'Mark read', do: { action: 'mark-read', args: { id: '{{item.id}}', kind: '{{item.kind}}' } } },
            { key: 'at', type: 'ago', nowrap: true },
            { key: 'kind', type: 'icon', icons: { oneOnOne: 'user', group: 'users', meeting: 'video', channel: 'hash', email: 'mail' }, fallback: 'chat' },
            { key: 'from', strong: true, sub: 'context' },
            { key: 'text', lines: 3 },
          ],
        },
      },
    },
  },
  items: { on: [{ gesture: 'tap', when: 'card.focused', do: { toast: 'tap {{item.id}} {{item.url}}' } }] },
};

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unread-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'work' });
  c('sources/m365.json', SRC2);
  c('cards/m365.json', CARD);
  c('dashboards/work.json', {
    id: 'work',
    cards: ['m365'],
    layouts: { portrait: { grid: [8, 32], place: { m365: [0, 29, 4, 3] } }, landscape: { grid: [20, 12], place: { m365: [0, 0, 6, 3] } } },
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



const probe = (page) => page.evaluate(() => {
  const card = document.querySelector('#grid > [data-card="m365"]');
  if (!card) return null;
  const body = card.querySelector('.card-body');
  const stack = body.querySelector('.view-stack');
  return {
    focused: card.classList.contains('focused'),
    tiles: [...body.querySelectorAll('.counter')].map((t) => [t.getAttribute('data-key'), t.querySelector('.counter-value').textContent]),
    stack: !!stack,
    order: stack ? [...stack.children].map((c) => (c.tagName === 'HR' ? 'hr' : `section:${c.getAttribute('data-section')}`)) : [],
    headers: stack ? [...stack.querySelectorAll('.stack-section')].map((s) => s.querySelector('.stack-header')?.textContent ?? null) : [],
    rows: stack ? [...stack.querySelectorAll('.stack-section')].map((s) => [...s.querySelectorAll('tbody tr')].map((r) => r.getAttribute('data-key'))) : [],
    empties: stack ? [...stack.querySelectorAll('.stack-section')].map((s) => s.querySelector('.stack-empty')?.textContent ?? null) : [],
    agoTexts: stack ? [...stack.querySelectorAll('td.cell-ago')].map((td) => td.textContent) : [],
    overflow: body.scrollWidth > body.clientWidth + 1,
  };
});

const screen = (base, body) => fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const putSource = (base, src) => fetch(`${base}/api/config/sources/${src.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(src) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const stub = await startStub();
  ACTIONS['mark-read'] = {
    method: 'POST', url: `http://127.0.0.1:${stub.port}/mark`, body: { id: '{{args.id}}', kind: '{{args.kind}}' },
  };
  const dataDir = makeData();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dataDir, port);
  let browser = null;
  const cleanup = async () => {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server.child);
    stub.srv.close();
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
      let expected502 = 0;
      const ctx = await browser.newContext({ viewport: { width: 601, height: 961 }, deviceScaleFactor: 1.33125 });
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      const cardLoc = page.locator('#grid > [data-card="m365"]');

      for (const [n, src] of [[2, SRC2], [3, SRC3]]) {
        const tag = `${n} sources ${name}`;
        const ids = src.value.sources.map((s) => s.id);
        await putSource(base, src);
        await screen(base, { focus: null });
        if (n === 2) await page.goto(`${base}/`);
        // 1. compact
        let g = await waitFor(`${n} tiles`, async () => {
          const q = await probe(page);
          return q && !q.focused && q.tiles.length === n && q;
        });
        await sleep(300);
        g = await probe(page);
        check(same(g.tiles.map((t) => t[0]), ids), `${tag}: compact shows one tile per source (${g.tiles.map((t) => t[0])})`);
        check(same(g.tiles.map((t) => t[1]), src.value.sources.map((s) => (s.count >= 1000 ? '1k' : String(s.count)))), `${tag}: tile counts (${g.tiles.map((t) => t[1])})`);
        await page.evaluate(() => { for (const t of document.querySelectorAll('.chrome-toast')) t.remove(); });
        await cardLoc.screenshot({ path: path.join(SHOTS, `unread-compact-${n}-${name}.png`) });

        // 2. focused
        await screen(base, { focus: 'm365' });
        g = await waitFor(`${n} sections`, async () => {
          const q = await probe(page);
          return q && q.focused && q.headers.length === n && q;
        });
        await sleep(600); // the focus zoom transition
        g = await probe(page);
        const wantOrder = [];
        ids.forEach((_, i) => { if (i) wantOrder.push('hr'); wantOrder.push(`section:${i}`); });
        check(same(g.order, wantOrder), `${tag}: ${n} sections with a divider between each (${g.order})`);
        check(same(g.headers, src.value.sources.map((s) => `${s.label} ∙ ${s.count}`)), `${tag}: section headers with counts (${g.headers})`);
        check(same(g.rows, ids.map((id) => ORDER[id])), `${tag}: rows newest first per section (${JSON.stringify(g.rows)})`);
        check(g.agoTexts[0] === '3m ago', `${tag}: the -05:00 timestamp reads 3m ago (${g.agoTexts[0]})`);
        check(!g.overflow, `${tag}: nothing overflows the focused card sideways`);
        if (n === 3) check(same(g.empties, [null, null, 'Nothing unread']), `${tag}: the empty source shows its header and the empty text (${g.empties})`);
        await page.evaluate(() => { for (const t of document.querySelectorAll('.chrome-toast')) t.remove(); });
        await cardLoc.screenshot({ path: path.join(SHOTS, `unread-focused-${n}-${name}.png`) });

        // 3. a tap on section 2's first (newest) row resolves to that row
        await page.click('#grid > [data-card="m365"] .stack-section[data-section="1"] tbody tr:first-child td:last-child');
        const toast = await waitFor('the tap toast', async () => {
          const t = await page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');
          return t.includes('tap ') && t;
        }).catch((e) => e.message);
        check(toast.includes('tap m-new https://example.invalid/mail/m-new') && !toast.includes('c-'),
          `${tag}: a tap on section 2's first row resolves to that row (${toast})`);
        await page.evaluate(() => { for (const t of document.querySelectorAll('.chrome-toast')) t.remove(); });

        // 5. no bottom border under each section's last row; the others keep theirs
        const borders = await page.evaluate(() => [...document.querySelectorAll('#grid > [data-card="m365"] .stack-section tbody')]
          .map((tb) => [...tb.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => getComputedStyle(td).borderBottomWidth))));
        const lastOk = borders.every((rows) => rows[rows.length - 1].every((w) => w === '0px'));
        const restOk = borders.every((rows) => rows.slice(0, -1).every((tds) => tds.every((w) => w === '1px')));
        check(borders.length === 2 && lastOk && restOk, `${tag}: last rows have no bottom border, the others 1px (${JSON.stringify(borders.map((r) => r.map((t) => t[0])))})`);

        if (n !== 2) continue;
        // 4. the ✓ on section 2's first row marks that row read
        const rowSel = '#grid > [data-card="m365"] .stack-section[data-section="1"] tbody tr:first-child';
        const sent = [];
        const onReq = (r) => { if (r.method() === 'POST' && r.url().includes('/actions/')) sent.push([r.url(), r.postDataJSON()]); };
        page.on('request', onReq);
        stub.calls.length = 0;
        await page.click(`${rowSel} .cell-action-btn`);
        const dimmed = await waitFor('the pending row', () => page.evaluate((sel) => {
          const tr = document.querySelector(sel);
          const o = tr && tr.classList.contains('pending') ? Number(getComputedStyle(tr).opacity) : 1;
          return o < 1 && o; // (it fades in: the first frames still read 1)
        }, rowSel), 1000).catch((e) => e.message);
        check(Number(dimmed) < 1, `${tag}: the row dims while mark-read runs (opacity ${dimmed})`);
        await waitFor('the stub call', () => stub.calls.length === 1);
        check(same(stub.calls[0], { id: 'm-new', kind: 'email' }), `${tag}: mark-read ran with that row's own id and kind (${JSON.stringify(stub.calls[0])})`);
        check(sent.length === 1 && sent[0][0].endsWith('/api/sources/m365/actions/mark-read') && same(sent[0][1].args, { id: 'm-new', kind: 'email' }) && sent[0][1].item?.id === 'm-new',
          `${tag}: the screen POSTed /actions/mark-read with args {id, kind} and the row as item (${JSON.stringify(sent.map((x) => x[1].args))})`);
        await sleep(STUB_MS + 800);
        const toasts = await page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');
        check(!toasts.includes('tap '), `${tag}: the ✓ ran no row rule (toasts: ${JSON.stringify(toasts)})`);
        check(!/fail|error|500/i.test(toasts), `${tag}: no failure toast after a successful mark-read`);
        // a failing mark-read (section 1's newest chat): the error toasts and the row undims
        const chatSel = '#grid > [data-card="m365"] .stack-section[data-section="0"] tbody tr:first-child';
        stub.failIds.add('c-1on1');
        stub.calls.length = 0;
        await page.evaluate(() => { for (const t of document.querySelectorAll('.chrome-toast')) t.remove(); });
        await page.click(`${chatSel} .cell-action-btn`);
        const dim2 = await waitFor('the pending chat row', () => page.evaluate((sel) => document.querySelector(sel)?.classList.contains('pending'), chatSel), 1000).catch(() => false);
        check(dim2 === true, `${tag}: the chat row dims while its mark-read runs`);
        const failToast = await waitFor('the failure toast', async () => {
          const t = await page.evaluate(() => document.querySelector('.chrome-toasts')?.textContent || '');
          return /500/.test(t) && t;
        }, STUB_MS + 6000).catch((e) => e.message);
        check(/500/.test(failToast), `${tag}: a failed mark-read toasts the error (${failToast})`);
        const undimmed = await page.evaluate((sel) => !document.querySelector(sel).classList.contains('pending'), chatSel);
        check(undimmed && same(stub.calls[0], { id: 'c-1on1', kind: 'oneOnOne' }), `${tag}: the failed row undims (${JSON.stringify(stub.calls[0])})`);
        expected502 += 1; // the browser logs the failed POST's 502 as a console error
        stub.failIds.clear();
        page.off('request', onReq);
        await page.evaluate(() => { for (const t of document.querySelectorAll('.chrome-toast')) t.remove(); });
      }
      await screen(base, { focus: null });
      await ctx.close();
      // Only the failed mark-read's own 502s are expected; anything else is an error.
      for (let i = errors.length - 1; i >= 0 && expected502 > 0; i -= 1) {
        if (/status of 502/.test(errors[i])) {
          errors.splice(i, 1);
          expected502 -= 1;
        }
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
