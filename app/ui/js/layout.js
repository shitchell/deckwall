// Pure grid layout: which cards go where for one dashboard + orientation.
// Placements count from 0 and must fit: col + colspan <= cols, row + rowspan <= rows.

const SIZES = { s: [1, 1], w: [2, 1], t: [1, 2], l: [2, 2] };

const isInt = (n) => Number.isInteger(n);

function cardMap(cards) {
  if (Array.isArray(cards)) {
    const m = {};
    for (const c of cards) if (c && c.id != null) m[c.id] = c;
    return m;
  }
  return cards || {};
}

function validGrid(grid) {
  return Array.isArray(grid) && grid.length === 2 && grid.every((n) => isInt(n) && n > 0);
}

/** [col, row, colspan=1, rowspan=1] inside [cols, rows] -> item, else null. */
function placement(id, place, [cols, rows]) {
  if (!Array.isArray(place) || place.length < 2 || place.length > 4) return null;
  const [col, row, colspan = 1, rowspan = 1] = place;
  if (![col, row, colspan, rowspan].every(isInt)) return null;
  if (col < 0 || row < 0 || colspan < 1 || rowspan < 1) return null;
  if (col + colspan > cols || row + rowspan > rows) return null;
  return { id, col, row, colspan, rowspan };
}

/**
 * computeLayout(dashboard, orientation, cards) ->
 *   {grid: [c, r] | null, items: [{id, col, row, colspan, rowspan}], autoflow: bool}
 * `cards` is {id: card} or [card]; it supplies `size` for autoflow.
 * Autoflow items have col/row null (CSS places them) and spans from the card size.
 */
export function computeLayout(dashboard, orientation, cards) {
  const ids = (dashboard && Array.isArray(dashboard.cards)) ? dashboard.cards : [];
  const layout = dashboard?.layouts?.[orientation];
  if (layout && validGrid(layout.grid)) {
    const place = layout.place || {};
    const items = [];
    for (const id of ids) {
      if (!Object.prototype.hasOwnProperty.call(place, id)) continue;
      const item = placement(id, place[id], layout.grid);
      if (item) items.push(item);
    }
    return { grid: [layout.grid[0], layout.grid[1]], items, autoflow: false };
  }
  const byId = cardMap(cards);
  const items = ids.map((id) => {
    const [colspan, rowspan] = SIZES[byId[id]?.size] || SIZES.s;
    return { id, col: null, row: null, colspan, rowspan };
  });
  return { grid: null, items, autoflow: true };
}
