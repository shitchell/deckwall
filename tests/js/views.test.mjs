import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDOM } from './fakedom.mjs';
import { readFileSync } from 'node:fs';
import { parseDuration, durationSeconds, fitFontSize, itemKey, toggleExpanded } from '../../app/ui/js/views/util.js';
import { sparkPoints, sparkPath } from '../../app/ui/js/views/sparkline.js';
import { Sequencer, screenUrl, cssUrl } from '../../app/ui/js/views/slideshow.js';
import { tailLines } from '../../app/ui/js/views/logtail.js';
import { buildSrcdoc, THEME_VARS, CSP, scriptJSON, fillFrame } from '../../app/ui/js/views/html.js';
import { KINDS as unitsKinds } from '../../app/ui/js/units.js';
import vm from 'node:vm';
import { normalizeItems } from '../../app/ui/js/views/list.js';
import { columnsFor, agoText, statusKind, initialsOf, columnsToDrop } from '../../app/ui/js/views/table.js';
import { entriesOf, rowsOf } from '../../app/ui/js/views/kv.js';
import { parseBignum } from '../../app/ui/js/views/bignum.js';
import { abbreviateCount, countText } from '../../app/ui/js/views/counters.js';
import { ICON_NAMES, iconElement } from '../../app/ui/js/icons.js';
import { itemFromElement } from '../../app/ui/js/gestures.js';

const NAMES = ['bignum', 'list', 'table', 'kv', 'text', 'logtail', 'image', 'slideshow', 'sparkline', 'html', 'template', 'clock', 'counters', 'stack', 'calendar'];
const views = {};
for (const n of NAMES) views[n] = (await import(`../../app/ui/js/views/${n}.js`)).default;

test('every view module exports {render, update?, destroy?}', () => {
  for (const n of NAMES) {
    assert.equal(typeof views[n].render, 'function', n);
    for (const k of ['update', 'destroy']) if (k in views[n]) assert.equal(typeof views[n][k], 'function', `${n}.${k}`);
  }
});

test('durationSeconds matches spec/duration-vectors.json (shared with app/config.py)', () => {
  const vectors = JSON.parse(readFileSync(new URL('../../spec/duration-vectors.json', import.meta.url), 'utf8'));
  assert.ok(vectors.length >= 30);
  for (const v of vectors) {
    const got = durationSeconds(v.in);
    if (v.error) assert.equal(got, null, JSON.stringify(v.in));
    else assert.ok(got !== null && Math.abs(got - v.seconds) < 1e-9, `${JSON.stringify(v.in)} -> ${got}`);
  }
});

test('parseDuration returns milliseconds, default on invalid', () => {
  assert.equal(parseDuration('20s'), 20000);
  assert.equal(parseDuration('1.2s'), 1200);
  assert.equal(parseDuration('.5s'), 500);
  assert.equal(parseDuration('500ms'), 500);
  assert.equal(parseDuration(20), 20000); // a number is seconds
  assert.equal(parseDuration('750', 42), 42); // a string needs a unit
  assert.equal(parseDuration(undefined, 42), 42);
  assert.equal(parseDuration(-5, 42), 42);
});

test('sparkPoints: numbers and {t, v}', () => {
  assert.deepEqual(sparkPoints([1, 2, 3]), [[0, 1], [1, 2], [2, 3]]);
  assert.deepEqual(sparkPoints([{ t: 10, v: 1 }, { t: 30, v: 5 }]), [[10, 1], [30, 5]]);
  // no t on some points -> index on x
  assert.deepEqual(sparkPoints([{ v: 1 }, { t: 3, v: 2 }]), [[0, 1], [1, 2]]);
  // non-numeric values are dropped
  assert.deepEqual(sparkPoints([1, 'x', null, '4']), [[0, 1], [3, 4]]);
  assert.deepEqual(sparkPoints('nope'), []);
});

test('sparkPath maps into the box (y up)', () => {
  const r = sparkPath([0, 10, 5], 100, 20, 0);
  assert.equal(r.d, 'M0,20L50,0L100,10');
  assert.equal(r.min, 0);
  assert.equal(r.max, 10);
  assert.equal(r.last, 5);
});

test('sparkPath: flat line sits mid-height, single point is a dot, empty is empty', () => {
  assert.equal(sparkPath([3, 3], 100, 20, 0).d, 'M0,10L100,10');
  assert.equal(sparkPath([7], 100, 20, 0).d, 'M0,10L100,10');
  assert.equal(sparkPath([], 100, 20, 0).d, '');
  assert.equal(sparkPath([1, 2], 100, 20, 2).d, 'M2,18L98,2');
});

test('Sequencer sequential wraps', () => {
  const s = new Sequencer(3, 'sequential');
  assert.deepEqual([s.next(), s.next(), s.next(), s.next()], [0, 1, 2, 0]);
  assert.equal(s.peek(), 1);
});

test('Sequencer shuffle visits every item once per cycle', () => {
  let x = 0.123;
  const rand = () => ((x = (x * 9301 + 0.49297) % 1), x);
  const s = new Sequencer(5, 'shuffle', rand);
  const cycle1 = [0, 1, 2, 3, 4].map(() => s.next());
  const cycle2 = [0, 1, 2, 3, 4].map(() => s.next());
  assert.deepEqual([...cycle1].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual([...cycle2].sort(), [0, 1, 2, 3, 4]);
});

test('Sequencer random never repeats the current item', () => {
  const s = new Sequencer(2, 'random', () => 0);
  const seen = [s.next(), s.next(), s.next(), s.next()];
  for (let k = 1; k < seen.length; k++) assert.notEqual(seen[k], seen[k - 1]);
});

test('Sequencer peek matches next, and resize keeps it in range', () => {
  for (const order of ['sequential', 'shuffle', 'random']) {
    const s = new Sequencer(4, order);
    for (let k = 0; k < 10; k++) {
      const p = s.peek();
      assert.equal(s.next(), p, order);
    }
    s.resize(2);
    for (let k = 0; k < 5; k++) assert.ok(s.next() < 2, order);
  }
  const one = new Sequencer(1, 'random');
  assert.deepEqual([one.next(), one.next()], [0, 0]);
  const none = new Sequencer(0, 'sequential');
  assert.equal(none.next(), -1);
});

test('screenUrl appends ?size=screen (or &size=screen)', () => {
  assert.equal(screenUrl({ url: '/media/a/b.jpg' }), '/media/a/b.jpg?size=screen');
  assert.equal(screenUrl({ url: '/media/a/b.jpg?v=1' }), '/media/a/b.jpg?v=1&size=screen');
  assert.equal(screenUrl('/x.png'), '/x.png?size=screen');
  assert.equal(screenUrl({}), '');
});

test('tailLines', () => {
  assert.deepEqual(tailLines('a\nb\nc', 2), ['b', 'c']);
  assert.deepEqual(tailLines(['a', 'b'], 10), ['a', 'b']);
  assert.deepEqual(tailLines('a\nb\n', 10), ['a', 'b']);
  assert.deepEqual(tailLines(null, 10), []);
  assert.deepEqual(tailLines([1, { x: 1 }], 10), ['1', '{"x":1}']);
});

test('buildSrcdoc injects theme vars and neutralises </style> breakouts', () => {
  const doc = buildSrcdoc('<p>hi</p>', { '--bg': '#000', '--fg': 'red</style><script>x()</script>' });
  assert.ok(doc.includes(':root{--bg:#000;'), doc);
  assert.ok(doc.includes('<p>hi</p>'));
  assert.ok(!doc.includes('</style><script>'), doc);
  assert.ok(THEME_VARS.includes('--card-bg'));
  const body = buildSrcdoc(null, {}).split('<body>')[1];
  assert.equal(body.includes('null'), false);
});

test('normalizeItems', () => {
  assert.deepEqual(normalizeItems(['a', 2]), [
    { text: 'a', sub: '', id: null, done: undefined, url: null },
    { text: '2', sub: '', id: null, done: undefined, url: null },
  ]);
  assert.deepEqual(normalizeItems([{ title: 'T', sub: 's', id: 7, done: true, url: 'u' }]), [
    { text: 'T', sub: 's', id: 7, done: true, url: 'u' },
  ]);
  assert.deepEqual(normalizeItems('nope'), []);
});

test('columnsFor', () => {
  assert.deepEqual(columnsFor([{ a: 1, b: 2 }, { c: 3 }], {}), [
    { key: 'a', label: 'a', type: '' },
    { key: 'b', label: 'b', type: '' },
    { key: 'c', label: 'c', type: '' },
  ]);
  assert.deepEqual(columnsFor([], { columns: ['x', { key: 'y.z', label: 'Y' }, { key: 's', label: '', type: 'status' }] }), [
    { key: 'x', label: 'x', type: '' },
    { key: 'y.z', label: 'Y', type: '' },
    { key: 's', label: '', type: 'status' },
  ]);
});

test('entriesOf', () => {
  assert.deepEqual(entriesOf({ a: 1, b: 'x' }), [['a', '1'], ['b', 'x']]);
  assert.deepEqual(entriesOf([['k', true], ['n', null]]), [['k', 'true'], ['n', '']]);
  assert.deepEqual(entriesOf('x'), []);
});

test('parseBignum', () => {
  assert.deepEqual(parseBignum(42), { value: '42', label: '', unit: '' });
  assert.deepEqual(parseBignum({ value: 3.5, label: 'Load', unit: '%' }), { value: '3.5', label: 'Load', unit: '%' });
  assert.deepEqual(parseBignum(null), { value: '', label: '', unit: '' });
});

// ------------------------------------------------- rendering (fake DOM)

const card = (view, options = {}) => ({ id: 'c1', view, options });

test('list renders data-item indices, checklist state and text via textContent', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.list.render(el, [{ text: '<b>x</b>', done: true }, { text: 'y', sub: 'sub' }], card('list'), {});
  const lis = el.querySelectorAll('li');
  assert.equal(lis.length, 2);
  assert.deepEqual(lis.map((li) => li.getAttribute('data-item')), ['0', '1']);
  assert.ok(el.querySelector('ul').classList.contains('checklist'));
  assert.ok(lis[0].classList.contains('done'));
  assert.ok(el.innerHTML.includes('&lt;b&gt;x&lt;/b&gt;'));
  views.list.update(el, ['only'], card('list'), {});
  assert.equal(el.querySelectorAll('li').length, 1);
  assert.ok(!el.querySelector('ul').classList.contains('checklist'));
});

test('table empty: text in place of the table when there are no rows', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = card('table', { columns: ['a'], empty: 'No more meetings today' });
  views.table.render(el, { count: 0, items: [] }, c, {});
  assert.equal(el.querySelector('table'), null);
  assert.equal(el.querySelector('.table-empty').textContent, 'No more meetings today');
  views.table.render(el, [{ a: 1 }], c, {});
  assert.equal(el.querySelector('.table-empty'), null);
  assert.equal(el.querySelectorAll('tr').length, 2);
  // without `empty`, an empty table as before (its header row only)
  views.table.render(el, [], card('table', { columns: ['a'] }), {});
  assert.ok(el.querySelector('table'));
  assert.equal(el.querySelector('.table-empty'), null);
});

test('table rows carry data-item and dotted column keys', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.table.render(el, [{ a: { b: 1 } }, { a: { b: 2 } }], card('table', { columns: [{ key: 'a.b', label: 'AB' }] }), {});
  assert.equal(el.querySelector('th').textContent, 'AB');
  const rows = el.querySelector('tbody').querySelectorAll('tr');
  assert.deepEqual(rows.map((r) => [r.getAttribute('data-item'), r.textContent]), [['0', '1'], ['1', '2']]);
});

test('table body cells carry data-col = the column key (dotted keys verbatim)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const columns = [{ key: 'a.b', label: 'AB' }, 'name', { key: 'state', type: 'status' }, { key: 'who', type: 'avatar' }, { key: 'when', type: 'ago' }];
  views.table.render(el, [{ a: { b: 1 }, name: 'x', state: 'ok', who: 'Ada', when: null }], card('table', { columns }), {});
  const tds = el.querySelector('tbody').querySelector('tr').querySelectorAll('td');
  assert.deepEqual(tds.map((td) => td.getAttribute('data-col')), ['a.b', 'name', 'state', 'who', 'when']);
  // header cells don't carry it (cues target body cells only)
  assert.deepEqual(el.querySelectorAll('th').map((th) => th.getAttribute('data-col')), [null, null, null, null, null]);
  // columns inferred from the rows: the inferred keys
  views.table.render(el, [{ p: 1, q: 2 }], card('table'), {});
  const auto = el.querySelector('tbody').querySelector('tr').querySelectorAll('td');
  assert.deepEqual(auto.map((td) => td.getAttribute('data-col')), ['p', 'q']);
});

test('table column option drop: true is priority 1, a number is its own priority', () => {
  const cols = columnsFor([], { columns: [{ key: 'a', drop: true }, { key: 'b', drop: 3 }, { key: 'c', drop: 0 }, { key: 'd', drop: false }, { key: 'e', drop: 'x' }, 'f'] });
  assert.deepEqual(cols.map((c) => c.drop), [1, 3, 0, undefined, undefined, undefined]);
});

test('columnsToDrop: nothing when it fits with every column shown', () => {
  const cols = [{ key: 'a' }, { key: 'b', drop: 1 }];
  const seen = [];
  const out = columnsToDrop(cols, (hidden) => (seen.push([...hidden]), true));
  assert.deepEqual([...out], []);
  assert.deepEqual(seen, [[]]);
});

test('columnsToDrop: lowest priority first, one at a time, until it fits', () => {
  // indices: 0 keeps, 1 drop 2, 2 drop 1 (true), 3 drop 5
  const cols = [{ key: 'a' }, { key: 'b', drop: 2 }, { key: 'c', drop: 1 }, { key: 'd', drop: 5 }];
  const seen = [];
  const out = columnsToDrop(cols, (hidden) => (seen.push([...hidden].sort()), hidden.size >= 2));
  assert.deepEqual([...out].sort(), [1, 2]);
  assert.deepEqual(seen, [[], [2], [1, 2]]);
});

test('columnsToDrop: all droppable columns when it never fits; never a non-droppable one', () => {
  const cols = [{ key: 'a' }, { key: 'b', drop: 1 }, { key: 'c' }, { key: 'd', drop: 1 }];
  const out = columnsToDrop(cols, () => false);
  assert.deepEqual([...out].sort(), [1, 3]);
});

test('columnsToDrop: equal priorities drop the rightmost column first', () => {
  const cols = [{ key: 'a', drop: 1 }, { key: 'b', drop: 1 }, { key: 'c', drop: 1 }];
  const out = columnsToDrop(cols, (hidden) => hidden.size === 1);
  assert.deepEqual([...out], [2]);
});

test('columnsToDrop: no droppable columns never calls fits', () => {
  let calls = 0;
  const out = columnsToDrop([{ key: 'a' }, { key: 'b' }], () => (calls++, false));
  assert.equal(out.size, 0);
  assert.equal(calls, 0);
});

test('table with a drop column renders without layout (no ResizeObserver) and cleans up', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const columns = [{ key: 'name', ellipsis: true }, { key: 'host', drop: true }];
  const c = card('table', { columns });
  views.table.render(el, [{ name: 'x', host: 'h' }], c, {});
  const tds = el.querySelector('tbody').querySelector('tr').querySelectorAll('td');
  assert.deepEqual(tds.map((td) => td.classList.contains('col-dropped')), [false, false]);
  views.table.update(el, [{ name: 'y', host: 'h' }], c, {});
  assert.equal(typeof views.table.destroy, 'function');
  views.table.destroy(el);
  assert.equal(el.__dwDrop, undefined);
});

test('agoText: compact relative time, dropping zero parts', () => {
  const now = Date.parse('2026-12-04T18:00:00Z') / 1000;
  const iso = (s) => new Date((now - s) * 1000).toISOString();
  assert.equal(agoText(iso(20), now), 'now');
  assert.equal(agoText(iso(13 * 60 + 5), now), '13m ago');
  assert.equal(agoText(iso(4 * 3600), now), '4h ago');
  assert.equal(agoText(iso(3600 + 13 * 60), now), '1h13m ago');
  assert.equal(agoText(iso(26 * 3600), now), '1d2h ago');
  assert.equal(agoText(iso(48 * 3600 + 59), now), '2d ago');
  assert.equal(agoText(iso(9 * 86400 + 3600), now), '9d ago');
  // ADO sends 7 fractional digits; epoch seconds work too
  assert.equal(agoText('2026-12-04T16:46:59.7573026Z', now), '1h13m ago');
  assert.equal(agoText(now - 120, now), '2m ago');
  // a little clock skew reads as now; garbage and empties give ''
  assert.equal(agoText(iso(-30), now), 'now');
  for (const bad of [null, undefined, '', 'soon', {}]) assert.equal(agoText(bad, now), '', String(bad));
});

test('statusKind maps common build/check states', () => {
  for (const v of ['succeeded', 'success', 'passed', 'ok', true]) assert.equal(statusKind(v), 'ok', String(v));
  for (const v of ['failed', 'failure', 'error', 'bad', false]) assert.equal(statusKind(v), 'bad', String(v));
  for (const v of ['partiallySucceeded', 'warning']) assert.equal(statusKind(v), 'warn', v);
  for (const v of ['canceled', 'cancelled', 'skipped']) assert.equal(statusKind(v), 'off', v);
  for (const v of ['inProgress', 'notStarted', 'running', 'queued', 'pending', null, undefined, '']) {
    assert.equal(statusKind(v), 'busy', String(v));
  }
  assert.equal(statusKind('Succeeded'), 'ok');
  assert.equal(statusKind('weird'), 'unknown');
});

test('statusKind: work running elsewhere is background, distinct from busy; idle is off', () => {
  for (const v of ['background', 'Background', 'delegated', 'subagents']) {
    assert.equal(statusKind(v), 'background', v);
  }
  for (const v of ['idle', 'Idle']) assert.equal(statusKind(v), 'off', v);
  // the claude-sessions plugin's three status words
  assert.deepEqual(['running', 'background', 'idle'].map(statusKind), ['busy', 'background', 'off']);
});

test('statusKind: a running shell is shell; a probably-stuck one is stuck', () => {
  for (const v of ['shell', 'Shell', 'background-shell']) assert.equal(statusKind(v), 'shell', v);
  for (const v of ['stuck', 'Stuck', 'shell-stuck', 'hung']) assert.equal(statusKind(v), 'stuck', v);
  // all six claude-sessions status words
  assert.deepEqual(
    ['warn', 'stuck', 'running', 'background', 'shell', 'idle'].map(statusKind),
    ['warn', 'stuck', 'busy', 'background', 'shell', 'off'],
  );
});

test('table status cells: shell and stuck show an ASCII >_ in their own kinds', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const columns = [{ key: 'status', type: 'status', label: '' }];
  views.table.render(el, [{ status: 'shell' }, { status: 'stuck' }], card('table', { columns }), {});
  const badges = el.querySelector('tbody').querySelectorAll('tr').map((r) => r.querySelector('.status'));
  assert.ok(badges[0].classList.contains('shell'));
  assert.ok(badges[1].classList.contains('stuck'));
  assert.equal(badges[0].textContent, '>_');
  assert.equal(badges[1].textContent, '>_');
  assert.equal(badges[1].getAttribute('title'), 'stuck');
});

test('statusKind: a full context is full; a compaction is compacting', () => {
  for (const v of ['full', 'Full', 'context-full']) assert.equal(statusKind(v), 'full', v);
  for (const v of ['compacting', 'Compacting', 'compact']) assert.equal(statusKind(v), 'compacting', v);
  // all nine claude-sessions status words (errored -> bad, the existing ✗)
  assert.deepEqual(
    ['warn', 'full', 'bad', 'stuck', 'compacting', 'running', 'background', 'shell', 'idle'].map(statusKind),
    ['warn', 'full', 'bad', 'stuck', 'compacting', 'busy', 'background', 'shell', 'off'],
  );
  assert.equal(statusKind('errored'), 'bad');
});

test('table status cells: full and compacting are glyphless gauges of their own kinds', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const columns = [{ key: 'status', type: 'status', label: '' }];
  views.table.render(el, [{ status: 'full' }, { status: 'compacting' }], card('table', { columns }), {});
  const badges = el.querySelector('tbody').querySelectorAll('tr').map((r) => r.querySelector('.status'));
  assert.ok(badges[0].classList.contains('full'));
  assert.ok(badges[1].classList.contains('compacting'));
  assert.equal(badges[0].textContent, '');
  assert.equal(badges[1].textContent, '');
  assert.equal(badges[0].getAttribute('title'), 'full');
  assert.equal(badges[1].getAttribute('title'), 'compacting');
});

test('initialsOf: first and last word, or a given override', () => {
  assert.equal(initialsOf('Shaun Mitchell'), 'SM');
  assert.equal(initialsOf('Ada Lovelace King'), 'AK');
  assert.equal(initialsOf('cher'), 'C');
  assert.equal(initialsOf(''), '?');
  assert.equal(initialsOf({ name: 'Shaun Mitchell', initials: '⏱' }), '⏱');
  assert.equal(initialsOf({ name: 'shaun mitchell' }), 'SM');
});

test('table status cells: background is a glyphless spinner of its own kind; idle a dash', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const columns = [{ key: 'status', type: 'status', label: '' }];
  views.table.render(el, [{ status: 'background' }, { status: 'idle' }], card('table', { columns }), {});
  const badges = el.querySelector('tbody').querySelectorAll('tr').map((r) => r.querySelector('.status'));
  assert.ok(badges[0].classList.contains('background'));
  assert.ok(!badges[0].classList.contains('busy'));
  assert.equal(badges[0].textContent, '');
  assert.equal(badges[0].getAttribute('title'), 'background');
  assert.ok(badges[1].classList.contains('off'));
  assert.equal(badges[1].textContent, '–');
});

test('table column types: status, ago and avatar cells', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const columns = [
    { key: 'state', type: 'status', label: '' },
    { key: 'pipeline', label: 'Pipeline' },
    { key: 'who', type: 'avatar', label: 'Who' },
    { key: 'when', type: 'ago', label: 'When' },
  ];
  const recent = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const rows = [
    { state: 'failed', pipeline: 'audit', who: { name: 'Shaun Mitchell', image: 'https://x/a.png' }, when: recent },
    { state: 'inProgress', pipeline: 'tests', who: { name: 'Scheduled', initials: '⏱' }, when: null },
    { state: 'succeeded', pipeline: 'web', who: 'Ada Lovelace', when: recent },
  ];
  views.table.render(el, rows, card('table', { columns }), {});
  const ths = el.querySelectorAll('th');
  assert.deepEqual(ths.map((t) => t.textContent), ['', 'Pipeline', 'Who', 'When']);
  const tr = el.querySelector('tbody').querySelectorAll('tr');
  const cells = (r) => tr[r].querySelectorAll('td');
  // status: a glyph in a kind-classed badge; busy is a spinner with no text
  assert.ok(cells(0)[0].classList.contains('cell-status'));
  assert.ok(cells(0)[0].querySelector('.status').classList.contains('bad'));
  assert.equal(cells(0)[0].textContent, '✗');
  assert.ok(cells(1)[0].querySelector('.status').classList.contains('busy'));
  assert.equal(cells(1)[0].textContent, '');
  assert.equal(cells(2)[0].textContent, '✓');
  assert.equal(cells(0)[0].querySelector('.status').getAttribute('title'), 'failed');
  // avatar: an image when given, initials otherwise; the name is the tooltip
  const av0 = cells(0)[2].querySelector('.avatar');
  assert.equal(av0.getAttribute('title'), 'Shaun Mitchell');
  assert.equal(av0.querySelector('img').getAttribute('src'), 'https://x/a.png');
  assert.equal(cells(1)[2].textContent, '⏱');
  assert.equal(cells(2)[2].textContent, 'AL');
  assert.equal(cells(2)[2].querySelector('img'), null);
  // ago: relative text, the raw value as tooltip; empty when missing
  assert.equal(cells(0)[3].textContent, '5m ago');
  assert.equal(cells(0)[3].getAttribute('title'), recent);
  assert.equal(cells(1)[3].textContent, '');
  // plain columns are unchanged
  assert.equal(cells(0)[1].textContent, 'audit');
});

test('a table with an ago column ticks every minute; others never', () => {
  assert.equal(views.table.tick(card('table', { columns: [{ key: 'w', type: 'ago' }] })), 60000);
  assert.equal(views.table.tick(card('table', { columns: ['a'] })), 0);
  assert.equal(views.table.tick(card('table')), 0);
});

test('fitFontSize: the max, capped by container width per character and an optional height cap', () => {
  assert.equal(fitFontSize(5), 'min(var(--font-size-display), calc(100cqw / 3.00))');
  assert.equal(fitFontSize(10, '4rem', '60cqh'), 'min(4rem, calc(100cqw / 6.00), 60cqh)');
  assert.equal(fitFontSize(0), 'min(var(--font-size-display), calc(100cqw / 0.60))');
});

test('bignum sizes its value to fit: longer values and units get a smaller cap', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.bignum.render(el, { value: '49824.415', unit: 'USD', label: 'BTC' }, card('bignum'), {});
  const short = doc.createElement('div');
  views.bignum.render(short, 42, card('bignum'), {});
  const width = (e) => Number(/100cqw \/ ([\d.]+)/.exec(e.querySelector('.bn-value').style.fontSize)[1]);
  assert.ok(width(el) > width(short) * 3, `${width(el)} vs ${width(short)}`);
  // a label shares the height, so the value gets a lower height cap
  assert.match(el.querySelector('.bn-value').style.fontSize, /60cqh\)$/);
  assert.match(short.querySelector('.bn-value').style.fontSize, /80cqh\)$/);
});

test('kv rows pick labelled dotted paths; big enlarges values', () => {
  const data = { teams: { count: 4, items: [] }, mail: { count: 1048 } };
  const rows = [{ label: 'Teams', key: 'teams.count' }, { label: 'Outlook', key: 'mail.count' }, { key: 'nope.x' }];
  assert.deepEqual(rowsOf(data, rows), [['Teams', '4'], ['Outlook', '1048'], ['nope.x', '']]);
  assert.deepEqual(rowsOf(null, rows), [['Teams', ''], ['Outlook', ''], ['nope.x', '']]);
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.kv.render(el, data, card('kv', { rows, big: true }), {});
  const table = el.querySelector('table');
  assert.ok(table.classList.contains('big'));
  assert.deepEqual(table.querySelectorAll('tr').map((r) => r.textContent), ['Teams4', 'Outlook1048', 'nope.x']);
  // without rows: every entry, as before
  views.kv.render(el, { a: 1 }, card('kv'), {});
  assert.ok(!el.querySelector('table').classList.contains('big'));
  assert.equal(el.querySelector('tr').textContent, 'a1');
});

test('list lead: a template per item, shown bold before the text', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = [{ key: 'OPS-12', title: 'Fix *the* thing', sub: 'To Do' }, { title: 'No key' }, 'plain'];
  views.list.render(el, data, card('list', { lead: '{{item.key}}' }), {});
  const lis = el.querySelectorAll('li');
  assert.equal(lis[0].querySelector('.lead').textContent, 'OPS-12');
  assert.equal(lis[0].querySelector('.text').textContent, 'OPS-12 Fix *the* thing');
  assert.equal(lis[0].querySelector('.sub').textContent, 'To Do');
  assert.equal(lis[1].querySelector('.lead'), null, 'empty lead is left out');
  assert.equal(lis[2].querySelector('.text').textContent, 'plain');
  views.list.render(el, data, card('list'), {});
  assert.equal(el.querySelector('.lead'), null);
});

test('list and table also take {items: [...]} (e.g. with a total beside them)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = { total: 74, items: [{ key: 'A-1', title: 'one' }, { key: 'A-2', title: 'two' }] };
  views.list.render(el, data, card('list', { lead: '{{item.key}}' }), {});
  assert.deepEqual(el.querySelectorAll('.text').map((e) => e.textContent), ['A-1 one', 'A-2 two']);
  views.table.render(el, data, card('table', { columns: ['key'] }), {});
  assert.equal(el.querySelector('tbody').querySelectorAll('tr').length, 2);
});

// ------------------------------------------------- expandable row details (items.detail)

test('itemKey: id, else key, else the index; always a string', () => {
  assert.equal(itemKey({ id: 7, key: 'K' }, 0), '7');
  assert.equal(itemKey({ key: 'OPS-1' }, 3), 'OPS-1');
  assert.equal(itemKey({ title: 'x' }, 3), '3');
  assert.equal(itemKey('plain', 2), '2');
  assert.equal(itemKey(null, 1), '1');
  assert.equal(itemKey({ id: 0 }, 5), '0', 'a falsy id still counts');
});

test('toggleExpanded: open, close, one at a time unless many', () => {
  assert.deepEqual(toggleExpanded(null, 'a', false), ['a']);
  assert.deepEqual(toggleExpanded(['a'], 'a', false), []);
  assert.deepEqual(toggleExpanded(['a'], 'b', false), ['b'], 'single: opening b closes a');
  assert.deepEqual(toggleExpanded(['a'], 'b', true), ['a', 'b']);
  assert.deepEqual(toggleExpanded(['a', 'b'], 'a', true), ['b']);
  assert.deepEqual(toggleExpanded(['a', 'b'], 'c', false), ['c'], 'single: an over-full list collapses to one');
  assert.deepEqual(toggleExpanded('junk', 'a', true), ['a']);
  const prev = ['a'];
  toggleExpanded(prev, 'b', true);
  assert.deepEqual(prev, ['a'], 'pure: the input is not mutated');
});

const ROWS = [
  { id: 'b1', title: 'one', failure: { stage: 'Build', text: 'boom' } },
  { key: 'K-2', title: 'two' },
  { title: 'three' },
];
const detailCard = (view, extra = {}) => ({
  id: 'c1',
  view,
  options: view === 'table' ? { columns: ['title', 'id'] } : {},
  items: { detail: '**{{item.title}}** {{item.failure.text}}', ...extra },
});
const expandedCtx = (keys) => ({ ui: { expanded: { c1: keys } } });

test('list and table rows carry data-key: id, key or index', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.list.render(el, ROWS, card('list'), {});
  assert.deepEqual(el.querySelectorAll('li').map((li) => li.getAttribute('data-key')), ['b1', 'K-2', '2']);
  views.table.render(el, ROWS, card('table', { columns: ['title'] }), {});
  const trs = el.querySelector('tbody').querySelectorAll('tr');
  assert.deepEqual(trs.map((tr) => tr.getAttribute('data-key')), ['b1', 'K-2', '2']);
});

test('list detail: only for expanded keys, inside the li after .body, rendered markdown', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.list.render(el, ROWS, detailCard('list'), expandedCtx(['b1', '2']));
  const lis = el.querySelectorAll('li');
  assert.equal(el.querySelectorAll('.item-detail').length, 2);
  const kids = lis[0].children;
  assert.ok(kids[kids.length - 1].classList.contains('item-detail'), 'last child of the li');
  assert.ok(kids[kids.length - 2].classList.contains('body'), 'right after .body');
  assert.equal(lis[0].querySelector('.item-detail').querySelector('strong').textContent, 'one');
  assert.equal(lis[0].querySelector('.item-detail').textContent.trim(), 'one boom');
  assert.equal(lis[1].querySelector('.item-detail'), null, 'not expanded');
  assert.equal(lis[2].querySelector('.item-detail').textContent.trim(), 'three');
});

test('no detail without items.detail, or when nothing is expanded', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.list.render(el, ROWS, card('list'), expandedCtx(['b1']));
  assert.equal(el.querySelector('.item-detail'), null);
  views.table.render(el, ROWS, card('table', { columns: ['title'] }), expandedCtx(['b1']));
  assert.equal(el.querySelector('.row-detail'), null);
  views.list.render(el, ROWS, detailCard('list'), {});
  assert.equal(el.querySelector('.item-detail'), null);
  views.list.render(el, ROWS, detailCard('list'), { ui: { expanded: { other: ['b1'] } } });
  assert.equal(el.querySelector('.item-detail'), null, "another card's keys");
});

test('table detail: a row-detail tr right after its row, one td spanning every column', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.table.render(el, ROWS, detailCard('table'), expandedCtx(['K-2']));
  const trs = el.querySelector('tbody').children;
  assert.equal(trs.length, 4);
  assert.equal(trs[1].getAttribute('data-key'), 'K-2');
  assert.ok(trs[2].classList.contains('row-detail'));
  const tds = trs[2].children;
  assert.equal(tds.length, 1);
  assert.equal(tds[0].getAttribute('colspan'), '2');
  // the detail's spanning td is no column: a field cue never lands on it
  assert.equal(tds[0].getAttribute('data-col'), null);
  assert.equal(tds[0].textContent.trim(), 'two');
  assert.equal(trs[3].getAttribute('data-key'), '2');
});

test('details work with {items: [...]} data too', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = { total: 3, items: ROWS };
  views.list.render(el, data, detailCard('list'), expandedCtx(['K-2']));
  assert.equal(el.querySelectorAll('li')[1].querySelector('.item-detail').textContent.trim(), 'two');
  views.table.render(el, data, detailCard('table'), expandedCtx(['b1']));
  assert.ok(el.querySelector('tbody').children[1].classList.contains('row-detail'));
});

test('a newly expanded detail animates open (when animate exists); a kept one does not', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const animated = [];
  const origCreate = doc.createElement;
  doc.createElement = (t) => {
    const e = origCreate(t);
    e.getBoundingClientRect = () => ({ height: 40 });
    e.animate = (frames, o) => {
      animated.push([e, frames, o]);
      return { finished: Promise.resolve(), onfinish: null, cancel() {} };
    };
    return e;
  };
  views.list.render(el, ROWS, detailCard('list'), expandedCtx(['b1']));
  assert.equal(animated.length, 1);
  assert.ok(animated[0][0].classList.contains('item-detail'));
  assert.deepEqual(animated[0][1], [{ height: '0px' }, { height: '40px' }]);
  assert.equal(animated[0][2].duration, 180);
  views.list.update(el, ROWS, detailCard('list'), expandedCtx(['b1']));
  assert.equal(animated.length, 1, 'already open: no animation on re-render');
  views.table.render(el, ROWS, detailCard('table'), expandedCtx(['b1', 'K-2']));
  assert.equal(animated.length, 2, 'only the new key animates');
});

test('html view uses a sandboxed iframe without allow-same-origin', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.html.render(el, '<b>hi</b>', card('html'), {});
  const f = el.querySelector('iframe');
  assert.equal(f.getAttribute('sandbox'), 'allow-scripts');
  assert.ok(f.srcdoc.includes('<b>hi</b>'));
});

test('text view: plain and markdown; template view renders options.template', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.text.render(el, '# <x>', card('text'), {});
  assert.equal(el.textContent, '# <x>');
  views.text.render(el, '# hi', card('text', { format: 'markdown' }), {});
  assert.ok(el.innerHTML.includes('<h1>hi</h1>'));
  views.template.render(el, { n: 3 }, card('template', { template: '{{ data.n }} of {{ card.id }}' }), {});
  assert.equal(el.textContent, '3 of c1');
  // now: the card context's, else the current time (epoch seconds)
  const tpl = { template: "{{ now | strftime_utc:'%Y-%m-%d %H:%M' }}" };
  views.template.render(el, null, card('template', tpl), { now: 1700000000 });
  assert.equal(el.textContent, '2023-11-14 22:13');
  views.template.render(el, null, card('template', { template: '{{ now }}' }), {});
  assert.ok(Math.abs(Number(el.textContent) - Date.now() / 1000) < 5);
});

// A controllable Image + timers harness for the slideshow.
function slideshowHarness({ broken = () => false, hang = () => false } = {}) {
  const doc = installFakeDOM();
  const timers = new Set();
  const images = [];
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  globalThis.setTimeout = (fn, ms) => {
    const t = { fn, ms };
    timers.add(t);
    return t;
  };
  globalThis.clearTimeout = (t) => timers.delete(t);
  globalThis.Image = class {
    constructor() {
      images.push(this);
      this.decodes = 0;
    }
    set src(v) {
      this._src = v;
    }
    get src() {
      return this._src;
    }
    decode() {
      this.decodes += 1;
      if (hang(this._src)) return new Promise(() => {});
      return broken(this._src) ? Promise.reject(new Error('broken')) : Promise.resolve();
    }
  };
  const flush = () => new Promise((r) => real.setTimeout(r, 0));
  const fire = async (ms) => {
    const t = [...timers].find((x) => x.ms === ms);
    assert.ok(t, `no ${ms}ms timer among ${[...timers].map((x) => x.ms)}`);
    timers.delete(t);
    t.fn();
    await flush();
  };
  const restore = () => {
    Object.assign(globalThis, real);
    delete globalThis.Image;
  };
  return { doc, timers, images, flush, fire, restore };
}

const front = (el) => el.querySelectorAll('.slide').find((l) => l.style.opacity === '1');
const shown = (el) => front(el)?.querySelector('.slide-photo').style.backgroundImage;
const items3 = [{ url: '/m/1.jpg' }, { url: '/m/2.jpg' }, { url: '/m/3.jpg' }];

test('slideshow: screen-size URLs, decode before fade, preloaded Image reused, caption', async () => {
  const H = slideshowHarness();
  try {
    const el = H.doc.createElement('div'); // detached on the first advance: still starts
    views.slideshow.render(el, items3, card('slideshow', { interval: '5s', caption: '{{ item.url }}' }), {});
    await H.flush();
    assert.equal(shown(el), 'url("/m/1.jpg?size=screen")');
    assert.equal(el.querySelector('.caption').textContent, '/m/1.jpg');
    assert.deepEqual(H.images.map((i) => i.src), ['/m/1.jpg?size=screen', '/m/2.jpg?size=screen']);
    assert.equal(H.images[0].decodes, 1);
    assert.deepEqual([...H.timers].map((t) => t.ms), [5000]); // watchdog cleared
    H.doc.body.appendChild(el);
    await H.fire(5000);
    assert.equal(shown(el), 'url("/m/2.jpg?size=screen")');
    assert.equal(H.images[1].decodes, 1); // the preloaded Image was the one decoded
    assert.equal(H.images.length, 3); // ...and not re-created; #3 is the new preload
    views.slideshow.destroy(el);
    assert.equal(H.timers.size, 0);
  } finally {
    H.restore();
  }
});

test('slideshow: a root detached from the DOM stops at the next tick', async () => {
  const H = slideshowHarness();
  try {
    const el = H.doc.createElement('div');
    H.doc.body.appendChild(el);
    views.slideshow.render(el, items3, card('slideshow', { interval: '5s' }), {});
    await H.flush();
    H.doc.body.removeChild(el);
    await H.fire(5000);
    assert.equal(shown(el), 'url("/m/1.jpg?size=screen")');
    assert.equal(H.timers.size, 0);
  } finally {
    H.restore();
  }
});

test('slideshow: broken photos are skipped; all broken waits an interval, no loop', async () => {
  const H = slideshowHarness({ broken: (u) => u.includes('/2.jpg') });
  try {
    const el = H.doc.createElement('div');
    H.doc.body.appendChild(el);
    views.slideshow.render(el, items3, card('slideshow', { interval: '5s' }), {});
    await H.flush();
    await H.fire(5000);
    await H.flush();
    assert.equal(shown(el), 'url("/m/3.jpg?size=screen")');
    views.slideshow.destroy(el);
  } finally {
    H.restore();
  }
  const H2 = slideshowHarness({ broken: () => true });
  try {
    const el = H2.doc.createElement('div');
    views.slideshow.render(el, items3, card('slideshow', { interval: '5s' }), {});
    for (let k = 0; k < 5; k++) await H2.flush();
    assert.equal(H2.images.length, 3); // each tried once, then it waits
    assert.deepEqual([...H2.timers].map((t) => t.ms), [5000]);
    views.slideshow.destroy(el);
  } finally {
    H2.restore();
  }
});

test('slideshow: stall watchdog max(interval, 30s) moves past a hung load', async () => {
  const H = slideshowHarness({ hang: (u) => u.includes('/1.jpg') });
  try {
    const el = H.doc.createElement('div');
    views.slideshow.render(el, items3, card('slideshow', { interval: '5s' }), {});
    await H.flush();
    assert.equal(shown(el), undefined);
    await H.fire(30000);
    await H.flush();
    assert.equal(shown(el), 'url("/m/2.jpg?size=screen")');
    views.slideshow.destroy(el);
    assert.equal(H.timers.size, 0);
  } finally {
    H.restore();
  }
});

test('slideshow: fit + letterbox from the card, else the global photos settings (ctx.photos)', async () => {
  const H = slideshowHarness();
  try {
    const mk = (options, photos) => {
      const el = H.doc.createElement('div');
      views.slideshow.render(el, items3, card('slideshow', { interval: '5s', ...options }), photos ? { photos } : {});
      return el;
    };
    const cover = mk({});
    const black = mk({ fit: 'contain' });
    const clear = mk({}, { fit: 'contain', letterbox: 'transparent' });
    const blur = mk({ letterbox: 'blur' }, { fit: 'contain', letterbox: 'black' });
    const coverOverride = mk({ fit: 'cover' }, { fit: 'contain', letterbox: 'blur' });
    await H.flush();
    await H.flush();
    const photo = (el) => front(el).querySelector('.slide-photo');
    const backdrop = (el) => front(el).querySelector('.slide-backdrop');
    assert.equal(photo(cover).style.backgroundSize, 'cover');
    assert.equal(front(cover).style.backgroundColor, '');
    assert.equal(backdrop(cover), null);
    assert.equal(photo(black).style.backgroundSize, 'contain');
    assert.equal(front(black).style.backgroundColor, '#000');
    assert.equal(backdrop(black), null);
    assert.equal(photo(clear).style.backgroundSize, 'contain');
    assert.equal(front(clear).style.backgroundColor, '');
    assert.equal(backdrop(clear), null);
    assert.equal(photo(blur).style.backgroundSize, 'contain');
    assert.equal(front(blur).style.backgroundColor, '#000'); // under the blurred copy's edges
    assert.equal(backdrop(blur).style.backgroundImage, 'url("/m/1.jpg?size=thumb")');
    assert.equal(photo(blur).style.backgroundImage, 'url("/m/1.jpg?size=screen")');
    assert.equal(photo(coverOverride).style.backgroundSize, 'cover');
    assert.equal(backdrop(coverOverride), null);
    // the blur's thumbnail is decoded (and the next one preloaded) with its photo
    assert.ok(H.images.some((i) => i.src === '/m/1.jpg?size=thumb' && i.decodes === 1));
    assert.ok(H.images.some((i) => i.src === '/m/2.jpg?size=thumb'));
    for (const el of [cover, black, clear, blur, coverOverride]) views.slideshow.destroy(el);
  } finally {
    H.restore();
  }
});

test('slideshow: a changed global photos setting restarts the show in the new mode', async () => {
  const H = slideshowHarness();
  try {
    const el = H.doc.createElement('div');
    const c = card('slideshow', { interval: '5s' });
    views.slideshow.render(el, items3, c, { photos: { fit: 'cover', letterbox: 'black' } });
    await H.flush();
    assert.equal(front(el).querySelector('.slide-photo').style.backgroundSize, 'cover');
    views.slideshow.update(el, items3, c, { photos: { fit: 'cover', letterbox: 'black' } });
    assert.equal(front(el).querySelector('.slide-photo').style.backgroundSize, 'cover'); // no restart
    views.slideshow.update(el, items3, c, { photos: { fit: 'contain', letterbox: 'blur' } });
    await H.flush();
    await H.flush();
    assert.equal(front(el).querySelector('.slide-photo').style.backgroundSize, 'contain');
    assert.ok(front(el).querySelector('.slide-backdrop'));
    views.slideshow.destroy(el);
  } finally {
    H.restore();
  }
});

test('image view: its own fit + letterbox only (not the global photos settings); data.fit still wins', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const img = () => el.querySelector('img');
  const global = { photos: { fit: 'cover', letterbox: 'blur' } };
  views.image.render(el, '/media/a/x.jpg', card('image'), global);
  assert.equal(img().style.objectFit, 'contain'); // the v0 default; globals ignored
  assert.equal(img().getAttribute('src'), '/media/a/x.jpg');
  assert.equal(el.querySelector('.slide-backdrop'), null);
  assert.equal(el.firstChild.style.backgroundColor, ''); // no fill, as in v0
  views.image.render(el, '/media/a/x.jpg', card('image', { letterbox: 'blur' }), {});
  assert.equal(img().style.objectFit, 'contain');
  assert.equal(el.querySelector('.slide-backdrop').style.backgroundImage, 'url("/media/a/x.jpg?size=thumb")');
  views.image.render(el, '/media/a/x.jpg', card('image', { letterbox: 'transparent' }), {});
  assert.equal(el.querySelector('.slide-backdrop'), null);
  assert.equal(el.firstChild.style.backgroundColor, '');
  views.image.render(el, '/media/a/x.jpg', card('image', { letterbox: 'black' }), global);
  assert.equal(el.firstChild.style.backgroundColor, '#000');
  views.image.render(el, '/media/a/x.jpg', card('image', { fit: 'cover' }), {});
  assert.equal(img().style.objectFit, 'cover');
  views.image.render(el, { src: 'https://cam/x.jpg', fit: 'scale-down' }, card('image', { fit: 'cover', letterbox: 'blur' }), {});
  assert.equal(img().style.objectFit, 'scale-down');
  assert.equal(el.querySelector('.slide-backdrop').style.backgroundImage, 'url("https://cam/x.jpg")');
  views.image.render(el, '/media/a/y.jpg', card('image', { fit: 'fill' }), {});
  assert.equal(img().style.objectFit, 'fill'); // object-fit values other than cover/contain still work
  assert.equal(el.querySelectorAll('img').length, 1); // one <img>, reused
});

test('cssUrl escapes quotes, backslashes and CSS newlines', () => {
  assert.equal(cssUrl('/a"b\\c\nd\re\ff'), 'url("/a\\22 b\\5c c\\a d\\d e\\c f")');
});

test('html srcdoc starts <head> with the CSP meta', () => {
  const doc = buildSrcdoc('<p>x</p>', {});
  assert.ok(doc.startsWith(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}">`), doc);
  for (const d of ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: https: http:', 'font-src data:', "connect-src 'none'", "form-action 'none'"]) {
    assert.ok(CSP.includes(d), d);
  }
});

test('sparkPath handles 200k points (no spread stack overflow)', () => {
  const big = Array.from({ length: 200000 }, (_, i) => i % 7);
  const r = sparkPath(big, 100, 20, 0);
  assert.equal(r.min, 0);
  assert.equal(r.max, 6);
});

// ------------------------------------------------- counters view

test('abbreviateCount: k/M/B/T with one decimal under 10, whole numbers above', () => {
  const cases = [
    [0, '0'], [7, '7'], [999, '999'], [1000, '1k'], [1049, '1k'], [1234, '1.2k'], [9949, '9.9k'],
    [9950, '10k'], [12345, '12k'], [999499, '999k'], [999500, '1M'], [34567890, '35M'],
    [1234567890, '1.2B'], [123456789012, '123B'], [4.2e12, '4.2T'], [987e12, '987T'], [5e15, '5000T'],
    [-1234, '-1.2k'], [3.5, '3.5'],
  ];
  for (const [n, want] of cases) assert.equal(abbreviateCount(n), want, String(n));
  // numeric strings too (templates render strings); anything else is left alone
  assert.equal(abbreviateCount('1234'), '1.2k');
  assert.equal(abbreviateCount(' 2048 '), '2k');
  assert.equal(abbreviateCount('12 items'), '12 items');
  assert.equal(abbreviateCount('n/a'), 'n/a');
  assert.equal(abbreviateCount(''), '');
});

test('countText: dash when empty, abbreviation optional, full number for the tooltip, zero flag', () => {
  assert.deepEqual(countText('1234', true), { text: '1.2k', full: '1,234', zero: false });
  assert.deepEqual(countText('1234', false), { text: '1234', full: '1,234', zero: false });
  assert.deepEqual(countText('123456789012', true), { text: '123B', full: '123,456,789,012', zero: false });
  assert.deepEqual(countText('0', true), { text: '0', full: '0', zero: true });
  assert.deepEqual(countText('', true), { text: '–', full: '', zero: false });
  assert.deepEqual(countText('  ', true), { text: '–', full: '', zero: false });
  assert.deepEqual(countText(null, true), { text: '–', full: '', zero: false });
  assert.deepEqual(countText('busy', true), { text: 'busy', full: 'busy', zero: false });
  assert.deepEqual(countText(5, true), { text: '5', full: '5', zero: false });
});

test('icons: a built-in SVG set (stroke, currentColor), unknown names render as text', () => {
  assert.deepEqual(
    [...ICON_NAMES].sort(),
    ['alert', 'bell', 'build', 'calendar', 'chat', 'check', 'circle', 'circle-check', 'circle-half', 'hash', 'mail', 'star', 'ticket', 'user', 'users', 'video'],
  );
  const doc = installFakeDOM();
  for (const name of ICON_NAMES) {
    const svg = iconElement(name);
    assert.equal(svg.tagName.toLowerCase(), 'svg', name);
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(svg.getAttribute('stroke'), 'currentColor');
    assert.equal(svg.getAttribute('fill'), 'none');
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
    assert.equal(svg.getAttribute('data-icon'), name);
    assert.ok(svg.children.length > 0, name);
  }
  const txt = iconElement('<b>🦄</b>');
  assert.equal(txt.tagName.toLowerCase(), 'span');
  assert.equal(txt.textContent, '<b>🦄</b>');
  assert.ok(txt.classList.contains('icon-text'));
  const el = doc.createElement('div');
  el.appendChild(txt);
  assert.ok(el.innerHTML.includes('&lt;b&gt;'));
  assert.equal(iconElement(''), null);
  assert.equal(iconElement(undefined), null);
});

const m365 = { teams: { count: 4, items: [] }, mail: { count: 1048, items: [] }, value: 1052, label: 'unread' };
const unread = (extra = {}) =>
  card('counters', {
    items: [
      { icon: 'chat', value: '{{data.teams.count}}', label: 'Teams' },
      { icon: 'mail', value: '{{data.mail.count}}', label: 'Outlook' },
    ],
    ...extra,
  });

test('counters: one tile per item with icon, templated count, label as tooltip and data-item/key', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.counters.render(el, m365, unread(), {});
  const root = el.querySelector('.view-counters');
  assert.ok(root);
  const tiles = el.querySelectorAll('.counter');
  assert.equal(tiles.length, 2);
  assert.deepEqual(tiles.map((t) => t.getAttribute('data-item')), ['0', '1']);
  assert.deepEqual(tiles.map((t) => t.getAttribute('data-key')), ['Teams', 'Outlook']);
  assert.deepEqual(tiles.map((t) => t.querySelector('.counter-value').textContent), ['4', '1k']);
  assert.equal(tiles[1].getAttribute('title'), 'Outlook: 1,048');
  assert.equal(tiles[1].getAttribute('aria-label'), 'Outlook: 1,048');
  assert.equal(tiles[0].querySelector('.counter-icon').querySelector('svg').getAttribute('data-icon'), 'chat');
  // labels are hidden unless asked for
  assert.equal(el.querySelector('.counter-label'), null);
  views.counters.update(el, m365, unread({ labels: true }), {});
  assert.deepEqual(el.querySelectorAll('.counter-label').map((e) => e.textContent), ['Teams', 'Outlook']);
});

test('counters: the count is sized to its tile (fitFontSize) and capped by height', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.counters.render(el, { a: 7, b: 123456789012 }, card('counters', {
    abbreviate: false,
    items: [{ icon: 'bell', value: '{{data.a}}' }, { icon: 'bell', value: '{{data.b}}' }],
  }), {});
  const width = (e) => Number(/100cqw \/ ([\d.]+)/.exec(e.style.fontSize)[1]);
  const [a, b] = el.querySelectorAll('.counter-value');
  assert.ok(width(b) > width(a) * 6, `${width(b)} vs ${width(a)}`);
  assert.match(a.style.fontSize, /cqh\)$/);
  assert.equal(b.textContent, '123456789012');
  assert.equal(b.parentNode.getAttribute('title'), '123,456,789,012');
});

test('counters: values are templates over the card context; plain values and missing data work', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = card('counters', {
    items: [
      { icon: 'star', value: '{{data.x}} of {{card.id}}' },
      { icon: 'star', value: 12 },
      { icon: 'star', value: '{{ui.n}}' },
      { icon: 'star', value: '{{data.nope.count}}' },
      { icon: 'star' },
    ],
  });
  views.counters.render(el, { x: 3 }, c, { card: { id: 'c1' }, ui: { n: 2048 } });
  assert.deepEqual(el.querySelectorAll('.counter-value').map((e) => e.textContent), ['3 of c1', '12', '2k', '–', '–']);
  // no data yet: dashes, no throw
  views.counters.render(el, null, c, {});
  assert.equal(el.querySelectorAll('.counter-value')[0].textContent, 'of c1');
  // keys fall back to the item's index when it has no label
  assert.deepEqual(el.querySelectorAll('.counter').map((t) => t.getAttribute('data-key')), ['0', '1', '2', '3', '4']);
});

test('counters: `when` hides a tile (indices and keys stay the configured ones)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = card('counters', {
    items: [
      { icon: 'chat', value: '{{data.teams.count}}', label: 'Teams', when: 'data.teams.count > 10' },
      { icon: 'mail', value: '{{data.mail.count}}', label: 'Outlook', when: "source.state != 'error'" },
    ],
  });
  views.counters.render(el, m365, c, { source: { state: 'ok' } });
  const tiles = el.querySelectorAll('.counter');
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0].getAttribute('data-item'), '1');
  assert.equal(tiles[0].getAttribute('data-key'), 'Outlook');
  views.counters.render(el, m365, c, { source: { state: 'error' } });
  assert.equal(el.querySelectorAll('.counter').length, 0);
});

test('counters: zero tiles dim by default, hide or show as asked', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = { teams: { count: 0 }, mail: { count: 5 } };
  views.counters.render(el, data, unread(), {});
  let tiles = el.querySelectorAll('.counter');
  assert.deepEqual(tiles.map((t) => t.classList.contains('zero')), [true, false]);
  views.counters.render(el, data, unread({ zero: 'hide' }), {});
  tiles = el.querySelectorAll('.counter');
  assert.deepEqual(tiles.map((t) => t.getAttribute('data-key')), ['Outlook']);
  views.counters.render(el, data, unread({ zero: 'show' }), {});
  tiles = el.querySelectorAll('.counter');
  assert.deepEqual(tiles.map((t) => t.classList.contains('zero')), [false, false]);
  // an empty value is not zero
  views.counters.render(el, {}, unread({ zero: 'hide' }), {});
  assert.equal(el.querySelectorAll('.counter').length, 2);
});

test('counters: unknown icons render as text; no icon renders none; bad items are skipped', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.counters.render(el, null, card('counters', {
    items: [{ icon: '🦊', value: '1' }, { icon: 'PRs', value: '2' }, { value: '3' }, null, 'x'],
  }), {});
  const tiles = el.querySelectorAll('.counter');
  assert.equal(tiles.length, 3);
  assert.equal(tiles[0].querySelector('.icon-text').textContent, '🦊');
  assert.equal(tiles[1].querySelector('.icon-text').textContent, 'PRs');
  assert.equal(tiles[2].querySelector('.counter-icon'), null);
  assert.equal(el.querySelector('svg'), null);
  // no items at all: an empty grid, no throw
  views.counters.render(el, null, card('counters'), {});
  assert.equal(el.querySelectorAll('.counter').length, 0);
});

test('views/index.js registers every view module, counters included', async () => {
  const { views: registry } = await import('../../app/ui/js/views/index.js');
  for (const n of NAMES) assert.ok(registry[n], n);
  assert.equal(registry.counters.default, views.counters);
});

test('counters tick only when a value template renders `now`', () => {
  assert.equal(views.counters.tick(unread()), 0);
  assert.equal(views.counters.tick(card('counters')), 0);
  assert.equal(views.counters.tick(card('counters', { items: [{ value: "{{ now | strftime:'%S' }}" }] })), 1000);
});

// ------------------------------------------------- options.sort (spec/sort.md)

const SESSIONS = [
  { id: 's1', name: 'old', since: '2026-12-06T15:59:42-05:00' }, // 20:59:42Z
  { name: 'no id', since: '2026-12-06T22:31:08.308Z' },
  { id: 's3', name: 'mid', since: '2026-12-06T21:00:00Z' },
  { id: 's4', name: 'never' },
];
const NEWEST = { by: 'since', desc: true, as: 'time' };

test('table options.sort: rows render sorted; data-item and data-key keep the source row', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const src = SESSIONS.slice();
  views.table.render(el, src, card('table', { columns: ['name'], sort: NEWEST }), {});
  const trs = el.querySelector('tbody').querySelectorAll('tr');
  assert.deepEqual(
    trs.map((tr) => [tr.textContent, tr.getAttribute('data-item'), tr.getAttribute('data-key')]),
    [['no id', '1', '1'], ['mid', '2', 's3'], ['old', '0', 's1'], ['never', '3', 's4']],
  );
  assert.deepEqual(src, SESSIONS, 'the source value is not reordered');
  assert.equal(src[0], SESSIONS[0]);
});

test('list options.sort: items render sorted; lead and data-item follow each row', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const rows = SESSIONS.map((r) => ({ ...r, text: r.name }));
  views.list.render(el, rows, card('list', { sort: NEWEST, lead: '{{item.id}}' }), {});
  const lis = el.querySelectorAll('li');
  assert.deepEqual(
    lis.map((li) => [li.querySelector('.text').textContent, li.getAttribute('data-item'), li.getAttribute('data-key')]),
    [['no id', '1', '1'], ['s3 mid', '2', 's3'], ['s1 old', '0', 's1'], ['s4 never', '3', 's4']],
  );
  assert.deepEqual(rows.map((r) => r.name), ['old', 'no id', 'mid', 'never']);
});

test('a tapped sorted row resolves to its own source item (gestures itemFromElement)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const data = { total: 4, items: SESSIONS };
  views.table.render(el, data, card('table', { columns: ['name'], sort: NEWEST }), {});
  const trs = el.querySelector('tbody').querySelectorAll('tr');
  assert.equal(itemFromElement(trs[0], data), SESSIONS[1]);
  assert.equal(itemFromElement(trs[2], data), SESSIONS[0]);
  views.list.render(el, SESSIONS, card('list', { sort: NEWEST }), {});
  assert.equal(itemFromElement(el.querySelectorAll('li')[1], SESSIONS), SESSIONS[2]);
});

test('sorted table: the detail row follows its own row', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = { ...detailCard('table'), options: { columns: ['title'], sort: { by: 'title' } } };
  views.table.render(el, ROWS, c, expandedCtx(['b1']));
  const trs = el.querySelector('tbody').children;
  // one, three, two (by code point); b1's detail right after "one"
  assert.deepEqual(trs.map((tr) => tr.getAttribute('data-key')), ['b1', 'b1', '2', 'K-2']);
  assert.ok(trs[1].classList.contains('row-detail'));
  assert.equal(trs[1].getAttribute('data-item'), '0');
  assert.equal(trs[1].textContent.trim(), 'one boom');
});

test('sorted list: the detail sits in its own row', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = { ...detailCard('list'), options: { sort: { by: 'title', desc: true } } };
  views.list.render(el, ROWS, c, expandedCtx(['K-2']));
  const lis = el.querySelectorAll('li');
  assert.deepEqual(lis.map((li) => li.getAttribute('data-key')), ['K-2', '2', 'b1']);
  assert.equal(lis[0].querySelector('.item-detail').textContent.trim(), 'two');
});

test('no or malformed options.sort keeps source order', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  for (const sort of [undefined, 'since', { desc: true }, [], { by: 'since', as: 'date' }]) {
    views.table.render(el, SESSIONS, card('table', { columns: ['name'], sort }), {});
    const items = el.querySelector('tbody').querySelectorAll('tr').map((tr) => tr.getAttribute('data-item'));
    assert.deepEqual(items, ['0', '1', '2', '3'], JSON.stringify(sort));
  }
});

// ---------------------------------------------------------------- table options
const JIRA_ROWS = [
  { key: 'ABC-1', title: 'A rather long summary that should trail off', category: 'indeterminate', status: 'In Review' },
  { key: 'ABC-2', title: 'Short', category: 'done', status: 'Done' },
  { key: 'ABC-3', title: 'New one', category: 'weird', status: 'Triage' },
];
const ICONS = { new: 'circle', indeterminate: 'circle-half', done: 'circle-check' };

test('table header: false renders no header row at all', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.table.render(el, JIRA_ROWS, card('table', { header: false, columns: ['key', 'title'] }), {});
  assert.equal(el.querySelector('thead'), null);
  assert.equal(el.querySelectorAll('th').length, 0);
  assert.equal(el.querySelector('tbody').querySelectorAll('tr').length, 3);
  // the default (and header: true) keeps it
  views.table.render(el, JIRA_ROWS, card('table', { columns: ['key'] }), {});
  assert.equal(el.querySelectorAll('th').length, 1);
  views.table.render(el, JIRA_ROWS, card('table', { header: true, columns: ['key'] }), {});
  assert.equal(el.querySelectorAll('th').length, 1);
});

test('table column strong: a class on the cell (bold via CSS), text via textContent', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const rows = [{ key: '<b>ABC-1</b>' }];
  views.table.render(el, rows, card('table', { columns: [{ key: 'key', strong: true }, 'key'] }), {});
  const tds = el.querySelector('tbody').querySelectorAll('td');
  assert.ok(tds[0].classList.contains('cell-strong'));
  assert.ok(!tds[1].classList.contains('cell-strong'));
  assert.equal(tds[0].textContent, '<b>ABC-1</b>');
  assert.ok(el.innerHTML.includes('&lt;b&gt;'));
  // the header label stays plain
  assert.ok(!el.querySelector('th').classList.contains('cell-strong'));
});

test('table column nowrap: a class keeping the cell on one line (e.g. ABC-123 never breaks at the dash)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.table.render(el, [{ key: 'ABC-1' }], card('table', { columns: [{ key: 'key', nowrap: true }, 'key'] }), {});
  const tds = el.querySelector('tbody').querySelectorAll('td');
  assert.ok(tds[0].classList.contains('cell-nowrap'));
  assert.ok(!tds[1].classList.contains('cell-nowrap'));
  assert.ok(el.querySelector('th').classList.contains('cell-nowrap'));
});

test('table column ellipsis: classed cell, the full text as tooltip; the table is marked', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.table.render(el, JIRA_ROWS, card('table', { columns: ['key', { key: 'title', ellipsis: true }] }), {});
  const table = el.querySelector('table');
  assert.ok(table.classList.contains('has-ellipsis'));
  const tds = el.querySelector('tbody').querySelector('tr').querySelectorAll('td');
  assert.ok(tds[1].classList.contains('cell-ellipsis'));
  assert.equal(tds[1].getAttribute('title'), JIRA_ROWS[0].title);
  assert.ok(!tds[0].classList.contains('cell-ellipsis'));
  // the header cell of that column carries the class too, so widths line up
  views.table.render(el, JIRA_ROWS, card('table', { columns: [{ key: 'title', ellipsis: true }] }), {});
  assert.ok(el.querySelector('th').classList.contains('cell-ellipsis'));
  views.table.render(el, JIRA_ROWS, card('table', { columns: ['title'] }), {});
  assert.ok(!el.querySelector('table').classList.contains('has-ellipsis'));
});

test('table icon column: a known value -> its icon, coloured, with the raw value as label', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const colors = { indeterminate: 'var(--accent)', done: 'var(--ok)' };
  views.table.render(el, JIRA_ROWS, card('table', { columns: [{ key: 'category', type: 'icon', icons: ICONS, colors }] }), {});
  const tds = el.querySelector('tbody').querySelectorAll('td');
  assert.ok(tds[0].classList.contains('cell-icon'));
  const wrap = tds[0].querySelector('.cell-icon-box');
  assert.equal(wrap.getAttribute('title'), 'indeterminate');
  assert.equal(wrap.getAttribute('aria-label'), 'indeterminate');
  assert.equal(wrap.getAttribute('role'), 'img');
  assert.equal(wrap.querySelector('svg').getAttribute('data-icon'), 'circle-half');
  assert.equal(wrap.style.color, 'var(--accent)');
  assert.equal(tds[1].querySelector('svg').getAttribute('data-icon'), 'circle-check');
  // unknown value, no fallback: the value as text
  assert.equal(tds[2].querySelector('svg'), null);
  assert.equal(tds[2].textContent, 'weird');
  assert.equal(tds[2].querySelector('.cell-icon-box').getAttribute('title'), 'weird');
});

test('table icon column: fallback (an icon name or text) for unknown values; empty when missing', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const rows = [{ c: 'weird' }, { c: null }, {}];
  views.table.render(el, rows, card('table', { columns: [{ key: 'c', type: 'icon', icons: ICONS, fallback: 'alert' }] }), {});
  const tds = el.querySelector('tbody').querySelectorAll('td');
  assert.equal(tds[0].querySelector('svg').getAttribute('data-icon'), 'alert');
  assert.equal(tds[0].querySelector('.cell-icon-box').getAttribute('aria-label'), 'weird');
  assert.equal(tds[1].textContent, '');
  assert.equal(tds[1].querySelector('svg'), null);
  views.table.render(el, rows, card('table', { columns: [{ key: 'c', type: 'icon', icons: ICONS, fallback: '?' }] }), {});
  assert.equal(el.querySelector('tbody').querySelector('td').textContent, '?');
  // icons must be own keys: a value like "constructor" is unknown, not Object.prototype's
  views.table.render(el, [{ c: 'constructor' }], card('table', { columns: [{ key: 'c', type: 'icon', icons: ICONS }] }), {});
  assert.equal(el.querySelector('tbody').querySelector('td').textContent, 'constructor');
});

test('icons: circle, circle-half and circle-check exist', () => {
  installFakeDOM();
  for (const n of ['circle', 'circle-half', 'circle-check']) {
    assert.ok(ICON_NAMES.includes(n), n);
    assert.equal(iconElement(n).getAttribute('data-icon'), n);
  }
});

test('agoText reads the jira plugin\'s normalised updated (milliseconds, ±hh:mm offset)', () => {
  const now = Date.UTC(2026, 11, 6, 16, 15, 31) / 1000; // 16:15:31Z = 11:15:31-05:00
  assert.equal(agoText('2026-12-06T10:15:30.123-05:00', now), '1h ago');
});

test('table column sub: a muted second line under the value from another key; none when empty', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const rows = [{ from: 'Bob', context: 'Release <crew>' }, { from: 'Ada', context: '' }, { from: 'Cy' }];
  views.table.render(el, rows, card('table', { columns: [{ key: 'from', strong: true, sub: 'context' }] }), {});
  const tds = el.querySelector('tbody').querySelectorAll('td');
  assert.equal(tds[0].querySelector('.cell-main').textContent, 'Bob');
  assert.equal(tds[0].querySelector('.cell-sub').textContent, 'Release <crew>');
  assert.ok(el.innerHTML.includes('Release &lt;crew&gt;'));
  assert.ok(tds[0].classList.contains('cell-strong'));
  assert.equal(tds[1].querySelector('.cell-sub'), null);
  assert.equal(tds[1].textContent, 'Ada');
  assert.equal(tds[2].querySelector('.cell-sub'), null);
});

test('table column lines: wraps up to n lines (a clamped box), the full text as tooltip', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const long = 'word '.repeat(60).trim();
  views.table.render(el, [{ text: long }, { text: '' }], card('table', { columns: [{ key: 'text', lines: 3 }, { key: 'text', lines: 'x' }] }), {});
  const [a, b] = el.querySelector('tbody').querySelectorAll('tr')[0].querySelectorAll('td');
  const box = a.querySelector('.cell-clamp');
  assert.equal(box.textContent, long);
  assert.equal(box.style.webkitLineClamp, '3');
  assert.equal(a.getAttribute('title'), long);
  assert.ok(a.classList.contains('cell-lines'));
  // not a positive whole number: plain cell
  assert.equal(b.querySelector('.cell-clamp'), null);
  // an empty value has no tooltip
  const empty = el.querySelector('tbody').querySelectorAll('tr')[1].querySelector('td');
  assert.equal(empty.getAttribute('title'), null);
});

test('icons: user, users, video and hash exist (chat kinds)', () => {
  installFakeDOM();
  for (const n of ['user', 'users', 'video', 'hash']) {
    assert.ok(ICON_NAMES.includes(n), n);
    assert.equal(iconElement(n).getAttribute('data-icon'), n);
  }
});

test('table action column: a button per row with the icon and label; the table keeps each column\'s `do`', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const mark = [{ action: 'mark-read', args: { id: '{{item.id}}' } }];
  const columns = [{ type: 'action', icon: 'check', label: 'Mark read', do: mark }, 'from', { type: 'action', label: '<b>x</b>', do: 'expand' }];
  views.table.render(el, [{ id: 'a', from: 'Ada' }, { id: 'b', from: 'Bob' }], card('table', { columns }), {});
  const table = el.querySelector('table');
  const rows = el.querySelector('tbody').querySelectorAll('tr');
  assert.equal(rows.length, 2);
  const tds = rows[0].querySelectorAll('td');
  assert.ok(tds[0].classList.contains('cell-action'));
  const btn = tds[0].querySelector('button');
  assert.ok(btn.classList.contains('cell-action-btn'));
  assert.equal(btn.getAttribute('type'), 'button');
  assert.equal(btn.getAttribute('data-col-action'), '0');
  assert.equal(btn.getAttribute('aria-label'), 'Mark read');
  assert.equal(btn.getAttribute('title'), 'Mark read');
  assert.equal(btn.querySelector('svg').getAttribute('data-icon'), 'check');
  assert.equal(tds[1].textContent, 'Ada');
  // no icon: check by default; the label goes in as text only
  const other = tds[2].querySelector('button');
  assert.equal(other.getAttribute('data-col-action'), '2');
  assert.equal(other.querySelector('svg').getAttribute('data-icon'), 'check');
  assert.equal(other.getAttribute('aria-label'), '<b>x</b>');
  // the specs, by column index, for the gesture layer
  assert.equal(table.__colActions[0], mark);
  assert.equal(table.__colActions[1], undefined);
  assert.equal(table.__colActions[2], 'expand');
  // the header of an action column is blank (the label is the button's)
  views.table.render(el, [{ id: 'a' }], card('table', { columns: [{ type: 'action', label: 'Mark read', do: 'expand' }, 'id'] }), {});
  assert.deepEqual(el.querySelectorAll('th').map((th) => th.textContent), ['', 'id']);
  // a column without a `do` renders no button
  views.table.render(el, [{ id: 'a' }], card('table', { columns: [{ type: 'action', label: 'x' }] }), {});
  assert.equal(el.querySelector('button'), null);
});

// ---------------------------------------------------------------- units: prefs reach view templates
// A local time (no offset), so it reads 22:13 / 10:13 PM in any zone.
const T = '2023-11-14T22:13:00';
const P12 = { prefs: { clock: '12h', units: 'metric' } };

test('template view: |time follows the card context prefs', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.template.render(el, { t: T }, card('template', { template: '{{ data.t | time }}' }), P12);
  assert.equal(el.textContent, '10:13 PM');
  views.template.render(el, { t: T }, card('template', { template: '{{ data.t | time }}' }), { prefs: { clock: '24h' } });
  assert.equal(el.textContent, '22:13');
});

test('list lead: templates keep the card prefs', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.list.render(el, [{ t: T, title: 'x' }], card('list', { lead: '{{ item.t | time }}' }), P12);
  assert.equal(el.querySelector('.lead').textContent, '10:13 PM');
});

test('row details keep the card prefs (table and list)', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const c = { id: 'c1', view: 'table', options: { columns: ['id'] }, items: { detail: '{{ item.x | temp }}' } };
  const ctx = { ...expandedCtx(['a']), prefs: { clock: '24h', units: 'imperial' } };
  views.table.render(el, [{ id: 'a', x: 11.1 }], c, ctx);
  assert.equal(el.querySelector('.item-detail').textContent.trim(), '52°');
  views.list.render(el, [{ id: 'a', x: 11.1 }], { ...c, view: 'list', options: {} }, ctx);
  assert.equal(el.querySelector('.item-detail').textContent.trim(), '52°');
});

test('slideshow caption keeps the card prefs', async () => {
  const H = slideshowHarness();
  try {
    const el = H.doc.createElement('div');
    views.slideshow.render(el, [{ url: '/a.jpg', t: T }], card('slideshow', { caption: '{{ item.t | time }}' }), P12);
    await H.flush();
    assert.equal(el.querySelector('.caption').textContent, '10:13 PM');
    views.slideshow.destroy(el);
  } finally {
    H.restore();
  }
});

test('stack: a section options.clock/units override the card prefs for that section', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  const sec = (extra) => ({
    each: 'data.list',
    section: { header: '{{ item.t | time }}', view: 'template', options: { template: '{{ data.t | time }} {{ data.x | temp }}', ...extra } },
  });
  const data = { list: [{ t: T, x: 11.1 }] };
  views.stack.render(el, data, card('stack', sec({ clock: '12h', units: 'imperial' })), { prefs: { clock: '24h', units: 'metric' } });
  assert.equal(el.querySelector('.stack-header').textContent.trim(), '10:13 PM');
  assert.equal(el.querySelector('.stack-body').textContent, '10:13 PM 52°');
  // no section override: the card's prefs
  views.stack.render(el, data, card('stack', sec({})), { prefs: { clock: '24h', units: 'metric' } });
  assert.equal(el.querySelector('.stack-body').textContent, '22:13 11°');
  // an invalid section value falls back to the card's
  views.stack.render(el, data, card('stack', sec({ clock: 'bogus' })), { prefs: { clock: '12h', units: 'metric' } });
  assert.equal(el.querySelector('.stack-body').textContent, '10:13 PM 11°');
});

// ---------------------------------------------------------------- units: table column types
const unitTable = (columns, row, prefs) => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.table.render(el, [row], { id: 'c1', view: 'table', options: { columns } }, { prefs });
  return [...el.querySelector('tbody').children[0].children];
};
const METRIC24 = { clock: '24h', units: 'metric' };
const IMPERIAL12 = { clock: '12h', units: 'imperial' };

test('table unit columns: time, date, temp, speed, precip, distance follow the prefs', () => {
  const row = { t: T, temp: 11.1, wind: 14, rain: 2.5, dist: 3.2 };
  const cols = [
    { key: 't', type: 'time' },
    { key: 't', type: 'date' },
    { key: 'temp', type: 'temp' },
    { key: 'wind', type: 'speed' },
    { key: 'rain', type: 'precip' },
    { key: 'dist', type: 'distance' },
  ];
  let tds = unitTable(cols, row, METRIC24);
  assert.deepEqual(tds.map((td) => td.textContent), ['22:13', 'Tue 14 Nov', '11°', '14 km/h', '2.5 mm', '3.2 km']);
  assert.deepEqual(tds.map((td) => td.className), ['cell-time', 'cell-date', 'cell-temp', 'cell-speed', 'cell-precip', 'cell-distance']);
  assert.equal(tds[2].getAttribute('title'), '11.1', 'the raw value is the tooltip');
  tds = unitTable(cols, row, IMPERIAL12);
  assert.deepEqual(tds.map((td) => td.textContent), ['10:13 PM', 'Tue 14 Nov', '52°', '9 mph', '0.1 in', '2 mi']);
});

test('table unit columns: from and variant; unparseable values pass through; missing is empty', () => {
  const tds = unitTable(
    [
      { key: 'f', type: 'temp', from: 'F', variant: 'unit' },
      { key: 't', type: 'time', variant: 'seconds' },
      { key: 'bad', type: 'temp' },
      { key: 'none', type: 'temp' },
      { key: 'f', type: 'temp', from: 'K' },
    ],
    { f: 52, t: '2023-11-14T22:13:20', bad: 'n/a' },
    METRIC24,
  );
  assert.deepEqual(tds.map((td) => td.textContent), ['11°C', '22:13:20', 'n/a', '', '52']);
  assert.equal(tds[3].getAttribute('title'), null);
});

test('table unit columns: end renders start–end', () => {
  const cols = [{ key: 'start', type: 'time', end: 'end' }];
  const row = { start: T, end: '2023-11-14T23:00:00' };
  assert.equal(unitTable(cols, row, IMPERIAL12)[0].textContent, '10:13 PM–11:00 PM');
  assert.equal(unitTable(cols, row, METRIC24)[0].textContent, '22:13–23:00');
  // no end value: just the start
  assert.equal(unitTable(cols, { start: T }, METRIC24)[0].textContent, '22:13');
});

test('table COLUMN_KEYS carries from, variant and end', async () => {
  const { COLUMN_KEYS } = await import('../../app/ui/js/views/table.js');
  for (const k of ['from', 'variant', 'end']) assert.ok(COLUMN_KEYS.includes(k), k);
});

// ---------------------------------------------------------------- units: the html frame helper
// Runs the srcdoc's inline units script against a fake frame: elements made with the
// fake DOM, a document that queues DOMContentLoaded, and captured timers.
function runFrame(srcdoc, build, { now = Date.now() } = {}) {
  const doc = installFakeDOM();
  const body = doc.createElement('body');
  build(doc, body);
  const loaded = [];
  const timers = [];
  const document = {
    readyState: 'loading',
    addEventListener: (ev, fn) => ev === 'DOMContentLoaded' && loaded.push(fn),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const RealDate = Date;
  const FakeDate = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [now]));
    }
    static now() {
      return now;
    }
  };
  const ctx = { document, Date: FakeDate, Math, Number, String, JSON, Object, Array, RegExp, setTimeout: (fn, ms) => timers.push({ fn, ms }) };
  ctx.window = ctx;
  const m = /<script>([\s\S]*?)<\/script>/.exec(srcdoc);
  assert.ok(m, 'the srcdoc has an inline script');
  vm.runInNewContext(m[1], ctx);
  loaded.forEach((fn) => fn());
  return { ctx, timers, body };
}
const mk = (doc, body, attrs) => {
  const e = doc.createElement('span');
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  body.appendChild(e);
  return e;
};

test('html srcdoc: an inline script with the prefs, before the body', () => {
  const doc = buildSrcdoc('<b data-temp="52" data-from="F"></b>', {}, { clock: '24h', units: 'metric' });
  assert.ok(doc.includes('window.units='), doc.slice(0, 400));
  assert.ok(doc.includes('{"clock":"24h","units":"metric"}'));
  assert.ok(doc.indexOf('<script>') < doc.indexOf('<body>'));
  // equal prefs: the same srcdoc (no needless reload); other prefs: a different one
  assert.equal(doc, buildSrcdoc('<b data-temp="52" data-from="F"></b>', {}, { clock: '24h', units: 'metric' }));
  assert.notEqual(doc, buildSrcdoc('<b data-temp="52" data-from="F"></b>', {}, { clock: '24h', units: 'imperial' }));
});

test('scriptJSON: a value cannot close the script element', () => {
  const out = scriptJSON({ x: '</script><script>alert(1)</script>' });
  assert.ok(!out.includes('<'), out);
  assert.deepEqual(JSON.parse(out), { x: '</script><script>alert(1)</script>' });
});

test('html frame: data-* elements are filled through units under the prefs', () => {
  const els = {};
  const build = (doc, body) => {
    els.f = mk(doc, body, { 'data-temp': '52', 'data-from': 'F' });
    els.c = mk(doc, body, { 'data-temp': '11.1' });
    els.u = mk(doc, body, { 'data-temp': '11.1', 'data-variant': 'unit' });
    els.bad = mk(doc, body, { 'data-temp': 'n/a' });
    els.w = mk(doc, body, { 'data-speed': '14' });
    els.p = mk(doc, body, { 'data-precip': '2.5' });
    els.d = mk(doc, body, { 'data-distance': '3.2' });
    els.t = mk(doc, body, { 'data-time': T });
    els.e = mk(doc, body, { 'data-time': '1700000000' });
    els.dt = mk(doc, body, { 'data-date': T, 'data-variant': 'long' });
  };
  process.env.TZ = 'UTC';
  try {
    runFrame(buildSrcdoc('', {}, { clock: '24h', units: 'metric' }), build);
    assert.deepEqual(
      ['f', 'c', 'u', 'bad', 'w', 'p', 'd', 't', 'e', 'dt'].map((k) => els[k].textContent),
      ['11°', '11°', '11°C', 'n/a', '14 km/h', '2.5 mm', '3.2 km', '22:13', '22:13', 'Tuesday 14 November'],
    );
    runFrame(buildSrcdoc('', {}, { clock: '12h', units: 'imperial' }), build);
    assert.deepEqual(
      ['f', 'c', 'u', 'bad', 'w', 'p', 'd', 't', 'e'].map((k) => els[k].textContent),
      ['52°', '52°', '52°F', 'n/a', '9 mph', '0.1 in', '2 mi', '10:13 PM', '10:13 PM'],
    );
  } finally {
    delete process.env.TZ;
  }
});

test('html frame: data-time="now" shows the current time and ticks on the minute (each second with seconds)', () => {
  const now = Date.UTC(2023, 10, 14, 22, 13, 20);
  let el;
  process.env.TZ = 'UTC';
  try {
    const f = runFrame(buildSrcdoc('', {}, { clock: '24h', units: 'metric' }), (doc, body) => (el = mk(doc, body, { 'data-time': 'now' })), { now });
    assert.equal(el.textContent, '22:13');
    assert.equal(f.timers.length, 1);
    assert.equal(f.timers[0].ms, 40000, 'aligned to the next minute');
    let sec;
    const g = runFrame(buildSrcdoc('', {}, {}), (doc, body) => (sec = mk(doc, body, { 'data-time': 'now', 'data-variant': 'seconds' })), { now });
    assert.equal(sec.textContent, '22:13:20');
    assert.equal(g.timers[0].ms, 1000);
    // no `now` element: no timer
    const n = runFrame(buildSrcdoc('', {}, {}), (doc, body) => mk(doc, body, { 'data-temp': '1' }), { now });
    assert.equal(n.timers.length, 0);
  } finally {
    delete process.env.TZ;
  }
});

test('html frame: units.format(kind, value, from, variant) and units.prefs for frame scripts', () => {
  const { ctx } = runFrame(buildSrcdoc('', {}, { clock: '12h', units: 'imperial' }), () => {});
  assert.equal(ctx.units.format('temp', 11.1), '52°');
  assert.equal(ctx.units.format('temp', 52, 'F'), '52°');
  assert.equal(ctx.units.format('temp', 52, 'F', 'unit'), '52°F');
  assert.equal(ctx.units.format('speed', 14), '9 mph');
  assert.deepEqual({ ...ctx.units.prefs }, { clock: '12h', units: 'imperial' });
  assert.equal(typeof ctx.units.fill, 'function');
});

test('html view: the card prefs are in the srcdoc, so a prefs change reloads the frame', () => {
  const doc = installFakeDOM();
  const el = doc.createElement('div');
  views.html.render(el, '<b data-temp="11"></b>', card('html'), { prefs: { clock: '24h', units: 'metric' } });
  const a = el.querySelector('iframe').srcdoc;
  assert.ok(a.includes('"units":"metric"'));
  views.html.render(el, '<b data-temp="11"></b>', card('html'), { prefs: { clock: '24h', units: 'imperial' } });
  const b = el.querySelector('iframe').srcdoc;
  assert.ok(b.includes('"units":"imperial"'));
  assert.notEqual(a, b);
});

test('table unit columns: an unparseable start shows raw, without the end', () => {
  const cols = [{ key: 'start', type: 'time', end: 'end' }];
  assert.equal(unitTable(cols, { start: 'foo', end: T }, METRIC24)[0].textContent, 'foo');
  const temp = [{ key: 'lo', type: 'temp', end: 'hi' }];
  assert.equal(unitTable(temp, { lo: 'n/a', hi: 15 }, METRIC24)[0].textContent, 'n/a');
  assert.equal(unitTable(temp, { lo: 11, hi: 15 }, METRIC24)[0].textContent, '11°–15°');
});

test('html srcdoc: the inlined head script holds no </script or <!-- (case-insensitive)', () => {
  const head = buildSrcdoc('', {}).split('<body>')[0];
  const open = head.indexOf('<script>');
  const close = head.lastIndexOf('</script>');
  assert.ok(open >= 0 && close > open);
  const inner = head.slice(open + '<script>'.length, close);
  assert.ok(!/<\/script/i.test(inner), 'a </script inside the inlined units script');
  assert.ok(!/<!--/.test(inner), 'a <!-- inside the inlined units script');
});

test('html frame: fillFrame fills a data-<kind> for every kind in the units registry', () => {
  // A new kind needs no edit to the frame: the attribute list comes from u.KINDS.
  const doc = installFakeDOM();
  const body = doc.createElement('body');
  const foo = mk(doc, body, { 'data-foo': '7' });
  const at = mk(doc, body, { 'data-moment': 'now' });
  const seen = [];
  const u = {
    KINDS: { foo: { units: [], variants: [] }, moment: { units: [], variants: [], instant: true } },
    format: (kind, v) => {
      seen.push([kind, typeof v]);
      return `${kind}:${v === 7 || v === '7' ? 'seven' : 'now'}`;
    },
  };
  const saved = [globalThis.document, globalThis.setTimeout];
  globalThis.document = { readyState: 'complete', querySelectorAll: (sel) => body.querySelectorAll(sel) };
  const timers = [];
  globalThis.setTimeout = (fn, ms) => timers.push(ms);
  try {
    fillFrame(u);
  } finally {
    [globalThis.document, globalThis.setTimeout] = saved;
  }
  assert.equal(foo.textContent, 'foo:seven');
  assert.equal(at.textContent, 'moment:now');
  // an `instant` kind takes "now" as the current epoch seconds, and ticks
  assert.deepEqual(seen.find(([k]) => k === 'moment'), ['moment', 'number']);
  assert.equal(timers.length, 1);
});

test('units: time and date are the instant kinds (what the html frame reads "now" for)', () => {
  const instant = Object.entries(unitsKinds).filter(([, s]) => s.instant).map(([k]) => k);
  assert.deepEqual(instant.sort(), ['date', 'time']);
});
