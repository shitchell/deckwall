// Registry (app/ui/js/registry.js): completeness against the CSS, the shared check()
// vectors, entries/label, and the control() factory on the fake DOM.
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
const fire = (node, type) => node.dispatchEvent({ type });

const R = await import('../../app/ui/js/registry.js');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const raw = JSON.parse(read('../../spec/registry.json'));
const reg = R.use(JSON.parse(read('../../spec/registry.json')));
const cssDir = new URL('../../app/ui/css/', import.meta.url);
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const css = (f) => stripComments(readFileSync(new URL(f, cssDir), 'utf8'));

function rootDefaults(text) {
  const out = {};
  let depth = 0;
  let start = 0;
  let selector = '';
  let bodyStart = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      if (depth === 0) {
        selector = text.slice(start, i).trim();
        bodyStart = i + 1;
      }
      depth++;
    } else if (text[i] === '}') {
      depth--;
      if (depth === 0) {
        if (selector === ':root') {
          for (const decl of text.slice(bodyStart, i).split(';')) {
            const at = decl.indexOf(':');
            const name = decl.slice(0, at).trim();
            if (at > 0 && name.startsWith('--')) out[name] = decl.slice(at + 1).trim().split(/\s+/).join(' ');
          }
        }
        start = i + 1;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ completeness

test('every --variable in app/ui/css/*.css has a labelled entry', () => {
  const missing = [];
  for (const f of readdirSync(cssDir).filter((f) => f.endsWith('.css'))) {
    for (const [name] of css(f).matchAll(/(?<![\w-])--[a-zA-Z][\w-]*/g)) {
      if (!reg.themeVars[name]) missing.push(`${name} (${f})`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test('theme var defaults equal base.css :root', () => {
  const root = rootDefaults(css('base.css'));
  for (const [name, e] of Object.entries(reg.themeVars)) assert.equal(root[name], e.default, name);
});

test('every entry has a label, a known group, type and level, and a valid default', () => {
  const types = ['color', 'size', 'font', 'image', 'blur', 'number', 'select', 'bool', 'duration', 'rule', 'json', 'string'];
  for (const kind of ['themeVars', 'settings']) {
    for (const e of R.entries(kind)) {
      assert.ok(e.label && e.label.trim(), e.name);
      assert.ok(reg.groups[kind].includes(e.group), `${e.name}: ${e.group}`);
      assert.ok(types.includes(e.type), `${e.name}: ${e.type}`);
      assert.ok(['basic', 'advanced'].includes(e.level), e.name);
      // rule/json settings may omit default in the file (the server fills it from code)
      if ('default' in e) assert.equal(R.check(e, e.default), null, e.name);
      else assert.ok(kind === 'settings' && ['rule', 'json'].includes(e.type), e.name);
    }
  }
});

test('a rule or json entry\'s schema names a type the schema form renders (twin of app/registry.py lint)', async () => {
  const { TYPES } = await import('../../app/ui/js/schemaform.js');
  const withSchema = R.entries('settings').filter((e) => e.schema);
  assert.ok(withSchema.length >= 10);
  // Graphical config: no rule or json setting is left without a form.
  for (const e of R.entries('settings')) {
    if (!['rule', 'json'].includes(e.type)) continue;
    assert.ok(e.schema, `${e.name} has no schema`);
    assert.notEqual(e.schema.type, 'json', `${e.name}: its schema is just JSON`);
  }
  for (const e of withSchema) {
    assert.ok(['rule', 'json'].includes(e.type), e.name);
    assert.ok(TYPES.includes(e.schema.type), `${e.name}: ${e.schema.type}`);
    if (e.schema.of) assert.ok(TYPES.includes(e.schema.of.type), `${e.name}: of ${e.schema.of.type}`);
  }
});

test('roles: what a satellite uses (twin of app/registry.py lint and roles())', () => {
  const sat = R.entries('settings', { role: 'satellite' }).map((e) => e.name);
  assert.deepEqual(sat, ['sourceTimeout', 'todo.providers', 'todo.archiveAfter', 'node.name', 'discovery.enabled', 'discovery.port', 'discovery.every',
    'open.command', 'server.port', 'server.maxBodyMB', 'server.allowedHosts', 'update.mode', 'update.every', 'update.prerelease']);
  assert.deepEqual(R.roles(R.get('theme')), ['home']);
  assert.equal(R.entries('settings', { role: 'home' }).length, R.entries('settings').length);
  for (const e of R.entries('settings')) {
    if (!('roles' in e)) continue;
    assert.ok(Array.isArray(e.roles) && e.roles.length && e.roles.every((x) => ['home', 'satellite'].includes(x)), e.name);
  }
  for (const e of R.entries('themeVars')) assert.ok(!('roles' in e), e.name);
});

test('shared check() vectors agree with app/registry.py', () => {
  const { vectors } = JSON.parse(read('../../spec/registry-vectors.json'));
  assert.ok(vectors.length >= 40);
  for (const [kind, name, value, ok] of vectors) {
    const problem = R.check(reg[kind][name], value);
    assert.equal(problem === null, ok, `${kind} ${name} ${JSON.stringify(value)}: ${problem}`);
  }
});

// -------------------------------------------------------------------- lookups

test('entries() keeps file order and filters by group and level', () => {
  assert.deepEqual(R.entries('themeVars').map((e) => e.name), Object.keys(raw.themeVars));
  const glass = R.entries('themeVars', { group: 'Glass' }).map((e) => e.name);
  assert.deepEqual(glass, ['--glass-blur', '--glass-tint', '--glass-border']);
  const basicGlass = R.entries('themeVars', { group: 'Glass', level: 'basic' }).map((e) => e.name);
  assert.deepEqual(basicGlass, ['--glass-blur', '--glass-tint']);
  const basic = R.entries('settings', { level: 'basic' }).map((e) => e.name);
  assert.ok(basic.includes('longPressMs') && basic.includes('dashboard'));
  assert.ok(!basic.includes('theme')); // the theme picker (U5) is the basic theme UI
  assert.equal(R.get('theme').choices, 'themes');
  assert.equal(R.get('dashboard').choices, 'dashboards');
  assert.deepEqual(R.groups('settings'), raw.groups.settings);
});

test('label() and get()', () => {
  assert.equal(R.label('--card-bg'), 'Card background');
  assert.equal(R.label('albums.screenMax'), 'Screen photo size');
  assert.equal(R.label('--nope'), '--nope');
  assert.equal(R.get('--card-bg').kind, 'themeVars');
  assert.equal(R.get('focus.mode').kind, 'settings');
  assert.equal(R.get('nope'), null);
});

test('load() fetches once, caches, and retries after a failure', async () => {
  // a fresh module instance so the cache starts empty
  const M = await import('../../app/ui/js/registry.js?fresh');
  let calls = 0;
  await assert.rejects(M.load({ fetch: async () => { calls++; throw new Error('down'); } }), /down/);
  const fetch = async () => {
    calls++;
    return JSON.parse(read('../../spec/registry.json'));
  };
  const a = await M.load({ fetch });
  const b = await M.load({ fetch });
  assert.equal(a, b);
  assert.equal(calls, 2);
  assert.equal(M.get('--bg').name, '--bg');
});

// -------------------------------------------------------------------- control()

function make(name, value, opts) {
  const calls = [];
  const field = R.control(R.get(name), value, (v, info) => calls.push([v, info.final]), opts);
  return { field, calls, q: (s) => field.querySelector(s), error: () => field.querySelector('.field-error') };
}

test('control: field structure, label, variable name, help, data attrs', () => {
  const { field, q } = make('--card-bg', '#1a2130');
  assert.equal(field.tagName, 'DIV');
  assert.ok(field.classList.contains('field') && field.classList.contains('field-color'));
  assert.equal(field.dataset ? field.getAttribute('data-name') : '', '--card-bg');
  assert.equal(field.getAttribute('data-level'), 'basic');
  assert.match(q('.field-label').textContent, /^Card background/);
  assert.equal(q('.field-name').textContent, '--card-bg');
  assert.equal(q('.field-label').getAttribute('for'), q('.field-color').id);
  assert.equal(q('.field-help').textContent, 'Fill colour of every card');
  assert.equal(q('.field-error').hidden, true);
  // settings fields don't show a dotted key as a variable name
  assert.equal(make('longPressMs', 600).q('.field-name'), null);
});

test('control color: picker + alpha + text, emits CSS strings', () => {
  const { q, calls, error } = make('--glass-tint', 'rgba(26, 33, 48, 0.55)');
  assert.equal(q('.field-color').type, 'color');
  assert.equal(q('.field-color').value, '#1a2130');
  assert.equal(q('.field-alpha').value, '55');
  q('.field-alpha').value = '100';
  fire(q('.field-alpha'), 'input');
  assert.deepEqual(calls.pop(), ['#1a2130', false]);
  q('.field-color').value = '#ff0000';
  q('.field-alpha').value = '50';
  fire(q('.field-color'), 'change');
  assert.deepEqual(calls.pop(), ['rgba(255, 0, 0, 0.5)', true]);
  assert.equal(q('.field-text').value, 'rgba(255, 0, 0, 0.5)');
  // text: any CSS colour; syncs the picker; invalid shows an error and doesn't emit
  q('.field-text').value = '#00ff0080';
  fire(q('.field-text'), 'change');
  assert.deepEqual(calls.pop(), ['#00ff0080', true]);
  assert.equal(q('.field-color').value, '#00ff00');
  assert.equal(q('.field-alpha').value, '50');
  q('.field-text').value = 'nope nope';
  fire(q('.field-text'), 'input'); // mid-typing: no emit, no red text yet
  assert.equal(calls.length, 0);
  assert.equal(error().hidden, true);
  fire(q('.field-text'), 'change');
  assert.equal(calls.length, 0);
  assert.equal(error().hidden, false);
  assert.match(error().textContent, /not a colour/);
  q('.field-text').value = '#123'; // a valid value clears it, even mid-typing
  fire(q('.field-text'), 'input');
  assert.deepEqual(calls.pop(), ['#123', false]);
  assert.equal(error().hidden, true);
});

test('control size: range + number + unit select; calc() falls back to text', () => {
  const { q, calls } = make('--card-radius', '14px');
  assert.equal(q('.field-range').type, 'range');
  assert.equal(q('.field-number').value, '14');
  assert.equal(q('.field-range').max, '40');
  assert.equal(q('.field-unit').value, 'px');
  q('.field-range').value = '20';
  fire(q('.field-range'), 'input');
  assert.deepEqual(calls.pop(), ['20px', false]);
  assert.equal(q('.field-number').value, '20');
  q('.field-number').value = '16';
  q('.field-unit').value = 'rem'; // 16px -> 1rem (1rem = 16px)
  fire(q('.field-unit'), 'change');
  assert.deepEqual(calls.pop(), ['1rem', true]);
  assert.equal(q('.field-number').value, '1');
  assert.equal(q('.field-range').max, '6');
  q('.field-unit').value = 'px';
  fire(q('.field-unit'), 'change');
  assert.deepEqual(calls.pop(), ['16px', true]);
  // no conversion between vh and rem: clamp into the new unit's range instead
  const row = make('--auto-row', '30vh');
  row.q('.field-unit').value = 'rem';
  fire(row.q('.field-unit'), 'change');
  assert.deepEqual(row.calls.pop(), ['6rem', true]);
  const odd = make('--gap', 'calc(2px + 1vh)');
  assert.equal(odd.q('.field-range'), null);
  assert.equal(odd.q('.field-text').value, 'calc(2px + 1vh)');
});

test('control blur: px only, capped at 40', () => {
  const { q, calls } = make('--glass-blur', '12px');
  assert.equal(q('.field-range').max, '40');
  assert.equal(q('.field-unit-label').textContent, 'px');
  q('.field-number').value = '0';
  fire(q('.field-number'), 'change');
  assert.deepEqual(calls.pop(), ['0px', true]);
});

test('control number: themeVars emit strings, settings emit numbers', () => {
  const t = make('--bg-dim', '0');
  t.q('.field-range').value = '0.4';
  fire(t.q('.field-range'), 'change');
  assert.deepEqual(t.calls.pop(), ['0.4', true]);
  const s = make('longPressMs', 600);
  assert.equal(s.q('.field-range').min, '200');
  assert.equal(s.q('.field-unit-label').textContent, 'ms');
  s.q('.field-number').value = '900';
  fire(s.q('.field-number'), 'change');
  assert.deepEqual(s.calls.pop(), [900, true]);
  s.q('.field-number').value = '9000'; // out of range: error, no emit
  fire(s.q('.field-number'), 'change');
  assert.equal(s.calls.length, 0);
  assert.match(s.error().textContent, /from 200 to 2000/);
});

test('control number: a settings number with no value and no default is an empty number input', () => {
  const e = { kind: 'settings', name: 'limit', label: 'Limit', type: 'number', default: null, min: 1 };
  const calls = [];
  const field = R.control(e, undefined, (v, info) => calls.push([v, info.final]));
  const num = field.querySelector('.field-number');
  assert.ok(num, 'a number input, not the text fallback');
  assert.equal(field.querySelector('.field-text'), null);
  assert.equal(num.value, '');
  num.value = '5';
  fire(num, 'change');
  assert.deepEqual(calls.pop(), [5, true]);
  num.value = '';
  fire(num, 'change');
  assert.deepEqual(calls.pop(), [null, true]); // emptied: back to no value
  num.value = '0';
  fire(num, 'change');
  assert.equal(calls.length, 0); // below min: error, no emit
  assert.match(field.querySelector('.field-error').textContent, /from 1 to any/);
});

test('control select: options from the registry; unknown value kept', () => {
  const { q, calls } = make('--card-style', 'solid');
  const opts = q('.field-select').children.map((o) => o.value);
  assert.deepEqual(opts, ['solid', 'tonal', 'outlined', 'glass']);
  q('.field-select').value = 'glass';
  fire(q('.field-select'), 'change');
  assert.deepEqual(calls.pop(), ['glass', true]);
  const custom = make('--ease', 'steps(4)');
  assert.equal(custom.q('.field-select').children.at(-1).value, 'steps(4)');
});

test('control bool: a switch emitting booleans for settings', () => {
  const { q, calls } = make('discovery.enabled', undefined); // undefined -> default (true)
  const sw = q('.field-switch');
  assert.equal(sw.type, 'checkbox');
  assert.equal(sw.getAttribute('role'), 'switch');
  assert.equal(sw.checked, true);
  sw.checked = false;
  fire(sw, 'change');
  assert.deepEqual(calls.pop(), [false, true]);
});

test('control font: stack select + custom text', () => {
  const { q, calls } = make('--font', 'Georgia, "Noto Serif", "Droid Serif", serif');
  assert.equal(q('.field-text').hidden, true);
  q('.field-select').value = '__custom__';
  fire(q('.field-select'), 'change');
  assert.equal(q('.field-text').hidden, false);
  assert.equal(calls.length, 0);
  q('.field-text').value = 'Comic Sans MS, cursive';
  fire(q('.field-text'), 'change');
  assert.deepEqual(calls.pop(), ['Comic Sans MS, cursive', true]);
  const other = make('--font', 'Papyrus');
  assert.equal(other.q('.field-select').value, '__custom__');
  assert.equal(other.q('.field-text').hidden, false);
});

test('control image: URL wrapping, gradients, none, pick-from-album event', () => {
  assert.equal(make('--bg-image', 'none').q('.field-pick'), null); // only with opts.albumPicker
  const { field, q, calls } = make('--bg-image', 'none', { albumPicker: true });
  q('.field-text').value = '/media/trip/a.jpg?size=screen';
  fire(q('.field-text'), 'change');
  assert.deepEqual(calls.pop(), ['url("/media/trip/a.jpg?size=screen")', true]);
  const g = field.querySelectorAll('.field-gradient');
  assert.equal(g.length, R.GRADIENTS.length);
  fire(g[0], 'click');
  assert.deepEqual(calls.pop(), [R.GRADIENTS[0][1], true]);
  fire(q('.field-none'), 'click');
  assert.deepEqual(calls.pop(), ['none', true]);
  let detail = null;
  const parent = doc.createElement('section');
  parent.append(field);
  let prevented = false;
  parent.addEventListener('pick-image', (ev) => {
    assert.equal(ev.cancelable, true);
    ev.preventDefault();
    prevented = ev.defaultPrevented;
    detail = ev.detail;
  });
  fire(q('.field-pick'), 'click');
  assert.equal(prevented, true);
  assert.equal(detail.entry.name, '--bg-image');
  detail.set('url("/media/trip/b.jpg")');
  assert.deepEqual(calls.pop(), ['url("/media/trip/b.jpg")', true]);
  assert.equal(q('.field-text').value, 'url("/media/trip/b.jpg")');
});

test('control rule/json: textarea, parse errors shown, parsed values emitted', () => {
  const { q, calls, error } = make('theme', 'midnight');
  assert.equal(q('.field-json').value, '"midnight"');
  assert.equal(q('.field-json').spellcheck, false); // el() keeps false props
  assert.equal(q('.field-mode'), null); // no choices -> no mode switch
  q('.field-json').value = '["midnight", {"when": "time.hour > 7", "value": "daylight"';
  fire(q('.field-json'), 'change');
  assert.equal(calls.length, 0);
  assert.match(error().textContent, /not valid JSON/);
  q('.field-json').value = '["midnight", {"when": "time.hour > 7", "value": "daylight"}]';
  fire(q('.field-json'), 'change');
  assert.deepEqual(calls.pop(), [['midnight', { when: 'time.hour > 7', value: 'daylight' }], true]);
  assert.equal(error().hidden, true);
  const nodes = make('nodes', {});
  nodes.q('.field-json').value = '[]';
  fire(nodes.q('.field-json'), 'change');
  assert.equal(nodes.calls.length, 0);
  assert.match(nodes.error().textContent, /must be an object/);
});

const THEMES = [{ value: 'midnight', label: 'Midnight' }, { value: 'daylight', label: 'Daylight' }];

test('control rule + opts.choices: select for a plain value, "Use rules…" swaps to the textarea', () => {
  const { q, calls } = make('theme', 'midnight', { choices: THEMES });
  const sel = q('.field-select');
  assert.deepEqual(sel.children.map((o) => o.value), ['midnight', 'daylight', '__rules__']);
  assert.equal(sel.children.at(-1).textContent, 'Use rules…');
  assert.equal(q('.field-json'), null);
  sel.value = 'daylight';
  fire(sel, 'change');
  assert.deepEqual(calls.pop(), ['daylight', true]);
  sel.value = '__rules__';
  fire(sel, 'change');
  assert.equal(calls.length, 0); // switching modes doesn't change the setting
  assert.equal(q('.field-select'), null);
  assert.deepEqual(JSON.parse(q('.field-json').value), ['daylight']);
  assert.equal(q('.field-mode').textContent, 'Use a single value');
  // unknown ids are kept; null shows the default
  assert.equal(make('theme', 'paper', { choices: THEMES }).q('.field-select').children[2].textContent, 'Custom: paper');
  assert.equal(make('theme', null, { choices: THEMES }).q('.field-select').value, 'midnight');
});

test('control rule + opts.choices: a rule list shows the textarea and "Use a single value"', () => {
  const rules = ['midnight', { when: 'time.hour in 7..18', value: 'daylight' }];
  const { q, calls } = make('theme', rules, { choices: THEMES });
  assert.equal(q('.field-select'), null);
  assert.deepEqual(JSON.parse(q('.field-json').value), rules);
  fire(q('.field-mode'), 'click');
  assert.deepEqual(calls.pop(), ['midnight', true]); // the list's first plain string
  assert.equal(q('.field-select').value, 'midnight');
  assert.equal(q('.field-json'), null);
  const noPlain = make('dashboard', [{ when: 'time.hour > 22', value: 'photos' }], { choices: [{ value: 'main', label: 'Main' }] });
  fire(noPlain.q('.field-mode'), 'click');
  assert.deepEqual(noPlain.calls.pop(), ['main', true]); // else the default
});

test('control string/duration: text; null-default strings empty to null', () => {
  const s = make('albums.root', null);
  assert.equal(s.q('.field-text').value, '');
  s.q('.field-text').value = '/sdcard/Pictures';
  fire(s.q('.field-text'), 'change');
  assert.deepEqual(s.calls.pop(), ['/sdcard/Pictures', true]);
  s.q('.field-text').value = '  ';
  fire(s.q('.field-text'), 'change');
  assert.deepEqual(s.calls.pop(), [null, true]);
  const d = make('screen.manualHold', '30m');
  d.q('.field-text').value = 'soon';
  fire(d.q('.field-text'), 'change');
  assert.equal(d.calls.length, 0);
  d.q('.field-text').value = '2h';
  fire(d.q('.field-text'), 'change');
  assert.deepEqual(d.calls.pop(), ['2h', true]);
});

test('control duration (settings): a bare number is seconds', () => {
  const d = make('screen.manualHold', 30);
  assert.equal(d.q('.field-text').value, '30');
  d.q('.field-text').value = '45';
  fire(d.q('.field-text'), 'change');
  assert.deepEqual(d.calls.pop(), [45, true]);
  d.q('.field-text').value = '1.5';
  fire(d.q('.field-text'), 'change');
  assert.deepEqual(d.calls.pop(), [1.5, true]);
  const t = make('--motion-fast', '200ms'); // theme vars stay CSS times
  t.q('.field-text').value = '45';
  fire(t.q('.field-text'), 'change');
  assert.equal(t.calls.length, 0);
});

test('control number: a null-default number with a value empties to null', () => {
  for (const extra of [{}, { min: 1, max: 9 }]) {
    const e = { kind: 'settings', name: 'limit', label: 'Limit', type: 'number', default: null, ...extra };
    const calls = [];
    const field = R.control(e, 5, (v, info) => calls.push([v, info.final]));
    const num = field.querySelector('.field-number');
    assert.equal(num.value, '5');
    num.value = '';
    fire(num, 'change');
    assert.deepEqual(calls.pop(), [null, true], JSON.stringify(extra));
    assert.equal(field.problem, null);
  }
});

test('control: field.problem holds the current rejected input until a valid one', () => {
  const s = make('longPressMs', 600);
  assert.equal(s.field.problem, null);
  s.q('.field-number').value = '9000';
  fire(s.q('.field-number'), 'input'); // mid-typing: not shown, but remembered
  assert.match(s.field.problem, /from 200 to 2000/);
  assert.equal(s.error().hidden, true);
  fire(s.q('.field-number'), 'change');
  assert.equal(s.error().hidden, false);
  s.q('.field-number').value = '700';
  fire(s.q('.field-number'), 'change');
  assert.equal(s.field.problem, null);
  const j = make('chrome', {});
  j.q('textarea').value = '{"a": 2,';
  fire(j.q('textarea'), 'change');
  assert.match(j.field.problem, /not valid JSON/);
  j.field.setValue({});
  assert.equal(j.field.problem, null); // a re-render drops it
});

test('control opts: trim false keeps spaces; validate rejects; liveErrors shows them while typing', () => {
  const e = { kind: 'settings', name: 't', label: 'T', type: 'string', default: null };
  const calls = [];
  const keep = R.control(e, null, (v) => calls.push(v), { trim: false });
  const input = keep.querySelector('.field-text');
  input.value = '  hi ';
  fire(input, 'change');
  assert.equal(calls.pop(), '  hi ');
  const trimmed = R.control(e, null, (v) => calls.push(v));
  trimmed.querySelector('.field-text').value = '  hi ';
  fire(trimmed.querySelector('.field-text'), 'change');
  assert.equal(calls.pop(), 'hi');
  const v = R.control(e, null, (x) => calls.push(x), { validate: (x) => (x === 'bad' ? 'is bad' : null), liveErrors: true });
  const vi = v.querySelector('.field-text');
  vi.value = 'bad';
  fire(vi, 'input');
  assert.equal(calls.length, 0);
  assert.equal(v.problem, 'is bad');
  assert.equal(v.querySelector('.field-error').hidden, false); // shown while typing
  vi.value = 'good';
  fire(vi, 'input');
  assert.equal(calls.pop(), 'good');
  assert.equal(v.problem, null);
  assert.equal(v.querySelector('.field-error').hidden, true);
});

test('control: setValue re-renders without emitting', () => {
  const { field, q, calls } = make('--card-bg', '#1a2130');
  field.setValue('#ffffff');
  assert.equal(q('.field-color').value, '#ffffff');
  assert.equal(calls.length, 0);
});

test('every registry entry renders a control', () => {
  for (const kind of ['themeVars', 'settings']) {
    for (const e of R.entries(kind)) {
      const field = R.control(e, undefined, () => {});
      assert.ok(field.querySelector('.field-input').children.length > 0, e.name);
    }
  }
});

test('colour helpers', () => {
  assert.deepEqual(R.parseColor('#abc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepEqual(R.parseColor('rgba(1, 2, 3, 0.5)'), { r: 1, g: 2, b: 3, a: 0.5 });
  assert.deepEqual(R.parseColor('rgb(1 2 3 / 50%)'), { r: 1, g: 2, b: 3, a: 0.5 });
  assert.equal(R.parseColor('var(--fg)'), null);
  assert.equal(R.formatColor({ r: 255, g: 0, b: 16, a: 1 }), '#ff0010');
  assert.equal(R.formatColor({ r: 255, g: 0, b: 16, a: 0.25 }), 'rgba(255, 0, 16, 0.25)');
});

test('registry.js uses no innerHTML and no Chromium>106 APIs', () => {
  const src = read('../../app/ui/js/registry.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|toSorted|toReversed|groupBy|\.with\(/);
});

// Theme vars that no stylesheet reads with var(): the JS file that consumes each one.
const JS_CONSUMED = {
  '--card-style': '../../app/ui/js/card.js',
  '--todo-indent': '../../app/ui/js/views/todo.js', // a row's padding-left, set inline per depth
};

test('every theme var is consumed by var() in the CSS or by its JS consumer', () => {
  const used = new Set();
  for (const f of readdirSync(cssDir).filter((f) => f.endsWith('.css'))) {
    for (const [, name] of css(f).matchAll(/var\(\s*(--[a-zA-Z][\w-]*)/g)) used.add(name);
  }
  const unused = Object.keys(reg.themeVars).filter(
    (name) => !used.has(name) && !(JS_CONSUMED[name] && read(JS_CONSUMED[name]).includes(`'${name}'`)),
  );
  assert.deepEqual(unused, []);
});
