// The update-cue manager (plan 2026-12-06-claude-status-and-cues, Task C6): baselines, held
// highlights for off-screen cards, re-applying after re-renders, badges, error isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import { createStore } from '../../app/ui/js/store.js';
import { createCues } from '../../app/ui/js/cues/manager.js';

installFakeDOM();

// A clock plus timers: advance(ms) runs every due callback in time order.
function fakeClock(start = 1_000_000) {
  let now = start;
  let next = 1;
  const pending = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; pending.set(id, { fn, at: now + (ms || 0) }); return id; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, t] = due[0];
        pending.delete(id);
        now = t.at;
        t.fn();
      }
      now = end;
    },
  };
}

// requestAnimationFrame stand-in: frames() runs the queued callbacks (and any they queue) n times.
function fakeFrames() {
  let q = [];
  return {
    request: (fn) => { q.push(fn); return q.length; },
    run(n = 3) {
      for (let i = 0; i < n; i++) {
        const now = q;
        q = [];
        for (const fn of now) fn();
      }
    },
  };
}

// A card element as renderCard leaves it (fakedom: dataset is not reflected to attributes),
// with a table body: tr[data-key] > td[data-col].
function cardEl(id, rows = [], cols = ['id', 's']) {
  const el = document.createElement('div');
  el.dataset.card = id;
  el.classList.add('card');
  const tl = document.createElement('div');
  tl.className = 'chips-tl';
  el.append(tl);
  fillRows(el, rows, cols);
  return el;
}

function fillRows(el, rows, cols = ['id', 's']) {
  for (const t of el.querySelectorAll('table')) t.parentNode.removeChild(t);
  const table = document.createElement('table');
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.setAttribute('data-key', String(r.id));
    for (const c of cols) {
      const td = document.createElement('td');
      td.setAttribute('data-col', c);
      td.textContent = String(r[c] ?? '');
      tr.append(td);
    }
    table.append(tr);
  }
  el.append(table);
}

const rowEl = (el, key) => el.querySelectorAll('[data-key]').find((r) => r.getAttribute('data-key') === key);
const cellEl = (el, key, col) => rowEl(el, key).querySelectorAll('[data-col]').find((c) => c.getAttribute('data-col') === col);
const has = (el, cls) => el.classList.contains(cls);

const CARD = {
  id: 'c1', source: 's1', view: 'table',
  cues: { on: 'added', sound: 'ping', highlight: { style: 'tint', for: '30s' }, toast: 'new {{row.id}}' },
};

function setup({ card = CARD, cards, settings = {}, visible = ['c1'] } = {}) {
  const clock = fakeClock();
  const frames = fakeFrames();
  const store = createStore({ now: () => new Date(clock.now()) });
  store.set('config', {
    settings: { cues: { enabled: true, volume: 0.6, cooldown: '5s', holdMax: '1h', ...settings } },
    cards: cards || { [card.id]: card },
  });
  const root = document.createElement('main');
  document.body.append(root); // connected, as the grid is
  const sounds = [];
  const toasts = [];
  let unlocked = 0;
  const player = { request: (name, opts) => sounds.push([name, opts]), unlock: () => { unlocked++; } };
  const vis = { ids: visible, page: true };
  const cues = createCues({
    store, player, root,
    now: clock.now, setTimeout: clock.setTimeout, requestFrame: frames.request,
    toast: (t) => toasts.push(t),
    visibleCardIds: () => vis.ids,
    pageVisible: () => vis.page,
  });
  // Push a value the way app.js does: prev from the store, store.set, then onValue.
  const push = (sourceId, value, extra = {}) => {
    const prev = store.get(`values.${sourceId}`);
    const entry = { value, state: 'ok', at: clock.now() / 1000, ...extra };
    store.set(`values.${sourceId}`, entry);
    cues.onValue(sourceId, prev, store.get(`values.${sourceId}`));
  };
  return { clock, frames, store, root, sounds, toasts, cues, push, vis, player: () => unlocked };
}

test('no cue on the snapshot or on a source\'s first value', () => {
  const t = setup();
  t.root.append(cardEl('c1', [{ id: 'a', s: 1 }]));
  t.cues.onSnapshot();
  t.store.set('values', { s1: { value: [{ id: 'a', s: 1 }], state: 'ok' } }); // the snapshot
  t.cues.onRendered();
  assert.deepEqual(t.sounds, []);

  const u = setup();
  u.root.append(cardEl('c1', [{ id: 'a', s: 1 }]));
  u.push('s1', [{ id: 'a', s: 1 }]); // first value: nothing in the store before it
  u.cues.onRendered();
  assert.deepEqual(u.sounds, []);
  assert.deepEqual(u.toasts, []);
  assert.equal(has(rowEl(u.root.children[0], 'a'), 'cue-tint'), false);
});

test('a new row after the snapshot: sound, toast, tint on that row, fading a frame later', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a', s: 1 }]);
  t.root.append(el);
  t.cues.onSnapshot();
  t.store.set('values', { s1: { value: [{ id: 'a', s: 1 }], state: 'ok' } });
  t.push('s1', [{ id: 'a', s: 1 }, { id: 'b', s: 1 }]);
  assert.deepEqual(t.sounds, [['ping', { volume: 0.6, cooldownMs: 5000 }]]);
  assert.deepEqual(t.toasts, ['new b']);
  // The view re-renders with the new row; onRendered puts the highlight on it.
  fillRows(el, [{ id: 'a', s: 1 }, { id: 'b', s: 1 }]);
  t.cues.onRendered();
  const b = rowEl(el, 'b');
  assert.equal(has(b, 'cue-tint'), true);
  assert.equal(b.style['--cue-fade'], '30000ms');
  assert.equal(has(b, 'cue-fading'), false, 'not in the same frame');
  t.frames.run();
  assert.equal(has(b, 'cue-fading'), true);
  assert.equal(has(rowEl(el, 'a'), 'cue-tint'), false);
  t.clock.advance(30000);
  assert.equal(has(b, 'cue-tint'), false);
  assert.equal(has(b, 'cue-fading'), false);
});

test('the highlight lands at once when the row is already in the DOM', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'changed', highlight: { style: 'tint', for: '5s' } } } });
  const el = cardEl('c1', [{ id: 'a', s: 1 }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a', s: 1 }]);
  t.push('s1', [{ id: 'a', s: 2 }]);
  assert.equal(has(rowEl(el, 'a'), 'cue-tint'), true);
  assert.deepEqual(t.sounds, []); // no sound configured
});

test('an unchanged value (a state-only update) gives no cue', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'any', sound: 'pop' } } });
  t.root.append(cardEl('c1'));
  t.push('s1', [{ id: 'a', s: 1 }]);
  t.push('s1', [{ id: 'a', s: 1 }], { state: 'error', error: 'timeout' });
  t.push('s1', [{ id: 'a', s: 1 }]);
  assert.deepEqual(t.sounds, []);
});

test('an entry without a value (error, nothing kept) makes no diff and keeps the baseline', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'added', sound: 'pop' } } });
  t.root.append(cardEl('c1'));
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', undefined, { state: 'error' });
  assert.deepEqual(t.sounds, []);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.equal(t.sounds.length, 1);
});

test('off-screen: the sound plays, the highlight is held and applied once visible', () => {
  const t = setup({ visible: [] });
  t.push('s1', [{ id: 'a', s: 1 }]);
  t.push('s1', [{ id: 'a', s: 1 }, { id: 'b', s: 1 }]);
  assert.equal(t.sounds.length, 1);
  t.cues.onRendered(); // still not visible (and not in the DOM)
  t.clock.advance(60000); // longer than the 30 s `for`: held highlights run in full later
  const el = cardEl('c1', [{ id: 'a', s: 1 }, { id: 'b', s: 1 }]);
  t.root.append(el);
  t.vis.ids = ['c1'];
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  assert.equal(rowEl(el, 'b').style['--cue-fade'], '30000ms');
  t.cues.onRendered(); // flushed once only: a later render doesn't restart it
  t.clock.advance(30000);
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false);
});

test('held highlights merge: rows from several off-screen updates all show on return', () => {
  const t = setup({ visible: [] });
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  t.clock.advance(10000); // past the cooldown
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.equal(t.sounds.length, 2); // the player owns the cooldown; each update requests
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.root.append(el);
  t.vis.ids = ['c1'];
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  assert.equal(has(rowEl(el, 'c'), 'cue-tint'), true);
});

test('held merge: the newest update sets the holdMax clock', () => {
  const t = setup({ visible: [], settings: { holdMax: '10m' } });
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  t.clock.advance(8 * 60000);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.clock.advance(5 * 60000); // 13 min after b, 5 after c
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.root.append(el);
  t.vis.ids = ['c1'];
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  assert.equal(has(rowEl(el, 'c'), 'cue-tint'), true);
});

test('screen off counts as off-screen: held, then shown when the page is visible again', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.vis.page = false;
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.equal(t.sounds.length, 1, 'the sound still plays');
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false);
  t.clock.advance(60000);
  t.vis.page = true; // visibilitychange -> rerender -> onRendered
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  assert.equal(rowEl(el, 'b').style['--cue-fade'], '30000ms', 'full duration');
});

test('a settings refetch (every card object replaced, same JSON) keeps the baseline', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.store.set('config.cards', JSON.parse(JSON.stringify({ c1: CARD })));
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.equal(t.sounds.length, 1, 'an unchanged card still cues');
  // The store's structural sharing keeps equal cards' identity; the manager must not
  // rely on it: here every read of config.cards is a fresh copy.
  const get = t.store.get;
  t.store.get = (path) => {
    const v = get(path);
    return path === 'config.cards' ? JSON.parse(JSON.stringify(v)) : v;
  };
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.deepEqual(t.toasts, ['new b', 'new c']);
  assert.equal(t.sounds.length, 2);
});

test('a changed card (same id) records its next value silently, the one after cues', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.store.set('config.cards', { c1: { ...CARD, title: 'renamed' } });
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(t.sounds, []);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.equal(t.sounds.length, 1);
});

test('a merge source after a server restart: its first value never cues', () => {
  // The snapshot after a restart has no value for the merge yet; the first one has the
  // {items, groups, ...} shape and every row is new to the client.
  const merged = (ids) => ({
    items: ids.map((id) => ({ id, _source: 'in1', _label: 'in1' })),
    groups: [{ source: 'in1', label: 'in1', state: 'ok', error: null, at: 1, count: ids.length,
      items: ids.map((id) => ({ id, _source: 'in1', _label: 'in1' })), data: {} }],
    count: ids.length, ok: 1, failed: 0, pending: 0,
  });
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.root.append(el);
  t.cues.onSnapshot();
  t.store.set('values', {}); // the restarted server's snapshot: nothing for s1 yet
  t.push('s1', merged(['a', 'b']));
  t.cues.onRendered();
  assert.deepEqual(t.sounds, []);
  assert.deepEqual(t.toasts, []);
  assert.equal(has(rowEl(el, 'a'), 'cue-tint'), false);
  t.push('s1', merged(['a', 'b', 'c']));
  assert.equal(t.sounds.length, 1, 'a later new row still cues');
  assert.deepEqual(t.toasts, ['new c']);
});

test('a card config change between the snapshot and its first value: no cue', () => {
  const t = setup();
  t.root.append(cardEl('c1', [{ id: 'a' }, { id: 'b' }]));
  t.cues.onSnapshot();
  t.store.set('values', { s1: { value: [{ id: 'a' }], state: 'ok' } });
  t.store.set('config.cards', { c1: { ...CARD, cues: { ...CARD.cues, on: 'any' } } });
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(t.sounds, []);
  assert.deepEqual(t.toasts, []);
});

test('a card added after the snapshot records its first value silently', () => {
  const t = setup({ cards: {} });
  t.cues.onSnapshot();
  t.store.set('values', { s1: { value: [{ id: 'a' }], state: 'ok' } });
  t.store.set('config.cards', { c1: CARD });
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(t.sounds, []);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.equal(t.sounds.length, 1);
});

test('a restart cancels the earlier cue\'s pending fade (generation check)', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'any', highlight: { style: 'tint', for: '10s' } } } });
  const el = cardEl('c1', [{ id: 'a', s: 1 }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a', s: 1 }]);
  t.push('s1', [{ id: 'a', s: 2 }]); // mark
  t.frames.run(1);
  t.push('s1', [{ id: 'a', s: 3 }]); // restart
  t.frames.run(1); // the first cue's second frame: must not fade the restarted wash
  const a = rowEl(el, 'a');
  assert.equal(has(a, 'cue-fading'), false);
  t.frames.run(2);
  assert.equal(has(a, 'cue-fading'), true);
});

test('pruning: a card that loses its cues drops its held and running highlights', () => {
  const t = setup({
    cards: { c1: CARD, c2: { ...CARD, id: 'c2' } },
    visible: ['c1'],
  });
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]); // c1 running, c2 held
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  const { cues: _c1, ...plain1 } = CARD;
  t.store.set('config.cards', { c1: plain1, c2: { ...plain1, id: 'c2' } });
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false, 'running highlight removed');
  const el2 = cardEl('c2', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el2);
  t.vis.ids = ['c1', 'c2'];
  t.cues.onRendered();
  assert.equal(has(rowEl(el2, 'b'), 'cue-tint'), false, 'held highlight dropped');
});

test('onRendered skips entries whose elements are intact (no DOM queries)', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  let queries = 0;
  const real = el.querySelectorAll.bind(el);
  el.querySelectorAll = (sel) => { queries++; return real(sel); };
  t.cues.onRendered();
  assert.equal(queries, 0);
  fillRows(el, [{ id: 'a' }, { id: 'b' }]); // rebuilt: the old row is detached
  t.cues.onRendered();
  assert.ok(queries > 0);
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
});

test('a held highlight older than holdMax is dropped', () => {
  const t = setup({ visible: [], settings: { holdMax: '10m' } });
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  t.clock.advance(11 * 60000);
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.vis.ids = ['c1'];
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false);
});

test('a card config change resets the baseline (no cue)', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.store.set('config.cards', { c1: { ...CARD, title: 'renamed' } });
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(t.sounds, []);
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]); // the new baseline cues as usual
  assert.equal(t.sounds.length, 1);
});

test('cues.enabled false (or a rule turning it off) gives nothing', () => {
  for (const enabled of [false, [true, { when: 'time.hour >= 0', value: false }]]) {
    const t = setup({ settings: { enabled } });
    const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
    t.root.append(el);
    t.push('s1', [{ id: 'a' }]);
    t.push('s1', [{ id: 'a' }, { id: 'b' }]);
    t.cues.onRendered();
    assert.deepEqual(t.sounds, []);
    assert.deepEqual(t.toasts, []);
    assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false);
  }
});

test('only cards with cues on the changed source do anything', () => {
  const t = setup({
    cards: {
      c1: CARD,
      plain: { id: 'plain', source: 's1', view: 'table' },
      other: { ...CARD, id: 'other', source: 's2' },
    },
    visible: ['c1', 'plain', 'other'],
  });
  t.push('s2', [{ id: 'x' }]);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(t.sounds.map((s) => s[0]), ['ping']);
  assert.deepEqual(t.toasts, ['new b']);
});

test('re-render: an active highlight is re-applied with the remaining time until it expires', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  fillRows(el, [{ id: 'a' }, { id: 'b' }]);
  t.cues.onRendered();
  t.frames.run();
  t.clock.advance(10000);
  // The view rebuilds its rows (e.g. the `at` of another row changed).
  fillRows(el, [{ id: 'a' }, { id: 'b' }]);
  const b = rowEl(el, 'b');
  assert.equal(has(b, 'cue-tint'), false);
  t.cues.onRendered();
  assert.equal(has(b, 'cue-tint'), true);
  assert.equal(b.style['--cue-fade'], '20000ms');
  t.frames.run();
  assert.equal(has(b, 'cue-fading'), true);
  // A render that keeps the rows leaves them alone.
  t.cues.onRendered();
  assert.equal(b.style['--cue-fade'], '20000ms');
  t.clock.advance(20000);
  assert.equal(has(b, 'cue-tint'), false);
  fillRows(el, [{ id: 'a' }, { id: 'b' }]);
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), false, 'expired: not re-applied');
});

test('a card that left the screen gets its unexpired highlight back on return', () => {
  const t = setup();
  let el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  t.root.removeChild(el); // dashboard switch: the element is disposed
  t.vis.ids = [];
  t.cues.onRendered();
  t.clock.advance(5000);
  el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.vis.ids = ['c1'];
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  assert.equal(rowEl(el, 'b').style['--cue-fade'], '25000ms');
});

test('field style: the changed cells, falling back to the row', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'changed', highlight: { style: 'field', for: '5s' } } } });
  const el = cardEl('c1', [{ id: 'a', s: 1, t: 1 }], ['id', 's']);
  t.root.append(el);
  t.push('s1', [{ id: 'a', s: 1, t: 1 }]);
  t.push('s1', [{ id: 'a', s: 2, t: 1 }]);
  assert.equal(has(cellEl(el, 'a', 's'), 'cue-field'), true);
  assert.equal(has(cellEl(el, 'a', 'id'), 'cue-field'), false);
  assert.equal(has(rowEl(el, 'a'), 'cue-field'), false);
  t.clock.advance(5000);
  t.push('s1', [{ id: 'a', s: 2, t: 2 }]); // `t` has no cell: the row
  assert.equal(has(rowEl(el, 'a'), 'cue-field'), true);
  assert.equal(has(cellEl(el, 'a', 's'), 'cue-field'), false);
});

test('pulse: the card and each changed row', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'added', highlight: { style: 'pulse', for: '2m' } } } });
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.equal(has(el, 'cue-pulse'), true);
  assert.equal(has(rowEl(el, 'b'), 'cue-pulse'), true);
  assert.equal(has(rowEl(el, 'c'), 'cue-pulse'), true);
  assert.equal(has(rowEl(el, 'a'), 'cue-pulse'), false);
  t.clock.advance(120000);
  assert.equal(has(el, 'cue-pulse'), false);
  assert.equal(has(rowEl(el, 'b'), 'cue-pulse'), false);
});

test('pulse on the card stays while another row\'s pulse is still running', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'added', highlight: { style: 'pulse', for: '10s' } } } });
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  t.clock.advance(5000);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.clock.advance(5000); // b's expires; c's has 5 s left
  assert.equal(has(rowEl(el, 'b'), 'cue-pulse'), false);
  assert.equal(has(el, 'cue-pulse'), true);
  t.clock.advance(5000);
  assert.equal(has(el, 'cue-pulse'), false);
});

test('a row-less value highlights the whole card', () => {
  const t = setup({ card: { id: 'n', source: 'num', view: 'bignum', cues: { highlight: { style: 'tint', for: '3s' } } }, visible: ['n'] });
  const el = cardEl('n');
  t.root.append(el);
  t.push('num', 5);
  t.push('num', 6);
  assert.equal(has(el, 'cue-tint'), true);
  assert.equal(el.style['--cue-fade'], '3000ms');
  t.clock.advance(3000);
  assert.equal(has(el, 'cue-tint'), false);
});

test('only the card in root is touched, never a same-id element elsewhere', () => {
  const t = setup();
  const peek = document.createElement('main');
  const other = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  peek.append(other);
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.equal(has(rowEl(el, 'b'), 'cue-tint'), true);
  assert.equal(has(rowEl(other, 'b'), 'cue-tint'), false);
});

test('row keys with quotes and brackets match exactly', () => {
  const t = setup();
  const key = 'we"ird] key\\';
  const el = cardEl('c1', [{ id: 'a' }, { id: key }, { id: 'we' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: key }]);
  assert.equal(has(rowEl(el, key), 'cue-tint'), true);
  assert.equal(has(rowEl(el, 'we'), 'cue-tint'), false);
});

test('clearBadges removes that card\'s badges for good', () => {
  const t = setup({
    cards: {
      c1: { ...CARD, cues: { on: 'added', highlight: { style: 'badge', for: '1h' } } },
      c2: { ...CARD, id: 'c2', cues: { on: 'added', highlight: { style: 'badge', for: '1h' } } },
    },
    visible: ['c1', 'c2'],
  });
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
  const el2 = cardEl('c2', [{ id: 'a' }, { id: 'b' }]);
  t.root.append(el, el2);
  t.push('s1', [{ id: 'a' }]);
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  t.frames.run();
  assert.equal(has(rowEl(el, 'b'), 'cue-badge'), true);
  assert.equal(has(rowEl(el, 'b'), 'cue-fading'), false, 'badges do not fade');
  t.cues.clearBadges('c1');
  assert.equal(has(rowEl(el, 'b'), 'cue-badge'), false);
  assert.equal(has(rowEl(el2, 'b'), 'cue-badge'), true);
  fillRows(el, [{ id: 'a' }, { id: 'b' }]);
  t.cues.onRendered();
  assert.equal(has(rowEl(el, 'b'), 'cue-badge'), false, 'not re-applied after clearing');
});

test('a second cue on the same row restarts it with the new duration', () => {
  const t = setup({ card: { ...CARD, cues: { on: 'any', highlight: { style: 'tint', for: '10s' } } } });
  const el = cardEl('c1', [{ id: 'a', s: 1 }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a', s: 1 }]);
  t.push('s1', [{ id: 'a', s: 2 }]);
  t.frames.run();
  t.clock.advance(6000);
  t.push('s1', [{ id: 'a', s: 3 }]);
  const a = rowEl(el, 'a');
  assert.equal(has(a, 'cue-fading'), false, 'restarted: the wash comes back');
  assert.equal(a.style['--cue-fade'], '10000ms');
  t.clock.advance(6000); // the first timer would have ended it here
  assert.equal(has(a, 'cue-tint'), true);
  t.clock.advance(4000);
  assert.equal(has(a, 'cue-tint'), false);
});

test('snapshot clears baselines: the next value diffs against the snapshot value', () => {
  const t = setup();
  const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }, { id: 'z' }]);
  t.root.append(el);
  t.push('s1', [{ id: 'a' }]);
  t.cues.onSnapshot(); // reconnect: the snapshot already has b
  t.store.set('values', { s1: { value: [{ id: 'a' }, { id: 'b' }], state: 'ok' } });
  t.push('s1', [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(t.sounds, []);
  t.push('s1', [{ id: 'a' }, { id: 'b' }, { id: 'z' }]);
  assert.deepEqual(t.toasts, ['new z']);
});

test('a bug inside the manager never throws into the caller', () => {
  const t = setup();
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a);
  try {
    const bad = createCues({
      store: { get: () => { throw new Error('boom'); } },
      player: {}, root: t.root, now: () => 0, setTimeout: () => 0, requestFrame: () => 0,
      toast: () => {}, visibleCardIds: () => [],
    });
    bad.onValue('s1', undefined, { value: 1 });
    bad.onValue('s1', undefined, { value: 2 });
    bad.onRendered();
    bad.onSnapshot();
    bad.clearBadges('c1');
  } finally {
    console.error = orig;
  }
  assert.equal(errors.length, 1, 'logged once');
});

test('badge: an expanded detail row (tr.row-detail, same key) gets no dot of its own', () => {
  for (const [style, detailGets] of [['badge', false], ['tint', true]]) {
    const t = setup({ card: { ...CARD, cues: { on: 'added', highlight: { style, for: '1m' } } } });
    const el = cardEl('c1', [{ id: 'a' }, { id: 'b' }]);
    const detail = document.createElement('tr');
    detail.className = 'row-detail';
    detail.setAttribute('data-key', 'b');
    el.querySelector('table').append(detail);
    t.root.append(el);
    t.push('s1', [{ id: 'a' }]);
    t.push('s1', [{ id: 'a' }, { id: 'b' }]);
    const main = rowEl(el, 'b');
    assert.equal(has(main, `cue-${style}`), true);
    assert.equal(has(detail, `cue-${style}`), detailGets, style);
  }
});
