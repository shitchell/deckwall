// table view: an array of objects; options.columns = ["key" | {key, label}].
// Keys may be dotted paths. Rows carry data-item.
import { h, toStr, opts, isObj, getPath } from './util.js';

export function columnsFor(rows, options) {
  if (Array.isArray(options && options.columns)) {
    return options.columns.map((c) => (isObj(c) ? { key: toStr(c.key), label: toStr(c.label ?? c.key) } : { key: toStr(c), label: toStr(c) }));
  }
  const keys = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (isObj(r)) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
  }
  return keys.map((k) => ({ key: k, label: k }));
}

function render(el, data, card) {
  const rows = Array.isArray(data) ? data : [];
  const cols = columnsFor(rows, opts(card));
  const table = h('table', 'view-table');
  const thead = h('thead');
  const htr = h('tr');
  for (const c of cols) htr.appendChild(h('th', null, c.label));
  thead.appendChild(htr);
  const tbody = h('tbody');
  rows.forEach((r, i) => {
    const tr = h('tr');
    tr.setAttribute('data-item', String(i));
    for (const c of cols) tr.appendChild(h('td', null, isObj(r) ? getPath(r, c.key) : ''));
    tbody.appendChild(tr);
  });
  table.appendChild(thead);
  table.appendChild(tbody);
  const top = el.scrollTop;
  el.replaceChildren(table);
  el.scrollTop = top;
}

export default { render, update: render };
