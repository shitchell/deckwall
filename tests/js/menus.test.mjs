import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandMenu, fromItems } from '../../app/ui/js/menus.js';

const ctx = { card: { id: 'todo', focused: false, title: 'Todo' }, source: { id: 'todo' } };

test('expandMenu: title rendered; absent -> empty string', () => {
  assert.equal(expandMenu({ title: '{{card.title}}!', items: [] }, ctx).title, 'Todo!');
  assert.equal(expandMenu({ items: [] }, ctx).title, '');
  assert.deepEqual(expandMenu({}, ctx).entries, [], 'no items -> no entries');
});

test('expandMenu: when filtering (missing, boolean, expression, bad expression)', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const menu = {
    items: [
      { label: 'always', do: 'a' },
      { label: 'yes', when: true, do: 'b' },
      { label: 'no', when: false, do: 'c' },
      { label: 'src', when: 'source.id', do: 'd' },
      { label: 'focused', when: 'card.focused', do: 'e' },
      { label: 'unfocused', when: '!card.focused', do: 'f' },
      { label: 'bad', when: '((( nope', do: 'g' },
    ],
  };
  const out = expandMenu(menu, ctx);
  assert.deepEqual(out.entries.map((e) => e.label), ['always', 'yes', 'src', 'unfocused']);
  assert.ok(warn.mock.callCount() >= 1, 'a bad expression warns');
});

test('expandMenu: plain labels are rendered; do is left unrendered; confirm copied', () => {
  const menu = {
    items: [
      { label: 'Edit {{card.id}}', do: { open: '/settings#cards/{{card.id}}' } },
      { label: 'Wipe', do: { action: 'clear' }, confirm: true },
    ],
  };
  const { entries } = expandMenu(menu, ctx);
  assert.deepEqual(entries[0], { label: 'Edit todo', do: { open: '/settings#cards/{{card.id}}' } });
  assert.deepEqual(entries[1], { label: 'Wipe', do: { action: 'clear' }, confirm: true });
});

const fromMenu = {
  items: [
    { label: 'Top', do: 'refresh' },
    {
      from: { action: 'list', args: { q: '{{card.id}}' } },
      label: 'Play {{entry.name}}',
      do: { action: 'play', args: { id: '{{entry.id}}', card: '{{card.id}}' } },
      confirm: true,
    },
    { label: 'Bottom', do: 'focus' },
  ],
};

test('expandMenu: a from item is loading until its result arrives', () => {
  const { entries } = expandMenu(fromMenu, ctx);
  assert.deepEqual(entries.map((e) => e.label), ['Top', 'loading…', 'Bottom']);
  assert.deepEqual(entries[1], { label: 'loading…', loading: true });
});

test('expandMenu: a from item with an error shows the message', () => {
  const { entries } = expandMenu(fromMenu, ctx, { 1: { error: 'boom' } });
  assert.deepEqual(entries[1], { label: 'boom', error: true });
});

test('expandMenu: a from item expands to one entry per result, with entry in label and rendered do', () => {
  const res = [{ id: 'a1', name: 'Alpha' }, { id: 'b2', name: 'Beta' }];
  const { entries } = expandMenu(fromMenu, ctx, { 1: res });
  assert.deepEqual(entries.map((e) => e.label), ['Top', 'Play Alpha', 'Play Beta', 'Bottom']);
  assert.deepEqual(entries[1], {
    label: 'Play Alpha', do: { action: 'play', args: { id: 'a1', card: 'todo' } }, confirm: true,
  });
  assert.deepEqual(entries[2].do, { action: 'play', args: { id: 'b2', card: 'todo' } });
  assert.deepEqual(expandMenu(fromMenu, ctx, { 1: [] }).entries.map((e) => e.label), ['Top', 'Bottom'], 'empty list');
});

test('expandMenu: a from item whose when fails is dropped (no fetch result needed)', () => {
  const menu = { items: [{ from: { action: 'list' }, when: false, label: 'x', do: 'y' }] };
  assert.deepEqual(expandMenu(menu, ctx).entries, []);
});

test('fromItems: index (into menu.items), action, args unrendered', () => {
  assert.deepEqual(fromItems(fromMenu), [{ index: 1, action: 'list', args: { q: '{{card.id}}' } }]);
  assert.deepEqual(fromItems({ items: [{ from: { action: 'x' }, label: 'l', do: 'd' }] }), [{ index: 0, action: 'x', args: undefined }]);
  assert.deepEqual(fromItems({}), []);
});
