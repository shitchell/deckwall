// stack view (a repeated section per array element, each with a markdown header and a
// child view) and the generic `sources` shape it was built for: counters `each`, and
// gestures resolving a tapped row inside a section (data-scope).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import { itemFromElement, scopeData } from '../../app/ui/js/gestures.js';

const stack = (await import('../../app/ui/js/views/stack.js')).default;
const counters = (await import('../../app/ui/js/views/counters.js')).default;
const { views: registry } = await import('../../app/ui/js/views/index.js');

const src = (id, label, icon, items, count = items.length) => ({ id, label, icon, count, items });
const DATA = {
  sources: [
    src('teams', 'Chats', 'chat', [
      { id: 'c1', at: '2026-12-04T10:00:00Z', from: 'Ada', context: '', kind: 'oneOnOne', text: 'old', url: 'https://t/c1' },
      { id: 'c2', at: '2026-12-04T12:00:00Z', from: 'Bob', context: 'Crew', kind: 'group', text: 'new', url: 'https://t/c2' },
    ]),
    src('mail', 'Emails', 'mail', [
      { id: 'm1', at: '2026-12-04T09:00:00Z', from: 'Cy', context: 'Hi', kind: 'email', text: 'a', url: 'https://o/m1' },
      { id: 'm2', at: '2026-12-04T15:00:00-05:00', from: 'Dee', context: 'Yo', kind: 'email', text: 'b', url: 'https://o/m2' },
      { id: 'm3', at: '2026-12-04T11:00:00Z', from: 'Ed', context: 'Re', kind: 'email', text: 'c', url: 'https://o/m3' },
    ], 1048),
    src('jira', 'Mentions', 'ticket', []),
  ],
};
const SECTION = {
  header: '**{{item.label}}** ∙ {{item.count}}',
  view: 'table',
  data: 'item.items',
  empty: 'Nothing unread',
  options: {
    header: false,
    sort: { by: 'at', desc: true, as: 'time' },
    columns: [{ key: 'from', strong: true }, { key: 'text' }],
  },
};
const card = (options, view = 'stack') => ({ id: 'u', view, options });
const sections = (el) => el.querySelectorAll('.stack-section');

test('stack is a registered view', () => {
  assert.equal(registry.stack.default, stack);
});

test('stack: one section per element, each with its markdown header and child view', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  stack.render(el, DATA, card({ each: 'data.sources', section: SECTION }), {});
  const secs = sections(el);
  assert.equal(secs.length, 3);
  assert.deepEqual(secs.map((s) => s.getAttribute('data-section')), ['0', '1', '2']);
  const head = secs[1].querySelector('.stack-header');
  assert.equal(head.textContent, 'Emails ∙ 1048');
  assert.equal(head.querySelector('strong').textContent, 'Emails');
  // the child view is a table of that element's items
  assert.equal(secs[0].querySelectorAll('tr').length, 2);
  assert.equal(secs[1].querySelectorAll('tr').length, 3);
});

test('stack: N is the data, not the config (2 and 4 elements)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = card({ each: 'data.sources', section: SECTION });
  stack.render(el, { sources: DATA.sources.slice(0, 2) }, c, {});
  assert.equal(sections(el).length, 2);
  stack.render(el, { sources: [...DATA.sources, src('x', 'X', 'star', [])] }, c, {});
  assert.equal(sections(el).length, 4);
  stack.render(el, { sources: 'nope' }, c, {});
  assert.equal(sections(el).length, 0);
});

test('stack: the child view sorts its rows (newest first); data-item stays the source index', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  stack.render(el, DATA, card({ each: 'data.sources', section: SECTION }), {});
  const rows = sections(el)[1].querySelectorAll('tr');
  // m2 (20:00Z) > m3 (11:00Z) > m1 (09:00Z)
  assert.deepEqual(rows.map((r) => r.getAttribute('data-key')), ['m2', 'm3', 'm1']);
  assert.deepEqual(rows.map((r) => r.getAttribute('data-item')), ['1', '2', '0']);
});

test('stack: divider puts an hr between sections only', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  stack.render(el, DATA, card({ each: 'data.sources', divider: true, section: SECTION }), {});
  const root = el.firstChild;
  assert.deepEqual(
    root.children.map((c) => c.className),
    ['stack-section', 'stack-divider', 'stack-section', 'stack-divider', 'stack-section'],
  );
  assert.equal(root.children[1].tagName, 'HR');
  stack.render(el, DATA, card({ each: 'data.sources', section: SECTION }), {});
  assert.equal(el.querySelectorAll('hr').length, 0);
});

test('stack: an empty section shows its header and the `empty` text, no child view', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  stack.render(el, DATA, card({ each: 'data.sources', section: SECTION }), {});
  const third = sections(el)[2];
  assert.equal(third.querySelector('.stack-header').textContent, 'Mentions ∙ 0');
  assert.equal(third.querySelector('.stack-empty').textContent, 'Nothing unread');
  assert.equal(third.querySelector('table'), null);
  // without `empty`, the child view renders (an empty table)
  const { empty: _e, ...noEmpty } = SECTION;
  stack.render(el, DATA, card({ each: 'data.sources', section: noEmpty }), {});
  assert.equal(sections(el)[2].querySelector('.stack-empty'), null);
});

test('stack: headers are safe markdown over the element (never raw HTML)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = { sources: [src('x', '<img src=x onerror=alert(1)>', 'chat', [])] };
  stack.render(el, data, card({ each: 'data.sources', section: SECTION }), {});
  assert.equal(el.querySelector('img'), null);
  assert.ok(el.innerHTML.includes('&lt;img'));
});

test('stack: `data` may name the element path with or without `item.`, or be left out', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  stack.render(el, DATA, card({ each: 'data.sources', section: { ...SECTION, data: 'items' } }), {});
  assert.equal(sections(el)[1].querySelectorAll('tr').length, 3);
  assert.equal(sections(el)[1].querySelector('.stack-body').getAttribute('data-scope'), 'data.sources.1.items');
  // no data: the element itself is the child's value
  stack.render(el, { list: [{ items: [{ a: 1 }] }] }, card({ each: 'data.list', section: { view: 'table', options: { columns: ['a'] } } }), {});
  assert.equal(el.querySelector('.stack-body').getAttribute('data-scope'), 'data.list.0');
  assert.equal(el.querySelectorAll('td')[0].textContent, '1');
});

test('stack: one level only; an unknown or nested stack view says so in its section', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  stack.render(el, DATA, card({ each: 'data.sources', section: { ...SECTION, view: 'stack' } }), {});
  assert.match(sections(el)[0].querySelector('.stack-body').textContent, /stack/);
  stack.render(el, DATA, card({ each: 'data.sources', section: { ...SECTION, view: 'nope' } }), {});
  assert.match(sections(el)[0].querySelector('.stack-body').textContent, /unknown view: nope/);
});

test('stack ticks as fast as its child view (a table with an ago column: each minute)', () => {
  assert.equal(stack.tick(card({ each: 'data.sources', section: SECTION })), 0);
  const ago = { ...SECTION, options: { columns: [{ key: 'at', type: 'ago' }] } };
  assert.equal(stack.tick(card({ each: 'data.sources', section: ago })), 60000);
});

test('stack: re-rendering calls the previous child views\' destroy, and destroy() does too', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  let destroyed = 0;
  registry.probe = { render: () => () => { destroyed += 1; } };
  try {
    const c = card({ each: 'data.sources', section: { view: 'probe' } });
    stack.render(el, DATA, c, {});
    stack.update(el, DATA, c, {});
    assert.equal(destroyed, 3);
    stack.destroy(el);
    assert.equal(destroyed, 6);
  } finally {
    delete registry.probe;
  }
});

test('a tap on a row in section 2 resolves to that section\'s row (scopeData + itemFromElement)', () => {
  const doc = installFakeDOM();
  const cardEl = doc.createElement('div');
  cardEl.setAttribute('data-card', 'u');
  const el = doc.createElement('div');
  cardEl.appendChild(el);
  stack.render(el, DATA, card({ each: 'data.sources', section: SECTION }), {});
  const row = sections(el)[1].querySelectorAll('tr')[0]; // m2, sorted first
  const item = itemFromElement(row, scopeData(row, DATA));
  assert.equal(item, DATA.sources[1].items[1]);
  assert.equal(item.url, 'https://o/m2');
  // a row outside any scope keeps the card's data
  const plain = doc.createElement('tr');
  plain.setAttribute('data-item', '0');
  cardEl.appendChild(plain);
  assert.equal(scopeData(plain, DATA), DATA);
});

test('scopeData stops at the card: a data-scope above it is not this card\'s', () => {
  const doc = installFakeDOM();
  const outer = doc.createElement('div');
  outer.setAttribute('data-scope', 'data.sources');
  const cardEl = doc.createElement('div');
  cardEl.setAttribute('data-card', 'u');
  outer.appendChild(cardEl);
  const row = doc.createElement('tr');
  cardEl.appendChild(row);
  assert.equal(scopeData(row, DATA), DATA);
  assert.equal(scopeData(null, DATA), DATA);
  // own properties only: a scope can't reach the prototype
  const sneaky = doc.createElement('div');
  sneaky.setAttribute('data-scope', 'data.constructor');
  const r2 = doc.createElement('tr');
  sneaky.appendChild(r2);
  assert.equal(scopeData(r2, DATA), undefined);
});

// ---------------------------------------------------------------- counters `each`

test('counters each: one tile per element from the default tile template (icon, count, label)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  counters.render(el, DATA, card({ each: 'data.sources', labels: true }, 'counters'), {});
  const tiles = el.querySelectorAll('.counter');
  assert.equal(tiles.length, 3);
  assert.deepEqual(tiles.map((t) => t.getAttribute('data-key')), ['teams', 'mail', 'jira']);
  assert.deepEqual(tiles.map((t) => t.getAttribute('data-item')), ['0', '1', '2']);
  assert.deepEqual(tiles.map((t) => t.querySelector('.counter-value').textContent), ['2', '1k', '0']);
  assert.deepEqual(tiles.map((t) => t.querySelector('.counter-label').textContent), ['Chats', 'Emails', 'Mentions']);
  assert.equal(tiles[0].querySelector('svg').getAttribute('data-icon'), 'chat');
  assert.equal(tiles[1].getAttribute('aria-label'), 'Emails: 1,048');
  assert.ok(tiles[2].classList.contains('zero'));
});

test('counters each: a `tile` template over {item, index, data, card}; `when` per element', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const tile = { icon: 'star', value: '{{item.items|count}}', label: '{{index}}:{{item.id}}', when: "item.id != 'mail'" };
  counters.render(el, DATA, card({ each: 'data.sources', tile, labels: true }, 'counters'), {});
  const tiles = el.querySelectorAll('.counter');
  assert.deepEqual(tiles.map((t) => t.querySelector('.counter-label').textContent), ['0:teams', '2:jira']);
  assert.deepEqual(tiles.map((t) => t.querySelector('.counter-value').textContent), ['2', '0']);
  // data-item stays the element's index in the array
  assert.deepEqual(tiles.map((t) => t.getAttribute('data-item')), ['0', '2']);
});

test('counters each: a tapped tile resolves to its element; `items` still works without each', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  counters.render(el, DATA, card({ each: 'data.sources' }, 'counters'), {});
  const tile = el.querySelectorAll('.counter')[1];
  assert.equal(itemFromElement(tile, scopeData(tile, DATA)), DATA.sources[1]);
  counters.render(el, DATA, card({ items: [{ icon: 'mail', value: '{{data.sources.1.count}}', label: 'M' }] }, 'counters'), {});
  assert.equal(el.querySelectorAll('.counter').length, 1);
  assert.equal(el.querySelector('.counter-value').textContent, '1k');
  assert.equal(el.querySelector('.counters-grid').getAttribute('data-scope'), null);
  // each wins over items; a missing array gives no tiles
  counters.render(el, {}, card({ each: 'data.sources', items: [{ value: '1' }] }, 'counters'), {});
  assert.equal(el.querySelectorAll('.counter').length, 0);
});

test('counters each ticks when a tile template renders `now`', () => {
  assert.equal(counters.tick(card({ each: 'data.sources' }, 'counters')), 0);
  assert.equal(counters.tick(card({ each: 'data.sources', tile: { value: "{{ now | strftime:'%S' }}" } }, 'counters')), 1000);
});
