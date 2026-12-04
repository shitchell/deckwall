// card.js: data-card-style from the resolved --card-style (theme, or the card's own
// style), read with getComputedStyle once per theme change, not once per render.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
let themeValue = 'glass';
let reads = 0;
globalThis.getComputedStyle = (el) => {
  assert.equal(el, doc.documentElement);
  reads += 1;
  return { getPropertyValue: (k) => (k === '--card-style' ? ` ${themeValue}` : '') };
};

const { renderCard } = await import('../../app/ui/js/card.js');
const card = (extra = {}) => ({ id: 'c1', view: 'nope', ...extra });

test('theme --card-style lands on data-card-style, read once per theme', () => {
  doc.documentElement.dataset.theme = 'one';
  const a = doc.createElement('div');
  const b = doc.createElement('div');
  renderCard(a, card(), {});
  renderCard(b, card({ id: 'c2' }), {});
  renderCard(a, card(), {});
  assert.equal(a.dataset.cardStyle, 'glass');
  assert.equal(b.dataset.cardStyle, 'glass');
  assert.equal(reads, 1);

  themeValue = 'outlined';
  doc.documentElement.dataset.theme = 'two';
  renderCard(a, card(), {});
  assert.equal(a.dataset.cardStyle, 'outlined');
  assert.equal(reads, 2);
});

test('data-view carries the view name (no glass blur behind opaque views)', () => {
  const el = doc.createElement('div');
  renderCard(el, card({ view: 'slideshow' }), {});
  assert.equal(el.dataset.view, 'slideshow');
});

test('a theme edit that keeps the id (new inline vars) is re-read', () => {
  const before = reads;
  themeValue = 'tonal';
  doc.documentElement.style.cssText = '--card-style: tonal;';
  const el = doc.createElement('div');
  renderCard(el, card(), {});
  assert.equal(el.dataset.cardStyle, 'tonal');
  assert.equal(reads, before + 1);
});

test("a card's own --card-style wins; unknown values fall back to solid", () => {
  // (fresh elements: the fake DOM's style has no removeProperty for stale keys)
  let el = doc.createElement('div');
  renderCard(el, card({ style: { '--card-style': 'outlined' } }), {});
  assert.equal(el.dataset.cardStyle, 'outlined');
  el = doc.createElement('div');
  renderCard(el, card({ style: { '--card-style': 'fuzzy' } }), {});
  assert.equal(el.dataset.cardStyle, 'solid');
  themeValue = 'weird';
  doc.documentElement.dataset.theme = 'three';
  el = doc.createElement('div');
  renderCard(el, card(), {});
  assert.equal(el.dataset.cardStyle, 'solid');
});
