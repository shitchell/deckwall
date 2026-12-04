#!/usr/bin/env node
// Theme presets + glass performance check (v0.1 U2), standalone.
//
//   node tests/e2e/perf-glass.mjs
//
// Serves a throwaway data dir (scripts/serve-demo generates its photos) with one
// dashboard: a slideshow crossfading continuously (interval 1 s, fade 1 s) beside
// text cards. On each Chromium build (newest Playwright Chromium, plus Chromium 106
// at ~/.cache/deckwall/c106 when present) it:
//   1. screenshots the 4 built-in presets at 1280x800 -> tests/e2e/out/preset-<id>-<build>.png
//      and checks each one really applied (data-theme, data-card-style, glass blur);
//   2. counts requestAnimationFrame callbacks over 3 s during the crossfade for:
//      midnight (solid cards, no image), glass over a photo, and the same with
//      --glass-blur: 0px, and prints fps plus how many crossfades ran in the window;
//   3. photo fit (photos.fit / photos.letterbox): a slideshow of PORTRAIT photos in a
//      landscape card, in cover, contain+black, contain+transparent and contain+blur
//      -> out/fit-<mode>-<build>.png, plus see-through on a glass card and on a bare
//      dashboard; checks what each mode really rendered and measures crossfade fps;
//   4. fails on any console error.
// Env: CHROMIUM_PATH (only that build), PLAYWRIGHT_CORE, PY, PERF_MS (default 3000),
// PERF_UNCAPPED=1 (launch without vsync / the 60 fps cap, so fps tell apart workloads
// that all reach 60 on this machine).
import { spawn, execFileSync } from 'node:child_process';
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
const PERF_MS = Number(process.env.PERF_MS || 3000);
const PRESETS = ['midnight', 'daylight', 'glass', 'contrast'];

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

async function waitFor(what, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

let failures = 0;
function check(ok, msg) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures += 1;
}

// ---------------------------------------------------------------- data dir

function writeJSON(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-glass-'));
  const c = (p, obj) => writeJSON(path.join(dir, 'config', p), obj);
  c('settings.json', { discovery: { enabled: false }, dashboard: 'perf', theme: 'midnight' });
  c('sources/photos.json', { id: 'photos', kind: 'album', albums: ['photos'], every: '5m' });
  c('sources/num.json', { id: 'num', kind: 'static', value: 42 });
  c('sources/items.json', { id: 'items', kind: 'static', value: ['Milk', 'Bread', 'Call the plumber', 'Water plants'] });
  c('cards/photos.json', {
    id: 'photos', source: 'photos', view: 'slideshow', title: 'Photos',
    options: { interval: '1s', duration: '1s', fit: 'cover' },
  });
  c('cards/num.json', { id: 'num', source: 'num', view: 'bignum', title: 'Answer', options: { unit: 'pts' } });
  c('cards/items.json', { id: 'items', source: 'items', view: 'list', title: 'Shopping' });
  c('sources/note.json', { id: 'note', kind: 'static', value: 'Glass cards blur the background behind them.' });
  c('cards/note.json', { id: 'note', source: 'note', view: 'text', title: 'Note' });
  c('cards/num2.json', { id: 'num2', source: 'num', view: 'bignum', title: 'Again' });
  // Portrait photos for the photo-fit checks: in a landscape card, "contain" leaves
  // empty space left and right for the letterbox.
  const album = path.join(dir, 'albums', 'portrait');
  fs.mkdirSync(album, { recursive: true });
  for (const [name, grad, dot] of [['tall-a', '#ff7e5f-#2b5876', '#ffd166'], ['tall-b', '#43cea2-#185a9d', '#f72585']]) {
    execFileSync('convert', ['-size', '600x1000', `gradient:${grad}`, '-fill', dot,
      '-draw', 'circle 300,330 300,200', '-quality', '80', path.join(album, `${name}.jpg`)]);
  }
  c('sources/portrait.json', { id: 'portrait', kind: 'album', albums: ['portrait'], every: '5m' });
  c('cards/tall.json', {
    id: 'tall', source: 'portrait', view: 'slideshow', title: 'Portrait photos',
    options: { interval: '1s', duration: '1s' },
  });
  const fitPlace = { tall: [0, 0, 3, 3], note: [3, 0, 1, 3] };
  c('dashboards/fit.json', {
    id: 'fit', cards: Object.keys(fitPlace),
    layouts: { landscape: { grid: [4, 3], place: fitPlace }, portrait: { grid: [4, 3], place: fitPlace } },
  });
  c('dashboards/fit-bare.json', {
    id: 'fit-bare', bare: true, cards: ['tall'],
    layouts: { landscape: { grid: [1, 1], place: { tall: [0, 0, 1, 1] } }, portrait: { grid: [1, 1], place: { tall: [0, 0, 1, 1] } } },
  });
  const place = { photos: [0, 0, 2, 2], num: [2, 0, 1, 1], items: [3, 0, 1, 2], note: [2, 1, 1, 1], num2: [0, 2, 4, 1] };
  c('dashboards/perf.json', {
    id: 'perf', cards: Object.keys(place),
    layouts: { landscape: { grid: [4, 3], place }, portrait: { grid: [4, 3], place } },
  });
  return dir;
}

// ---------------------------------------------------------------- server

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

// ---------------------------------------------------------------- page probes

/** What the page actually shows: theme id, card styles, glass blur, background layer. */
function probe(page) {
  return page.evaluate(() => {
    const card = document.querySelector('.card[data-card="num"]');
    const cs = card && getComputedStyle(card);
    const bg = getComputedStyle(document.body, '::before');
    return {
      theme: document.documentElement.dataset.theme,
      cardStyle: card?.dataset.cardStyle,
      backdrop: cs ? (cs.backdropFilter || cs.webkitBackdropFilter || 'none') : null,
      bgImage: bg.backgroundImage,
      bgFilter: bg.filter,
    };
  });
}

/** rAF callbacks over `ms`, and how many crossfades (layer opacity flips) ran meanwhile. */
function measure(page, ms) {
  return page.evaluate((ms) => new Promise((resolve) => {
    let fades = 0;
    const layers = document.querySelectorAll('.view-slideshow > div');
    const last = new Map([...layers].map((l) => [l, l.style.opacity]));
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        const now = m.target.style.opacity;
        if (now === '1' && last.get(m.target) !== '1') fades += 1;
        last.set(m.target, now);
      }
    });
    layers.forEach((l) => mo.observe(l, { attributes: true, attributeFilter: ['style'] }));
    let frames = 0;
    const t0 = performance.now();
    const tick = () => {
      frames += 1;
      const dt = performance.now() - t0;
      if (dt < ms) requestAnimationFrame(tick);
      else {
        mo.disconnect();
        resolve({ frames, ms: dt, fps: (frames * 1000) / dt, fades, layers: layers.length });
      }
    };
    requestAnimationFrame(tick);
  }), ms);
}

// ---------------------------------------------------------------- main

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = makeData();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dataDir, port);
  let browser = null;
  const results = [];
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

  try {
    await waitFor('server', async () => (await fetch(`${base}/api/health`)).ok, 30000).catch((e) => {
      throw new Error(`${e.message}\n${server.log()}`);
    });
    // Glass over a real photo (a user copy of the glass preset), and the same unblurred.
    const glass = await api('GET', '/api/config/themes/glass');
    const photo = 'url("/media/photos/dusk.jpg?size=screen")';
    const vars = { ...glass.vars, '--bg-image': photo };
    await api('PUT', '/api/config/themes/glass-photo', { label: 'Glass over photo', vars });
    await api('PUT', '/api/config/themes/glass-noblur', { label: 'Glass, no blur', vars: { ...vars, '--glass-blur': '0px' } });

    for (const [name, exe] of builds()) {
      const uncapped = process.env.PERF_UNCAPPED ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [];
      browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', ...uncapped] });
      const version = browser.version();
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`${base}/`);
      await waitFor('slideshow', () => page.evaluate(() => document.querySelectorAll('.view-slideshow > div').length === 2));

      const apply = async (id, style) => {
        await api('PATCH', '/api/config/settings', { theme: id });
        await waitFor(`theme ${id}`, async () => {
          const p = await probe(page);
          return p.theme === id && p.cardStyle === style && p;
        });
        await sleep(400); // let the card colour transition settle before a screenshot
        return probe(page);
      };

      console.log(`\n# ${name}: Chromium ${version}`);
      const want = { midnight: 'solid', daylight: 'solid', glass: 'glass', contrast: 'outlined' };
      for (const id of PRESETS) {
        const p = await apply(id, want[id]);
        await page.screenshot({ path: path.join(OUT, `preset-${id}-${name}.png`) });
        check(true, `${id}: data-card-style=${p.cardStyle}, card backdrop-filter=${p.backdrop}`);
        if (id === 'glass') {
          check(/blur\(16px\)/.test(p.backdrop), `glass: card backdrop is blurred (${p.backdrop})`);
          const photo = await page.evaluate(() => {
            const cs = getComputedStyle(document.querySelector('.card[data-card="photos"]'));
            return cs.backdropFilter || cs.webkitBackdropFilter || 'none';
          });
          check(photo === 'none', `glass: no backdrop blur behind the opaque slideshow card (${photo})`);
        }
        if (id === 'glass') check(/gradient/.test(p.bgImage), 'glass: background layer has the gradient');
      }

      for (const [id, style] of [['midnight', 'solid'], ['glass-photo', 'glass'], ['glass-noblur', 'glass']]) {
        const p = await apply(id, style);
        if (id === 'glass-photo') {
          check(/dusk\.jpg/.test(p.bgImage), `glass-photo: background layer shows the photo`);
          await page.screenshot({ path: path.join(OUT, `preset-glass-photo-${name}.png`) });
        }
        await sleep(500);
        const m = await measure(page, PERF_MS);
        results.push({ build: name, version, theme: id, ...m });
        console.log(`perf ${name} ${id}: ${m.fps.toFixed(1)} fps (${m.frames} frames / ${Math.round(m.ms)} ms, ${m.fades} crossfades)`);
        check(m.fades >= 1, `${id}: a crossfade ran during the measurement (${m.fades})`);
      }
      check(await page.evaluate(() => /blur the background/.test(document.querySelector('[data-card="note"]').textContent)), `${name}: note card shows its text`);

      // ---- photo fit: portrait photos in a landscape card, set by the global settings
      await apply('midnight', 'solid');
      await api('PATCH', '/api/config/settings', { dashboard: 'fit' });
      await waitFor('fit dashboard', () => page.evaluate(() => !!document.querySelector('.card[data-card="tall"] .slide-photo')));
      const fitProbe = () => page.evaluate(() => {
        const card = document.querySelector('.card[data-card="tall"]');
        const slide = [...card.querySelectorAll('.slide')].find((l) => l.style.opacity === '1');
        const photo = slide && slide.querySelector('.slide-photo');
        const bd = slide && slide.querySelector('.slide-backdrop');
        const cs = getComputedStyle(card);
        return {
          size: photo && photo.style.backgroundSize,
          img: photo && photo.style.backgroundImage,
          fill: slide && getComputedStyle(slide).backgroundColor,
          backdrop: bd ? { img: bd.style.backgroundImage, filter: getComputedStyle(bd).filter, transform: getComputedStyle(bd).transform } : null,
          letterbox: card.dataset.letterbox || '',
          cardBg: cs.backgroundColor,
          cardBackdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
        };
      });
      const MODES = [
        ['cover', { fit: 'cover', letterbox: 'black' }],
        ['contain-black', { fit: 'contain', letterbox: 'black' }],
        ['contain-transparent', { fit: 'contain', letterbox: 'transparent' }],
        ['contain-blur', { fit: 'contain', letterbox: 'blur' }],
      ];
      // Screenshots under reduced motion: the crossfade becomes a cut, so a shot shows
      // one photo rather than two mid-blend (the show advances every second).
      const shot = async (file) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await sleep(1200);
        await page.screenshot({ path: path.join(OUT, file) });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      };
      const setPhotos = async (photos, ok) => {
        await api('PATCH', '/api/config/settings', { photos });
        const p = await waitFor(`photos ${JSON.stringify(photos)}`, async () => {
          const q = await fitProbe();
          return q.size === (photos.fit === 'cover' ? 'cover' : 'contain') && ok(q) && q;
        });
        return p;
      };
      const fitWant = {
        cover: (q) => !q.backdrop && q.letterbox === '',
        'contain-black': (q) => !q.backdrop && q.letterbox === 'black' && q.fill === 'rgb(0, 0, 0)',
        'contain-transparent': (q) => !q.backdrop && q.letterbox === 'transparent' && q.fill === 'rgba(0, 0, 0, 0)',
        'contain-blur': (q) => !!q.backdrop && /size=thumb/.test(q.backdrop.img) && /blur\(24px\)/.test(q.backdrop.filter),
      };
      for (const [mode, photos] of MODES) {
        const q = await setPhotos(photos, fitWant[mode]);
        check(fitWant[mode](q), `fit ${mode}: ${JSON.stringify(q)}`);
        await shot(`fit-${mode}-${name}.png`);
        const m = await measure(page, PERF_MS);
        results.push({ build: name, version, theme: `fit ${mode}`, ...m });
        console.log(`perf ${name} fit-${mode}: ${m.fps.toFixed(1)} fps (${m.frames} frames / ${Math.round(m.ms)} ms, ${m.fades} crossfades)`);
        check(m.fades >= 1, `fit ${mode}: a crossfade ran during the measurement (${m.fades})`);
      }
      // See-through on a glass card: the card is glass again (tint + backdrop blur).
      await setPhotos({ fit: 'contain', letterbox: 'transparent' }, fitWant['contain-transparent']);
      await api('PATCH', '/api/config/settings', { theme: 'glass-photo' });
      const gq = await waitFor('glass see-through', async () => {
        const q = await fitProbe();
        return /blur/.test(q.cardBackdrop) && q;
      }).catch(() => fitProbe());
      check(/blur/.test(gq.cardBackdrop), `fit see-through on glass: the card is glass (${gq.cardBg}, ${gq.cardBackdrop})`);
      await shot(`fit-contain-transparent-glass-${name}.png`);
      // ...and on a bare dashboard the dashboard background shows through.
      await api('PATCH', '/api/config/settings', { dashboard: 'fit-bare' });
      await waitFor('bare fit dashboard', () => page.evaluate(() => document.body.classList.contains('bare')));
      const bq = await waitFor('bare see-through', async () => {
        const q = await fitProbe();
        return q.cardBg === 'rgba(0, 0, 0, 0)' && q;
      });
      check(bq.cardBackdrop === 'none', `fit see-through on bare: card transparent, no backdrop blur (${bq.cardBg}, ${bq.cardBackdrop})`);
      await shot(`fit-contain-transparent-bare-${name}.png`);
      await setPhotos({ fit: 'contain', letterbox: 'blur' }, fitWant['contain-blur']);
      await shot(`fit-contain-blur-bare-${name}.png`);
      await api('PATCH', '/api/config/settings', { dashboard: 'perf', photos: null, theme: 'midnight' });

      check(errors.length === 0, `${name}: no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await browser.close();
      browser = null;
    }
  } finally {
    await cleanup();
  }
  console.log('\n| build | theme | fps | frames | crossfades |\n|---|---|---|---|---|');
  for (const r of results) console.log(`| ${r.build} (${r.version}) | ${r.theme} | ${r.fps.toFixed(1)} | ${r.frames} | ${r.fades} |`);
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
