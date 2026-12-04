import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, evaluate, truthy, matches, ExprError, ExprNode } from '../../app/ui/js/expr.js';

const vectors = JSON.parse(
  readFileSync(new URL('../../spec/expr-vectors.json', import.meta.url), 'utf8'));

// Capture console.warn so the once-per-expression logging can be asserted.
function captureWarn(fn) {
  const orig = console.warn;
  const calls = [];
  console.warn = (...a) => { calls.push(a); };
  try { fn(); } finally { console.warn = orig; }
  return calls;
}

test('at least 80 vectors', () => {
  assert.ok(vectors.length >= 80, `only ${vectors.length}`);
});

for (const [i, v] of vectors.entries()) {
  const name = `vector ${i}: ${JSON.stringify(v.expr)}${v.note ? ' (' + v.note + ')' : ''}`;
  test(name, () => {
    const ctx = v.ctx ?? {};
    if (v.error) {
      assert.throws(() => evaluate(v.expr, ctx), ExprError);
      // trailing space: matches("") is true by contract; each `when` warns once.
      const warns = captureWarn(() => assert.equal(matches(v.expr + ' ', ctx), false));
      assert.equal(warns.length, 1);
    } else {
      assert.deepStrictEqual(evaluate(v.expr, ctx), v.result);
      assert.equal(matches(v.expr, ctx), truthy(v.result));
    }
  });
}

test('matches: null, undefined and "" are true', () => {
  assert.equal(matches(null, {}), true);
  assert.equal(matches(undefined, {}), true);
  assert.equal(matches('', {}), true);
});

test('matches: non-string is false', () => {
  captureWarn(() => assert.equal(matches(true, {}), false));
});

test('matches never throws, even for unloggable values', () => {
  const circular = {};
  circular.self = circular;
  captureWarn(() => {
    assert.equal(matches(circular, {}), false);
    assert.equal(matches(10n, {}), false);
    assert.equal(matches(Object.create(null), {}), false);
    assert.equal(matches(() => 1, {}), false);
  });
});

test('regex is compiled at parse time', () => {
  const node = parse("s =~ '(?i)^HE'");
  assert.ok(node instanceof ExprNode);
  assert.ok(node.c.a instanceof RegExp);
  assert.equal(node.c.a.flags, 'i');
});

test('matches: logs once per expression', () => {
  const warns = captureWarn(() => {
    for (let i = 0; i < 3; i++) assert.equal(matches('bad ==', {}), false);
    matches('also bad ==', {});
  });
  assert.equal(warns.length, 2);
});

test('matches: regex error logged once', () => {
  const warns = captureWarn(() => {
    for (let i = 0; i < 3; i++) assert.equal(matches("s =~ '(+'", { s: 'x' }), false);
  });
  assert.equal(warns.length, 1);
});

test('parse error has position', () => {
  try {
    parse('a == @');
    assert.fail('no error');
  } catch (e) {
    assert.ok(e instanceof ExprError);
    assert.ok(e instanceof Error);
    assert.equal(e.pos, 5);
    assert.equal(typeof e.message, 'string');
  }
});

test('parse is cached', () => {
  assert.equal(parse('a.b == 1'), parse('a.b == 1'));
});

test('evaluate accepts a node', () => {
  const node = parse('n > 1');
  assert.equal(evaluate(node, { n: 2 }), true);
  assert.equal(evaluate(node, { n: 0 }), false);
});

test('evaluate with null/undefined ctx, undefined values are null', () => {
  assert.equal(evaluate('a.b', null), null);
  assert.equal(evaluate('a.b', undefined), null);
  assert.equal(evaluate('a', { a: undefined }), null);
  assert.equal(evaluate('a == null', { a: undefined }), true);
});

test('truthy', () => {
  for (const v of [null, undefined, false, 0, '', [], {}]) assert.equal(truthy(v), false, String(v));
  for (const v of [true, 1, -1, 0.1, '0', [0], { a: null }]) assert.equal(truthy(v), true, String(v));
});

test('no prototype leakage', () => {
  assert.equal(evaluate('o.__proto__', { o: {} }), null);
  assert.equal(evaluate("'__proto__' in o", { o: {} }), false);
  assert.equal(evaluate('o.hasOwnProperty', { o: {} }), null);
});
