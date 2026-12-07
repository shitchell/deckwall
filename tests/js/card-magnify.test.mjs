// card.js + magnify.js: the card's own inline style and magnify's inline size/scale/radius
// share one element. While magnified, magnify's values win on every render; once unfocused
// (or reset to an error) the card's own style is what is left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.innerWidth = 1000;
globalThis.innerHeight = 680;
// Layout as magnify.test.mjs's fake: 200x100 in the grid (and magnified), 900x600 expanded.
globalThis.getComputedStyle = (el) => {
  if (el === doc.documentElement) return { getPropertyValue: () => '' };
  const c = el.classList;
  const box = c.contains('focused') && !c.contains('magnify');
  return { width: box ? '900px' : '200px', height: box ? '600px' : '100px', getPropertyValue: () => '' };
};

const { renderCard, resetCard } = await import('../../app/ui/js/card.js');

// fakedom's style has no removeProperty; magnify and applyStyle need it. Connected, so
// magnify measures it.
function cardEl() {
  const el = doc.createElement('div');
  el.style.removeProperty = (k) => delete el.style[k];
  doc.body.append(el);
  return el;
}
const tick = () => new Promise((r) => queueMicrotask(r)); // magnify measures in a microtask
const MAGNIFIED = 'calc(var(--card-radius) / 4.5)';

test('a magnify card with its own borderRadius: magnify radius while focused, its own after', async () => {
  const el = cardEl();
  const card = { id: 'm', view: 'nope', focus: 'magnify', style: { borderRadius: '3px' } };
  renderCard(el, card, { card: { focused: true } });
  await tick();
  assert.equal(el.style.scale, '4.5');
  assert.equal(el.style['border-radius'], MAGNIFIED);
  // the next render's applyStyle writes 3px again; magnify (up to date) re-applies its own
  renderCard(el, card, { card: { focused: true } });
  await tick();
  assert.equal(el.style['border-radius'], MAGNIFIED);
  assert.equal(el.style.scale, '4.5');
  // unfocused: magnify is gone and the card's own radius is in effect, render after render
  for (let i = 0; i < 2; i++) {
    renderCard(el, card, { card: { focused: false } });
    await tick();
    assert.ok(!el.classList.contains('magnify'));
    assert.equal(el.style.scale, undefined);
    assert.equal(el.style.width, undefined);
    assert.equal(el.style['border-radius'], '3px', `render ${i}`);
  }
});

test('a magnified card hidden by its rules drops magnify, keeping its own style', async () => {
  const el = cardEl();
  const card = { id: 'h', view: 'nope', focus: 'magnify', style: { borderRadius: '3px' } };
  renderCard(el, card, { card: { focused: true } });
  await tick();
  assert.equal(el.style.scale, '4.5');
  renderCard(el, { ...card, visible: false }, { card: { focused: true } });
  await tick();
  assert.ok(!el.classList.contains('magnify'));
  assert.equal(el.style.scale, undefined);
  assert.equal(el.style['border-radius'], '3px');
});

test('resetCard (a render that threw) drops magnify', async () => {
  const el = cardEl();
  renderCard(el, { id: 'e', view: 'nope', focus: 'magnify' }, { card: { focused: true } });
  await tick();
  assert.ok(el.classList.contains('magnify'));
  resetCard(el, 'error: boom');
  await tick();
  assert.ok(!el.classList.contains('magnify'));
  for (const p of ['width', 'height', 'scale', 'border-radius', 'animation']) {
    assert.equal(el.style[p], undefined, p);
  }
});
