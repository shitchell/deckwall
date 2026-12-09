// Layout edit mode's DOM side (editmode.js) on the fake DOM: a failed save, re-renders
// mid-edit (reapply), rotation, and the grid box a drag measures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();

// Events: fakedom's addEventListener is a no-op; give elements and the document real ones.
const proto = Object.getPrototypeOf(doc.createElement('div'));
function listen(type, fn) {
  if (!this.__on) this.__on = {};
  (this.__on[type] ||= []).push(fn);
}
function unlisten(type, fn) {
  if (this.__on && this.__on[type]) this.__on[type] = this.__on[type].filter((f) => f !== fn);
}
function fire(target, type, ev = {}) {
  const e = { type, pointerType: 'touch', buttons: 1, preventDefault() {}, cancelable: true, ...ev };
  for (const fn of [...((target.__on && target.__on[type]) || [])]) fn(e);
  return e;
}
proto.addEventListener = listen;
proto.removeEventListener = unlisten;
proto.setPointerCapture = () => {};
proto.getBoundingClientRect = function () {
  return this.__rect || { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
};
doc.addEventListener = listen;
doc.removeEventListener = unlisten;
doc.querySelectorAll = () => [];
globalThis.window = { addEventListener() {}, innerWidth: 410, innerHeight: 410 };
globalThis.requestAnimationFrame = () => 0;

const { createEditMode } = await import('../../app/ui/js/editmode.js');

const tick = () => new Promise((r) => setImmediate(r));

/**
 * The server's dashboard layout check (app/config.py _validate_layout), ported: every PUT
 * the editor sends goes through it, and an invalid one is recorded in INVALID (checked by
 * the last test) and rejected, as the server would (422).
 */
const INVALID = [];
function layoutErrors(dash) {
  const errs = [];
  const isInt = (n) => Number.isInteger(n);
  if (!Array.isArray(dash.cards) || !dash.cards.every((c) => typeof c === 'string')) errs.push('cards must be a list of card ids');
  if (dash.layouts === undefined) return errs;
  if (!dash.layouts || typeof dash.layouts !== 'object' || Array.isArray(dash.layouts)) return [...errs, 'layouts must be an object'];
  for (const [name, lay] of Object.entries(dash.layouts)) {
    if (!lay || typeof lay !== 'object') {
      errs.push(`layouts.${name} must be an object`);
      continue;
    }
    const g = lay.grid;
    if (!(Array.isArray(g) && g.length === 2 && g.every((n) => isInt(n) && n > 0))) {
      errs.push(`layouts.${name}.grid must be [cols, rows] (positive ints)`);
      continue;
    }
    const place = lay.place === undefined ? {} : lay.place;
    if (!place || typeof place !== 'object' || Array.isArray(place)) {
      errs.push(`layouts.${name}.place must be an object`);
      continue;
    }
    for (const [card, q] of Object.entries(place)) {
      const where = `layouts.${name}.place.${card}`;
      if (!(Array.isArray(q) && q.length === 4 && q.every(isInt))) {
        errs.push(`${where} must be [col, row, colspan, rowspan]`);
        continue;
      }
      const [c, r, cs, rs] = q;
      if (c < 0 || r < 0 || cs < 1 || rs < 1 || c + cs > g[0] || r + rs > g[1]) errs.push(`${where} is outside the ${g[0]}x${g[1]} grid`);
    }
  }
  return errs;
}

// A 410 x 410 grid at (0, 0) with 5 px padding (--gap 10): a 4 x 4 grid has a 100 px pitch,
// and a card at [c, r, 1, 1] is the 90 px square at 10 + 100c, 10 + 100r.
const PAD = 5;
const M = 5;
const rectAt = ([c, r, cs, rs]) => {
  const left = PAD + c * 100 + M;
  const top = PAD + r * 100 + M;
  return { left, top, width: cs * 100 - 2 * M, height: rs * 100 - 2 * M, right: left + cs * 100 - 2 * M, bottom: top + rs * 100 - 2 * M };
};

/**
 * An edit mode over dashboard `d` with cards a and b. `layout`: false = autoflow (no
 * layouts). `send` replies with `replies` in turn (an Error rejects). `cardMargin`: what
 * getComputedStyle says a card's marginLeft is.
 */
function setup({ layout = true, replies = [], cardMargin = `${M}px`, extra = [], rootStyle = {} } = {}) {
  const place = { a: [0, 0, 1, 1], b: [2, 2, 1, 1] };
  const ids = ['a', 'b', ...extra]; // `extra`: cards on the dashboard with no place
  const dash = layout ? { id: 'd', cards: ids, layouts: { portrait: { grid: [4, 4], place } } } : { id: 'd', cards: ids };
  const cardCfg = Object.fromEntries(ids.map((k) => [k, { id: k, title: k.toUpperCase() }]));
  const data = { config: { settings: {}, dashboards: { d: dash }, cards: cardCfg } };
  let orientation = 'portrait';
  const store = {
    get: (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data),
    set: (p, v) => {
      const ks = p.split('.');
      const last = ks.pop();
      ks.reduce((o, k) => o[k], data)[last] = v;
    },
    context: () => ({ orientation }),
  };
  const grid = doc.createElement('div');
  grid.id = 'grid';
  grid.__rect = { left: 0, top: 0, width: 410, height: 410, right: 410, bottom: 410 };
  const cards = {};
  for (const id of ['a', 'b']) {
    cards[id] = doc.createElement('div');
    cards[id].className = 'card';
    cards[id].__rect = rectAt(place[id]);
    grid.appendChild(cards[id]);
  }
  grid.querySelector = () => cards.a; // what box() used to read the margin from
  const counts = { gridRect: 0, gridStyle: 0 };
  const gridRect = grid.getBoundingClientRect;
  grid.getBoundingClientRect = function () {
    counts.gridRect += 1;
    return gridRect.call(this);
  };
  globalThis.getComputedStyle = (el) => {
    if (el === grid) {
      counts.gridStyle += 1;
      return { paddingLeft: `${PAD}px`, gridTemplateColumns: '100px 100px 100px 100px', getPropertyValue: () => '' };
    }
    if (el === doc.documentElement) return { getPropertyValue: (k) => rootStyle[k] || '' };
    return { marginLeft: cardMargin, getPropertyValue: () => '' };
  };
  const sent = [];
  const toasts = [];
  const send = async (method, path, body) => {
    sent.push({ method, path, body: JSON.parse(JSON.stringify(body)) });
    const errs = layoutErrors(body);
    if (errs.length) {
      INVALID.push(errs.join('; '));
      throw new Error(`HTTP 422: ${errs.join('; ')}`);
    }
    const r = replies.shift();
    if (r instanceof Error) throw r;
    return r || { ok: true };
  };
  const em = createEditMode({
    store, send, toast: (m) => toasts.push(m), grid, cardEl: (id) => cards[id], openSheet: () => {}, currentDashboard: () => 'd',
  });
  const frame = doc.body.children.filter((e) => e.classList.contains('edit-frame')).pop(); // this setup's
  const edge = (side) => frame.children.find((e) => e.dataset.edge === side);
  const pe = (x, y, extra = {}) => ({ pointerId: 1, clientX: x, clientY: y, ...extra });
  /** A long-press drag handed over at (x, y), moved by each [dx, dy] in turn, released. */
  async function handoffDrag(x, y, moves, { release = true } = {}) {
    em.enter('a', { pointerId: 1, x, y });
    for (const [dx, dy] of moves) fire(doc, 'pointermove', pe(x + dx, y + dy));
    if (release) {
      const [dx, dy] = moves[moves.length - 1];
      fire(doc, 'pointerup', pe(x + dx, y + dy));
    }
    await tick();
  }
  /** Drag `side` edge of the card in edit mode from (x0, y0) to (x, y) and release. */
  async function resize(side, [x0, y0], [x, y]) {
    const e = edge(side);
    fire(e, 'pointerdown', pe(x0, y0));
    fire(e, 'pointermove', pe(x, y));
    fire(e, 'pointerup', pe(x, y));
    await tick();
  }
  const bar = doc.body.children.filter((e) => e.classList.contains('edit-bar')).pop();
  const scrim = doc.body.children.filter((e) => e.classList.contains('edit-scrim')).pop();
  const find = (root, pred) => {
    for (const c of root.children) {
      if (pred(c)) return c;
      const f = find(c, pred);
      if (f) return f;
    }
    return null;
  };
  const byClass = (cls) => find(bar, (e) => e.classList.contains(cls));
  const click = (cls) => fire(byClass(cls), 'click');
  const chip = (cid) => find(bar, (e) => e.classList.contains('edit-chip') && e.dataset.card === cid);
  /** The app re-renders from the store: a newly placed card gets an element. */
  const render = (cid) => {
    if (cid && !cards[cid]) {
      cards[cid] = doc.createElement('div');
      cards[cid].className = 'card';
      cards[cid].__rect = rectAt(data.config.dashboards.d.layouts.portrait.place[cid]);
    }
    em.reapply();
  };
  return {
    em, store, data, grid, cards, sent, toasts, counts, edge, pe, handoffDrag, resize, bar, scrim, byClass, click, chip, render,
    rotate: (o) => (orientation = o),
  };
}

test('a failed save puts the edited place back too, so a later save does not persist the unsaved layout', async () => {
  const s = setup({ replies: [new Error('offline')] });
  // Long-press a (centre 55, 55) and drag one column right: a -> [1, 0]; the PUT fails.
  await s.handoffDrag(55, 55, [[100, 0]]);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.a, [1, 0, 1, 1]);
  assert.match(s.toasts.join(' '), /layout not saved/);
  assert.deepEqual(s.data.config.dashboards.d.layouts.portrait.place.a, [0, 0, 1, 1], 'the store is restored');
  // Still in edit mode: widen a by its right edge to column 1. It must start from the
  // saved [0, 0], not the unsaved [1, 0].
  await s.resize('right', [100, 55], [150, 55]);
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.sent[1].body.layouts.portrait.place.a, [0, 0, 2, 1]);
});

test('a re-render mid-edit (fixed layout): reapply puts the edited placement and grid back', async () => {
  const s = setup();
  s.em.enter('a');
  // renderAll from the stored layout, as after a config event: here it wipes the placement.
  s.cards.a.style.gridColumn = '';
  s.grid.style.gridTemplateColumns = '';
  s.em.reapply();
  assert.equal(s.cards.a.style.gridColumn, '1 / span 1');
  assert.equal(s.grid.style.gridTemplateColumns, 'repeat(4, minmax(0, 1fr))');
});

test('an autoflow dashboard mid-move: a re-render does not bring autoflow back under the finger', async () => {
  const s = setup({ layout: false });
  s.em.enter('a', { pointerId: 1, x: 55, y: 55 });
  fire(doc, 'pointermove', s.pe(55, 155)); // a move drag is in progress
  // renderAll: the dashboard has no layout yet (the frozen one exists only in the editor),
  // so it restores autoflow and clears the templates and the cards' placements.
  s.grid.classList.add('autoflow');
  s.grid.style.gridTemplateColumns = '';
  s.grid.style.gridTemplateRows = '';
  s.cards.a.style.gridColumn = '';
  s.cards.a.style.gridRow = '';
  s.cards.b.style.gridColumn = '';
  s.em.reapply();
  assert.ok(!s.grid.classList.contains('autoflow'), 'the frozen layout stays applied');
  assert.match(s.grid.style.gridTemplateColumns, /^repeat\(\d+, minmax\(0, 1fr\)\)$/);
  assert.match(s.grid.style.gridTemplateRows, /^repeat\(\d+, minmax\(0, 1fr\)\)$/);
  assert.equal(s.cards.a.style.gridColumn, '1 / span 1', 'the moved card keeps its base place (the drag is a transform)');
  assert.equal(s.cards.a.style.gridRow, '1 / span 1');
  assert.ok(s.cards.b.style.gridColumn, 'the other cards are placed too');
  // ...and the drop still lands where it was previewed.
  fire(doc, 'pointerup', s.pe(55, 155));
  await tick();
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.a, [0, 1, 1, 1]);
});

test('a rotation mid-edit leaves edit mode instead of re-applying the old orientation', () => {
  const s = setup();
  s.em.enter('a');
  assert.equal(s.em.active(), 'a');
  s.rotate('landscape');
  s.em.reapply();
  assert.equal(s.em.active(), null);
  assert.ok(!doc.body.classList.contains('editing'));
});

test('a card with its own margin does not skew the drop: the margin is the padding by construction', async () => {
  // getComputedStyle says the card's margin is 40 px (an inline style); the real one is 5.
  const s = setup({ cardMargin: '40px' });
  // Drag 60 px right: the card's corner goes from 5 to 65, 0.6 of a cell: column 1.
  await s.handoffDrag(55, 55, [[60, 0]]);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.a, [1, 0, 1, 1]);
});

test('a drag measures the grid once, not on every pointermove', async () => {
  const s = setup();
  s.em.enter('a', { pointerId: 1, x: 55, y: 55 });
  fire(doc, 'pointermove', s.pe(70, 55)); // past the slop: the card moves
  s.counts.gridRect = s.counts.gridStyle = 0;
  for (let i = 1; i <= 5; i++) fire(doc, 'pointermove', s.pe(70 + 20 * i, 55));
  assert.equal(s.counts.gridRect + s.counts.gridStyle, 0, `move: ${JSON.stringify(s.counts)}`);
  fire(doc, 'pointerup', s.pe(170, 55));
  await tick();
  // A resize too: measured at pointerdown only.
  const e = s.edge('bottom');
  fire(e, 'pointerdown', s.pe(55, 100));
  s.counts.gridRect = s.counts.gridStyle = 0;
  for (let i = 1; i <= 5; i++) fire(e, 'pointermove', s.pe(55, 100 + 30 * i));
  assert.equal(s.counts.gridRect + s.counts.gridStyle, 0, `resize: ${JSON.stringify(s.counts)}`);
  fire(e, 'pointerup', s.pe(55, 250));
});

test('a handed-over long-press moves nothing until the finger has moved TAP_SLOP_PX from the handoff point', async () => {
  // The handoff point is where the finger is when the long-press fires (actions.js passes
  // the gesture's cx, cy); jitter of a few px around it after that is not a drag.
  const s = setup();
  await s.handoffDrag(63, 55, [[3, 0], [-3, 2], [2, -3], [0, 0]]);
  assert.equal(s.sent.length, 0, 'nothing saved');
  assert.equal(s.cards.a.style.transform || '', '', 'the card did not move');
  assert.equal(s.em.active(), 'a', 'plain edit mode');
});

// ---- the toolbar: the tray, Remove, the grid size, automatic layout ----------------

test('a card with no place is in the tray (open on entry); a tap places it at the first free spot and selects it', async () => {
  const s = setup({ extra: ['c'] });
  s.em.enter(null);
  assert.equal(s.em.editing(), true);
  assert.equal(s.em.active(), null, 'no card selected');
  assert.equal(s.bar.hidden, false);
  assert.match(s.byClass('edit-tray-btn').textContent, /Cards 1/);
  const c = s.chip('c');
  assert.ok(c, 'the tray lists c');
  assert.equal(c.textContent, 'C');
  fire(c, 'pointerdown', s.pe(300, 380));
  fire(c, 'pointerup', s.pe(302, 380)); // a tap
  await tick();
  // Its natural size: an autoflow cell (2 columns of 200 px; 22vh = 90.2 px + 10) = 2 x 1
  // tracks; the first free spot row by row is [1, 0].
  assert.equal(s.sent.length, 1);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.c, [1, 0, 2, 1]);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.a, [0, 0, 1, 1], 'the others are kept');
  s.render('c');
  assert.equal(s.em.active(), 'c', 'the placed card is selected once drawn');
  assert.match(s.byClass('edit-tray-btn').textContent, /Cards 0/);
});

test('a tray card dragged onto the grid lands where the preview showed; onto a card it is refused', async () => {
  const s = setup({ extra: ['c'] });
  s.em.enter(null);
  const c = s.chip('c');
  // Size 2 x 1, centred on the finger: at (255, 355) its top-left is the cell under
  // (205, 355) = [2, 3].
  fire(c, 'pointerdown', s.pe(300, 400));
  fire(c, 'pointermove', s.pe(255, 355));
  assert.ok(s.bar.classList.contains('dragging'));
  fire(c, 'pointerup', s.pe(255, 355));
  await tick();
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.c, [2, 3, 2, 1]);
  // Remove it again, and drop it on b: refused, nothing saved.
  s.render('c');
  s.click('edit-remove');
  await tick();
  assert.equal(s.sent.length, 2);
  const c2 = s.chip('c');
  fire(c2, 'pointerdown', s.pe(300, 400));
  fire(c2, 'pointermove', s.pe(305, 255)); // top-left on b (2, 2)
  fire(c2, 'pointerup', s.pe(305, 255));
  await tick();
  assert.equal(s.sent.length, 2, 'nothing saved');
  assert.match(s.toasts.join(' '), /no room there/);
});

test('Remove takes the selected card off the layout: it stays in cards and goes back to the tray', async () => {
  const s = setup();
  s.em.enter('a');
  assert.equal(s.byClass('edit-remove').disabled, false);
  s.click('edit-remove');
  await tick();
  const body = s.sent[0].body;
  assert.ok(!('a' in body.layouts.portrait.place));
  assert.deepEqual(body.cards, ['a', 'b']);
  assert.equal(s.em.active(), null);
  assert.equal(s.em.editing(), true);
  assert.ok(s.chip('a'), 'a is in the tray');
  assert.equal(s.byClass('edit-remove').disabled, true, 'nothing selected to remove');
});

test('Grid steppers: growing keeps every place; a shrink that would cut a card is refused with a toast', async () => {
  const s = setup();
  s.em.enter(null);
  s.click('edit-grid-btn');
  const stepBtn = (k) => s.bar.children[0].children.map((w) => w.children || []).flat().find((b) => b.dataset && b.dataset.step === k);
  fire(stepBtn('1+'), 'click');
  await tick();
  assert.deepEqual(s.sent[0].body.layouts.portrait.grid, [4, 5]);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place, { a: [0, 0, 1, 1], b: [2, 2, 1, 1] });
  assert.equal(s.grid.style.gridTemplateRows, 'repeat(5, minmax(0, 1fr))');
  fire(stepBtn('0-'), 'click'); // column 3 is empty: fine
  await tick();
  assert.deepEqual(s.sent[1].body.layouts.portrait.grid, [3, 5]);
  fire(stepBtn('0-'), 'click'); // b uses column 2
  await tick();
  assert.equal(s.sent.length, 2, 'refused');
  assert.match(s.toasts.join(' '), /B uses the last column/);
});

test('Auto…: an in-page prompt, then the layout is deleted and edit mode ends', async () => {
  const s = setup();
  s.em.enter('a');
  assert.equal(s.byClass('edit-auto-btn').textContent, 'Auto…');
  s.click('edit-auto-btn');
  assert.ok(s.byClass('edit-auto-yes'), 'the prompt');
  assert.match(s.bar.children[0].textContent, /undo/i);
  assert.equal(s.sent.length, 0, 'not before the prompt is answered');
  s.click('edit-auto-yes');
  await tick();
  assert.equal(s.sent.length, 1);
  assert.ok(!('layouts' in s.sent[0].body), 'no layouts left');
  assert.equal(s.em.editing(), false);
  assert.ok(!('layouts' in s.data.config.dashboards.d));
});

test('Auto… keeps the other orientation, and a failed PUT puts the layout back', async () => {
  const s = setup({ replies: [new Error('offline')] });
  s.data.config.dashboards.d.layouts.landscape = { grid: [1, 1], place: { a: [0, 0, 1, 1] } };
  s.em.enter(null);
  s.click('edit-auto-btn');
  s.click('edit-auto-yes');
  await tick();
  assert.deepEqual(Object.keys(s.sent[0].body.layouts), ['landscape']);
  assert.ok(s.data.config.dashboards.d.layouts.portrait, 'restored');
  assert.match(s.toasts.join(' '), /layout not saved/);
});

test('an autoflow dashboard: Create layout saves the layout frozen from the screen', async () => {
  const s = setup({ layout: false });
  s.em.enter(null);
  assert.equal(s.byClass('edit-auto-btn').textContent, 'Create layout');
  s.click('edit-auto-btn');
  await tick();
  assert.deepEqual(s.sent[0].body.layouts.portrait, { grid: [4, 3], place: { a: [0, 0, 1, 1], b: [2, 2, 1, 1] } });
  assert.equal(s.byClass('edit-auto-btn').textContent, 'Auto…');
});

test('a tap through the scrim selects the card under it; on empty space it leaves', () => {
  const s = setup();
  s.em.enter('a');
  fire(s.scrim, 'pointerdown', s.pe(255, 255));
  fire(s.scrim, 'pointerup', s.pe(255, 255));
  assert.equal(s.em.active(), 'b');
  fire(s.scrim, 'pointerdown', s.pe(355, 55));
  fire(s.scrim, 'pointerup', s.pe(355, 55));
  assert.equal(s.em.editing(), false);
});

test('places of ids not in cards are saved back untouched', async () => {
  const s = setup();
  s.data.config.dashboards.d.layouts.portrait.place.gone = [3, 3, 1, 1];
  s.em.enter('a');
  await s.resize('right', [100, 55], [150, 55]);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.gone, [3, 3, 1, 1]);
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.a, [0, 0, 2, 1]);
});

test('a re-render after a dashboard switch ends edit mode', () => {
  const s = setup();
  s.em.enter('a');
  s.data.config.dashboards.e = { id: 'e', cards: ['a'] };
  // currentDashboard() is fixed at 'd' in setup; a second edit mode reads a changing one.
  let dash = 'd';
  const em = createEditMode({
    store: { get: s.store.get, set: s.store.set, context: () => ({ orientation: 'portrait' }) },
    send: async () => ({}), toast: () => {}, grid: s.grid, cardEl: (k) => s.cards[k], openSheet: () => {}, currentDashboard: () => dash,
  });
  em.enter('a');
  assert.equal(em.editing(), true);
  dash = 'e';
  em.reapply();
  assert.equal(em.editing(), false);
});

// ---- review findings (regressions) ------------------------------------------------

const stepBtnOf = (s) => (k) => s.bar.children[0].children.map((w) => w.children || []).flat().find((b) => b.dataset && b.dataset.step === k);
const deferred = () => {
  let resolve;
  let reject;
  const p = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  p.catch(() => {});
  return { p, resolve, reject };
};
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

test('the other orientation: another screen changed it mid-edit; a save here keeps that change', async () => {
  const s = setup();
  s.data.config.dashboards.d.layouts.landscape = { grid: [2, 2], place: { a: [0, 0, 1, 1] } };
  s.em.enter(null);
  const cur = s.data.config.dashboards.d;
  s.data.config.dashboards.d = { ...cur, layouts: { ...cur.layouts, landscape: { grid: [6, 6], place: { a: [1, 1, 2, 2] } } } };
  s.em.reapply(); // the SSE update re-renders
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1+'), 'click');
  await settle();
  assert.deepEqual(s.sent[0].body.layouts.landscape, { grid: [6, 6], place: { a: [1, 1, 2, 2] } });
  assert.deepEqual(s.sent[0].body.layouts.portrait.grid, [4, 5]);
});

test('Auto… deletes only this orientation, keeping another screen\'s newer landscape layout', async () => {
  const s = setup();
  s.em.enter(null);
  const cur = s.data.config.dashboards.d;
  s.data.config.dashboards.d = { ...cur, layouts: { ...cur.layouts, landscape: { grid: [3, 3], place: {} } } };
  s.em.reapply();
  s.click('edit-auto-btn');
  s.click('edit-auto-yes');
  await settle();
  assert.deepEqual(s.sent[0].body.layouts, { landscape: { grid: [3, 3], place: {} } });
});

test('two quick saves that both fail: back to the last confirmed layout, and the second is not sent on top of the first', async () => {
  const A = deferred();
  const B = deferred();
  const s = setup({ replies: [A.p, B.p] });
  s.em.enter(null);
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1+'), 'click'); // A: 4 x 5
  fire(stepBtnOf(s)('1+'), 'click'); // B: 4 x 6 (built on A)
  await settle();
  assert.equal(s.sent.length, 1, 'saves are sent one at a time');
  A.reject(new Error('restart'));
  await settle();
  B.reject(new Error('restart'));
  await settle();
  assert.deepEqual(s.data.config.dashboards.d.layouts.portrait.grid, [4, 4], 'the store is the confirmed layout');
  assert.equal(s.byClass('edit-grid-btn').textContent, 'Grid 4×4');
  assert.equal(s.sent.length, 1, 'B was built on the failed A: not sent');
  fire(stepBtnOf(s)('0+'), 'click'); // the next save starts from the confirmed 4 x 4
  await settle();
  assert.deepEqual(s.sent[1].body.layouts.portrait.grid, [5, 4]);
});

test('a save that succeeds after one that failed: rolls back to the last success, not to the start', async () => {
  const B = deferred();
  const s = setup({ replies: [{ ok: true }, B.p] });
  s.em.enter(null);
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1+'), 'click'); // A: 4 x 5, succeeds
  await settle();
  fire(stepBtnOf(s)('1+'), 'click'); // B: 4 x 6, fails
  await settle();
  B.reject(new Error('offline'));
  await settle();
  assert.deepEqual(s.data.config.dashboards.d.layouts.portrait.grid, [4, 5]);
  assert.equal(s.byClass('edit-grid-btn').textContent, 'Grid 4×5');
});

test('Auto… goes through the same queue: a failure restores the layout', async () => {
  const A = deferred();
  const s = setup({ replies: [A.p, new Error('offline')] });
  s.em.enter(null);
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1+'), 'click'); // A in flight
  s.click('edit-auto-btn');
  s.click('edit-auto-yes');
  await settle();
  assert.equal(s.sent.length, 1, 'Auto waits for A');
  A.resolve({ ok: true });
  await settle();
  assert.equal(s.sent.length, 2);
  assert.ok(!('layouts' in s.sent[1].body));
  assert.deepEqual(s.data.config.dashboards.d.layouts.portrait.grid, [4, 5], 'restored to the confirmed A');
});

test('an external change to the dashboard during a save is kept by the next save', async () => {
  const A = deferred();
  const s = setup({ replies: [A.p] });
  s.em.enter(null);
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1+'), 'click'); // PUT in flight
  const cur = s.data.config.dashboards.d;
  s.data.config.dashboards.d = { ...cur, cards: [...cur.cards, 'z'] }; // another screen adds z
  s.em.reapply();
  A.resolve({ ok: true });
  await settle();
  fire(stepBtnOf(s)('1+'), 'click');
  await settle();
  assert.deepEqual(s.sent[1].body.cards, ['a', 'b', 'z']);
});

test('a place for an id not in cards is listed under Missing and blocks a cutting shrink (no invalid PUT); Remove clears it', async () => {
  const s = setup();
  s.data.config.dashboards.d.layouts.portrait.place.gone = [3, 3, 1, 1];
  s.em.enter(null);
  assert.ok(s.chip('gone') === null, 'not a placeable chip');
  const missing = s.byClass('edit-missing');
  assert.ok(missing, 'the tray has a Missing section');
  assert.match(missing.textContent, /gone/);
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1-'), 'click');
  await settle();
  assert.equal(s.sent.length, 0, 'refused here, not by the server');
  assert.match(s.toasts.join(' '), /gone.*Missing/);
  s.click('edit-tray-btn');
  const rm = s.bar.querySelectorAll('.edit-missing-remove').find((b) => b.dataset.card === 'gone');
  fire(rm, 'click');
  await settle();
  assert.ok(!('gone' in s.sent[0].body.layouts.portrait.place));
  s.click('edit-grid-btn');
  fire(stepBtnOf(s)('1-'), 'click');
  await settle();
  assert.deepEqual(s.sent[1].body.layouts.portrait.grid, [4, 3]);
});

test('a ghost card (in cards, its card deleted) is under Missing and can be removed; firstFree still avoids it until then', async () => {
  const s = setup();
  s.data.config.dashboards.d.cards.push('ghost');
  s.data.config.dashboards.d.layouts.portrait.place.ghost = [3, 3, 1, 1];
  s.em.enter(null);
  assert.match(s.byClass('edit-missing').textContent, /ghost/);
  const rm = s.bar.querySelectorAll('.edit-missing-remove').find((b) => b.dataset.card === 'ghost');
  fire(rm, 'click');
  await settle();
  assert.ok(!('ghost' in s.sent[0].body.layouts.portrait.place));
  assert.deepEqual(s.sent[0].body.cards, ['a', 'b', 'ghost'], 'cards is left alone');
});

test('a rule-hidden card is not selected by a scrim tap', () => {
  const s = setup();
  s.cards.b.hidden = true;
  s.em.enter('a');
  fire(s.scrim, 'pointerdown', s.pe(255, 255));
  fire(s.scrim, 'pointerup', s.pe(255, 255));
  assert.notEqual(s.em.active(), 'b');
});

test('a tap on the selected card does not leave edit mode', () => {
  const s = setup();
  s.em.enter('a');
  fire(s.scrim, 'pointerdown', s.pe(55, 55));
  fire(s.scrim, 'pointerup', s.pe(55, 55));
  assert.equal(s.em.editing(), true);
  assert.equal(s.em.active(), 'a');
});

test('a card removed from cards and re-added mid-edit gets its place back (not a tray card drawn twice)', () => {
  const s = setup();
  s.em.enter(null);
  s.data.config.dashboards.d = { ...s.data.config.dashboards.d, cards: ['a'] };
  s.em.reapply();
  s.data.config.dashboards.d = { ...s.data.config.dashboards.d, cards: ['a', 'b'] };
  s.em.reapply();
  assert.equal(s.chip('b'), null);
  assert.match(s.byClass('edit-tray-btn').textContent, /Cards 0/);
});

test('a re-added card whose old place now overlaps another goes to the tray', async () => {
  const s = setup();
  s.em.enter(null);
  s.data.config.dashboards.d = { ...s.data.config.dashboards.d, cards: ['a'] };
  s.em.reapply();
  // a grows over b's old place while b is gone
  s.em.enter('a');
  await s.resize('right', [100, 55], [355, 255]);
  await s.resize('bottom', [55, 100], [55, 355]);
  s.data.config.dashboards.d = { ...s.data.config.dashboards.d, cards: ['a', 'b'] };
  s.em.reapply();
  assert.ok(s.chip('b'), 'b is in the tray');
});

test('tray: on a scrollable tray a vertical swipe scrolls (no placement); a horizontal drag places', async () => {
  const s = setup({ extra: ['c'] });
  s.em.enter(null);
  const panel = s.bar.children[0];
  panel.clientHeight = 50;
  panel.scrollHeight = 200;
  const c = s.chip('c');
  fire(c, 'pointerdown', s.pe(300, 380));
  fire(c, 'pointermove', s.pe(300, 340)); // vertical, quick: a scroll
  const tm = fire(c, 'touchmove', { cancelable: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  assert.ok(!tm.defaultPrevented, 'the scroll is not blocked');
  fire(c, 'pointercancel', s.pe(300, 340)); // the browser took it
  await settle();
  assert.equal(s.sent.length, 0);
  assert.ok(!s.bar.classList.contains('dragging'));
  // horizontal first: a drag
  fire(c, 'pointerdown', s.pe(300, 380));
  fire(c, 'pointermove', s.pe(260, 378));
  const tm2 = fire(c, 'touchmove', { cancelable: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  assert.ok(tm2.defaultPrevented, 'a drag holds the touch');
  fire(c, 'pointermove', s.pe(255, 355));
  fire(c, 'pointerup', s.pe(255, 355));
  await settle();
  assert.deepEqual(s.sent[0].body.layouts.portrait.place.c, [2, 3, 2, 1]);
});

test('tray: a release over the toolbar cancels the drag; lostpointercapture ends it', async () => {
  const s = setup({ extra: ['c'] });
  s.em.enter(null);
  s.bar.__rect = { left: 0, top: 350, width: 410, height: 60, right: 410, bottom: 410 };
  const c = s.chip('c');
  fire(c, 'pointerdown', s.pe(300, 380));
  fire(c, 'pointermove', s.pe(255, 255));
  fire(c, 'pointermove', s.pe(300, 390));
  fire(c, 'pointerup', s.pe(300, 390));
  await settle();
  assert.equal(s.sent.length, 0, 'not placed');
  assert.ok(!/no room/.test(s.toasts.join(' ')));
  fire(c, 'pointerdown', s.pe(300, 380));
  fire(c, 'pointermove', s.pe(255, 255));
  fire(c, 'lostpointercapture', s.pe(255, 255));
  assert.ok(!s.bar.classList.contains('dragging'));
  fire(c, 'pointerup', s.pe(255, 255));
  await settle();
  assert.equal(s.sent.length, 0);
});

test('natural size from the theme: --auto-cols and --auto-row (px and vh) are read', async () => {
  for (const [row, want] of [['190px', [2, 2]], ['45vh', [2, 2]], ['40px', [2, 1]]]) {
    const s = setup({ extra: ['c'], rootStyle: { '--auto-cols': '2', '--auto-row': row } });
    s.data.config.dashboards.d.layouts.portrait.place = { a: [0, 0, 1, 1] };
    s.em.enter(null);
    const c = s.chip('c');
    fire(c, 'pointerdown', s.pe(300, 380));
    fire(c, 'pointerup', s.pe(300, 380));
    await settle();
    assert.deepEqual(s.sent[0].body.layouts.portrait.place.c.slice(2), want, row);
  }
});

test('Create layout: the toast comes after the PUT succeeded', async () => {
  const A = deferred();
  const s = setup({ layout: false, replies: [A.p] });
  s.em.enter(null);
  s.click('edit-auto-btn');
  await settle();
  assert.ok(!s.toasts.some((t) => /created/.test(t)), 'not yet');
  A.resolve({ ok: true });
  await settle();
  assert.ok(s.toasts.some((t) => /created/.test(t)));
});

test('the toolbar: a tap on its empty strip flips it between bottom and top', () => {
  const s = setup();
  s.em.enter(null);
  const top0 = s.bar.classList.contains('top');
  fire(s.bar, 'pointerup', { ...s.pe(5, 400), target: s.bar });
  assert.equal(s.bar.classList.contains('top'), !top0);
  fire(s.bar, 'pointerup', { ...s.pe(5, 400), target: s.bar });
  assert.equal(s.bar.classList.contains('top'), top0);
});

test('no test sent a layout the server would reject', () => {
  assert.deepEqual(INVALID, []);
});
