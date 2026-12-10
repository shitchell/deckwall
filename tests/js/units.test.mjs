import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as units from '../../app/ui/js/units.js';
import { Zoned } from '../../app/ui/js/template.js';

// The vectors expect local time = UTC.
process.env.TZ = 'UTC';

const vectors = JSON.parse(readFileSync(new URL('../../spec/units-vectors.json', import.meta.url), 'utf8'));
const inOf = (v) => (v && typeof v === 'object' && v.zoned ? new Zoned(...v.zoned) : v);
const T = 1700000000; // 2023-11-14T22:13:20Z

test('at least 50 vectors', () => {
  assert.ok(vectors.length >= 50);
});

for (const v of vectors) {
  test(v.name, () => {
    units.setSystem(null);
    const got = v.fn === 'format'
      ? units.format(v.kind, inOf(v.in), v.prefs, v.from ?? null, v.variant ?? null)
      : units.resolvePrefs(v.options, v.settings);
    assert.deepEqual(got, v.result);
  });
}

test('every kind, variant and unit has a vector', () => {
  const fmt = vectors.filter((v) => v.fn === 'format');
  for (const [kind, spec] of Object.entries(units.KINDS)) {
    assert.ok(fmt.some((v) => v.kind === kind), kind);
    for (const va of spec.variants) assert.ok(fmt.some((v) => v.kind === kind && v.variant === va), `${kind} ${va}`);
    for (const u of spec.units) assert.ok(fmt.some((v) => v.kind === kind && v.from === u), `${kind} ${u}`);
  }
});

test('createUnits is self-contained (runs from its source text alone)', () => {
  const u = vm.runInNewContext(`(${units.createUnits.toString()})()`, { Date, Math, Number, String, JSON, Object, Array, RegExp });
  assert.equal(u.format('temp', 52, { clock: '24h', units: 'metric' }, 'F'), '11°');
  assert.equal(u.format('time', T, { clock: '12h', units: 'metric' }), '10:13 PM');
  assert.equal(u.format('date', '2026-12-09', null, null, 'long'), 'Wednesday 9 December');
});

test('setSystem / system', () => {
  try {
    assert.deepEqual(units.system(), { clock: '24h', units: 'metric' });
    units.setSystem({ clock: '12h', units: 'imperial' });
    assert.deepEqual(units.system(), { clock: '12h', units: 'imperial' });
    assert.equal(units.format('time', T), '10:13 PM');
    assert.equal(units.format('temp', 11.1), '52°');
    units.system().clock = '24h'; // a copy
    assert.equal(units.system().clock, '12h');
    units.setSystem({ clock: 'bogus' });
    assert.deepEqual(units.system(), { clock: '24h', units: 'metric' });
  } finally {
    units.setSystem(null);
  }
});

test('prefsOf order: ctx.prefs > ctx.settings > system', () => {
  try {
    units.setSystem({ clock: '12h', units: 'imperial' });
    assert.deepEqual(units.prefsOf({}), { clock: '12h', units: 'imperial' });
    assert.deepEqual(units.prefsOf(null), { clock: '12h', units: 'imperial' });
    assert.deepEqual(units.prefsOf({ settings: { clock: '24h' } }), { clock: '24h', units: 'imperial' });
    assert.deepEqual(
      units.prefsOf({ prefs: { clock: '12h', units: 'metric' }, settings: { clock: '24h' } }),
      { clock: '12h', units: 'metric' },
    );
    assert.deepEqual(units.prefsOf({ prefs: { clock: '25h' }, settings: { clock: '24h' } }), { clock: '24h', units: 'imperial' });
  } finally {
    units.setSystem(null);
  }
});

test('parseISO / toEpoch', () => {
  assert.equal(units.parseISO('2023-11-14T22:13:20Z'), T);
  assert.equal(units.parseISO('nope'), null);
  assert.equal(units.toEpoch(T * 1000), T);
  assert.equal(units.toEpoch(new Zoned(T, 480, 'x')), T);
  assert.equal(units.toEpoch(true), null);
});

test('time follows the local zone', () => {
  process.env.TZ = 'Asia/Manila'; // +0800, no DST
  try {
    assert.equal(units.format('time', T, { clock: '24h' }), '06:13');
  } finally {
    process.env.TZ = 'UTC';
  }
});

// Adding a kind: KINDS + vectors (both languages), plus the table column's lists in
// spec/schemas/cards.json, which these tests point at. Everything else (template
// filters, table column types, the html frame's data-* attributes) reads KINDS.
const cards = JSON.parse(readFileSync(new URL('../../spec/schemas/cards.json', import.meta.url), 'utf8'));
const kindNames = Object.keys(units.KINDS).sort();

test('cards.json: the table column Type select offers every units kind', () => {
  const offered = cards.defs.column.fields.type.options.map((o) => (typeof o === 'object' ? o.value : o));
  const missing = kindNames.filter((k) => !offered.includes(k));
  assert.deepEqual(missing, [], 'add these to spec/schemas/cards.json defs.column.fields.type.options');
});

test('cards.json: column fields shown for units kinds list exactly the kinds', () => {
  const checked = [];
  for (const [name, f] of Object.entries(cards.defs.column.fields)) {
    const m = /^type =~ '\^\(([a-z|]+)\)\$'$/.exec(f.showIf || '');
    if (!m || !m[1].split('|').some((k) => kindNames.includes(k))) continue;
    assert.deepEqual(m[1].split('|').sort(), kindNames, `defs.column.fields.${name}.showIf`);
    checked.push(name);
  }
  // a rewritten showIf must not make this pass by matching nothing
  assert.deepEqual(checked.sort(), ['end', 'from', 'variant']);
});
