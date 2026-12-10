import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../app/ui/js/store.js';
import { createActions, uiPath } from '../../app/ui/js/actions.js';

function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => { const id = next++; pending.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...pending]) if (t.at <= now) { pending.delete(id); t.fn(); }
    },
  };
}

class ApiError extends Error {
  constructor(m, status) { super(m); this.status = status; }
}

function setup({ fail = null, status = 400, answer } = {}) {
  const timers = fakeTimers();
  const store = createStore({ setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const api = {
    result: undefined,
    async send(method, path, body) {
      calls.push({ method, path, body });
      if (fail) {
        await gate;
        throw new ApiError(fail, status);
      }
      return this.result === undefined ? { ok: true } : { ok: true, result: this.result };
    },
  };
  const toasts = [];
  const menus = [];
  const menu = { open: false };
  const opened = [];
  const pages = [];
  const page = { open: false };
  const hist = [];
  const asked = [];
  const win = {
    open: (u) => opened.push(u),
    location: { href: 'http://dw.test/', reload() { hist.push('reload'); } },
    history: {
      state: null,
      pushState(s) { this.state = s; hist.push(['push', s]); },
      replaceState(s) { this.state = s; hist.push(['replace', s]); },
      back() { this.state = null; hist.push('back'); },
    },
  };
  const actions = createActions({
    store,
    api,
    chrome: {
      toast: (t) => toasts.push(t),
      openMenu: (k, ctx) => menus.push([k, ctx]),
      closeMenu: () => { const was = menu.open; menu.open = false; return was; },
      openPage: (u) => { pages.push(u); page.open = true; },
      closePage: () => { const was = page.open; page.open = false; return was; },
      ask: async (spec) => { asked.push(spec); return typeof answer === 'function' ? answer(spec) : answer; },
    },
    win,
  });
  return { store, actions, api, calls, toasts, menus, menu, opened, pages, page, hist, win, timers, release, asked };
}

const TODO = [
  { id: '0', text: 'milk', done: false, line: 0 },
  { id: '2', text: 'eggs', done: true, line: 2 },
];

function withTodo(s) {
  s.store.set('config', {
    settings: {},
    sources: { todo: { id: 'todo', kind: 'file', actions: { toggle: { builtin: 'checklist.toggle' } } } },
    cards: { todo: { id: 'todo', source: 'todo', view: 'list' } },
    dashboards: { main: { id: 'main', cards: [] }, photos: { id: 'photos', cards: [] }, work: { id: 'work', cards: [] } },
  });
  s.store.set('values', { todo: { value: TODO, state: 'ok' } });
  s.store.set('screen', { dashboard: 'main' });
}

test('source action POSTs rendered args and the item; checklist.toggle ticks optimistically', async () => {
  const s = setup();
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[0] });
  const p = s.actions.run({ action: 'toggle', args: { id: '{{item.id}}', text: '{{item.text}}' } }, ctx);
  assert.equal(s.store.get('values.todo.value')[0].done, true, 'optimistic tick');
  await p;
  assert.deepEqual(s.calls, [{
    method: 'POST',
    path: '/api/sources/todo/actions/toggle',
    body: { args: { id: '0', text: 'milk' }, item: TODO[0] },
  }]);
  assert.equal(s.store.get('values.todo.value')[0].done, true);
});

test('a failed toggle rolls back and toasts the server error', async () => {
  const s = setup({ fail: 'checklist changed, refresh' });
  withTodo(s);
  const before = structuredClone(s.store.get('values.todo'));
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[1] });
  const p = s.actions.run({ action: 'toggle', args: { id: '{{item.id}}', text: '{{item.text}}' } }, ctx);
  assert.equal(s.store.get('values.todo.value')[1].done, false);
  s.release();
  await p;
  assert.deepEqual(s.store.get('values.todo'), before, 'rolled back to the previous entry');
  assert.deepEqual(s.toasts, ['checklist changed, refresh']);
});

test('a 401 (PIN set, no session) toasts a login hint instead of the raw error', async () => {
  const s = setup({ fail: 'authentication required', status: 401 });
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[0] });
  const p = s.actions.run({ action: 'toggle', args: { id: '{{item.id}}' } }, ctx);
  s.release();
  await p;
  assert.deepEqual(s.toasts, ['login required — open /settings']);
});

test('rollback does not clobber a newer server value', async () => {
  const s = setup({ fail: 'nope' });
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[0] });
  const p = s.actions.run({ action: 'toggle', args: { id: '0', text: 'milk' } }, ctx);
  const fresh = { value: [], state: 'ok' };
  s.store.set('values.todo', fresh);
  s.release();
  await p;
  assert.deepEqual(s.store.get('values.todo'), { value: [], state: 'ok' });
});

test('focus / unfocus drive ui.focus and history', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('focus', s.store.cardContext({ id: 'todo', source: 'todo' }));
  assert.equal(s.store.get('ui.focus'), 'todo');
  assert.deepEqual(s.win.history.state, { focus: 'todo' });
  await s.actions.run('unfocus', s.store.context());
  assert.equal(s.store.get('ui.focus'), null);
  assert.ok(s.hist.includes('back'));
  // Back button: popstate already popped the entry, so no second back().
  await s.actions.run('focus', s.store.cardContext({ id: 'todo' }));
  s.win.history.state = null;
  const n = s.hist.length;
  await s.actions.run('unfocus', s.store.context(), { fromHistory: true });
  assert.equal(s.store.get('ui.focus'), null);
  assert.equal(s.hist.length, n);
});

test('focus does nothing for a card with focus: false (other modes focus)', async () => {
  const s = setup();
  s.store.set('config.cards', { clock: { id: 'clock', view: 'clock', focus: false } });
  await s.actions.run('focus', s.store.cardContext({ id: 'clock' }));
  assert.equal(s.store.get('ui.focus'), undefined);
  assert.equal(s.win.history.state, null);
  for (const mode of ['magnify', 'expand']) {
    s.store.set('config.cards', { clock: { id: 'clock', view: 'clock', focus: mode } });
    await s.actions.run('focus', s.store.cardContext({ id: 'clock' }));
    assert.equal(s.store.get('ui.focus'), 'clock', mode);
    await s.actions.run('unfocus', s.store.context());
  }
});

test('unfocus overrides a server-side focus locally (no API call)', async () => {
  const s = setup();
  withTodo(s);
  s.store.set('screen.focus', 'todo');
  await s.actions.run('unfocus', s.store.context());
  assert.equal(s.store.get('ui.focus'), null);
  assert.deepEqual(s.calls, []);
});

test('dashboard next / prev / id / auto', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run({ dashboard: 'next' }, s.store.context());
  assert.deepEqual(s.calls.pop(), { method: 'POST', path: '/api/screen', body: { dashboard: 'photos' } });
  assert.equal(s.store.get('screen.dashboard'), 'photos', 'optimistic');
  s.store.set('screen.dashboard', 'main');
  await s.actions.run({ dashboard: 'prev' }, s.store.context());
  assert.equal(s.calls.pop().body.dashboard, 'work', 'wraps around');
  await s.actions.run({ dashboard: 'auto' }, s.store.context());
  assert.equal(s.calls.pop().body.dashboard, 'auto');
});

test('set with `for` writes ui state and reverts; toggle flips', async () => {
  const s = setup();
  await s.actions.run({ set: { 'ui.menu.revealed': true, mode: 'x' }, for: '5s' }, s.store.context());
  assert.equal(s.store.get('ui.menu.revealed'), true);
  assert.equal(s.store.get('ui.mode'), 'x', 'keys are always under ui.');
  s.timers.advance(5000);
  assert.equal(s.store.get('ui.menu.revealed'), undefined);
  await s.actions.run({ toggle: 'ui.night' }, s.store.context());
  assert.equal(s.store.get('ui.night'), true);
  await s.actions.run({ toggle: 'night' }, s.store.context());
  assert.equal(s.store.get('ui.night'), false);
});

test('js runs only when trusted (settings), with the app helper', async () => {
  const s = setup();
  await s.actions.run({ js: 'app.set("ui.hit", ctx.n)' }, { n: 7 });
  assert.equal(s.store.get('ui.hit'), undefined);
  assert.equal(s.toasts.length, 1);
  await s.actions.run({ js: 'app.set("ui.hit", ctx.n)' }, { n: 7 }, { trusted: true });
  assert.equal(s.store.get('ui.hit'), 7);
});

test('arrays run in order; toast, menu, open, refresh, dismiss-show', async () => {
  const s = setup();
  withTodo(s);
  s.store.set('screen.show', { id: 's1', view: 'text', data: 'hi' });
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: { url: 'https://x.test/a' } });
  await s.actions.run([
    { toast: 'hello {{card.id}}' },
    { menu: 'card' },
    { open: '{{item.url}}' },
    { open: 'javascript:alert(1)' },
    'refresh',
    'dismiss-show',
  ], ctx);
  assert.deepEqual(s.toasts.slice(0, 1), ['hello todo']);
  assert.equal(s.menus[0][0], 'card');
  assert.deepEqual(s.pages, ['https://x.test/a']);
  assert.ok(s.toasts.some((t) => /not allowed/.test(t)));
  assert.deepEqual(s.calls.map((c) => `${c.method} ${c.path}`), [
    'POST /api/sources/todo/refresh',
    'DELETE /api/show?id=s1',
  ]);
  assert.equal(s.store.get('screen.show'), null);
});

test('reportTap posts a card.tap client event', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.reportTap('todo', TODO[0]);
  assert.deepEqual(s.calls, [{
    method: 'POST', path: '/api/client/event',
    body: { type: 'card.tap', card: 'todo', dashboard: 'main', item: TODO[0] },
  }]);
});

test('open: http(s) only; same origin in this window, others in the page overlay', async () => {
  const s = setup();
  for (const u of ['/settings', 'http://dw.test/albums']) await s.actions.run({ open: u }, {});
  assert.equal(s.win.location.href, 'http://dw.test/albums');
  await s.actions.run({ open: '//evil.test/x' }, {});
  await s.actions.run({ open: 'https://x.test/' }, {});
  assert.deepEqual(s.pages, ['http://evil.test/x', 'https://x.test/']);
  for (const u of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', ' javascript:x']) {
    await s.actions.run({ open: u }, {});
  }
  assert.equal(s.pages.length, 2);
  assert.equal(s.opened.length, 0, 'never window.open (Fully drops it)');
  assert.equal(s.toasts.filter((t) => /not allowed/.test(t)).length, 4);
  assert.equal(s.win.location.href, 'http://dw.test/albums');
  assert.deepEqual(s.calls, []);
});

test('open on a node: {in} or settings.links.openIn POSTs /api/open and toasts', async () => {
  const s = setup();
  await s.actions.run({ open: 'https://x.test/a', in: 'libre' }, {});
  s.store.set('config', { settings: { links: { openIn: 'libre' } } });
  await s.actions.open('https://x.test/b'); // the gestures' <a href> path
  assert.deepEqual(s.calls, [
    { method: 'POST', path: '/api/open', body: { url: 'https://x.test/a', node: 'libre' } },
    { method: 'POST', path: '/api/open', body: { url: 'https://x.test/b', node: 'libre' } },
  ]);
  assert.deepEqual(s.toasts, ['Sent to libre', 'Sent to libre']);
  assert.deepEqual(s.pages, []);
  // same-origin pages still open here; {in: "local"} overrides the setting
  await s.actions.run({ open: '/settings' }, {});
  assert.equal(s.win.location.href, 'http://dw.test/settings');
  await s.actions.run({ open: 'https://x.test/c', in: 'local' }, {});
  assert.deepEqual(s.pages, ['https://x.test/c']);
  assert.equal(s.calls.length, 2);
});

test('open: a non-http(s) URL is refused before any node is asked', async () => {
  const s = setup();
  await s.actions.run({ open: 'javascript:alert(1)', in: 'libre' }, {});
  assert.deepEqual(s.calls, []);
  assert.ok(/URL not allowed/.test(s.toasts[0]));
});

test('back(): an open page overlay closes first', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('focus', s.store.cardContext({ id: 'todo', source: 'todo' }));
  s.page.open = true;
  s.menu.open = true;
  s.actions.back();
  assert.equal(s.page.open, false);
  assert.equal(s.menu.open, true, 'the page went first');
  assert.equal(s.store.get('ui.focus'), 'todo');
});

test('switching dashboards while focused pops the focus history entry', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('focus', s.store.cardContext({ id: 'todo', source: 'todo' }));
  await s.actions.run({ dashboard: 'work' }, s.store.context());
  assert.equal(s.store.get('ui.focus'), null);
  assert.equal(s.hist[s.hist.length - 1], 'back');
  assert.equal(s.win.history.state, null);
});

test('back(): chrome handles it first (a menu entry), else Back unfocuses', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('focus', s.store.cardContext({ id: 'todo', source: 'todo' }));
  s.menu.open = true; // chrome owns its own history entry: the pop just closes it
  const n = s.hist.length;
  s.actions.back();
  assert.equal(s.menu.open, false);
  assert.equal(s.store.get('ui.focus'), 'todo', 'still focused');
  assert.equal(s.hist.length, n, 'no history change: the focus entry is still underneath');
  s.win.history.state = null;
  s.actions.back();
  assert.equal(s.store.get('ui.focus'), null);
});

test('{theme: id} applies a theme through PATCH /api/config/settings', async () => {
  const s = setup();
  s.store.set('config.themes', { daylight: { id: 'daylight', vars: {} } });
  await s.actions.run({ theme: 'daylight' }, s.store.context());
  assert.deepEqual(s.calls, [{ method: 'PATCH', path: '/api/config/settings', body: { theme: 'daylight' } }]);
  await s.actions.run({ theme: '' }, s.store.context());
  await s.actions.run({ theme: 'nope' }, s.store.context());
  assert.equal(s.calls.length, 1, 'empty and unknown ids are not written');
  assert.ok(s.toasts.some((t) => /unknown theme: nope/.test(t)));
});

test('uiPath rejects prototype segments', () => {
  assert.equal(uiPath('menu.revealed'), 'ui.menu.revealed');
  assert.equal(uiPath('ui.x'), 'ui.x');
  for (const k of ['__proto__.polluted', 'ui.__proto__.x', 'a.constructor.prototype', 'prototype', 'a..b', '']) {
    assert.throws(() => uiPath(k), /bad ui key/, k);
  }
});

test('set / toggle / js cannot pollute prototypes or fake trust', async () => {
  const s = setup();
  await s.actions.run({ set: { '__proto__.polluted': 1 } }, {});
  await s.actions.run({ set: JSON.parse('{"__proto__": {"polluted": 1}}') }, {});
  await s.actions.run({ toggle: 'constructor.prototype.polluted' }, {});
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  // Keys inherited through a prototype are not actions.
  await s.actions.run(Object.create({ menu: 'global' }), {});
  assert.equal(s.menus.length, 0);
  // trust must be an own `trusted: true`, not inherited or truthy.
  await s.actions.run({ js: 'app.set("ui.hit", 1)' }, {}, Object.create({ trusted: true }));
  await s.actions.run({ js: 'app.set("ui.hit", 1)' }, {}, { trusted: 'yes' });
  assert.equal(s.store.get('ui.hit'), undefined);
});

test('store get/set refuse prototype paths', () => {
  const store = createStore();
  assert.throws(() => store.set('__proto__.polluted', 1), /forbidden/);
  assert.throws(() => store.set('ui.constructor.prototype.polluted', 1), /forbidden/);
  assert.throws(() => store.set('ui.prototype', 1, { for: '1s' }), /forbidden/);
  assert.equal({}.polluted, undefined);
  assert.equal(store.get('ui.__proto__'), undefined);
  assert.equal(store.get('config.constructor'), undefined);
});

test('hide-until-tomorrow hides the context card until midnight; unfocuses first when focused', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('hide-until-tomorrow', s.store.cardContext({ id: 'todo', source: 'todo' }));
  assert.equal(s.store.get('ui.hidden.todo'), true);
  assert.equal(s.hist.includes('back'), false, 'not focused: no unfocus');
  // Reverts at the next local midnight (a full day at most).
  s.timers.advance(24 * 3600000 + 1000);
  assert.equal(s.store.get('ui.hidden.todo'), undefined);

  await s.actions.run('focus', s.store.cardContext({ id: 'todo', source: 'todo' }));
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' });
  assert.equal(ctx.card.focused, true);
  await s.actions.run('hide-until-tomorrow', ctx);
  assert.equal(s.store.get('ui.focus'), null, 'unfocused');
  assert.ok(s.hist.includes('back'), 'focus history entry popped');
  assert.equal(s.store.get('ui.hidden.todo'), true);

  // No card in the context: a no-op (no toast, nothing set).
  const before = s.toasts.length;
  await s.actions.run('hide-until-tomorrow', s.store.context());
  assert.equal(s.toasts.length, before);
});

test('run returns a source action\'s result (the response body\'s `result`)', async () => {
  const s = setup();
  withTodo(s);
  s.api.result = [{ id: 'a' }, { id: 'b' }];
  const out = await s.actions.run({ action: 'list' }, s.store.cardContext({ id: 'todo', source: 'todo' }));
  assert.deepEqual(out, [{ id: 'a' }, { id: 'b' }]);
  // A failure toasts and returns undefined.
  const f = setup({ fail: 'nope' });
  withTodo(f);
  const p = f.actions.run({ action: 'list' }, f.store.cardContext({ id: 'todo', source: 'todo' }));
  f.release();
  assert.equal(await p, undefined);
  assert.deepEqual(f.toasts, ['nope']);
});

test('expand toggles the row key in ui.expanded.<card>: one open row unless items.expandMany', async () => {
  const s = setup();
  withTodo(s);
  const ctx = (item, extra = {}) => s.store.cardContext({ id: 'todo', source: 'todo' }, { item, ...extra });
  await s.actions.run('expand', ctx(TODO[0]));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['0'], 'keyed by item.id');
  await s.actions.run('expand', ctx(TODO[1]));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['2'], 'single: the other one closed');
  await s.actions.run('expand', ctx(TODO[1]));
  assert.deepEqual(s.store.get('ui.expanded.todo'), [], 'tapping again collapses');

  // The row's data-key (ctx.itemKey, from gestures) wins: object rows without id/key
  // are keyed by their index, which the data element itself doesn't carry.
  await s.actions.run('expand', ctx({ title: 'no id' }, { itemKey: '5' }));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['5']);
  // Without itemKey: id, key, else item.index (string rows from itemFromElement).
  await s.actions.run('expand', ctx({ key: 'OPS-1' }));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['OPS-1']);
  await s.actions.run('expand', ctx({ text: 'plain', index: 3 }));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['3']);

  s.store.set('config.cards.todo.items', { expandMany: true });
  await s.actions.run('expand', ctx(TODO[0]));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['3', '0'], 'expandMany keeps both');
  assert.deepEqual(s.toasts, []);
});

test('expand reads items.expandMany from the effective card (the focused overlay)', async () => {
  const s = setup();
  withTodo(s);
  s.store.set('config.cards.todo.focused', { items: { expandMany: true } });
  const ctx = (item, focused) => s.store.cardContext({ id: 'todo', source: 'todo' }, { item, card: { id: 'todo', focused } });
  await s.actions.run('expand', ctx(TODO[0], false));
  await s.actions.run('expand', ctx(TODO[1], false));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['2'], 'unfocused: one at a time');
  await s.actions.run('expand', ctx(TODO[0], true));
  assert.deepEqual(s.store.get('ui.expanded.todo'), ['2', '0'], 'focused: the overlay allows many');
});

test('expand is a no-op without an item, a usable key or a card', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('expand', s.store.cardContext({ id: 'todo', source: 'todo' }));
  await s.actions.run('expand', s.store.cardContext({ id: 'todo', source: 'todo' }, { item: { title: 'x' } }));
  await s.actions.run('expand', s.store.context({ item: TODO[0] }));
  assert.equal(s.store.get('ui.expanded'), undefined);
  assert.deepEqual(s.toasts, []);
});

test('unfocus collapses the focused card\'s expanded rows (only that card\'s)', async () => {
  const s = setup();
  withTodo(s);
  await s.actions.run('focus', s.store.cardContext({ id: 'todo', source: 'todo' }));
  await s.actions.run('expand', s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[0] }));
  s.store.set('ui.expanded.other', ['x']);
  await s.actions.run('unfocus', s.store.context());
  assert.equal(s.store.get('ui.expanded.todo') ?? null, null);
  assert.deepEqual(s.store.get('ui.expanded.other'), ['x']);
  // A server-side focus counts too.
  s.store.set('ui.expanded.todo', ['2']);
  s.store.set('screen.focus', 'todo');
  await s.actions.run('unfocus', s.store.context());
  assert.equal(s.store.get('ui.expanded.todo') ?? null, null);
});

test('run(..., {throwErrors: true}) rethrows a source action failure instead of toasting', async () => {
  const s = setup({ fail: 'jira: HTTP 403', status: 502 });
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' });
  const p = s.actions.run({ action: 'list' }, ctx, { throwErrors: true });
  s.release();
  await assert.rejects(p, /jira: HTTP 403/);
  assert.deepEqual(s.toasts, []);
  // No source: also thrown, not toasted.
  await assert.rejects(s.actions.run({ action: 'list' }, {}, { throwErrors: true }), /card has no source/);
  assert.deepEqual(s.toasts, []);
  // Success still resolves to the result.
  const ok = setup();
  withTodo(ok);
  ok.api.result = [1];
  assert.deepEqual(await ok.actions.run({ action: 'list' }, ctx, { throwErrors: true }), [1]);
});

test('a source action\'s toast is shown (rendered) only when it succeeds', async () => {
  const s = setup();
  withTodo(s);
  const ctx = { ...s.store.cardContext({ id: 'todo', source: 'todo' }, { item: { key: 'OPS-1' } }), entry: { name: 'Done' } };
  const a = { action: 'transition', args: { key: '{{item.key}}' }, toast: '{{item.key}} → {{entry.name}}' };
  await s.actions.run(a, ctx);
  assert.deepEqual(s.toasts, ['OPS-1 → Done']);
  assert.deepEqual(s.calls[0].body.args, { key: 'OPS-1' });
  const f = setup({ fail: 'nope' });
  withTodo(f);
  const p = f.actions.run(a, ctx);
  f.release();
  await p;
  assert.deepEqual(f.toasts, ['nope'], 'no success toast on failure');
});

test('open on a node: a failed send toasts and falls back to the local viewer', async () => {
  const s = setup({ fail: 'node libre unreachable: refused', status: 502 });
  const p = s.actions.run({ open: 'https://x.test/', in: 'libre' }, {});
  s.release();
  assert.equal(await p, false);
  assert.deepEqual(s.toasts, ['open on libre failed: node libre unreachable: refused']);
  assert.deepEqual(s.pages, ['https://x.test/']);
});

test('open on a node with {fallback: false} (the viewer\'s Send to) only toasts', async () => {
  const s = setup({ fail: 'refused', status: 502 });
  const p = s.actions.run({ open: 'https://x.test/', in: 'libre' }, {}, { fallback: false });
  s.release();
  assert.equal(await p, false);
  assert.deepEqual(s.toasts, ['open on libre failed: refused']);
  assert.deepEqual(s.pages, []);
  const ok = setup();
  assert.equal(await ok.actions.run({ open: 'https://x.test/', in: 'libre' }, {}, { fallback: false }), true);
});

test('open: a non-string links.openIn means local', async () => {
  for (const openIn of [5, true, { node: 'libre' }, ['libre']]) {
    const s = setup();
    s.store.set('config', { settings: { links: { openIn } } });
    await s.actions.open('https://x.test/a');
    assert.deepEqual(s.calls, [], JSON.stringify(openIn));
    assert.deepEqual(s.pages, ['https://x.test/a']);
  }
});

test('{"edit": "card"} enters edit mode; a long-press still held hands its pointer over (a drag moves the card)', async () => {
  const entered = [];
  const store = createStore();
  const actions = createActions({
    store,
    api: { send: async () => ({ ok: true }) },
    chrome: { toast: () => {}, openMenu: () => {}, closeMenu: () => false, openPage: () => {}, closePage: () => false },
    edit: { enter: (...a) => entered.push(a), exit: () => {}, active: () => null },
    win: {},
  });
  const card = { id: 'a' };
  await actions.run({ edit: 'card' }, { card, gesture: { type: 'longpress', pointerId: 4, x: 10, y: 20, held: true } });
  await actions.run({ edit: 'card' }, { card, gesture: { type: 'longpress', pointerId: 5, x: 10, y: 20, held: false } });
  await actions.run({ edit: 'card' }, { card, gesture: { type: 'tap', pointerId: 6, x: 1, y: 2 } });
  await actions.run({ edit: 'card' }, { card });
  // The finger drifted during the hold: the handoff starts from where it is now (cx, cy).
  await actions.run({ edit: 'card' }, { card, gesture: { type: 'longpress', pointerId: 7, x: 10, y: 20, cx: 17, cy: 24, held: true } });
  // {"edit": "layout"} (the drawer): the dashboard, no card selected, even with no card in ctx.
  await actions.run({ edit: 'layout' }, {});
  assert.deepEqual(entered.pop(), [null]);
  assert.deepEqual(entered, [
    ['a', { pointerId: 4, x: 10, y: 20 }],
    ['a', undefined],
    ['a', undefined],
    ['a', undefined],
    ['a', { pointerId: 7, x: 17, y: 24 }],
  ]);
});

test('run(..., {failFast: true}): a failed source action toasts once, skips the rest of the list and rejects', async () => {
  const s = setup({ fail: 'm365 mark-read: HTTP 403', status: 502 });
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: { id: 'c1', kind: 'group' } });
  const list = [{ action: 'mark-read', args: { id: '{{item.id}}', kind: '{{item.kind}}' } }, 'refresh'];
  const p = s.actions.run(list, ctx, { failFast: true });
  s.release();
  await assert.rejects(p, /HTTP 403/);
  assert.deepEqual(s.toasts, ['m365 mark-read: HTTP 403'], 'the usual failure toast, once');
  assert.deepEqual(s.calls.map((c) => c.path), ['/api/sources/todo/actions/mark-read'], 'refresh skipped');
  assert.deepEqual(s.calls[0].body.args, { id: 'c1', kind: 'group' });
  // No source: toasted and rejected too.
  await assert.rejects(s.actions.run({ action: 'x' }, {}, { failFast: true }), /card has no source/);
  assert.equal(s.toasts.length, 2);
  // Without failFast nothing changes: toast, go on, resolve.
  const t = setup({ fail: 'nope' });
  withTodo(t);
  const q = t.actions.run(list, ctx);
  t.release();
  await q;
  assert.deepEqual(t.calls.map((c) => c.path), ['/api/sources/todo/actions/mark-read', '/api/sources/todo/refresh']);
  // Success resolves.
  const ok = setup();
  withTodo(ok);
  await ok.actions.run(list, ctx, { failFast: true });
  assert.equal(ok.calls.length, 2);
  assert.deepEqual(ok.toasts, []);
});

// ------------------------------------------------------------------ input

test('{input, then}: asks for text, then runs `then` with {{input}} (plan 2026-12-09-todo, Q9)', async () => {
  const s = setup({ answer: 'milk' });
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[0] });
  await s.actions.run({ input: 'Add to {{item.text}}', then: { action: 'add', args: { text: '{{input}}', parent: '{{item.id}}' } } }, ctx);
  assert.deepEqual(s.asked, [{ label: 'Add to milk', placeholder: '', value: '' }]);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].path, '/api/sources/todo/actions/add');
  assert.deepEqual(s.calls[0].body.args, { text: 'milk', parent: '0' });
});

test('{input: {label, placeholder, value}}: each is a template; the text is trimmed', async () => {
  const s = setup({ answer: '  bread  ' });
  withTodo(s);
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, { item: TODO[0] });
  await s.actions.run({ input: { label: 'Rename', placeholder: 'was {{item.text}}', value: '{{item.text}}' }, then: { toast: 'got {{input}}' } }, ctx);
  assert.deepEqual(s.asked, [{ label: 'Rename', placeholder: 'was milk', value: 'milk' }]);
  assert.deepEqual(s.toasts, ['got bread']);
});

test('{input}: Cancel (null) or empty text runs nothing', async () => {
  for (const answer of [null, '', '   ', undefined]) {
    const s = setup({ answer });
    withTodo(s);
    const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, {});
    await s.actions.run({ input: 'Add', then: { action: 'add', args: { text: '{{input}}' } } }, ctx);
    assert.equal(s.asked.length, 1);
    assert.deepEqual(s.calls, [], `nothing posted for ${JSON.stringify(answer)}`);
    assert.deepEqual(s.toasts, []);
  }
});

test('{input}: a failing `then` with failFast toasts once and rejects', async () => {
  const s = setup({ answer: 'x', fail: 'nope' });
  withTodo(s);
  s.release();
  const ctx = s.store.cardContext({ id: 'todo', source: 'todo' }, {});
  await assert.rejects(s.actions.run({ input: 'Add', then: { action: 'add', args: { text: '{{input}}' } } }, ctx, { failFast: true }));
  assert.deepEqual(s.toasts, ['nope']);
});

// ------------------------------------------------------------------ todo sources: optimistic toggle

const TODO_ITEMS = [
  { id: 'a1', key: 'k88:text/a1', provider: 'k88:text', text: 'milk', done: false },
  { id: 'a1', key: 'libre:text/a1', provider: 'libre:text', text: 'same id, other provider', done: false },
  { id: 'b2', key: 'k88:text/b2', provider: 'k88:text', text: 'eggs', done: true },
];

function withTodoSource(s) {
  s.store.set('config', {
    settings: {},
    sources: { tl: { id: 'tl', kind: 'todo', from: ['k88:text', 'libre:text'], addTo: 'k88:text' } },
    cards: { tl: { id: 'tl', source: 'tl', view: 'todo' } },
    dashboards: { main: { id: 'main', cards: [] } },
  });
  s.store.set('values', { tl: { value: { items: TODO_ITEMS, open: 2, done: 1, total: 3 }, state: 'ok' } });
  s.store.set('screen', { dashboard: 'main' });
}

test('todo source: toggle flips only the tapped row ({items}, by provider + id) at once', async () => {
  const s = setup();
  withTodoSource(s);
  const ctx = s.store.cardContext({ id: 'tl', source: 'tl' }, { item: TODO_ITEMS[1] });
  const p = s.actions.run({ action: 'toggle', args: { provider: '{{item.provider}}', id: '{{item.id}}' } }, ctx);
  const items = s.store.get('values.tl.value.items');
  assert.deepEqual(items.map((i) => i.done), [false, true, true], 'only libre:text/a1 flipped');
  assert.equal(s.store.get('values.tl.value.total'), 3, 'the rest of the value is kept');
  await p;
  assert.deepEqual(s.calls[0].body.args, { provider: 'libre:text', id: 'a1' });
  assert.deepEqual(s.store.get('values.tl.value.items').map((i) => i.done), [false, true, true]);
});

test('todo source: toggle by key works too; a failed toggle rolls back', async () => {
  const s = setup({ fail: 'item not found (the list changed); refreshing' });
  withTodoSource(s);
  const ctx = s.store.cardContext({ id: 'tl', source: 'tl' }, { item: TODO_ITEMS[2] });
  const p = s.actions.run({ action: 'toggle', args: { key: 'k88:text/b2' } }, ctx);
  assert.deepEqual(s.store.get('values.tl.value.items').map((i) => i.done), [false, false, false]);
  s.release();
  await p;
  assert.deepEqual(s.store.get('values.tl.value.items').map((i) => i.done), [false, false, true], 'rolled back');
  assert.deepEqual(s.toasts, ['item not found (the list changed); refreshing']);
});

test('todo source: add and remove are not optimistic; an unknown row changes nothing', async () => {
  const s = setup();
  withTodoSource(s);
  const before = s.store.get('values.tl');
  const ctx = s.store.cardContext({ id: 'tl', source: 'tl' }, {});
  await s.actions.run({ action: 'remove', args: { provider: 'k88:text', id: 'a1' } }, ctx);
  await s.actions.run({ action: 'toggle', args: { provider: 'k88:text', id: 'zz' } }, ctx);
  await s.actions.run({ action: 'toggle', args: { id: 'a1' } }, ctx); // no provider: ambiguous
  assert.equal(s.store.get('values.tl'), before);
  assert.equal(s.calls.length, 3);
});
