// One shared timer for cards whose templates render `now` (clocks, dates).
// Each registered card has an interval (1000 or 60000 ms, from card.nowTickOf) and
// is due when the wall clock crosses its next interval boundary. The timer is set
// for the earliest boundary, calls onTick(ids) with every card due at that moment,
// and is not running at all when no card is registered (or while inactive).
//
// onTick may return an array of the ids whose render failed; if it throws, every due
// id counts as failed (and the error propagates after the timer is re-armed). A card
// that fails MAX_FAILURES ticks in a row is unregistered with one console.warn, and
// set(id, n) is ignored for it until set(id, 0) (card hidden or removed).

const MAX_FAILURES = 5;

export function createTicker({
  onTick,
  now = () => Date.now(),
  setTimeout: setT = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearT = (id) => globalThis.clearTimeout(id),
} = {}) {
  const cards = new Map(); // id -> {interval, slot, failures}
  const disabled = new Set(); // ids unregistered for failing; cleared by set(id, 0)
  let timer = null;
  let active = true;

  function arm() {
    if (timer !== null) clearT(timer);
    timer = null;
    if (!active || !cards.size) return;
    let at = Infinity;
    for (const c of cards.values()) at = Math.min(at, (c.slot + 1) * c.interval);
    // A few ms late, so the boundary has certainly passed when it fires.
    timer = setT(fire, Math.max(0, at - now()) + 5);
  }

  function fire() {
    timer = null;
    const t = now();
    const due = [];
    for (const [id, c] of cards) {
      const slot = Math.floor(t / c.interval);
      if (slot !== c.slot) {
        c.slot = slot;
        due.push(id);
      }
    }
    if (!due.length) return arm(); // fired early: nothing crossed a boundary yet
    let failed = due; // stays so if onTick throws
    try {
      const r = onTick(due);
      failed = Array.isArray(r) ? r : [];
    } finally {
      record(due, failed);
      arm();
    }
  }

  function record(due, failed) {
    const bad = new Set(failed);
    for (const id of due) {
      const c = cards.get(id);
      if (!c) continue;
      c.failures = bad.has(id) ? c.failures + 1 : 0;
      if (c.failures >= MAX_FAILURES) {
        cards.delete(id);
        disabled.add(id);
        console.warn(`ticker: card ${id} failed ${MAX_FAILURES} ticks in a row; it no longer ticks`);
      }
    }
  }

  return {
    /** Register a card's tick interval in ms; 0 (or falsy) unregisters it. */
    set(id, interval) {
      const prev = cards.get(id);
      if (!interval) {
        disabled.delete(id);
        if (!prev) return;
        cards.delete(id);
      } else {
        if (disabled.has(id)) return;
        const slot = Math.floor(now() / interval);
        if (prev && prev.interval === interval && prev.slot === slot) return;
        cards.set(id, { interval, slot, failures: prev ? prev.failures : 0 });
      }
      arm();
    },
    /** Pause (page hidden) or resume the timer; registrations are kept. */
    setActive(on) {
      active = !!on;
      arm();
    },
  };
}
