import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, reuse } from '../../app/ui/js/store.js';
import { matches } from '../../app/ui/js/expr.js';

// A Wednesday, 14:05 local time.
const WED = new Date(2026, 11, 2, 14, 5, 30);
const SUN = new Date(2026, 11, 6, 9, 0, 0);

function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => { const id = next++; pending.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...pending]) {
        if (t.at <= now) { pending.delete(id); t.fn(); }
      }
    },
    get count() { return pending.size; },
  };
}

test('initial state shape', () => {
  const s = createStore({ now: () => WED });
  assert.deepStrictEqual(s.get(''), { config: {}, values: {}, screen: {}, nodes: {}, ui: {}, client: {} });
});

test('get/set nested paths and subscribe/unsubscribe', () => {
  const s = createStore({ now: () => WED });
  const seen = [];
  const off = s.subscribe((path, value) => seen.push([path, value]));
  s.set('ui.menu.revealed', true);
  assert.equal(s.get('ui.menu.revealed'), true);
  assert.deepStrictEqual(s.get('ui.menu'), { revealed: true });
  assert.equal(s.get('ui.nope.deeper'), undefined);
  s.set('values.btc', { value: 1 });
  off();
  s.set('ui.x', 1);
  assert.deepStrictEqual(seen, [['ui.menu.revealed', true], ['values.btc', { value: 1 }]]);
});

test('set with `for` reverts to the previous value', () => {
  const t = fakeTimers();
  const s = createStore({ now: () => WED, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout });
  s.set('ui.mode', 'a');
  s.set('ui.mode', 'b', { for: 5000 });
  assert.equal(s.get('ui.mode'), 'b');
  t.advance(4999);
  assert.equal(s.get('ui.mode'), 'b');
  t.advance(1);
  assert.equal(s.get('ui.mode'), 'a');
});

test('`for` revert of a previously-absent key deletes it', () => {
  const t = fakeTimers();
  const s = createStore({ now: () => WED, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout });
  s.set('ui.menu.revealed', true, { for: 100 });
  t.advance(100);
  assert.equal('revealed' in s.get('ui.menu'), false);
});

test('a newer set cancels the pending revert; a newer timed set reverts to the original', () => {
  const t = fakeTimers();
  const s = createStore({ now: () => WED, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout });
  s.set('ui.k', 'orig');
  s.set('ui.k', 'tmp1', { for: 100 });
  s.set('ui.k', 'tmp2', { for: 100 });
  assert.equal(t.count, 1);
  t.advance(100);
  assert.equal(s.get('ui.k'), 'orig');

  s.set('ui.k', 'tmp', { for: 100 });
  s.set('ui.k', 'permanent');
  assert.equal(t.count, 0);
  t.advance(1000);
  assert.equal(s.get('ui.k'), 'permanent');
});

test('context: time keys from the injected clock', () => {
  const ctx = createStore({ now: () => WED }).context();
  assert.deepStrictEqual(ctx.time, { hour: 14, minute: 5, weekday: true, dow: 3, date: '2026-12-02' });
  const sun = createStore({ now: () => SUN }).context();
  assert.equal(sun.time.weekday, false);
  assert.equal(sun.time.dow, 0);
  assert.equal(sun.time.date, '2026-12-06');
});

test('context: now is epoch seconds (float) from the injected clock', () => {
  const ctx = createStore({ now: () => new Date(1700000000500) }).context();
  assert.equal(ctx.now, 1700000000.5);
  assert.equal(createStore({ now: () => WED }).cardContext({ id: 'x' }).now, WED.getTime() / 1000);
});

test('context: device keys from client state, with defaults', () => {
  const s = createStore({ now: () => WED });
  let ctx = s.context();
  assert.equal(ctx.orientation, 'landscape');
  assert.equal(ctx.screen.on, true);
  assert.equal(ctx.online, true);
  assert.equal(ctx.battery, null);
  assert.equal(ctx.charging, null);
  s.set('client', { orientation: 'portrait', screen_on: false, battery: 42, charging: true, online: false });
  ctx = s.context();
  assert.equal(ctx.orientation, 'portrait');
  assert.equal(ctx.screen.on, false);
  assert.equal(ctx.battery, 42);
  assert.equal(ctx.charging, true);
  assert.equal(ctx.online, false);
});

test('context: dashboard, ui, focus and nodes', () => {
  const s = createStore({ now: () => WED });
  s.set('screen', { dashboard: 'work', focus: null });
  s.set('nodes', { paired: [{ name: 'laptop', online: true }, { name: 'pi', online: false }], discovered: [] });
  s.set('ui.menu-icon.hot', true);
  let ctx = s.context();
  assert.equal(ctx.dashboard.id, 'work');
  assert.equal(ctx.ui.focused, false);
  assert.equal(ctx.node.laptop.online, true);
  assert.equal(ctx.node.pi.online, false);
  assert.ok(matches('ui.menu-icon.hot && node.laptop.online && !node.pi.online', ctx));

  s.set('ui.focus', 'todo');
  ctx = s.context({ card: { id: 'todo' } });
  assert.equal(ctx.ui.focused, true);
  assert.equal(ctx.card.focused, true);
  assert.equal(s.context({ card: { id: 'other' } }).card.focused, false);
  // An explicit card.focused wins.
  assert.equal(s.context({ card: { id: 'other', focused: true } }).card.focused, true);
});

test('context: screen focus from the server also counts as focused', () => {
  const s = createStore({ now: () => WED });
  s.set('screen', { dashboard: 'main', focus: 'btc' });
  assert.equal(s.context().ui.focused, true);
  assert.equal(s.context({ card: { id: 'btc' } }).card.focused, true);
});

test('focusedId: the local ui.focus key, else the server screen.focus (the pager reads it)', () => {
  const s = createStore({ now: () => WED });
  assert.equal(s.focusedId(), null);
  s.set('screen', { dashboard: 'main', focus: 'btc' });
  assert.equal(s.focusedId(), 'btc'); // a server focus counts, with no ui.focus key
  s.set('ui.focus', null);
  assert.equal(s.focusedId(), null); // a local null wins
  s.set('ui.focus', 'todo');
  assert.equal(s.focusedId(), 'todo');
});

test('cardContext: data, source state and item', () => {
  const s = createStore({ now: () => WED });
  s.set('values', { btc: { value: { price: 9 }, state: 'ok', at: 1, error: null } });
  const ctx = s.cardContext({ id: 'c1', source: 'btc' }, { item: { id: 3 } });
  assert.deepStrictEqual(ctx.data, { price: 9 });
  assert.equal(ctx.source.state, 'ok');
  assert.equal(ctx.source.id, 'btc');
  assert.equal(ctx.card.id, 'c1');
  assert.deepStrictEqual(ctx.item, { id: 3 });
  assert.ok(matches('data.price > 5 && source.state == "ok" && card.id == "c1"', ctx));

  const none = s.cardContext({ id: 'c2' });
  assert.equal(none.data, null);
  assert.equal(none.source.state, null);
});

test('time-based rule evaluates against context', () => {
  const ctx = createStore({ now: () => WED }).context();
  assert.ok(matches('time.weekday && time.hour in 9..17', ctx));
  assert.ok(!matches('time.weekday && time.hour in 9..17', createStore({ now: () => SUN }).context()));
});

test('`for` accepts duration strings; subscribers hear the revert', () => {
  const t = fakeTimers();
  const s = createStore({ now: () => WED, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout });
  const seen = [];
  s.subscribe((path, value) => seen.push([path, value]));
  s.set('ui.a', 1, { for: '5s' });
  s.set('ui.b', 1, { for: '500ms' });
  s.set('ui.c', 1, { for: '2m' });
  t.advance(500);
  assert.equal(s.get('ui.b'), undefined);
  assert.equal(s.get('ui.a'), 1);
  t.advance(4500);
  assert.equal(s.get('ui.a'), undefined);
  t.advance(115000);
  assert.equal(s.get('ui.c'), undefined);
  assert.deepStrictEqual(seen.slice(3), [['ui.b', undefined], ['ui.a', undefined], ['ui.c', undefined]]);
});

test('`for` rejects anything that is not a number or a duration string', () => {
  const s = createStore({ now: () => WED });
  for (const bad of ['5 parsecs', 'soon', {}, [], true, -1]) {
    assert.throws(() => s.set('ui.x', 1, { for: bad }), TypeError, JSON.stringify(bad));
  }
  assert.equal(s.get('ui.x'), undefined);
});

test('a local ui.focus key (even null) wins over screen.focus', () => {
  const s = createStore({ now: () => WED });
  s.set('screen', { dashboard: 'main', focus: 'big' });
  s.set('ui.focus', null);
  assert.equal(s.context().ui.focused, false);
  assert.equal(s.context({ card: { id: 'big' } }).card.focused, false);
  // An unchanged screen.focus (e.g. a toast delta) keeps the local override.
  s.set('screen', { dashboard: 'main', focus: 'big', toast: 'hi' });
  assert.equal(s.context().ui.focused, false);
  // A NEW screen.focus from the server drops it.
  s.set('screen', { dashboard: 'main', focus: 'other' });
  assert.equal('focus' in s.get('ui'), false);
  assert.equal(s.context({ card: { id: 'other' } }).card.focused, true);
  s.set('ui.focus', 'mine');
  s.set('screen.focus', null);
  assert.equal(s.context().ui.focused, false);
});

test('reuse keeps identity of deep-equal parts', () => {
  const prev = { claude: { view: 'html', html: '<b>x</b>' }, toast: null, list: [{ a: 1 }, { b: 2 }] };
  const next = JSON.parse(JSON.stringify(prev));
  assert.equal(reuse(prev, next), prev);
  next.toast = 'hi';
  next.list[1].b = 3;
  const r = reuse(prev, next);
  assert.notEqual(r, prev);
  assert.equal(r.claude, prev.claude);
  assert.equal(r.list[0], prev.list[0]);
  assert.deepStrictEqual(r, next);
  assert.deepStrictEqual(reuse({ a: 1, b: 2 }, { a: 1 }), { a: 1 });
});

test('set keeps identity for a JSON-equal value but still notifies', () => {
  const s = createStore({ now: () => WED });
  s.set('values.btc', { value: { p: 1 }, state: 'ok' });
  const before = s.get('values.btc');
  let n = 0;
  s.subscribe(() => n++);
  s.set('values.btc', { value: { p: 1 }, state: 'ok' });
  assert.equal(s.get('values.btc'), before);
  s.set('screen', { claude: { view: 'text', data: 'x' } });
  const c = s.get('screen.claude');
  s.set('screen', { claude: { view: 'text', data: 'x' }, toast: 't' });
  assert.equal(s.get('screen.claude'), c);
  assert.equal(n, 3);
});

test('context: dashboard.id falls back to the settings rule, like rendering', () => {
  const s = createStore({ now: () => WED });
  assert.equal(s.context().dashboard.id, 'main');
  s.set('config', { settings: { dashboard: ['main', { when: 'time.weekday', value: 'work' }] } });
  assert.equal(s.context().dashboard.id, 'work');
  s.set('screen', { dashboard: 'photos' });
  assert.equal(s.context().dashboard.id, 'photos');
});

test('context: settings carries the resolved clock/units (defaults, settings, bad values)', () => {
  const s = createStore({ now: () => WED });
  assert.deepStrictEqual(s.context().settings, { clock: '24h', units: 'metric' });
  s.set('config.settings', { clock: '12h' });
  assert.deepStrictEqual(s.context().settings, { clock: '12h', units: 'metric' });
  assert.ok(matches("settings.clock == '12h'", s.context()));
  s.set('config.settings', { clock: '13h', units: 'imperial' });
  assert.deepStrictEqual(s.context().settings, { clock: '24h', units: 'imperial' });
});

test('cardContext: prefs = card options over settings over defaults', () => {
  const s = createStore({ now: () => WED });
  s.set('config.settings', { clock: '12h' });
  const ctx = s.cardContext({ id: 'c', options: { units: 'imperial' } });
  assert.deepStrictEqual(ctx.prefs, { clock: '12h', units: 'imperial' });
  assert.deepStrictEqual(ctx.settings, { clock: '12h', units: 'metric' });
  // an empty or bad option means "the system setting"
  assert.deepStrictEqual(s.cardContext({ id: 'c', options: { clock: '', units: 'x' } }).prefs, { clock: '12h', units: 'metric' });
  assert.deepStrictEqual(s.cardContext({ id: 'c' }).prefs, { clock: '12h', units: 'metric' });
});
