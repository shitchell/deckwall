import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import {
  createRecognizer,
  zonesAt,
  cardZonesAt,
  twoFingerSwipe,
  gestureMatches,
  pickAction,
  dispatch,
  itemFromElement,
  cardRulesFor,
  columnAction,
  runColumnAction,
} from '../../app/ui/js/gestures.js';
import { installFakeDOM } from './fakedom.mjs';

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
    get now() { return now; },
  };
}

function rec(opts = {}) {
  const timers = fakeTimers();
  const out = [];
  const r = createRecognizer({
    longPressMs: 600,
    swipeMinPx: 60,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    onGesture: (g) => out.push(g),
    ...opts,
  });
  return { r, out, timers };
}

// ---------------------------------------------------------------- recogniser

test('quick still press is a tap at the start point', () => {
  const { r, out, timers } = rec();
  r.down({ id: 1, x: 100, y: 200, t: 0 });
  timers.advance(120);
  r.move({ id: 1, x: 104, y: 203, t: 120 });
  r.up({ id: 1, x: 104, y: 203, t: 150 });
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'tap');
  assert.equal(out[0].x, 100);
  assert.equal(out[0].y, 200);
});

test('holding still fires longpress while held; the release adds nothing', () => {
  const { r, out, timers } = rec();
  r.down({ id: 1, x: 10, y: 10, t: 0 });
  timers.advance(599);
  assert.equal(out.length, 0);
  timers.advance(1);
  assert.deepEqual(out.map((g) => g.type), ['longpress']);
  r.up({ id: 1, x: 10, y: 10, t: 900 });
  assert.equal(out.length, 1);
});

test('gestures carry the pointer id; a timer longpress says the finger is still down', () => {
  const { r, out, timers } = rec();
  r.down({ id: 7, x: 10, y: 10, t: 0 });
  timers.advance(600);
  assert.equal(out[0].type, 'longpress');
  assert.equal(out[0].pointerId, 7);
  assert.equal(out[0].held, true, 'fired from the timer: the pointer is still down');
  // The same pointer then drags far and fast (a long-press drag): nothing else is emitted.
  r.move({ id: 7, x: 200, y: 10, t: 650 });
  r.up({ id: 7, x: 200, y: 10, t: 700 });
  assert.equal(out.length, 1);
  r.down({ id: 8, x: 10, y: 10, t: 1000 });
  r.up({ id: 8, x: 10, y: 10, t: 1050 });
  assert.equal(out[1].type, 'tap');
  assert.equal(out[1].pointerId, 8);
  assert.ok(!out[1].held, 'a tap is emitted at release');
});

test('a held longpress carries where the finger is now (cx, cy) as well as where it landed', () => {
  // The finger may drift up to TAP_SLOP_PX during the hold; a drag handed over by the
  // long-press measures its own slop from the current point, not the landing point.
  const { r, out, timers } = rec();
  r.down({ id: 3, x: 100, y: 100, t: 0 });
  r.move({ id: 3, x: 104, y: 103, t: 200 });
  r.move({ id: 3, x: 106, y: 107, t: 400 }); // 9.2 px from the start: still a long-press
  timers.advance(600);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'longpress');
  assert.equal(out[0].held, true);
  assert.equal(out[0].x, 100, 'x/y stay the landing point (zones, the target card)');
  assert.equal(out[0].y, 100);
  assert.equal(out[0].cx, 106, 'cx/cy: the latest position of the held pointer');
  assert.equal(out[0].cy, 107);
});

test('longpress is recognised at release when no timer fired (late up)', () => {
  const { r, out } = rec({ setTimeout: () => 0, clearTimeout: () => {} });
  r.down({ id: 1, x: 10, y: 10, t: 0 });
  r.up({ id: 1, x: 12, y: 10, t: 700 });
  assert.deepEqual(out.map((g) => g.type), ['longpress']);
  assert.ok(!out[0].held, 'recognised at release: the finger is already up');
});

test('moving beyond the slop cancels tap and longpress', () => {
  const { r, out, timers } = rec();
  r.down({ id: 1, x: 10, y: 10, t: 0 });
  r.move({ id: 1, x: 30, y: 10, t: 50 });
  timers.advance(1000);
  r.up({ id: 1, x: 30, y: 10, t: 1000 });
  assert.equal(out.length, 0);
});

test('fast horizontal and vertical swipes carry a direction', () => {
  const cases = [
    [[300, 300], [200, 310], 'left'],
    [[100, 300], [200, 290], 'right'],
    [[300, 300], [310, 200], 'up'],
    [[300, 100], [290, 200], 'down'],
  ];
  for (const [[x0, y0], [x1, y1], dir] of cases) {
    const { r, out } = rec();
    r.down({ id: 1, x: x0, y: y0, t: 0 });
    r.move({ id: 1, x: x1, y: y1, t: 100 });
    r.up({ id: 1, x: x1, y: y1, t: 200 });
    assert.equal(out.length, 1, dir);
    assert.equal(out[0].type, 'swipe');
    assert.equal(out[0].dir, dir);
    assert.equal(out[0].x, x0);
  }
});

test('a short or slow move is not a swipe', () => {
  let { r, out } = rec();
  r.down({ id: 1, x: 100, y: 100, t: 0 });
  r.up({ id: 1, x: 150, y: 100, t: 100 }); // 50 px < swipeMinPx
  assert.equal(out.length, 0);
  ({ r, out } = rec());
  r.down({ id: 1, x: 100, y: 100, t: 0 });
  r.up({ id: 1, x: 300, y: 100, t: 650 }); // >= 600 ms
  assert.equal(out.length, 0);
});

test('swipeMinPx and longPressMs come from options', () => {
  const { r, out, timers } = rec({ swipeMinPx: 20, longPressMs: 1000 });
  r.down({ id: 1, x: 100, y: 100, t: 0 });
  r.up({ id: 1, x: 125, y: 100, t: 80 });
  assert.equal(out[0].type, 'swipe');
  r.down({ id: 2, x: 0, y: 0, t: 0 });
  timers.advance(800);
  r.up({ id: 2, x: 0, y: 0, t: 800 });
  assert.equal(out[1].type, 'tap');
});

test('a second pointer cancels the gesture (pinch), cancel() too', () => {
  let { r, out, timers } = rec();
  r.down({ id: 1, x: 10, y: 10, t: 0 });
  r.down({ id: 2, x: 50, y: 50, t: 10 });
  timers.advance(1000);
  r.up({ id: 1, x: 10, y: 10, t: 1000 });
  r.up({ id: 2, x: 50, y: 50, t: 1000 });
  assert.equal(out.length, 0);
  ({ r, out, timers } = rec());
  r.down({ id: 1, x: 10, y: 10, t: 0 });
  r.cancel();
  timers.advance(1000);
  r.up({ id: 1, x: 10, y: 10, t: 100 });
  assert.equal(out.length, 0);
});

test('the start target is passed through on the gesture', () => {
  const { r, out } = rec();
  const target = { tag: 'x' };
  r.down({ id: 1, x: 1, y: 1, t: 0, target });
  r.up({ id: 1, x: 1, y: 1, t: 10 });
  assert.equal(out[0].target, target);
});

test('a lost pointerup (same id reused) does not wedge later taps', () => {
  const { r, out } = rec({ setTimeout: () => 0, clearTimeout: () => {} });
  r.down({ id: 1, x: 0, y: 0, t: 0 }); // its pointerup never arrives
  for (let i = 0; i < 3; i++) {
    r.down({ id: 1, x: 5, y: 5, t: 1000 + i * 1000 });
    r.up({ id: 1, x: 5, y: 5, t: 1050 + i * 1000 });
  }
  assert.deepEqual(out.map((g) => g.type), ['tap', 'tap', 'tap']);
});

test('a lost pointerup followed by a new primary pointer starts clean', () => {
  const { r, out } = rec();
  r.down({ id: 1, x: 0, y: 0, t: 0, primary: true }); // lost
  r.down({ id: 7, x: 5, y: 5, t: 1000, primary: true });
  r.up({ id: 7, x: 5, y: 5, t: 1050 });
  r.down({ id: 8, x: 5, y: 5, t: 2000, primary: true });
  r.up({ id: 8, x: 5, y: 5, t: 2050 });
  assert.deepEqual(out.map((g) => g.type), ['tap', 'tap']);
  // A real pinch: the second pointer is not primary, so it still blocks.
  r.down({ id: 9, x: 5, y: 5, t: 3000, primary: true });
  r.down({ id: 10, x: 50, y: 50, t: 3010, primary: false });
  r.up({ id: 9, x: 5, y: 5, t: 3050 });
  r.up({ id: 10, x: 50, y: 50, t: 3050 });
  assert.equal(out.length, 2);
});

test('ups and cancels of pointers down() never accepted are ignored', () => {
  const { r, out } = rec();
  r.up({ id: 3, x: 0, y: 0, t: 0 }); // e.g. the down started on chrome
  r.cancel({ id: 4 });
  r.down({ id: 1, x: 5, y: 5, t: 10 });
  r.up({ id: 1, x: 5, y: 5, t: 60 });
  assert.deepEqual(out.map((g) => g.type), ['tap']);
  r.down({ id: 2, x: 5, y: 5, t: 100 });
  r.cancel({ id: 2 });
  r.up({ id: 2, x: 5, y: 5, t: 150 });
  r.down({ id: 5, x: 5, y: 5, t: 200 });
  r.up({ id: 5, x: 5, y: 5, t: 250 });
  assert.deepEqual(out.map((g) => g.type), ['tap', 'tap'], 'cancelled pointer gave nothing; next tap works');
});

// ---------------------------------------------------------------- zones

test('zones: edges, thirds and corners', () => {
  const W = 1200;
  const H = 900;
  assert.deepEqual(zonesAt(5, 450, W, H).sort(), ['left-edge', 'left-third'].sort());
  assert.deepEqual(zonesAt(600, 450, W, H), ['center-third']);
  assert.deepEqual(zonesAt(1190, 450, W, H).sort(), ['right-edge', 'right-third'].sort());
  assert.deepEqual(zonesAt(600, 5, W, H).sort(), ['center-third', 'top-edge'].sort());
  assert.deepEqual(zonesAt(600, 895, W, H).sort(), ['bottom-edge', 'center-third'].sort());
  assert.deepEqual(zonesAt(30, 30, W, H).sort(), ['left-third', 'tl'].sort());
  assert.deepEqual(zonesAt(1170, 30, W, H).sort(), ['right-third', 'tr'].sort());
  assert.deepEqual(zonesAt(10, 890, W, H).sort(), ['bl', 'bottom-edge', 'left-edge', 'left-third'].sort());
  assert.deepEqual(zonesAt(1150, 850, W, H).sort(), ['br', 'right-third'].sort());
});

// ---------------------------------------------------------------- rules

const tap = { type: 'tap', zones: ['card', 'center-third'] };
const swipeL = { type: 'swipe', dir: 'left', zones: ['empty', 'left-third'] };

test('gestureMatches: string, type, dir and zone', () => {
  assert.ok(gestureMatches('tap', tap));
  assert.ok(!gestureMatches('longpress', tap));
  assert.ok(gestureMatches({ type: 'swipe' }, swipeL));
  assert.ok(gestureMatches({ type: 'swipe', dir: 'left' }, swipeL));
  assert.ok(!gestureMatches({ type: 'swipe', dir: 'right' }, swipeL));
  assert.ok(gestureMatches({ type: 'swipe', dir: 'left', zone: 'left-third' }, swipeL));
  assert.ok(!gestureMatches({ type: 'swipe', dir: 'left', zone: 'right-third' }, swipeL));
  assert.ok(gestureMatches({ type: 'tap', zone: 'card' }, tap));
  assert.ok(!gestureMatches(null, tap));
  assert.ok(!gestureMatches({}, tap));
});

test('pickAction: last matching rule wins, `when` is evaluated', () => {
  const rules = [
    { gesture: 'tap', do: 'focus' },
    { gesture: 'tap', when: 'card.focused && item', do: { action: 'toggle' } },
    { gesture: 'longpress', do: { menu: 'card' } },
  ];
  assert.equal(pickAction(rules, tap, { card: { focused: false } }), 'focus');
  assert.deepEqual(pickAction(rules, tap, { card: { focused: true }, item: { id: '1' } }), { action: 'toggle' });
  assert.equal(pickAction(rules, tap, { card: { focused: true }, item: null }), 'focus');
  assert.equal(pickAction(rules, swipeL, {}), undefined);
  assert.equal(pickAction(undefined, tap, {}), undefined);
});

test('pickAction: a broken `when` is skipped, not thrown', () => {
  const rules = [{ gesture: 'tap', do: 'a' }, { gesture: 'tap', when: '&& bad', do: 'b' }];
  assert.equal(pickAction(rules, tap, {}), 'a');
});

test('dispatch: card rules first, then settings (trusted)', () => {
  const globalRules = [
    { gesture: 'tap', when: 'card.id && !card.focused', do: 'focus' },
    { gesture: 'tap', when: 'ui.focused && !card.focused', do: 'unfocus' },
    { gesture: { type: 'swipe', dir: 'left' }, when: '!card.focused', do: { dashboard: 'next' } },
  ];
  const cardRules = [{ gesture: 'tap', when: 'card.focused && item', do: { action: 'toggle' } }];

  const ctx1 = { card: { id: 'todo', focused: true }, item: { id: '2' }, ui: { focused: true } };
  assert.deepEqual(dispatch(tap, { cardRules, globalRules, ctx: ctx1 }), { do: { action: 'toggle' }, trusted: false });

  const ctx2 = { card: { id: 'todo', focused: false }, ui: { focused: false } };
  assert.deepEqual(dispatch(tap, { cardRules, globalRules, ctx: ctx2 }), { do: 'focus', trusted: true });

  // Another card tapped while one is focused: unfocus (later rule) wins.
  const ctx3 = { card: { id: 'btc', focused: false }, ui: { focused: true } };
  assert.equal(dispatch(tap, { cardRules: [], globalRules, ctx: ctx3 }).do, 'unfocus');

  assert.deepEqual(dispatch(swipeL, { cardRules, globalRules, ctx: { ui: {} } }), { do: { dashboard: 'next' }, trusted: true });
  assert.equal(dispatch({ type: 'longpress', zones: [] }, { cardRules, globalRules, ctx: {} }), null);
});

// The real DEFAULT_SETTINGS from app/config.py, so this cannot drift from a hand copy.
let DEFAULT_GESTURES;
before(() => {
  const py = process.env.PY || `${os.homedir()}/.pyenv/versions/3.8.20/bin/python`;
  const out = execFileSync(py, ['-c', 'import json; from app.config import DEFAULT_SETTINGS as D; print(json.dumps(D["gestures"]))'], {
    cwd: new URL('../..', import.meta.url).pathname,
  });
  DEFAULT_GESTURES = JSON.parse(out);
});

test('the default settings gestures (app/config.py) behave as designed', () => {
  const globalRules = DEFAULT_GESTURES;
  const ctx = (g, extra) => ({ ui: {}, ...extra, gesture: { type: g.type, dir: g.dir ?? null, zones: g.zones } });
  const run = (g, extra = {}) => dispatch(g, { globalRules, ctx: ctx(g, extra) })?.do ?? null;
  const lp = { type: 'longpress', zones: ['empty', 'center-third'] };
  assert.deepEqual(run(lp), { menu: 'global' });
  assert.deepEqual(run(lp, { card: { id: 'a' } }), { edit: 'card' }, 'long-press a card: edit mode');
  const tapE = { type: 'tap', zones: ['empty', 'center-third'] };
  assert.equal(run(tapE, { ui: { focused: true } }), 'unfocus');
  assert.equal(run(tapE, { ui: { focused: false } }), null);
  const tapC = { type: 'tap', zones: ['card', 'center-third'] };
  assert.equal(run(tapC, { card: { id: 'a', focused: false }, ui: { focused: false } }), 'focus');
  assert.equal(run(tapC, { card: { id: 'b', focused: false }, ui: { focused: true } }), 'unfocus');
  // Dashboards switch with a two-finger swipe; a one-finger drag is left to scrolling.
  const sl = { type: 'swipe', dir: 'left', fingers: 2, zones: ['card', 'center-third'] };
  const sr = { type: 'swipe', dir: 'right', fingers: 2, zones: ['empty', 'center-third'] };
  assert.deepEqual(run(sl, { card: { id: 'a', focused: false } }), { dashboard: 'next' });
  assert.deepEqual(run(sr), { dashboard: 'prev' });
  assert.equal(run(sl, { ui: { focused: true }, card: { id: 'a', focused: true } }), null, 'no switching while focused');
  assert.equal(run({ type: 'swipe', dir: 'left', zones: ['card', 'center-third'] }, { card: { id: 'a' } }), null, 'one finger: no switch');
  // Edge swipes never switch dashboards. In from either edge opens the drawer
  // (Fully Kiosk takes the left edge, so the right one matters on the K88).
  const inL = { type: 'swipe', dir: 'right', zones: ['empty', 'left-edge', 'left-third'] };
  const inR = { type: 'swipe', dir: 'left', zones: ['empty', 'right-edge', 'right-third'] };
  assert.deepEqual(run(inL), { menu: 'global' });
  assert.deepEqual(run(inR), { menu: 'global' });
  // A circle anywhere, over a card or not, opens the drawer too.
  assert.deepEqual(run({ type: 'circle', dir: 'cw', zones: ['card', 'center-third'] }, { card: { id: 'a' } }), { menu: 'global' });
  // Back gesture: in from either side edge unfocuses, over the card or the backdrop
  // (fullscreen focus has no outside to tap).
  const focused = { ui: { focused: true }, card: { id: 'a', focused: true } };
  assert.equal(run({ ...inL, zones: ['card', 'left-edge', 'left-third'] }, focused), 'unfocus');
  assert.equal(run({ ...inR, zones: ['card', 'right-edge', 'right-third'] }, focused), 'unfocus');
  assert.equal(run(inL, { ui: { focused: true } }), 'unfocus');
  assert.equal(run(inR, { ui: { focused: true } }), 'unfocus');
  // Outward edge swipes and mid-screen swipes do nothing while focused.
  assert.equal(run({ type: 'swipe', dir: 'left', zones: ['card', 'left-edge', 'left-third'] }, focused), null);
  assert.equal(run({ type: 'swipe', dir: 'right', zones: ['card', 'center-third'] }, focused), null);
});

// ---------------------------------------------------------------- items

function fakeEl(attrs) {
  return { getAttribute: (k) => (k in attrs ? attrs[k] : null) };
}

test('itemFromElement unwraps {items: [...]}', () => {
  const data = { total: 9, items: [{ key: 'A-1', url: 'u1' }, { key: 'A-2', url: 'u2' }] };
  assert.deepEqual(itemFromElement(fakeEl({ 'data-item': '1' }), data), data.items[1]);
});

test('itemFromElement maps data-item to the source value element', () => {
  const data = [{ id: '0', text: 'a', done: false }, { id: '3', text: 'b', done: true }];
  assert.deepEqual(itemFromElement(fakeEl({ 'data-item': '1', 'data-id': '3' }), data), data[1]);
  assert.deepEqual(itemFromElement(fakeEl({ 'data-item': '0' }), ['x', 'y']), { text: 'x', index: 0 });
  // No array to index: fall back to the element's attributes.
  assert.deepEqual(itemFromElement(fakeEl({ 'data-item': '0', 'data-id': '7', 'data-url': 'http://u' }), null),
    { index: 0, id: '7', url: 'http://u' });
  assert.equal(itemFromElement(null, data), null);
  assert.equal(itemFromElement(fakeEl({ 'data-item': 'zz' }), data), null);
});

test('dispatch: a gesture starting in an edge zone tries the global edge rules before card rules', () => {
  const cardRules = [{ gesture: { type: 'swipe', dir: 'right' }, do: 'card-swipe' }];
  const globalRules = [
    { gesture: { type: 'swipe', dir: 'right', zone: 'left-edge' }, when: 'ui.focused', do: 'unfocus' },
    { gesture: { type: 'swipe', dir: 'right' }, do: 'global-swipe' },
  ];
  const ctx = { ui: { focused: true } };
  const edge = { type: 'swipe', dir: 'right', zones: ['card', 'left-edge', 'left-third'] };
  assert.deepEqual(dispatch(edge, { cardRules, globalRules, ctx }), { do: 'unfocus', trusted: true });
  // No edge rule matches (not focused): the usual order, card rules first.
  assert.deepEqual(dispatch(edge, { cardRules, globalRules, ctx: { ui: { focused: false } } }), { do: 'card-swipe', trusted: false });
  // Not in an edge zone: card rules first, as before.
  const mid = { type: 'swipe', dir: 'right', zones: ['card', 'center-third'] };
  assert.deepEqual(dispatch(mid, { cardRules, globalRules, ctx }), { do: 'card-swipe', trusted: false });
});

test('dispatch: gestures bubble row (itemRules) -> card -> global; first tier with a match wins', () => {
  const itemRules = [
    { gesture: 'tap', do: 'row-first' },
    { gesture: 'tap', when: 'item.id == "2"', do: 'row-two' },
    { gesture: 'longpress', when: 'false', do: 'never' },
  ];
  const cardRules = [{ gesture: 'tap', do: 'card-tap' }, { gesture: 'longpress', do: 'card-hold' }];
  const globalRules = [{ gesture: 'tap', do: 'global-tap' }, { gesture: 'circle', do: 'global-circle' }];
  const ctx = { item: { id: '2' }, ui: {} };
  // An item rule beats a matching card rule; last match within the tier; untrusted.
  assert.deepEqual(dispatch(tap, { itemRules, cardRules, globalRules, ctx }), { do: 'row-two', trusted: false });
  assert.deepEqual(dispatch(tap, { itemRules, cardRules, globalRules, ctx: { item: { id: '1' } } }), { do: 'row-first', trusted: false });
  // No item rule matches: falls through to the card tier, then the global tier.
  assert.deepEqual(dispatch({ type: 'longpress', zones: [] }, { itemRules, cardRules, globalRules, ctx }), { do: 'card-hold', trusted: false });
  assert.deepEqual(dispatch({ type: 'circle', zones: [] }, { itemRules, cardRules, globalRules, ctx }), { do: 'global-circle', trusted: true });
  // Without itemRules (or empty), the card rule wins as before.
  assert.deepEqual(dispatch(tap, { cardRules, globalRules, ctx }), { do: 'card-tap', trusted: false });
  assert.deepEqual(dispatch(tap, { itemRules: [], cardRules, globalRules, ctx }), { do: 'card-tap', trusted: false });
});

test('dispatch: global edge-zone rules still win over item rules', () => {
  const itemRules = [{ gesture: { type: 'swipe', dir: 'right' }, do: 'row-swipe' }];
  const globalRules = [{ gesture: { type: 'swipe', dir: 'right', zone: 'left-edge' }, do: 'unfocus' }];
  const edge = { type: 'swipe', dir: 'right', zones: ['card', 'left-edge'] };
  assert.deepEqual(dispatch(edge, { itemRules, cardRules: [], globalRules, ctx: {} }), { do: 'unfocus', trusted: true });
  const mid = { type: 'swipe', dir: 'right', zones: ['card', 'center-third'] };
  assert.deepEqual(dispatch(mid, { itemRules, cardRules: [], globalRules, ctx: {} }), { do: 'row-swipe', trusted: false });
});

test('cardZonesAt: 64 px corners of the card the finger landed on', () => {
  const r = { left: 400, top: 900, width: 380, height: 300 };
  assert.deepEqual(cardZonesAt(770, 910, r), ['card-tr']);
  assert.deepEqual(cardZonesAt(405, 905, r), ['card-tl']);
  assert.deepEqual(cardZonesAt(405, 1190, r), ['card-bl']);
  assert.deepEqual(cardZonesAt(775, 1195, r), ['card-br']);
  assert.deepEqual(cardZonesAt(590, 1050, r), []);
  // a card smaller than two corners: the nearer corner only
  assert.deepEqual(cardZonesAt(10, 10, { left: 0, top: 0, width: 100, height: 100 }), ['card-tl']);
  assert.deepEqual(cardZonesAt(1, 1, null), []);
});

test('gestureMatches: fingers (default 1) must agree', () => {
  const two = { type: 'swipe', dir: 'left', fingers: 2, zones: [] };
  const one = { type: 'swipe', dir: 'left', zones: [] };
  assert.equal(gestureMatches({ type: 'swipe', dir: 'left', fingers: 2 }, two), true);
  assert.equal(gestureMatches({ type: 'swipe', dir: 'left', fingers: 2 }, one), false);
  assert.equal(gestureMatches({ type: 'swipe', dir: 'left' }, two), false, 'a one-finger rule ignores two fingers');
  assert.equal(gestureMatches({ type: 'swipe', dir: 'left' }, one), true);
  assert.equal(gestureMatches('swipe', two), true, 'the bare type matches any finger count');
});

test('twoFingerSwipe: both fingers travel the same way, far and fast enough', () => {
  const start = [{ x: 300, y: 600 }, { x: 420, y: 640 }];
  const left = [{ x: 140, y: 610 }, { x: 250, y: 650 }];
  assert.deepEqual(twoFingerSwipe(start, left, 300, 60), { dir: 'left', dx: -165, dy: 10 });
  assert.equal(twoFingerSwipe(start, left, 900, 60), null, 'too slow');
  assert.equal(twoFingerSwipe(start, [{ x: 280, y: 600 }, { x: 400, y: 640 }], 200, 60), null, 'too short');
  // a pinch: the fingers move apart, not together
  assert.equal(twoFingerSwipe(start, [{ x: 200, y: 600 }, { x: 520, y: 640 }], 200, 60), null, 'pinch');
  assert.deepEqual(twoFingerSwipe(start, [{ x: 300, y: 400 }, { x: 420, y: 430 }], 200, 60).dir, 'up');
});

test('cardRulesFor: card and row rules from the effective card (focused overlay)', () => {
  const card = {
    id: 'j',
    view: 'table',
    on: [{ gesture: 'swipe', do: 'next' }],
    items: { on: [{ gesture: 'tap', do: 'expand' }] },
    focused: { items: { on: [{ gesture: 'tap', do: { open: '{{item.url}}' } }] } },
  };
  assert.deepEqual(cardRulesFor(card, false, true), { cardRules: card.on, itemRules: card.items.on });
  assert.deepEqual(cardRulesFor(card, true, true), { cardRules: card.on, itemRules: card.focused.items.on });
  assert.deepEqual(cardRulesFor(card, true, false), { cardRules: card.on, itemRules: [] }, 'no row: no row rules');
  assert.deepEqual(cardRulesFor(undefined, true, true), { cardRules: [], itemRules: [] });
});

test('cardRulesFor: a view\'s default row rules (ITEM_ON) come first, so a card\'s items.on wins', () => {
  const viewRules = [
    { gesture: 'tap', when: 'card.focused && item', do: { action: 'toggle' } },
    { gesture: 'longpress', when: 'card.focused && item', do: { menu: 'todo-item' } },
  ];
  const card = { id: 't', view: 'todo', items: { on: [{ gesture: 'tap', do: 'expand' }] } };
  assert.deepEqual(cardRulesFor(card, true, true, viewRules).itemRules, [...viewRules, ...card.items.on]);
  assert.deepEqual(cardRulesFor(card, true, false, viewRules).itemRules, [], 'no row: no view row rules either');
  assert.deepEqual(cardRulesFor({ id: 'u', view: 'todo' }, true, true, viewRules).itemRules, viewRules);
  const g = { type: 'tap', zones: ['card'] };
  const ctx = { card: { id: 't', focused: true }, item: { id: 'a' } };
  const pick = (c) => dispatch(g, { ...cardRulesFor(c, true, true, viewRules), globalRules: [], ctx });
  assert.deepEqual(pick(card), { do: 'expand', trusted: false }, "the card's rule wins (last match)");
  assert.deepEqual(pick({ id: 'u', view: 'todo' }), { do: { action: 'toggle' }, trusted: false }, "else the view's");
  const lp = dispatch({ type: 'longpress', zones: ['card'] }, { ...cardRulesFor(card, true, true, viewRules), globalRules: [], ctx });
  assert.deepEqual(lp, { do: { menu: 'todo-item' }, trusted: false }, 'other gestures still reach the view rules');
});

test('columnAction: a tap on a row\'s action button -> that column\'s `do`; elsewhere undefined', () => {
  const doc = installFakeDOM();
  const table = doc.createElement('table');
  const tbody = doc.createElement('tbody');
  const tr = doc.createElement('tr');
  const td = doc.createElement('td');
  const btn = doc.createElement('button');
  btn.setAttribute('data-col-action', '0');
  const svg = doc.createElement('span'); // the icon inside the button
  const td2 = doc.createElement('td');
  btn.appendChild(svg);
  td.appendChild(btn);
  tr.append(td, td2);
  tbody.appendChild(tr);
  table.appendChild(tbody);
  const mark = [{ action: 'mark-read' }];
  table.__colActions = [mark];
  assert.equal(columnAction(svg, tr), mark, 'the icon inside the button');
  assert.equal(columnAction(btn, tr), mark);
  assert.equal(columnAction(td, tr), undefined, 'the cell around the button is the row');
  assert.equal(columnAction(td2, tr), undefined);
  assert.equal(columnAction(tr, tr), undefined);
  assert.equal(columnAction(btn, null), undefined, 'no row: no action');
  // a button outside the touched row does nothing
  const tr2 = doc.createElement('tr');
  tbody.appendChild(tr2);
  assert.equal(columnAction(btn, tr2), undefined);
  // an index with no spec, a bad index, or no spec list
  btn.setAttribute('data-col-action', '3');
  assert.equal(columnAction(btn, tr), undefined);
  btn.setAttribute('data-col-action', '__proto__');
  assert.equal(columnAction(btn, tr), undefined);
  btn.setAttribute('data-col-action', '0');
  table.__colActions = undefined;
  assert.equal(columnAction(btn, tr), undefined);
});

test('runColumnAction: the row dims while it runs; stays dim on success, undims on failure', async () => {
  const doc = installFakeDOM();
  const tr = doc.createElement('tr');
  const calls = [];
  let settle;
  const run = (a, ctx, opts) => {
    calls.push([a, ctx, opts]);
    return new Promise((res, rej) => { settle = { res, rej }; });
  };
  const p = runColumnAction(tr, 'x', { item: { id: 1 } }, run);
  assert.ok(tr.classList.contains('pending'));
  assert.deepEqual(calls, [['x', { item: { id: 1 } }, { trusted: false, failFast: true }]]);
  settle.res();
  await p;
  assert.ok(tr.classList.contains('pending'), 'stays dimmed until new data re-renders the row');
  const q = runColumnAction(tr, 'x', {}, run);
  settle.rej(new Error('nope'));
  await q; // never rejects: run already toasted
  assert.ok(!tr.classList.contains('pending'));
});
