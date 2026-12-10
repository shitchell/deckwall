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

test('rule with `of`: a plain value gets its own control; "Add rule…" makes rule rows (editors.js), and back', () => {
  const { root, last } = make(SRC, { kind: 'http', every: '30s' });
  const every = () => byPath(root, 'every');
  const f = walk(every(), (e) => e.classList?.contains('field'))[0];
  assert.ok(f.classList.contains('field-duration'));
  assert.equal(q(f, '.field-text').value, '30s');
  fire(button(every(), '.sf-add-rule'), 'click');
  assert.deepEqual(last().every, ['30s', { value: '30s' }]);
  setText(byPath(root, 'every[1].when'), 'screen.on == false');
  setText(byPath(root, 'every[1].value'), '10m');
  assert.deepEqual(last().every, ['30s', { when: 'screen.on == false', value: '10m' }]);
  fire(button(every(), '.sf-single'), 'click'); // "Use a single value": the first plain value
  assert.equal(last().every, '30s');
  const g = make(SRC, { kind: 'http', every: ['5s'] });
  assert.equal(walk(byPath(g.root, 'every'), (e) => e.classList?.contains('sf-rule-row')).length, 1, 'a rule list opens as rows');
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

test('todo.providers: a plugin provider\'s own keys survive in a map value', () => {
  // The registry's todo.providers schema (a map of {kind, path}); a plugin provider
  // takes keys the form doesn't know (plan 2026-12-09-todo, Task 11).
  const reg = JSON.parse(readFileSync(new URL('../../spec/registry.json', import.meta.url), 'utf8'));
  const schema = reg.settings['todo.providers'].schema;
  const value = { text: { kind: 'text', path: '~/todo.md' }, jira: { kind: 'jira-todo', jql: 'assignee = me' } };
  const { root, form } = make(schema, value);
  setText(byPath(root, 'text.path'), 'todo.md');
  assert.deepEqual(form.value(), { text: { kind: 'text', path: 'todo.md' }, jira: { kind: 'jira-todo', jql: 'assignee = me' } });
  const others = walk(root, (e) => e.classList?.contains('sf-other'));
  assert.equal(others.length, 1); // only the jira row has unknown keys
  assert.deepEqual(JSON.parse(q(others[0], 'textarea').value), { jql: 'assignee = me' });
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

test('plugin source: a provider-only plugin (kind null, a todo PROVIDER) is not a source plugin choice', () => {
  const withProvider = [...PLUGINS, { kind: null, provider: 'jira-todo', options: {}, actions: [], file: '/p/jira.py', error: null }];
  const { root } = make(SRC, { kind: 'plugin' }, { nodes: [], plugins: () => withProvider });
  const pick = q(byPath(root, 'plugin'), '.field-select');
  assert.deepEqual([...pick.childNodes].map((o) => o.value), ['', 'echo', 'bare']);
});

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

// ------------------------------------------------------------- review fixes (Phase 1)

test('invalid(): a rejected edit is reported (path, label, problem) and value() keeps no guess', () => {
  const schema = {
    type: 'object',
    fields: {
      body: { type: 'json', label: 'Body' },
      limit: { type: 'number', label: 'Limit', min: 1 },
      every: { type: 'duration', label: 'Every' },
    },
  };
  const { root, form } = make(schema, { body: { a: 1 }, limit: 5, every: 30, x: 1 });
  assert.deepEqual(form.invalid(), []);
  const ta = q(byPath(root, 'body'), 'textarea');
  ta.value = '{"a": 2,';
  fire(ta, 'change');
  setText(byPath(root, 'limit'), '0');
  const bad = form.invalid();
  assert.deepEqual(bad.map((b) => [b.path, b.label]), [['body', 'Body'], ['limit', 'Limit']]);
  assert.match(bad[0].problem, /not valid JSON/);
  setText(byPath(root, 'every'), '45'); // a bare number is seconds
  assert.equal(form.value().every, 45);
  ta.value = '{"a": 2}';
  fire(ta, 'change');
  setText(byPath(root, 'limit'), '');
  assert.deepEqual(form.invalid(), []);
  assert.deepEqual(form.value(), { body: { a: 2 }, every: 45, x: 1 }); // limit emptied: removed
  const other = q(q(root, '.sf-other'), 'textarea');
  other.value = '{"x": ';
  fire(other, 'change');
  assert.deepEqual(form.invalid().map((b) => b.label), ['Other fields']);
});

test('invalid(): a map key that could not be renamed or added counts too', () => {
  const schema = { type: 'object', fields: { headers: { type: 'map', label: 'Headers', keyLabel: 'Header', value: { type: 'string' } } } };
  const { root, form } = make(schema, { headers: { A: '1', B: '2' } });
  const key = q(walk(byPath(root, 'headers'), (e) => e.getAttribute?.('data-key') === 'A')[0], '.sf-key');
  key.value = 'B';
  fire(key, 'change');
  assert.deepEqual(form.invalid().map((b) => b.label), ['Header']);
});

test('setErrors: a message for a field hidden by showIf goes to the top list', () => {
  const { root, form } = make(SRC, { kind: 'static', value: 1, every: '30s' });
  assert.equal(visible(byPath(root, 'every')), false);
  const rest = form.setErrors(["every: invalid duration 'x' (must be > 0)"]);
  assert.deepEqual(rest, ["every: invalid duration 'x' (must be > 0)"]);
  assert.equal(q(root, '.sf-errors').hidden, false);
});

test('a hidden field that still has a value is flagged, with a way to remove it', () => {
  const { root, form, last } = make(SRC, { kind: 'http', request: { url: 'u' }, every: '30s' });
  assert.equal(q(root, '.sf-hidden-set').hidden, true);
  const kind = q(byPath(root, 'kind'), '.field-select');
  kind.value = 'static';
  fire(kind, 'change');
  const note = q(root, '.sf-hidden-set');
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /Every/);
  fire(q(note, '.sf-remove-hidden'), 'click');
  assert.equal('every' in last(), false);
  assert.equal('every' in form.value(), false);
  assert.equal(q(root, '.sf-hidden-set').hidden, true);
});

test('an absent json field with no default is an empty box, not "null"', () => {
  const { root, form } = make(SRC, { kind: 'static' });
  assert.equal(q(byPath(root, 'value'), 'textarea').value, '');
  assert.deepEqual(form.value(), { kind: 'static' });
});

test('a late plugin list replaces only its placeholders: other fields keep their elements', async () => {
  let resolve;
  let list = null;
  const pending = new Promise((r) => { resolve = r; });
  const { root } = make(SRC, { kind: 'plugin', plugin: 'echo', node: 'sat', every: '5s' }, { plugins: () => list || pending });
  const every = byPath(root, 'every');
  list = PLUGINS;
  resolve(PLUGINS);
  await pending;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(byPath(root, 'every'), every, 'not re-rendered');
  assert.ok(byPath(root, 'options').classList.contains('sf-plugin-options'));
  assert.ok(q(byPath(root, 'plugin'), '.field-select'));
});

test('oneOf: a discriminator naming an Object.prototype key is just unknown', () => {
  const { root, form } = make(SRC, { kind: 'constructor', x: 1 });
  assert.match(q(byPath(root, 'kind'), '.field-select').textContent, /Custom: constructor/);
  assert.deepEqual(form.value(), { kind: 'constructor', x: 1 });
});

test('switchVariant keeps keys the new variant also declares', () => {
  const schema = {
    type: 'oneOf', by: 'view',
    variants: {
      table: { fields: { options: { type: 'json' }, cols: { type: 'json' } } },
      list: { fields: { options: { type: 'json' } } },
    },
  };
  const { root, form } = make(schema, { view: 'table', options: { a: 1 }, cols: [1] });
  const sel = q(byPath(root, 'view'), '.field-select');
  sel.value = 'list';
  fire(sel, 'change');
  assert.deepEqual(form.value(), { view: 'list', options: { a: 1 } });
});

test('a string with a non-empty default can be set to ""', () => {
  const schema = { type: 'object', fields: { q: { type: 'string', label: 'Q', default: 'all' }, r: { type: 'string', label: 'R', default: '' } } };
  const { root, last } = make(schema, {});
  setText(byPath(root, 'q'), '');
  assert.equal(last().q, '');
  setText(byPath(root, 'r'), 'x');
  setText(byPath(root, 'r'), '');
  assert.equal('r' in last(), false); // the default is "" anyway: unset
});

test('a map-key rename during a pointer press re-renders after the click, not before', () => {
  const schema = { type: 'object', fields: { headers: { type: 'map', label: 'Headers', value: { type: 'string' } } } };
  const { root, last } = make(schema, { headers: { A: '1', B: '2' } });
  const rowB = walk(byPath(root, 'headers'), (e) => e.getAttribute?.('data-key') === 'B')[0];
  const removeB = q(rowB, '.sf-remove');
  const key = q(walk(byPath(root, 'headers'), (e) => e.getAttribute?.('data-key') === 'A')[0], '.sf-key');
  fire(root, 'pointerdown');
  key.value = 'C';
  fire(key, 'change'); // the blur of the press
  assert.equal(walk(byPath(root, 'headers'), (e) => e === rowB).length, 1, 'B row still there');
  fire(removeB, 'click');
  assert.deepEqual(last().headers, { C: '1' });
});

// ------------------------------------------------------------- the schema files

const SCHEMA_DIR = new URL('../../spec/schemas/', import.meta.url);
const schemaFiles = readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.json'));

// The same checks as app/schemas.py check(): known types and levels; allowed keys
// per type; every structure has its keys; select defaults among the options; showIf
// parses and names only keys of its object; pluginOptions.plugin names a sibling.
const COMMON_KEYS = ['type', 'label', 'help', 'level', 'required', 'showIf', 'hidden', 'rerender', 'placeholder', 'nullable', 'default', 'readOnly', 'readOnlyIf', '$comment'];
const FLAGS = ['refRoot', 'readOnly', 'blank', 'multiline', 'optional', 'now'];
const RULE_OF = ['color', 'size', 'font', 'image', 'blur', 'number', 'select', 'bool', 'duration', 'json', 'string',
  'node', 'plugin', 'source', 'album', 'dashboard', 'theme', 'card', 'menu', 'template', 'icon', 'expr'];
const TYPE_KEYS = {
  select: ['options'], font: ['options'], number: ['min', 'max', 'step', 'unit'], size: ['units', 'min', 'max', 'step'],
  rule: ['of', 'choices'], object: ['fields', 'shorthand', 'optional', 'addLabel'], list: ['item', 'addLabel', 'summary'], map: ['value', 'keyLabel', 'keyOptions'],
  expr: ['now', 'snippets'],
  oneOf: ['by', 'byLabel', 'byHelp', 'variants', 'fields'], pluginOptions: ['plugin'], ref: ['ref', 'refRoot'],
  string: ['blank'], template: ['multiline'], boolOrNumber: ['numberLabel', 'min', 'max', 'step'], overlay: ['fields'],
};
const VARIANT_KEYS = ['label', 'help', 'fields', '$comment'];

function exprRoots(n, out = new Set()) {
  if (Array.isArray(n)) { n.forEach((x) => exprRoots(x, out)); return out; }
  if (!n || typeof n !== 'object' || !('kind' in n)) return out;
  if (n.kind === 'path') { out.add(n.a[0]); return out; }
  for (const k of ['a', 'b', 'c']) exprRoots(n[k], out);
  return out;
}

/** The checks for a whole file: `defs` (root only) are checked as nodes of their own. */
function problems(schema) {
  const out = [];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return ['$: not an object'];
  const { defs = {}, ...root } = schema;
  if (!defs || typeof defs !== 'object' || Array.isArray(defs)) out.push('$: defs must be an object');
  const D = defs && typeof defs === 'object' ? defs : {};
  nodeProblems(root, '$', new Set(), out, D);
  for (const [name, d] of Object.entries(D)) nodeProblems(d, `$defs.${name}`, new Set(), out, D);
  out.push(...refCycles(D));
  return out;
}

/** Static refs a node reaches without going through a list item or a map value. */
function staticRefs(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'ref' && typeof node.ref === 'string' && !/\{/.test(node.ref)) out.add(node.ref);
  for (const f of Object.values(node.fields || {})) staticRefs(f, out);
  for (const v of Object.values(node.variants || {})) for (const f of Object.values(v?.fields || {})) staticRefs(f, out);
  return out;
}

/** "ref cycle: a -> b -> a" for each cycle of defs (a form would recurse forever). */
function refCycles(defs) {
  const out = [];
  const seen = new Set();
  const visit = (name, stack) => {
    if (stack.includes(name)) {
      const cyc = [...stack.slice(stack.indexOf(name)), name];
      const key = [...cyc].slice(0, -1).sort().join(',');
      if (!seen.has(key)) { seen.add(key); out.push(`$defs.${name}: ref cycle: ${cyc.join(' -> ')}`); }
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(defs, name)) return;
    for (const r of staticRefs(defs[name])) visit(r, [...stack, name]);
  };
  for (const name of Object.keys(defs)) visit(name, []);
  return out;
}

function nodeProblems(node, where, siblings, out, defs) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) { out.push(`${where}: not an object`); return out; }
  const t = node.type;
  if (!TYPES.includes(t)) { out.push(`${where}: unknown type ${t}`); return out; }
  const allowed = [...COMMON_KEYS, ...(TYPE_KEYS[t] || [])];
  for (const k of Object.keys(node)) if (!allowed.includes(k)) out.push(`${where}: unknown key '${k}'`);
  if (node.level !== undefined && !['basic', 'advanced'].includes(node.level)) out.push(`${where}: level`);
  for (const key of ['showIf', 'readOnlyIf']) {
    if (node[key] === undefined) continue;
    try {
      for (const name of exprRoots(parse(node[key]))) if (!siblings.has(name)) out.push(`${where}: ${key} names unknown key '${name}'`);
    } catch (e) { out.push(`${where}: ${key}: ${e.message}`); }
  }
  for (const f of FLAGS) if (node[f] !== undefined && typeof node[f] !== 'boolean') out.push(`${where}: ${f} must be true or false`);
  const fieldsOf = (fields, w, keys) => {
    if (!fields || typeof fields !== 'object') return out.push(`${w}: fields`);
    const sib = keys || new Set(Object.keys(fields));
    for (const [k, sub] of Object.entries(fields)) nodeProblems(sub, `${w}.${k}`, sib, out, defs);
  };
  if (t === 'expr' && node.snippets !== undefined && !(Array.isArray(node.snippets)
    && node.snippets.every((x) => Array.isArray(x) && x.length === 2 && x.every((y) => typeof y === 'string')))) out.push(`${where}: snippets must be [[expression, label], ...]`);
  if (t === 'select') {
    const ok = Array.isArray(node.options) && node.options.length && node.options.every((o) => o && 'value' in o && typeof o.label === 'string');
    if (!ok) out.push(`${where}: options`);
    else if ('default' in node && !node.options.some((o) => o.value === node.default)) out.push(`${where}: default '${node.default}' is not one of its options`);
  } else if (t === 'object' || t === 'overlay') {
    if (!node.fields) out.push(`${where}: ${t} needs fields`); else fieldsOf(node.fields, where);
    if (node.shorthand !== undefined && !(node.fields && Object.prototype.hasOwnProperty.call(node.fields, node.shorthand))) out.push(`${where}: shorthand names no field '${node.shorthand}'`);
  } else if (t === 'list') {
    if (node.summary !== undefined && !(Array.isArray(node.summary) && node.summary.every((x) => typeof x === 'string'))) out.push(`${where}: summary must be a list of field names`);
    if (!node.item) out.push(`${where}: list needs item`); else nodeProblems(node.item, `${where}<item>`, new Set(), out, defs);
  } else if (t === 'map') {
    if (node.keyOptions !== undefined && !(Array.isArray(node.keyOptions) && node.keyOptions.length
      && node.keyOptions.every((o) => o && typeof o === 'object' && 'value' in o && typeof o.label === 'string'))) out.push(`${where}.keyOptions: options`);
    if (!node.value) out.push(`${where}: map needs value`); else nodeProblems(node.value, `${where}<value>`, new Set(), out, defs);
  } else if (t === 'oneOf') {
    if (typeof node.by !== 'string') out.push(`${where}: by`);
    const variants = node.variants && typeof node.variants === 'object' ? node.variants : {};
    if (!Object.keys(variants).length) out.push(`${where}: variants`);
    const keys = new Set([node.by, ...Object.keys(node.fields || {})]);
    for (const v of Object.values(variants)) if (v && v.fields) Object.keys(v.fields).forEach((k) => keys.add(k));
    for (const [name, v] of Object.entries(variants)) {
      for (const k of Object.keys(v || {})) if (!VARIANT_KEYS.includes(k)) out.push(`${where}{${name}}: unknown key '${k}'`);
      if (!v || !v.fields) out.push(`${where}{${name}}: a variant needs fields`); else fieldsOf(v.fields, `${where}{${name}}`, keys);
    }
    fieldsOf(node.fields || {}, where, keys);
  } else if (t === 'pluginOptions') {
    if (typeof node.plugin !== 'string') out.push(`${where}: plugin`);
    else if (!siblings.has(node.plugin)) out.push(`${where}: plugin names no sibling '${node.plugin}'`);
  } else if (t === 'rule' && node.of) {
    if (!node.of || !RULE_OF.includes(node.of.type)) out.push(`${where}: of must be a leaf schema`);
    else nodeProblems(node.of, `${where}<of>`, siblings, out, defs);
  } else if (t === 'ref') {
    if (typeof node.ref !== 'string' || !node.ref) out.push(`${where}: ref needs ref (a def name)`);
    else {
      const keys = [...node.ref.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      for (const k of keys) if (!siblings.has(k)) out.push(`${where}: ref names unknown key '${k}'`);
      if (!keys.length && !Object.prototype.hasOwnProperty.call(defs, node.ref)) out.push(`${where}: ref names no def '${node.ref}'`);
    }
  }
  return out;
}

test('every schema file parses and passes the checks (the twin of app/schemas.py check())', () => {
  assert.ok(schemaFiles.includes('sources.json'));
  for (const f of schemaFiles) {
    const schema = JSON.parse(readFileSync(new URL(f, SCHEMA_DIR), 'utf8'));
    assert.deepEqual(problems(schema), [], f);
  }
});

test('the schema checks catch typos and dangling names', () => {
  const obj = (fields) => ({ type: 'object', fields });
  const cases = [
    [{ type: 'oneOf', by: 'kind', variants: { x: { feilds: { a: { type: 'string' } } } } }, "unknown key 'feilds'"],
    [{ type: 'oneOf', by: 'kind', variants: { x: { label: 'X' } } }, 'a variant needs fields'],
    [obj({ a: { type: 'string', showif: 'b' } }), "unknown key 'showif'"],
    [obj({ a: { type: 'string', lable: 'A' } }), "unknown key 'lable'"],
    [obj({ a: { type: 'string', requried: true } }), "unknown key 'requried'"],
    [obj({ a: { type: 'select', default: 'z', options: [{ value: 'x', label: 'X' }] } }), "default 'z' is not one of its options"],
    [obj({ o: { type: 'pluginOptions', plugin: 'plugn' } }), "no sibling 'plugn'"],
    [obj({ a: { type: 'string', showIf: "knd == 'x'" } }), "unknown key 'knd'"],
    [obj({ a: { type: 'nope' } }), 'unknown type'],
    [obj({ a: { type: 'string', todo: 'phase2' } }), "unknown key 'todo'"],
    [obj({ a: { type: 'rule', of: { type: 'list', item: { type: 'string' } } } }), 'of must be a leaf schema'],
    [obj({ a: { type: 'object', fields: {}, optional: 'yes' } }), 'optional must be true or false'],
    [obj({ a: { type: 'map', value: { type: 'string' }, keyOptions: ['x'] } }), 'keyOptions: options'],
    [obj({ a: { type: 'expr', snippets: ['x'] } }), 'snippets must be'],
    [obj({ a: { type: 'expr', now: 0 } }), 'now must be true or false'],
    [obj({ a: { type: 'list', item: { type: 'string' }, optional: true } }), "unknown key 'optional'"],
  ];
  for (const [schema, want] of cases) assert.match(problems(schema).join('; '), new RegExp(want.replace(/[()[\]{}]/g, '\\$&')), JSON.stringify(schema));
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
  // APIs beyond Chromium 106 (structuredClone and .at() exist there, so they are allowed).
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|toSorted|toReversed|groupBy|\.with\(/);
});

// ------------------------------------------------------------- Phase 3 additions

test('ref: a static ref builds its def (overrides from the ref node win)', () => {
  const schema = {
    type: 'object',
    fields: { a: { type: 'ref', ref: 'thing', label: 'A thing' } },
    defs: { thing: { type: 'object', label: 'Thing', fields: { n: { type: 'number', label: 'N' } } } },
  };
  const { root, last } = make(schema, { a: { n: 1 } });
  const box = byPath(root, 'a');
  assert.equal(q(box, 'legend').textContent, 'A thing');
  setText(byPath(root, 'a.n'), '2');
  assert.deepEqual(last(), { a: { n: 2 } });
});

test('ref: a dynamic ref follows a sibling key (re-rendered when it changes); refRoot falls back to the root', () => {
  const defs = {
    'opt.x': { type: 'object', fields: { xa: { type: 'string', label: 'XA' } } },
    'opt.y': { type: 'object', fields: { yb: { type: 'bool', label: 'YB' } } },
  };
  const view = { type: 'select', label: 'View', rerender: true, options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }] };
  const schema = {
    type: 'object',
    defs,
    fields: {
      view,
      options: { type: 'ref', ref: 'opt.{view}', label: 'Options' },
      over: { type: 'object', label: 'Over', fields: { view: { ...view, placeholder: 'Same' }, options: { type: 'ref', ref: 'opt.{view}', refRoot: true, label: 'Options' } } },
    },
  };
  const { root, last, form } = make(schema, { view: 'x', options: { xa: 'q' }, over: {} });
  assert.ok(byPath(root, 'options.xa'));
  assert.ok(byPath(root, 'over.options.xa'), 'the overlay falls back to the root view');
  const sel = q(byPath(root, 'view'), '.field-select');
  sel.value = 'y';
  fire(sel, 'change');
  assert.ok(byPath(root, 'options.yb'), 'the options form follows the view');
  assert.ok(byPath(root, 'over.options.yb'));
  assert.deepEqual(last().options, { xa: 'q' }, 'the old keys are kept (shown under Other fields)');
  assert.match(q(byPath(root, 'options'), '.sf-other').textContent, /Other fields \(1\)/);
  // No def: JSON with a note; no view: a hint
  form.setValue({ view: 'z', options: { k: 1 } });
  assert.match(q(byPath(root, 'options'), '.sf-note').textContent, /No form for view "z"/);
  form.setValue({ options: { k: 1 } });
  assert.match(q(byPath(root, 'options'), '.sf-note').textContent, /Pick a view/);
  assert.deepEqual(form.value(), { options: { k: 1 } });
});

test('object shorthand: a string value stays a string until "More options…"', () => {
  const col = { type: 'object', label: 'Column', shorthand: 'key', fields: { key: { type: 'string', label: 'Key' }, strong: { type: 'bool', label: 'Bold' } } };
  const schema = { type: 'object', fields: { cols: { type: 'list', item: col } } };
  const { root, last, form } = make(schema, { cols: ['name', { key: 'age', strong: true }] });
  assert.deepEqual(form.value(), { cols: ['name', { key: 'age', strong: true }] });
  setText(byPath(root, 'cols[0]'), 'title');
  assert.deepEqual(last().cols, ['title', { key: 'age', strong: true }]);
  fire(q(byPath(root, 'cols').querySelector('.sf-shorthand'), '.sf-more'), 'click');
  assert.deepEqual(last().cols[0], { key: 'title' });
  assert.ok(byPath(root, 'cols[0].strong'));
});

test('select with boolean options: false round-trips as a boolean', () => {
  const schema = { type: 'object', fields: { focus: { type: 'select', default: 'expand', options: [{ value: 'expand', label: 'E' }, { value: 'magnify', label: 'M' }, { value: false, label: 'No' }] } } };
  const { root, last, form } = make(schema, { focus: false });
  assert.deepEqual(form.value(), { focus: false });
  const sel = q(byPath(root, 'focus'), '.field-select');
  sel.value = 'magnify';
  fire(sel, 'change');
  assert.equal(last().focus, 'magnify');
  sel.value = [...sel.children].find((o) => o.textContent === 'No').value;
  fire(sel, 'change');
  assert.equal(last().focus, false);
});

test('readOnly leaves are disabled; blank strings keep "" when emptied; template multiline is a text box', () => {
  const schema = {
    type: 'object',
    fields: {
      id: { type: 'string', readOnly: true },
      label: { type: 'string', blank: true },
      tpl: { type: 'template', multiline: true },
    },
  };
  const { root, last } = make(schema, { id: 'a', label: 'L', tpl: 'x' });
  assert.equal(q(byPath(root, 'id'), '.field-text').disabled, true);
  setText(byPath(root, 'label'), '');
  assert.equal(last().label, '');
  assert.equal(q(byPath(root, 'tpl'), 'textarea').value, 'x');
});

test('boolOrNumber: a switch, then an optional number (true when empty)', () => {
  const schema = { type: 'object', fields: { drop: { type: 'boolOrNumber', label: 'Drop', numberLabel: 'Priority', min: 1 } } };
  const { root, last, form } = make(schema, {});
  const sw = () => q(byPath(root, 'drop'), '.field-switch');
  assert.equal(sw().checked, false);
  sw().checked = true;
  fire(sw(), 'change');
  assert.equal(last().drop, true);
  setText(byPath(root, 'drop#number'), '2');
  assert.equal(last().drop, 2);
  setText(byPath(root, 'drop#number'), '');
  assert.equal(last().drop, true);
  sw().checked = false;
  fire(sw(), 'change');
  assert.equal('drop' in last(), false);
  form.setValue({ drop: 3 });
  assert.equal(sw().checked, true);
  assert.equal(q(byPath(root, 'drop#number'), '.field-number').value, '3');
});

test('the Phase 3 schema checks: ref names, shorthand, defs', () => {
  const obj = (fields, extra = {}) => ({ type: 'object', fields, ...extra });
  const cases = [
    [obj({ a: { type: 'ref', ref: 'nope' } }, { defs: {} }), "ref names no def 'nope'"],
    [obj({ a: { type: 'ref', ref: 'x.{vew}' } }, { defs: {} }), "ref names unknown key 'vew'"],
    [obj({ a: { type: 'ref' } }), 'ref needs ref'],
    [obj({ a: { type: 'string' } }, { shorthand: 'b' }), "shorthand names no field 'b'"],
    [obj({ a: { type: 'object', fields: {}, defs: {} } }), "unknown key 'defs'"],
    [obj({}, { defs: { d: { type: 'bad' } } }), '$defs.d: unknown type'],
  ];
  for (const [schema, want] of cases) assert.match(problems(schema).join('; '), new RegExp(want.replace(/[()[\]{}$.]/g, '\\$&')), JSON.stringify(schema));
  assert.deepEqual(problems(obj({ v: { type: 'string' }, a: { type: 'ref', ref: 'x.{v}' }, b: { type: 'ref', ref: 'd' } }, { defs: { d: { type: 'string' } } })), []);
});

// ------------------------------------------------------------- Phase 3 review fixes

test('a self-referencing def does not crash the form: past the depth limit it is JSON', () => {
  const s1 = { type: 'object', fields: { a: { type: 'ref', ref: 'a' } }, defs: { a: { type: 'ref', ref: 'a' } } };
  const f1 = schemaForm(s1, { a: 1 });
  assert.deepEqual(f1.value(), { a: 1 });
  const s2 = { type: 'object', fields: { n: { type: 'ref', ref: 'node' } }, defs: { node: { type: 'object', fields: { child: { type: 'ref', ref: 'node' } } } } };
  const f2 = schemaForm(s2, {});
  assert.ok(walk(f2.el, (e) => e.classList?.contains('sf-ref-deep')).length >= 1);
});

test('the checks catch static ref cycles (not through a list or map) and bad flag values', () => {
  const obj = (fields, extra = {}) => ({ type: 'object', fields, ...extra });
  const cases = [
    [obj({ a: { type: 'ref', ref: 'a' } }, { defs: { a: { type: 'ref', ref: 'a' } } }), "ref cycle: a -> a"],
    [obj({ n: { type: 'ref', ref: 'node' } }, { defs: { node: obj({ c: { type: 'ref', ref: 'node' } }) } }), 'ref cycle: node -> node'],
    [obj({ a: { type: 'ref', ref: 'x', refRoot: 'yes' } }, { defs: { x: { type: 'string' } } }), 'refRoot must be true or false'],
    [obj({ a: { type: 'string', readOnly: 1 } }), 'readOnly must be true or false'],
    [obj({ a: { type: 'string', blank: 'y' } }), 'blank must be true or false'],
    [obj({ a: { type: 'template', multiline: 0 } }), 'multiline must be true or false'],
    [obj({ a: { type: 'string', readOnlyIf: 'b ==' } }), 'readOnlyIf'],
    [obj({ a: { type: 'string', readOnlyIf: 'zz' } }), "readOnlyIf names unknown key 'zz'"],
  ];
  for (const [schema, want] of cases) assert.match(problems(schema).join('; '), new RegExp(want.replace(/[()[\]{}$.>-]/g, '\\$&')), JSON.stringify(schema));
  // a tree through a list is fine (finite: rows exist only for values)
  assert.deepEqual(problems(obj({ t: { type: 'ref', ref: 'tree' } }, { defs: { tree: obj({ kids: { type: 'list', item: { type: 'ref', ref: 'tree' } } }) } })), []);
});

test('getIn / setIn never walk __proto__, constructor or prototype (a satellite could name them)', async () => {
  const { getIn, setIn } = await import('../../app/ui/js/schemaform.js');
  const o = {};
  setIn(o, ['__proto__', 'polluted'], 1);
  setIn(o, ['constructor', 'prototype', 'polluted'], 1);
  setIn(o, ['a', '__proto__'], { polluted: 1 });
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(getIn(o, ['__proto__']), undefined);
  assert.equal(getIn({ a: 1 }, ['constructor']), undefined);
  setIn(o, ['x', 'y'], 2);
  assert.equal(getIn(o, ['x', 'y']), 2);
  // A schema with a __proto__ field (JSON.parse makes it an own key) pollutes nothing.
  const { schemaForm } = await import('../../app/ui/js/schemaform.js');
  const schema = JSON.parse('{"type": "object", "fields": {"__proto__": {"type": "string", "label": "x"}}}');
  const form = schemaForm(schema, JSON.parse('{"__proto__": {"polluted": "yes"}}'), {});
  form.value();
  assert.equal({}.polluted, undefined);
});
