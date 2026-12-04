// One shared timer for cards whose templates render `now` (clocks, dates).
// Each registered card has an interval (1000 or 60000 ms, from card.nowTickOf) and
// is due when the wall clock crosses its next interval boundary. The timer is set
// for the earliest boundary, calls onTick(ids) with every card due at that moment,
// and is not running at all when no card is registered (or while inactive).

export function createTicker({
  onTick,
  now = () => Date.now(),
  setTimeout: setT = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearT = (id) => globalThis.clearTimeout(id),
} = {}) {
  const cards = new Map(); // id -> {interval, slot}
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
    if (due.length) onTick(due);
    arm();
  }

  return {
    /** Register a card's tick interval in ms; 0 (or falsy) unregisters it. */
    set(id, interval) {
      const prev = cards.get(id);
      if (!interval) {
        if (!prev) return;
        cards.delete(id);
      } else {
        const slot = Math.floor(now() / interval);
        if (prev && prev.interval === interval && prev.slot === slot) return;
        cards.set(id, { interval, slot });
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
