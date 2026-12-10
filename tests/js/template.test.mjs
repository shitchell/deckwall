import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, render_value, render_obj, nowInterval, check, FILTERS } from '../../app/ui/js/template.js';
import { setSystem } from '../../app/ui/js/units.js';

// strftime vectors expect local time = UTC. Imports are hoisted, but template.js
// touches no Date at load, so this still runs before any Date use.
process.env.TZ = 'UTC';

const vectors = JSON.parse(
  readFileSync(new URL('../../spec/template-vectors.json', import.meta.url), 'utf8'),
);
const fns = { render, render_value, render_obj, check };

test('at least 40 vectors', () => {
  assert.ok(vectors.length >= 40);
});

for (const v of vectors) {
  if (v.py_only) continue;
  test(v.name, () => {
    setSystem(null); // a value leaked by another test must not change results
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

// Runs `fn` with the process-local zone set to `zone` (Node re-reads TZ on change).
function inZone(zone, fn) {
  process.env.TZ = zone;
  try {
    fn();
  } finally {
    process.env.TZ = 'UTC';
  }
}

test('naive local ISO: built in its own year, so DST of other years does not leak in', () => {
  inZone('America/New_York', () => {
    const utc = (t) => render("{{ t | strftime_utc:'%Y-%m-%d %H:%M' }}", { t });
    // 2000-04-02 was a DST start date; 2024-04-02 is plain EDT (-4).
    assert.equal(utc('2024-04-02T02:30'), '2024-04-02 06:30');
    assert.equal(utc('2024-01-15T12:00'), '2024-01-15 17:00');
    // a real gap time takes the offset before the gap (as Python does)
    assert.equal(utc('2024-03-10T02:30'), '2024-03-10 07:30');
    // years < 100 are still that year, not 19xx
    assert.equal(render("{{ t | strftime:'%Y-%m-%d %H:%M' }}", { t: '0050-06-01T10:00' }), '0050-06-01 10:00');
  });
});

test('local %Z: "UTC" at +0, else GMT+h[:mm] (the same rule as Python)', () => {
  const cases = {
    UTC: 'UTC +0000',
    'Asia/Manila': 'GMT+8 +0800',
    'America/New_York': 'GMT-5 -0500',
    'Asia/Kolkata': 'GMT+5:30 +0530',
    'America/St_Johns': 'GMT-3:30 -0330',
  };
  for (const [zone, want] of Object.entries(cases)) {
    inZone(zone, () => assert.equal(render("{{ t | strftime:'%Z %z' }}", { t: 1700000000 }), want, zone));
  }
});

test('local strftime: the zone changing at runtime is picked up', () => {
  const tpl = "{{ t | strftime:'%H:%M %Z' }}";
  inZone('Asia/Manila', () => assert.equal(render(tpl, { t: 1700000000 }), '06:13 GMT+8'));
  inZone('America/New_York', () => assert.equal(render(tpl, { t: 1700000000 }), '17:13 GMT-5'));
});

test('local strftime without %Z does not touch Intl', () => {
  const saved = Intl.DateTimeFormat;
  let calls = 0;
  Intl.DateTimeFormat = function (...a) {
    calls++;
    return new saved(...a);
  };
  try {
    render("{{ t | strftime:'%H:%M' }}", { t: 1700000000 });
    render("{{ t | strftime:'%Z' }}", { t: 1700000000 });
  } finally {
    Intl.DateTimeFormat = saved;
  }
  assert.equal(calls, 0);
});

test('nowInterval: time:seconds ticks every second, time every minute', () => {
  assert.equal(nowInterval('{{ now | time:seconds }}'), 1000);
  assert.equal(nowInterval("{{ now | time:'F,seconds' }}"), 1000);
  assert.equal(nowInterval('{{ now | time }}'), 60000);
  assert.equal(nowInterval('{{ now | time:short }}'), 60000);
});

test('filters receive the context', () => {
  const seen = [];
  FILTERS._spy = (v, arg, ctx) => { seen.push(ctx); return v; };
  try {
    const ctx = { x: 1, prefs: { clock: '12h', units: 'metric' } };
    render('{{ x | _spy }}', ctx);
    assert.deepEqual(seen, [ctx]);
  } finally {
    delete FILTERS._spy;
  }
});

test('units filters follow the system prefs without settings', () => {
  setSystem({ clock: '12h', units: 'imperial' });
  try {
    assert.equal(render('{{ t | time }}', { t: 1700000000 }), '10:13 PM');
    assert.equal(render('{{ x | temp }}', { x: 11.1 }), '52°');
    assert.equal(render('{{ t | strftime }}', { t: 1700000000 }), '2023-11-14 10:13 PM');
  } finally {
    setSystem(null);
  }
});
