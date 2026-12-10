// Ticking cards whose templates render `now`: card.nowTickOf and renderCard.
// The shared ticker itself is tested in ticker.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
const { renderCard, nowTickOf } = await import('../../app/ui/js/card.js');

test('nowTickOf: title, chips and template view options; memoised per card object', () => {
  assert.equal(nowTickOf({ id: 'a', view: 'text', title: 'Hi' }), 0);
  assert.equal(nowTickOf({ id: 'a', view: 'text', title: "{{ now | strftime:'%H:%M' }}" }), 60000);
  const chips = [{ text: 'x' }, { when: 'online', value: { text: "{{ now | strftime:'%S' }}" } }];
  assert.equal(nowTickOf({ id: 'a', view: 'text', chips }), 1000);
  const tpl = { template: "{{ now | strftime:'%H:%M:%S' }}" };
  assert.equal(nowTickOf({ id: 'a', view: 'template', options: tpl }), 1000);
  // options.template only counts for the template view
  assert.equal(nowTickOf({ id: 'a', view: 'text', options: tpl }), 0);
  // the clock view ticks without any template: per minute, per second with %S
  assert.equal(nowTickOf({ id: 'w', view: 'clock', options: { zones: [] } }), 60000);
  assert.equal(nowTickOf({ id: 'w', view: 'clock', options: { format: '%H:%M:%S' } }), 1000);
  // the fastest of title/chips and the view wins
  const mixed = { id: 'w', view: 'clock', title: "{{ now | strftime:'%S' }}", options: {} };
  assert.equal(nowTickOf(mixed), 1000);
});

test('renderCard re-renders a clock body when its slot changes', () => {
  process.env.TZ = 'UTC';
  const el = doc.createElement('div');
  const card = { id: 'w', view: 'clock', options: { zones: [{ tz: '+08:00' }], hint: false } };
  renderCard(el, card, { now: 1700000000 });
  const time = () => el.querySelector('.clock-time').textContent;
  assert.equal(time(), '06:13');
  renderCard(el, card, { now: 1700000030 }); // same minute: body untouched
  assert.equal(time(), '06:13');
  renderCard(el, card, { now: 1700000060 });
  assert.equal(time(), '06:14');
});

test('renderCard re-renders a template body that uses now when its slot changes', () => {
  const el = doc.createElement('div');
  const card = { id: 'clock', view: 'template', options: { template: "{{ now | strftime_utc:'%H:%M:%S' }}" } };
  renderCard(el, card, { now: 1700000000 });
  const body = () => el.querySelector('.card-body').textContent;
  assert.equal(body(), '22:13:20');
  renderCard(el, card, { now: 1700000001.5 });
  assert.equal(body(), '22:13:21');
  // a title that uses now re-renders too (titles always do)
  const t = { id: 't', view: 'nope', title: "{{ now | strftime_utc:'%M' }}" };
  renderCard(el, t, { now: 1700000000 });
  assert.equal(el.querySelector('.card-title').textContent, '13');
});

test('renderCard passes a changed global photos setting to the body (key changes)', () => {
  // Slideshows read ctx.photos in update(); the body cache key must include it, or a
  // settings change would never reach them. (Any view shows the key at work.)
  const el = doc.createElement('div');
  const card = { id: 'p', view: 'text', options: {} };
  renderCard(el, card, { now: 1, data: 'x', photos: { fit: 'cover', letterbox: 'black' } });
  const body = () => el.__dwBody;
  const first = body();
  renderCard(el, card, { now: 2, data: 'x', photos: { fit: 'cover', letterbox: 'black' } });
  assert.equal(body(), first); // same key: body state untouched
  renderCard(el, card, { now: 3, data: 'x', photos: { fit: 'contain', letterbox: 'black' } });
  assert.notEqual(body(), first); // new key: the view is asked to update
});

test('renderCard re-renders a body whose options read ui when ui changes; others keep theirs', () => {
  const el = doc.createElement('div');
  const extra = ['{{data[0]}}F', { when: 'ui.celsius', value: '{{data[0]|celsius|round}}C' }];
  const card = { id: 'w', view: 'clock', options: { hint: false, zones: [{ tz: '+08:00', extra }] } };
  const data = [212];
  renderCard(el, card, { now: 1700000000, data, ui: {} });
  const extraText = () => el.querySelector('.clock-extra').textContent;
  assert.equal(extraText(), '212F');
  renderCard(el, card, { now: 1700000000, data, ui: { celsius: true } });
  assert.equal(extraText(), '100C');

  // a card that never reads ui keeps its body across ui changes (e.g. focus elsewhere)
  const other = doc.createElement('div');
  const plain = { id: 't', view: 'text' };
  renderCard(other, plain, { data: 'x', ui: {} });
  const body = other.querySelector('.card-body').firstChild;
  renderCard(other, plain, { data: 'x', ui: { focused: 'w' } });
  assert.equal(other.querySelector('.card-body').firstChild, body);
});

test('renderCard re-renders a card with items.detail when its own expanded rows change', () => {
  const el = doc.createElement('div');
  const card = { id: 'b', view: 'list', options: {}, items: { detail: 'more about {{item.title}}' } };
  const data = [{ id: 'x', title: 'one' }];
  const details = () => el.querySelectorAll('.item-detail').length;
  renderCard(el, card, { data, ui: {} });
  assert.equal(details(), 0);
  renderCard(el, card, { data, ui: { expanded: { b: ['x'] } } });
  assert.equal(details(), 1);
  const state = el.__dwBody;
  renderCard(el, card, { data, ui: { expanded: { b: ['x'], other: ['y'] } } });
  assert.equal(el.__dwBody, state, "another card's rows: body untouched");
  renderCard(el, card, { data, ui: { expanded: { b: [] } } });
  assert.equal(details(), 0);

  // without items.detail, expanded keys don't re-render the body
  const plain = { id: 'b', view: 'list', options: {} };
  renderCard(el, plain, { data, ui: {} });
  const s2 = el.__dwBody;
  renderCard(el, plain, { data, ui: { expanded: { b: ['x'] } } });
  assert.equal(el.__dwBody, s2);
});

test('renderCard re-renders the body when the card prefs change (key changes)', () => {
  const el = doc.createElement('div');
  const card = { id: 'u', view: 'text', options: {} };
  const prefs = (clock, units) => ({ now: 1, data: 'x', prefs: { clock, units } });
  renderCard(el, card, prefs('24h', 'metric'));
  const first = el.__dwBody;
  renderCard(el, card, prefs('24h', 'metric'));
  assert.equal(el.__dwBody, first); // same prefs: body state untouched
  renderCard(el, card, prefs('12h', 'metric'));
  const second = el.__dwBody;
  assert.notEqual(second, first);
  renderCard(el, card, prefs('12h', 'imperial'));
  assert.notEqual(el.__dwBody, second);
});
