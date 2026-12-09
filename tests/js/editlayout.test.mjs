// Layout editing geometry: which cell is under the finger, resizing by an edge,
// moving with swap, and a layout from the cards' on-screen rectangles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cellAt, snapCorner, resizePlace, resizeClamped, movePlace, moveDrop, layoutFromRects, validPlace,
  cardAt, naturalSpan, firstFree, placeAt, resizeGrid, cleanPlace,
} from '../../app/ui/js/editlayout.js';

// The work dashboard, portrait: 2 x 8.
const GRID = [2, 8];
const P = () => ({ jira: [0, 0, 2, 3], builds: [0, 3, 2, 3], m365: [0, 6, 1, 1], today: [0, 7, 1, 1], world: [1, 6, 1, 2] });

test('cellAt: the cell under a point, with padding, clamped to the grid', () => {
  // Cards are spaced by margins (base.css), not grid gaps, so the tracks fill the
  // content box: 800 x 1280, padding 7 -> cells (800 - 14) / 2 = 393 wide.
  const box = { left: 0, top: 0, width: 800, height: 1280, pad: 7, margin: 7 };
  assert.deepEqual(cellAt(20, 20, box, GRID), { col: 0, row: 0 });
  assert.deepEqual(cellAt(790, 1270, box, GRID), { col: 1, row: 7 });
  assert.deepEqual(cellAt(400, 640, box, GRID), { col: 1, row: 4 });
  assert.deepEqual(cellAt(-50, 5000, box, GRID), { col: 0, row: 7 }, 'clamped');
});

// The user's work dashboard, portrait: 32 x 128 on the K88's 601 x 961 CSS viewport,
// --gap 10px -> padding 5 and card margins 5. Its 127 row gaps (1270 px) used to be
// more than the screen, so every row collapsed to 0 px; now a row is 951 / 128 px.
const FINE = { box: { left: 0, top: 0, width: 601, height: 961, pad: 5, margin: 5 }, grid: [32, 128] };
// 1280 x 800 landscape [20, 12] (the user's landscape work layout)
const WIDE = { box: { left: 0, top: 0, width: 1280, height: 800, pad: 5, margin: 5 }, grid: [20, 12] };

for (const [name, { box, grid }] of [['32x128 at 601x961', FINE], ['20x12 at 1280x800', WIDE]]) {
  const cw = (box.width - 2 * box.pad) / grid[0];
  const ch = (box.height - 2 * box.pad) / grid[1];
  const x = (col, f) => box.left + box.pad + (col + f) * cw;
  const y = (row, f) => box.top + box.pad + (row + f) * ch;

  test(`cellAt (${name}): a point anywhere in a cell maps to that cell`, () => {
    for (const [col, row] of [[0, 0], [3, 2], [grid[0] - 1, grid[1] - 1], [Math.floor(grid[0] / 2), Math.floor(grid[1] * 0.86)]]) {
      for (const f of [0.02, 0.5, 0.98]) {
        assert.deepEqual(cellAt(x(col, f), y(row, f), box, grid), { col, row }, `cell ${col},${row} at ${f}`);
      }
    }
  });

  test(`snapCorner (${name}): a card's top-left snaps to the nearest track boundary`, () => {
    const size = [2, 3];
    for (const [col, row] of [[1, 1], [5, 7], [grid[0] - 2, grid[1] - 3]]) {
      for (const f of [-0.49, -0.2, 0, 0.2, 0.49]) {
        assert.deepEqual(snapCorner(x(col, f), y(row, f), box, grid, size), { col, row }, `${col},${row} off by ${f}`);
      }
      assert.deepEqual(snapCorner(x(col, 0.51), y(row, 0.51), box, grid, size),
        { col: Math.min(col + 1, grid[0] - size[0]), row: Math.min(row + 1, grid[1] - size[1]) }, 'past half: the next one');
    }
  });
}

test('snapCorner: clamped so the card stays inside the grid', () => {
  const { box, grid } = FINE;
  assert.deepEqual(snapCorner(-80, -80, box, grid, [4, 4]), { col: 0, row: 0 });
  assert.deepEqual(snapCorner(5000, 5000, box, grid, [4, 6]), { col: 28, row: 122 });
  assert.deepEqual(snapCorner(5000, 5000, box, grid, [40, 200]), { col: 0, row: 0 }, 'bigger than the grid');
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

// a [4,4,2,2] on a 10 x 10 grid with a neighbour on each side, two cells away
const G10 = [10, 10];
const N = () => ({ a: [4, 4, 2, 2], right: [7, 4, 1, 1], below: [4, 7, 2, 1], left: [1, 5, 1, 1], above: [5, 1, 1, 1] });

test('resizeClamped: an edge dragged into a neighbour stops at it', () => {
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'right', { col: 9, row: 4 }).a, [4, 4, 3, 2], 'right');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'bottom', { col: 4, row: 9 }).a, [4, 4, 2, 3], 'bottom');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'left', { col: 0, row: 4 }).a, [2, 4, 4, 2], 'left');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'top', { col: 4, row: 0 }).a, [4, 2, 2, 4], 'top');
  // the others stay where they were
  const r = resizeClamped(N(), G10, 'a', 'right', { col: 9, row: 4 });
  assert.deepEqual({ ...r, a: null }, { ...N(), a: null });
});

test('resizeClamped: free space, shrinking, and the grid edge', () => {
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'right', { col: 6, row: 4 }).a, [4, 4, 3, 2], 'grow into free cells');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'bottom', { col: 4, row: 4 }).a, [4, 4, 2, 1], 'shrink');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'bottom', { col: 4, row: 0 }).a, [4, 4, 2, 1], 'never below one cell');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'top', { col: 4, row: 5 }).a, [4, 5, 2, 1], 'shrink from the top');
  assert.deepEqual(resizeClamped(N(), G10, 'a', 'right', { col: 5, row: 4 }).a, [4, 4, 2, 2], 'unchanged');
  const { right, ...p } = N();
  assert.deepEqual(resizeClamped(p, G10, 'a', 'right', { col: 9, row: 4 }).a, [4, 4, 6, 2], 'to the grid edge');
});

test('resizeClamped: finger jitter across a neighbour edge never flips back to the start size', () => {
  const seen = new Set();
  for (const col of [6, 7, 6, 8, 7, 6, 9, 7]) seen.add(JSON.stringify(resizeClamped(N(), G10, 'a', 'right', { col, row: 4 }).a));
  assert.deepEqual([...seen], ['[4,4,3,2]']);
});

test('resizeClamped: null when the layout is already invalid', () => {
  assert.equal(resizeClamped({ ...N(), b: [4, 4, 1, 1] }, G10, 'a', 'right', { col: 6, row: 4 }), null);
  assert.equal(resizeClamped(N(), G10, 'a', 'middle', { col: 6, row: 4 }), null);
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

test('moveDrop: where a card dragged by (dx, dy) lands, the outline to show, and whether it is refused', () => {
  // 800 x 1280, pad 7, margin 7: cells 393 x 158.25. m365 [0, 6, 1, 1] has its rect inset by the margin.
  const box = { left: 0, top: 0, width: 800, height: 1280, pad: 7, margin: 7 };
  const rect = { left: 7 + 7, top: 7 + 6 * 158.25 + 7 };
  const args = { box, grid: GRID, id: 'm365', rect, collision: 'swap' };
  const still = moveDrop({ ...args, place: P(), dx: 3, dy: -4 });
  assert.deepEqual(still, { next: null, preview: [0, 6, 1, 1], bad: false }, 'not moved: no change, not refused');
  const down = moveDrop({ ...args, place: P(), dx: 0, dy: 158 });
  assert.deepEqual([down.next.m365, down.next.today, down.preview, down.bad], [[0, 7, 1, 1], [0, 6, 1, 1], [0, 7, 1, 1], false], 'one row down: swap with today');
  const onWorld = moveDrop({ ...args, place: P(), dx: 393, dy: 0 });
  assert.deepEqual([onWorld.next, onWorld.preview, onWorld.bad], [null, [1, 6, 1, 1], true], 'refused swap: outline at the target, bad');
  const refuse = moveDrop({ ...args, collision: 'refuse', place: P(), dx: 0, dy: 158 });
  assert.equal(refuse.bad, true);
});

test('layoutFromRects: a grid from autoflow cards on screen', () => {
  // --gap 10: padding 5 and card margins 5 -> 2 tracks of 395 px; cards 385 px wide
  // (the same rects a 10 px grid gap gave); rows of 300 px (autoflow rows are fixed-ish)
  const box = { left: 0, top: 0, width: 800, height: 1280, pad: 5, margin: 5 };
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

// ---- placing, unplacing and the grid size (the edit-mode toolbar) ------------------

test('cardAt: the card whose place covers a cell, else null', () => {
  const place = P();
  assert.equal(cardAt(place, { col: 1, row: 2 }), 'jira');
  assert.equal(cardAt(place, { col: 1, row: 7 }), 'world');
  assert.equal(cardAt({ a: [0, 0, 1, 1] }, { col: 1, row: 1 }), null);
});

test('naturalSpan: a card size (s/w/t/l) in autoflow units, scaled to the grid tracks', () => {
  // The K88 portrait: 601 x 961, pad 5; autoflow is 2 columns of 295.5 px and rows of
  // 22vh (211.4 px) + a 10 px gap. On 32 x 128, a track is 18.47 x 7.43 px.
  const unit = { w: 295.5, h: 221.4 };
  assert.deepEqual(naturalSpan('s', FINE.grid, FINE.box, unit), [16, 30]);
  assert.deepEqual(naturalSpan('w', FINE.grid, FINE.box, unit), [32, 30]);
  assert.deepEqual(naturalSpan('t', FINE.grid, FINE.box, unit), [16, 60]);
  assert.deepEqual(naturalSpan('l', FINE.grid, FINE.box, unit), [32, 60]);
  assert.deepEqual(naturalSpan(undefined, FINE.grid, FINE.box, unit), [16, 30], 'no size: s');
  // A coarse 2 x 6 grid: never below 1 x 1, never past the grid.
  assert.deepEqual(naturalSpan('s', [2, 6], FINE.box, unit), [1, 1]);
  assert.deepEqual(naturalSpan('l', [2, 6], FINE.box, unit), [2, 3]);
  assert.deepEqual(naturalSpan('l', [2, 6], FINE.box, { w: 1000, h: 1000 }), [2, 6], 'clamped to the grid');
});

test('firstFree: the first free spot (row by row) that fits the size, shrinking it when nothing does', () => {
  assert.deepEqual(firstFree({}, [4, 4], [2, 2]), [0, 0, 2, 2]);
  assert.deepEqual(firstFree({ a: [0, 0, 1, 1] }, [4, 4], [2, 2]), [1, 0, 2, 2]);
  assert.deepEqual(firstFree({ a: [0, 0, 2, 2], b: [2, 0, 2, 1] }, [4, 4], [2, 2]), [2, 1, 2, 2]);
  // The work layout fills 2 x 8 but for nothing: no room at all.
  assert.equal(firstFree(P(), GRID, [1, 1]), null);
  // Only a 1 x 1 hole left: the 2 x 2 card shrinks into it.
  const full = { a: [0, 0, 4, 3], b: [0, 3, 3, 1] };
  assert.deepEqual(firstFree(full, [4, 4], [2, 2]), [3, 3, 1, 1]);
  // A size bigger than the grid is clamped first.
  assert.deepEqual(firstFree({}, [2, 2], [5, 9]), [0, 0, 2, 2]);
  // The result never overlaps anything.
  const got = firstFree({ a: [1, 1, 2, 2] }, [4, 4], [2, 2]);
  assert.ok(validPlace({ a: [1, 1, 2, 2], n: got }, [4, 4]), JSON.stringify(got));
});

test('placeAt: a card dropped on a cell takes its size there (kept inside the grid), shrinking to fit; null on a card', () => {
  assert.deepEqual(placeAt({}, [4, 4], { col: 1, row: 1 }, [2, 2]), [1, 1, 2, 2]);
  assert.deepEqual(placeAt({}, [4, 4], { col: 3, row: 3 }, [2, 2]), [2, 2, 2, 2], 'kept inside the grid');
  // A neighbour to the right: it shrinks instead of overlapping.
  assert.deepEqual(placeAt({ a: [2, 0, 2, 4] }, [4, 4], { col: 1, row: 0 }, [2, 2]), [1, 0, 1, 2]);
  // Dropped on a card: refused.
  assert.equal(placeAt({ a: [0, 0, 2, 2] }, [4, 4], { col: 1, row: 1 }, [1, 1]), null);
});

test('resizeGrid: more tracks keep every place; fewer are refused while a card uses the cut tracks', () => {
  const place = { a: [0, 0, 2, 2], b: [2, 3, 1, 1] };
  assert.deepEqual(resizeGrid(place, [4, 4], [5, 6]), { grid: [5, 6], place, cut: [] });
  assert.deepEqual(resizeGrid(place, [4, 4], [3, 4]), { grid: [3, 4], place, cut: [] }, 'column 3 is empty');
  assert.deepEqual(resizeGrid(place, [4, 4], [4, 3]), { grid: null, place, cut: ['b'] }, 'row 3 holds b');
  assert.deepEqual(resizeGrid(place, [4, 4], [1, 4]).cut, ['a', 'b']);
  assert.deepEqual(resizeGrid(place, [4, 4], [0, 4]), { grid: null, place, cut: [] }, 'never below 1');
  assert.deepEqual(resizeGrid(place, [4, 4], [4.5, 4]).grid, null, 'whole tracks only');
});

test("cleanPlace: the listed cards' valid places, padded to 4 numbers; others left out (shown in the tray)", () => {
  const lay = { a: [0, 0], b: [1, 1, 1, 1], c: [3, 3, 2, 2], d: 'x', e: [0, 1, 1, 1] };
  assert.deepEqual(cleanPlace(lay, [4, 4], ['a', 'b', 'c', 'd', 'z']), { a: [0, 0, 1, 1], b: [1, 1, 1, 1] });
});

test('firstFree: when the full size has no room, the largest size that fits anywhere (not just 3/4, 1/2, 1/4, 1 x 1)', () => {
  // Only column 3 is free: a 2 x 2 card can't fit at any proportional scale but 1 x 1;
  // 1 x 4 fits (largest area, then height).
  assert.deepEqual(firstFree({ a: [0, 0, 3, 4] }, [4, 4], [2, 4]), [3, 0, 1, 4]);
  assert.deepEqual(firstFree({ a: [0, 0, 3, 4] }, [4, 4], [2, 2]), [3, 0, 1, 2]);
  // On a fine grid it stays quick: 32 x 128, a 16 x 30 card, almost full.
  const t0 = Date.now();
  const full = { a: [0, 0, 32, 100], b: [0, 100, 20, 28] };
  assert.deepEqual(firstFree(full, [32, 128], [16, 30]), [20, 100, 12, 28]);
  assert.equal(firstFree({ a: [0, 0, 32, 128] }, [32, 128], [16, 30]), null);
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
});
