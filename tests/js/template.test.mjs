import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, render_value, render_obj, nowInterval } from '../../app/ui/js/template.js';

// strftime vectors expect local time = UTC. Imports are hoisted, but template.js
// touches no Date at load, so this still runs before any Date use.
process.env.TZ = 'UTC';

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

test('strftime: local time follows TZ (non-UTC zone)', () => {
  process.env.TZ = 'Asia/Manila'; // +0800, no DST
  try {
    assert.equal(render("{{ t | strftime:'%H:%M %z' }}", { t: 1700000000 }), '06:13 +0800');
    assert.equal(render("{{ t | strftime_utc:'%H:%M %z' }}", { t: 1700000000 }), '22:13 +0000');
  } finally {
    process.env.TZ = 'UTC';
  }
});

test('nowInterval: 0 without now, 1000 with %S/%s, else 60000', () => {
  assert.equal(nowInterval('hello {{ data.x }}'), 0);
  assert.equal(nowInterval('{{ nowhere }}', null, 3), 0);
  assert.equal(nowInterval('{{ now }}'), 60000);
  assert.equal(nowInterval("{{ now | strftime:'%H:%M' }}"), 60000);
  assert.equal(nowInterval("{{ now | strftime:'%H:%M:%S' }}"), 1000);
  assert.equal(nowInterval("{{now|strftime:'%s'}}"), 1000);
  // %S in a tag that is not about now does not tick every second
  assert.equal(nowInterval("{{ now | strftime:'%H' }} {{ data.t | strftime:'%S' }}"), 60000);
  // several texts: the fastest wins
  assert.equal(nowInterval('x', "{{ now | strftime:'%M' }}", "{{ now | strftime:'%S' }}"), 1000);
});
