// Layout editing geometry (pure): the cell under a point, resizing a card by an edge,
// snapping a dragged card to the nearest cell, moving it (swapping with a card it lands on;
// moveDrop for a drag in progress), and a layout from on-screen rects for
// dashboards that only autoflow. Placements are [col, row, colspan, rowspan] in a
// [cols, rows] grid, as in dashboard `layouts.<orientation>.place`.

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/**
 * The grid's track pitch. Cards are spaced by their own margins (base.css), not by grid
 * gaps, so the tracks fill the content box exactly: (width - 2 pad) / cols wide and
 * (height - 2 pad) / rows tall, whatever the number of tracks.
 */
function pitch(box, [cols, rows]) {
  return { cw: (box.width - 2 * box.pad) / cols, ch: (box.height - 2 * box.pad) / rows };
}

/**
 * box: the grid's {left, top, width, height} plus its `pad` (padding) in px, and the
 * cards' `margin` (half the --gap; used by layoutFromRects).
 * -> {col, row} of the cell containing (x, y), clamped into the grid.
 */
export function cellAt(x, y, box, grid) {
  const [cols, rows] = grid;
  const { cw, ch } = pitch(box, grid);
  const col = Math.floor((x - box.left - box.pad) / cw);
  const row = Math.floor((y - box.top - box.pad) / ch);
  return { col: clamp(col, 0, cols - 1), row: clamp(row, 0, rows - 1) };
}

/**
 * Where a dragged card lands: (x, y) is its top-left corner (outside its margin, i.e.
 * on the track lines), snapped to the nearest track boundary, and clamped so a card of
 * `size` [colspan, rowspan] stays inside the grid. -> {col, row}.
 */
export function snapCorner(x, y, box, grid, [cs, rs] = [1, 1]) {
  const [cols, rows] = grid;
  const { cw, ch } = pitch(box, grid);
  const col = Math.round((x - box.left - box.pad) / cw);
  const row = Math.round((y - box.top - box.pad) / ch);
  return { col: clamp(col, 0, Math.max(0, cols - cs)), row: clamp(row, 0, Math.max(0, rows - rs)) };
}

const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
const inside = (p, [cols, rows]) => p[0] >= 0 && p[1] >= 0 && p[2] >= 1 && p[3] >= 1 && p[0] + p[2] <= cols && p[1] + p[3] <= rows;
const same = (a, b) => a.every((n, i) => n === b[i]);

/** Every placement inside the grid, none overlapping another. */
export function validPlace(place, grid) {
  const all = Object.values(place);
  return all.every((p, i) => inside(p, grid) && all.every((q, j) => j <= i || !overlap(p, q)));
}

/**
 * Drag `edge` ('left' | 'right' | 'top' | 'bottom') of card `id` to `cell`: the card
 * then spans to that cell (never below 1 x 1; the opposite edge stays). -> the new
 * place map (a copy when unchanged), or null when outside the grid or overlapping.
 */
export function resizePlace(place, grid, id, edge, cell) {
  const [c, r, cs, rs] = place[id];
  let p;
  if (edge === 'right') p = [c, r, Math.max(1, cell.col - c + 1), rs];
  else if (edge === 'bottom') p = [c, r, cs, Math.max(1, cell.row - r + 1)];
  else if (edge === 'left') {
    const nc = Math.min(cell.col, c + cs - 1);
    p = [nc, r, c + cs - nc, rs];
  } else if (edge === 'top') {
    const nr = Math.min(cell.row, r + rs - 1);
    p = [c, nr, cs, r + rs - nr];
  } else return null;
  if (same(p, place[id])) return validPlace(place, grid) ? { ...place } : null; // unchanged: nothing to save
  const next = { ...place, [id]: p };
  return validPlace(next, grid) ? next : null;
}

/**
 * Move card `id` so its top-left is at `to`. Onto free cells it just moves. When the
 * drop lands on another card, `collision` decides: 'swap' (default) puts that card at
 * the dragged card's old corner and the dragged card at the other's corner; 'refuse'
 * gives null. -> the new place map, or null (unchanged, or the result wouldn't fit).
 */
/**
 * resizePlace, but an edge dragged into a neighbour or past the grid stops there: the
 * largest valid size between the card's current edge and `cell`, along the dragged edge.
 * So the edge never jumps back to the start size while the finger jitters across an
 * obstacle. -> the new place map (a copy when unchanged), or null when even the current
 * layout is invalid (or the edge is unknown).
 */
export function resizeClamped(place, grid, id, edge, cell) {
  const [c, r, cs, rs] = place[id];
  let from;
  let to;
  let at;
  if (edge === 'right') [from, to, at] = [c + cs - 1, cell.col, (n) => ({ col: n, row: cell.row })];
  else if (edge === 'left') [from, to, at] = [c, cell.col, (n) => ({ col: n, row: cell.row })];
  else if (edge === 'bottom') [from, to, at] = [r + rs - 1, cell.row, (n) => ({ col: cell.col, row: n })];
  else if (edge === 'top') [from, to, at] = [r, cell.row, (n) => ({ col: cell.col, row: n })];
  else return null;
  const step = to > from ? -1 : 1; // from the requested cell back toward the current edge
  for (let n = to; ; n += step) {
    const next = resizePlace(place, grid, id, edge, at(n));
    if (next) return next;
    if (n === from) return null;
  }
}

export function movePlace(place, grid, id, to, collision = 'swap') {
  const [c, r, cs, rs] = place[id];
  const moved = [to.col, to.row, cs, rs];
  if (to.col === c && to.row === r) return null;
  const others = Object.keys(place).filter((k) => k !== id);
  const hit = others.filter((k) => overlap(place[k], [to.col, to.row, 1, 1]) || overlap(place[k], moved));
  // The card under the drop point first (the finger's target), else any overlapped one.
  const target = others.find((k) => overlap(place[k], [to.col, to.row, 1, 1])) ?? (hit.length === 1 ? hit[0] : null);
  if (!hit.length) {
    const next = { ...place, [id]: moved };
    return validPlace(next, grid) ? next : null;
  }
  if (collision !== 'swap' || !target) return null;
  const t = place[target];
  const next = { ...place, [id]: [t[0], t[1], cs, rs], [target]: [c, r, t[2], t[3]] };
  return validPlace(next, grid) ? next : null;
}

/**
 * A move drag in progress: card `id`, whose rect was `rect` ({left, top}) when the drag
 * started, has been dragged by (dx, dy). Its top-left corner (outside its margin, on the
 * track lines) snaps to the nearest track boundary inside the grid; movePlace decides the
 * rest. -> {next: the new place map or null, preview: the place to outline, bad: a drop
 * there is refused (a move to another cell that movePlace turned down)}.
 */
export function moveDrop({ place, grid, id, rect, dx, dy, box, collision = 'swap' }) {
  const cur = place[id];
  const cell = snapCorner(rect.left - box.margin + dx, rect.top - box.margin + dy, box, grid, [cur[2], cur[3]]);
  const next = movePlace(place, grid, id, cell, collision);
  const bad = !next && (cell.col !== cur[0] || cell.row !== cur[1]);
  return { next, preview: next ? next[id] : [cell.col, cell.row, cur[2], cur[3]], bad };
}

/**
 * A layout for an autoflow dashboard from its cards' rects ({id: {left, top, width,
 * height}}), the grid box (as for cellAt) and its column count. Row height is taken
 * from the shortest card. -> {grid: [cols, rows], place}.
 */
export function layoutFromRects(rects, box, cols) {
  const m = box.margin || 0; // a card's rect is its track area inset by its margin
  const { cw } = pitch(box, [cols, 1]);
  const heights = Object.values(rects).map((r) => r.height).filter((h) => h > 0);
  const ch = (heights.length ? Math.min(...heights) : 1) + 2 * m;
  const place = {};
  let rows = 1;
  for (const [id, r] of Object.entries(rects)) {
    const col = clamp(Math.round((r.left - m - box.left - box.pad) / cw), 0, cols - 1);
    const row = Math.max(0, Math.round((r.top - m - box.top - box.pad) / ch));
    const colspan = clamp(Math.round((r.width + 2 * m) / cw), 1, cols - col);
    const rowspan = Math.max(1, Math.round((r.height + 2 * m) / ch));
    place[id] = [col, row, colspan, rowspan];
    rows = Math.max(rows, row + rowspan);
  }
  return { grid: [cols, rows], place };
}

// ---- placing, unplacing and the grid size (the edit-mode toolbar) ------------------

/** The id of the card whose place covers `cell` ({col, row}), else null. */
export function cardAt(place, cell) {
  for (const [id, p] of Object.entries(place)) if (overlap(p, [cell.col, cell.row, 1, 1])) return id;
  return null;
}

// Autoflow spans by card size (layout.js SIZES): [columns, rows] of autoflow cells.
const SIZES = { s: [1, 1], w: [2, 1], t: [1, 2], l: [2, 2] };

/**
 * A card's natural [colspan, rowspan] in a fixed grid: its `size` (s/w/t/l, default s)
 * in autoflow cells, `unit` {w, h} px each (an autoflow column, and an --auto-row plus
 * the gap), converted to the grid's tracks in `box` (as for cellAt). Never below 1 x 1
 * nor past the grid.
 */
export function naturalSpan(size, grid, box, unit) {
  const [k, l] = SIZES[size] || SIZES.s;
  const { cw, ch } = pitch(box, grid);
  return [clamp(Math.round((k * unit.w) / cw), 1, grid[0]), clamp(Math.round((l * unit.h) / ch), 1, grid[1])];
}

const fits = (place, grid, p) => inside(p, grid) && Object.values(place).every((q) => !overlap(p, q));

/**
 * The first free spot, row by row then column by column, for a card of `size`
 * [colspan, rowspan] (clamped to the grid). When nothing that big fits, the largest size
 * that fits anywhere (by area, then height) is used instead. -> [col, row, cs, rs], or
 * null when not even one cell is free. Free cells are counted with a summed-area table,
 * so each candidate is O(1) (a 32 x 128 grid stays quick).
 */
export function firstFree(place, grid, size) {
  const [cols, rows] = grid;
  const cs0 = clamp(size[0], 1, cols);
  const rs0 = clamp(size[1], 1, rows);
  // used[r][c] = 1 when a card covers the cell; S = its summed-area table.
  const S = Array.from({ length: rows + 1 }, () => new Int32Array(cols + 1));
  const used = Array.from({ length: rows }, () => new Uint8Array(cols));
  for (const p of Object.values(place)) {
    for (let r = Math.max(0, p[1]); r < Math.min(rows, p[1] + p[3]); r++) {
      for (let c = Math.max(0, p[0]); c < Math.min(cols, p[0] + p[2]); c++) used[r][c] = 1;
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) S[r + 1][c + 1] = used[r][c] + S[r][c + 1] + S[r + 1][c] - S[r][c];
  }
  const busy = (c, r, w, h) => S[r + h][c + w] - S[r][c + w] - S[r + h][c] + S[r][c];
  const sizes = [];
  for (let w = cs0; w >= 1; w--) for (let h = rs0; h >= 1; h--) sizes.push([w, h]);
  sizes.sort((a, b) => b[0] * b[1] - a[0] * a[1] || b[1] - a[1]);
  for (const [w, h] of sizes) {
    for (let r = 0; r + h <= rows; r++) {
      for (let c = 0; c + w <= cols; c++) if (!busy(c, r, w, h)) return [c, r, w, h];
    }
  }
  return null;
}

/**
 * A card of `size` dropped with its top-left on `cell`: placed there (moved up or left
 * just enough to stay inside the grid), at the largest size up to `size` that overlaps
 * nothing (by area, then height). -> [col, row, cs, rs], or null when the cell itself
 * holds a card.
 */
export function placeAt(place, grid, cell, size) {
  const [cols, rows] = grid;
  if (cardAt(place, cell)) return null;
  const cs0 = clamp(size[0], 1, cols);
  const rs0 = clamp(size[1], 1, rows);
  const sizes = [];
  for (let w = cs0; w >= 1; w--) for (let h = rs0; h >= 1; h--) sizes.push([w, h]);
  sizes.sort((a, b) => b[0] * b[1] - a[0] * a[1] || b[1] - a[1]);
  for (const [w, h] of sizes) {
    const p = [Math.min(cell.col, cols - w), Math.min(cell.row, rows - h), w, h];
    if (fits(place, grid, p)) return p;
  }
  return null;
}

/**
 * Change the grid to `to` [cols, rows]. Places are kept as they are (cells are counted
 * from the top-left, so new tracks are added at the right and bottom, and the existing
 * ones get narrower or shorter). A shrink that would cut a card is refused, naming the
 * cards in the way. -> {grid: `to`, or null when refused (or not whole numbers >= 1),
 * place (unchanged), cut: [ids]}.
 */
export function resizeGrid(place, grid, to) {
  const ok = Array.isArray(to) && to.length === 2 && to.every((n) => Number.isInteger(n) && n >= 1);
  if (!ok) return { grid: null, place, cut: [] };
  const cut = Object.keys(place).filter((id) => !inside(place[id], to));
  return { grid: cut.length ? null : [to[0], to[1]], place, cut };
}

/**
 * The editable places of a stored layout: for each card id in `ids` with a place that
 * layout.js would draw ([col, row, colspan = 1, rowspan = 1], whole numbers, inside the
 * grid), padded to four numbers. Cards with no place or a broken one are left out: they
 * aren't drawn, so the editor lists them as unplaced.
 */
export function cleanPlace(place, grid, ids) {
  const out = {};
  for (const id of ids) {
    const p = place && Object.prototype.hasOwnProperty.call(place, id) ? place[id] : null;
    if (!Array.isArray(p) || p.length < 2 || p.length > 4) continue;
    const q = [p[0], p[1], p[2] ?? 1, p[3] ?? 1];
    if (q.every((n) => Number.isInteger(n)) && inside(q, grid)) out[id] = q;
  }
  return out;
}
