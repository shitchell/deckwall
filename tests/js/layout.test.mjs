import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout } from '../../app/ui/js/layout.js';

const cards = {
  a: { id: 'a', view: 'text', size: 's' },
  b: { id: 'b', view: 'text', size: 'w' },
  c: { id: 'c', view: 'text', size: 't' },
  d: { id: 'd', view: 'text', size: 'l' },
  e: { id: 'e', view: 'text' },
};

const dash = {
  id: 'main',
  cards: ['a', 'b', 'c'],
  layouts: {
    landscape: { grid: [4, 3], place: { b: [2, 0, 2, 1], a: [0, 0, 2, 2], c: [0, 2, 4, 1] } },
  },
};

test('explicit layout: grid and placements, in dashboard.cards order', () => {
  assert.deepStrictEqual(computeLayout(dash, 'landscape', cards), {
    grid: [4, 3],
    autoflow: false,
    items: [
      { id: 'a', col: 0, row: 0, colspan: 2, rowspan: 2 },
      { id: 'b', col: 2, row: 0, colspan: 2, rowspan: 1 },
      { id: 'c', col: 0, row: 2, colspan: 4, rowspan: 1 },
    ],
  });
});

test('explicit layout omits cards with no placement in that orientation', () => {
  const d = { ...dash, cards: ['a', 'b', 'c', 'e'] };
  assert.deepStrictEqual(computeLayout(d, 'landscape', cards).items.map((i) => i.id), ['a', 'b', 'c']);
});

test('placements for cards not on the dashboard are ignored', () => {
  const d = { ...dash, cards: ['a'] };
  assert.deepStrictEqual(computeLayout(d, 'landscape', cards).items.map((i) => i.id), ['a']);
});

test('missing orientation falls back to autoflow with card sizes', () => {
  const d = { id: 'x', cards: ['a', 'b', 'c', 'd', 'e', 'nope'], layouts: dash.layouts };
  assert.deepStrictEqual(computeLayout(d, 'portrait', cards), {
    grid: null,
    autoflow: true,
    items: [
      { id: 'a', col: null, row: null, colspan: 1, rowspan: 1 },
      { id: 'b', col: null, row: null, colspan: 2, rowspan: 1 },
      { id: 'c', col: null, row: null, colspan: 1, rowspan: 2 },
      { id: 'd', col: null, row: null, colspan: 2, rowspan: 2 },
      { id: 'e', col: null, row: null, colspan: 1, rowspan: 1 },
      { id: 'nope', col: null, row: null, colspan: 1, rowspan: 1 },
    ],
  });
});

test('no layouts at all means autoflow', () => {
  const r = computeLayout({ id: 'w', cards: ['d'] }, 'landscape', cards);
  assert.equal(r.autoflow, true);
  assert.equal(r.grid, null);
  assert.deepStrictEqual(r.items, [{ id: 'd', col: null, row: null, colspan: 2, rowspan: 2 }]);
});

test('cards may be passed as an array', () => {
  const r = computeLayout({ id: 'w', cards: ['b'] }, 'landscape', Object.values(cards));
  assert.equal(r.items[0].colspan, 2);
});

test('null dashboard gives an empty autoflow', () => {
  assert.deepStrictEqual(computeLayout(null, 'landscape', cards), { grid: null, items: [], autoflow: true });
});

test('out-of-grid or malformed placements are skipped; omitted spans default to 1', () => {
  const d = {
    id: 'm',
    cards: ['a', 'b', 'c', 'd', 'e'],
    layouts: {
      landscape: {
        grid: [4, 3],
        place: { a: [3, 0, 2, 1], b: [0, 2, 1, 2], c: 'x', d: [-1, 0, 1, 1], e: [1, 1] },
      },
    },
  };
  assert.deepStrictEqual(computeLayout(d, 'landscape', cards).items, [
    { id: 'e', col: 1, row: 1, colspan: 1, rowspan: 1 },
  ]);
});

test('a layout with a bad grid falls back to autoflow', () => {
  const d = { id: 'g', cards: ['a'], layouts: { landscape: { grid: [0, 3], place: { a: [0, 0, 1, 1] } } } };
  assert.equal(computeLayout(d, 'landscape', cards).autoflow, true);
});
