// todo view: a todo source's value ({items, addTo, addToState, canAdd, multi, ...}; see
// docs/plans/2026-12-09-todo.md Task 5). The server orders the items (open first, done
// last) and gives each its `depth`; this view keeps that order. Rows carry data-item
// (index in data.items) and data-key (item.key), so gestures hand the row's item to the
// rules: ITEM_ON below (tap toggles, long-press opens the built-in `todo-item` menu),
// before the card's own `items.on`, which wins for the same gesture.
//   options.empty: text when there are no items (default "Nothing to do").
//   options.tags: "auto" (default: a faint provider tag per row when the source merges
//   more than one provider, data.multi), true or false.
// The ➕ row (only while the card is focused and the source has an addTo; once shown it
// stays, blocked, if a refresh briefly has no addTo) is a real <input>, so the on-screen
// keyboard opens. A draft left in it when the card unfocuses comes back on refocus. Enter or ➕ sends a `card-action` event
// (app.js runs it). A data update rebuilds the item rows only: the ➕ row element, its
// typed text and its focus survive, so a poll never closes the keyboard.
// No timestamps are shown here; any added later go through units (|time, |date).
import { h, toStr, opts, isObj, itemsOf } from './util.js';

export const OPTION_KEYS = ['empty', 'tags'];

// A row's padding-left is this theme variable times its depth (spec/registry.json).
const INDENT_VAR = '--todo-indent';

/** Default row rules (gestures.js cardRulesFor puts them before the card's items.on). */
export const ITEM_ON = [
  {
    gesture: 'tap',
    when: 'card.focused && item && !item.offline',
    do: { action: 'toggle', args: { provider: '{{item.provider}}', id: '{{item.id}}' } },
  },
  { gesture: 'longpress', when: 'card.focused && item', do: { menu: 'todo-item' } },
];

/** -> [{index, item, depth}]: the object items of a todo value, in its order. */
export function rowsOf(data) {
  const out = [];
  itemsOf(data).forEach((item, index) => {
    if (!isObj(item)) return;
    const d = Number(item.depth);
    out.push({ index, item, depth: Number.isInteger(d) && d > 0 ? d : 0 });
  });
  return out;
}

/** "libre:text" -> "libre" (the node a provider lives on). */
export function tagOf(provider) {
  const s = toStr(provider);
  const i = s.indexOf(':');
  return i > 0 ? s.slice(0, i) : s;
}

// provider -> its tag: the node name, or the full name when two providers share a node.
function tagsFor(rows) {
  const providers = [...new Set(rows.map((r) => toStr(r.item.provider)))];
  const perNode = {};
  for (const p of providers) perNode[tagOf(p)] = (perNode[tagOf(p)] || 0) + 1;
  const out = {};
  for (const p of providers) out[p] = perNode[tagOf(p)] > 1 ? p : tagOf(p);
  return out;
}

function showTags(o, data) {
  if (o.tags === true || o.tags === 'true') return true;
  if (o.tags === false || o.tags === 'false') return false;
  return isObj(data) && data.multi === true;
}

function rowElement({ index, item, depth }, tag) {
  const li = h('li', 'item');
  li.setAttribute('data-item', String(index));
  li.setAttribute('data-key', toStr(item.key ?? `${toStr(item.provider)}/${toStr(item.id)}`));
  li.style.setProperty('padding-left', `calc(var(${INDENT_VAR}) * ${depth})`);
  if (item.done) li.classList.add('done');
  if (item.offline) li.classList.add('offline');
  li.appendChild(h('span', 'check', item.done ? '☑' : '☐'));
  li.appendChild(h('span', 'text', toStr(item.text)));
  const p = item.progress;
  if (isObj(p) && Number(p.total) > 0) li.appendChild(h('span', 'count', `${Number(p.done) || 0}/${Number(p.total)}`));
  if (tag) li.appendChild(h('span', 'tag', tag));
  return li;
}

// ---------------------------------------------------------------- the ➕ row

function addRowElement() {
  const li = h('li', 'add-row');
  li.setAttribute('data-chrome', 'todo-add'); // gestures ignore pointers here
  const input = h('input', 'add-input');
  input.type = 'text';
  input.placeholder = 'Add item…';
  input.setAttribute('enterkeyhint', 'done');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('aria-label', 'Add item');
  const btn = h('button', 'add-btn', '➕');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Add');
  const hint = h('span', 'add-hint');
  li.append(input, btn, hint);
  const state = { pending: false, blocked: false };
  li.__todoAdd = state;

  const submit = () => {
    if (state.pending || state.blocked) return;
    const text = String(input.value || '').trim();
    if (!text) return;
    state.pending = true;
    li.classList.add('busy');
    const sent = input.value;
    const done = (ok) => {
      state.pending = false;
      li.classList.remove('busy');
      if (ok && input.value === sent) input.value = '';
      if (typeof input.focus === 'function') input.focus({ preventScroll: true });
    };
    // The text travels as {{input}} in the context, so a "{{...}}" typed in it is kept
    // as typed rather than rendered as a template.
    li.dispatchEvent(new CustomEvent('card-action', {
      bubbles: true,
      detail: { do: { action: 'add', args: { text: '{{input}}' } }, extra: { input: text }, done },
    }));
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
  // Keep the focus (and the keyboard) in the field when the button is pressed.
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    submit();
  });
  return li;
}

// A blocked row is read-only, not disabled: a focused field keeps its focus (the
// keyboard stays open) and its text. With no addTo in this value (not loaded, an
// error), the row names the last addTo it had.
function syncAddRow(li, data) {
  const input = li.querySelector('input');
  const hint = li.querySelector('.add-hint');
  const has = isObj(data) && typeof data.addTo === 'string' && data.addTo !== '';
  if (has) li.__todoAdd.addTo = data.addTo;
  const addTo = toStr(li.__todoAdd.addTo);
  const state = has ? toStr(data.addToState || 'ok') : 'error';
  let msg = '';
  if (state === 'offline') msg = `${addTo} is offline`;
  else if (state !== 'ok' || data.canAdd === false) msg = `${addTo} can't add items now`;
  input.readOnly = !!msg;
  li.__todoAdd.blocked = !!msg;
  li.classList.toggle('blocked', !!msg);
  hint.textContent = msg;
}

// ---------------------------------------------------------------- render / update

function draw(el, data, card, ctx) {
  const o = opts(card);
  const rows = rowsOf(data);
  const old = el.querySelector('ul');
  const ul = old && old.classList.contains('view-todo') ? old : h('ul', 'view-todo');
  let add = ul.querySelector('.add-row');
  const focused = !!ctx?.card?.focused;
  const hasAddTo = isObj(data) && typeof data.addTo === 'string' && data.addTo !== '';
  // A row already shown stays while the card is focused, even when a refresh briefly
  // has no addTo (it shows as blocked), so a typed draft is never dropped.
  const wantAdd = focused && (hasAddTo || !!add);
  if (add && !wantAdd) {
    el.__todoDraft = add.querySelector('input').value; // back when the card is focused again
    ul.removeChild(add);
    add = null;
  } else if (!add && wantAdd) {
    add = addRowElement();
    if (el.__todoDraft) add.querySelector('input').value = el.__todoDraft;
    el.__todoDraft = '';
  }
  // Rebuild every row but the ➕ row, which is moved, never recreated.
  for (const c of [...ul.childNodes]) if (c !== add) ul.removeChild(c);
  if (add) {
    syncAddRow(add, data);
    if (ul.firstChild !== add) ul.insertBefore(add, ul.firstChild);
  }
  const tags = showTags(o, data) ? tagsFor(rows) : null;
  for (const r of rows) ul.appendChild(rowElement(r, tags ? tags[toStr(r.item.provider)] : ''));
  if (data == null) ul.appendChild(h('li', 'loading', '…')); // not loaded yet: not "empty"
  else if (!rows.length) ul.appendChild(h('li', 'empty', typeof o.empty === 'string' && o.empty ? o.empty : 'Nothing to do'));
  if (ul !== old) {
    const top = el.scrollTop;
    el.replaceChildren(ul);
    el.scrollTop = top;
  }
}

export function render(el, data, card, ctx) {
  draw(el, data, card, ctx);
}

export function update(el, data, card, ctx) {
  draw(el, data, card, ctx);
}

export default { render, update };
