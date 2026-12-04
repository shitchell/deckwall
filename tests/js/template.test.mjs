import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, render_value, render_obj } from '../../app/ui/js/template.js';

const vectors = JSON.parse(
  readFileSync(new URL('../../spec/template-vectors.json', import.meta.url), 'utf8'),
);
const fns = { render, render_value, render_obj };

test('at least 40 vectors', () => {
  assert.ok(vectors.length >= 40);
});

for (const v of vectors) {
  if (v.py_only) continue;
  test(v.name, () => {
    // The JS side never resolves secrets, so vectors with a resolver must
    // already expect "" for every secret (or be marked py_only).
    assert.deepEqual(fns[v.fn](v.tpl, v.ctx), v.result);
  });
}

// py_only vectors resolve secrets, which JS never does. Run them anyway: the
// output must leak no secret value and must equal the vector's
// result_without_secrets (the same expectation Python checks with no resolver).
for (const v of vectors) {
  if (!v.py_only) continue;
  test(`${v.name} (JS, secrets unresolved)`, () => {
    const out = fns[v.fn](v.tpl, v.ctx, v.secrets);
    const flat = JSON.stringify(out);
    for (const secret of Object.values(v.secrets)) {
      assert.ok(!flat.includes(secret), `leaked a secret value in ${flat}`);
    }
    assert.ok('result_without_secrets' in v, 'py_only vector needs result_without_secrets');
    assert.deepEqual(out, v.result_without_secrets);
  });
}
