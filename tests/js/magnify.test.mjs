// magnify.js: card.focus = "magnify" scales the card (grid size, own layout) to fit the focus box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { magnifyScale, syncMagnify, focusModeOf } from '../../app/ui/js/magnify.js';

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

// A card element whose rect depends on its classes, as the real layout does:
// in the grid 200x100; focused (expand) the focus box 900x600 at (50, 40).
function fakeCard({ connected = true } = {}) {
  const classes = new Set(['card', 'focused']);
  const props = new Map();
  const reads = [];
  return {
    isConnected: connected,
    classes,
    props,
    reads,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
    },
    style: {
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
    getBoundingClientRect() {
      reads.push([...classes].sort().join(' '));
      if (!this.isConnected) return { width: 0, height: 0 };
      if (classes.has('focused') && !classes.has('magnify')) return { width: 900, height: 600 };
      return { width: 200, height: 100 }; // in the grid (magnify keeps the grid size)
    },
  };
}

const view = { innerWidth: 1000, innerHeight: 680 };

test('syncMagnify on: measures the focus box and the grid size, sets the size and scale', () => {
  const el = fakeCard();
  syncMagnify(el, true, view);
  assert.ok(el.classes.has('magnify') && el.classes.has('focused'));
  assert.equal(el.props.get('width'), '200px');
  assert.equal(el.props.get('height'), '100px');
  assert.equal(el.props.get('scale'), '4.5'); // min(900/200, 600/100)
  assert.equal(el.props.get('border-radius'), 'calc(var(--card-radius) / 4.5)');
  // measured as the expand box, then as a plain grid card
  assert.deepEqual(el.reads, ['card focused', 'card']);
});

test('syncMagnify on again: no re-measure until the viewport changes', () => {
  const el = fakeCard();
  syncMagnify(el, true, view);
  syncMagnify(el, true, view);
  assert.equal(el.reads.length, 2);
  // rotated: re-measured with the old inline size cleared first
  const seen = [];
  el.style.removeProperty = (k) => { seen.push(k); el.props.delete(k); };
  syncMagnify(el, true, { innerWidth: 680, innerHeight: 1000 });
  assert.equal(el.reads.length, 4);
  assert.ok(['width', 'height', 'scale'].every((k) => seen.includes(k)), String(seen));
});

test('syncMagnify off: drops the class and the properties', () => {
  const el = fakeCard();
  syncMagnify(el, true, view);
  el.classes.delete('focused');
  syncMagnify(el, false, view);
  assert.ok(!el.classes.has('magnify'));
  assert.equal(el.props.size, 0);
  // and focusing again measures afresh
  el.classes.add('focused');
  syncMagnify(el, true, view);
  assert.equal(el.reads.length, 4);
});

test('syncMagnify: an element not laid out yet is left unscaled and retried', () => {
  const el = fakeCard({ connected: false });
  const later = [];
  syncMagnify(el, true, view, (fn) => later.push(fn));
  assert.equal(el.props.get('scale'), undefined);
  assert.ok(!el.classes.has('magnify'));
  assert.equal(later.length, 1);
  el.isConnected = true; // now it lays out
  later[0]();
  assert.ok(el.classes.has('magnify'));
  assert.equal(el.props.get('scale'), '4.5');
});
