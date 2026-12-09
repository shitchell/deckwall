// table view: an array of objects; options.columns = ["key" | {key, label, type}].
// Keys may be dotted paths. Rows carry data-item (index) and data-key (itemKey), body cells
// data-col (the column key); the card's `items.detail` shows in a tr.row-detail (one td
// spanning every column) after an expanded row.
// options.sort: {by, desc?, as?: "time"} or a list of them (spec/sort.md). Only the
// display order changes: data-item stays the row's index in the source value (gestures
// map it back) and data-key its own itemKey, so expand, taps and cues hit the same row.
// Column types (default: plain text):
//   status  a ✓ / ✗ / ! / – badge, a spinner while busy (--spin-duration), a pulsing
//           two-squares mark while the work runs elsewhere, in the background, or an ASCII
//           >_ while a shell command runs (accent) or looks stuck (red), a filled gauge
//           when full (a Claude session's context), the gauge squeezing while it
//           compacts (see statusKind)
//   ago     a timestamp (ISO string or epoch seconds) as "1h13m ago"; ticks per minute
//   avatar  {name, image?, initials?} or a name string: the image, else initials
//   icon    an icon (icons.js) per value: {icons: {value: name}, colors?: {value: css},
//           fallback?: name or text}; the raw value is the tooltip and aria-label
//   action  a small button per row, {icon?: name (default check), label, do: <action>}:
//           a tap on it runs `do` with that row's context instead of the row's tap
//           rules (gestures.js columnAction); `label` is its aria-label and tooltip, and
//           its header cell is blank. The table element keeps the specs by column index
//           (table.__colActions); each button carries its index (data-col-action).
// Other options: empty: "<text>" (shown instead of the table when there are no rows);
// header: false (no header row); per column strong: true (bold),
// nowrap: true (one line) and ellipsis: true (one line, takes the remaining width,
// trails off with "…"), sub: "<key>" (that key's value as a muted second line under
// the cell's own, e.g. a chat name under its sender; none when empty) and lines: n
// (wraps, but at most n lines, then "…"; the full text is the tooltip).
import { h, toStr, opts, isObj, getPath, itemsOf, itemKey, expandedKeys, detailElement, animateOpened } from './util.js';
import { sortedIndices } from '../sorting.js';
import { iconElement } from '../icons.js';

// A column spec -> {key, label, type} plus strong/ellipsis/nowrap/icons/colors/fallback
// when set.
function column(c) {
  if (!isObj(c)) return { key: toStr(c), label: toStr(c), type: '' };
  const col = { key: toStr(c.key), label: toStr(c.label ?? c.key), type: toStr(c.type) };
  if (c.strong === true) col.strong = true;
  if (c.ellipsis === true) col.ellipsis = true;
  if (c.nowrap === true) col.nowrap = true;
  if (isObj(c.icons)) col.icons = c.icons;
  if (isObj(c.colors)) col.colors = c.colors;
  if (c.fallback !== undefined && c.fallback !== null && c.fallback !== '') col.fallback = toStr(c.fallback);
  if (typeof c.sub === 'string' && c.sub) col.sub = c.sub;
  if (Number.isInteger(c.lines) && c.lines > 0) col.lines = c.lines;
  if (col.type === 'action') {
    col.label = toStr(c.label);
    if (typeof c.icon === 'string' && c.icon) col.icon = c.icon;
    if (c.do !== undefined && c.do !== null) col.do = c.do;
  }
  return col;
}

export function columnsFor(rows, options) {
  if (Array.isArray(options && options.columns)) return options.columns.map(column);
  const keys = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (isObj(r)) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
  }
  return keys.map((k) => ({ key: k, label: k, type: '' }));
}

// ---------------------------------------------------------------- status
const KINDS = {
  ok: ['succeeded', 'success', 'successful', 'passed', 'pass', 'ok', 'done', 'true'],
  bad: ['failed', 'failure', 'fail', 'error', 'errored', 'bad', 'broken', 'false'],
  warn: ['partiallysucceeded', 'partial', 'warning', 'warn', 'unstable'],
  off: ['canceled', 'cancelled', 'skipped', 'aborted', 'idle'],
  busy: ['inprogress', 'notstarted', 'running', 'queued', 'pending', 'started', 'waiting', 'cancelling', 'postponed', ''],
  // still in progress, but not here: e.g. a Claude session whose subagents run on
  background: ['background', 'backgrounded', 'delegated', 'subagents'],
  // a shell command is running (e.g. a Claude session waiting on one), and one that has
  // run too long for a loop-prone command (grep, while, ...): probably stuck
  shell: ['shell', 'background-shell'],
  stuck: ['stuck', 'shell-stuck', 'hung'],
  // a Claude session's context is full; a compaction is shrinking it
  full: ['full', 'context-full'],
  compacting: ['compacting', 'compact'],
};
// >_ is ASCII on purpose: the K88's Android 6 fonts lack most terminal symbols
const GLYPH = { ok: '✓', bad: '✗', warn: '!', off: '–', busy: '', background: '', shell: '>_', stuck: '>_', full: '', compacting: '', unknown: '?' };

/** -> 'ok' | 'bad' | 'warn' | 'off' | 'busy' | 'background' | 'shell' | 'stuck' | 'full' | 'compacting' | 'unknown'. Missing counts as busy (no result yet). */
export function statusKind(v) {
  const s = v === null || v === undefined ? '' : String(v).toLowerCase();
  for (const [kind, words] of Object.entries(KINDS)) if (words.includes(s)) return kind;
  return 'unknown';
}

function statusCell(td, v) {
  const kind = statusKind(v);
  const badge = h('span', `status ${kind}`, GLYPH[kind]);
  badge.setAttribute('title', toStr(v) || 'in progress');
  td.appendChild(badge);
}

// ---------------------------------------------------------------- ago
function toSeconds(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v) return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms / 1000;
}

/** "now", "13m ago", "4h ago", "1h13m ago", "1d2h ago", "9d ago" ('' when invalid). */
export function agoText(v, now = Date.now() / 1000) {
  const t = toSeconds(v);
  if (t === null) return '';
  const s = Math.max(0, Math.floor(now - t));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60) % 60;
  const hr = Math.floor(s / 3600) % 24;
  const d = Math.floor(s / 86400);
  if (d >= 7) return `${d}d ago`;
  if (d) return `${d}d${hr ? `${hr}h` : ''} ago`;
  if (hr) return `${hr}h${m ? `${m}m` : ''} ago`;
  return `${m}m ago`;
}

// ---------------------------------------------------------------- avatar
/** The given initials, else the first letters of the first and last words. */
export function initialsOf(who) {
  if (isObj(who) && who.initials) return toStr(who.initials);
  const words = toStr(isObj(who) ? who.name : who).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = words[0][0];
  const last = words.length > 1 ? words[words.length - 1][0] : '';
  return (first + last).toUpperCase();
}

// A stable hue per name, so each person keeps their colour.
function hueOf(name) {
  let n = 0;
  for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) % 360;
  return n;
}

function avatarCell(td, v) {
  const name = toStr(isObj(v) ? v.name : v);
  const image = isObj(v) && typeof v.image === 'string' ? v.image : '';
  if (!name && !image) return;
  const av = h('span', 'avatar');
  av.setAttribute('title', name);
  const initials = () => {
    av.textContent = initialsOf(v);
    av.style.background = `hsl(${hueOf(name)}, 35%, 42%)`;
  };
  if (image) {
    const img = h('img');
    img.setAttribute('alt', '');
    img.setAttribute('src', image);
    // A failed image (offline, moved) falls back to initials.
    img.addEventListener('error', () => {
      av.replaceChildren();
      initials();
    });
    av.appendChild(img);
  } else {
    initials();
  }
  td.appendChild(av);
}

// ---------------------------------------------------------------- icon
const own = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);

// The value's icon (own keys only), else the fallback, else the value as text. The box
// carries the raw value as tooltip and accessible name (the svg itself is aria-hidden).
function iconCell(td, v, c) {
  const value = v === null || v === undefined ? '' : toStr(v);
  if (!value) return;
  const name = own(c.icons, value) ? c.icons[value] : (c.fallback ?? value);
  const icon = iconElement(name);
  if (!icon) return;
  const box = h('span', 'cell-icon-box');
  box.setAttribute('role', 'img');
  box.setAttribute('title', value);
  box.setAttribute('aria-label', value);
  if (own(c.colors, value) && typeof c.colors[value] === 'string') box.style.color = c.colors[value];
  box.appendChild(icon);
  td.appendChild(box);
}

// ---------------------------------------------------------------- action
// A real <button> (focusable, named) inside the row, so the gesture layer still sees
// the row's data-item; type=button, as it never submits anything.
function actionCell(td, c, index) {
  if (c.do === undefined) return;
  const btn = h('button', 'cell-action-btn');
  btn.setAttribute('type', 'button');
  btn.setAttribute('data-col-action', String(index));
  if (c.label) {
    btn.setAttribute('aria-label', c.label);
    btn.setAttribute('title', c.label);
  }
  const icon = iconElement(c.icon || 'check');
  if (icon) btn.appendChild(icon);
  td.appendChild(btn);
}

// ---------------------------------------------------------------- render
// The classes a column's header and body cells share (widths line up); `strong` is the
// body's only, so the header label stays plain.
function colClass(c) {
  const out = [];
  if (c.type) out.push(`cell-${c.type}`);
  if (c.nowrap) out.push('cell-nowrap');
  if (c.ellipsis) out.push('cell-ellipsis');
  return out.join(' ') || null;
}

function cell(c, r, index) {
  const td = typedCell(c, r, index);
  if (c.lines && !c.type) {
    // A clamped box: a td itself can't take -webkit-line-clamp.
    const text = td.textContent;
    const box = h('div', 'cell-clamp', text);
    box.style.webkitLineClamp = String(c.lines);
    td.replaceChildren(box);
    td.classList.add('cell-lines');
    if (text) td.setAttribute('title', text);
  }
  if (c.sub) {
    const sub = isObj(r) ? getPath(r, c.sub) : undefined;
    const subText = sub === null || sub === undefined ? '' : toStr(sub);
    if (subText) {
      const main = h('span', 'cell-main');
      main.append(...td.childNodes);
      td.replaceChildren(main, h('span', 'cell-sub', subText));
    }
  }
  if (c.strong) td.classList.add('cell-strong');
  if (c.nowrap) td.classList.add('cell-nowrap');
  if (c.ellipsis) {
    td.classList.add('cell-ellipsis');
    // The whole text as a tooltip, since the cell may cut it short.
    if (td.textContent && !td.getAttribute('title')) td.setAttribute('title', td.textContent);
  }
  return td;
}

function typedCell(c, r, index) {
  if (c.type === 'action') {
    const td = h('td', 'cell-action');
    actionCell(td, c, index);
    return td;
  }
  const v = isObj(r) ? getPath(r, c.key) : undefined;
  if (c.type === 'icon') {
    const td = h('td', 'cell-icon');
    iconCell(td, v, c);
    return td;
  }
  if (c.type === 'status') {
    const td = h('td', 'cell-status');
    statusCell(td, v);
    return td;
  }
  if (c.type === 'avatar') {
    const td = h('td', 'cell-avatar');
    avatarCell(td, v);
    return td;
  }
  if (c.type === 'ago') {
    const td = h('td', 'cell-ago', agoText(v));
    if (v !== null && v !== undefined && v !== '') td.setAttribute('title', toStr(v));
    return td;
  }
  return h('td', null, isObj(r) ? v : '');
}

function render(el, data, card, ctx) {
  const rows = itemsOf(data);
  const expanded = expandedKeys(card, ctx);
  const details = [];
  const o = opts(card);
  if (!rows.length && typeof o.empty === 'string' && o.empty) {
    el.replaceChildren(h('div', 'table-empty', o.empty));
    el.__expanded = [];
    return;
  }
  const cols = columnsFor(rows, o);
  const table = h('table', 'view-table');
  if (cols.some((c) => c.ellipsis)) table.classList.add('has-ellipsis');
  let thead = null;
  if (o.header !== false) {
    thead = h('thead');
    const htr = h('tr');
    for (const c of cols) htr.appendChild(h('th', colClass(c), c.type === 'action' ? '' : c.label));
    thead.appendChild(htr);
  }
  const tbody = h('tbody');
  for (const i of sortedIndices(rows, o.sort)) {
    const r = rows[i];
    const tr = h('tr');
    const key = itemKey(r, i);
    tr.setAttribute('data-item', String(i));
    tr.setAttribute('data-key', key);
    cols.forEach((c, ci) => {
      // data-col: the column key, verbatim (dotted too), so a `field` cue can find the cell.
      const td = cell(c, r, ci);
      td.setAttribute('data-col', c.key);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
    if (expanded && expanded.includes(key)) {
      // Same data-item/data-key as its row, so a tap on the detail acts on that row
      // (as in a list, where the detail sits inside the li). The div animates; a tr can't.
      const dtr = h('tr', 'row-detail');
      dtr.setAttribute('data-item', String(i));
      dtr.setAttribute('data-key', key);
      const td = h('td');
      td.setAttribute('colspan', String(Math.max(1, cols.length)));
      const box = detailElement(card, r, data);
      td.appendChild(box);
      dtr.appendChild(td);
      tbody.appendChild(dtr);
      details.push([key, box]);
    }
  }
  // The action columns' `do`, by column index, for gestures.js columnAction.
  if (cols.some((c) => c.do !== undefined)) table.__colActions = cols.map((c) => c.do);
  if (thead) table.appendChild(thead);
  table.appendChild(tbody);
  const top = el.scrollTop;
  el.replaceChildren(table);
  el.scrollTop = top;
  animateOpened(el, details, expanded);
}

// Relative times go stale, so a table with an `ago` column re-renders each minute.
function tick(card) {
  const cols = opts(card).columns;
  return Array.isArray(cols) && cols.some((c) => isObj(c) && c.type === 'ago') ? 60000 : 0;
}

export default { render, update: render, tick };
