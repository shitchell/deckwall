// Layout editing geometry (pure): the cell under a point, resizing a card by an edge,
// moving it (swapping with a card it lands on), and a layout from on-screen rects for
// dashboards that only autoflow. Placements are [col, row, colspan, rowspan] in a
// [cols, rows] grid, as in dashboard `layouts.<orientation>.place`.

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/**
 * box: the grid's {left, top, width, height} plus its `pad` (padding) and `gap` in px.
 * -> {col, row} of the cell containing (x, y), clamped into the grid.
 */
export function cellAt(x, y, box, [cols, rows]) {
  const cw = (box.width - 2 * box.pad - (cols - 1) * box.gap) / cols;
  const ch = (box.height - 2 * box.pad - (rows - 1) * box.gap) / rows;
  const col = Math.floor((x - box.left - box.pad + box.gap / 2) / (cw + box.gap));
  const row = Math.floor((y - box.top - box.pad + box.gap / 2) / (ch + box.gap));
  return { col: clamp(col, 0, cols - 1), row: clamp(row, 0, rows - 1) };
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
 * A layout for an autoflow dashboard from its cards' rects ({id: {left, top, width,
 * height}}), the grid box (as for cellAt) and its column count. Row height is taken
 * from the shortest card. -> {grid: [cols, rows], place}.
 */
export function layoutFromRects(rects, box, cols) {
  const cw = (box.width - 2 * box.pad - (cols - 1) * box.gap) / cols;
  const heights = Object.values(rects).map((r) => r.height).filter((h) => h > 0);
  const ch = heights.length ? Math.min(...heights) : 1;
  const place = {};
  let rows = 1;
  for (const [id, r] of Object.entries(rects)) {
    const col = clamp(Math.round((r.left - box.left - box.pad) / (cw + box.gap)), 0, cols - 1);
    const row = Math.max(0, Math.round((r.top - box.top - box.pad) / (ch + box.gap)));
    const colspan = clamp(Math.round((r.width + box.gap) / (cw + box.gap)), 1, cols - col);
    const rowspan = Math.max(1, Math.round((r.height + box.gap) / (ch + box.gap)));
    place[id] = [col, row, colspan, rowspan];
    rows = Math.max(rows, row + rowspan);
  }
  return { grid: [cols, rows], place };
}
