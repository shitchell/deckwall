// The update-cue manager (plan 2026-12-06-claude-status-and-cues, Task C6): keeps a value
// baseline per card with `cues`, diffs each new source value against it (cues/diff.js),
// evaluates the card's rules (cues/rules.js), then asks the player for the sound, shows the
// toasts and puts the highlight classes on the card's rows (the class contract is in
// base.css "update cues"). Off-screen cards' highlights are held until they show.
//
// Everything outside comes in through createCues(): the store, the player, the clock,
// timers, the frame scheduler and the grid element, so it runs in node with fakedom.
import { diffValue, deepEqual } from './diff.js';
import { evaluateCues } from './rules.js';
import { resolve_value } from '../rules.js';
import { truthy } from '../expr.js';
import { parseDuration, isObj } from '../views/util.js';

const DEFAULT_VOLUME = 0.6;
const DEFAULT_COOLDOWN_MS = 5000;
const DEFAULT_HOLD_MAX_MS = 3600000;
const BADGE = 'cue-badge';
const FADING = 'cue-fading';
const CARD_KEY = ''; // a row-less change's key (diffValue): the whole card

const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

/**
 * createCues({store, player, now, setTimeout, requestFrame, root, toast, visibleCardIds,
 *             pageVisible})
 * -> {onValue(sourceId, prevEntry, nextEntry), onSnapshot(), onCardConfig(cardId),
 *     onRendered(), clearBadges(cardId)}
 *
 * - root: the grid; cards are its children with data-card (never the pager's #peek).
 * - visibleCardIds(): ids of the cards currently rendered and visible.
 * - pageVisible(): false while the screen is off or the page hidden; then every card counts
 *   as off-screen (highlights are held), and the next render after it shows flushes them.
 * - requestFrame: requestAnimationFrame (the fade starts two frames after a class lands,
 *   so a style flush always sits between them, wherever the call came from).
 * Every entry point catches its own errors (logged once): a cue bug never breaks live
 * updates or rendering.
 */
export function createCues({
  store,
  player,
  now = () => Date.now(),
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  requestFrame = (fn) =>
    (globalThis.requestAnimationFrame ? globalThis.requestAnimationFrame(fn) : setTimer(fn, 16)),
  root,
  toast = () => {},
  visibleCardIds = () => [],
  pageVisible = () => true,
}) {
  // card id -> {cardRef, value}: the diff baseline. value undefined = seeded by the
  // snapshot: diff against the store's previous value. A card with no baseline, or whose
  // config object isn't cardRef, records its next value silently.
  const last = new Map();
  const held = new Map(); // card id -> {result, at}: off-screen highlights, merged
  const active = new Map(); // card id -> Map(row key -> entry): highlights still running
  let cueCards = { cards: null, bySource: new Map(), byId: new Map() };

  function settings() {
    const s = store.get('config.settings.cues');
    return isObj(s) ? s : {};
  }

  // Cards with cues, by source (and by id); rebuilt only when config.cards changes
  // identity, and then state for cards that are gone or lost their cues is dropped.
  function sync() {
    const cards = store.get('config.cards');
    if (cueCards.cards === cards) return;
    const bySource = new Map();
    const byId = new Map();
    for (const card of Object.values(isObj(cards) ? cards : {})) {
      if (!isObj(card) || !isObj(card.cues) || typeof card.source !== 'string') continue;
      if (!bySource.has(card.source)) bySource.set(card.source, []);
      bySource.get(card.source).push(card);
      byId.set(card.id, card);
    }
    cueCards = { cards, bySource, byId };
    for (const id of [...last.keys()]) if (!byId.has(id)) last.delete(id);
    for (const id of [...held.keys()]) if (!byId.has(id)) held.delete(id);
    for (const [id, entries] of [...active]) {
      if (byId.has(id)) continue;
      active.delete(id);
      for (const entry of entries.values()) for (const t of entry.targets) unmark(id, t.el, t.cls);
    }
  }

  function cardsFor(sourceId) {
    sync();
    return cueCards.bySource.get(sourceId) || [];
  }

  const visibleIds = () => (pageVisible() ? visibleCardIds() : []);

  // ------------------------------------------------------------------ DOM targets

  // The card element in root (its direct children). dataset first: fakedom doesn't reflect
  // it to the attribute, the browser does.
  function findCard(cardId) {
    if (!root) return null;
    for (const el of root.children) {
      const id = el.dataset?.card ?? el.getAttribute?.('data-card');
      if (id === cardId) return el;
    }
    return null;
  }

  // Attribute matches by comparison, not a selector: any key works, no CSS.escape needed.
  const byAttr = (el, attr, value) =>
    [...el.querySelectorAll(`[${attr}]`)].filter((e) => e.getAttribute(attr) === value);

  // [{el, cls}] for one highlight: key '' is the whole card; `pulse` rings the card and
  // washes the rows; `field` marks the changed cells, else the row.
  function targetsFor(cardEl, key, { style, fields }) {
    const cls = `cue-${style}`;
    if (key === CARD_KEY) return [{ el: cardEl, cls }];
    // An expanded table detail row shares its row's key: it takes the wash (so the whole
    // expanded area tints) but not a second badge dot.
    const rows = byAttr(cardEl, 'data-key', key)
      .filter((r) => style !== 'badge' || !r.classList.contains('row-detail'));
    if (!rows.length) return [];
    const out = [];
    if (style === 'pulse') out.push({ el: cardEl, cls });
    for (const row of rows) {
      const cells = style === 'field'
        ? (fields || []).flatMap((f) => byAttr(row, 'data-col', String(f)))
        : [];
      if (cells.length) for (const el of cells) out.push({ el, cls });
      else out.push({ el: row, cls });
    }
    return out;
  }

  // Put one class on: the wash shows at once, and fades over `ms` from two frames later.
  // restart: the element already showing this cue starts over (the reflow restarts a ring).
  function mark(el, cls, ms, restart) {
    if (restart && (el.classList.contains(cls) || el.classList.contains(FADING))) {
      el.classList.remove(cls, FADING);
      void el.offsetWidth;
    } else {
      el.classList.remove(FADING);
    }
    el.style.setProperty('--cue-fade', `${Math.max(0, Math.round(ms))}ms`);
    el.classList.add(cls);
    // A later mark on this element supersedes this one's pending fade.
    const gen = (el.__cueGen || 0) + 1;
    el.__cueGen = gen;
    if (cls === BADGE) return;
    requestFrame(() => requestFrame(() => {
      if (el.__cueGen === gen && el.classList.contains(cls)) el.classList.add(FADING);
    }));
  }

  // Take one class off, unless another running entry of this card still wants it there.
  function unmark(cardId, el, cls) {
    const entries = active.get(cardId);
    if (entries) {
      for (const e of entries.values()) if (e.targets.some((t) => t.el === el && t.cls === cls)) return;
    }
    el.classList.remove(cls);
    const names = typeof el.className === 'string' ? el.className.split(' ') : [];
    if (!names.some((c) => c.startsWith('cue-') && c !== FADING)) {
      el.classList.remove(FADING);
      el.style.removeProperty?.('--cue-fade');
    }
  }

  // Show an entry on the card's current elements. fresh: a new cue (restart what's there);
  // otherwise a re-apply after a render, which leaves elements that kept their class alone.
  function place(cardId, key, entry, fresh) {
    const cardEl = findCard(cardId);
    if (!cardEl) return;
    const ms = entry.until - now();
    if (ms <= 0) return;
    const wanted = targetsFor(cardEl, key, entry);
    for (const t of wanted) {
      const kept = !fresh && t.el.classList.contains(t.cls)
        && entry.targets.some((o) => o.el === t.el && o.cls === t.cls);
      if (!kept) mark(t.el, t.cls, ms, fresh);
    }
    if (wanted.length) entry.targets = wanted;
  }

  function expire(cardId, key, entry) {
    const entries = active.get(cardId);
    if (!entries || entries.get(key) !== entry) return; // replaced or cleared meanwhile
    entries.delete(key);
    if (!entries.size) active.delete(cardId);
    for (const t of entry.targets) unmark(cardId, t.el, t.cls);
  }

  function start(cardId, key, { style, ms, fields }) {
    if (!(ms > 0)) return;
    if (!active.has(cardId)) active.set(cardId, new Map());
    const entries = active.get(cardId);
    const old = entries.get(key);
    const entry = { style, fields: fields || [], until: now() + ms, targets: [] };
    entries.set(key, entry);
    place(cardId, key, entry, true);
    if (old) {
      for (const t of old.targets) unmark(cardId, t.el, t.cls);
    }
    setTimer(() => guard(() => expire(cardId, key, entry)), ms);
  }

  function apply(cardId, result) {
    if (result.card) start(cardId, CARD_KEY, result.card);
    for (const [key, hl] of result.rows) start(cardId, key, hl);
  }

  // ------------------------------------------------------------------ entry points

  function onValue(sourceId, prevEntry, nextEntry) {
    const cards = cardsFor(sourceId);
    if (!cards.length || !own(nextEntry, 'value') || nextEntry.value === undefined) return;
    const next = nextEntry.value;
    let enabled = null; // resolved once, only when some card has a change
    const stored = own(prevEntry, 'value') ? prevEntry.value : undefined;
    for (const card of cards) {
      const base = last.get(card.id);
      let prev;
      if (base && base.cardRef === card) prev = base.value === undefined ? stored : base.value;
      last.set(card.id, { cardRef: card, value: next });
      // No baseline, a changed card config, or a source's first value: record only.
      if (prev === undefined || prev === next || deepEqual(prev, next)) continue;
      const changes = diffValue(prev, next, { watch: card.cues.watch });
      if (!changes.length) continue;
      if (enabled === null) {
        enabled = truthy(resolve_value(settings().enabled, store.context(), true));
      }
      if (enabled) fire(card, changes);
    }
  }

  function fire(card, changes) {
    const result = evaluateCues(card.cues, changes, store.cardContext(card));
    const s = settings();
    if (result.sound && player && typeof player.request === 'function') {
      player.request(result.sound, {
        volume: typeof s.volume === 'number' ? s.volume : DEFAULT_VOLUME,
        cooldownMs: parseDuration(s.cooldown, DEFAULT_COOLDOWN_MS),
      });
    }
    for (const t of result.toasts) toast(t);
    if (!result.card && !result.rows.size) return;
    if (visibleIds().includes(card.id)) return void apply(card.id, result);
    // Off-screen: merge into what is held (newer wins per row; the newest card highlight;
    // holdMax counts from the newest update).
    const old = held.get(card.id);
    const merged = old
      ? { card: result.card || old.result.card, rows: new Map([...old.result.rows, ...result.rows]) }
      : { card: result.card, rows: result.rows };
    held.set(card.id, { result: merged, at: now() });
  }

  // The snapshot (a load or reconnect): every cue card's next value diffs against the
  // value the snapshot put in the store, as long as its config doesn't change first.
  function onSnapshot() {
    sync();
    last.clear();
    for (const card of cueCards.byId.values()) last.set(card.id, { cardRef: card, value: undefined });
  }

  // A caller that knows a card changed: its next value records silently (identity alone
  // does this too).
  function onCardConfig(cardId) {
    last.set(cardId, { cardRef: null, value: undefined });
  }

  // After renderAll/redraw: put running highlights back on rebuilt rows, and show held
  // ones whose card is now visible (dropping those older than holdMax).
  function onRendered() {
    if (!active.size && !held.size) return;
    sync();
    const visible = new Set(visibleIds());
    for (const [cardId, entries] of active) {
      if (!visible.has(cardId)) continue;
      for (const [key, entry] of entries) {
        const intact = entry.targets.length
          && entry.targets.every((t) => t.el.isConnected && t.el.classList.contains(t.cls));
        if (!intact) place(cardId, key, entry, false);
      }
    }
    if (!held.size) return;
    const holdMax = parseDuration(settings().holdMax, DEFAULT_HOLD_MAX_MS);
    for (const [cardId, h] of [...held]) {
      if (now() - h.at > holdMax) held.delete(cardId);
      else if (visible.has(cardId)) {
        held.delete(cardId);
        apply(cardId, h.result);
      }
    }
  }

  // A tap on the card: its badges go now, and don't come back on the next render.
  function clearBadges(cardId) {
    const entries = active.get(cardId);
    if (entries) {
      for (const [key, entry] of [...entries]) {
        if (entry.style !== 'badge') continue;
        entries.delete(key);
        for (const t of entry.targets) unmark(cardId, t.el, t.cls);
      }
      if (!entries.size) active.delete(cardId);
    }
    const cardEl = findCard(cardId);
    if (!cardEl) return;
    for (const el of [cardEl, ...cardEl.querySelectorAll(`.${BADGE}`)]) {
      if (el.classList.contains(BADGE)) unmark(cardId, el, BADGE);
    }
  }

  let logged = false;
  function guard(fn) {
    try {
      return fn();
    } catch (e) {
      if (!logged) {
        logged = true;
        console.error('update cues failed (further errors not logged)', e);
      }
      return undefined;
    }
  }
  const wrap = (fn) => (...args) => guard(() => fn(...args));

  return {
    onValue: wrap(onValue),
    onSnapshot: wrap(onSnapshot),
    onCardConfig: wrap(onCardConfig),
    onRendered: wrap(onRendered),
    clearBadges: wrap(clearBadges),
  };
}
