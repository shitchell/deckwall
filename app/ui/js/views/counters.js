// counters view: a grid of equal tiles, each an icon over a count (e.g. unread Teams and
// Outlook). Tiles wrap into new rows as the card narrows (CSS grid auto-fill).
//   options.items: [{icon, value, label?, when?}]
//     icon   a built-in icon name (icons.js: mail, chat, bell, ticket, build, calendar,
//            alert, check, star) or any text (an emoji, a short word)
//     value  a template rendered with the card context ({data, card, source, ui, now}),
//            e.g. "{{data.teams.count}}"; a non-string is shown as it is
//     label  the accessible name and tooltip (with the full count); the tile's data-key
//     when   an expression over the card context; falsy hides the tile
//   options.labels: true shows each label under its count.
//   options.abbreviate: false turns off 1234 -> 1.2k (k, M, B, T).
//   options.zero: "dim" (default), "hide" or "show" for tiles whose count is 0.
// Empty values show as "–". Tiles carry data-item (the item's index in options.items) and
// data-key (its label, else that index), so gestures and update cues can target them.
import { h, toStr, opts, isObj, fitFontSize } from './util.js';
import { render as renderTemplate, nowInterval } from '../template.js';
import { matches } from '../expr.js';
import { iconElement } from '../icons.js';

const NUM_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const SUFFIXES = ['', 'k', 'M', 'B', 'T'];
const DASH = '–';

const numberOf = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && NUM_RE.test(v.trim())) return Number(v.trim());
  return null;
};

// One decimal under 10 (dropping ".0"), whole numbers from 10.
const short = (x) => (x < 9.95 ? String(Math.round(x * 10) / 10) : String(Math.round(x)));

/**
 * 1234 -> "1.2k", 34567890 -> "35M", up to "T" (5e15 -> "5000T"). Numbers and numeric
 * strings only; anything else comes back unchanged.
 */
export function abbreviateCount(v) {
  const n = numberOf(v);
  if (n === null) return typeof v === 'string' ? v : toStr(v);
  const sign = n < 0 ? '-' : '';
  let x = Math.abs(n);
  if (x < 1000) return String(n);
  let k = 0;
  while (x >= 1000 && k < SUFFIXES.length - 1) {
    x /= 1000;
    k += 1;
  }
  // 999.5k rounds to 1000k: carry into the next suffix.
  if (Math.round(x) >= 1000 && k < SUFFIXES.length - 1) {
    x /= 1000;
    k += 1;
  }
  return sign + short(x) + SUFFIXES[k];
}

// "1234567.5" -> "1,234,567.5"
function grouped(s) {
  const [int, frac] = s.split('.');
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === undefined ? g : `${g}.${frac}`;
}

/**
 * A rendered value -> {text (shown), full (for the tooltip), zero}. Empty or missing
 * gives a dash; numbers are abbreviated unless `abbreviate` is false; other text is
 * shown as it is.
 */
export function countText(raw, abbreviate = true) {
  const s = raw === null || raw === undefined ? '' : toStr(raw).trim();
  if (!s) return { text: DASH, full: '', zero: false };
  if (!NUM_RE.test(s)) return { text: s, full: s, zero: false };
  return { text: abbreviate ? abbreviateCount(s) : s, full: grouped(s), zero: Number(s) === 0 };
}

// About how many bold digits wide `text` is, for fitFontSize: letters (k, M, B, T and
// words) run wider than tabular digits, separators narrower. A little slack for the
// tile's rounding; the CSS ellipsis catches whatever still doesn't fit.
function digitWidths(text) {
  let w = 0.4;
  for (const c of text) {
    if (c >= '0' && c <= '9') w += 1;
    else if (c === '.' || c === ',' || c === ':') w += 0.5;
    else if (c >= 'A' && c <= 'Z') w += 1.4;
    else w += 1.2;
  }
  return w;
}

function templateContext(data, card, ctx) {
  return {
    ui: {},
    ...ctx,
    data,
    card: ctx?.card ?? { id: card?.id ?? null, title: card?.title ?? null },
    now: ctx?.now ?? Date.now() / 1000,
  };
}

function render(el, data, card, ctx) {
  const o = opts(card);
  const abbreviate = o.abbreviate !== false;
  const zero = o.zero === 'hide' || o.zero === 'show' ? o.zero : 'dim';
  const labels = o.labels === true;
  const tctx = templateContext(data, card, ctx);
  const root = h('div', labels ? 'view-counters with-labels' : 'view-counters');
  const grid = h('div', 'counters-grid');
  root.appendChild(grid);
  const items = Array.isArray(o.items) ? o.items : [];
  items.forEach((it, i) => {
    if (!isObj(it) || !matches(it.when, tctx)) return;
    const raw = typeof it.value === 'string' ? renderTemplate(it.value, tctx) : it.value;
    const c = countText(raw, abbreviate);
    if (c.zero && zero === 'hide') return;
    const label = toStr(it.label ?? '');
    const tile = h('div', c.zero && zero === 'dim' ? 'counter zero' : 'counter');
    tile.setAttribute('data-item', String(i));
    tile.setAttribute('data-key', label || String(i));
    const tip = label && c.full ? `${label}: ${c.full}` : label || c.full;
    if (tip) {
      tile.setAttribute('title', tip);
      tile.setAttribute('aria-label', tip);
      tile.setAttribute('role', 'img');
    }
    // tile (size container: its shape picks the layout) > body (flex: a column when the
    // tile is tall or square, a row when it is wider than tall) > icon, num, label. num is
    // a size container too, so the count fits its own box whichever way the body runs.
    const body = h('div', 'counter-body');
    const icon = iconElement(it.icon);
    if (icon) {
      const box = h('span', 'counter-icon');
      box.appendChild(icon);
      body.appendChild(box);
    }
    const num = h('span', 'counter-num');
    if (tip) num.setAttribute('title', tip);
    const value = h('span', 'counter-value', c.text);
    value.style.fontSize = fitFontSize(digitWidths(c.text), 'var(--font-size-display)', '92cqh');
    num.appendChild(value);
    body.appendChild(num);
    if (labels && label) body.appendChild(h('span', 'counter-label', label));
    tile.appendChild(body);
    grid.appendChild(tile);
  });
  el.replaceChildren(root);
}

/** Re-render on the shared ticker when a value template renders `now`. */
function tick(card) {
  const items = opts(card).items;
  return Array.isArray(items) ? nowInterval(...items.map((it) => (isObj(it) && typeof it.value === 'string' ? it.value : ''))) : 0;
}

export default { render, update: render, tick };
