// Layout editing geometry: which cell is under the finger, resizing by an edge,
// moving with swap, and a layout from the cards' on-screen rectangles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellAt, resizePlace, movePlace, layoutFromRects, validPlace } from '../../app/ui/js/editlayout.js';

// The work dashboard, portrait: 2 x 8.
const GRID = [2, 8];
const P = () => ({ jira: [0, 0, 2, 3], builds: [0, 3, 2, 3], m365: [0, 6, 1, 1], today: [0, 7, 1, 1], world: [1, 6, 1, 2] });

test('cellAt: the cell under a point, with padding and gaps, clamped to the grid', () => {
  // 800 x 1280, padding 14, gap 14: cells (800 - 28 - 14) / 2 = 379 wide
  const box = { left: 0, top: 0, width: 800, height: 1280, pad: 14, gap: 14 };
  assert.deepEqual(cellAt(20, 20, box, GRID), { col: 0, row: 0 });
  assert.deepEqual(cellAt(790, 1270, box, GRID), { col: 1, row: 7 });
  assert.deepEqual(cellAt(400, 640, box, GRID), { col: 1, row: 4 });
  assert.deepEqual(cellAt(-50, 5000, box, GRID), { col: 0, row: 7 }, 'clamped');
});

test('validPlace: inside the grid and overlapping nothing', () => {
  assert.equal(validPlace(P(), GRID), true);
  assert.equal(validPlace({ ...P(), m365: [0, 6, 2, 1] }, GRID), false, 'overlaps world');
  assert.equal(validPlace({ ...P(), today: [0, 7, 1, 2] }, GRID), false, 'off the bottom');
});

test('resizePlace: drag an edge to a cell; null when it would overlap or leave the grid', () => {
  // world: drag its top edge up into row 5 (that is builds): refused
  assert.equal(resizePlace(P(), GRID, 'world', 'top', { col: 1, row: 5 }), null);
  // jira: bottom edge up to row 1 -> rowspan 2
  assert.deepEqual(resizePlace(P(), GRID, 'jira', 'bottom', { col: 0, row: 1 }).jira, [0, 0, 2, 2]);
  // m365: right edge onto world's column: refused (overlap)
  assert.equal(resizePlace(P(), GRID, 'm365', 'right', { col: 1, row: 6 }), null);
  // never smaller than one cell: dragging the right edge left of the card keeps 1
  assert.deepEqual(resizePlace(P(), GRID, 'world', 'left', { col: 1, row: 6 }).world, [1, 6, 1, 2]);
  const p = P();
  delete p.today;
  assert.deepEqual(resizePlace(p, GRID, 'm365', 'bottom', { col: 0, row: 7 }).m365, [0, 6, 1, 2], 'grow into a free cell');
  assert.deepEqual(resizePlace(p, GRID, 'world', 'left', { col: 0, row: 7 }), null, 'would cover m365');
});

test('movePlace: into free cells, swap with a card, or null', () => {
  const p = P();
  delete p.today; // frees [0, 7]
  assert.deepEqual(movePlace(p, GRID, 'm365', { col: 0, row: 7 }).m365, [0, 7, 1, 1], 'free cell');
  // m365 onto today: swap (same size)
  const s = movePlace(P(), GRID, 'm365', { col: 0, row: 7 });
  assert.deepEqual([s.m365, s.today], [[0, 7, 1, 1], [0, 6, 1, 1]]);
  // m365 (1x1) onto world (1x2): world goes to m365's corner, 1x2 from row 6 in col 0
  // -> overlaps today: refused
  assert.equal(movePlace(P(), GRID, 'm365', { col: 1, row: 6 }), null);
  // with today gone, the swap fits
  const q = P();
  delete q.today;
  const w = movePlace(q, GRID, 'm365', { col: 1, row: 7 });
  assert.deepEqual([w.m365, w.world], [[1, 6, 1, 1], [0, 6, 1, 2]], 'drop on any cell of a card swaps with it');
  assert.equal(movePlace(P(), GRID, 'm365', { col: 0, row: 7 }, 'refuse'), null, 'collision: refuse');
  // jira (2x3) onto builds (2x3): swap
  const j = movePlace(P(), GRID, 'jira', { col: 0, row: 4 });
  assert.deepEqual([j.jira, j.builds], [[0, 3, 2, 3], [0, 0, 2, 3]]);
  assert.deepEqual(movePlace(P(), GRID, 'm365', { col: 0, row: 6 }), null, 'unchanged: null');
});

test('layoutFromRects: a grid from autoflow cards on screen', () => {
  const box = { left: 0, top: 0, width: 800, height: 1280, pad: 10, gap: 10 };
  // 2 columns of 385 px; rows of 300 px (autoflow rows are fixed-ish)
  const rects = {
    a: { left: 10, top: 10, width: 780, height: 300 },
    b: { left: 10, top: 320, width: 385, height: 300 },
    c: { left: 405, top: 320, width: 385, height: 610 },
  };
  assert.deepEqual(layoutFromRects(rects, box, 2), {
    grid: [2, 3],
    place: { a: [0, 0, 2, 1], b: [0, 1, 1, 1], c: [1, 1, 1, 2] },
  });
});
