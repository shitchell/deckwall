import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileBasic, rulesOf, evaluateCues, SOUNDS, SOUND_PRIORITY, HIGHLIGHT_STYLES,
  DEFAULT_HIGHLIGHT_STYLE, DEFAULT_HIGHLIGHT_FOR,
} from '../../app/ui/js/cues/rules.js';
import { diffValue } from '../../app/ui/js/cues/diff.js';
import { evaluate } from '../../app/ui/js/expr.js';

const ch = (kind, key, row, fields, old = null) => ({ kind, key, row, old, fields });

test('shared constants', () => {
  assert.deepEqual(SOUNDS, ['chime', 'ping', 'pop', 'alert']);
  assert.deepEqual(SOUND_PRIORITY, ['alert', 'ping', 'chime', 'pop']);
  assert.deepEqual(HIGHLIGHT_STYLES, ['tint', 'badge', 'pulse', 'field']);
  assert.equal(DEFAULT_HIGHLIGHT_STYLE, 'tint');
  assert.equal(DEFAULT_HIGHLIGHT_FOR, '30s');
});

test('compileBasic: each on value', () => {
  assert.equal(compileBasic({ on: 'added' })[0].when, "change.kind == 'added'");
  assert.equal(compileBasic({ on: 'changed' })[0].when, "change.kind == 'changed'");
  assert.equal(compileBasic({ on: 'any' })[0].when, "change.kind != 'removed'");
  assert.equal(compileBasic({})[0].when, "change.kind != 'removed'");
});

test('compileBasic copies effects, not watch', () => {
  const hl = { style: 'pulse', for: '2m' };
  const [r] = compileBasic({ on: 'added', watch: ['s'], sound: 'chime', highlight: hl, toast: 'x' });
  assert.deepEqual(r, { when: "change.kind == 'added'", sound: 'chime', highlight: hl, toast: 'x' });
  assert.deepEqual(Object.keys(compileBasic({ on: 'added' })[0]), ['when']);
});

test('rulesOf: advanced uses rules (array or []), otherwise basic', () => {
  const rules = [{ when: 'true', sound: 'pop' }];
  assert.equal(rulesOf({ mode: 'advanced', rules }), rules);
  assert.deepEqual(rulesOf({ mode: 'advanced', rules: 'nope' }), []);
  assert.deepEqual(rulesOf({ mode: 'advanced' }), []);
  assert.deepEqual(rulesOf({ mode: 'basic', on: 'added' }), compileBasic({ on: 'added' }));
  assert.deepEqual(rulesOf({ on: 'changed' }), compileBasic({ on: 'changed' }));
  assert.deepEqual(rulesOf(null), compileBasic({}));
});

test("expr: 'state' in change.fields works with a list", () => {
  assert.equal(evaluate("'state' in change.fields", { change: { fields: ['id', 'state'] } }), true);
  assert.equal(evaluate("'state' in change.fields", { change: { fields: ['label'] } }), false);
  assert.equal(evaluate("'state' not in change.fields", { change: { fields: ['label'] } }), true);
});

test('basic and the equivalent advanced rules give the same result', () => {
  const changes = [
    ch('added', 'a', { id: 'a', s: 1 }, ['id', 's']),
    ch('changed', 'b', { id: 'b', s: 2 }, ['s'], { id: 'b', s: 1 }),
    ch('removed', 'c', { id: 'c', s: 1 }, ['id', 's']),
  ];
  for (const on of ['added', 'changed', 'any']) {
    const basic = { on, sound: 'chime', highlight: { style: 'badge', for: '1m' }, toast: '{{row.id}}' };
    const advanced = { mode: 'advanced', rules: compileBasic(basic) };
    assert.deepEqual(evaluateCues(basic, changes, {}), evaluateCues(advanced, changes, {}), on);
  }
  const any = evaluateCues({ on: 'any', highlight: {} }, changes, {});
  assert.deepEqual([...any.rows.keys()], ['a', 'b']);
  const added = evaluateCues({ on: 'added', highlight: {} }, changes, {});
  assert.deepEqual([...added.rows.keys()], ['a']);
});

test('per-row when: needs-you and state changed', () => {
  const prev = [{ id: 's1', state: 'working', t: 1 }, { id: 's2', state: 'working', t: 1 },
    { id: 's3', state: 'needs-you', t: 1 }];
  const next = [{ id: 's1', state: 'needs-you', t: 1 }, { id: 's2', state: 'idle', t: 1 },
    { id: 's3', state: 'needs-you', t: 2 }];
  const cues = { mode: 'advanced', rules: [{
    when: "row.state == 'needs-you' && 'state' in change.fields",
    sound: 'ping', highlight: { style: 'field', for: '2m' } }] };
  const r = evaluateCues(cues, diffValue(prev, next), {});
  assert.equal(r.sound, 'ping');
  assert.deepEqual([...r.rows.entries()],
    [['s1', { style: 'field', ms: 120000, fields: ['state'] }]]);
  assert.equal(r.card, null);
});

test('rule ctx carries baseCtx, old, change and card-level counts', () => {
  const changes = [ch('added', 'a', { id: 'a' }, ['id']), ch('added', 'b', { id: 'b' }, ['id']),
    ch('changed', 'c', { id: 'c', v: 2 }, ['v'], { id: 'c', v: 1 })];
  const cues = { mode: 'advanced', rules: [
    { when: "changes.added == 2 && changes.changed == 1 && changes.removed == 0 && card.id == 'k'"
      + ' && old.v == 1', toast: '{{change.kind}} {{change.key}} {{row.v}}' }] };
  const r = evaluateCues(cues, changes, { card: { id: 'k' } });
  assert.deepEqual(r.toasts, ['changed c 2']);
});

test('sound priority: alert > ping > chime > pop; unknown ignored', () => {
  const changes = [ch('added', 'a', { id: 'a' }, ['id'])];
  const pick = (...sounds) => evaluateCues(
    { mode: 'advanced', rules: sounds.map((sound) => ({ sound })) }, changes, {}).sound;
  assert.equal(pick('pop', 'chime'), 'chime');
  assert.equal(pick('pop', 'chime', 'ping'), 'ping');
  assert.equal(pick('ping', 'alert', 'pop'), 'alert');
  assert.equal(pick('pop'), 'pop');
  assert.equal(pick('klaxon'), null);
  assert.equal(pick('klaxon', 'pop'), 'pop');
  assert.equal(pick(), null);
});

test('removed rows never highlight (but can still sound)', () => {
  const r = evaluateCues({ mode: 'advanced', rules: [{ sound: 'pop', highlight: {} }] },
    [ch('removed', 'a', { id: 'a' }, ['id'])], {});
  assert.equal(r.sound, 'pop');
  assert.equal(r.rows.size, 0);
  assert.equal(r.card, null);
});

test('row-less change goes to card; defaults tint / 30s', () => {
  const r = evaluateCues({ on: 'changed', highlight: {} }, diffValue(5, 6), {});
  assert.deepEqual(r.card, { style: 'tint', ms: 30000 });
  assert.equal(r.rows.size, 0);
  const bad = evaluateCues({ on: 'changed', highlight: { style: 'wobble', for: 'soon' } },
    diffValue(5, 6), {});
  assert.deepEqual(bad.card, { style: 'tint', ms: 30000 });
});

test('first matching rule wins the highlight for a row', () => {
  const r = evaluateCues({ mode: 'advanced', rules: [
    { when: "row.id == 'zzz'", highlight: { style: 'pulse' } },
    { highlight: { style: 'badge', for: '5s' } },
    { highlight: { style: 'pulse', for: '9s' } }] },
  [ch('added', 'a', { id: 'a' }, ['id'])], {});
  assert.deepEqual(r.rows.get('a'), { style: 'badge', ms: 5000, fields: ['id'] });
});

test('no highlight in the rule means no highlight', () => {
  const r = evaluateCues({ on: 'any', sound: 'pop' }, [ch('added', 'a', { id: 'a' }, ['id'])], {});
  assert.equal(r.rows.size, 0);
  assert.equal(r.card, null);
});

test('toasts: rendered, de-duplicated, capped at 3', () => {
  const changes = ['a', 'b', 'c', 'd', 'e'].map((k) => ch('added', k, { id: k, n: 'x' }, ['id', 'n']));
  const same = evaluateCues({ on: 'added', toast: 'new {{row.n}}' }, changes, {});
  assert.deepEqual(same.toasts, ['new x']);
  const each = evaluateCues({ on: 'added', toast: 'new {{row.id}}' }, changes, {});
  assert.deepEqual(each.toasts, ['new a', 'new b', 'new c']);
  const none = evaluateCues({ on: 'added' }, changes, {});
  assert.deepEqual(none.toasts, []);
});

test('a bad when is skipped and warned once per rule string', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const bad = 'row.state == == cues-rules-test-unique';
  const cues = { mode: 'advanced', rules: [{ when: bad, sound: 'alert' }, { sound: 'pop' }] };
  const changes = [ch('added', 'a', { id: 'a' }, ['id']), ch('added', 'b', { id: 'b' }, ['id'])];
  assert.equal(evaluateCues(cues, changes, {}).sound, 'pop');
  assert.equal(evaluateCues(cues, changes, {}).sound, 'pop');
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /cues-rules-test-unique/);
});

test('malformed rules and inputs do not throw', () => {
  const changes = [ch('added', 'a', { id: 'a' }, ['id'])];
  const r = evaluateCues({ mode: 'advanced', rules: [null, 'x', 5, { sound: 'pop' }] }, changes, {});
  assert.equal(r.sound, 'pop');
  const empty = evaluateCues({ on: 'any', sound: 'pop' }, [], {});
  assert.deepEqual(empty, { sound: null, rows: new Map(), card: null, toasts: [] });
  assert.equal(evaluateCues(undefined, undefined, undefined).sound, null);
});
