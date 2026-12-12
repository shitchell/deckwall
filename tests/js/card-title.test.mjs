// card.js: `showTitle` hides the title bar (the title stays the card's name). A boolean
// or a value rule spec over the card context, re-evaluated on every render (focus, ui.*,
// data), like `visible`. An empty title stays hidden whatever showTitle says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
const { renderCard } = await import('../../app/ui/js/card.js');
const { effectiveCard } = await import('../../app/ui/js/focused.js');

const card = (extra = {}) => ({ id: 'c', view: 'nope', title: 'Jira', ...extra });
const titleOf = (el) => el.__dwFrame.title;
const bodyOf = (el) => el.__dwFrame.body;

test('absent or true: the title shows (today)', () => {
  for (const c of [card(), card({ showTitle: true })]) {
    const el = doc.createElement('div');
    renderCard(el, c, {});
    assert.equal(titleOf(el).hidden, false);
    assert.equal(titleOf(el).textContent, 'Jira');
  }
});

test('false: the title element is hidden, the body is still rendered', () => {
  const el = doc.createElement('div');
  assert.equal(renderCard(el, card({ showTitle: false }), {}), true);
  assert.equal(titleOf(el).hidden, true);
  assert.ok(!bodyOf(el).hidden);
  assert.equal(bodyOf(el).textContent, 'unknown view: nope');
});

test('an empty title stays hidden even with showTitle true', () => {
  const el = doc.createElement('div');
  renderCard(el, card({ title: '', showTitle: true }), {});
  assert.equal(titleOf(el).hidden, true);
});

test('a rule spec: title only while focused, re-evaluated as focus changes', () => {
  const c = card({ showTitle: [false, { when: 'card.focused', value: true }] });
  const el = doc.createElement('div');
  renderCard(el, c, { card: { id: 'c', focused: false } });
  assert.equal(titleOf(el).hidden, true);
  renderCard(el, c, { card: { id: 'c', focused: true } });
  assert.equal(titleOf(el).hidden, false);
  assert.equal(titleOf(el).textContent, 'Jira');
  renderCard(el, c, { card: { id: 'c', focused: false } });
  assert.equal(titleOf(el).hidden, true);
});

test('a rule spec over ui.* and data; a lone {when, value} works too', () => {
  const el = doc.createElement('div');
  const c = card({ showTitle: [true, { when: 'ui.compact', value: false }, { when: 'data.n > 5', value: false }] });
  renderCard(el, c, { ui: {}, data: { n: 1 } });
  assert.equal(titleOf(el).hidden, false);
  renderCard(el, c, { ui: { compact: true }, data: { n: 1 } });
  assert.equal(titleOf(el).hidden, true);
  renderCard(el, c, { ui: {}, data: { n: 9 } });
  assert.equal(titleOf(el).hidden, true);
  const el2 = doc.createElement('div');
  renderCard(el2, card({ showTitle: { when: 'ui.compact', value: false } }), { ui: {} });
  assert.equal(titleOf(el2).hidden, false); // no match: the default (shown)
  renderCard(el2, card({ showTitle: { when: 'ui.compact', value: false } }), { ui: { compact: true } });
  assert.equal(titleOf(el2).hidden, true);
});

test('the focused overlay may set showTitle', () => {
  const c = card({ showTitle: false, focused: { showTitle: true } });
  const el = doc.createElement('div');
  renderCard(el, effectiveCard(c, false), { card: { id: 'c', focused: false } });
  assert.equal(titleOf(el).hidden, true);
  renderCard(el, effectiveCard(c, true), { card: { id: 'c', focused: true } });
  assert.equal(titleOf(el).hidden, false);
});

test('chips are unaffected by a hidden title', () => {
  const el = doc.createElement('div');
  renderCard(el, card({ showTitle: false, chips: [{ corner: 'tr', text: 'hi' }] }), {});
  assert.equal(el.__dwFrame.chips.tr.children.length, 1);
});
