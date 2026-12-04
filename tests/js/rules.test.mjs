import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as rules from '../../app/ui/js/rules.js';

const vectors = JSON.parse(
  readFileSync(new URL('../../spec/rules-vectors.json', import.meta.url), 'utf8'));

test('at least 25 vectors covering all four functions', () => {
  assert.ok(vectors.length >= 25);
  assert.deepStrictEqual(new Set(vectors.map((v) => v.fn)),
    new Set(['resolve_value', 'resolve_merge', 'matching', 'explain']));
});

for (const [i, v] of vectors.entries()) {
  test(`vector ${i}: ${v.fn} (${v.note ?? ''})`, () => {
    const fn = rules[v.fn];
    const got = v.fn === 'resolve_value' && 'default' in v
      ? fn(v.spec, v.ctx, v.default)
      : fn(v.spec, v.ctx);
    assert.deepStrictEqual(got, v.result);
  });
}

test('undefined spec means no rules', () => {
  assert.equal(rules.resolve_value(undefined, {}, 'd'), 'd');
  assert.deepStrictEqual(rules.resolve_merge(undefined, {}), {});
  assert.equal(rules.explain(undefined, {}), null);
});

test('resolve_merge does not mutate the spec', () => {
  const spec = [{ when: 'true', a: 1 }, { b: 2 }];
  const before = JSON.stringify(spec);
  const out = rules.resolve_merge(spec, {});
  out.c = 3;
  assert.equal(JSON.stringify(spec), before);
});
