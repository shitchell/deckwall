// The Phase 4 forms (graphical config): spec/schemas/{dashboards,menus,webhooks,themes}.json
// through schemaform.js, and the registry `schema`s of the json settings (chrome, nodes,
// open.command, server.allowedHosts) through schemaField. Every fixture
// (tests/fixtures/<kind>.json, shaped after real objects with placeholder names, plus the
// demo's) round-trips byte for byte untouched and with one field edited; the new widgets
// (layouts, themeVars, textOrJson) and schema keys (object `optional`, map `keyOptions`,
// structural `readOnly`, expr `now`/`snippets`) behave.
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

const { schemaForm, schemaField } = await import('../../app/ui/js/schemaform.js');
const registry = await import('../../app/ui/js/registry.js');

const read = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const REG = read('../../spec/registry.json');
registry.use(JSON.parse(JSON.stringify(REG)));
const SCHEMA = Object.fromEntries(['dashboards', 'menus', 'webhooks', 'themes'].map((k) => [k, read(`../../spec/schemas/${k}.json`)]));
const fixtures = (kind) => read(`../fixtures/${kind}.json`)[kind];
const demo = (kind) => {
  const dir = new URL(`../../examples/demo/config/${kind}/`, import.meta.url);
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
  } catch {
    return [];
  }
};
const ALL = {
  dashboards: [...demo('dashboards'), ...fixtures('dashboards')],
  menus: fixtures('menus'),
  webhooks: fixtures('webhooks'),
  themes: fixtures('themes'),
};
const CONTEXT = {
  cards: ['photos', 'btc', 'clock', 'notes', 'load'].map((v) => ({ value: v, label: v })),
  themes: ['midnight', 'glass'].map((v) => ({ value: v, label: v })),
  menus: [], dashboards: [], sources: [],
};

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
const click = (n) => fire(n, 'click');

function openAll(root) {
  for (let n = 0; n < 20; n++) {
    const shut = byClass(root, 'sf-fold-row').filter((d) => !d.open);
    if (!shut.length) return;
    for (const d of shut) {
      d.open = true;
      fire(d, 'toggle');
    }
  }
}

function make(kind, value, context = CONTEXT) {
  const changes = [];
  const form = schemaForm(SCHEMA[kind], value, { onChange: (o) => changes.push(o), context });
  openAll(form.el);
  return { form, root: form.el, changes, last: () => changes[changes.length - 1] };
}

// ------------------------------------------------------------------ round trip

const EDIT = { dashboards: 'title', menus: 'title', webhooks: 'url', themes: 'label' };

for (const kind of Object.keys(ALL)) {
  test(`${kind}: every fixture round-trips untouched (same JSON, same key order)`, () => {
    assert.ok(ALL[kind].length >= 5, kind);
    for (const obj of ALL[kind]) {
      const { form } = make(kind, obj);
      assert.equal(JSON.stringify(form.value()), JSON.stringify(obj), obj.id);
      assert.deepEqual(form.invalid(), [], `${obj.id}: nothing half-built when untouched`);
    }
  });

  test(`${kind}: one edit changes only that field`, () => {
    const key = EDIT[kind];
    for (const obj of ALL[kind]) {
      const { root, last } = make(kind, obj);
      const next = `${obj[key] ?? ''}x`;
      setText(byPath(root, key), next);
      const want = { ...obj, [key]: next };
      assert.equal(JSON.stringify(last()), JSON.stringify(want), obj.id);
    }
  });
}

// Fixture fields that hold arbitrary JSON on purpose (docs/graphical-config-audit.md):
// unknown keys ("Other fields"), an unknown action, and JSON bodies.
const JSON_OK = {
  'dashboards/odd': ['#other'],
  'menus/odd': ['items[1].do', 'items[2]#other', '#other'],
  'webhooks/json-body': ['body'],
  'webhooks/list-body': ['body', '#other'],
  'themes/custom-var': ['#other'],
};

test('the JSON tab is never needed: no fixture shows a JSON box (misfit, JSON leaf or "Other fields") but the listed exceptions', () => {
  for (const kind of Object.keys(ALL)) {
    for (const obj of ALL[kind]) {
      const { root } = make(kind, obj);
      const boxes = walk(root, (e) => e.tagName === 'TEXTAREA' && e.classList?.contains('field-json'))
        .map((ta) => {
          let f = ta;
          while (f && !(f.getAttribute?.('data-path') ?? f.getAttribute?.('data-name'))) f = f.parentNode;
          const p = f.getAttribute('data-path') ?? f.getAttribute('data-name');
          return p.replace(/^\$#other$/, '#other');
        });
      assert.deepEqual(boxes.sort(), (JSON_OK[`${kind}/${obj.id}`] || []).slice().sort(), `${kind}/${obj.id}`);
    }
  }
});

// ------------------------------------------------------------------ dashboards

test('dashboards: cards are an ordered list of card pickers (add, reorder, remove); layouts are kept', () => {
  const main = ALL.dashboards.find((d) => d.id === 'main');
  const { root, last, form } = make('dashboards', main);
  const sel = q(byPath(root, 'cards[0]'), '.field-select');
  assert.ok(sel, 'a card is a select of the card ids');
  const list = byPath(root, 'cards');
  click(q(list, '.sf-add'));
  assert.equal(last().cards.length, main.cards.length + 1);
  assert.equal(last().cards[main.cards.length], '');
  assert.match(form.invalid().map((b) => b.problem).join(), /Card 8 is needed/, 'an empty new card blocks Save');
  pick(byPath(root, `cards[${main.cards.length}]`), 'clock');
  // Move the new card up once, then remove the first card.
  const rows = byClass(byPath(root, 'cards'), 'sf-row');
  click(q(rows[rows.length - 1], '.sf-up'));
  const want = [...main.cards];
  want.splice(want.length - 1, 0, 'clock');
  assert.deepEqual(last().cards, want);
  click(q(byClass(byPath(root, 'cards'), 'sf-row')[0], '.sf-remove'));
  assert.deepEqual(last().cards, want.slice(1));
  assert.equal(JSON.stringify(last().layouts), JSON.stringify(main.layouts), 'the layouts are never touched');
  assert.deepEqual(form.invalid(), []);
});

test('dashboards: the layouts are a read-only summary per orientation, with a way to the dashboard', () => {
  const desk = ALL.dashboards.find((d) => d.id === 'desk');
  const shown = [];
  const { root } = make('dashboards', desk, { ...CONTEXT, showDashboard: (id) => shown.push(id) });
  const box = byPath(root, 'layouts');
  assert.ok(box.classList.contains('sf-layouts'));
  const ls = walk(box, (e) => e.getAttribute?.('data-orientation') === 'landscape')[0];
  assert.match(ls.textContent, /Landscape: 20 × 12 grid, 7 cards placed/);
  const cells = byClass(ls, 'sf-layout-cell');
  assert.equal(cells.length, 7);
  const t = cells.find((c) => c.getAttribute('data-card') === 'tickets');
  assert.equal(t.style.left, '0%');
  assert.equal(t.style.width, '70%'); // 14 of 20 columns
  assert.equal(walk(box, (e) => ['input', 'select', 'textarea'].includes(e.tagName.toLowerCase())).length, 0, 'nothing to edit');
  click(q(box, '.sf-show-dashboard'));
  assert.deepEqual(shown, ['desk']);
  assert.equal(q(box, '.sf-open-dashboard').href, '/');
  // An orientation without a layout flows; cards not placed are named.
  const odd = ALL.dashboards.find((d) => d.id === 'odd');
  const m = make('dashboards', { ...odd, cards: ['clock', 'notes'] });
  const box2 = byPath(m.root, 'layouts');
  assert.match(box2.textContent, /Portrait: no layout, the cards flow in order/);
  assert.match(box2.textContent, /Not placed: notes/);
  // No layouts at all: autoflow, and still a way there.
  const plain = make('dashboards', ALL.dashboards.find((d) => d.id === 'plain'));
  assert.match(byPath(plain.root, 'layouts').textContent, /Landscape: no layout/);
});

// ------------------------------------------------------------------ menus

test('menus: items are folded rows summed up by their label; a new item opens with a label to fill', () => {
  const card = ALL.menus.find((m) => m.id === 'card');
  const form = schemaForm(SCHEMA.menus, card, { context: CONTEXT });
  const sums = byClass(form.el, 'sf-fold-summary').map((s) => s.textContent);
  assert.equal(sums[0], 'Item 1: Refresh');
  const changes = [];
  const m = schemaForm(SCHEMA.menus, { id: 'new' }, { context: CONTEXT, onChange: (o) => changes.push(o) });
  click(q(byPath(m.el, 'items'), '.sf-add'));
  assert.deepEqual(changes[changes.length - 1], { id: 'new', items: [{ label: '', do: 'refresh' }] });
  assert.match(m.invalid().map((b) => b.label).join(), /Label/, 'a nameless item blocks Save');
  setText(byPath(m.el, 'items[0].label'), 'Reload page');
  pick(byPath(m.el, 'items[0].do#kind'), 'reload');
  assert.deepEqual(changes[changes.length - 1], { id: 'new', items: [{ label: 'Reload page', do: 'reload' }] });
  assert.deepEqual(m.invalid(), []);
});

test('menus: `from` is optional: added with a button, filled in, removed again', () => {
  const { root, last, form } = make('menus', { id: 'm', items: [{ label: 'x', do: 'refresh' }] });
  const unset = byPath(root, 'items[0].from');
  assert.ok(unset.classList.contains('sf-optional-unset'));
  click(q(unset, '.sf-add-object'));
  assert.deepEqual(last().items[0].from, { action: '' }, 'its required fields start empty, so Save names them');
  assert.match(form.invalid().map((b) => b.label).join(), /Source action/, 'a from without its action blocks Save');
  setText(byPath(root, 'items[0].from.action'), 'transitions');
  const args = byPath(root, 'items[0].from.args');
  const nk = q(args, '.sf-new-key');
  nk.value = 'key';
  click(q(args, '.sf-add'));
  setText(byPath(root, 'items[0].from.args.key'), '{{item.key}}');
  assert.deepEqual(last().items[0], { label: 'x', do: 'refresh', from: { action: 'transitions', args: { key: '{{item.key}}' } } });
  click(q(byPath(root, 'items[0].from'), '.sf-remove-object'));
  assert.deepEqual(last().items[0], { label: 'x', do: 'refresh' });
});

test('menus: a boolean `when` shows as an expression and stays a boolean until edited', () => {
  const odd = ALL.menus.find((m) => m.id === 'odd');
  const { root, last, form } = make('menus', odd);
  const f = byPath(root, 'items[0].when');
  assert.equal(q(f, '.field-text').value, 'true');
  assert.deepEqual(form.invalid(), []);
  assert.equal(form.value().items[0].when, true);
  setText(f, 'card.focused');
  assert.equal(last().items[0].when, 'card.focused');
  assert.ok(!q(f, '.sf-now-expr') || q(f, '.sf-now-expr').hidden, 'no "now" mark: the panel\'s context is not this browser\'s');
  assert.ok(q(f, '.sf-snippets'), 'conditions to add');
});

// ------------------------------------------------------------------ webhooks

test('webhooks: the body is the default, text (a template) or JSON; switching converts', () => {
  const { root, last, form } = make('webhooks', { id: 'w', url: 'http://x' });
  const mode = () => byPath(root, 'body#mode');
  assert.equal(q(mode(), '.field-select').value, '', 'unset: the default body');
  pick(mode(), 'text');
  assert.equal(last().body, '');
  setText(byPath(root, 'body'), '{"n": 1}');
  assert.equal(last().body, '{"n": 1}');
  pick(mode(), 'json');
  assert.deepEqual(last().body, { n: 1 }, 'text that is JSON becomes that JSON');
  setText(byPath(root, 'body'), '{"text": "{{event.type}}"}');
  assert.deepEqual(last().body, { text: '{{event.type}}' });
  pick(mode(), 'text');
  assert.equal(last().body, '{"text":"{{event.type}}"}');
  pick(mode(), '');
  assert.equal('body' in last(), false, 'back to the default removes the key');
  assert.deepEqual(form.invalid(), []);
  // A multi-line text body is a text box, kept exactly.
  const ml = make('webhooks', ALL.webhooks.find((w) => w.id === 'multiline'));
  assert.ok(q(byPath(ml.root, 'body'), 'textarea'));
});

test('webhooks: an invalid `when` blocks Save, naming the field', () => {
  const { root, form } = make('webhooks', { id: 'w', url: 'http://x' });
  setText(byPath(root, 'when'), 'type ==', false);
  assert.match(form.invalid().map((b) => `${b.label}: ${b.problem}`).join(), /When: invalid expression/);
});

// ------------------------------------------------------------------ themes

test('themes: variables get their registry controls; css is a text box; the picker tile is optional', () => {
  const sunset = ALL.themes.find((t) => t.id === 'sunset');
  const { root, last } = make('themes', sunset);
  const vars = byPath(root, 'vars');
  assert.ok(vars.classList.contains('sf-theme-vars'));
  const style = walk(vars, (e) => e.getAttribute?.('data-key') === '--card-style')[0];
  pick(q(style, '.sf-prop-value'), 'glass');
  assert.equal(last().vars['--card-style'], 'glass');
  const css = byPath(root, 'css');
  assert.ok(q(css, 'textarea'), 'css is a multi-line box');
  setText(css, '.card { outline: 1px solid red }\n.chip {}');
  assert.equal(last().css, '.card { outline: 1px solid red }\n.chip {}');
  const t = make('themes', { id: 't', vars: {} });
  click(q(byPath(t.root, 'preview'), '.sf-add-object'));
  setText(byPath(t.root, 'preview.accent'), '#ff0000');
  assert.deepEqual(t.last(), { id: 't', vars: {}, preview: { accent: '#ff0000' } });
});

test('themes: only --variables can be added', () => {
  const { root, last } = make('themes', { id: 't', vars: {} });
  const vars = byPath(root, 'vars');
  const nk = q(vars, '.sf-new-prop');
  nk.value = 'color';
  click(q(vars, '.sf-add-prop'));
  assert.equal(last(), undefined, 'a CSS property is refused');
  nk.value = '--accent';
  click(q(vars, '.sf-add-prop'));
  assert.deepEqual(last().vars, { '--accent': REG.themeVars['--accent'].default });
});

// ------------------------------------------------------------------ settings (registry schemas)

const SETTINGS = {
  chrome: { drawer: { background: '#000' }, toast: [{ opacity: '0.9' }, { when: 'ui.focused', '--card-bg': '#111' }] },
  nodes: { laptop: { url: 'http://192.0.2.10:8090' }, other: { url: 'http://192.0.2.11:8090', note: 'kept' } },
  'open.command': ['/path/to/deckwall/bin/deckwall-browser', '{url}'],
  'server.allowedHosts': ['kiosk.lan', '192.0.2.5'],
};
const field = (name, value) => {
  const e = REG.settings[name];
  const changes = [];
  const f = schemaField({ ...e.schema, label: e.label }, value, { context: CONTEXT, onChange: (v) => changes.push(v) });
  return { f, root: f.el, last: () => changes[changes.length - 1] };
};

test('settings with a schema round-trip untouched and render with no JSON box', () => {
  for (const [name, value] of Object.entries(SETTINGS)) {
    const { f, root } = field(name, value);
    assert.equal(JSON.stringify(f.value()), JSON.stringify(value), name);
    assert.deepEqual(f.invalid(), [], name);
    const json = byClass(root, 'field-json').filter((n) => !walk(root, (e) => e.classList?.contains('sf-other')).some((o) => walk(o, (x) => x === n).length));
    assert.equal(json.length, 0, `${name}: no JSON box`);
  }
});

test('chrome: a map of UI parts (suggested) to style rules', () => {
  const { root, last } = field('chrome', {});
  assert.ok(q(root, 'datalist'), 'the UI part names are suggested');
  const nk = q(root, '.sf-new-key');
  nk.value = 'banner';
  click(walk(root, (e) => e.classList?.contains('sf-add') && e.parentNode?.classList?.contains('sf-add-row'))[0]);
  assert.deepEqual(last(), { banner: {} });
  const props = byClass(byPath(root, 'value.banner'), 'sf-new-prop')[0];
  props.value = 'opacity';
  click(byClass(byPath(root, 'value.banner'), 'sf-add-prop')[0]);
  assert.deepEqual(last(), { banner: { opacity: '' } });
});

test('nodes: read-only (pairing owns it): nothing to type, add or remove', () => {
  const { root } = field('nodes', SETTINGS.nodes);
  const inputs = walk(root, (e) => ['input', 'select', 'textarea'].includes(e.tagName.toLowerCase()));
  assert.ok(inputs.length >= 3);
  assert.ok(inputs.every((i) => i.disabled), 'every input is disabled');
  assert.equal(byClass(root, 'sf-add').length, 0);
  assert.equal(byClass(root, 'sf-remove').length, 0);
});

test('open.command and server.allowedHosts: lists of strings', () => {
  const oc = field('open.command', []);
  click(q(byPath(oc.root, 'value'), '.sf-add'));
  setText(byPath(oc.root, 'value[0]'), 'firefox');
  click(q(byPath(oc.root, 'value'), '.sf-add'));
  assert.match(oc.f.invalid().map((b) => b.problem).join(), /Argument 2 is needed/);
  setText(byPath(oc.root, 'value[1]'), '{url}');
  assert.deepEqual(oc.last(), ['firefox', '{url}']);
  assert.deepEqual(oc.f.invalid(), []);
  const ah = field('server.allowedHosts', ['a.lan']);
  click(q(byClass(byPath(ah.root, 'value'), 'sf-row')[0], '.sf-remove'));
  assert.deepEqual(ah.last(), []);
});

// ------------------------------------------------------------------ a command's cmd (textOrList)

const SRC = read('../../spec/schemas/sources.json');
function srcForm(src) {
  const changes = [];
  const form = schemaForm(SRC, src, { context: CONTEXT, onChange: (o) => changes.push(o) });
  return { form, root: form.el, last: () => changes[changes.length - 1] };
}

test("a command source's cmd: text (by the shell) or a list (no shell) round-trip untouched", () => {
  for (const src of [
    { id: 'a', kind: 'command', cmd: 'cat /proc/loadavg', every: '15s' },
    { id: 'b', kind: 'command', cmd: ['/usr/bin/uptime', '-p'], parse: 'text' },
    { id: 'c', kind: 'command', cmd: "printf '%s' {{source.id}}" },
  ]) {
    const { form } = srcForm(src);
    assert.equal(JSON.stringify(form.value()), JSON.stringify(src), src.id);
    assert.equal(byClass(form.el, 'sf-misfit').length, 0, `${src.id}: no JSON box`);
    assert.deepEqual(form.invalid(), []);
  }
});

test('cmd: switching text <-> list never changes what runs; switching back restores the value exactly', () => {
  const round = (cmd, there) => {
    const m = srcForm({ id: 'x', kind: 'command', cmd });
    const to = Array.isArray(cmd) ? 'text' : 'list';
    pick(byPath(m.root, 'cmd#mode'), to);
    const mid = m.last().cmd;
    if (there !== undefined) assert.deepEqual(mid, there, JSON.stringify(cmd));
    pick(byPath(m.root, 'cmd#mode'), Array.isArray(cmd) ? 'list' : 'text');
    assert.deepEqual(m.last().cmd, cmd, `${JSON.stringify(cmd)} comes back exactly`);
    return mid;
  };
  // A list becomes shell-quoted text (the shell splits it back into the same arguments).
  round(['echo', 'a b'], "echo 'a b'");
  round(['printf', '%s\\n', "it's"], "printf '%s\\n' 'it'\\''s'");
  round(['/usr/bin/uptime', '-p'], '/usr/bin/uptime -p');
  // Plain words split; anything the shell would interpret runs through sh -c.
  round('uptime -p', ['uptime', '-p']);
  round('cat /proc/loadavg | head -1', ['sh', '-c', 'cat /proc/loadavg | head -1']);
  round('cat <<EOF\nhi\nEOF', ['sh', '-c', 'cat <<EOF\nhi\nEOF']);
  round("printf '%s' x", ['sh', '-c', "printf '%s' x"]);
  round('FOO=1 env', ['sh', '-c', 'FOO=1 env']);
  round('ls ~/x *.txt', ['sh', '-c', 'ls ~/x *.txt']);
  // An edit in list mode is kept when going back to text (quoted, not the old text).
  const m = srcForm({ id: 'x', kind: 'command', cmd: 'uptime -p' });
  pick(byPath(m.root, 'cmd#mode'), 'list');
  setText(byPath(m.root, 'cmd[1]'), 'a b');
  pick(byPath(m.root, 'cmd#mode'), 'text');
  assert.equal(m.last().cmd, "uptime 'a b'");
});

test("cmd: Text mode is always a multi-line box (a heredoc can be started from the form); a list's items stay one-line", () => {
  for (const cmd of [undefined, 'uptime -p']) {
    const m = srcForm(cmd === undefined ? { id: 'n', kind: 'command' } : { id: 'n', kind: 'command', cmd });
    const box = byPath(m.root, 'cmd');
    assert.ok(q(box, 'textarea'), `${JSON.stringify(cmd)}: a textarea`);
    assert.equal(q(box, 'input'), null, `${JSON.stringify(cmd)}: no one-line input`);
    setText(box, 'cat <<EOF\nhi\nEOF');
    assert.equal(m.last().cmd, 'cat <<EOF\nhi\nEOF', 'the newlines are kept');
  }
  const l = srcForm({ id: 'l', kind: 'command', cmd: ['uptime', '-p'] });
  assert.equal(q(byPath(l.root, 'cmd[0]'), 'textarea'), null, 'a list argument stays an <input>');
});

// ------------------------------------------------------------------ bodies (textOrJson)

test('a body: Text -> JSON never discards the text; text that is not JSON is a rejected edit, and Text restores it', () => {
  const { root, last, form } = make('webhooks', { id: 'w', url: 'u', body: 'checked {{event.args.text}}' });
  const mode = () => byPath(root, 'body#mode');
  pick(mode(), 'json');
  assert.equal(last().body, 'checked {{event.args.text}}', 'the value is unchanged');
  assert.match(form.invalid().map((b) => `${b.label}: ${b.problem}`).join(), /Body/, 'it blocks Save, naming the field');
  assert.equal(q(byPath(root, 'body'), 'textarea').value, 'checked {{event.args.text}}', 'the JSON box shows the text as typed');
  pick(mode(), 'text');
  assert.equal(last().body, 'checked {{event.args.text}}');
  assert.deepEqual(form.invalid(), []);
  // JSON -> Text -> JSON restores the object (not re-parsed text), and a default trip too.
  const j = make('webhooks', { id: 'w', url: 'u', body: { b: 1, a: [1] } });
  pick(byPath(j.root, 'body#mode'), 'text');
  pick(byPath(j.root, 'body#mode'), 'json');
  assert.equal(JSON.stringify(j.last().body), JSON.stringify({ b: 1, a: [1] }));
  pick(byPath(j.root, 'body#mode'), '');
  assert.equal('body' in j.last(), false);
  pick(byPath(j.root, 'body#mode'), 'json');
  assert.equal(JSON.stringify(j.last().body), JSON.stringify({ b: 1, a: [1] }));
});

// ------------------------------------------------------------------ source actions

test("an HTTP request action has its timeout and HEAD; nothing lands in Other fields", () => {
  const src = { id: 'r', kind: 'static', value: 1, actions: { ping: { url: 'http://x', method: 'HEAD', timeout: '5s' } } };
  const { form, root } = srcForm(src);
  assert.equal(JSON.stringify(form.value()), JSON.stringify(src));
  assert.equal(byClass(root, 'sf-other').length, 0, 'no Other fields');
  assert.ok(byPath(root, 'actions.ping.timeout'), 'a timeout field');
  assert.equal(q(byPath(root, 'actions.ping.method'), '.field-select').value, 'HEAD');
});

// ------------------------------------------------------------------ the `set` action's values

test('set values: Text, Number, On/off or JSON per row, defaulting from the value', () => {
  const SET = { gestures: { type: 'gesture' } };
  const mk = (v) => {
    const changes = [];
    const f = schemaField(SET.gestures, [{ gesture: 'tap', do: { set: v } }], { context: CONTEXT, onChange: (x) => changes.push(x) });
    return { f, root: f.el, last: () => changes[changes.length - 1][0].do.set };
  };
  const m = mk({ mode: 'night', n: 2, on: true, obj: { a: 1 } });
  const kind = (k) => q(byPath(m.root, `value[0].do.set.${k}#type`), '.field-select').value;
  assert.deepEqual(['mode', 'n', 'on', 'obj'].map(kind), ['text', 'number', 'bool', 'json']);
  assert.equal(q(byPath(m.root, 'value[0].do.set.mode'), '.field-text').value, 'night', 'text is typed without quotes');
  setText(byPath(m.root, 'value[0].do.set.mode'), 'day');
  assert.equal(m.last().mode, 'day');
  pick(byPath(m.root, 'value[0].do.set.n#type'), 'text');
  assert.equal(m.last().n, '2');
  pick(byPath(m.root, 'value[0].do.set.n#type'), 'number');
  assert.equal(m.last().n, 2);
  assert.deepEqual(m.f.invalid(), []);
  // A new key starts as text.
  const n = mk({});
  const map = byPath(n.root, 'value[0].do.set');
  q(map, '.sf-new-key').value = 'theme';
  click(walk(map, (e) => e.classList?.contains('sf-add') && e.parentNode?.classList?.contains('sf-add-row'))[0]);
  setText(byPath(n.root, 'value[0].do.set.theme'), 'night');
  assert.deepEqual(n.last(), { theme: 'night' });
});

// ------------------------------------------------------------------ review fixes

test('a picker tile added and left empty is not stored', () => {
  const t = make('themes', { id: 't', vars: {} });
  click(q(byPath(t.root, 'preview'), '.sf-add-object'));
  assert.equal('preview' in t.form.value(), false);
  setText(byPath(t.root, 'title') || byPath(t.root, 'label'), 'T');
  assert.equal('preview' in t.last(), false);
});

test('"Open the dashboard" opens this dashboard, through the unsaved-changes guard', () => {
  const calls = [];
  const ctx = { ...CONTEXT, openDashboard: (id) => calls.push(`open ${id}`), confirmLeave: (go) => { calls.push('asked'); go(); } };
  const { root } = make('dashboards', { id: 'lay', cards: [] }, ctx);
  const a = q(byPath(root, 'layouts'), '.sf-open-dashboard');
  let prevented = false;
  a.dispatchEvent({ type: 'click', preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.deepEqual(calls, ['asked', 'open lay']);
});
