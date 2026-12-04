// kv view: an object or [[k, v]] pairs.
import { h, toStr, isObj } from './util.js';

export function entriesOf(data) {
  if (Array.isArray(data)) return data.filter(Array.isArray).map((p) => [toStr(p[0]), toStr(p[1])]);
  if (isObj(data)) return Object.entries(data).map(([k, v]) => [k, toStr(v)]);
  return [];
}

function render(el, data) {
  const table = h('table', 'view-kv');
  for (const [k, v] of entriesOf(data)) {
    const tr = h('tr');
    tr.appendChild(h('th', 'k', k));
    tr.appendChild(h('td', 'v', v));
    table.appendChild(tr);
  }
  el.replaceChildren(table);
}

export default { render, update: render };
