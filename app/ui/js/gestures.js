// Gestures: a pure recogniser (tap / longpress / swipe), screen zones, rule
// matching and dispatch (contract: v0 plan §1.10), plus the DOM binding.
//
// Dispatch order (bubbling, innermost first): a tap on a table `action` column's button
// runs that column's `do` (and nothing else); otherwise the touched row's rules (its
// view's ITEM_ON defaults, then the card's `items.on`), the target card's `on` rules, then settings.gestures; the first tier with a match wins,
// the last match within a tier. Only settings rules are `trusted`
// (allowed to run `js` actions).
import { matches } from './expr.js';
import { bindCircle } from './circle.js';
import { effectiveCard } from './focused.js';
import { viewFor } from './card.js';

export const TAP_SLOP_PX = 10;
export const SWIPE_MAX_MS = 600;
export const EDGE_PX = 24;
export const CORNER_PX = 64;

/**
 * createRecognizer({longPressMs, swipeMinPx, onGesture, setTimeout, clearTimeout})
 * Feed it down/move/up({id, x, y, t, primary?, target?}) and cancel(p?). It emits
 * {type: 'tap' | 'longpress' | 'swipe', dir?, x, y, target, duration, pointerId}, where x/y are
 * (circles come from circle.js: {type: 'circle', dir: 'cw'|'ccw', x, y = the centre, r})
 * the START point (zones and the target card are judged where the finger landed), and
 * cx/cy the pointer's latest position.
 * Longpress fires from a timer while the finger is still down, with `held: true` (the
 * action may take that pointer over, e.g. edit mode's long-press drag, which measures
 * its own slop from cx/cy: the finger may have drifted up to TAP_SLOP_PX during the
 * hold); nothing else is emitted for that pointer afterwards.
 */
export function createRecognizer({
  longPressMs = 600,
  swipeMinPx = 60,
  onGesture = () => {},
  setTimeout: setT = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearT = (id) => globalThis.clearTimeout(id),
} = {}) {
  let cur = null; // {id, x, y, cx, cy, t, target, moved, fired, timer}
  let blocked = false; // a second pointer arrived: ignore until all are up
  const active = new Set(); // ids of pointers that down() accepted and are still down

  function stopTimer() {
    if (cur && cur.timer != null) {
      clearT(cur.timer);
      cur.timer = null;
    }
  }

  function reset() {
    stopTimer();
    cur = null;
    blocked = false;
    active.clear();
  }

  function emit(type, extra = {}) {
    onGesture({ type, x: cur.x, y: cur.y, cx: cur.cx, cy: cur.cy, target: cur.target ?? null, pointerId: cur.id, ...extra });
  }

  function down(p) {
    // A new primary pointer, or a reused id, means earlier ups were lost (released
    // over an iframe, outside the window...): start clean instead of wedging.
    if (p.primary === true || active.has(p.id)) reset();
    active.add(p.id);
    if (active.size > 1) {
      // Multi-touch (pinch etc.) is never a gesture of ours.
      stopTimer();
      cur = null;
      blocked = true;
      return;
    }
    cur = { id: p.id, x: p.x, y: p.y, cx: p.x, cy: p.y, t: p.t, target: p.target, moved: false, fired: false, timer: null };
    const mine = cur;
    cur.timer = setT(() => {
      if (cur !== mine) return;
      cur.timer = null;
      if (!cur.moved) {
        cur.fired = true;
        emit('longpress', { duration: longPressMs, held: true });
      }
    }, longPressMs);
  }

  function move(p) {
    if (!cur || p.id !== cur.id) return;
    cur.cx = p.x;
    cur.cy = p.y;
    if (Math.hypot(p.x - cur.x, p.y - cur.y) >= TAP_SLOP_PX) {
      cur.moved = true;
      stopTimer();
    }
  }

  function up(p) {
    if (!active.has(p.id)) return; // only pointers down() accepted count
    active.delete(p.id);
    if (blocked) {
      if (active.size === 0) blocked = false;
      return;
    }
    if (!cur || p.id !== cur.id) return;
    move(p);
    stopTimer();
    const g = cur;
    const dt = p.t - g.t;
    const dx = p.x - g.x;
    const dy = p.y - g.y;
    if (!g.fired) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) >= swipeMinPx && dt < SWIPE_MAX_MS) {
        const dir = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
        emit('swipe', { dir, dx, dy, duration: dt });
      } else if (!g.moved) {
        emit(dt >= longPressMs ? 'longpress' : 'tap', { duration: dt });
      }
    }
    cur = null;
  }

  /** cancel(p) drops pointer p (pointercancel); cancel() drops everything. */
  function cancel(p) {
    if (!p) return reset();
    if (!active.has(p.id)) return;
    active.delete(p.id);
    if (cur && cur.id === p.id) {
      stopTimer();
      cur = null;
    }
    if (active.size === 0) blocked = false;
  }

  return { down, move, up, cancel };
}

/** Screen zones containing (x, y) in a w × h viewport (excluding `card` / `empty`). */
export function zonesAt(x, y, w, h) {
  const z = [];
  if (x < EDGE_PX) z.push('left-edge');
  if (x >= w - EDGE_PX) z.push('right-edge');
  if (y < EDGE_PX) z.push('top-edge');
  if (y >= h - EDGE_PX) z.push('bottom-edge');
  z.push(x < w / 3 ? 'left-third' : x < (2 * w) / 3 ? 'center-third' : 'right-third');
  const left = x < CORNER_PX;
  const right = x >= w - CORNER_PX;
  const top = y < CORNER_PX;
  const bottom = y >= h - CORNER_PX;
  if (top && left) z.push('tl');
  if (top && right) z.push('tr');
  if (bottom && left) z.push('bl');
  if (bottom && right) z.push('br');
  return z;
}

/**
 * Corners of the card under the finger: `card-tl`, `card-tr`, `card-bl`, `card-br`
 * (CORNER_PX, or half the card when it is smaller). `rect` is the card's
 * getBoundingClientRect(); lets a card make a corner chip tappable.
 */
export function cardZonesAt(x, y, rect) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return [];
  const cx = Math.min(CORNER_PX, rect.width / 2);
  const cy = Math.min(CORNER_PX, rect.height / 2);
  const dx = x - rect.left;
  const dy = y - rect.top;
  const v = dy < cy ? 't' : dy >= rect.height - cy ? 'b' : '';
  const h = dx < cx ? 'l' : dx >= rect.width - cx ? 'r' : '';
  return v && h ? [`card-${v}${h}`] : [];
}

/**
 * Two fingers down at `starts`, up at `ends` ([{x, y}, {x, y}]) after `ms`: a swipe when
 * both moved the same way at least `minPx` (by their average) within SWIPE_MAX_MS, and
 * their spread barely changed (not a pinch). -> {dir, dx, dy} or null.
 */
export function twoFingerSwipe(starts, ends, ms, minPx) {
  if (!(starts?.length === 2 && ends?.length === 2) || !(ms < SWIPE_MAX_MS)) return null;
  const d = [0, 1].map((i) => ({ x: ends[i].x - starts[i].x, y: ends[i].y - starts[i].y }));
  const dx = (d[0].x + d[1].x) / 2;
  const dy = (d[0].y + d[1].y) / 2;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < minPx) return null;
  const spread = (p) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  if (Math.abs(spread(ends) - spread(starts)) > Math.max(Math.abs(dx), Math.abs(dy)) * 0.6) return null;
  if (d[0].x * d[1].x + d[0].y * d[1].y <= 0) return null; // fingers went different ways
  const dir = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
  return { dir, dx: Math.round(dx), dy: Math.round(dy) };
}

/** A rule's `gesture` ("tap" or {type, dir?, zone?, fingers?}; fingers defaults to 1) against a recognised gesture {type, dir, zones}. */
export function gestureMatches(spec, g) {
  if (typeof spec === 'string') return spec === g.type;
  if (!spec || typeof spec !== 'object' || spec.type !== g.type) return false;
  if ((spec.fingers ?? 1) !== (g.fingers ?? 1)) return false;
  if (spec.dir != null && spec.dir !== g.dir) return false;
  if (spec.zone != null && !(g.zones || []).includes(spec.zone)) return false;
  return true;
}

function whenOk(when, ctx) {
  try {
    return matches(when, ctx);
  } catch (e) {
    console.warn(`gesture rule: bad when ${JSON.stringify(when)}: ${e.message}`);
    return false;
  }
}

/** The `do` of the last rule matching gesture `g` in `ctx`, or undefined. */
export function pickAction(rules, g, ctx) {
  let out;
  for (const r of Array.isArray(rules) ? rules : []) {
    if (r && typeof r === 'object' && gestureMatches(r.gesture, g) && whenOk(r.when, ctx)) out = r.do;
  }
  return out;
}

const EDGE_ZONES = new Set(['left-edge', 'right-edge', 'top-edge', 'bottom-edge']);
const isEdgeRule = (r) => !!r && isObj(r.gesture) && EDGE_ZONES.has(r.gesture.zone);
function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * -> {do, trusted} | null. Gestures bubble like DOM events, innermost first: the touched
 * row's rules (`itemRules`, the card's `items.on`), then the card's `on` rules, then
 * settings.gestures (trusted). The first tier with a match wins; within a tier the last
 * match wins.
 * Exception: a gesture that starts in an edge zone tries the global rules aimed at an
 * edge zone first, so the edge Back gesture works over any card (one whose own swipe
 * rules would otherwise win).
 */
export function dispatch(g, { itemRules, cardRules, globalRules, ctx }) {
  if ((g.zones || []).some((z) => EDGE_ZONES.has(z))) {
    const e = pickAction((Array.isArray(globalRules) ? globalRules : []).filter(isEdgeRule), g, ctx);
    if (e !== undefined) return { do: e, trusted: true };
  }
  const i = pickAction(itemRules, g, ctx);
  if (i !== undefined) return { do: i, trusted: false };
  const a = pickAction(cardRules, g, ctx);
  if (a !== undefined) return { do: a, trusted: false };
  const b = pickAction(globalRules, g, ctx);
  if (b !== undefined) return { do: b, trusted: true };
  return null;
}

/** A list element (`data-item=<index>`) -> the `item` context: the source value's element. */
export function itemFromElement(el, data) {
  if (!el) return null;
  const idx = Number.parseInt(el.getAttribute('data-item'), 10);
  if (!Number.isInteger(idx) || idx < 0) return null;
  if (!Array.isArray(data) && data && Array.isArray(data.items)) data = data.items; // {items, total}
  if (Array.isArray(data) && idx < data.length) {
    const v = data[idx];
    return v !== null && typeof v === 'object' ? v : { text: v, index: idx };
  }
  const out = { index: idx };
  const id = el.getAttribute('data-id');
  const url = el.getAttribute('data-url');
  if (id !== null) out.id = id;
  if (url !== null) out.url = url;
  return out;
}

/**
 * The value a touched row's `data-item` indexes into: the card's data, unless the row
 * sits inside an element with `data-scope` (a stack section, a counters `each` grid), a
 * dotted path from the card context such as `data.sources.1.items`. The nearest scope
 * inside the card wins; the walk stops at the card (`data-card`). Path segments must be
 * own properties (objects or arrays), so a scope never reaches a prototype.
 */
export function scopeData(el, data) {
  for (let n = el; n && typeof n.getAttribute === 'function'; n = n.parentNode) {
    const scope = n.getAttribute('data-scope');
    if (scope !== null) {
      let cur = { data };
      for (const seg of scope.split('.')) {
        if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
        cur = cur[seg];
      }
      return cur;
    }
    if (n.getAttribute('data-card') !== null) break;
  }
  return data;
}

/**
 * The card's own gesture rules and, when a row was touched, its row rules, from the
 * effective card (the `focused` overlay applies while the card is focused). A view's
 * default row rules (`viewRules`, its module's ITEM_ON) come before the card's
 * `items.on` in the row tier, so a card's own rule for the same gesture wins (last match).
 * -> {cardRules, itemRules}
 */
export function cardRulesFor(card, focused, hasItem, viewRules = []) {
  const c = effectiveCard(card, focused);
  const own = c?.items?.on || [];
  const defaults = Array.isArray(viewRules) ? viewRules : [];
  return { cardRules: c?.on || [], itemRules: hasItem ? [...defaults, ...own] : [] };
}

/**
 * A table `action` column (views/table.js): when `target` is inside an action button
 * (`data-col-action=<column index>`) that sits in `row`, -> that column's `do`, read
 * from the nearest ancestor holding the specs (`__colActions`, the table); else
 * undefined. Walks parentNode only, so it works for any view that renders the button.
 */
export function columnAction(target, row) {
  if (!row) return undefined;
  let idx = null;
  let n = target;
  for (; n && n !== row; n = n.parentNode) {
    if (typeof n.getAttribute !== 'function') return undefined;
    if (idx === null) idx = n.getAttribute('data-col-action');
  }
  if (n !== row || idx === null || !/^[0-9]+$/.test(idx)) return undefined; // outside the row
  for (let t = row; t; t = t.parentNode) {
    if (Array.isArray(t.__colActions)) {
      const spec = t.__colActions[Number(idx)];
      return spec === null ? undefined : spec;
    }
  }
  return undefined;
}

/**
 * Run a column's `do` for `row`: the row gets `pending` (dimmed) at once. On success it
 * stays so until new data re-renders the table (the item usually leaves it); on failure
 * (`run` has toasted it: failFast) the class goes. Never rejects. Column actions come
 * from a card, so they are never trusted (no `js`).
 */
export async function runColumnAction(row, action, ctx, run) {
  row.classList.add('pending');
  try {
    await run(action, ctx, { trusted: false, failFast: true });
  } catch {
    row.classList.remove('pending');
  }
}

// ---------------------------------------------------------------- DOM binding

/**
 * bindGestures({store, cardContext, run, openUrl, onCardTap}): Pointer Events on `document`.
 * Ignores pointers that start on chrome (`[data-chrome]`) or inside a <dialog>.
 * Links inside cards and the show overlay never navigate the kiosk page directly:
 * in a focused card they go through openUrl (the `open` action's checks), elsewhere
 * a tap is just a gesture.
 */
export function bindGestures({ store, cardContext, run, openUrl = () => {}, onCardTap = () => {}, pager = null }) {
  const settings = () => store.get('config.settings') || {};
  let rec = null;
  let recKey = '';

  function recognizer() {
    const s = settings();
    const key = `${s.longPressMs}|${s.swipeMinPx}`;
    if (!rec || key !== recKey) {
      recKey = key;
      rec = createRecognizer({
        longPressMs: Number(s.longPressMs) || 600,
        swipeMinPx: Number(s.swipeMinPx) || 60,
        onGesture: handle,
      });
    }
    return rec;
  }

  // The pointer whose long-press fired while it was still down, until it is lifted: the
  // action (edit mode) may have taken it over to drag, so that stroke is not also a
  // circle or part of a two-finger swipe.
  let heldPointer = null;

  function handle(g) {
    if (g.type === 'swipe' && circle.justCircled()) return; // that stroke was a circle
    if (g.type === 'longpress' && g.held) heldPointer = g.pointerId;
    const target = g.target;
    const cardEl = target && target.closest ? target.closest('.card[data-card]') : null;
    const cardId = cardEl ? cardEl.dataset.card : null;
    g.zones = [...zonesAt(g.x, g.y, window.innerWidth, window.innerHeight), cardId ? 'card' : 'empty'];
    if (cardEl) g.zones.push(...cardZonesAt(g.x, g.y, cardEl.getBoundingClientRect()));
    let ctx;
    let cardRules = [];
    let itemRules = [];
    let colDo;
    let row = null;
    if (cardId) {
      const base = cardContext(cardId);
      row = target.closest('[data-item]');
      // Inside a stack section (or a counters `each` grid) the row indexes that scope.
      const item = itemFromElement(row, row ? scopeData(row, base.data) : base.data);
      // The row's identity as the view rendered it (views/util.js itemKey): `expand` keys
      // on it, since an object row's data element doesn't carry its own index.
      const itemKey = item && row ? row.getAttribute('data-key') : null;
      ctx = cardContext(cardId, { item, itemKey });
      // The touched row's tier, then the card's, as the effective card has them.
      const cardCfg = store.get(`config.cards.${cardId}`);
      const viewRules = viewFor(effectiveCard(cardCfg, ctx.card?.focused)?.view)?.ITEM_ON || [];
      ({ cardRules, itemRules } = cardRulesFor(cardCfg, ctx.card?.focused, !!item, viewRules));
      if (g.type === 'tap') onCardTap(cardId, item);
      // A tap on a row's action button (only a tap: a long-press or swipe there is the row's).
      if (g.type === 'tap' && item) colDo = columnAction(target, row);
    } else {
      ctx = store.context({ item: null });
    }
    ctx.gesture = {
      type: g.type, dir: g.dir ?? null, zones: g.zones, fingers: g.fingers ?? 1,
      x: g.x, y: g.y, cx: g.cx ?? g.x, cy: g.cy ?? g.y, pointerId: g.pointerId ?? null, held: !!g.held,
    };
    if (colDo !== undefined) {
      runColumnAction(row, colDo, ctx, run);
      return;
    }
    const hit = dispatch(g, { itemRules, cardRules, globalRules: settings().gestures, ctx });
    if (hit) run(hit.do, ctx, { trusted: hit.trusted });
  }

  // Two-finger swipes: tracked from touch events like circles (the browser may pan or
  // cancel pointers); the pointer recogniser ignores multi-touch on purpose.
  let two = null; // {starts, t0, last, target}
  const pts2 = (e) => [...e.touches].slice(0, 2).map((t) => ({ x: t.clientX, y: t.clientY }));
  // With the pager on (settings.screen.dashboardPager), a horizontal two-finger drag
  // follows the fingers live (pager.js) instead of switching on release.
  const inChrome = (t) => !!(t && t.closest && t.closest('[data-chrome], dialog'));
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2 && heldPointer == null) {
      two = { starts: pts2(e), t0: e.timeStamp, last: pts2(e), target: e.target, paging: false, decided: false };
    } else if (e.touches.length > 1) two = null;
  }, { passive: true, capture: true });
  document.addEventListener('touchmove', (e) => {
    if (!two || e.touches.length !== 2) return;
    two.last = pts2(e);
    if (!pager || two.decided || inChrome(two.target)) return;
    if (!two.paging && !pager.enabled()) {
      two.decided = true;
      return;
    }
    const dx = (two.last[0].x - two.starts[0].x + two.last[1].x - two.starts[1].x) / 2;
    const dy = (two.last[0].y - two.starts[0].y + two.last[1].y - two.starts[1].y) / 2;
    const r = pager.move(dx, dy, e.timeStamp);
    if (r === 'next' || r === 'prev') two.paging = true;
    else if (r === 'none') two.decided = true; // vertical, or nowhere to go: leave it be
  }, { passive: true, capture: true });
  document.addEventListener('touchend', (e) => {
    if (two && two.paging) {
      // A lifted finger ends the page drag (snap, or spring back); no swipe rule runs.
      if (!e.touches.length || e.touches.length === 1) {
        two = null;
        pager.end();
      }
      return;
    }
    if (!two || e.touches.length) return; // wait for the last finger
    const s = twoFingerSwipe(two.starts, two.last, e.timeStamp - two.t0, Number(settings().swipeMinPx) || 60);
    const at = two.starts[0];
    const target = two.target;
    two = null;
    if (s && heldPointer == null && !(target && target.closest && target.closest('[data-chrome], dialog'))) {
      handle({ type: 'swipe', fingers: 2, dir: s.dir, x: at.x, y: at.y, target });
    }
  }, { passive: true, capture: true });
  document.addEventListener('touchcancel', () => {
    if (two && two.paging) pager.end();
    two = null;
  }, { passive: true, capture: true });

  // The circle gesture has its own tracker (see circle.js); it is on while any rule
  // (global or card) uses it.
  const usesCircle = (rules) =>
    Array.isArray(rules) && rules.some((r) => r && (r.gesture === 'circle' || r.gesture?.type === 'circle'));
  const circle = bindCircle({
    enabled: () =>
      usesCircle(settings().gestures) ||
      Object.values(store.get('config.cards') || {}).some((c) => usesCircle(c && c.on)),
    paused: () => heldPointer != null, // a long-press (maybe a card drag): no trail, no circle
    onCircle: (c) => {
      if (heldPointer != null) return; // a long-press (drag), not a circle
      const target = document.elementFromPoint(c.x, c.y) || c.target;
      if (target && target.closest && target.closest('[data-chrome], dialog')) return;
      handle({ type: 'circle', dir: c.dir, x: c.x, y: c.y, r: c.r, target });
    },
  });

  const ignored = (e) => {
    const t = e.target;
    return !t || !t.closest || !!t.closest('[data-chrome], dialog');
  };
  const pt = (e) => ({
    id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, primary: e.isPrimary, target: e.target,
  });

  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.isPrimary) heldPointer = null; // a new first finger: any earlier up was lost
    if (ignored(e)) return;
    recognizer().down(pt(e));
  });
  document.addEventListener('pointermove', (e) => rec && rec.move(pt(e)));
  const lifted = (e) => {
    if (e.pointerId === heldPointer) heldPointer = null;
  };
  document.addEventListener('pointerup', (e) => {
    if (rec) rec.up(pt(e));
    lifted(e);
  });
  document.addEventListener('pointercancel', (e) => {
    if (rec) rec.cancel(pt(e));
    lifted(e);
  });
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || !a.closest('#grid, .chrome-show')) return;
    e.preventDefault();
    if (a.closest('.card.focused')) openUrl(a.getAttribute('href'));
  }, true);
  // A kiosk has no use for the browser's long-press context menu.
  document.addEventListener('contextmenu', (e) => e.preventDefault());
}
