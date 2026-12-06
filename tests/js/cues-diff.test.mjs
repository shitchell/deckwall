import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffValue, deepEqual } from '../../app/ui/js/cues/diff.js';

const brief = (d) => d.map((c) => [c.kind, c.key, c.fields]);

test('rows: added, removed, changed by id', () => {
  const prev = [{ id: 'a', s: 1 }, { id: 'b', s: 1 }];
  const next = [{ id: 'b', s: 2 }, { id: 'c', s: 1 }];
  assert.deepEqual(brief(diffValue(prev, next)), [
    ['removed', 'a', ['id', 's']], ['changed', 'b', ['s']], ['added', 'c', ['id', 's']]]);
});

test('rows: row and old carry the right objects', () => {
  const a = { id: 'a', s: 1 };
  const b0 = { id: 'b', s: 1 };
  const b1 = { id: 'b', s: 2 };
  const c = { id: 'c', s: 1 };
  assert.deepEqual(diffValue([a, b0], [b1, c]), [
    { kind: 'removed', key: 'a', row: a, old: a, fields: ['id', 's'] },
    { kind: 'changed', key: 'b', row: b1, old: b0, fields: ['s'] },
    { kind: 'added', key: 'c', row: c, old: undefined, fields: ['id', 's'] },
  ]);
});

test('fields is a plain array of strings', () => {
  const [c] = diffValue([{ id: 1, s: 1 }], [{ id: 1, s: 2 }]);
  assert.ok(Array.isArray(c.fields));
  assert.ok(c.fields.every((f) => typeof f === 'string'));
  assert.ok(c.fields.includes('s'));
});

test('unchanged rows give nothing', () => {
  assert.deepEqual(diffValue([{ id: 1, s: 1 }], [{ id: 1, s: 1 }]), []);
  assert.deepEqual(diffValue([], []), []);
});

test('changed fields include removed and added keys', () => {
  const d = diffValue([{ id: 1, a: 1, gone: 1 }], [{ id: 1, a: 1, fresh: 1 }]);
  assert.deepEqual(brief(d), [['changed', '1', ['fresh', 'gone']]]);
});

test('output order: removed first, then added/changed in next order', () => {
  const prev = [{ id: 'x' }, { id: 'b', s: 1 }, { id: 'y' }, { id: 'a', s: 1 }];
  const next = [{ id: 'n1' }, { id: 'a', s: 2 }, { id: 'n2' }, { id: 'b', s: 2 }];
  assert.deepEqual(diffValue(prev, next).map((c) => [c.kind, c.key]), [
    ['removed', 'x'], ['removed', 'y'],
    ['added', 'n1'], ['changed', 'a'], ['added', 'n2'], ['changed', 'b']]);
});

test('watch drops changed rows that do not touch it', () => {
  const d = diffValue([{ id: 1, s: 1, t: 1 }], [{ id: 1, s: 1, t: 2 }], { watch: ['s'] });
  assert.deepEqual(d, []);
});

test('watch narrows kept changed rows to the watched fields', () => {
  const d = diffValue([{ id: 1, s: 1, t: 1 }], [{ id: 1, s: 2, t: 2 }], { watch: ['s', 'u'] });
  assert.deepEqual(brief(d), [['changed', '1', ['s']]]);
});

test('watch leaves added and removed alone', () => {
  const d = diffValue([{ id: 1, t: 1 }], [{ id: 2, t: 1 }], { watch: ['s'] });
  assert.deepEqual(brief(d), [['removed', '1', ['id', 't']], ['added', '2', ['id', 't']]]);
});

test('an empty or non-array watch does not filter', () => {
  const prev = [{ id: 1, t: 1 }];
  const next = [{ id: 1, t: 2 }];
  assert.deepEqual(brief(diffValue(prev, next, { watch: [] })), [['changed', '1', ['t']]]);
  assert.deepEqual(brief(diffValue(prev, next, { watch: 't' })), [['changed', '1', ['t']]]);
  assert.deepEqual(brief(diffValue(prev, next, {})), [['changed', '1', ['t']]]);
});

test('scalar value', () => {
  assert.deepEqual(diffValue(5, 6), [{ kind: 'changed', key: '', row: 6, old: 5, fields: ['value'] }]);
  assert.deepEqual(diffValue('a', 'a'), []);
});

test('row-less object compares top-level keys', () => {
  const prev = { a: 1, b: 2 };
  const next = { a: 1, b: 3 };
  assert.deepEqual(diffValue(prev, next), [{ kind: 'changed', key: '', row: next, old: prev, fields: ['b'] }]);
  assert.deepEqual(diffValue({ a: 1 }, { a: 1 }), []);
});

test('row-less object with watch', () => {
  assert.deepEqual(diffValue({ a: 1, b: 2 }, { a: 1, b: 3 }, { watch: ['a'] }), []);
  assert.deepEqual(brief(diffValue({ a: 1, b: 2 }, { a: 2, b: 3 }, { watch: ['a'] })), [['changed', '', ['a']]]);
});

test('{items:[...]} diffs like a list', () => {
  const prev = { total: 1, items: [{ id: 'a', s: 1 }] };
  const next = { total: 2, items: [{ id: 'a', s: 2 }, { id: 'b' }] };
  assert.deepEqual(brief(diffValue(prev, next)), [['changed', 'a', ['s']], ['added', 'b', ['id']]]);
  // A list on one side and {items} on the other still match by key.
  assert.deepEqual(diffValue([{ id: 'a', s: 1 }], { items: [{ id: 'a', s: 1 }] }), []);
});

test('rows without an id fall back to key, then the index', () => {
  assert.deepEqual(brief(diffValue([{ key: 'k', s: 1 }], [{ key: 'k', s: 2 }])), [['changed', 'k', ['s']]]);
  assert.deepEqual(brief(diffValue([{ s: 1 }, { s: 1 }], [{ s: 1 }, { s: 2 }, { s: 3 }])), [
    ['changed', '1', ['s']], ['added', '2', ['s']]]);
});

test('scalar rows use the index and fields ["value"]', () => {
  assert.deepEqual(brief(diffValue(['x', 'y'], ['x', 'z', 'w'])), [
    ['changed', '1', ['value']], ['added', '2', ['value']]]);
});

test('duplicate keys: the first row wins, no throw', () => {
  const prev = [{ id: 'a', s: 1 }, { id: 'a', s: 9 }];
  const next = [{ id: 'a', s: 1 }, { id: 'a', s: 5 }];
  assert.deepEqual(diffValue(prev, next), []);
  const d = diffValue([], [{ id: 'a', s: 1 }, { id: 'a', s: 2 }]);
  assert.deepEqual(brief(d), [['added', 'a', ['id', 's']]]);
  assert.equal(d[0].row.s, 1);
});

test('deep-equal nested objects are not changes', () => {
  const prev = [{ id: 1, meta: { tags: ['a', 'b'], n: { x: 1 } } }];
  const next = [{ id: 1, meta: { n: { x: 1 }, tags: ['a', 'b'] } }];
  assert.deepEqual(diffValue(prev, next), []);
  const moved = [{ id: 1, meta: { tags: ['b', 'a'], n: { x: 1 } } }];
  assert.deepEqual(brief(diffValue(prev, moved)), [['changed', '1', ['meta']]]);
  assert.deepEqual(diffValue({ o: { a: [1, { b: 2 }] } }, { o: { a: [1, { b: 2 }] } }), []);
});

test('_-prefixed keys are ignored in comparison and fields', () => {
  assert.deepEqual(diffValue([{ id: 1, s: 1, _source: 'a' }], [{ id: 1, s: 1, _source: 'b' }]), []);
  assert.deepEqual(brief(diffValue([{ id: 1, s: 1, _source: 'a' }], [{ id: 1, s: 2, _source: 'b' }])), [
    ['changed', '1', ['s']]]);
  assert.deepEqual(brief(diffValue([], [{ id: 1, _source: 'a' }])), [['added', '1', ['id']]]);
  assert.deepEqual(diffValue({ a: 1, _source: 'x' }, { a: 1, _source: 'y' }), []);
});

test('null/undefined sides do not throw', () => {
  assert.deepEqual(diffValue(undefined, undefined), []);
  assert.deepEqual(diffValue(null, null), []);
  // A missing side next to rows counts as no rows.
  assert.deepEqual(brief(diffValue(undefined, [{ id: 'a' }])), [['added', 'a', ['id']]]);
  assert.deepEqual(brief(diffValue([{ id: 'a' }], null)), [['removed', 'a', ['id']]]);
  // Next to a row-less value it is one changed row.
  assert.deepEqual(diffValue(undefined, 5), [{ kind: 'changed', key: '', row: 5, old: undefined, fields: ['value'] }]);
  assert.deepEqual(brief(diffValue(null, { a: 1, b: 2 })), [['changed', '', ['a', 'b']]]);
  assert.deepEqual(brief(diffValue({ a: 1 }, null)), [['changed', '', ['a']]]);
});

test('a shape change between rows and a scalar is one row-less change', () => {
  assert.deepEqual(brief(diffValue([{ id: 'a' }], 'oops')), [['changed', '', ['value']]]);
});

test('deepEqual', () => {
  assert.ok(deepEqual({ a: [1, { b: null }] }, { a: [1, { b: null }] }));
  assert.ok(!deepEqual({ a: 1 }, { a: 1, b: undefined }));
  assert.ok(!deepEqual([1, 2], [2, 1]));
  assert.ok(!deepEqual([1], { 0: 1 }));
  assert.ok(!deepEqual(null, {}));
  assert.ok(deepEqual(NaN, NaN));
});
