// Small helpers shared by the view modules (v0 plan §1.10, Task 14).
import { toStr } from '../template.js';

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
