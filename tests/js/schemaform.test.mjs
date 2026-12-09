// Schema forms (app/ui/js/schemaform.js) on the fake DOM: object, list, oneOf, map,
// showIf, unknown keys, misfits, plugin options, error mapping, value()/setValue(), and
// a structural check of every spec/schemas/*.json file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
// fakedom's listeners are no-ops; give elements a minimal working event system.
const proto = Object.getPrototypeOf(doc.createElement('div'));
proto.addEventListener = function (type, fn) {
  ((this._listeners ??= {})[type] ??= []).push(fn);
};
proto.dispatchEvent = function (ev) {
  for (const fn of this._listeners?.[ev.type] || []) fn(ev);
  if (ev.bubbles && this.parentNode?.dispatchEvent) this.parentNode.dispatchEvent(ev);
  return true;
};
const fire = (node, type) => node.dispatchEvent({ type, preventDefault() {} });

const { schemaForm, errorPath, optionsSchema, TYPES } = await import('../../app/ui/js/schemaform.js');
const { parse } = await import('../../app/ui/js/expr.js');

function walk(n, pred, out = []) {
  for (const c of n.children || []) {
    if (pred(c)) out.push(c);
    walk(c, pred, out);
  }
  return out;
}
const byPath = (root, p) => walk(root, (e) => e.getAttribute?.('data-path') === p)[0];
const q = (n, cls) => n.querySelector(cls);
const setText = (field, v, final = true) => {
  const input = q(field, '.field-text') || q(field, '.field-number') || q(field, 'textarea');
  input.value = v;
  fire(input, final ? 'change' : 'input');
};
const button = (n, cls) => q(n, cls);
const visible = (n) => {
  for (let e = n; e; e = e.parentNode) if (e.hidden) return false;
  return true;
};

function make(schema, value, context) {
  const changes = [];
  const form = schemaForm(schema, value, { onChange: (o) => changes.push(o), context });
  return { form, changes, root: form.el, last: () => changes[changes.length - 1] };
}

const OBJ = {
  type: 'object',
  fields: {
    name: { type: 'string', label: 'Name', required: true },
    count: { type: 'number', label: 'Count', min: 1 },
    on: { type: 'bool', label: 'On', default: false },
    mode: { type: 'select', label: 'Mode', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    secret: { type: 'string', label: 'Secret', level: 'advanced' },
  },
};

test('object: leaves come from registry.control and every edit emits the object', () => {
  const { root, last, changes } = make(OBJ, { name: 'x' });
  const name = byPath(root, 'name');
  assert.ok(name.classList.contains('field') && name.classList.contains('required'));
  assert.equal(q(name, '.field-text').value, 'x');
  setText(name, 'xy', false); // typing emits too
  assert.deepEqual(last(), { name: 'xy' });
  setText(byPath(root, 'count'), '3');
  assert.deepEqual(last(), { name: 'xy', count: 3 });
  const sw = q(byPath(root, 'on'), '.field-switch');
  sw.checked = true;
  fire(sw, 'change');
  assert.equal(last().on, true);
  const sel = q(byPath(root, 'mode'), '.field-select');
  assert.equal(sel.value, ''); // no default: an empty first option
  sel.value = 'b';
  fire(sel, 'change');
  assert.equal(last().mode, 'b');
  sel.value = '';
  fire(sel, 'change');
  assert.equal('mode' in last(), false); // the empty option removes the key
  setText(name, '');
  assert.equal('name' in last(), false); // an emptied optional string removes its key
  setText(byPath(root, 'count'), '');
  assert.equal('count' in last(), false);
  assert.ok(changes.length >= 7);
});

test('object: advanced fields sit in an Advanced fold that stays open across re-renders', () => {
  const schema = { ...OBJ, fields: { ...OBJ.fields, list: { type: 'list', item: { type: 'string' } } } };
  const { root } = make(schema, {});
  const fold = q(root, '.sf-advanced');
  assert.ok(fold && fold.tagName === 'DETAILS');
  assert.equal(q(fold, 'summary').textContent, 'Advanced');
  assert.ok(byPath(fold, 'secret'));
  assert.equal(byPath(fold, 'name'), undefined);
  fold.open = true;
  fire(fold, 'toggle');
  fire(button(byPath(root, 'list'), '.sf-add'), 'click'); // a structural edit re-renders
  assert.equal(q(root, '.sf-advanced').open, true);
});

test('list: add, remove and reorder rows; values are edited in place', () => {
  const schema = { type: 'object', fields: { albums: { type: 'list', label: 'Albums', addLabel: 'Add album', item: { type: 'string', label: 'Album' } } } };
  const { root, last } = make(schema, { albums: ['a', 'b'] });
  const list = () => byPath(root, 'albums');
  assert.equal(walk(list(), (e) => e.classList?.contains('sf-row')).length, 2);
  assert.equal(button(list(), '.sf-add').textContent, 'Add album');
  fire(button(list(), '.sf-add'), 'click');
  assert.deepEqual(last().albums, ['a', 'b', '']);
  setText(byPath(root, 'albums[2]'), 'c');
  assert.deepEqual(last().albums, ['a', 'b', 'c']);
  const rows = () => walk(list(), (e) => e.classList?.contains('sf-row'));
  fire(button(rows()[2], '.sf-up'), 'click');
  assert.deepEqual(last().albums, ['a', 'c', 'b']);
  fire(button(rows()[0], '.sf-down'), 'click');
  assert.deepEqual(last().albums, ['c', 'a', 'b']);
  assert.equal(button(rows()[0], '.sf-up').disabled, true);
  assert.equal(button(rows()[2], '.sf-down').disabled, true);
  fire(button(rows()[1], '.sf-remove'), 'click');
  assert.deepEqual(last().albums, ['c', 'b']);
  setText(byPath(root, 'albums[0]'), '');
  assert.deepEqual(last().albums, ['', 'b']); // inside a list an emptied value stays
});

test('list of objects: rows are fieldsets with numbered legends', () => {
  const schema = { type: 'object', fields: { inputs: { type: 'list', item: { type: 'object', label: 'Input', fields: { source: { type: 'string' }, label: { type: 'string' } } } } } };
  const { root, last } = make(schema, { inputs: [{ source: 'a' }] });
  const row = byPath(root, 'inputs[0]');
  assert.equal(row.tagName, 'FIELDSET');
  assert.equal(q(row, 'legend').textContent, 'Input 1');
  setText(byPath(root, 'inputs[0].label'), 'A');
  assert.deepEqual(last().inputs, [{ source: 'a', label: 'A' }]);
  fire(button(byPath(root, 'inputs'), '.sf-add'), 'click');
  assert.deepEqual(last().inputs, [{ source: 'a', label: 'A' }, {}]);
});

const SRC = {
  type: 'oneOf',
  by: 'kind',
  byLabel: 'Kind',
  variants: {
    http: { label: 'HTTP', fields: { request: { type: 'object', fields: { url: { type: 'string', label: 'URL', required: true } } } } },
    static: { label: 'Static', fields: { value: { type: 'json', label: 'Value', nullable: true } } },
    plugin: { label: 'Plugin', fields: { plugin: { type: 'plugin', label: 'Plugin', rerender: true }, options: { type: 'pluginOptions', plugin: 'plugin', label: 'Options' } } },
  },
  fields: {
    id: { type: 'string', hidden: true },
    every: { type: 'rule', label: 'Every', of: { type: 'duration' }, showIf: "kind != 'static'" },
    node: { type: 'node', label: 'Run on', rerender: true },
  },
};

test('oneOf: the discriminator select switches variant, keeping common fields and unknown keys', () => {
  const { root, last, form } = make(SRC, { id: 's', kind: 'http', request: { url: 'https://x.test' }, every: '30s', extra: 1 });
  const kind = q(byPath(root, 'kind'), '.field-select');
  assert.equal(kind.value, 'http');
  assert.ok(byPath(root, 'request.url'));
  assert.equal(byPath(root, 'id'), undefined); // hidden, but known
  kind.value = 'static';
  fire(kind, 'change');
  assert.deepEqual(last(), { id: 's', kind: 'static', every: '30s', extra: 1 });
  assert.equal(byPath(root, 'request'), undefined);
  assert.ok(byPath(root, 'value'));
  const k2 = q(byPath(root, 'kind'), '.field-select');
  k2.value = 'http';
  fire(k2, 'change');
  assert.deepEqual(form.value().request, { url: 'https://x.test' }); // switching back restores
});

test('oneOf: a new object starts with "Choose…" and no variant fields', () => {
  const { root, last } = make(SRC, { id: 'n' });
  const kind = q(byPath(root, 'kind'), '.field-select');
  assert.equal(kind.value, '');
  assert.equal(byPath(root, 'request'), undefined);
  kind.value = 'http';
  fire(kind, 'change');
  assert.deepEqual(last(), { id: 'n', kind: 'http' });
  setText(byPath(root, 'request.url'), 'https://a.test');
  assert.deepEqual(last(), { id: 'n', kind: 'http', request: { url: 'https://a.test' } });
});

test('showIf hides a field while its expression is false, without re-rendering', () => {
  const { root } = make(SRC, { kind: 'http', request: { url: 'u' } });
  const every = byPath(root, 'every');
  assert.equal(visible(every), true);
  const kind = q(byPath(root, 'kind'), '.field-select');
  kind.value = 'static';
  fire(kind, 'change');
  assert.equal(visible(byPath(root, 'every')), false);
  const obj = { type: 'object', fields: { a: { type: 'bool', label: 'A' }, b: { type: 'string', label: 'B', showIf: 'a' } } };
  const f = make(obj, {});
  const b = byPath(f.root, 'b');
  assert.equal(b.hidden, true);
  const sw = q(byPath(f.root, 'a'), '.field-switch');
  sw.checked = true;
  fire(sw, 'change');
  assert.equal(b.hidden, false); // the same element: no re-render
});

test('rule with `of`: a plain value gets its own control; "Use rules…" swaps to JSON and back', () => {
  const { root, last } = make(SRC, { kind: 'http', every: '30s' });
  const every = () => byPath(root, 'every');
  const f = walk(every(), (e) => e.classList?.contains('field'))[0];
  assert.ok(f.classList.contains('field-duration'));
  assert.equal(q(f, '.field-text').value, '30s');
  fire(button(every(), '.sf-mode'), 'click');
  assert.deepEqual(last().every, ['30s']);
  const ta = q(every(), 'textarea');
  ta.value = JSON.stringify(['10s', { when: 'client.screen_on == false', value: '10m' }]);
  fire(ta, 'change');
  assert.deepEqual(last().every, ['10s', { when: 'client.screen_on == false', value: '10m' }]);
  fire(button(every(), '.sf-mode'), 'click'); // "Use a single value": the first plain value
  assert.equal(last().every, '10s');
  const g = make(SRC, { kind: 'http', every: ['5s'] });
  assert.ok(q(byPath(g.root, 'every'), 'textarea'), 'a rule list opens as JSON');
});

test('map: add, rename and remove free keys', () => {
  const schema = { type: 'object', fields: { headers: { type: 'map', label: 'Headers', keyLabel: 'Header', value: { type: 'string', label: 'Value' } } } };
  const { root, last } = make(schema, { headers: { Accept: 'json' } });
  const m = () => byPath(root, 'headers');
  const newKey = q(m(), '.sf-new-key');
  newKey.value = 'X-Token';
  fire(button(q(m(), '.sf-add-row'), '.sf-add'), 'click');
  assert.deepEqual(last().headers, { Accept: 'json', 'X-Token': '' });
  setText(byPath(root, 'headers.X-Token'), 'abc');
  assert.deepEqual(last().headers, { Accept: 'json', 'X-Token': 'abc' });
  const dupe = q(m(), '.sf-new-key');
  dupe.value = 'Accept';
  fire(button(q(m(), '.sf-add-row'), '.sf-add'), 'click');
  assert.match(walk(m(), (e) => e.classList?.contains('field-error') && !e.hidden).map((e) => e.textContent).join(), /already used/);
  const key = q(walk(m(), (e) => e.getAttribute?.('data-key') === 'Accept')[0], '.sf-key');
  key.value = 'Accept-Language';
  fire(key, 'change');
  assert.deepEqual(Object.keys(last().headers), ['Accept-Language', 'X-Token']); // order kept
  const row = walk(m(), (e) => e.getAttribute?.('data-key') === 'X-Token')[0];
  fire(button(row, '.sf-remove'), 'click');
  assert.deepEqual(last().headers, { 'Accept-Language': 'json' });
  fire(button(walk(m(), (e) => e.getAttribute?.('data-key') === 'Accept-Language')[0], '.sf-remove'), 'click');
  assert.equal('headers' in last(), false); // the last key gone: the map is removed
});

test('unknown keys survive edits and are editable under "Other fields"', () => {
  const value = { kind: 'http', request: { url: 'u', proxy: 'p' }, extra: { a: 1 }, z: [1] };
  const { root, last, form } = make(SRC, value);
  setText(byPath(root, 'request.url'), 'v');
  assert.deepEqual(last(), { ...value, request: { url: 'v', proxy: 'p' } });
  const others = walk(root, (e) => e.classList?.contains('sf-other'));
  assert.equal(others.length, 2); // top level and inside request
  const top = others.find((o) => /\(2\)/.test(q(o, 'summary').textContent));
  const ta = q(top, 'textarea');
  assert.deepEqual(JSON.parse(ta.value), { extra: { a: 1 }, z: [1] });
  ta.value = '{"extra": {"a": 2}}';
  fire(ta, 'change');
  assert.deepEqual(form.value(), { kind: 'http', request: { url: 'v', proxy: 'p' }, extra: { a: 2 } });
});

test('a value that does not fit its leaf is shown as JSON and kept', () => {
  const schema = { type: 'object', fields: { cmd: { type: 'string', label: 'Command' } } };
  const { root, form, last } = make(schema, { cmd: ['ls', '-l'] });
  const f = byPath(root, 'cmd');
  assert.ok(f.classList.contains('sf-misfit'));
  assert.deepEqual(JSON.parse(q(f, 'textarea').value), ['ls', '-l']);
  assert.deepEqual(form.value(), { cmd: ['ls', '-l'] });
  q(f, 'textarea').value = '"echo hi"';
  fire(q(f, 'textarea'), 'change');
  assert.deepEqual(last(), { cmd: 'echo hi' });
});

test('json leaves: nullable keeps null, otherwise emptied removes the key', () => {
  const { root, last } = make(SRC, { kind: 'static', value: 1 });
  const ta = q(byPath(root, 'value'), 'textarea');
  ta.value = 'null';
  fire(ta, 'change');
  assert.equal(last().value, null);
  assert.ok('value' in last());
});

const PLUGINS = [
  { kind: 'echo', options: { q: { type: 'string', label: 'Query', default: 'all' }, n: { type: 'number', label: 'Max', min: 1, max: 10, default: 5 }, on: { type: 'bool', label: 'On' }, what: { type: 'select', label: 'What', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }, tags: { type: 'list', label: 'Tags' }, deep: { type: 'string', label: 'Deep', level: 'advanced' } }, error: null },
  { kind: 'bare', options: {}, error: null },
];

test('plugin source: the picked plugin\'s OPTIONS become fields; the node picker lists paired nodes', () => {
  const calls = [];
  const context = { nodes: [{ value: 'sat', label: 'sat' }], plugins: (node) => { calls.push(node); return node === '' ? PLUGINS : { error: 'node sat unreachable' }; } };
  const { root, last } = make(SRC, { kind: 'plugin' }, context);
  const pick = q(byPath(root, 'plugin'), '.field-select');
  assert.deepEqual([...pick.childNodes].map((o) => o.value), ['', 'echo', 'bare']);
  assert.ok(q(byPath(root, 'options'), '.sf-note'), 'no plugin yet: a note');
  pick.value = 'echo';
  fire(pick, 'change');
  assert.equal(last().plugin, 'echo');
  const opts = byPath(root, 'options');
  assert.ok(opts.classList.contains('sf-plugin-options'));
  assert.equal(q(byPath(root, 'options.q'), '.field-text').value, 'all'); // the default shows
  assert.ok(byPath(root, 'options.n').classList.contains('field-number'));
  assert.ok(byPath(root, 'options.what').classList.contains('field-select'));
  assert.ok(byPath(root, 'options.tags').classList.contains('sf-list'));
  assert.ok(byPath(q(opts, '.sf-advanced'), 'options.deep'));
  setText(byPath(root, 'options.q'), 'mine');
  assert.deepEqual(last().options, { q: 'mine' });
  const node = q(byPath(root, 'node'), '.field-select');
  assert.deepEqual([...node.childNodes].map((o) => [o.value, o.textContent]), [['', 'This node'], ['sat', 'sat']]);
  node.value = 'sat';
  fire(node, 'change'); // rerender: the satellite can't be listed -> JSON options + note
  assert.deepEqual(calls.slice(-1), ['sat']);
  const json = byPath(root, 'options');
  assert.ok(json.classList.contains('sf-plugin-json'));
  assert.match(q(json, '.sf-note').textContent, /node sat unreachable/);
  assert.deepEqual(JSON.parse(q(json, 'textarea').value), { q: 'mine' });
  assert.equal(last().plugin, 'echo'); // kept: a text input now, no choices
});

test('plugin source: a pending plugin list shows "Loading" and re-renders when it arrives', async () => {
  let resolve;
  let list = null;
  const pending = new Promise((r) => { resolve = r; });
  const context = { plugins: () => list || pending };
  const { root } = make(SRC, { kind: 'plugin', plugin: 'echo', node: 'sat' }, context);
  assert.ok(byPath(root, 'options').classList.contains('sf-loading'));
  list = PLUGINS;
  resolve(PLUGINS);
  await pending;
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(byPath(root, 'options').classList.contains('sf-plugin-options'));
});

test('optionsSchema maps plugin OPTIONS to leaves (aliases, string options, unknown types)', () => {
  const s = optionsSchema({
    a: { type: 'boolean', label: 'A' },
    b: { type: 'select', options: ['x', 'y'] },
    c: { type: 'weird', default: 'txt' },
    d: { type: 'weird', default: 3 },
    e: 'not a dict',
    f: { type: 'select' },
  });
  assert.equal(s.fields.a.type, 'bool');
  assert.deepEqual(s.fields.b.options, [{ value: 'x', label: 'x' }, { value: 'y', label: 'y' }]);
  assert.equal(s.fields.b.label, 'b');
  assert.equal(s.fields.c.type, 'string');
  assert.equal(s.fields.d.type, 'json');
  assert.equal(s.fields.e.type, 'json');
  assert.equal(s.fields.f.type, 'string'); // a select without options
});

test('errorPath reads the path at the start of app/config.py messages', () => {
  const cases = [
    ['request.url must be a string', 'request.url'],
    ['http source needs request.url', 'request.url'],
    ['command source needs cmd (string or list)', 'cmd'],
    ['merge source needs inputs (a non-empty list)', 'inputs'],
    ['inputs[0].source must be a string', 'inputs[0].source'],
    ['inputs[1].pick: unexpected character', 'inputs[1].pick'],
    ['inputs[0]: merge cannot include itself', 'inputs[0]'],
    ["every: invalid duration 'soon' (must be > 0)", 'every'],
    ['actions.toggle.refresh must be a boolean', 'actions.toggle.refresh'],
    ['kind must be one of http, command', 'kind'],
    ['node: merge runs on the node that defines it', 'node'],
    ['validation failed', null],
    ['object expected', null],
  ];
  for (const [msg, want] of cases) assert.equal(errorPath(msg), want, msg);
});

test('setErrors maps details onto the nearest field; the rest show at the top', () => {
  const schema = { ...SRC, fields: { ...SRC.fields, actions: { type: 'map', value: { type: 'json' }, label: 'Actions' } } };
  const { root, form } = make(schema, { id: 'x', kind: 'http', request: { url: 3 }, actions: { t: { refresh: 1 } } });
  const rest = form.setErrors([
    'request.url must be a string',
    'actions.t.refresh must be a boolean',
    'id must match ^[a-z]$',
    'something odd',
  ]);
  assert.deepEqual(rest, ['id must match ^[a-z]$', 'something odd']);
  const err = (p) => q(byPath(root, p), '.field-error');
  assert.equal(err('request.url').textContent, 'request.url must be a string');
  assert.equal(err('request.url').hidden, false);
  assert.ok(byPath(root, 'request.url').classList.contains('invalid'));
  assert.match(err('actions.t').textContent, /refresh must be a boolean/); // nearest: the map value
  const top = q(root, '.sf-errors');
  assert.equal(top.hidden, false);
  assert.deepEqual(walk(top, (e) => e.tagName === 'LI').map((e) => e.textContent), rest);
  form.setErrors([]);
  assert.equal(err('request.url').hidden, true);
  assert.equal(q(root, '.sf-errors').hidden, true);
});

test('setErrors opens the Advanced fold that holds an errored field', () => {
  const { root, form } = make(OBJ, { secret: 3 });
  const fold = q(root, '.sf-advanced');
  assert.ok(!fold.open);
  form.setErrors(['secret must be a string']);
  assert.equal(fold.open, true);
});

test('value() and setValue() round-trip; setValue re-renders without onChange', () => {
  const v = { id: 'r', kind: 'http', request: { url: 'u', method: 'POST' }, every: ['1m'], other: { x: [1, { y: null }] } };
  const { root, form, changes } = make(SRC, v);
  assert.deepEqual(form.value(), v);
  form.value().request.url = 'mutated';
  assert.deepEqual(form.value(), v, 'value() is a copy');
  const w = { id: 'r', kind: 'static', value: [1, 2] };
  form.setValue(w);
  assert.deepEqual(form.value(), w);
  assert.equal(changes.length, 0);
  assert.equal(q(byPath(root, 'kind'), '.field-select').value, 'static');
  assert.deepEqual(JSON.parse(q(byPath(root, 'value'), 'textarea').value), [1, 2]);
});

// ------------------------------------------------------------- the schema files

const SCHEMA_DIR = new URL('../../spec/schemas/', import.meta.url);
const schemaFiles = readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.json'));

function* nodes(node, where = '$') {
  yield [where, node];
  for (const [k, sub] of Object.entries(node.fields || {})) yield* nodes(sub, `${where}.${k}`);
  for (const k of ['item', 'value', 'of']) if (node[k] && typeof node[k] === 'object') yield* nodes(node[k], `${where}<${k}>`);
  for (const [v, vs] of Object.entries(node.variants || {})) {
    for (const [k, sub] of Object.entries(vs.fields || {})) yield* nodes(sub, `${where}{${v}}.${k}`);
  }
}

test('every schema file parses and uses only known types, levels, showIf and todo', () => {
  assert.ok(schemaFiles.includes('sources.json'));
  for (const f of schemaFiles) {
    const schema = JSON.parse(readFileSync(new URL(f, SCHEMA_DIR), 'utf8'));
    for (const [where, n] of nodes(schema)) {
      const at = `${f} ${where}`;
      assert.ok(TYPES.includes(n.type), `${at}: unknown type ${n.type}`);
      if (n.level !== undefined) assert.ok(['basic', 'advanced'].includes(n.level), at);
      if (n.todo !== undefined) assert.equal(n.todo, 'phase2', at);
      if (n.showIf !== undefined) assert.doesNotThrow(() => parse(n.showIf), at);
      if (n.type === 'select') assert.ok(Array.isArray(n.options) && n.options.length && n.options.every((o) => 'value' in o && typeof o.label === 'string'), at);
      if (n.type === 'object') assert.ok(n.fields && typeof n.fields === 'object', at);
      if (n.type === 'list') assert.ok(n.item, at);
      if (n.type === 'map') assert.ok(n.value, at);
      if (n.type === 'oneOf') assert.ok(typeof n.by === 'string' && Object.keys(n.variants || {}).length, at);
    }
  }
});

test('the sources schema renders every kind, and an existing source round-trips untouched', () => {
  const schema = JSON.parse(readFileSync(new URL('sources.json', SCHEMA_DIR), 'utf8'));
  const samples = [
    { id: 'a', kind: 'http', every: '60s', request: { url: 'https://x.test', headers: { A: 'b' } }, pick: '$.data' },
    { id: 'b', kind: 'command', cmd: ['ls', '-l'], parse: 'lines' },
    { id: 'c', kind: 'file', path: 'todo.md', format: 'md-checklist', actions: { toggle: { builtin: 'checklist.toggle' } } },
    { id: 'd', kind: 'static', value: { x: [1, 2] } },
    { id: 'e', kind: 'album', albums: ['photos'], recursive: true, order: 'random' },
    { id: 'f', kind: 'plugin', plugin: 'echo', options: { q: 1 }, node: 'sat', timeout: '5s' },
    { id: 'g', kind: 'merge', inputs: [{ source: 'a', label: 'A', pick: '$.items' }], dedupe: 'id', sort: { by: 'x', desc: true }, limit: 5 },
  ];
  for (const s of samples) {
    const { form, root } = make(schema, s, { plugins: () => PLUGINS, nodes: [], sources: [], albums: [{ value: 'photos', label: 'photos' }] });
    assert.deepEqual(form.value(), s, s.kind);
    assert.ok(byPath(root, 'kind'), s.kind);
  }
});

test('schemaform.js uses no innerHTML and no Chromium>106 APIs', () => {
  const src = readFileSync(new URL('../../app/ui/js/schemaform.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|toSorted|toReversed|groupBy|\.with\(|structuredClone|\.at\(/);
});
