// The todo view (app/ui/js/views/todo.js): nested rows from a todo source's value, the
// ➕ row, and the update() contract that keeps the ➕ row's <input> across data updates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const todo = await import('../../app/ui/js/views/todo.js');
const { render, update, rowsOf, tagOf, OPTION_KEYS, ITEM_ON } = todo;

/** The fake DOM, plus working (bubbling) events and focus. */
function mount() {
  const doc = installFakeDOM();
  doc.activeElement = null;
  const proto = Object.getPrototypeOf(doc.createElement('div'));
  proto.addEventListener = function (type, fn) { ((this._listeners ??= {})[type] ??= []).push(fn); };
  proto.dispatchEvent = function (ev) {
    for (let n = this; n; n = ev.bubbles ? n.parentNode : null) {
      for (const fn of n._listeners?.[ev.type] || []) fn(ev);
    }
    return true;
  };
  proto.focus = function () { doc.activeElement = this; };
  proto.blur = function () { if (doc.activeElement === this) doc.activeElement = null; };
  const card = doc.createElement('div');
  const el = doc.createElement('div');
  card.appendChild(el);
  doc.body.appendChild(card);
  const actions = [];
  card.addEventListener('card-action', (e) => actions.push(e.detail));
  return { doc, el, actions };
}
const ev = (type, extra = {}) => ({ type, preventDefault() {}, stopPropagation() {}, ...extra });

const item = (o) => ({
  key: `${o.provider || 'k88:text'}/${o.id}`, provider: 'k88:text', text: o.id, done: false, parent: null,
  depth: 0, created: 1765317600, done_at: null, url: null, progress: null, offline: false,
  can_add: true, can_remove: true, ...o,
});

function value(items, extra = {}) {
  return {
    items, providers: [{ provider: 'k88:text', state: 'ok', error: null, at: 1765317600, count: items.length }],
    addTo: 'k88:text', canAdd: true, addToState: 'ok',
    open: items.filter((i) => !i.done).length, done: items.filter((i) => i.done).length, total: items.length,
    multi: false, ...extra,
  };
}

const sample = () => value([
  item({ id: 'move', text: 'Move house', progress: { done: 1, total: 2 } }),
  item({ id: 'van', text: 'Book van', parent: 'move', depth: 1 }),
  item({ id: 'box', text: 'Buy boxes', parent: 'move', depth: 1, done: true, done_at: 1765320000 }),
  item({ id: 'milk', text: 'Milk', done: true, done_at: 1765310000 }),
]);

const focused = { card: { id: 't', focused: true } };
const unfocused = { card: { id: 't', focused: false } };
const CARD = { id: 't', view: 'todo' };

const rowEls = (el) => el.querySelectorAll('li').filter((li) => li.hasAttribute('data-item'));
const addRow = (el) => el.querySelector('.add-row');

test('exports: options, default row rules (tap toggles, long-press opens todo-item)', () => {
  assert.deepEqual(OPTION_KEYS, ['empty', 'tags']);
  const tap = ITEM_ON.find((r) => r.gesture === 'tap');
  const lp = ITEM_ON.find((r) => r.gesture === 'longpress');
  assert.match(tap.when, /card\.focused/);
  assert.match(tap.when, /!item\.offline/);
  assert.deepEqual(tap.do, { action: 'toggle', args: { provider: '{{item.provider}}', id: '{{item.id}}' } });
  assert.match(lp.when, /card\.focused/);
  assert.deepEqual(lp.do, { menu: 'todo-item' });
});

test('rowsOf: every item with its index (data-item) and depth, in the server order', () => {
  const rows = rowsOf(sample());
  assert.deepEqual(rows.map((r) => [r.index, r.item.id, r.depth]), [[0, 'move', 0], [1, 'van', 1], [2, 'box', 1], [3, 'milk', 0]]);
  assert.deepEqual(rowsOf(null), []);
  assert.deepEqual(rowsOf({ items: [null, 'x', item({ id: 'a', depth: -3 })] }).map((r) => [r.index, r.depth]), [[2, 0]]);
});

test('tagOf: the node part of "node:provider"', () => {
  assert.equal(tagOf('libre:text'), 'libre');
  assert.equal(tagOf('work:jira'), 'work');
  assert.equal(tagOf('odd'), 'odd');
  assert.equal(tagOf(null), '');
});

test('rows: indented by depth, data-item/data-key, check glyph, struck-through done rows, 2/4 counts', () => {
  const { el } = mount();
  render(el, sample(), CARD, unfocused);
  const ul = el.querySelector('ul');
  assert.ok(ul.classList.contains('view-todo'));
  const rows = rowEls(el);
  assert.deepEqual(rows.map((r) => r.getAttribute('data-item')), ['0', '1', '2', '3']);
  assert.equal(rows[1].getAttribute('data-key'), 'k88:text/van');
  assert.equal(rows[0].style['padding-left'], 'calc(var(--todo-indent) * 0)');
  assert.equal(rows[1].style['padding-left'], 'calc(var(--todo-indent) * 1)');
  assert.equal(rows[0].querySelector('.check').textContent, '☐');
  assert.equal(rows[2].querySelector('.check').textContent, '☑');
  assert.ok(rows[2].classList.contains('done') && rows[3].classList.contains('done'));
  assert.ok(!rows[0].classList.contains('done'));
  assert.equal(rows[0].querySelector('.text').textContent, 'Move house');
  assert.equal(rows[0].querySelector('.count').textContent, '1/2');
  assert.equal(rows[1].querySelector('.count'), null, 'a leaf has no count');
});

test('offline rows are dimmed (class offline)', () => {
  const { el } = mount();
  render(el, value([item({ id: 'a' }), item({ id: 'b', provider: 'libre:text', offline: true })]), CARD, focused);
  const rows = rowEls(el);
  assert.ok(!rows[0].classList.contains('offline'));
  assert.ok(rows[1].classList.contains('offline'));
});

test('provider tags: auto shows them only when the source merges providers; true/false force', () => {
  const items = [item({ id: 'a' }), item({ id: 'b', provider: 'libre:text' })];
  const { el } = mount();
  render(el, value(items, { multi: false }), CARD, unfocused);
  assert.equal(el.querySelectorAll('.tag').length, 0);
  render(el, value(items, { multi: true }), CARD, unfocused);
  assert.deepEqual(el.querySelectorAll('.tag').map((t) => t.textContent), ['k88', 'libre']);
  render(el, value(items, { multi: true }), { ...CARD, options: { tags: false } }, unfocused);
  assert.equal(el.querySelectorAll('.tag').length, 0);
  render(el, value(items, { multi: false }), { ...CARD, options: { tags: true } }, unfocused);
  assert.equal(el.querySelectorAll('.tag').length, 2);
});

test('provider tags: two providers on one node are told apart by their full name', () => {
  const items = [item({ id: 'a' }), item({ id: 'b', provider: 'k88:jira' }), item({ id: 'c', provider: 'libre:text' })];
  const { el } = mount();
  render(el, value(items, { multi: true }), CARD, unfocused);
  assert.deepEqual(el.querySelectorAll('.tag').map((t) => t.textContent), ['k88:text', 'k88:jira', 'libre']);
});

test('empty: options.empty, else "Nothing to do"', () => {
  const { el } = mount();
  render(el, value([]), CARD, unfocused);
  assert.equal(el.querySelector('.empty').textContent, 'Nothing to do');
  render(el, value([]), { ...CARD, options: { empty: 'All done' } }, unfocused);
  assert.equal(el.querySelector('.empty').textContent, 'All done');
});

test('item text is plain text, never markup; a url is not rendered as a link', () => {
  const { el } = mount();
  render(el, value([item({ id: 'a', text: '<b>bold</b> <img src=x onerror=alert(1)>', url: 'javascript:alert(1)' })]), CARD, unfocused);
  const row = rowEls(el)[0];
  assert.equal(row.querySelector('.text').textContent, '<b>bold</b> <img src=x onerror=alert(1)>');
  assert.equal(row.querySelector('b'), null);
  assert.equal(row.querySelector('img'), null);
  assert.equal(row.querySelector('a'), null);
});

test('the ➕ row: only when focused and the source has an addTo; a real text input, ignored by gestures', () => {
  const { el } = mount();
  render(el, sample(), CARD, unfocused);
  assert.equal(addRow(el), null, 'unfocused: no ➕ row');
  render(el, value(sample().items, { addTo: null, canAdd: false }), CARD, focused);
  assert.equal(addRow(el), null, 'nowhere to add: no ➕ row');
  render(el, sample(), CARD, focused);
  const row = addRow(el);
  assert.ok(row);
  assert.ok(row.hasAttribute('data-chrome'), 'gestures ignore it');
  assert.ok(!row.hasAttribute('data-item'));
  const input = row.querySelector('input');
  assert.equal(input.type, 'text');
  assert.equal(input.getAttribute('enterkeyhint'), 'done');
  assert.equal(input.placeholder, 'Add item…');
  assert.ok(row.querySelector('button'), 'a ➕ button');
  assert.equal(el.ownerDocument?.activeElement ?? globalThis.document.activeElement, null, 'not focused on its own (no keyboard)');
});

test('update(): the ➕ row element, its typed text and focus survive a data update; rows are rebuilt', () => {
  const { el, doc } = mount();
  render(el, sample(), CARD, focused);
  const row = addRow(el);
  const input = row.querySelector('input');
  input.value = 'half-typ';
  input.focus();
  const next = value([item({ id: 'new', text: 'New one' }), ...sample().items]);
  update(el, next, CARD, focused);
  assert.equal(addRow(el), row, 'the same ➕ row element');
  assert.equal(row.querySelector('input'), input, 'the same <input>');
  assert.equal(input.value, 'half-typ');
  assert.equal(doc.activeElement, input, 'still focused (keyboard stays open)');
  assert.equal(rowEls(el).length, 5);
  assert.equal(rowEls(el)[0].querySelector('.text').textContent, 'New one');
});

test('update(): the ➕ row comes and goes with focus', () => {
  const { el } = mount();
  render(el, sample(), CARD, unfocused);
  update(el, sample(), CARD, focused);
  assert.ok(addRow(el));
  update(el, sample(), CARD, unfocused);
  assert.equal(addRow(el), null);
});

test('Enter dispatches card-action add (text via {{input}}, never as a template); success clears and keeps focus', async () => {
  const { el, doc, actions } = mount();
  render(el, sample(), CARD, focused);
  const input = addRow(el).querySelector('input');
  input.focus();
  input.value = '  Buy {{data}} milk ';
  input.dispatchEvent(ev('keydown', { key: 'Enter' }));
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].do, { action: 'add', args: { text: '{{input}}' } });
  assert.deepEqual(actions[0].extra, { input: 'Buy {{data}} milk' });
  input.dispatchEvent(ev('keydown', { key: 'Enter' }));
  assert.equal(actions.length, 1, 'no second add while the first is pending');
  actions[0].done(true);
  assert.equal(input.value, '');
  assert.equal(doc.activeElement, input, 'the field stays open for the next item');
});

test('the ➕ button submits too; empty text submits nothing; a failed add keeps the text', () => {
  const { el, actions } = mount();
  render(el, sample(), CARD, focused);
  const row = addRow(el);
  const input = row.querySelector('input');
  input.value = '   ';
  row.querySelector('button').dispatchEvent(ev('click'));
  assert.equal(actions.length, 0);
  input.value = 'Eggs';
  row.querySelector('button').dispatchEvent(ev('click'));
  assert.equal(actions.length, 1);
  actions[0].done(false);
  assert.equal(input.value, 'Eggs', 'kept for another try');
  row.querySelector('button').dispatchEvent(ev('click'));
  assert.equal(actions.length, 2, 'a retry is allowed after the failure');
});

test('a successful add does not clear text typed after it was sent', () => {
  const { el, actions } = mount();
  render(el, sample(), CARD, focused);
  const input = addRow(el).querySelector('input');
  input.value = 'One';
  input.dispatchEvent(ev('keydown', { key: 'Enter' }));
  input.value = 'Two';
  actions[0].done(true);
  assert.equal(input.value, 'Two');
});

test('addTo offline: the input is read-only with a hint and keeps its typed text; back online re-enables', () => {
  const { el, actions } = mount();
  render(el, sample(), CARD, focused);
  const row = addRow(el);
  const input = row.querySelector('input');
  input.value = 'Call mum';
  input.focus();
  update(el, value(sample().items, { addToState: 'offline', canAdd: false }), CARD, focused);
  assert.equal(addRow(el), row);
  assert.equal(input.readOnly, true, 'read-only, not disabled: the keyboard stays open');
  assert.notEqual(input.disabled, true);
  assert.equal(globalThis.document.activeElement, input, 'focus kept');
  assert.equal(input.value, 'Call mum');
  assert.equal(row.querySelector('.add-hint').textContent, 'k88:text is offline');
  input.dispatchEvent(ev('keydown', { key: 'Enter' }));
  assert.equal(actions.length, 0, 'nothing is sent while offline');
  update(el, value(sample().items, { addToState: 'error', canAdd: false }), CARD, focused);
  assert.equal(row.querySelector('.add-hint').textContent, "k88:text can't add items now");
  update(el, sample(), CARD, focused);
  assert.equal(input.readOnly, false);
  assert.ok(!row.classList.contains('blocked'));
  assert.equal(row.querySelector('.add-hint').textContent, '');
  assert.equal(input.value, 'Call mum');
});

test('render() on an element the view already drew keeps the ➕ row too (re-render with the same view)', () => {
  const { el } = mount();
  render(el, sample(), CARD, focused);
  const input = addRow(el).querySelector('input');
  input.value = 'x';
  render(el, sample(), CARD, focused);
  assert.equal(addRow(el).querySelector('input'), input);
  assert.equal(input.value, 'x');
});

test('a refresh that drops addTo (no data, a provider error) keeps the ➕ row and its draft, blocked', () => {
  const { el, actions } = mount();
  render(el, sample(), CARD, focused);
  const row = addRow(el);
  const input = row.querySelector('input');
  input.value = 'draft';
  input.focus();
  update(el, null, CARD, focused);
  assert.equal(addRow(el), row, 'kept while focused');
  assert.equal(input.value, 'draft');
  assert.equal(globalThis.document.activeElement, input);
  assert.ok(row.classList.contains('blocked'));
  assert.equal(row.querySelector('.add-hint').textContent, "k88:text can't add items now");
  input.dispatchEvent(ev('keydown', { key: 'Enter' }));
  assert.equal(actions.length, 0);
  update(el, value(sample().items, { addTo: null, canAdd: false }), CARD, focused);
  assert.equal(addRow(el), row);
  update(el, sample(), CARD, focused);
  assert.ok(!row.classList.contains('blocked'));
  input.dispatchEvent(ev('keydown', { key: 'Enter' }));
  assert.equal(actions.length, 1);
});

test('a draft left in the ➕ row comes back when the card is focused again', () => {
  const { el } = mount();
  render(el, sample(), CARD, focused);
  addRow(el).querySelector('input').value = 'later';
  update(el, sample(), CARD, unfocused);
  assert.equal(addRow(el), null);
  update(el, sample(), CARD, focused);
  assert.equal(addRow(el).querySelector('input').value, 'later');
});

test('not loaded yet (data null): no "Nothing to do", a muted placeholder instead', () => {
  const { el } = mount();
  render(el, null, CARD, unfocused);
  assert.equal(el.querySelector('.empty'), null);
  assert.equal(el.querySelector('.loading').textContent, '…');
  render(el, value([]), CARD, unfocused);
  assert.equal(el.querySelector('.loading'), null);
  assert.equal(el.querySelector('.empty').textContent, 'Nothing to do');
});
