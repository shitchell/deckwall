import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../../app/ui/js/api.js';

function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => { const id = next++; pending.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...pending].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

class FakeES {
  constructor(url) {
    this.url = url;
    this.closed = false;
    this.listeners = {};
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  close() { this.closed = true; }
  emit(type, data, id = '') {
    for (const fn of this.listeners[type] || []) fn({ data: JSON.stringify(data), lastEventId: id });
  }
}

function setup({ throwFirst = 0 } = {}) {
  const t = fakeTimers();
  const made = [];
  let throws = throwFirst;
  api.configure({
    base: 'http://srv',
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
    EventSource: (url) => {
      if (throws > 0) { throws--; throw new Error('boom'); }
      const es = new FakeES(url);
      made.push(es);
      return es;
    },
  });
  return { t, made };
}

test('delivers named events with parsed data and reconnects with the last id', () => {
  const { t, made } = setup();
  const got = [];
  const status = [];
  const h = api.live((type, data, id) => got.push([type, data, id]), { onStatus: (s) => status.push(s) });
  assert.equal(made[0].url, 'http://srv/api/live');
  made[0].onopen();
  made[0].emit('snapshot', { config: {} }, '7');
  made[0].emit('ping', {});
  assert.deepStrictEqual(got, [['snapshot', { config: {} }, '7']]);
  made[0].onerror();
  assert.equal(made[0].closed, true);
  t.advance(500);
  assert.equal(made[1].url, 'http://srv/api/live?last_event_id=7');
  assert.deepStrictEqual(status, ['open', 'down']);
  h.close();
});

test('watchdog: 40 s of silence reconnects; pings keep it alive', () => {
  const { t, made } = setup();
  const h = api.live(() => {});
  made[0].onopen();
  for (let i = 0; i < 5; i++) { t.advance(15000); made[0].emit('ping', {}); }
  assert.equal(made.length, 1);
  assert.equal(made[0].closed, false);
  t.advance(40000);
  assert.equal(made[0].closed, true);
  t.advance(10000);
  assert.equal(made.length, 2);
  h.close();
});

test('backoff doubles to a 10 s cap and resets only after 5 s of uptime', () => {
  const { t, made } = setup();
  const h = api.live(() => {});
  const gaps = [];
  for (let i = 0; i < 6; i++) {
    const n = made.length;
    made[n - 1].onerror();
    let waited = 0;
    while (made.length === n) { t.advance(100); waited += 100; }
    gaps.push(waited);
  }
  assert.deepStrictEqual(gaps, [500, 1000, 2000, 4000, 8000, 10000]);
  // Up for 1 s then dropped: no reset.
  made[made.length - 1].onopen();
  t.advance(1000);
  let n = made.length;
  made[n - 1].onerror();
  t.advance(9900);
  assert.equal(made.length, n);
  t.advance(100);
  assert.equal(made.length, n + 1);
  // Up for 5 s: reset.
  made[made.length - 1].onopen();
  t.advance(5000);
  n = made.length;
  made[n - 1].onerror();
  t.advance(500);
  assert.equal(made.length, n + 1);
  h.close();
});

test('a throwing EventSource constructor schedules a retry', () => {
  const { t, made } = setup({ throwFirst: 2 });
  const h = api.live(() => {});
  assert.equal(made.length, 0);
  t.advance(500);
  assert.equal(made.length, 0);
  t.advance(1000);
  assert.equal(made.length, 1);
  h.close();
});

test('close stops everything', () => {
  const { t, made } = setup();
  const h = api.live(() => {});
  h.close();
  assert.equal(made[0].closed, true);
  t.advance(120000);
  assert.equal(made.length, 1);
});
