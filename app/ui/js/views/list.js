// list view: strings or {text|title, sub, id, done, url}. A checklist when
// options.checklist is set or any item has a boolean `done`.
import { h, toStr, opts, isObj } from './util.js';

export function normalizeItems(data) {
  if (!Array.isArray(data)) return [];
  return data.map((it) =>
    isObj(it)
      ? { text: toStr(it.text ?? it.title), sub: toStr(it.sub), id: it.id ?? null, done: it.done, url: it.url ?? null }
      : { text: toStr(it), sub: '', id: null, done: undefined, url: null },
  );
}

function render(el, data, card) {
  const o = opts(card);
  const items = normalizeItems(data);
  const checklist = !!o.checklist || items.some((it) => typeof it.done === 'boolean');
  const ul = h('ul', checklist ? 'view-list checklist' : 'view-list');
  items.forEach((it, i) => {
    const li = h('li', it.done ? 'item done' : 'item');
    li.setAttribute('data-item', String(i));
    if (it.id !== null) li.setAttribute('data-id', toStr(it.id));
    if (it.url) li.setAttribute('data-url', toStr(it.url));
    if (checklist) li.appendChild(h('span', 'check', it.done ? '☑' : '☐'));
    const body = h('span', 'body');
    body.appendChild(h('span', 'text', it.text));
    if (it.sub) body.appendChild(h('span', 'sub', it.sub));
    li.appendChild(body);
    ul.appendChild(li);
  });
  if (!items.length && o.empty) ul.appendChild(h('li', 'empty', o.empty));
  const top = el.scrollTop;
  el.replaceChildren(ul);
  el.scrollTop = top;
}

export default { render, update: render };
