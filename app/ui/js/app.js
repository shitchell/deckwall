// Dashboard shell: live connection -> store -> theme + layout + cards; client state reports.
import * as api from './api.js';
import { store } from './store.js';
import { resolve_value } from './rules.js';
import { setSystem } from './units.js';
import { computeLayout } from './layout.js';
import { renderCard, disposeCard, resetCard, resolveClaude, applyStyle, nowTickOf } from './card.js';
import { effectiveCard } from './focused.js';
import { resyncMagnified } from './magnify.js';
import { createTicker } from './ticker.js';
import { fpsWanted, createFpsOverlay } from './fps.js';
import { createCues } from './cues/manager.js';
import { createPlayer } from './cues/sound.js';

const TICK_MS = 30000;
const CONFIG_KINDS = ['sources', 'cards', 'dashboards', 'themes', 'webhooks', 'menus'];
// Note: store.set keeps the identity of deep-equal parts (store.reuse), so freshly
// parsed but unchanged deltas/snapshots don't re-render card bodies or iframes.

const grid = document.getElementById('grid');
const cardEls = new Map(); // card id -> element currently in the grid
let rendered = []; // [{id, source, visible}]
let currentDashboard = null;

// ---------------------------------------------------------------- render loop

let fullDirty = true;
const dirtySources = new Set();
let frame = null;

function schedule() {
  if (frame === null) frame = requestAnimationFrame(flush);
}

function flush() {
  frame = null;
  if (fullDirty) {
    fullDirty = false;
    dirtySources.clear();
    renderAll();
  } else if (dirtySources.size) {
    const only = new Set(dirtySources);
    dirtySources.clear();
    renderSources(only);
  }
}

export function rerender() {
  fullDirty = true;
  schedule();
}

store.subscribe((path) => {
  const m = /^values\.([^.]+)/.exec(path);
  if (m) dirtySources.add(m[1]);
  else fullDirty = true;
  schedule();
});

function settings() {
  return store.get('config.settings') || {};
}

function effectiveDashboardId(ctx) {
  return ctx.dashboard.id; // store.context: screen.dashboard, else the settings rule
}

/**
 * The card as it shows in `ctx`: its `focused` overlay applied while focused
 * (focused.js), then, for the claude card, the payload's view.
 */
function shownCard(card, ctx) {
  const eff = effectiveCard(card, ctx.card?.focused);
  return eff.view === 'claude' ? resolveClaude(eff, store.get('screen.claude')).card : eff;
}

/** Card-scoped `when` context; the claude card gets its payload as `data`. */
export function cardContext(id, extra = {}) {
  const card = store.get(`config.cards.${id}`);
  if (!card) return store.context(extra);
  const ctx = store.cardContext(card, extra);
  const eff = effectiveCard(card, ctx.card.focused);
  if (eff !== card) ctx.card.title = eff.title ?? null; // the overlay's title, as shown
  if (eff.view === 'claude') ctx.data = resolveClaude(eff, store.get('screen.claude')).data;
  return ctx;
}

export function cardElement(id) {
  return cardEls.get(id) || null;
}

// Cards whose title/chips/template render `now` re-render on one shared timer
// (each second if a format shows seconds, else each minute); hidden cards and a
// hidden page don't tick, and with no such card visible the timer is off.
const ticker = createTicker({ onTick: redrawCards });
const fps = createFpsOverlay(); // debug: ?fps=1 or settings.debug.fpsOverlay
ticker.setActive(document.visibilityState === 'visible');

/** Render one card -> {visible, ok}; ok is false when its render threw. */
function drawCard(el, card) {
  const ctx = cardContext(card.id);
  ctx.photos = settings().photos; // photo views' global fit/letterbox (views/photo.js)
  const shown = shownCard(card, ctx);
  let visible = true;
  let ok = true;
  try {
    visible = renderCard(el, shown, ctx);
  } catch (e) {
    ok = false;
    console.error(`card ${card.id} failed`, e);
    resetCard(el, `error: ${e.message}`);
  }
  ticker.set(card.id, visible ? nowTickOf(shown) : 0);
  return { visible, ok };
}

/** The ticker's onTick: redraw these cards; returns the ids whose render failed. */
function redrawCards(ids) {
  const only = new Set(ids);
  return redraw((r) => only.has(r.id));
}

function applyTheme(dash, ctx) {
  const id = resolve_value(dash?.theme, ctx, null) ?? resolve_value(settings().theme, ctx, 'midnight');
  const theme = store.get(`config.themes.${id}`) || {};
  const vars = {};
  for (const [k, v] of Object.entries(theme.vars || {})) if (k.startsWith('--')) vars[k] = v;
  const root = document.documentElement;
  applyStyle(root, vars, '__dwTheme');
  root.dataset.theme = id ?? '';
  const css = document.getElementById('theme-css');
  const text = typeof theme.css === 'string' ? theme.css : '';
  if (css.textContent !== text) css.textContent = text;
}

function placeEl(el, item) {
  if (item.col === null) {
    el.style.gridColumn = `span ${item.colspan}`;
    el.style.gridRow = `span ${item.rowspan}`;
  } else {
    el.style.gridColumn = `${item.col + 1} / span ${item.colspan}`;
    el.style.gridRow = `${item.row + 1} / span ${item.rowspan}`;
  }
}

function renderAll() {
  // units.js falls back to these for any template context that lacks prefs/settings.
  setSystem(settings());
  const ctx = store.context();
  const cards = store.get('config.cards') || {};
  const dashId = effectiveDashboardId(ctx);
  const dash = store.get(`config.dashboards.${dashId}`) || null;
  const orientation = ctx.orientation;
  const said = dashboardSwitchToast({
    mode: settings().screen?.dashboardSwitchToast ?? 'all',
    prev: currentDashboard,
    next: dashId,
    manual: !!ctx.screen?.manual,
    dashboards: store.get('config.dashboards') || {},
  });
  // One switch toast at a time (replaced in place), unless settings stack them.
  if (said && chrome) chrome.toast(said, settings().screen?.dashboardSwitchToastStack ? {} : { key: 'dashboard-switch' });
  currentDashboard = dashId;

  applyTheme(dash, ctx);
  fps.set(fpsWanted(location.search, settings()));
  document.body.classList.toggle('bare', !!dash?.bare);
  grid.classList.toggle('bare', !!dash?.bare); // card rules are scoped to the grid (the pager's #peek has its own)
  document.body.dataset.dashboard = dashId ?? '';
  document.body.dataset.focusMode = settings().focus?.mode || 'zoom';

  const layout = computeLayout(dash, orientation, cards);
  grid.classList.toggle('autoflow', layout.autoflow);
  grid.style.gridTemplateColumns = layout.grid ? `repeat(${layout.grid[0]}, minmax(0, 1fr))` : '';
  grid.style.gridTemplateRows = layout.grid ? `repeat(${layout.grid[1]}, minmax(0, 1fr))` : '';

  const keep = new Set();
  const next = [];
  let pos = 0;
  for (const item of layout.items) {
    const card = cards[item.id];
    if (!card) continue;
    let el = cardEls.get(item.id);
    if (!el) {
      el = document.createElement('div');
      cardEls.set(item.id, el);
    }
    keep.add(item.id);
    placeEl(el, item);
    // Move only when out of order: moving an iframe reloads it.
    if (grid.children[pos] !== el) grid.insertBefore(el, grid.children[pos] || null);
    pos++;
    next.push({ id: item.id, source: card.source ?? null, visible: drawCard(el, card).visible });
  }
  for (const [id, el] of cardEls) {
    if (!keep.has(id)) {
      disposeCard(el);
      cardEls.delete(id);
      ticker.set(id, 0);
    }
  }
  let empty = document.getElementById('grid-empty');
  if (!next.length) {
    if (!empty) {
      empty = document.createElement('div');
      empty.id = 'grid-empty';
      grid.append(empty);
    }
    empty.textContent = dash ? 'No cards on this dashboard.' : (dashId ? `No dashboard "${dashId}".` : 'Connecting…');
  } else if (empty) {
    empty.remove();
  }
  setRendered(next);
  cues.onRendered();
  // Edit mode: the edited layout stays on screen and the frame on its card (reapply leaves
  // edit mode after a rotation or a dashboard switch).
  if (editMode && editMode.editing()) {
    editMode.reapply();
    requestAnimationFrame(() => editMode.sync());
  }
}

function renderSources(only) {
  redraw((r, card) => only.has(card.source));
}

/** Redraw the rendered cards that pick(entry, card) selects; returns the ids that failed. */
function redraw(pick) {
  const cards = store.get('config.cards') || {};
  const failed = [];
  let changed = false;
  const next = rendered.map((r) => {
    const card = cards[r.id];
    const el = cardEls.get(r.id);
    if (!card || !el || !pick(r, card)) return r;
    const { visible, ok } = drawCard(el, card);
    if (!ok) failed.push(r.id);
    if (visible !== r.visible) changed = true;
    return { ...r, visible };
  });
  if (changed) setRendered(next);
  else rendered = next;
  cues.onRendered();
  return failed;
}

function visibleSources(list) {
  return [...new Set(list.filter((r) => r.visible && r.source).map((r) => r.source))].sort();
}

function setRendered(next) {
  const before = visibleSources(rendered).join('\n');
  rendered = next;
  if (visibleSources(next).join('\n') !== before) reportSoon();
}

// ---------------------------------------------------------------- live updates

function setConfig(cfg) {
  store.set('config', cfg);
}

// Config deltas applied so far. A refetch that a delta overtook (the server answered
// the GET before that change; its SSE frame arrived before the response) would put the
// older config back over it, so it fetches again instead (the change is saved by then).
let configDeltas = 0;

async function refetchConfig() {
  try {
    for (let tries = 0; ; tries++) {
      const seen = configDeltas;
      const cfg = await api.getJSON('/api/config');
      if (seen === configDeltas || tries >= 3) return void setConfig(cfg);
    }
  } catch (e) {
    console.error('config refetch failed', e);
  }
}

function setValue(id, entry) {
  const { source, ...rest } = entry;
  const prev = store.get(`values.${id}`);
  store.set(`values.${id}`, rest);
  cues.onValue(id, prev, store.get(`values.${id}`)); // update cues (cues/manager.js)
}

// Delta shapes accepted (the §1.9 table names the events, not their payloads):
//   value:  {source, value, at, state, error, ms}  or  {source_id: {value, ...}, ...}
//   screen: the full screen state, or {screen: state}
//   config: a full store.all(), or {kind, id, op, obj?} (no obj -> refetch /api/config)
//   nodes:  the GET /api/nodes body
let uiRev = null; // the snapshot's UI fingerprint this page loaded with
function onLive(type, data) {
  if (type === 'snapshot') {
    // New UI code on the server (a deploy): reload once it answers again.
    if (data.ui && uiRev && data.ui !== uiRev) return void location.reload();
    if (data.ui) uiRev = data.ui;
    if (data.config) setConfig(data.config);
    cues.onSnapshot(); // no cue for the snapshot (a load or reconnect); the next value diffs against it
    if (data.values) store.set('values', data.values);
    if (data.screen) store.set('screen', data.screen);
    if (data.nodes) store.set('nodes', data.nodes);
    reportSoon();
  } else if (type === 'value') {
    if (typeof data.source === 'string') setValue(data.source, data);
    else for (const [id, entry] of Object.entries(data || {})) setValue(id, entry || {});
  } else if (type === 'reload') {
    location.reload(); // POST /api/screen/reload, e.g. after a deploy
  } else if (type === 'screen') {
    store.set('screen', data.screen ?? data);
  } else if (type === 'config') {
    if (data.kind && data.id && CONFIG_KINDS.includes(data.kind)) {
      configDeltas += 1;
      const map = { ...(store.get(`config.${data.kind}`) || {}) };
      if (data.op === 'delete') delete map[data.id];
      else if (data.obj) map[data.id] = data.obj;
      else return void refetchConfig();
      store.set(`config.${data.kind}`, map);
    } else if (data.settings || data.cards || data.dashboards) {
      setConfig(data);
    } else {
      refetchConfig();
    }
  } else if (type === 'nodes') {
    store.set('nodes', data);
  }
}

// ---------------------------------------------------------------- client state

const portrait = matchMedia('(orientation: portrait)');

function readClient() {
  const prev = store.get('client') || {};
  return {
    ...prev,
    orientation: portrait.matches ? 'portrait' : 'landscape',
    screen_on: document.visibilityState === 'visible',
    online: navigator.onLine,
  };
}

function updateClient(extra = {}) {
  const prev = store.get('client') || {};
  const next = { ...readClient(), ...extra };
  if (JSON.stringify(prev) !== JSON.stringify(next)) store.set('client', next);
}

let reportTimer = null;
function reportSoon() {
  if (reportTimer === null) reportTimer = setTimeout(report, 250);
}

async function report() {
  reportTimer = null;
  const c = store.get('client') || {};
  try {
    await api.send('POST', '/api/client/state', {
      orientation: c.orientation,
      screen_on: c.screen_on,
      battery: c.battery ?? null,
      charging: c.charging ?? null,
      online: c.online,
      dashboard: currentDashboard,
      visible_cards: visibleSources(rendered),
    });
  } catch (e) {
    console.warn('client/state report failed', e.message);
  }
}

function onDeviceChange() {
  updateClient();
  reportSoon();
}

portrait.addEventListener('change', onDeviceChange);
window.addEventListener('resize', () => {
  onDeviceChange();
  resyncMagnified(); // a magnified card's scale follows the new viewport (magnify.js)
});
document.addEventListener('visibilitychange', () => {
  onDeviceChange();
  ticker.setActive(document.visibilityState === 'visible');
  if (document.visibilityState === 'visible') rerender();
});
window.addEventListener('online', onDeviceChange);
window.addEventListener('offline', onDeviceChange);

if (navigator.getBattery) {
  navigator.getBattery().then((b) => {
    const read = () => {
      updateClient({ battery: Math.round(b.level * 100), charging: b.charging });
      reportSoon();
    };
    b.addEventListener('levelchange', read);
    b.addEventListener('chargingchange', read);
    read();
  }).catch(() => {});
}

// ---------------------------------------------------------------- update cues

// Sounds, toasts and row highlights when a card's source value changes (cues/manager.js).
// Created before the live connection and the first render, so setValue and the render loop
// always have it. `chrome` is declared further down; a toast before it exists is dropped.
const cuePlayer = createPlayer();
const cues = createCues({
  store,
  player: cuePlayer,
  root: grid,
  toast: (t) => {
    try {
      chrome.toast(t);
    } catch (e) {
      // chrome not set up (yet): no toast
    }
  },
  visibleCardIds: () => rendered.filter((r) => r.visible).map((r) => r.id),
  // Screen off: highlights are held; visibilitychange -> rerender -> onRendered shows them.
  pageVisible: () => document.visibilityState === 'visible',
});

// Audio unlock on pointerup (Chromium doesn't count touchstart as user activation),
// retried on later pointerups until the context is running. A tap (down and up on the
// same card, under 10 px apart) clears that card's badges. Passive: never blocks gestures.
const TAP_SLOP_PX = 10;
let audioUnlocked = false;
let cueDown = null; // {id, x, y, pointerId} of the pointerdown on a card
const cueCardAt = (target) => {
  const el = target && target.closest ? target.closest('[data-card]') : null;
  return el && el.parentNode === grid ? el.dataset.card : null;
};
grid.addEventListener('pointerdown', (e) => {
  const id = cueCardAt(e.target);
  cueDown = id ? { id, x: e.clientX, y: e.clientY, pointerId: e.pointerId } : null;
}, { capture: true, passive: true });
grid.addEventListener('pointerup', (e) => {
  if (!audioUnlocked) {
    cuePlayer.unlock().then((running) => {
      if (running) audioUnlocked = true;
    }, () => {});
  }
  const down = cueDown;
  cueDown = null;
  if (!down || down.pointerId !== e.pointerId) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  if (moved < TAP_SLOP_PX && cueCardAt(e.target) === down.id) cues.clearBadges(down.id);
}, { capture: true, passive: true });
grid.addEventListener('pointercancel', () => {
  cueDown = null;
}, { capture: true, passive: true });

// ---------------------------------------------------------------- start

updateClient({ connected: false });
api.live(onLive, { onStatus: (s) => store.set('client.connected', s === 'open') });
reportSoon();
// Time-based rules re-evaluate, and the server hears from us, every 30 s.
setInterval(() => {
  rerender();
  reportSoon();
}, TICK_MS);
rerender();

// ---- T15 wiring (gestures, actions, chrome): keep additions below this line ----
import { bindGestures } from './gestures.js';
import { createActions } from './actions.js';
import { createChrome, dashboardSwitchToast } from './chrome.js';
import { createEditMode } from './editmode.js';
import { createPager } from './pager.js';
import { parseDuration as durationMs } from './views/util.js';

// Actions, chrome and edit mode reference each other; the closures resolve at call time.
let chrome = null;
let editMode = null;
const actions = createActions({
  store,
  api,
  chrome: {
    toast: (t) => chrome.toast(t),
    openMenu: (kind, ctx) => chrome.openMenu(kind, ctx),
    closeMenu: () => chrome.closeMenu(),
    openPage: (url) => chrome.openPage(url),
    closePage: () => chrome.closePage(),
    ask: (spec) => chrome.ask(spec), // the `input` action's text field
  },
  edit: {
    enter: (id, handoff) => editMode.enter(id, handoff),
    exit: () => editMode.exit(),
    active: () => editMode.editing(),
  },
});
chrome = createChrome({ store, run: actions.run });
// A view's own controls (the todo view's ➕ row) ask for an action with a bubbling
// `card-action` event {do, extra?, done(ok)}: it runs in the card's context, and done()
// hears whether it worked (failFast: a failure is toasted and rejects).
grid.addEventListener('card-action', (e) => {
  const d = e.detail || {};
  const el = e.target && e.target.closest ? e.target.closest('.card[data-card]') : null;
  const done = typeof d.done === 'function' ? d.done : () => {};
  if (!el || d.do == null) return done(false);
  const extra = d.extra && typeof d.extra === 'object' ? d.extra : {};
  actions.run(d.do, cardContext(el.dataset.card, extra), { failFast: true }).then(() => done(true), () => done(false));
});
editMode = createEditMode({
  store,
  send: (method, path, body) => api.send(method, path, body),
  toast: (t) => chrome.toast(t),
  grid,
  cardEl: (id) => cardEls.get(id) || null,
  openSheet: (id) => chrome.openMenu('card', cardContext(id)),
  currentDashboard: () => currentDashboard,
});
// ---- the dashboard pager: the neighbour renders into #peek only while dragging ----
const peek = document.createElement('main');
peek.id = 'peek';
peek.style.display = 'none';
peek.setAttribute('aria-hidden', 'true');
grid.after(peek);

function renderPeek(id) {
  const dash = store.get(`config.dashboards.${id}`) || null;
  const cards = store.get('config.cards') || {};
  const layout = computeLayout(dash, store.context().orientation, cards);
  peek.classList.toggle('autoflow', layout.autoflow);
  peek.classList.toggle('bare', !!dash?.bare);
  peek.style.gridTemplateColumns = layout.grid ? `repeat(${layout.grid[0]}, minmax(0, 1fr))` : '';
  peek.style.gridTemplateRows = layout.grid ? `repeat(${layout.grid[1]}, minmax(0, 1fr))` : '';
  for (const item of layout.items) {
    const card = cards[item.id];
    if (!card) continue;
    const el = document.createElement('div');
    placeEl(el, item);
    peek.append(el);
    // Like drawCard, minus the ticker and the visible-sources report: a peek is brief.
    const ctx = cardContext(card.id);
    ctx.photos = settings().photos;
    const shown = shownCard(card, ctx);
    try {
      renderCard(el, shown, ctx);
    } catch (e) {
      resetCard(el, `error: ${e.message}`);
    }
  }
}

function disposePeek() {
  // A copy: peek.children is live, and disposeCard removes each card from it.
  for (const el of [...peek.children]) disposeCard(el);
  peek.replaceChildren();
}

function whenShown(id, timeout = 2000) {
  const t0 = performance.now();
  return new Promise((resolve) => {
    (function check() {
      if (currentDashboard === id || performance.now() - t0 > timeout) requestAnimationFrame(() => resolve());
      else requestAnimationFrame(check);
    })();
  });
}

const pager = createPager({
  grid,
  peek,
  renderPeek,
  disposePeek,
  current: () => currentDashboard,
  dashboards: () => store.get('config.dashboards') || {},
  go: (id) => actions.run({ dashboard: id }, store.context()),
  whenShown,
  options: () => {
    const sc = settings().screen || {};
    return {
      blur: sc.dashboardPagerBlur !== false,
      background: sc.dashboardPagerBackground === 'solid' ? 'solid' : 'keep',
      snapMs: durationMs(sc.dashboardPagerSnapMs, 220),
    };
  },
});

bindGestures({
  store, cardContext, run: actions.run, openUrl: actions.open, onCardTap: actions.reportTap,
  pager: {
    // Off with settings.screen.dashboardPager = false, while focused (locally or by the
    // server's screen.focus: store.focusedId) or editing a layout.
    enabled: () => settings().screen?.dashboardPager !== false && store.focusedId() == null && !editMode.editing(),
    move: (dx, dy, t) => pager.move(dx, dy, t),
    end: () => pager.end(),
    active: () => pager.active(),
  },
});
// Android Back arrives as popstate (focus pushes a history entry): close the page overlay or a menu, else unfocus.
window.addEventListener('popstate', () => actions.back());
