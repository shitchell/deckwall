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
