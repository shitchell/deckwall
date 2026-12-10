// Small helpers shared by the view modules (v0 plan §1.10, Task 14).
import { toStr, render as renderTemplate } from '../template.js';
import { renderMarkdown } from '../markdown.js';

export { toStr };

// Durations follow v0 plan §1.6 (twin of app/config.py parse_duration; shared
// vectors in spec/duration-vectors.json): a number is SECONDS; a string must
// carry a unit: "500ms", "1.2s", ".5s", "10m", "1h".
const UNITS = { ms: 0.001, s: 1, m: 60, h: 3600 };
const DURATION_RE = /^(\d+(?:\.\d+)?|\.\d+)(ms|s|m|h)$/;

// -> seconds, or null when invalid.
export function durationSeconds(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== 'string') return null;
  const m = DURATION_RE.exec(v.trim());
  return m ? parseFloat(m[1]) * UNITS[m[2]] : null;
}

// -> milliseconds (what timers want); invalid -> dflt (also milliseconds).
export function parseDuration(v, dflt = 0) {
  const s = durationSeconds(v);
  return s === null ? dflt : Math.round(s * 1000);
}

// createElement + optional class + optional text (always via textContent).
export function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = toStr(text);
  return e;
}

// Dotted path lookup ("a.b.0.c"); missing -> undefined.
export function getPath(obj, path) {
  let cur = obj;
  for (const seg of String(path).split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[seg];
  }
  return cur;
}

// A card without options gets one shared frozen {}, so identity checks on the
// options object (e.g. the clock view's DOM cache) hold from render to render.
const NO_OPTIONS = Object.freeze({});
export const opts = (card) => (card && card.options) || NO_OPTIONS;
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// A font-size that is `max` or smaller, so about `chars` characters fit the width of
// the nearest size container (`container-type`, cq units: Chromium 105+), and under
// an optional height cap such as '60cqh'. No measuring, so no reflow: it follows
// resizes and rotation in pure CSS. 0.6em is about one bold tabular digit. Browsers
// without cq units drop the declaration and keep the stylesheet size.
export function fitFontSize(chars, max = 'var(--font-size-display)', heightCap = '') {
  const parts = [max, `calc(100cqw / ${(Math.max(1, chars) * 0.6).toFixed(2)})`];
  if (heightCap) parts.push(heightCap);
  return `min(${parts.join(', ')})`;
}

// The rows of a list-like value: an array, or the `items` of {items: [...], ...} (a
// source that also returns e.g. a total). Anything else is no rows.
export function itemsOf(data) {
  if (Array.isArray(data)) return data;
  return isObj(data) && Array.isArray(data.items) ? data.items : [];
}

// ---------------------------------------------------------------- expandable rows
// A card with `items.detail` (a markdown template) shows it under each expanded row;
// the `expand` action (actions.js) toggles keys in ui.expanded.<card id>.

// A row's identity, as a string: its `id`, else `key`, else its index. Rows carry it as
// data-key, and the `expand` action reads it back from there (gestures -> ctx.itemKey).
export function itemKey(item, index) {
  const k = isObj(item) ? item.id ?? item.key ?? index : index;
  return k === null || k === undefined ? '' : String(k);
}

// -> the expanded keys after toggling `key` (a new array; the input is not touched).
// Without `many`, opening a row closes the others: at most one key.
export function toggleExpanded(list, key, many) {
  const cur = Array.isArray(list) ? list.map(String) : [];
  const k = String(key);
  if (cur.includes(k)) return cur.filter((x) => x !== k);
  return many ? [...cur, k] : [k];
}

// The expanded keys of this card (strings), or null when it has no `items.detail`.
export function expandedKeys(card, ctx) {
  if (typeof card?.items?.detail !== 'string') return null;
  const list = ctx?.ui?.expanded?.[card.id];
  return Array.isArray(list) ? list.map(String) : [];
}

// A template context built inside a view: `extra` plus the card context's clock/units
// (`settings`, `prefs`), so units filters (|time, |temp, ...) keep the card's prefs.
export function subContext(ctx, extra) {
  return { settings: ctx?.settings, prefs: ctx?.prefs, ...extra };
}

// A div.item-detail holding the card's detail template rendered for one row, as markdown.
export function detailElement(card, item, data, ctx) {
  const box = h('div', 'item-detail');
  box.appendChild(renderMarkdown(renderTemplate(card.items.detail, subContext(ctx, { item, data, card }))));
  return box;
}

// Animate details that just opened (their key was not expanded in the previous render
// of `el`) from 0 to their natural height; collapsing is instant. Call once the details
// are in the DOM. Skipped where Element.animate is missing (tests' fake DOM).
export function animateOpened(el, details, keys) {
  const before = new Set(el.__expanded || []);
  el.__expanded = keys || [];
  for (const [key, box] of details) {
    if (before.has(key) || typeof box.animate !== 'function') continue;
    const height = box.getBoundingClientRect().height;
    if (!height) continue;
    // .item-detail is overflow: hidden (base.css), so the content clips while it grows.
    box.animate([{ height: '0px' }, { height: `${height}px` }], { duration: 180, easing: 'ease-out' });
  }
}
