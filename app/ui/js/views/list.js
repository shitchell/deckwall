// list view: strings or {text|title, sub, id, done, url} (or {items: [...]}, see itemsOf). A checklist when
// options.checklist is set or any item has a boolean `done`. Rows carry data-item (index) and
// data-key (itemKey); the card's `items.detail` shows as div.item-detail in an expanded row.
//   options.lead: a template rendered per item with {item, data, card} and shown bold
//   before the text, e.g. "{{item.key}}" for Jira. Plain text (no markdown); an empty
//   result is left out.
//   options.sort: {by, desc?, as?: "time"} or a list of them (spec/sort.md). Only the
//   display order changes: data-item stays the item's index in the source value
//   (gestures map it back) and data-key its own itemKey.
import { h, toStr, opts, isObj, itemsOf, itemKey, expandedKeys, detailElement, animateOpened, subContext } from './util.js';
import { render as renderTemplate } from '../template.js';
import { sortedIndices } from '../sorting.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['checklist', 'empty', 'lead', 'sort'];

export function normalizeItems(data) {
  if (!Array.isArray(data)) return [];
  return data.map((it) =>
    isObj(it)
      ? { text: toStr(it.text ?? it.title), sub: toStr(it.sub), id: it.id ?? null, done: it.done, url: it.url ?? null }
      : { text: toStr(it), sub: '', id: null, done: undefined, url: null },
  );
}

function render(el, data, card, ctx) {
  const o = opts(card);
  const expanded = expandedKeys(card, ctx);
  const details = [];
  const rows = itemsOf(data);
  const items = normalizeItems(rows);
  const checklist = !!o.checklist || items.some((it) => typeof it.done === 'boolean');
  const ul = h('ul', checklist ? 'view-list checklist' : 'view-list');
  for (const i of sortedIndices(rows, o.sort)) {
    const it = items[i];
    const li = h('li', it.done ? 'item done' : 'item');
    const key = itemKey(rows[i], i);
    li.setAttribute('data-item', String(i));
    li.setAttribute('data-key', key);
    if (it.id !== null) li.setAttribute('data-id', toStr(it.id));
    if (it.url) li.setAttribute('data-url', toStr(it.url));
    if (checklist) li.appendChild(h('span', 'check', it.done ? '☑' : '☐'));
    const body = h('span', 'body');
    const lead = typeof o.lead === 'string' && o.lead ? renderTemplate(o.lead, subContext(ctx, { item: rows[i], data, card })).trim() : '';
    const line = h('span', 'text');
    if (lead) {
      line.appendChild(h('b', 'lead', lead));
      line.appendChild(document.createTextNode(' '));
    }
    line.appendChild(document.createTextNode(it.text));
    body.appendChild(line);
    if (it.sub) body.appendChild(h('span', 'sub', it.sub));
    li.appendChild(body);
    if (expanded && expanded.includes(key)) {
      const box = detailElement(card, rows[i], data, ctx);
      li.classList.add('expanded');
      li.appendChild(box);
      details.push([key, box]);
    }
    ul.appendChild(li);
  }
  if (!items.length && o.empty) ul.appendChild(h('li', 'empty', o.empty));
  const top = el.scrollTop;
  el.replaceChildren(ul);
  el.scrollTop = top;
  animateOpened(el, details, expanded);
}

export default { render, update: render };
