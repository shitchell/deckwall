// overflow.js: a scroller with more content below its bottom edge gets `fade-bottom`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchOverflow, refreshOverflow, unwatchOverflow } from '../../app/ui/js/overflow.js';

// A scroller: its scroll geometry is plain fields; listeners and classes are recorded.
function fakeScroller({ scrollHeight = 300, clientHeight = 100, scrollTop = 0, children = [] } = {}) {
  const classes = new Set();
  const listeners = new Map();
  return {
    scrollHeight,
    clientHeight,
    scrollTop,
    children,
    classes,
    listeners,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    addEventListener(type, fn, opts) {
      listeners.set(type, { fn, opts });
    },
    removeEventListener(type, fn) {
      if (listeners.get(type)?.fn === fn) listeners.delete(type);
    },
    scroll() {
      listeners.get('scroll')?.fn();
    },
  };
}

// A ResizeObserver stand-in that records what it watches and can fire its callback.
function fakeRO() {
  const all = [];
  class RO {
    constructor(cb) {
      this.cb = cb;
      this.targets = new Set();
      this.disconnects = 0;
      all.push(this);
    }
    observe(t) {
      this.targets.add(t);
    }
    disconnect() {
      this.targets.clear();
      this.disconnects += 1;
    }
    fire() {
      this.cb([...this.targets].map((target) => ({ target })));
    }
  }
  return { RO, all };
}

// requestAnimationFrame stand-in: callbacks queue until flush().
function fakeRaf() {
  const q = [];
  const raf = (fn) => q.push(fn);
  raf.queue = q;
  raf.flush = () => q.splice(0).forEach((fn) => fn());
  return raf;
}

const env = () => {
  const { RO, all } = fakeRO();
  const raf = fakeRaf();
  // what the browser does after observe(): one notification per target, then frames
  const settle = () => {
    all.forEach((ro) => ro.fire());
    raf.flush();
  };
  return { RO, all, raf, settle };
};

test('overflowing content: fade-bottom on after the observer\'s first report', () => {
  const el = fakeScroller({ scrollHeight: 300, clientHeight: 100 });
  const e = env();
  watchOverflow(el, e);
  assert.ok(!el.classes.has('fade-bottom'), 'no synchronous layout read');
  e.settle();
  assert.ok(el.classes.has('fade-bottom'));
});

test('content that fits: no fade', () => {
  const el = fakeScroller({ scrollHeight: 100, clientHeight: 100 });
  const e = env();
  watchOverflow(el, e);
  e.settle();
  assert.ok(!el.classes.has('fade-bottom'));
});

test('scrolled to the end (within 1px): no fade; scrolling back up brings it back', () => {
  const el = fakeScroller({ scrollHeight: 300, clientHeight: 100 });
  const e = env();
  watchOverflow(el, e);
  e.settle();
  assert.ok(el.classes.has('fade-bottom'));
  el.scrollTop = 199.5; // fractional scroll positions at the end
  el.scroll();
  assert.ok(el.classes.has('fade-bottom'), 'not re-checked until the frame');
  e.raf.flush();
  assert.ok(!el.classes.has('fade-bottom'));
  el.scrollTop = 50;
  el.scroll();
  e.raf.flush();
  assert.ok(el.classes.has('fade-bottom'));
});

test('scroll: a passive listener, at most one check per animation frame', () => {
  const el = fakeScroller();
  const e = env();
  watchOverflow(el, e);
  assert.deepEqual(el.listeners.get('scroll').opts, { passive: true });
  el.scroll();
  el.scroll();
  el.scroll();
  assert.equal(e.raf.queue.length, 1);
  e.raf.flush();
  el.scroll();
  assert.equal(e.raf.queue.length, 1, 'a new frame is requested after the last one ran');
});

test('resize of the scroller or a child re-checks', () => {
  const child = {};
  const el = fakeScroller({ scrollHeight: 100, clientHeight: 100, children: [child] });
  const e = env();
  watchOverflow(el, e);
  e.settle();
  const ro = e.all[0];
  assert.ok(ro.targets.has(el) && ro.targets.has(child));
  assert.ok(!el.classes.has('fade-bottom'));
  el.scrollHeight = 250; // a child grew
  ro.fire();
  assert.ok(el.classes.has('fade-bottom'));
});

test('refreshOverflow: re-observes the current children (old ones dropped) and re-checks next frame', () => {
  const old = {};
  const el = fakeScroller({ scrollHeight: 100, clientHeight: 100, children: [old] });
  const e = env();
  watchOverflow(el, e);
  const ro = e.all[0];
  const fresh = {};
  el.children = [fresh];
  el.scrollHeight = 400; // rows added by the render
  refreshOverflow(el);
  assert.ok(ro.targets.has(el) && ro.targets.has(fresh) && !ro.targets.has(old));
  e.raf.flush();
  assert.ok(el.classes.has('fade-bottom'));
});

test('refreshOverflow / unwatchOverflow on an unwatched element do nothing', () => {
  const el = fakeScroller();
  refreshOverflow(el);
  unwatchOverflow(el);
  refreshOverflow(null);
  unwatchOverflow(undefined);
  assert.ok(!el.classes.has('fade-bottom'));
});

test('watchOverflow twice returns the same watcher (one listener, one observer)', () => {
  const el = fakeScroller();
  const e = env();
  const a = watchOverflow(el, e);
  const b = watchOverflow(el, e);
  assert.equal(a, b);
  assert.equal(e.all.length, 1);
});

test('cleanup: removes the listener, disconnects the observer, drops the class and pending frames', () => {
  const el = fakeScroller();
  const e = env();
  const w = watchOverflow(el, e);
  e.settle();
  assert.ok(el.classes.has('fade-bottom'));
  el.scroll(); // a frame is pending
  unwatchOverflow(el);
  assert.ok(!el.listeners.has('scroll'));
  assert.equal(e.all[0].disconnects >= 1 && e.all[0].targets.size, 0);
  assert.ok(!el.classes.has('fade-bottom'));
  assert.equal(el.__dwOverflow, undefined);
  el.scrollTop = 0;
  e.raf.flush(); // the pending frame must not re-add the class
  assert.ok(!el.classes.has('fade-bottom'));
  w.destroy(); // idempotent
});

test('no ResizeObserver but rAF: the first check is next frame', () => {
  const el = fakeScroller();
  const raf = fakeRaf();
  watchOverflow(el, { RO: undefined, raf });
  raf.flush();
  assert.ok(el.classes.has('fade-bottom'));
});

test('no ResizeObserver or rAF (old engines, node): still checks, synchronously', () => {
  const el = fakeScroller();
  watchOverflow(el, { RO: undefined, raf: undefined });
  assert.ok(el.classes.has('fade-bottom'));
  el.scrollTop = 200;
  el.scroll();
  assert.ok(!el.classes.has('fade-bottom'));
  unwatchOverflow(el);
});

test('unmeasurable geometry (no layout): no fade', () => {
  const el = fakeScroller();
  el.clientHeight = undefined;
  const e = env();
  watchOverflow(el, e);
  e.settle();
  assert.ok(!el.classes.has('fade-bottom'));
});
