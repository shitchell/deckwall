import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

installFakeDOM(); // settings.js checks document.body at import; body has no data-page, so no boot
const { resetServerUrl } = await import('../../app/ui/js/settings.js');

test('resetServerUrl clears a saved serverUrl without touching other keys', () => {
  const store = new Map([['serverUrl', 'http://bad:1'], ['other', 'x']]);
  const storage = { removeItem: (k) => store.delete(k), getItem: (k) => store.get(k) ?? null };
  const r = resetServerUrl(storage);
  assert.equal(r.ok, true);
  assert.equal(store.has('serverUrl'), false);
  assert.equal(store.get('other'), 'x');
});

test('resetServerUrl reports blocked storage instead of throwing', () => {
  const storage = { removeItem: () => { throw new Error('SecurityError'); } };
  const r = resetServerUrl(storage);
  assert.equal(r.ok, false);
  assert.match(r.msg, /blocked/);
});

test('settings.js no longer offers a way to save serverUrl', () => {
  const src = readFileSync(new URL('../../app/ui/js/settings.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /setItem\(\s*['"]serverUrl/);
});

// ---- v0.1 settings page: pure helpers ----
const { expandKey, getPath, objectPatch, settingPatch, slug, route, describeBackup, PANELS, updateSummary, pluginTitle } = await import('../../app/ui/js/settings.js');

test('expandKey turns a dotted key into a nested object', () => {
  assert.deepEqual(expandKey('longPressMs', 700), { longPressMs: 700 });
  assert.deepEqual(expandKey('albums.screenMax', 1600), { albums: { screenMax: 1600 } });
  assert.deepEqual(expandKey('a.b.c', null), { a: { b: { c: null } } });
});

test('getPath reads a dotted key, undefined when missing', () => {
  const o = { albums: { screenMax: 1280 }, theme: ['midnight'] };
  assert.equal(getPath(o, 'albums.screenMax'), 1280);
  assert.deepEqual(getPath(o, 'theme'), ['midnight']);
  assert.equal(getPath(o, 'albums.nope'), undefined);
  assert.equal(getPath(o, 'x.y'), undefined);
  assert.equal(getPath(undefined, 'x'), undefined);
});

test('objectPatch nulls removed keys so a PATCH deep-merge replaces the object', () => {
  assert.deepEqual(objectPatch({ a: 1, b: { c: 1, d: 2 } }, { b: { c: 3 } }), { a: null, b: { c: 3, d: null } });
  assert.deepEqual(objectPatch(undefined, { a: 1 }), { a: 1 });
  assert.deepEqual(objectPatch(['x'], ['y']), ['y']); // lists replace wholesale
  assert.deepEqual(objectPatch({ a: { b: 1 } }, { a: [1] }), { a: [1] });
});

test('settingPatch: the default deletes the key, objects replace, scalars set', () => {
  const e = (name, type, dflt) => ({ name, type, default: dflt, kind: 'settings' });
  assert.deepEqual(settingPatch(e('longPressMs', 'number', 600), 700, {}), { longPressMs: 700 });
  assert.deepEqual(settingPatch(e('longPressMs', 'number', 600), 600, { longPressMs: 700 }), { longPressMs: null });
  assert.deepEqual(settingPatch(e('albums.root', 'string', null), null, {}), { albums: { root: null } });
  assert.deepEqual(settingPatch(e('theme', 'rule', 'midnight'), ['midnight', { when: 'x', value: 'y' }], {}),
    { theme: ['midnight', { when: 'x', value: 'y' }] });
  assert.deepEqual(settingPatch(e('chrome', 'json', {}), { clock: { show: true } }, { chrome: { clock: { show: false }, date: {} } }),
    { chrome: { clock: { show: true }, date: null } });
  assert.deepEqual(settingPatch(e('chrome', 'json', {}), {}, { chrome: { date: {} } }), { chrome: null });
});

test('slug makes a group name a hash id', () => {
  assert.equal(slug('Data sources'), 'data-sources');
  assert.equal(slug('Appearance'), 'appearance');
});

test('route maps hashes (incl. v0 ones and #kind/id deep links) to a section', () => {
  const groups = ['Appearance', 'Dashboards', 'Cards', 'Data sources', 'Photos', 'Gestures', 'Nodes', 'Security', 'System'];
  assert.deepEqual(route('', groups), { group: 'Appearance', panel: null, id: null });
  assert.deepEqual(route('#gestures', groups), { group: 'Gestures', panel: null, id: null });
  assert.deepEqual(route('#cards/weather', groups), { group: 'Cards', panel: 'cards', id: 'weather' });
  assert.deepEqual(route('#sources/a%20b', groups), { group: 'Data sources', panel: 'sources', id: 'a b' });
  assert.deepEqual(route('#auth', groups), { group: 'Security', panel: 'pin', id: null });
  assert.deepEqual(route('#nodes', groups), { group: 'Nodes', panel: null, id: null });
  assert.deepEqual(route('#logs', groups), { group: 'System', panel: 'logs', id: null });
  assert.deepEqual(route('#sourceList', groups), { group: 'Data sources', panel: 'sourceList', id: null });
  assert.deepEqual(route('#settings', groups), { group: 'System', panel: 'settings', id: null });
  assert.deepEqual(route('#themes', groups), { group: 'Appearance', panel: 'themes', id: null });
  assert.deepEqual(route('#nonsense', groups), { group: 'Appearance', panel: null, id: null });
});

test('describeBackup words a change for the undo toast', () => {
  assert.equal(describeBackup({ kind: 'settings', id: 'settings', op: 'put' }), 'a settings change');
  assert.equal(describeBackup({ kind: 'cards', id: 'weather', op: 'put' }), 'saving card "weather"');
  assert.equal(describeBackup({ kind: 'sources', id: 'btc', op: 'delete' }), 'deleting source "btc"');
  assert.equal(describeBackup(undefined), 'nothing');
});

test('common tasks are basic panels; every panel lives in exactly one group', () => {
  assert.deepEqual(PANELS.Security.basic, ['pin']);
  assert.ok(PANELS['Data sources'].basic.includes('sourceList'));
  assert.ok(PANELS.Nodes.basic.includes('paired'));
  assert.deepEqual(PANELS.System.basic, ['health', 'backups', 'update']);
  const all = Object.values(PANELS).flatMap((p) => [...p.basic, ...p.advanced]);
  assert.equal(new Set(all).size, all.length);
  assert.ok(PANELS.Cards.advanced.includes('menus'), 'the Menus JSON panel sits with Cards');
});

// The cues form is part of the card form now (cardeditor.js cues widget,
// tests/js/cardform.test.mjs); settings.js no longer has a separate one.
test('settings.js has no separate cues form (folded into the card form)', async () => {
  const mod = await import('../../app/ui/js/settings.js');
  assert.equal(mod.cuesForm, undefined);
});

// ---- schema-form context (graphical config) ----
const { formContext } = await import('../../app/ui/js/settings.js');
const { store: theStore } = await import('../../app/ui/js/store.js');

test('formContext: plugins for this node, a paired node (fetched), or an error for an unpaired one', () => {
  theStore.set('nodes', { paired: [{ name: 'sat', online: false }], discovered: [] });
  const local = [{ kind: 'echo', options: {} }];
  const ctx = formContext({ plugins: local, sources: { a: {}, b: {} } }, 'a', [{ name: 'photos' }]);
  assert.deepEqual(ctx.nodes, [{ value: 'sat', label: 'sat (offline)' }]);
  assert.deepEqual(ctx.sources, [{ value: 'b', label: 'b' }]);
  assert.deepEqual(ctx.albums, [{ value: 'photos', label: 'photos' }]);
  assert.equal(ctx.plugins(''), local);
  assert.equal(ctx.plugins('home'), local);
  assert.deepEqual(ctx.plugins('ghost'), { error: 'not a paired node' });
});

test('updateSummary: one line per node status', () => {
  assert.deepEqual(updateSummary({ version: '0.3.0', latest: '0.3.1', state: 'available', available: true, reason: 'update.mode is notify' }),
    { dot: 'off', text: '0.3.0 · latest 0.3.1 · available', why: 'update.mode is notify' });
  assert.deepEqual(updateSummary({ version: '0.3.1', latest: '0.3.1', state: 'up-to-date', available: false, reason: null }),
    { dot: 'ok', text: '0.3.1 · up-to-date', why: '' });
  assert.equal(updateSummary({ version: '0.3.1', latest: '0.3.2', state: 'rolled-back', reason: 'crash loop' }).dot, 'bad');
  assert.deepEqual(updateSummary({ node: 'sat', error: 'unreachable' }), { dot: 'off', text: 'unknown', why: 'unreachable' });
});

test('formContext: dashboards, themes, cards and menus for the pickers; the when context and a template sample', () => {
  const ctx = formContext({ dashboards: { main: { title: 'Main' }, work: {} }, themes: { midnight: {} }, cards: { c: {} }, menus: {} }, 'src1', null);
  assert.deepEqual(ctx.dashboards, [{ value: 'main', label: 'Main' }, { value: 'work', label: 'work' }]);
  assert.deepEqual(ctx.themes, [{ value: 'midnight', label: 'midnight' }]);
  assert.deepEqual(ctx.cards, [{ value: 'c', label: 'c' }]);
  assert.deepEqual(ctx.menus, []);
  assert.equal(typeof ctx.whenContext().time.hour, 'number');
  assert.equal(ctx.templateSample().source.id, 'src1');
});

test('settingWrite: a PATCH unless merging would reorder keys; then the whole settings, in order', async () => {
  const { settingWrite, applyPatch } = await import('../../app/ui/js/settings.js');
  const entry = { name: 'menuIcon.style', default: null };
  const raw = { theme: 'x', menuIcon: { corner: 'tr', style: { opacity: '0.2', color: 'red' } } };
  assert.deepEqual(applyPatch({ a: 1, b: { c: 1, d: 2 } }, { b: { c: null, e: 3 }, f: 4 }), { a: 1, b: { d: 2, e: 3 }, f: 4 });
  const same = settingWrite(entry, { opacity: '0.5', color: 'red' }, raw);
  assert.equal(same.method, 'PATCH');
  const renamed = settingWrite(entry, { filter: '0.2', color: 'red' }, raw); // opacity renamed, first
  assert.equal(renamed.method, 'PUT');
  assert.deepEqual(renamed.body, { theme: 'x', menuIcon: { corner: 'tr', style: { filter: '0.2', color: 'red' } } });
  assert.deepEqual(Object.keys(renamed.body.menuIcon.style), ['filter', 'color']);
  assert.equal(settingWrite(entry, [{ a: 1 }], raw).method, 'PATCH', 'a list replaces wholesale');
});

test('formContext: a card may use a source of its own id (only a source excludes itself)', () => {
  const config = { sources: { weather: {}, todo: {} } };
  assert.deepEqual(formContext(config, 'weather', null, 'cards').sources.map((o) => o.value), ['todo', 'weather']);
  assert.deepEqual(formContext(config, 'weather', null).sources.map((o) => o.value), ['todo']);
});

test('kindBody: a dashboard saved from the form keeps the layouts the server has now (edit mode may have changed them)', async () => {
  const { kindBody } = await import('../../app/ui/js/settings.js');
  const form = { id: 'd', cards: ['a', 'b'], title: 'T', layouts: { landscape: { grid: [2, 1], place: { a: [0, 0, 1, 1] } } } };
  const server = { id: 'd', cards: ['a'], layouts: { landscape: { grid: [4, 3], place: { a: [1, 1, 2, 2] } } } };
  assert.deepEqual(kindBody('dashboards', form, { server }), { ...form, layouts: server.layouts });
  assert.deepEqual(kindBody('dashboards', form, { server: { id: 'd', cards: [] } }), { id: 'd', cards: ['a', 'b'], title: 'T' }, 'none there now: none');
  assert.deepEqual(kindBody('dashboards', form, { server: null }), form, 'a new dashboard: as built');
  assert.deepEqual(kindBody('sources', { id: 's' }, {}), { id: 's' });
});

test('kindBody: layouts edited in the JSON tab this session are sent as edited, not replaced by the server copy', async () => {
  const { kindBody } = await import('../../app/ui/js/settings.js');
  const form = { id: 'd', cards: ['a'], layouts: { landscape: { grid: [6, 4], place: { a: [0, 0, 1, 1] } } } };
  const server = { id: 'd', cards: ['a'], layouts: { landscape: { grid: [4, 3], place: { a: [1, 1, 2, 2] } } } };
  assert.deepEqual(kindBody('dashboards', form, { server, layoutsEdited: true }), form);
  const none = { id: 'd', cards: ['a'] }; // the JSON tab removed them: removed
  assert.deepEqual(kindBody('dashboards', none, { server, layoutsEdited: true }), none);
  assert.deepEqual(kindBody('dashboards', form, { server, layoutsEdited: false }), { ...form, layouts: server.layouts });
});

test('newObject: "New" with an id that exists opens that object (never an empty one over it)', async () => {
  const { newObject } = await import('../../app/ui/js/settings.js');
  const objs = { weather: { id: 'weather', kind: 'http', url: 'u' } };
  assert.deepEqual(newObject(objs, ' weather '), { id: 'weather', obj: objs.weather, exists: true });
  assert.deepEqual(newObject(objs, 'todo'), { id: 'todo', obj: { id: 'todo' }, exists: false });
  assert.equal(newObject(objs, '  '), null);
  assert.deepEqual(newObject(objs, 'toString'), { id: 'toString', obj: { id: 'toString' }, exists: false }, 'own ids only');
});

test('kindBody: a theme overlay is saved as its differences from the preset, never the merged built-in', async () => {
  const { kindBody } = await import('../../app/ui/js/settings.js');
  const preset = { label: 'Midnight', vars: { '--bg': '#000', '--fg': '#fff' }, preview: { bg: '#000' } };
  const loaded = { id: 'midnight', label: 'Midnight', vars: { '--bg': '#000', '--fg': '#fff', '--accent': '#f80' }, preview: { bg: '#000' }, builtin: false, base: 'midnight', preset };
  const form = { ...loaded, vars: { ...loaded.vars, '--fg': '#eee' }, css: '.x{}' };
  assert.deepEqual(kindBody('themes', form, { loaded }), { id: 'midnight', vars: { '--fg': '#eee', '--accent': '#f80' }, css: '.x{}' });
  const user = { id: 'mine', vars: { '--bg': '#000' } };
  assert.deepEqual(kindBody('themes', user, { loaded: user }), user, 'a plain user theme is saved whole');
});

// ---- editing a satellite from the home's settings page (app/node_config.py) ----
const { nodePath, nodeRoute, nodeHash, SATELLITE_PANELS, satelliteGroups, homeCopyOf } = await import('../../app/ui/js/settings.js');

test('nodePath: this node keeps its paths; a satellite goes through the home proxy', () => {
  assert.equal(nodePath(null, '/api/config/sources/a'), '/api/config/sources/a');
  assert.equal(nodePath('libre', '/api/config'), '/api/nodes/libre/config');
  assert.equal(nodePath('libre', '/api/config/settings'), '/api/nodes/libre/config/settings');
  assert.equal(nodePath('libre', '/api/config/sources/a%20b'), '/api/nodes/libre/config/sources/a%20b');
  assert.equal(nodePath('libre', '/api/config/undo'), '/api/nodes/libre/config/undo');
  assert.equal(nodePath('libre', '/api/secrets/tok'), '/api/nodes/libre/secrets/tok');
  assert.equal(nodePath('libre', '/api/sources/a/test'), '/api/nodes/libre/sources/a/test');
  for (const p of ['plugins', 'schemas', 'registry', 'health']) assert.equal(nodePath('a_b', `/api/${p}`), `/api/nodes/a_b/${p}`);
  // Nothing else: a satellite's page can't reach this node's writes by mistake.
  for (const p of ['/api/screen', '/api/sources/a/run', '/api/nodes/pair', '/api/albums', '/api/configx', '/api/auth/pin']) {
    assert.throws(() => nodePath('libre', p), /satellite/, p);
  }
});

test('nodeRoute / nodeHash: #node=<name>/<route> selects a satellite; anything else is this node', () => {
  assert.deepEqual(nodeRoute('#node=libre/sources/abc'), { node: 'libre', rest: 'sources/abc' });
  assert.deepEqual(nodeRoute('#node=libre'), { node: 'libre', rest: '' });
  assert.deepEqual(nodeRoute('#node=libre/system'), { node: 'libre', rest: 'system' });
  assert.deepEqual(nodeRoute('#node=a%20b/data-sources'), { node: 'a b', rest: 'data-sources' });
  assert.deepEqual(nodeRoute('#node='), { node: null, rest: '' });
  assert.deepEqual(nodeRoute('#node=%E0/x'), { node: null, rest: 'x' });
  assert.deepEqual(nodeRoute('#cards/weather'), { node: null, rest: 'cards/weather' });
  assert.deepEqual(nodeRoute(''), { node: null, rest: '' });
  assert.equal(nodeHash('libre', 'sources/x'), '#node=libre/sources/x');
  assert.equal(nodeHash('libre'), '#node=libre');
  assert.equal(nodeHash(null, 'sources/x'), '#sources/x');
  assert.equal(nodeHash(null), '#');
  for (const h of ['#node=libre/sources/x', '#node=w/system']) {
    const { node, rest } = nodeRoute(h);
    assert.equal(nodeHash(node, rest), h);
  }
});

test('a satellite shows only its groups and panels; routes resolve within them', () => {
  const groups = ['Appearance', 'Dashboards', 'Cards', 'Data sources', 'Photos', 'Gestures', 'Nodes', 'Security', 'System'];
  const entries = [{ name: 'sourceTimeout', group: 'Data sources' }, { name: 'node.name', group: 'Nodes' }, { name: 'server.port', group: 'System' }];
  const sat = satelliteGroups(groups, entries);
  assert.deepEqual(sat, ['Data sources', 'Nodes', 'Security', 'System']);
  assert.deepEqual(satelliteGroups(groups, []), ['Data sources', 'Security', 'System']); // Nodes only has settings
  const all = Object.values(SATELLITE_PANELS).flatMap((p) => [...p.basic, ...p.advanced]);
  // Todo providers are per node, so a satellite's Todo settings show when it is edited from the home.
  const withTodo = ['Appearance', 'Data sources', 'Todo', 'Nodes', 'Security', 'System'];
  assert.deepEqual(satelliteGroups(withTodo, [...entries, { name: 'todo.providers', group: 'Todo' }]),
    ['Data sources', 'Todo', 'Nodes', 'Security', 'System']);
  assert.ok(PANELS.Todo, 'PANELS.Todo');
  for (const home of ['cards', 'dashboards', 'menus', 'themes', 'paired', 'discovery', 'pin', 'tokens', 'logs']) {
    assert.ok(!all.includes(home), home);
  }
  // A satellite runs webhooks on its own bus (its actions' action.done / action.failed), so it edits them.
  assert.ok(all.includes('webhooks'), 'webhooks');
  assert.deepEqual(route('#webhooks/notify', sat, SATELLITE_PANELS), { group: 'System', panel: 'webhooks', id: 'notify' });
  assert.deepEqual(route('#sources/abc', sat, SATELLITE_PANELS), { group: 'Data sources', panel: 'sources', id: 'abc' });
  assert.deepEqual(route('#secrets', sat, SATELLITE_PANELS), { group: 'Security', panel: 'secrets', id: null });
  assert.deepEqual(route('#system', sat, SATELLITE_PANELS), { group: 'System', panel: null, id: null });
  // A home-only route on a satellite lands on its first group.
  assert.deepEqual(route('#cards/weather', sat, SATELLITE_PANELS), { group: 'Data sources', panel: null, id: null });
  assert.deepEqual(route('#pin', sat, SATELLITE_PANELS), { group: 'Data sources', panel: null, id: null });
});

test("homeCopyOf: the home's same-id source that runs on this satellite", () => {
  const home = { sources: { jira: { id: 'jira', kind: 'plugin', node: 'libre' }, mine: { id: 'mine', kind: 'static' }, w: { id: 'w', node: 'work' } } };
  assert.equal(homeCopyOf(home, 'libre', 'jira'), home.sources.jira);
  assert.equal(homeCopyOf(home, 'libre', 'mine'), null);
  assert.equal(homeCopyOf(home, 'libre', 'w'), null);
  assert.equal(homeCopyOf(home, 'libre', 'nope'), null);
  assert.equal(homeCopyOf(null, 'libre', 'jira'), null);
  assert.equal(homeCopyOf(home, null, 'jira'), null);
});

test('formContext for a satellite: no node to pick; plugins are its own', () => {
  theStore.set('nodes', { paired: [{ name: 'libre', online: true }], discovered: [] });
  const satPlugins = [{ kind: 'sat-only', options: {} }];
  const ctx = formContext({ plugins: satPlugins, sources: { a: {} } }, 'b', null, 'sources', 'libre');
  assert.deepEqual(ctx.nodes, []);
  assert.equal(ctx.albums, null);
  assert.equal(ctx.plugins(''), satPlugins);
  assert.equal(ctx.plugins('libre'), satPlugins);
  assert.match(ctx.plugins('work').error, /runs there/);
});

// ---- review fixes: the node a write goes to, names, prototype keys ----
const { undoChange, saveSetting, _page } = await import('../../app/ui/js/settings.js');
const api = await import('../../app/ui/js/api.js');
if (typeof document.querySelector !== 'function') document.querySelector = () => null; // flash(): no toast here

test('nodePath refuses a node name that is not a node id ("..", ".", a path)', () => {
  for (const bad of ['..', '.', 'a/b', '../x', 'Libre', '', ' x']) {
    if (bad === '') { assert.equal(nodePath(bad, '/api/config'), '/api/config'); continue; } // "" = this node
    assert.throws(() => nodePath(bad, '/api/config'), /not a node name/, bad);
  }
  assert.equal(nodePath('work-2', '/api/config'), '/api/nodes/work-2/config');
});

/** A fake fetch: records each call; `hold` (a path substring) waits for release(). */
function fakeFetch(replies, hold = null) {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const fetch = async (u, init = {}) => {
    calls.push(`${init.method || 'GET'} ${u}`);
    if (hold && u.includes(hold)) await gate;
    const key = Object.keys(replies).find((k) => u.endsWith(k));
    const body = key ? replies[key] : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  return { fetch, calls, release: () => release() };
}

test('an Undo keeps going to the node it was started on, even after a switch mid-request', async () => {
  const f = fakeFetch({ '/config/backups': [{ seq: 5, kind: 'settings' }], '/config/undo': { kind: 'settings' } }, '/config/backups');
  api.configure({ fetch: f.fetch });
  _page.node = 'libre';
  const done = undoChange({ seq: 5, what: 'Hosts change', node: 'libre' });
  await new Promise((r) => setTimeout(r, 5));
  _page.node = null; // switched to this node while the request was out
  f.release();
  await done;
  assert.deepEqual(f.calls, ['GET /api/nodes/libre/config/backups', 'POST /api/nodes/libre/config/undo']);
  assert.ok(!f.calls.some((c) => c.includes(' /api/config/')), 'never this node');
});

test("the backups panel's Undo and a queued setting save are fixed to their node too", async () => {
  const f = fakeFetch({ '/config/settings': { raw: {}, obj: {} }, '/config/backups': [{ seq: 1 }] });
  api.configure({ fetch: f.fetch });
  _page.node = 'libre';
  _page.raw = {};
  const field = document.createElement('div');
  field.errorLine = document.createElement('div');
  const entry = { name: 'server.allowedHosts', label: 'Allowed hosts', default: [] };
  const saving = saveSetting(entry, ['sat.lan'], field); // queued
  _page.node = null; // switched before it ran
  _page.raw = { home: true };
  assert.equal(await saving, true);
  assert.ok(f.calls.length >= 2 && f.calls.every((c) => c.includes(' /api/nodes/libre/')), f.calls.join(', '));
  assert.ok(f.calls.includes('PATCH /api/nodes/libre/config/settings'), f.calls.join(', '));
  assert.deepEqual(_page.raw, { home: true }, "this node's raw settings are left alone");
  f.calls.length = 0;
  _page.node = 'libre';
  const undo = undoChange(null, 'libre');
  _page.node = null;
  await undo;
  assert.deepEqual(f.calls, ['POST /api/nodes/libre/config/undo']);
  _page.node = null;
});

test('whenText: "last seen" / "updated" times follow the clock setting (units.js)', async () => {
  const { whenText } = await import('../../app/ui/js/settings.js');
  process.env.TZ = 'UTC';
  try {
    assert.equal(whenText(1700000000, { clock: '12h' }), '14 Nov 10:13 PM');
    assert.equal(whenText(1700000000, { clock: '24h' }), '14 Nov 22:13');
    assert.equal(whenText(1700000000, {}), '14 Nov 22:13', 'default: 24h');
    assert.equal(whenText(0, { clock: '12h' }), '');
    assert.equal(whenText(null), '');
  } finally {
    delete process.env.TZ;
  }
});

test('settings.js shows no times through toLocaleString', () => {
  const src = readFileSync(new URL('../../app/ui/js/settings.js', import.meta.url), 'utf8');
  assert.ok(!/toLocale(Time|Date)?String\(/.test(src));
});

test('pluginTitle: a source KIND, a todo PROVIDER (kind null), both, or the file of one that failed to load', () => {
  assert.equal(pluginTitle({ kind: 'echo', provider: null, file: '/p/echo.py' }), 'echo');
  assert.equal(pluginTitle({ kind: null, provider: 'jira-todo', file: '/p/jira.py' }), 'jira-todo (todo provider)');
  assert.equal(pluginTitle({ kind: 'jira', provider: 'jira-todo', file: '/p/jira.py' }), 'jira, todo provider jira-todo');
  assert.equal(pluginTitle({ kind: null, provider: null, file: '/p/plugins/broken.py' }), 'broken.py');
  assert.equal(pluginTitle({ kind: 'old' }), 'old', 'an older node lists no provider');
});
