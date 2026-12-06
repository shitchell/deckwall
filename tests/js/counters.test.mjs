// counters view: tile structure for the shape-driven layout (v2). The earlier counters
// tests (abbreviation, templating, when, zero modes, icons) are in views.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

const counters = (await import('../../app/ui/js/views/counters.js')).default;
const card = (options) => ({ id: 'c1', view: 'counters', options });
const UNREAD = [
  { icon: 'chat', value: '{{data.teams.count}}', label: 'Teams' },
  { icon: 'mail', value: '{{data.mail.count}}', label: 'Outlook' },
];
const DATA = { teams: { count: 4 }, mail: { count: 1048 } };

const kids = (e) => e.children.map((c) => c.className || c.tagName.toLowerCase());

test('a tile is .counter > .counter-body > [.counter-icon, .counter-num > .counter-value, .counter-label]', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  counters.render(el, DATA, card({ items: UNREAD, labels: true }), {});
  const tile = el.querySelectorAll('.counter')[1];
  assert.deepEqual(kids(tile), ['counter-body']);
  const body = tile.firstChild;
  assert.deepEqual(kids(body), ['counter-icon', 'counter-num', 'counter-label']);
  const num = body.children[1];
  assert.deepEqual(kids(num), ['counter-value']);
  assert.equal(num.firstChild.textContent, '1k');
  // the tile keeps the item's identity and accessible name; the count box repeats the tooltip
  assert.equal(tile.getAttribute('data-key'), 'Outlook');
  assert.equal(tile.getAttribute('aria-label'), 'Outlook: 1,048');
  assert.equal(num.getAttribute('title'), 'Outlook: 1,048');
});

test('the count fits its own box: width per character, 92% of its height, whatever the layout', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  counters.render(el, { a: 7 }, card({ items: [{ value: '{{data.a}}' }] }), {});
  const plain = el.querySelector('.counter-value').style.fontSize;
  assert.equal(plain, 'min(var(--font-size-display), calc(100cqw / 0.84), 92cqh)');
  counters.render(el, { a: 7 }, card({ labels: true, items: [{ value: '{{data.a}}', label: 'A' }] }), {});
  assert.equal(el.querySelector('.counter-value').style.fontSize, plain, 'labels change the box (CSS), not the font rule');
  // no icon: no icon box, the count box still there
  assert.deepEqual(kids(el.querySelector('.counter-body')), ['counter-num', 'counter-label']);
});

test('CSS: the tile is a named size container; 3:2 and wider puts the icon beside the count', () => {
  const css = readFileSync(new URL('../../app/ui/css/base.css', import.meta.url), 'utf8');
  assert.match(css, /\.counter \{\s*container: counter \/ size;/);
  assert.match(css, /\.counter-num \{\s*container-type: size;/);
  const q = /@container counter \(min-aspect-ratio: 3\/2\) \{([\s\S]*?)\n\}/.exec(css);
  assert.ok(q, 'the named container query');
  assert.match(q[1], /\.counter-body \{[^}]*flex-direction: row;/);
  // the width cap by the view's height (v1) is gone: the row layout handles short cards
  assert.doesNotMatch(css, /75cqh/);
});
