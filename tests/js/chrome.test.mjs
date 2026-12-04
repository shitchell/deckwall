import { test } from 'node:test';
import assert from 'node:assert/strict';
import { showDeadline, formatCountdown, menuItems, toastText } from '../../app/ui/js/chrome.js';

test('showDeadline: pinned, expires, at+ttl, receive time + ttl, default ttl', () => {
  assert.equal(showDeadline({ pin: true, ttl: '5m' }, 1000, '15m'), null);
  assert.equal(showDeadline({ expires: 2000 }, 0, '15m'), 2000 * 1000, 'epoch seconds');
  assert.equal(showDeadline({ expires: 2e12 }, 0, '15m'), 2e12, 'epoch ms');
  assert.equal(showDeadline({ at: 100, ttl: '30s' }, 0, '15m'), 130000);
  assert.equal(showDeadline({ ttl: '10s' }, 5000, '15m'), 15000);
  assert.equal(showDeadline({}, 5000, '15m'), 5000 + 900000);
  assert.equal(showDeadline({}, 5000, undefined), 5000 + 900000);
});

test('formatCountdown', () => {
  assert.equal(formatCountdown(0), '0:00');
  assert.equal(formatCountdown(-5), '0:00');
  assert.equal(formatCountdown(59001), '1:00');
  assert.equal(formatCountdown(61000), '1:01');
  assert.equal(formatCountdown(3600000 + 5000), '1:00:05');
});

test('toastText accepts a string or {text}', () => {
  assert.equal(toastText('hi'), 'hi');
  assert.equal(toastText({ text: 'yo' }), 'yo');
  assert.equal(toastText(null), null);
  assert.equal(toastText({}), null);
});

const config = {
  dashboards: { work: { id: 'work' }, main: { id: 'main' }, claude: { id: 'claude' } },
  cards: { todo: { id: 'todo', title: 'Todo', source: 'todo' }, clock: { id: 'clock', view: 'text' } },
};

test('global menu lists dashboards (current marked), auto, pages, reload', () => {
  const items = menuItems('global', { dashboard: { id: 'main' }, ui: { focused: false } }, config);
  const labels = items.map((i) => i.label);
  assert.deepEqual(labels.slice(0, 3), ['main ✓', 'work', 'Auto (rules)']);
  assert.deepEqual(items[0].do, { dashboard: 'main' });
  assert.deepEqual(items[2].do, { dashboard: 'auto' });
  assert.ok(items.some((i) => i.label === 'Settings' && i.do.open === '/settings'));
  assert.ok(items.some((i) => i.label === 'Albums' && i.do.open === '/albums'));
  assert.ok(items.some((i) => i.do === 'reload'));
});

test('card menu: focus or unfocus, refresh only with a source, global', () => {
  let items = menuItems('card', { card: { id: 'todo', focused: false }, source: { id: 'todo' } }, config);
  assert.deepEqual(items.map((i) => i.do), ['focus', 'refresh', { menu: 'global' }]);
  items = menuItems('card', { card: { id: 'clock', focused: true }, source: { id: null } }, config);
  assert.deepEqual(items.map((i) => i.do), ['unfocus', { menu: 'global' }]);
});
