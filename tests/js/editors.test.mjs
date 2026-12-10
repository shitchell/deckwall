// The shared editors (app/ui/js/editors.js) through schemaForm on the fake DOM: expr,
// template, icon, rule, mergeRule, action, sourceAction, gesture and sort. For each:
// every value shape the docs allow round-trips untouched, edits write the right shape,
// invalid() sees rejected edits, and the "now" marks follow the context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDOM } from './fakedom.mjs';

const doc = installFakeDOM();
const proto = Object.getPrototypeOf(doc.createElement('div'));
proto.addEventListener = function (type, fn) {
  ((this._listeners ??= {})[type] ??= []).push(fn);
};
proto.dispatchEvent = function (ev) {
  for (const fn of this._listeners?.[ev.type] || []) fn(ev);
  if (ev.bubbles && this.parentNode?.dispatchEvent) this.parentNode.dispatchEvent(ev);
  return true;
};
const fire = (node, type, extra = {}) => node.dispatchEvent({ type, preventDefault() {}, ...extra });

const { schemaForm, schemaField } = await import('../../app/ui/js/schemaform.js');
const E = await import('../../app/ui/js/editors.js');
const registry = await import('../../app/ui/js/registry.js');

function walk(n, pred, out = []) {
  for (const c of n.children || []) {
    if (pred(c)) out.push(c);
    walk(c, pred, out);
  }
  return out;
}
const all = (root, cls) => walk(root, (e) => e.classList?.contains(cls));
const byPath = (root, p) => walk(root, (e) => e.getAttribute?.('data-path') === p);
const field = (root, p) => byPath(root, p).find((e) => e.classList.contains('field'));
const q = (n, cls) => n.querySelector(cls);
const type = (f, v, final = true) => {
  const input = q(f, '.field-text') || q(f, 'textarea');
  input.value = v;
  fire(input, final ? 'change' : 'input');
};
const pick = (f, v) => {
  const sel = q(f, '.field-select');
  sel.value = v;
  fire(sel, 'change');
};
const click = (n) => fire(n, 'click');

function make(fields, value, context = {}) {
  const changes = [];
  const form = schemaForm({ type: 'object', fields }, value, { onChange: (o) => changes.push(o), context });
  return { form, root: form.el, last: () => changes[changes.length - 1] ?? form.value() };
}

const NIGHT = { time: { hour: 23 }, ui: {} };
const DAY = { time: { hour: 12 }, ui: {} };

// ------------------------------------------------------------------ expr

test('expr: parse errors show while typing and block via invalid(); "now" follows the context', () => {
  let ctx = NIGHT;
  const { form, root, last } = make({ when: { type: 'expr', label: 'When' } }, { when: 'time.hour >= 22' }, { whenContext: () => ctx });
  const f = field(root, 'when');
  assert.ok(f.classList.contains('sf-expr'));
  assert.equal(q(f, '.sf-now-expr').textContent, 'now: true');
  type(f, 'time.hour >= ', false); // mid-typing: shown at once
  assert.equal(q(f, '.field-error').hidden, false);
  assert.match(q(f, '.field-error').textContent, /invalid expression/);
  assert.deepEqual(form.invalid().map((x) => x.label), ['When']);
  assert.equal(last().when, 'time.hour >= 22'); // the bad text never reached the object
  type(f, 'time.hour < 7');
  assert.equal(last().when, 'time.hour < 7');
  assert.deepEqual(form.invalid(), []);
  assert.equal(q(f, '.sf-now-expr').textContent, 'now: false');
  ctx = { time: { hour: 3 } };
  type(f, 'time.hour < 7', false);
  assert.equal(q(f, '.sf-now-expr').textContent, 'now: true');
  type(f, '');
  assert.equal('when' in last(), false, 'emptied: always (the key goes)');
  assert.ok(q(f, '.sf-keys'), 'the keys hint');
});

test('expr: no context, no "now"; snippets add conditions with &&', () => {
  const { root, last } = make({ when: { type: 'expr', label: 'When', snippets: E.GESTURE_SNIPPETS } }, { when: 'a || b' });
  const f = field(root, 'when');
  assert.equal(q(f, '.sf-now-expr').hidden, true);
  const sel = q(f, '.sf-snippets');
  sel.value = '!ui.focused';
  fire(sel, 'change');
  assert.equal(last().when, '(a || b) && !ui.focused');
  assert.equal(q(field(root, 'when'), '.field-text').value, '(a || b) && !ui.focused');
  assert.equal(E.addCondition('', 'card.id'), 'card.id');
  assert.equal(E.addCondition('x', 'card.id'), 'x && card.id');
});

test('exprProblem and exprNow', () => {
  assert.equal(E.exprProblem(''), null);
  assert.equal(E.exprProblem(undefined), null);
  assert.equal(E.exprProblem("orientation == 'portrait'"), null);
  assert.match(E.exprProblem('a =='), /invalid expression/);
  assert.equal(E.exprNow('', {}), 'always');
  assert.equal(E.exprNow('x', null), null);
  assert.equal(E.exprNow('x == 1', { x: 1 }), 'true');
  assert.equal(E.exprNow('(', {}), null);
});

// ------------------------------------------------------------------ template

test('template: never trimmed, syntax-checked, previewed with the sample (secrets masked)', () => {
  const { form, root, last } = make({ url: { type: 'template', label: 'URL' } }, {}, { templateSample: () => ({ source: { id: 's1' } }) });
  const f = field(root, 'url');
  type(f, ' Bearer {{secret:tok}} {{ source.id }}');
  assert.equal(last().url, ' Bearer {{secret:tok}} {{ source.id }}');
  assert.equal(q(f, '.sf-preview').textContent, '→  Bearer ‹secret:tok› s1');
  type(f, 'x {{ a | nope }}');
  assert.match(q(f, '.field-error').textContent, /unknown filter "nope"/);
  assert.equal(form.invalid()[0].label, 'URL');
  assert.equal(last().url, ' Bearer {{secret:tok}} {{ source.id }}');
  assert.equal(E.templateProblem('{{ a'), 'unclosed "{{"');
  assert.equal(E.templatePreview('{{ secret : x }}', {}), '‹secret:x›');
});

// ------------------------------------------------------------------ icon

test('icon: the grid sets a built-in name; any text works', () => {
  const { root, last } = make({ icon: { type: 'icon', label: 'Icon' } }, { icon: '★' });
  const f = field(root, 'icon');
  const d = q(f, '.sf-icon-pick');
  d.open = true;
  fire(d, 'toggle');
  const b = all(f, 'sf-icon-btn').find((x) => x.getAttribute('data-icon') === 'video');
  click(b);
  assert.equal(last().icon, 'video');
  type(field(root, 'icon'), '🔥');
  assert.equal(last().icon, '🔥');
});

// ------------------------------------------------------------------ rule

const EVERY = { every: { type: 'rule', label: 'Every', of: { type: 'duration', label: 'Every' } } };

test('rule: every shape the docs allow round-trips untouched', () => {
  const shapes = [
    '30s',
    60,
    ['10s', { when: 'screen.on == false', value: '10m' }],
    [{ when: 'time.hour < 7', value: '1h' }],
    [{ value: '5s' }, '1m'],
    ['5m', { when: 'x', value: '1h' }, { when: 'y', a: 1, b: [2] }],
    [],
  ];
  for (const v of shapes) {
    const { form } = make(EVERY, { every: v }, { whenContext: DAY });
    assert.deepEqual(form.value(), { every: v }, JSON.stringify(v));
  }
});

test('rule: a plain value is one control; "Add rule…" makes rows; edit, reorder, remove; back to single', () => {
  const { root, last, form } = make(EVERY, { every: '30s' }, { whenContext: () => NIGHT });
  assert.equal(all(root, 'sf-rule-row').length, 0);
  assert.equal(q(field(root, 'every'), '.field-text').value, '30s');
  click(q(root, '.sf-add-rule'));
  assert.deepEqual(last().every, ['30s', { value: '30s' }]);
  const rows = () => all(root, 'sf-rule-row');
  assert.equal(rows().length, 2);
  type(field(root, 'every[1].when'), 'time.hour >= 22 || time.hour < 7');
  type(field(root, 'every[1].value'), '10m');
  assert.deepEqual(last().every, ['30s', { when: 'time.hour >= 22 || time.hour < 7', value: '10m' }]);
  // "now": the night rule wins at 23:00
  assert.equal(q(rows()[1], '.sf-now').hidden, false);
  assert.equal(q(rows()[0], '.sf-now').hidden, true);
  assert.match(q(root, '.sf-rule-verdict').textContent, /rule 2 applies/);
  click(q(root, '.sf-add-row-rule'));
  assert.deepEqual(last().every[2], { value: '10m' });
  click(q(rows()[2], '.sf-up'));
  assert.deepEqual(last().every, ['30s', { value: '10m' }, { when: 'time.hour >= 22 || time.hour < 7', value: '10m' }]);
  click(q(rows()[1], '.sf-remove'));
  assert.equal(last().every.length, 2);
  // a bad `when` is a rejected edit, named
  type(field(root, 'every[1].when'), 'time.hour >=');
  assert.deepEqual(form.invalid().map((x) => x.label), ['Every rule 2: When']);
  type(field(root, 'every[1].when'), 'time.hour >= 22');
  click(q(root, '.sf-single'));
  assert.equal(last().every, '30s');
  assert.equal(all(root, 'sf-rule-row').length, 0);
});

test('rule: the "now" mark follows rules.explain; no match says the default applies', () => {
  let ctx = DAY;
  const spec = [{ when: 'time.hour < 7', value: '1h' }, { when: 'time.hour >= 22', value: '2h' }];
  const { root } = make(EVERY, { every: spec }, { whenContext: () => ctx });
  const marks = () => all(root, 'sf-rule-row').map((r) => !q(r, '.sf-now').hidden);
  assert.deepEqual(marks(), [false, false]);
  assert.match(q(root, '.sf-rule-verdict').textContent, /default applies/);
  ctx = NIGHT;
  type(field(root, 'every[0].when'), 'time.hour < 8'); // any edit re-checks
  assert.deepEqual(marks(), [false, true]);
  assert.deepEqual(E.ruleMatches(spec, NIGHT), [1]);
  assert.deepEqual(E.ruleMatches([{ a: 1 }, { when: 'time.hour > 20', b: 2 }], NIGHT, true), [0, 1]);
});

test('rule: a plain row after the first becomes {when, value} once a when is typed', () => {
  const { root, last } = make(EVERY, { every: ['5s', '1m'] }, {});
  type(field(root, 'every[1].when'), 'online == false');
  assert.deepEqual(last().every, ['5s', { when: 'online == false', value: '1m' }]);
});

test('rule: {when, ...keys} rows edit their keys as JSON, keeping `when`', () => {
  const { root, last } = make({ r: { type: 'rule', label: 'R' } }, { r: [{ when: 'x', a: 1 }] });
  const f = field(root, 'r[0].#keys');
  type(f, '{"a": 2, "b": 3}');
  assert.deepEqual(last().r, [{ when: 'x', a: 2, b: 3 }]);
});

test('rule with a picker leaf (theme/dashboard choices) and singleFromRules', () => {
  const ctx = { themes: [{ value: 'midnight', label: 'Midnight' }, { value: 'day', label: 'Day' }] };
  const { root, last } = make({ theme: { type: 'rule', label: 'Theme', of: { type: 'theme' } } }, { theme: 'midnight' }, ctx);
  pick(field(root, 'theme'), 'day');
  assert.equal(last().theme, 'day');
  assert.equal(E.singleFromRules([{ when: 'x', value: 'a' }, 'b']), 'b');
  assert.equal(E.singleFromRules([{ when: 'x', value: 'a' }]), 'a');
  assert.equal(E.singleFromRules([]), undefined);
});

test('schemaField: one rule value with the form API', () => {
  const seen = [];
  const f = schemaField({ type: 'rule', label: 'Update cues', of: { type: 'bool' } }, true, { onChange: (v) => seen.push(v) });
  click(q(f.el, '.sf-add-rule'));
  assert.deepEqual(seen.pop(), [true, { value: true }]);
  assert.deepEqual(f.value(), [true, { value: true }]);
  const sw = q(field(f.el, 'value[1].value'), '.field-switch');
  sw.checked = false;
  fire(sw, 'change');
  assert.deepEqual(f.value(), [true, { value: false }]);
  f.setValue(false);
  assert.equal(f.value(), false);
  assert.deepEqual(f.invalid(), []);
});

// ------------------------------------------------------------------ mergeRule

registry.use({
  groups: { themeVars: ['Cards'], settings: [] },
  themeVars: { '--card-bg': { label: 'Card background', group: 'Cards', type: 'color', level: 'basic', default: '#1a2130' } },
  settings: {},
});

test('mergeRule: object and list shapes round-trip; properties edit, rename, add, remove', () => {
  for (const v of [{ opacity: '0.5' }, [{ opacity: '0.15' }, { when: 'ui.menu-icon.hot', opacity: '0.9' }], [{ when: 'x', value: { color: 'red' } }]]) {
    assert.deepEqual(make({ style: { type: 'mergeRule', label: 'Style' } }, { style: v }).form.value(), { style: v });
  }
  const { root, last } = make({ style: { type: 'mergeRule', label: 'Style' } }, { style: [{ opacity: '0.15' }, { when: 'ui.menu-icon.hot', opacity: '0.9' }] },
    { whenContext: () => ({ ui: { 'menu-icon': { hot: true } } }) });
  const rows = () => all(root, 'sf-rule-row');
  assert.deepEqual(rows().map((r) => !q(r, '.sf-now').hidden), [true, true], 'every matching row is marked');
  type(field(root, 'style[1].opacity'), '1');
  assert.equal(last().style[1].opacity, '1');
  const key = all(rows()[0], 'sf-prop-key')[0];
  key.value = 'filter';
  fire(key, 'change');
  assert.deepEqual(last().style[0], { filter: '0.15' });
  const nk = q(rows()[0], '.sf-new-prop');
  nk.value = '--card-bg';
  click(q(rows()[0], '.sf-add-prop'));
  assert.deepEqual(last().style[0], { filter: '0.15', '--card-bg': '#1a2130' });
  const tv = all(rows()[0], 'sf-prop-value').find((f) => f.classList.contains('field-color'));
  assert.ok(tv, 'a theme variable gets its registry control');
  click(q(all(rows()[0], 'sf-prop')[0], '.sf-remove'));
  assert.deepEqual(last().style[0], { '--card-bg': '#1a2130' });
  click(q(root, '.sf-add-row-rule'));
  assert.deepEqual(last().style[2], {});
  type(field(root, 'style[2].when'), 'ui.focused');
  const nk2 = q(rows()[2], '.sf-new-prop');
  nk2.value = 'opacity';
  click(q(rows()[2], '.sf-add-prop'));
  assert.deepEqual(last().style[2], { when: 'ui.focused', opacity: '' });
  assert.deepEqual(Object.keys(last().style[2]), ['when', 'opacity']);
});

// ------------------------------------------------------------------ action

const ACTION = { do: { type: 'action', label: 'Do' } };

test('action: every form in docs/config.md round-trips untouched', () => {
  const shapes = ['focus', 'unfocus', 'expand', 'refresh', 'reload', 'dismiss-show', 'hide-until-tomorrow',
    { menu: 'global' }, { edit: 'card' }, { dashboard: 'next' }, { theme: 'day' },
    { action: 'toggle', args: { id: '{{item.id}}' }, toast: 'Done {{item.text}}' },
    { open: 'https://x.test/{{item.key}}', in: 'local' }, { set: { quiet: true }, for: '5s' }, { toggle: 'celsius' },
    { toast: 'hi' }, { js: 'app.set("ui.x", 1)' }, ['refresh', { toast: 'refreshed' }], { weird: 1 },
    { input: 'Add', then: { action: 'add', args: { text: '{{input}}' } } },
    { input: { label: 'Add', placeholder: 'milk' }, then: { toast: '{{input}}' } }];
  for (const v of shapes) {
    const { form, root } = make(ACTION, { do: v }, { menus: [], dashboards: [], themes: [] });
    assert.deepEqual(form.value(), { do: v }, JSON.stringify(v));
    assert.ok(all(root, 'sf-kind').length, JSON.stringify(v));
  }
});

test('action: the kind select switches forms; fields edit; a list runs in order', () => {
  const ctx = { dashboards: [{ value: 'main', label: 'main' }], menus: [{ value: 'tools', label: 'tools' }] };
  const { root, last } = make(ACTION, { do: 'focus' }, ctx);
  const kind = () => all(root, 'sf-kind')[0];
  pick(kind(), 'open');
  assert.deepEqual(last().do, { open: '' });
  type(field(root, 'do.open'), ' https://x.test/{{item.id}}');
  assert.deepEqual(last().do, { open: ' https://x.test/{{item.id}}' });
  type(field(root, 'do.open'), '');
  assert.deepEqual(last().do, { open: '' }, 'the key that picks the kind stays when emptied');
  pick(kind(), 'dashboard');
  assert.deepEqual(last().do, { dashboard: 'next' });
  const opts = q(field(root, 'do.dashboard'), '.field-select').children.map((o) => o.value);
  assert.ok(opts.includes('next') && opts.includes('auto') && opts.includes('main'), opts.join());
  pick(field(root, 'do.dashboard'), 'main');
  assert.deepEqual(last().do, { dashboard: 'main' });
  pick(kind(), 'action');
  const args = byPath(root, 'do.args')[0];
  q(args, '.sf-new-key').value = 'id';
  click(q(args, '.sf-add'));
  type(field(root, 'do.args.id'), '{{item.id}}');
  assert.deepEqual(last().do, { action: '', args: { id: '{{item.id}}' } });
  pick(kind(), '__list__');
  assert.deepEqual(last().do, [{ action: '', args: { id: '{{item.id}}' } }]);
  click(q(root, '.sf-add-action'));
  assert.deepEqual(last().do[1], 'refresh');
  pick(all(root, 'sf-kind')[1], 'menu');
  assert.deepEqual(last().do[1], { menu: 'global' });
  click(q(q(root, '.sf-action-rows').children[1], '.sf-up'));
  assert.deepEqual(last().do[0], { menu: 'global' });
});

test('action: actionKind / switchAction', () => {
  assert.equal(E.actionKind('focus'), 'focus');
  assert.equal(E.actionKind({ open: 'x', in: 'y' }), 'open');
  assert.equal(E.actionKind({ x: 1 }), '__other__');
  assert.equal(E.actionKind([]), '__list__');
  assert.deepEqual(E.switchAction('focus', '__list__'), ['focus']);
  assert.deepEqual(E.switchAction('focus', 'set'), { set: {} });
  assert.equal(E.switchAction({ menu: 'x' }, 'reload'), 'reload');
});

test('action: the menu picker offers the built-in menus (global, card, todo-item)', () => {
  assert.deepEqual(E.OBJECT_ACTIONS.menu.fields.menu.more.map((o) => o.value), ['global', 'card', 'todo-item']);
});

test('action: input asks, then runs a nested action', () => {
  assert.equal(E.actionKind({ input: 'Add', then: 'refresh' }), 'input');
  const { root, last } = make(ACTION, { do: 'focus' }, { menus: [], dashboards: [], themes: [] });
  pick(all(root, 'sf-kind')[0], 'input');
  assert.deepEqual(last().do, { input: '', then: { toast: '{{input}}' } });
  type(field(root, 'do.input'), 'Add an item');
  assert.deepEqual(last().do, { input: 'Add an item', then: { toast: '{{input}}' } });
  pick(all(root, 'sf-kind')[1], 'action');
  assert.deepEqual(last().do.then, { action: '' });
});

test('action: the editor knows every action actions.js runs', () => {
  const src = readFileSync(new URL('../../app/ui/js/actions.js', import.meta.url), 'utf8');
  const runBody = src.slice(src.indexOf('async function run('));
  const strings = [...runBody.matchAll(/case '([\w-]+)':/g)].map((m) => m[1]);
  const objects = [...runBody.matchAll(/has\(action, '(\w+)'\)/g)].map((m) => m[1]);
  assert.ok(strings.length >= 7 && objects.length >= 10, `${strings} / ${objects}`);
  const known = E.STRING_ACTIONS.map(([s]) => s);
  for (const s of strings) assert.ok(known.includes(s), `string action "${s}" is missing from editors.js STRING_ACTIONS`);
  for (const o of objects) {
    if (o === 'in') continue; // open's target, not a kind
    assert.ok(Object.keys(E.OBJECT_ACTIONS).includes(o), `object action "${o}" is missing from editors.js OBJECT_ACTIONS`);
  }
  // same order as run() tests them, so a mixed object picks the same kind
  assert.deepEqual(Object.keys(E.OBJECT_ACTIONS), objects.filter((o) => o !== 'in'));
  // every {"edit": "<target>"} run() handles is a choice in the Edit select
  const editBody = runBody.slice(runBody.indexOf("has(action, 'edit')"), runBody.indexOf("has(action, 'dashboard')"));
  const targets = new Set(['card', ...[...editBody.matchAll(/action\.edit === '([\w-]+)'/g)].map((m) => m[1])]);
  assert.ok(targets.size >= 2, `edit targets: ${[...targets]}`);
  const offered = E.OBJECT_ACTIONS.edit.fields.edit.options.map((o) => o.value);
  for (const t of targets) assert.ok(offered.includes(t), `edit target "${t}" is missing from editors.js OBJECT_ACTIONS.edit`);
});

// ------------------------------------------------------------------ sourceAction

test('sourceAction: built-in, request and plugin specs round-trip and switch', () => {
  const S = { a: { type: 'sourceAction', label: 'Action' } };
  for (const v of [{ builtin: 'checklist.toggle' }, { method: 'POST', url: 'https://x/{{args.id}}', headers: { A: 'Bearer {{secret:ci}}' } },
    { plugin: 'snooze', refresh: false }, { odd: true }]) {
    assert.deepEqual(make(S, { a: v }).form.value(), { a: v });
  }
  const { root, last } = make(S, { a: { plugin: 'snooze', refresh: false } });
  pick(all(root, 'sf-kind')[0], 'request');
  assert.deepEqual(last().a, { method: 'POST', url: '', refresh: false });
  type(field(root, 'a.url'), 'https://ci.test/{{args.id}}');
  assert.equal(last().a.url, 'https://ci.test/{{args.id}}');
});

// ------------------------------------------------------------------ gesture

const DEFAULT_GESTURES = [
  { gesture: 'longpress', when: '!card.id', do: { menu: 'global' } },
  { gesture: { type: 'swipe', dir: 'left', fingers: 2 }, when: '!ui.focused', do: { dashboard: 'next' } },
  { gesture: { type: 'swipe', dir: 'right', zone: 'left-edge' }, when: 'ui.focused', do: 'unfocus' },
  { gesture: 'circle', do: { menu: 'global' } },
  { gesture: { type: 'circle', dir: 'cw', custom: 1 }, do: ['refresh', { toast: 'x' }] },
];

test('gesture: rule rows round-trip; add a rule; type, direction, zone and fingers', () => {
  const G = { gestures: { type: 'gesture', label: 'Gesture rules' } };
  assert.deepEqual(make(G, { gestures: DEFAULT_GESTURES }).form.value(), { gestures: DEFAULT_GESTURES });
  const { root, last } = make(G, { gestures: [] });
  click(q(root, '.sf-add'));
  assert.deepEqual(last().gestures, [{ gesture: 'tap', do: 'focus' }]);
  const spec = byPath(root, 'gestures[0].gesture')[0];
  pick(field(spec, 'gestures[0].gesture.type'), 'swipe');
  assert.deepEqual(last().gestures[0].gesture, 'swipe');
  pick(field(root, 'gestures[0].gesture.dir'), 'up');
  pick(field(root, 'gestures[0].gesture.zone'), 'bottom-edge');
  pick(field(root, 'gestures[0].gesture.fingers'), '2');
  assert.deepEqual(last().gestures[0].gesture, { type: 'swipe', dir: 'up', zone: 'bottom-edge', fingers: 2 });
  pick(field(root, 'gestures[0].gesture.type'), 'tap'); // a tap has no direction or fingers
  assert.deepEqual(last().gestures[0].gesture, { type: 'tap', zone: 'bottom-edge' });
  const when = field(root, 'gestures[0].when');
  const sel = q(when, '.sf-snippets');
  sel.value = 'card.id';
  fire(sel, 'change');
  assert.equal(last().gestures[0].when, 'card.id');
  assert.equal(q(when, '.sf-now-expr'), null, 'gesture conditions have no "now"');
  pick(all(root, 'sf-kind')[0], 'menu');
  assert.deepEqual(last().gestures[0].do, { menu: 'global' });
});

test('splitGesture / joinGesture keep unknown keys', () => {
  assert.equal(E.joinGesture(E.splitGesture('tap')), 'tap');
  const g = { type: 'circle', dir: 'cw', custom: 1 };
  assert.deepEqual(E.joinGesture(E.splitGesture(g)), g);
  assert.deepEqual(E.joinGesture({ type: 'swipe', dir: 'left', zone: '', fingers: 2 }), { type: 'swipe', dir: 'left', fingers: 2 });
});

// ------------------------------------------------------------------ sort

test('sort: one key or a list round-trips; add keys', () => {
  const S = { sort: { type: 'sort', label: 'Sort' } };
  for (const v of [{ by: 'x', desc: true }, [{ by: 'updated', desc: true, as: 'time' }, { by: 'title' }]]) {
    assert.deepEqual(make(S, { sort: v }).form.value(), { sort: v });
  }
  const { root, last } = make(S, {});
  click(q(root, '.sf-add-sort'));
  assert.deepEqual(last().sort, { by: '' });
  type(field(root, 'sort.by'), 'updated');
  pick(field(root, 'sort.as'), 'time');
  assert.deepEqual(last().sort, { by: 'updated', as: 'time' });
  click(q(root, '.sf-add-sort'));
  assert.deepEqual(last().sort, [{ by: 'updated', as: 'time' }, { by: '' }]);
  type(field(root, 'sort[1].by'), 'title');
  assert.deepEqual(last().sort[1], { by: 'title' });
});

test('editors.js uses no innerHTML and no Chromium>106 APIs', () => {
  const src = readFileSync(new URL('../../app/ui/js/editors.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  // APIs beyond Chromium 106 (structuredClone and .at() exist there, so they are allowed).
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|toSorted|toReversed|groupBy|\.with\(|\.prepend\(/);
});

// ------------------------------------------------------------------ review fixes (Phase 2)

test('rule: a {when, ...keys} row rejects JSON that is not a plain object of its keys', () => {
  for (const bad of ['5', '[1, 2]', 'null', '{"when": "y", "a": 1}', '{"value": 3}']) {
    const { root, last, form } = make({ r: { type: 'rule', label: 'R' } }, { r: [{ when: 'x', a: 1 }] });
    type(field(root, 'r[0].#keys'), bad);
    assert.deepEqual(last().r, [{ when: 'x', a: 1 }], bad);
    assert.equal(form.invalid().length, 1, bad);
    assert.match(form.invalid()[0].label, /R rule 1/, bad);
  }
});

test('action: js code is multi-line plain text: no template check, no preview, newlines kept', () => {
  const code = "const a = '{{';\napp.set('ui.x', a);";
  const { root, last, form } = make(ACTION, { do: { js: 'x' } }, { templateSample: {} });
  const f = field(root, 'do.js');
  const ta = q(f, 'textarea');
  assert.ok(ta, 'a textarea');
  ta.value = code;
  fire(ta, 'change');
  assert.equal(last().do.js, code);
  assert.deepEqual(form.invalid(), []);
  assert.equal(q(f, '.sf-preview'), null);
});

test('template: a multi-line value edits in a textarea and keeps its newlines', () => {
  const cmd = "cat <<'EOF'\n {{ now }}\nEOF";
  const { root, last } = make({ cmd: { type: 'template', label: 'Command' } }, { cmd });
  const ta = q(field(root, 'cmd'), 'textarea');
  assert.ok(ta, 'a textarea for a multi-line template');
  ta.value = `${cmd}\n`;
  fire(ta, 'change');
  assert.equal(last().cmd, `${cmd}\n`);
});

test('invalid(): an emptied required/keep field and "" in a typed rule row block Save', () => {
  const ctx = { themes: [{ value: 'day', label: 'Day' }] };
  const { root, form } = make(ACTION, { do: 'focus' }, ctx);
  pick(all(root, 'sf-kind')[0], 'theme'); // {theme: ''}
  assert.deepEqual(form.invalid().map((x) => x.label), ['Theme']);
  pick(field(root, 'do.theme'), 'day');
  assert.deepEqual(form.invalid(), []);
  for (const kind of ['open', 'action', 'toggle', 'toast', 'js']) {
    pick(all(root, 'sf-kind')[0], kind);
    assert.equal(form.invalid().length, 1, kind);
  }
  const s = make({ sort: { type: 'sort', label: 'Sort' } }, { sort: { by: '' } });
  assert.ok(s.form.invalid().length >= 1, 'sort {by: ""}');
  const e = make(EVERY, { every: ['5s', { when: 'x', value: '1m' }] });
  type(field(e.root, 'every[1].value'), '');
  assert.deepEqual(e.form.invalid().map((x) => x.label), ['Value']);
  // a required field that is simply absent is left to the server (Phase 1)
  assert.deepEqual(make({ u: { type: 'template', label: 'URL', required: true } }, {}).form.invalid(), []);
});

test('mergeRule: a number property stays a number', () => {
  const { root, last } = make({ style: { type: 'mergeRule', label: 'Style' } }, { style: [{ opacity: 0.5, color: 'red' }] });
  const f = field(root, 'style[0].opacity');
  const num = q(f, '.field-number');
  num.value = '0.7';
  fire(num, 'change');
  assert.deepEqual(last().style[0], { opacity: 0.7, color: 'red' });
});

test('rule: false, 0 and "" round-trip; a lone {when, value} is a one-row rule', () => {
  const B = { e: { type: 'rule', label: 'E', of: { type: 'bool' } } };
  for (const v of [false, [false, { when: 'x', value: false }]]) assert.deepEqual(make(B, { e: v }).form.value(), { e: v });
  const N = { e: { type: 'rule', label: 'E', of: { type: 'number' } } };
  for (const v of [0, [0, { when: 'x', value: 0 }]]) assert.deepEqual(make(N, { e: v }).form.value(), { e: v });
  const S = { e: { type: 'rule', label: 'E', of: { type: 'string' } } };
  for (const v of ['', ['', { when: 'x', value: '' }]]) assert.deepEqual(make(S, { e: v }).form.value(), { e: v });
  const { root, last, form } = make(EVERY, { every: { when: 'x', value: '1h' } }, { whenContext: { x: true } });
  assert.deepEqual(form.value(), { every: { when: 'x', value: '1h' } });
  assert.equal(all(root, 'sf-rule-row').length, 1, 'shown as one rule row, not JSON');
  assert.equal(all(root, 'sf-misfit').length, 0);
  type(field(root, 'every.value'), '2h');
  assert.deepEqual(last().every, { when: 'x', value: '2h' });
  click(q(root, '.sf-add-row-rule'));
  assert.deepEqual(last().every, [{ when: 'x', value: '2h' }, { value: '2h' }]);
});

test('templatePreview masks every secret tag, filters included', () => {
  assert.equal(E.templatePreview('a {{ secret:x | upper }} b {{secret:y}}', {}), 'a ‹secret:x› b ‹secret:y›');
});

test('sort: sorting.js sortErrors flags malformed keys (invalid())', () => {
  const { form } = make({ sort: { type: 'sort', label: 'Sort' } }, { sort: [{ by: 'a', as: 'date' }] });
  assert.match(form.invalid().map((x) => x.problem).join(), /as must be "time"/);
});

test('CONTEXT_KEYS lists the clock/units settings', () => {
  assert.ok(E.CONTEXT_KEYS.some(([k]) => k.includes('settings.clock') && k.includes('settings.units')));
});
