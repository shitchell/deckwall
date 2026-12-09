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
function setup({ layout = true, replies = [], cardMargin = `${M}px`, extra = [] } = {}) {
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
    return { marginLeft: cardMargin, getPropertyValue: () => '' };
  };
  const sent = [];
  const toasts = [];
  const send = async (method, path, body) => {
    sent.push({ method, path, body: JSON.parse(JSON.stringify(body)) });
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
  s.data.config.dashboards.d.layouts.landscape = { grid: [1, 1], place: { a: [0, 0] } };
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
