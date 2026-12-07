// magnify.js: card.focus = "magnify" scales the card (grid size, own layout) to fit the focus box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { magnifyScale, syncMagnify, focusModeOf } from '../../app/ui/js/magnify.js';

// syncMagnify with its deferred measure run at once (the browser runs it as a microtask)
const sync = (el, on, w, later = () => {}) => syncMagnify(el, on, w, later, (fn) => fn());

test('magnifyScale: the largest scale that fits the box, keeping the shape', () => {
  assert.equal(magnifyScale(100, 50, 400, 400), 4); // width-bound
  assert.equal(magnifyScale(100, 200, 400, 400), 2); // height-bound
  assert.equal(magnifyScale(300, 300, 150, 600), 0.5); // bigger than the box: shrinks to fit
  for (const bad of [[0, 50, 400, 400], [100, 0, 400, 400], [100, 50, 0, 400], [NaN, 1, 1, 1]]) {
    assert.equal(magnifyScale(...bad), 1, String(bad)); // unmeasurable: no scale
  }
});

test('focusModeOf: "magnify" and false, anything else expands', () => {
  assert.equal(focusModeOf({ focus: 'magnify' }), 'magnify');
  assert.equal(focusModeOf({ focus: false }), false);
  for (const c of [{}, { focus: 'expand' }, { focus: 'zoom' }, null, undefined]) {
    assert.equal(focusModeOf(c), 'expand', JSON.stringify(c));
  }
});

// A card element whose layout size depends on its classes, as the real layout does:
// in the grid 200x100; focused (expand) the focus box 900x600 at (50, 40). Its
// getBoundingClientRect is mid focus-in animation (transform: scale(0.96)) while focused,
// as a real one is right after `focused` is added, so it must not be what is measured.
function fakeCard({ connected = true } = {}) {
  const classes = new Set(['card', 'focused']);
  const props = new Map();
  const reads = [];
  const el = {
    isConnected: connected,
    classes,
    props,
    reads,
    parentElement: { style: { gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gridTemplateRows: 'repeat(8, minmax(0, 1fr))' } },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
    },
    style: {
      gridColumn: '1 / span 3',
      gridRow: '1 / span 3',
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
    layout() {
      reads.push([...classes].sort().join(' '));
      if (!el.isConnected) return { width: 'auto', height: 'auto' };
      if (classes.has('focused') && !classes.has('magnify')) return { width: '900px', height: '600px' };
      return { width: '200px', height: '100px' }; // in the grid (magnify keeps the grid size)
    },
    getBoundingClientRect() {
      const anim = classes.has('focused') ? 0.96 : 1;
      if (classes.has('focused') && !classes.has('magnify')) return { width: 900 * anim, height: 600 * anim };
      return { width: 200 * anim, height: 100 * anim };
    },
  };
  return el;
}

const win = (w, h) => ({ innerWidth: w, innerHeight: h, getComputedStyle: (el) => el.layout() });
const view = win(1000, 680);

test('syncMagnify on: measures the focus box and the grid size, sets the size and scale', () => {
  const el = fakeCard();
  sync(el, true, view);
  assert.ok(el.classes.has('magnify') && el.classes.has('focused'));
  assert.equal(el.props.get('width'), '200px');
  assert.equal(el.props.get('height'), '100px');
  assert.equal(el.props.get('scale'), '4.5'); // min(900/200, 600/100), not skewed by the 0.96 animation
  assert.equal(el.props.get('border-radius'), 'calc(var(--card-radius) / 4.5)');
  // measured as the expand box, then as a plain grid card
  assert.deepEqual(el.reads, ['card focused', 'card']);
});

test('syncMagnify on again: no re-measure until the viewport changes', () => {
  const el = fakeCard();
  sync(el, true, view);
  sync(el, true, view);
  assert.equal(el.reads.length, 2);
  // rotated: re-measured with the old inline size cleared first
  const seen = [];
  el.style.removeProperty = (k) => { seen.push(k); el.props.delete(k); };
  sync(el, true, win(680, 1000));
  assert.equal(el.reads.length, 4);
  assert.ok(['width', 'height', 'scale'].every((k) => seen.includes(k)), String(seen));
});

test('syncMagnify off: drops the class and the properties', () => {
  const el = fakeCard();
  sync(el, true, view);
  el.classes.delete('focused');
  sync(el, false, view);
  assert.ok(!el.classes.has('magnify'));
  assert.equal(el.props.size, 0);
  // and focusing again measures afresh
  el.classes.add('focused');
  sync(el, true, view);
  assert.equal(el.reads.length, 4);
});

test('syncMagnify: an element not laid out yet is left unscaled and retried', () => {
  const el = fakeCard({ connected: false });
  const later = [];
  sync(el, true, view, (fn) => later.push(fn));
  assert.equal(el.props.get('scale'), undefined);
  assert.ok(!el.classes.has('magnify'));
  assert.equal(later.length, 1);
  el.isConnected = true; // now it lays out
  later[0]();
  assert.ok(el.classes.has('magnify'));
  assert.equal(el.props.get('scale'), '4.5');
});

test('syncMagnify: a new grid placement (the layout switched after a rotation) re-measures', () => {
  const el = fakeCard();
  sync(el, true, view);
  sync(el, true, view);
  assert.equal(el.reads.length, 2);
  // a rotation's resize can measure before the grid switches layouts; the re-render after
  // it places the card anew in the same viewport
  el.style.gridColumn = '1 / span 4';
  sync(el, true, view);
  assert.equal(el.reads.length, 4);
  el.parentElement.style.gridTemplateRows = 'repeat(12, minmax(0, 1fr))';
  sync(el, true, view);
  assert.equal(el.reads.length, 6);
  sync(el, true, view);
  assert.equal(el.reads.length, 6);
});

test('syncMagnify: measures after the current render (deferred), and an unfocus before then cancels it', () => {
  const el = fakeCard();
  const queued = [];
  const soon = (fn) => queued.push(fn);
  syncMagnify(el, true, view, () => {}, soon);
  syncMagnify(el, true, view, () => {}, soon); // a second render in the same task: one measure
  assert.equal(queued.length, 1);
  assert.equal(el.reads.length, 0);
  queued.shift()();
  assert.equal(el.props.get('scale'), '4.5');
  // rotated, then unfocused before the queued measure ran
  syncMagnify(el, true, win(680, 1000), () => {}, soon);
  el.classes.delete('focused');
  syncMagnify(el, false, win(680, 1000), () => {}, soon);
  queued.shift()();
  assert.ok(!el.classes.has('magnify'));
  assert.equal(el.props.size, 0);
  assert.equal(el.reads.length, 2);
});
