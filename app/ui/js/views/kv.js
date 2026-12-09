// kv view: an object or [[k, v]] pairs.
//   options.rows: [{label, key}] shows just these, in order; `key` is a dotted path
//   into the data (e.g. "teams.count"), and `label` defaults to the key.
//   options.big: larger values, for a card of a few headline numbers.
import { h, toStr, isObj, opts, getPath } from './util.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['rows', 'big'];
export const ROW_KEYS = ['label', 'key'];

export function entriesOf(data) {
  if (Array.isArray(data)) return data.filter(Array.isArray).map((p) => [toStr(p[0]), toStr(p[1])]);
  if (isObj(data)) return Object.entries(data).map(([k, v]) => [k, toStr(v)]);
  return [];
}

/** [[label, value]] for options.rows; a missing path gives ''. */
export function rowsOf(data, rows) {
  return rows
    .filter(isObj)
    .map((r) => [toStr(r.label ?? r.key), data === null || data === undefined ? '' : toStr(getPath(data, toStr(r.key)) ?? '')]);
}

function render(el, data, card) {
  const o = opts(card);
  const table = h('table', o.big ? 'view-kv big' : 'view-kv');
  for (const [k, v] of Array.isArray(o.rows) ? rowsOf(data, o.rows) : entriesOf(data)) {
    const tr = h('tr');
    tr.appendChild(h('th', 'k', k));
    tr.appendChild(h('td', 'v', v));
    table.appendChild(tr);
  }
  el.replaceChildren(table);
}

export default { render, update: render };
