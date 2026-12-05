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
const { expandKey, getPath, objectPatch, settingPatch, slug, route, describeBackup, PANELS } = await import('../../app/ui/js/settings.js');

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
  assert.deepEqual(PANELS.System.basic, ['health', 'backups']);
  const all = Object.values(PANELS).flatMap((p) => [...p.basic, ...p.advanced]);
  assert.equal(new Set(all).size, all.length);
  assert.ok(PANELS.Cards.advanced.includes('menus'), 'the Menus JSON panel sits with Cards');
});
