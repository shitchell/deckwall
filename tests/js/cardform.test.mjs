// The card form (graphical config, Phase 3): spec/schemas/cards.json through
// schemaform.js, with the card widgets of cardeditor.js. Every fixture card
// (tests/fixtures/cards.json: shaped after real cards, placeholder text) round-trips
// untouched and with one field edited; every view has an options form that covers what
// the view reads; the focused overlay is sparse; columns keep their string form; the
// update cues are part of the one card object.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
const proto = Object.getPrototypeOf(doc.createElement('div'));
proto.addEventListener = function (type, fn) {
  ((this._listeners ??= {})[type] ??= []).push(fn);
};
proto.dispatchEvent = function (ev) {
  for (const fn of this._listeners?.[ev.type] || []) fn(ev);
  return true;
};
const fire = (node, type) => node.dispatchEvent({ type, preventDefault() {} });

const { schemaForm } = await import('../../app/ui/js/schemaform.js');
const cardEditors = await import('../../app/ui/js/cardeditor.js');
const { views } = await import('../../app/ui/js/views/index.js');

const SCHEMA = JSON.parse(readFileSync(new URL('../../spec/schemas/cards.json', import.meta.url), 'utf8'));
const FIXTURES = JSON.parse(readFileSync(new URL('../fixtures/cards.json', import.meta.url), 'utf8')).cards;
const DEMO_DIR = new URL('../../examples/demo/config/cards/', import.meta.url);
const DEMO = readdirSync(DEMO_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, DEMO_DIR), 'utf8')));
const ALL = [...DEMO, ...FIXTURES];

function walk(n, pred, out = []) {
  for (const c of n.children || []) {
    if (pred(c)) out.push(c);
    walk(c, pred, out);
  }
  return out;
}
const byPath = (root, p) => walk(root, (e) => e.getAttribute?.('data-path') === p)[0];
const byClass = (root, cls) => walk(root, (e) => e.classList?.contains(cls));
const q = (n, cls) => n.querySelector(cls);
const setText = (field, v, final = true) => {
  const input = q(field, '.field-text') || q(field, '.field-number') || q(field, 'textarea');
  input.value = v;
  fire(input, final ? 'change' : 'input');
};
const pick = (field, v) => {
  const sel = q(field, '.field-select');
  sel.value = v;
  fire(sel, 'change');
};
const CONTEXT = { sources: [{ value: 'todo', label: 'todo' }], cards: [], menus: [], dashboards: [], themes: [] };

function make(value, context = CONTEXT) {
  const changes = [];
  const form = schemaForm(SCHEMA, value, { onChange: (o) => changes.push(o), context });
  return { form, root: form.el, changes, last: () => changes[changes.length - 1] };
}

// ------------------------------------------------------------------ round trip

test('every demo and fixture card round-trips untouched (same JSON, same key order)', () => {
  assert.ok(ALL.length >= 30);
  for (const card of ALL) {
    const { form } = make(card);
    assert.equal(JSON.stringify(form.value()), JSON.stringify(card), card.id);
    assert.deepEqual(form.invalid(), [], `${card.id}: nothing half-built in an untouched card`);
  }
});

test('every card survives one edit with only that field changed', () => {
  for (const card of ALL) {
    const { root, last } = make(card);
    setText(byPath(root, 'title'), `${card.title ?? ''} (edited)`);
    const want = { ...card, title: `${card.title ?? ''} (edited)` };
    assert.equal(JSON.stringify(last()), JSON.stringify(want), card.id); // a new key goes at the end
  }
});

test('deep edits change only their own key: a column header, a focused column, a cue sound, a section column', () => {
  const sessions = FIXTURES.find((c) => c.id === 'sessions');
  let m = make(sessions);
  setText(byPath(m.root, 'options.columns[1].key'), 'title');
  const w1 = JSON.parse(JSON.stringify(sessions));
  w1.options.columns[1].key = 'title';
  assert.equal(JSON.stringify(m.last()), JSON.stringify(w1));
  m = make(sessions);
  setText(byPath(m.root, 'focused.options.columns[2].label'), 'Where');
  const w2 = JSON.parse(JSON.stringify(sessions));
  w2.focused.options.columns[2].label = 'Where';
  assert.equal(JSON.stringify(m.last()), JSON.stringify(w2));
  m = make(sessions);
  pick(byPath(m.root, 'cues.rules[0].sound'), 'chime');
  const w3 = JSON.parse(JSON.stringify(sessions));
  w3.cues.rules[0].sound = 'chime';
  assert.equal(JSON.stringify(m.last()), JSON.stringify(w3));
  const week = FIXTURES.find((c) => c.id === 'week');
  m = make(week);
  const sw = q(byPath(m.root, 'options.section.options.columns[0].strong'), '.field-switch');
  sw.checked = true;
  fire(sw, 'change');
  const w4 = JSON.parse(JSON.stringify(week));
  w4.options.section.options.columns[0].strong = true;
  assert.equal(JSON.stringify(m.last()), JSON.stringify(w4));
});

test('the preview hook: every edit emits the whole card (one object)', () => {
  const { root, changes } = make({ id: 'x', view: 'text', title: 'a' });
  setText(byPath(root, 'title'), 'ab', false);
  setText(byPath(root, 'title'), 'abc', false);
  assert.deepEqual(changes, [{ id: 'x', view: 'text', title: 'ab' }, { id: 'x', view: 'text', title: 'abc' }]);
});

// ------------------------------------------------------------------ every view

const VIEW_FILES = new URL('../../app/ui/js/views/', import.meta.url);

test('every registered view is in the View select and has an options def', () => {
  const names = Object.keys(views).sort();
  const opts = SCHEMA.fields.view.options.map((o) => o.value).sort();
  assert.deepEqual(opts, names);
  for (const v of names) assert.ok(SCHEMA.defs[`options.${v}`], `defs["options.${v}"]`);
  const section = SCHEMA.defs.section.fields.view.options.map((o) => o.value).sort();
  assert.deepEqual(section, names.filter((v) => v !== 'stack'), 'a section may be any view but stack');
  assert.deepEqual(SCHEMA.fields.focused.fields.view.options.map((o) => o.value).sort(), names);
});

test("every option a view reads (its OPTION_KEYS, and o.X / opts(card).X in its code) has a field", async () => {
  const nested = {
    table: [['COLUMN_KEYS', SCHEMA.defs.column.fields]],
    stack: [['SECTION_KEYS', SCHEMA.defs.section.fields]],
    counters: [['ITEM_KEYS', SCHEMA.defs['options.counters'].fields.items.item.fields], ['ITEM_KEYS', SCHEMA.defs['options.counters'].fields.tile.fields]],
    clock: [['ZONE_KEYS', SCHEMA.defs['options.clock'].fields.zones.item.fields]],
    kv: [['ROW_KEYS', SCHEMA.defs['options.kv'].fields.rows.item.fields]],
  };
  for (const [name, mod] of Object.entries(views)) {
    assert.ok(Array.isArray(mod.OPTION_KEYS), `${name}.js exports OPTION_KEYS`);
    const fields = SCHEMA.defs[`options.${name}`].fields;
    assert.deepEqual(Object.keys(fields).sort(), [...mod.OPTION_KEYS].sort(), `${name}: the options form has exactly the view's options`);
    const src = readFileSync(new URL(`${name}.js`, VIEW_FILES), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const read = new Set([...src.matchAll(/\bo\.([A-Za-z_]\w*)/g), ...src.matchAll(/opts\(card\)\.([A-Za-z_]\w*)/g)].map((m) => m[1]));
    for (const k of read) assert.ok(mod.OPTION_KEYS.includes(k), `${name}.js reads options.${k}, which OPTION_KEYS lacks`);
    for (const [exp, nf] of nested[name] || []) {
      assert.ok(Array.isArray(mod[exp]), `${name}.js exports ${exp}`);
      for (const k of mod[exp]) assert.ok(k in nf, `${name}: ${exp} ${k} has a field`);
    }
  }
});

test('every view option documented in a view header comment ("options.X") is in OPTION_KEYS', () => {
  for (const name of Object.keys(views)) {
    const head = readFileSync(new URL(`${name}.js`, VIEW_FILES), 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n');
    for (const m of head.matchAll(/options\.([A-Za-z_]\w*)/g)) {
      assert.ok(views[name].OPTION_KEYS.includes(m[1]), `${name}.js documents options.${m[1]}`);
    }
  }
});

test('the options form follows the view; a card in the middle of a view switch keeps its options', () => {
  const card = { id: 't', view: 'table', options: { columns: ['a'], sort: { by: 'a' }, empty: 'none' } };
  const { root, last } = make(card);
  assert.ok(byPath(root, 'options.columns'));
  pick(byPath(root, 'view'), 'list');
  assert.ok(byPath(root, 'options.checklist'), 'the list options show');
  assert.deepEqual(last().options, card.options, 'nothing is dropped');
  assert.match(q(byPath(root, 'options'), '.sf-other').textContent, /Other fields \(1\)/, 'columns move to Other fields');
});

test('a new card: pick a view, then its options; the reserved claude view shows as a custom value', () => {
  let m = make({ id: 'n' });
  assert.match(byPath(m.root, 'options').textContent, /Pick a view/);
  pick(byPath(m.root, 'view'), 'clock');
  fire(q(byPath(m.root, 'options.zones'), '.sf-add'), 'click');
  setText(byPath(m.root, 'options.zones[0].tz'), 'UTC');
  assert.deepEqual(m.last(), { id: 'n', view: 'clock', options: { zones: [{ tz: 'UTC' }] } });
  m = make({ id: 'claude', source: 'claude', view: 'claude' });
  assert.match(q(byPath(m.root, 'view'), '.field-select').textContent, /Custom: claude/);
});

// ------------------------------------------------------------------ columns

test('columns: a string column stays a string; "More options…" makes it an object; new columns are objects', () => {
  const card = { id: 'p', view: 'table', options: { columns: ['name', { key: 'since', type: 'ago' }] } };
  const { root, last } = make(card);
  setText(byPath(root, 'options.columns[0]'), 'title');
  assert.deepEqual(last().options.columns, ['title', { key: 'since', type: 'ago' }]);
  fire(q(byClass(root, 'sf-shorthand')[0], '.sf-more'), 'click');
  assert.deepEqual(last().options.columns[0], { key: 'title' });
  fire(byClass(byPath(root, 'options.columns'), 'sf-add').pop(), 'click'); // the list's own Add (last)
  pick(byPath(root, 'options.columns[2].type'), 'action');
  assert.ok(!byPath(root, 'options.columns[2].do').hidden, 'an action column shows Do');
  assert.ok(byPath(root, 'options.columns[2].key').hidden, 'and hides Key');
  assert.deepEqual(last().options.columns[2], { type: 'action' });
  assert.ok(byPath(root, 'options.columns[1].icons').hidden, 'icons only for icon columns');
  pick(byPath(root, 'options.columns[1].type'), 'icon');
  assert.ok(!byPath(root, 'options.columns[1].icons').hidden);
});

test('columns: drop is a switch plus an optional priority', () => {
  const { root, last } = make({ id: 'p', view: 'table', options: { columns: [{ key: 'host' }] } });
  const sw = q(byPath(root, 'options.columns[0].drop'), '.field-switch');
  sw.checked = true;
  fire(sw, 'change');
  assert.equal(last().options.columns[0].drop, true);
  setText(byPath(root, 'options.columns[0].drop#number'), '2');
  assert.deepEqual(last().options.columns[0], { key: 'host', drop: 2 });
});

test('a header label emptied is "" (a nameless header), not removed', () => {
  const { root, last } = make({ id: 'p', view: 'table', options: { columns: [{ key: 'a', label: 'A' }] } });
  setText(byPath(root, 'options.columns[0].label'), '');
  assert.deepEqual(last().options.columns[0], { key: 'a', label: '' });
});

// ------------------------------------------------------------------ focused overlay

test('focused: sparse (only the keys set are stored); the view defaults to the card\'s', () => {
  const card = { id: 'f', view: 'table', options: { columns: ['a', 'b'] } };
  const { root, last } = make(card);
  assert.ok(byPath(root, 'focused.options.columns'), "the overlay's options form is the card's view's");
  setText(byPath(root, 'focused.title'), 'Big');
  assert.deepEqual(last().focused, { title: 'Big' });
  pick(byPath(root, 'focused.view'), 'text');
  assert.deepEqual(last().focused, { title: 'Big', view: 'text' });
  assert.ok(byPath(root, 'focused.options.format'), 'the options follow the overlay view');
  pick(byPath(root, 'focused.view'), '');
  assert.deepEqual(last().focused, { title: 'Big' });
  assert.match(q(byPath(root, 'focused'), '.sf-overlay-hint').textContent, /lists replace/);
});

test("focused: \"Copy the card's columns\" fills the overlay's column list (tables and stack sections)", () => {
  const card = { id: 'f', view: 'table', options: { columns: ['a', { key: 'b', strong: true }], header: false } };
  let m = make(card);
  fire(q(byPath(m.root, 'focused'), '.sf-copy-columns'), 'click');
  assert.deepEqual(m.last().focused, { options: { columns: ['a', { key: 'b', strong: true }] } });
  assert.equal(q(byPath(m.root, 'focused'), '.sf-copy-columns'), null, 'gone once the overlay has columns');
  setText(byPath(m.root, 'focused.options.columns[0]'), 'z');
  assert.deepEqual(m.last().options.columns, card.options.columns, "the card's own columns are untouched");
  const week = FIXTURES.find((c) => c.id === 'week');
  m = make(week);
  fire(q(byPath(m.root, 'focused'), '.sf-copy-columns'), 'click');
  assert.deepEqual(m.last().focused, { options: { section: { options: { columns: week.options.section.options.columns } } } });
  assert.deepEqual(cardEditors.overlayColumns({ view: 'table', options: { columns: ['a'] } }, { view: 'text' }), null);
});

test('focused: Remove the overlay', () => {
  const { root, last } = make({ id: 'f', view: 'text', focused: { title: 'x' } });
  fire(q(byPath(root, 'focused'), '.sf-remove-overlay'), 'click');
  assert.deepEqual(last(), { id: 'f', view: 'text' });
});

// ------------------------------------------------------------------ chips and rules

test('an invalid chip `when` is reported by invalid() (Save refuses)', () => {
  const { root, form } = make({ id: 'c', view: 'text', chips: [{ text: 'x' }] });
  setText(byPath(root, 'chips[0].when'), 'data.n >');
  assert.equal(form.invalid().length, 1);
  assert.match(form.invalid()[0].problem, /invalid expression/);
});

test('server errors land on card fields: focused.view, cues.rules[0].when, size', () => {
  const card = FIXTURES.find((c) => c.id === 'sessions');
  const { root, form } = make(card);
  const rest = form.setErrors(['cues.rules[0].when: unexpected end', 'size must be one of s, w, t, l']);
  assert.deepEqual(rest, []);
  assert.match(byPath(root, 'cues.rules[0].when').textContent, /unexpected end/);
  assert.match(byPath(root, 'size').textContent, /size must be/);
});

// ------------------------------------------------------------------ cues

test('cues (Basic): an edit sets only its key; the first edit of a card without cues makes {sound}', () => {
  const { root, last } = make({ id: 'q', view: 'list' });
  pick(byPath(root, 'cues.sound'), 'ping');
  assert.deepEqual(last().cues, { sound: 'ping' });
  pick(byPath(root, 'cues.on'), 'added');
  pick(byPath(root, 'cues.highlight.style'), 'pulse');
  setText(byPath(root, 'cues.highlight.for'), '2m');
  setText(byPath(root, 'cues.toast'), ' {{row.key}} is new');
  assert.deepEqual(last().cues, { sound: 'ping', on: 'added', highlight: { style: 'pulse', for: '2m' }, toast: ' {{row.key}} is new' });
  fire(q(byPath(root, 'cues.watch'), '.sf-add'), 'click');
  setText(byPath(root, 'cues.watch[0]'), 'status');
  assert.deepEqual(last().cues.watch, ['status']);
  pick(byPath(root, 'cues.highlight.style'), '');
  assert.equal('highlight' in last().cues, false, 'highlight None removes it');
});

test('cues: an untouched Basic cues keeps its shape (numeric for, no mode) through other edits', () => {
  const card = FIXTURES.find((c) => c.id === 'counts');
  const { root, last } = make(card);
  pick(byPath(root, 'cues.sound'), 'pop');
  assert.deepEqual(last().cues, { ...card.cues, sound: 'pop' });
  assert.equal(q(byPath(root, 'cues.highlight.for'), '.field-text').value, '90');
});

test('cues: Basic -> Advanced fills in the compiled rule; Advanced -> Basic converts back', () => {
  const { root, last } = make({ id: 'q', view: 'list', cues: { on: 'changed', watch: ['a'], sound: 'ping', highlight: { style: 'badge' } } });
  fire(walk(byPath(root, 'cues'), (e) => e.getAttribute?.('data-mode') === 'advanced')[0], 'click');
  assert.deepEqual(last().cues, { mode: 'advanced', watch: ['a'], rules: [{ when: "change.kind == 'changed'", sound: 'ping', highlight: { style: 'badge' } }] });
  assert.ok(byPath(root, 'cues.rules[0].when'));
  fire(walk(byPath(root, 'cues'), (e) => e.getAttribute?.('data-mode') === 'basic')[0], 'click');
  assert.deepEqual(last().cues, { mode: 'basic', watch: ['a'], on: 'changed', sound: 'ping', highlight: { style: 'badge' } });
});

test('cues: Advanced rules Basic cannot show stay in Advanced, with a note', () => {
  const card = FIXTURES.find((c) => c.id === 'sessions');
  const { root, changes } = make(card);
  fire(walk(byPath(root, 'cues'), (e) => e.getAttribute?.('data-mode') === 'basic')[0], 'click');
  assert.equal(changes.length, 0);
  assert.match(q(byPath(root, 'cues'), '.sf-cues-note').textContent, /more than Basic can show/);
  assert.ok(byPath(root, 'cues.rules[1].when'));
});

test('cues: Remove cues; the sound preview goes to context.previewSound', () => {
  const played = [];
  const { root, last } = make({ id: 'q', view: 'list', cues: { sound: 'alert' } }, { ...CONTEXT, previewSound: (n) => played.push(n) });
  fire(q(byPath(root, 'cues'), '.cues-preview'), 'click');
  assert.deepEqual(played, ['alert']);
  fire(q(byPath(root, 'cues'), '.sf-remove-cues'), 'click');
  assert.deepEqual(last(), { id: 'q', view: 'list' });
});

test('cuesFromRules: one standard rule fits Basic; anything else does not', () => {
  const { cuesFromRules } = cardEditors;
  assert.deepEqual(cuesFromRules([{ when: "change.kind == 'changed'", sound: 'ping', highlight: { style: 'badge' } }]),
    { on: 'changed', sound: 'ping', highlight: { style: 'badge' } });
  assert.deepEqual(cuesFromRules([{ when: "change.kind == 'added'", highlight: { style: 'pulse', for: 120 } }]),
    { on: 'added', highlight: { style: 'pulse', for: 120 } });
  assert.equal(cuesFromRules([]), null);
  assert.equal(cuesFromRules([{ when: "change.kind == 'added'" }, { when: "change.kind == 'added'" }]), null);
  assert.equal(cuesFromRules([{ when: "row.state == 'x'", sound: 'ping' }]), null);
  assert.equal(cuesFromRules([{ when: "change.kind == 'added'", sound: 'boom' }]), null);
  assert.equal(cuesFromRules([{ when: "change.kind == 'added'", extra: 1 }]), null);
  assert.equal(cuesFromRules([{ when: "change.kind == 'added'", highlight: { style: 'tint', for: -1 } }]), null);
  assert.equal(cuesFromRules('nope'), null);
});

test('cardeditor.js uses no innerHTML and no Chromium>106 APIs', () => {
  const src = readFileSync(new URL('../../app/ui/js/cardeditor.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|toSorted|toReversed|groupBy|\.with\(|structuredClone|\.at\(|\.after\(/);
});

test("focused: unset switches and selects show the card's value; setting one stores only it", () => {
  const card = { id: 'f', view: 'table', options: { header: false, columns: ['a'] }, size: 'w' };
  const { root, last } = make(card);
  const sw = q(byPath(root, 'focused.options.header'), '.field-switch');
  assert.equal(sw.checked, false, "the card's header: false shows through");
  sw.checked = true;
  fire(sw, 'change');
  assert.deepEqual(last().focused, { options: { header: true } });
  assert.match(q(byPath(root, 'focused.view'), '.field-select').textContent, /Same as the card \(Table\)/);
});
