// focused.js: a card's `focused` overlay, deep-merged over the card while it is focused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepMerge, effectiveCard, FOCUSED_KEYS } from '../../app/ui/js/focused.js';

const base = () => ({
  id: 'jira',
  source: 'jira-src',
  view: 'table',
  title: 'Mine',
  size: 'wide',
  options: { header: false, columns: ['category', 'key', 'title'], sort: { by: 'key' } },
  items: { on: [{ gesture: 'tap', do: 'expand' }], detail: 'compact {{item.key}}' },
  chips: [{ text: 'a' }],
  style: { '--card-bg': 'red' },
  focused: {
    title: 'Mine (all)',
    options: { header: true, columns: [{ key: 'status', label: 'Status' }, 'key'] },
    items: { on: [{ gesture: 'tap', do: { open: '{{item.url}}' } }] },
  },
});

test('deepMerge: objects merge recursively, lists and scalars replace (app/config.py deep_merge)', () => {
  const a = { x: 1, o: { p: 1, q: { r: 1 } }, l: [1, 2] };
  const out = deepMerge(a, { o: { q: { s: 2 } }, l: [3], x: null, n: 'new' });
  assert.deepEqual(out, { x: null, o: { p: 1, q: { r: 1, s: 2 } }, l: [3], n: 'new' });
  assert.deepEqual(a, { x: 1, o: { p: 1, q: { r: 1 } }, l: [1, 2] }); // not mutated
  // an object over a scalar or list replaces it
  assert.deepEqual(deepMerge({ a: [1] }, { a: { b: 1 } }), { a: { b: 1 } });
  // __proto__ stays an own data key
  const p = deepMerge({}, JSON.parse('{"__proto__": {"polluted": 1}}'));
  assert.equal({}.polluted, undefined);
  assert.ok(Object.prototype.hasOwnProperty.call(p, '__proto__'));
});

test('effectiveCard: unfocused (or no overlay) is the card itself', () => {
  const c = base();
  assert.equal(effectiveCard(c, false), c);
  const plain = { id: 'p', view: 'text' };
  assert.equal(effectiveCard(plain, true), plain);
  assert.equal(effectiveCard(null, true), null);
  assert.equal(effectiveCard({ id: 'x', view: 'text', focused: 'nope' }, true).view, 'text');
});

test('effectiveCard: focused merges the overlay (objects deep, lists replace)', () => {
  const c = base();
  const e = effectiveCard(c, true);
  assert.equal(e.title, 'Mine (all)');
  assert.equal(e.options.header, true);
  assert.deepEqual(e.options.columns, [{ key: 'status', label: 'Status' }, 'key']);
  assert.deepEqual(e.options.sort, { by: 'key' }); // kept: options merge
  assert.deepEqual(e.items.on, [{ gesture: 'tap', do: { open: '{{item.url}}' } }]);
  assert.equal(e.items.detail, 'compact {{item.key}}'); // kept: items merge
  assert.deepEqual(e.chips, [{ text: 'a' }]);
  assert.equal(e.view, 'table');
  assert.equal(e.id, 'jira');
  assert.equal('focused' in e, false);
  assert.equal(c.title, 'Mine'); // base untouched
});

test('effectiveCard: the overlay may switch the view entirely', () => {
  const c = { id: 't', view: 'table', options: { columns: ['a'] }, focused: { view: 'text', options: { format: 'markdown' } } };
  const e = effectiveCard(c, true);
  assert.equal(e.view, 'text');
  assert.deepEqual(e.options, { columns: ['a'], format: 'markdown' });
});

test('effectiveCard: id, source, size, visible and cues are never overridden', () => {
  const c = {
    id: 'x', view: 'text', source: 's', size: 'small', visible: true, cues: { sound: 'a' },
    focused: { id: 'y', source: 't', size: 'large', visible: false, cues: { sound: 'b' }, on: [], title: 'T' },
  };
  const e = effectiveCard(c, true);
  assert.deepEqual([e.id, e.source, e.size, e.visible, e.cues], ['x', 's', 'small', true, { sound: 'a' }]);
  assert.equal(e.title, 'T');
  assert.equal('on' in e, false); // only the allowed keys apply
  assert.deepEqual([...FOCUSED_KEYS].sort(), ['chips', 'items', 'options', 'showTitle', 'style', 'title', 'view']);
});

test('effectiveCard: memoised per (card, focused), so identity is stable', () => {
  const c = base();
  const a = effectiveCard(c, true);
  assert.equal(effectiveCard(c, true), a);
  assert.equal(effectiveCard(c, false), c);
  assert.equal(effectiveCard(c, true), a);
  // a new card object (a config change) gets a new effective card
  const c2 = base();
  assert.notEqual(effectiveCard(c2, true), a);
});

test('renderCard with the effective card: focus swaps the view, columns and row details; unfocus restores', async () => {
  const { installFakeDOM } = await import('./fakedom.mjs');
  const doc = installFakeDOM();
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  const { renderCard } = await import('../../app/ui/js/card.js');
  const card = {
    id: 'j', view: 'table', title: 'Mine',
    options: { header: false, columns: ['key'] },
    items: { detail: 'compact' },
    focused: { title: 'All mine', options: { header: true, columns: ['key', 'title'] }, items: { detail: 'full {{item.title}}' } },
  };
  const data = [{ key: 'A-1', title: 'one' }];
  const el = doc.createElement('div');
  const ctx = (focused) => ({ card: { id: 'j', focused }, data, ui: { expanded: { j: ['A-1'] } } });
  const draw = (focused) => renderCard(el, effectiveCard(card, focused), ctx(focused));
  draw(false);
  assert.equal(el.querySelectorAll('th').length, 0);
  assert.equal(el.querySelector('.card-title').textContent, 'Mine');
  assert.equal(el.querySelector('.item-detail').textContent.trim(), 'compact');
  draw(true);
  assert.ok(el.classList.contains('focused'));
  assert.deepEqual(el.querySelectorAll('th').map((t) => t.textContent), ['key', 'title']);
  assert.equal(el.querySelector('.card-title').textContent, 'All mine');
  assert.equal(el.querySelector('.item-detail').textContent.trim(), 'full one');
  // a whole different view while focused
  card.focused = { view: 'text' };
  const c2 = { ...card };
  renderCard(el, effectiveCard(c2, true), { card: { id: 'j', focused: true }, data: 'plain words' });
  assert.equal(el.dataset.view, 'text');
  assert.equal(el.querySelector('table'), null);
  assert.ok(el.querySelector('.card-body').textContent.includes('plain words'));
  renderCard(el, effectiveCard(c2, false), { card: { id: 'j', focused: false }, data });
  assert.equal(el.dataset.view, 'table');
  assert.equal(el.querySelectorAll('td').length >= 1, true);
});
