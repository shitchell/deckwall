// The overflow fade wired into cards: every .card-body is watched (once per frame), re-checked
// after a body render, and released on dispose/reset; logtail's own scroller likewise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });

const observers = [];
globalThis.ResizeObserver = class {
  constructor(cb) {
    this.cb = cb;
    this.targets = new Set();
    this.disconnects = 0;
    observers.push(this);
  }
  observe(t) {
    this.targets.add(t);
  }
  disconnect() {
    this.targets.clear();
    this.disconnects += 1;
  }
};

const { renderCard, disposeCard, resetCard } = await import('../../app/ui/js/card.js');

const body = (el) => el.querySelector('.card-body');
// fakedom has no Element.remove(); disposeCard calls it
const cardEl = () => Object.assign(doc.createElement('div'), { remove() {} });
const roOf = (scroller) => observers.find((o) => o.targets.has(scroller));

test('renderCard watches the card body once, and re-checks only when the body re-rendered', () => {
  const el = doc.createElement('div');
  const card = { id: 'a', view: 'text' };
  renderCard(el, card, { data: 'one' });
  const b = body(el);
  assert.ok(b.__dwOverflow, 'the body is watched');
  const ro = roOf(b);
  assert.ok(ro, 'observed');
  const n = observers.length;
  const d0 = ro.disconnects;
  renderCard(el, card, { data: 'one' }); // unchanged: no render, no re-check
  assert.equal(ro.disconnects, d0);
  renderCard(el, card, { data: 'two' }); // re-rendered: children re-observed
  assert.equal(ro.disconnects, d0 + 1);
  assert.ok(ro.targets.has(b) && ro.targets.has(b.firstChild), 'the new content is observed');
  assert.equal(observers.length, n, 'no second watcher for the same frame');
});

test('disposeCard releases the watcher', () => {
  const el = cardEl();
  renderCard(el, { id: 'b', view: 'text' }, { data: 'x' });
  const b = body(el);
  const ro = roOf(b);
  disposeCard(el);
  assert.equal(b.__dwOverflow, undefined);
  assert.equal(ro.targets.size, 0);
});

test('resetCard releases the watcher; the rebuilt frame gets a new one', () => {
  const el = doc.createElement('div');
  renderCard(el, { id: 'c', view: 'text' }, { data: 'x' });
  const b = body(el);
  const ro = roOf(b);
  resetCard(el, 'broken');
  assert.equal(b.__dwOverflow, undefined);
  assert.equal(ro.targets.size, 0);
  renderCard(el, { id: 'c', view: 'text' }, { data: 'y' });
  assert.ok(body(el) !== b && body(el).__dwOverflow);
});

test('a hidden card drops its observed content', () => {
  const el = doc.createElement('div');
  const card = { id: 'd', view: 'text' };
  renderCard(el, card, { data: 'x' });
  const b = body(el);
  const ro = roOf(b);
  const child = b.firstChild;
  assert.ok(ro.targets.has(child));
  renderCard(el, card, { data: 'x', ui: { hidden: { d: true } } }); // hide until tomorrow
  assert.ok(!ro.targets.has(child), 'the removed content is not kept observed');
});

test('logtail watches its own <pre> and releases it on destroy', () => {
  const el = cardEl();
  const card = { id: 'e', view: 'logtail' };
  renderCard(el, card, { data: 'a\nb' });
  const pre = body(el).querySelector('.view-logtail');
  assert.ok(pre.__dwOverflow, 'the pre is watched');
  const w = pre.__dwOverflow;
  renderCard(el, card, { data: 'a\nb\nc' }); // update reuses the pre and its watcher
  assert.equal(body(el).querySelector('.view-logtail').__dwOverflow, w);
  disposeCard(el);
  assert.equal(pre.__dwOverflow, undefined);
});
