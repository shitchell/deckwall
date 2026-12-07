// The overflow fade: a scroller with more content below its bottom edge gets the class
// `fade-bottom` (base.css masks its bottom --fade-size), until it is scrolled to the end.
//
// Chromium 106 has no scroll-driven animations and `:has()` is off-limits in critical
// paths, so the state is worked out here. A check reads scrollHeight/clientHeight/
// scrollTop and only writes the class when it changes. It runs:
//   - when the scroller or one of its direct children is resized (ResizeObserver; the
//     children cover rows added to a list or table whose scroller keeps its size);
//   - on scroll (passive), at most once per animation frame;
//   - after each render, via refreshOverflow(), which re-observes the current children
//     (dropping removed ones, so detached nodes aren't kept alive) and checks next frame.
// Without ResizeObserver or requestAnimationFrame it still checks, synchronously.

const CLASS = 'fade-bottom';

function defaultRaf() {
  return typeof globalThis.requestAnimationFrame === 'function' ? (fn) => globalThis.requestAnimationFrame(fn) : undefined;
}

/** Whether `el` has more than 1px of content below its visible bottom edge. */
export function hasMoreBelow(el) {
  const more = el.scrollHeight - el.clientHeight - el.scrollTop;
  return more > 1; // NaN (no layout) is false
}

/**
 * Watch one scroller. Idempotent: a second call returns the same watcher.
 * env (for tests): {RO, raf} = a ResizeObserver class and a requestAnimationFrame.
 * -> {check, refresh, destroy}; also stored on el.__dwOverflow.
 */
export function watchOverflow(el, env = {}) {
  if (el.__dwOverflow) return el.__dwOverflow;
  const RO = 'RO' in env ? env.RO : globalThis.ResizeObserver;
  const raf = 'raf' in env ? env.raf : defaultRaf();
  let pending = false;
  let alive = true;

  const check = () => {
    if (!alive) return;
    const on = hasMoreBelow(el);
    if (on !== el.classList.contains(CLASS)) el.classList.toggle(CLASS, on);
  };
  const schedule = () => {
    if (typeof raf !== 'function') return check();
    if (pending) return;
    pending = true;
    raf(() => {
      pending = false;
      check();
    });
  };
  const ro = typeof RO === 'function' ? new RO(check) : null;
  const observe = () => {
    if (!ro) return;
    ro.disconnect();
    ro.observe(el);
    for (const c of el.children || []) ro.observe(c);
  };
  el.addEventListener?.('scroll', schedule, { passive: true });
  observe();

  const w = {
    check,
    refresh() {
      if (!alive) return;
      observe();
      schedule();
    },
    destroy() {
      if (!alive) return;
      alive = false;
      el.removeEventListener?.('scroll', schedule);
      ro?.disconnect();
      if (el.classList.contains(CLASS)) el.classList.remove(CLASS);
      if (el.__dwOverflow === w) el.__dwOverflow = undefined;
    },
  };
  el.__dwOverflow = w;
  // A ResizeObserver reports every target once after observe(): that is the first check
  // (after layout, so no forced reflow here). Without one, check next frame.
  if (!ro) schedule();
  return w;
}

/** Re-check after a render (re-observes the scroller's current children). */
export function refreshOverflow(el) {
  el?.__dwOverflow?.refresh();
}

/** Stop watching: listener and observer removed, class dropped. */
export function unwatchOverflow(el) {
  el?.__dwOverflow?.destroy();
}
