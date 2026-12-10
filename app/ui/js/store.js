// The single reactive UI store, plus the `when` context builder.
// createStore() takes injectable clock/timers so the pure parts are unit-tested in node.
import { parseDuration } from './views/util.js';
import { resolve_value } from './rules.js';
import { resolvePrefs } from './units.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const pad = (n) => String(n).padStart(2, '0');

/**
 * Structural sharing: returns `next`, but with every part that is deep-equal to the
 * matching part of `prev` replaced by prev's object, so `===` checks downstream
 * (card bodies, the claude payload) see "unchanged" for freshly-parsed equal JSON.
 */
export function reuse(prev, next) {
  if (prev === next) return prev;
  if (Array.isArray(prev) && Array.isArray(next)) {
    const out = next.map((v, i) => reuse(prev[i], v));
    return out.length === prev.length && out.every((v, i) => v === prev[i]) ? prev : out;
  }
  if (isObj(prev) && isObj(next)) {
    const out = {};
    let same = Object.keys(prev).length === Object.keys(next).length;
    for (const k of Object.keys(next)) {
      const v = own(prev, k) ? reuse(prev[k], next[k]) : next[k];
      Object.defineProperty(out, k, { value: v, writable: true, enumerable: true, configurable: true });
      if (!own(prev, k) || v !== prev[k]) same = false;
    }
    return same ? prev : out;
  }
  return next;
}

/** `for` option -> ms: a number (ms) or a duration string ("5s", "500ms", "2m"). */
function forMs(v) {
  if (v === undefined || v === null) return 0;
  if (typeof v !== 'number' && typeof v !== 'string') throw new TypeError(`bad 'for' duration: ${v}`);
  // A bare number is ms here (the store's own contract, §1.10); strings go through
  // the shared §1.6 duration parser.
  const ms = typeof v === 'number' ? (v >= 0 && Number.isFinite(v) ? v : NaN) : parseDuration(v, NaN);
  if (Number.isNaN(ms)) throw new TypeError(`bad 'for' duration: ${JSON.stringify(v)}`);
  return ms;
}

function splitPath(path) {
  return path ? String(path).split('.') : [];
}

// Paths never walk or write through the prototype chain.
const BAD_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
const unsafe = (parts) => parts.some((k) => BAD_SEGMENTS.has(k));

export function createStore({
  now = () => new Date(),
  setTimeout: setT = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearT = (id) => globalThis.clearTimeout(id),
} = {}) {
  const state = { config: {}, values: {}, screen: {}, nodes: {}, ui: {}, client: {} };
  const subs = new Set();
  const reverts = new Map(); // path -> {timer, had, prev}

  function get(path) {
    const parts = splitPath(path);
    if (unsafe(parts)) return undefined;
    let cur = state;
    for (const k of parts) {
      if (cur === null || typeof cur !== 'object' || !own(cur, k)) return undefined;
      cur = cur[k];
    }
    return cur;
  }

  function has(path) {
    const parts = splitPath(path);
    const parent = get(parts.slice(0, -1).join('.'));
    return isObj(parent) && own(parent, parts[parts.length - 1]);
  }

  function write(path, value, remove) {
    const parts = splitPath(path);
    if (!parts.length) throw new Error('store.set needs a path');
    if (unsafe(parts)) throw new Error(`store.set: forbidden path ${path}`);
    let cur = state;
    for (const k of parts.slice(0, -1)) {
      if (!isObj(cur[k])) cur[k] = {};
      cur = cur[k];
    }
    const last = parts[parts.length - 1];
    if (remove) delete cur[last];
    else cur[last] = value;
    for (const fn of [...subs]) fn(path, remove ? undefined : value);
  }

  function cancelRevert(path) {
    const pending = reverts.get(path);
    if (pending) {
      clearT(pending.timer);
      reverts.delete(path);
    }
    return pending;
  }

  /**
   * set(path, value, {for}): `for` (ms number or "5s"-style string) reverts to the value
   * before the timed set. Values deep-equal to the current ones keep their identity (reuse).
   * A changed screen.focus from the server drops the local ui.focus override.
   */
  function set(path, value, opts = {}) {
    if (unsafe(splitPath(path))) throw new Error(`store.set: forbidden path ${path}`);
    const ms = forMs(opts.for);
    const pending = cancelRevert(path);
    if (ms > 0) {
      // Chained timed sets revert to the original value, not the intermediate one.
      const had = pending ? pending.had : has(path);
      const prev = pending ? pending.prev : get(path);
      const timer = setT(() => {
        reverts.delete(path);
        write(path, prev, !had);
      }, ms);
      reverts.set(path, { timer, had, prev });
    }
    const screenPath = path === 'screen' || path.startsWith('screen.');
    const focusBefore = screenPath ? get('screen.focus') : undefined;
    write(path, reuse(get(path), value), false);
    if (screenPath && get('screen.focus') !== focusBefore && own(state.ui, 'focus')) {
      cancelRevert('ui.focus');
      write('ui.focus', undefined, true);
    }
  }

  function subscribe(fn) {
    subs.add(fn);
    return () => subs.delete(fn);
  }

  /** A local ui.focus key (even null = "nothing focused") wins over the server's screen.focus. */
  function focusedId() {
    if (own(state.ui, 'focus')) return state.ui.focus ?? null;
    return state.screen?.focus ?? null;
  }

  /** The `when` context. `extra` adds card-scoped keys (card, data, source, item). */
  function context(extra = {}) {
    const d = now();
    const c = state.client || {};
    const node = {};
    const paired = Array.isArray(state.nodes?.paired) ? state.nodes.paired : [];
    for (const n of paired) if (n && n.name != null) node[n.name] = { online: !!n.online };
    const focus = focusedId();
    const ctx = {
      now: d.getTime() / 1000, // epoch seconds (float), as server-side templates get
      orientation: c.orientation ?? 'landscape',
      screen: { ...(state.screen || {}), on: c.screen_on ?? true },
      battery: c.battery ?? null,
      charging: c.charging ?? null,
      online: c.online ?? true,
      time: {
        hour: d.getHours(),
        minute: d.getMinutes(),
        weekday: d.getDay() >= 1 && d.getDay() <= 5,
        dow: d.getDay(),
        date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      },
      dashboard: { id: null },
      ui: { ...state.ui, focused: focus != null },
      node,
      settings: resolvePrefs(null, state.config?.settings), // clock/units (units.js)
    };
    // Same fallback as rendering: the server's effective dashboard, else the settings rule.
    ctx.dashboard.id = state.screen?.dashboard ?? resolve_value(state.config?.settings?.dashboard, ctx, 'main');
    Object.assign(ctx, extra);
    if (isObj(extra.card)) {
      ctx.card = { ...extra.card };
      if (ctx.card.focused === undefined) ctx.card.focused = focus != null && ctx.card.id === focus;
    }
    return ctx;
  }

  /**
   * context() for a card: data = its source value, source = {id, state, error, at};
   * prefs = the card's clock/units (its options over the settings). Callers pass the
   * config card, so a focused overlay's options never change the prefs.
   */
  function cardContext(card, extra = {}) {
    const v = (card?.source != null && state.values?.[card.source]) || {};
    return context({
      prefs: resolvePrefs(card?.options, state.config?.settings),
      card: { id: card?.id ?? null, title: card?.title ?? null },
      data: v.value ?? null,
      source: { id: card?.source ?? null, state: v.state ?? null, error: v.error ?? null, at: v.at ?? null },
      ...extra,
    });
  }

  return { get, set, subscribe, context, cardContext, focusedId };
}

export const store = createStore();
export const { get, set, subscribe, context, cardContext, focusedId } = store;
