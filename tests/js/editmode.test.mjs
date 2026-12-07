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
function setup({ layout = true, replies = [], cardMargin = `${M}px` } = {}) {
  const place = { a: [0, 0, 1, 1], b: [2, 2, 1, 1] };
  const dash = layout ? { id: 'd', cards: ['a', 'b'], layouts: { portrait: { grid: [4, 4], place } } } : { id: 'd', cards: ['a', 'b'] };
  const data = { config: { settings: {}, dashboards: { d: dash } } };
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
  return {
    em, store, data, grid, cards, sent, toasts, counts, edge, pe, handoffDrag, resize,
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
