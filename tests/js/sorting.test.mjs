// Shared sort semantics (spec/sort.md): app/ui/js/sorting.js against spec/sort-vectors.json.
// The Python twin (app/sorting.py) runs the same file in tests/test_sort_vectors.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTime, sortRows, sortedIndices, sortErrors } from '../../app/ui/js/sorting.js';

const vectors = JSON.parse(readFileSync(new URL('../../spec/sort-vectors.json', import.meta.url), 'utf8'));

test('at least 30 sort and 30 time vectors', () => {
  assert.ok(vectors.filter((v) => v.fn === 'sort').length >= 30);
  assert.ok(vectors.filter((v) => v.fn === 'time').length >= 30);
});

for (const v of vectors) {
  if (v.fn === 'sort') {
    test(`sort: ${v.name}`, () => {
      assert.deepEqual(sortedIndices(v.rows, v.sort), v.order);
      assert.deepEqual(sortRows(v.rows, v.sort), v.order.map((i) => v.rows[i]));
    });
  } else if (v.fn === 'errors') {
    test(v.name, () => assert.deepEqual(sortErrors(v.sort), v.errors));
  } else {
    test(v.name, () => {
      const got = parseTime(v.in);
      if (v.seconds === null) assert.equal(got, null);
      else assert.ok(got !== null && Math.abs(got - v.seconds) < 1e-5, `${JSON.stringify(v.in)} -> ${got}`);
    });
  }
}

test('sortRows copies: the input array is untouched, rows keep identity', () => {
  const rows = [{ n: 2 }, { n: 1 }];
  const out = sortRows(rows, { by: 'n' });
  assert.notEqual(out, rows);
  assert.deepEqual(rows, [{ n: 2 }, { n: 1 }]);
  assert.equal(out[0], rows[1]);
});

test('non-array rows sort to []', () => {
  assert.deepEqual(sortRows(null, { by: 'n' }), []);
  assert.deepEqual(sortedIndices('abc', { by: 'length' }), []);
});

test('NaN and Infinity are unsortable (last); a string row has no length key', () => {
  assert.deepEqual(sortedIndices([{ n: NaN }, { n: 1 }, { n: Infinity }], { by: 'n' }), [1, 0, 2]);
  assert.deepEqual(sortedIndices(['abcd', { length: 1 }], { by: 'length' }), [1, 0]);
  assert.equal(parseTime(NaN), null);
});
