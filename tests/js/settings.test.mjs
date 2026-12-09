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
const { expandKey, getPath, objectPatch, settingPatch, slug, route, describeBackup, PANELS, updateSummary } = await import('../../app/ui/js/settings.js');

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

// ---- the cues form (plan 2026-12-06-claude-status-and-cues, Task C7) ----
const { cuesForm, basicValues, cuesFromBasic, basicFromRules } = await import('../../app/ui/js/settings.js');
// h() checks `instanceof Node`; fakedom doesn't make Node global, so borrow its base class.
globalThis.Node ??= Object.getPrototypeOf(Object.getPrototypeOf(document.createElement('i'))).constructor;

const BASIC_CUES = {
  mode: 'basic', on: 'added', watch: ['status', 'state'], sound: 'chime',
  highlight: { style: 'pulse', for: '2m' }, toast: '{{row.key}} {{row.status}}',
};

// A form with stubbed send/player/flash/afterChange; `calls` records what they saw.
function makeForm(card, { fail } = {}) {
  const calls = { send: [], played: [], players: [], flashed: [], changed: [] };
  const form = cuesForm('watch', card, {
    send: async (method, path, body) => {
      calls.send.push({ method, path, body });
      if (fail) throw Object.assign(new Error('invalid'), { details: [fail] });
      return {};
    },
    makePlayer: (opts) => {
      calls.players.push(opts);
      return { request: (name, o) => calls.played.push({ name, ...o }) };
    },
    notify: (msg, bad) => calls.flashed.push({ msg, bad }),
    changed: (kind) => calls.changed.push(kind),
    volume: () => 0.5,
  });
  return { form, c: form.cues, calls };
}

test('cues helpers: Basic values round-trip a cues object, omitting empty keys', () => {
  assert.deepEqual(cuesFromBasic(basicValues(BASIC_CUES)), BASIC_CUES);
  assert.deepEqual(cuesFromBasic(basicValues(undefined)), { mode: 'basic', on: 'any' });
  assert.deepEqual(cuesFromBasic({ ...basicValues({}), watch: ' a, ,b ', style: 'tint', for: ' ', toast: '  ' }),
    { mode: 'basic', on: 'any', watch: ['a', 'b'], highlight: { style: 'tint' } });
});

test('cues helpers: a numeric highlight.for (seconds, as on the server) survives the Basic form', () => {
  const v = basicValues({ on: 'added', highlight: { style: 'tint', for: 90 } });
  assert.equal(v.for, '90s');
  assert.equal(basicValues({ highlight: { style: 'tint', for: 0.5 } }).for, '0.5s');
  assert.deepEqual(cuesFromBasic(v).highlight, { style: 'tint', for: '90s' });
  assert.deepEqual(basicFromRules([{ when: "change.kind == 'added'", highlight: { style: 'pulse', for: 120 } }]),
    { on: 'added', sound: '', style: 'pulse', for: '120s', toast: '' });
  // Not a valid duration: nothing to show (as before).
  assert.equal(basicValues({ highlight: { style: 'tint', for: -1 } }).for, '');
});

test('basicFromRules: one standard rule fits Basic; anything else does not', () => {
  assert.deepEqual(basicFromRules([{ when: "change.kind == 'changed'", sound: 'ping', highlight: { style: 'badge' } }]),
    { on: 'changed', sound: 'ping', style: 'badge', for: '', toast: '' });
  assert.equal(basicFromRules([]), null);
  assert.equal(basicFromRules([{ when: "change.kind == 'added'" }, { when: "change.kind == 'added'" }]), null);
  assert.equal(basicFromRules([{ when: "row.state == 'x'", sound: 'ping' }]), null);
  assert.equal(basicFromRules([{ when: "change.kind == 'added'", sound: 'boom' }]), null);
  assert.equal(basicFromRules([{ when: "change.kind == 'added'", extra: 1 }]), null);
  assert.equal(basicFromRules('nope'), null);
});

test('cuesForm loads a Basic cues object into the fields and saves it back unchanged', async () => {
  const card = { id: 'watch', view: 'table', source: 's', cues: BASIC_CUES };
  const { form, c, calls } = makeForm(card);
  assert.equal(form.querySelector('h4').textContent, 'Update cues');
  assert.equal(c.mode(), 'basic');
  assert.equal(c.inputs.on.value, 'added');
  assert.equal(c.inputs.watch.value, 'status, state');
  assert.equal(c.inputs.sound.value, 'chime');
  assert.equal(c.inputs.style.value, 'pulse');
  assert.equal(c.inputs.for.value, '2m');
  assert.equal(c.inputs.toast.value, '{{row.key}} {{row.status}}');
  await c.save();
  assert.equal(calls.send.length, 1);
  assert.equal(calls.send[0].method, 'PUT');
  assert.equal(calls.send[0].path, '/api/config/cards/watch');
  assert.deepEqual(calls.send[0].body, card);
  assert.deepEqual(calls.changed, ['cards']);
});

test('cuesForm Save merges the edited cues into the loaded card', async () => {
  const card = { id: 'watch', view: 'table', title: 'W' };
  const { c, calls } = makeForm(card);
  c.inputs.on.value = 'changed';
  c.inputs.sound.value = 'ping';
  c.inputs.toast.value = '{{row.name}} changed';
  await c.save();
  assert.deepEqual(calls.send[0].body, {
    id: 'watch', view: 'table', title: 'W',
    cues: { mode: 'basic', on: 'changed', sound: 'ping', toast: '{{row.name}} changed' },
  });
  assert.equal(card.cues, undefined, 'the loaded card object is not mutated');
  assert.equal(calls.flashed.length, 1);
});

test('cuesForm shows server validation errors and does not reload', async () => {
  const { form, c, calls } = makeForm({ id: 'watch', view: 'table' }, { fail: 'cues.highlight.for: bad duration' });
  c.inputs.style.value = 'tint';
  c.inputs.for.value = 'soon';
  await c.save();
  assert.match(form.querySelector('.errors').textContent, /bad duration/);
  assert.deepEqual(calls.changed, []);
});

test('cuesForm Basic -> Advanced prefills the compiled rule', () => {
  const { c } = makeForm({ id: 'watch', view: 'table', cues: BASIC_CUES });
  c.setMode('advanced');
  assert.equal(c.mode(), 'advanced');
  assert.deepEqual(JSON.parse(c.inputs.rules.value), [{
    when: "change.kind == 'added'", sound: 'chime', highlight: { style: 'pulse', for: '2m' },
    toast: '{{row.key}} {{row.status}}',
  }]);
});

test('cuesForm Advanced -> Basic fills Basic from one standard rule', () => {
  const { c } = makeForm({ id: 'watch', view: 'table' });
  c.setMode('advanced');
  c.inputs.rules.value = JSON.stringify([{ when: "change.kind == 'changed'", sound: 'alert', highlight: { style: 'field', for: '1m' } }]);
  c.setMode('basic');
  assert.equal(c.mode(), 'basic');
  assert.equal(c.inputs.on.value, 'changed');
  assert.equal(c.inputs.sound.value, 'alert');
  assert.equal(c.inputs.style.value, 'field');
  assert.equal(c.inputs.for.value, '1m');
  assert.equal(c.inputs.toast.value, '');
});

test('cuesForm Advanced -> Basic keeps rules Basic cannot show, and warns', () => {
  const rules = [{ when: "row.state == 'needs-you'", sound: 'ping' }, { when: "change.kind == 'added'" }];
  const { form, c } = makeForm({ id: 'watch', view: 'table', cues: { mode: 'advanced', rules } });
  assert.equal(c.mode(), 'advanced');
  const text = c.inputs.rules.value;
  assert.deepEqual(JSON.parse(text), rules);
  c.setMode('basic');
  assert.equal(c.mode(), 'advanced');
  assert.equal(c.inputs.rules.value, text);
  const note = form.querySelector('.note');
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /Basic/);
});

test('cuesForm saves Advanced rules (with watch) and rejects a non-list', async () => {
  const { form, c, calls } = makeForm({ id: 'watch', view: 'table' });
  c.setMode('advanced');
  c.inputs.watch.value = 'state';
  c.inputs.rules.value = '{"when": "x"}';
  await c.save();
  assert.equal(calls.send.length, 0);
  assert.match(form.querySelector('.errors').textContent, /list/);
  c.inputs.rules.value = '[{"when": "row.state == \'x\'", "sound": "ping"}]';
  await c.save();
  assert.deepEqual(calls.send[0].body.cues,
    { mode: 'advanced', watch: ['state'], rules: [{ when: "row.state == 'x'", sound: 'ping' }] });
});

test('cuesForm Remove cues PUTs the card without its cues', async () => {
  const card = { id: 'watch', view: 'table', cues: BASIC_CUES };
  const { c, calls } = makeForm(card);
  await c.remove();
  assert.deepEqual(calls.send[0].body, { id: 'watch', view: 'table' });
  assert.deepEqual(calls.changed, ['cards']);
  assert.ok(card.cues, 'the loaded card object is not mutated');
});

test('cuesForm preview plays the picked sound at once, no cooldown', () => {
  const { c, calls } = makeForm({ id: 'watch', view: 'table' });
  c.preview();
  assert.equal(calls.played.length, 0, 'no sound picked: nothing plays');
  c.inputs.sound.value = 'pop';
  c.preview();
  c.preview();
  assert.deepEqual(calls.players, [{ windowMs: 0 }], 'one player, no collapse window');
  assert.deepEqual(calls.played, [{ name: 'pop', cooldownMs: 0, volume: 0.5 }, { name: 'pop', cooldownMs: 0, volume: 0.5 }]);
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
