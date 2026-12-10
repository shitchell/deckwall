// Chrome: the menu icon, the navigation drawer (global menu) and the card bottom sheet,
// the focus backdrop, the show overlay with its countdown chip, toasts and the
// disconnected banner (contract: v0 plan §1.10; v0.1 design §1–§2).
// Every interactive element carries data-chrome="<name>" (gestures ignore pointers on
// them) and takes style rules from settings.chrome[name]; the menu icon also from
// settings.menuIcon.style. The focus backdrop deliberately has no data-chrome: a tap
// or edge swipe on it reaches the gesture rules (ui.focused -> unfocus).
//
// Look: hand-rolled Material 3 on the theme variables (m3.css classes + chrome.css).
// Motion is CSS transitions on transform/opacity only; no JS animation loops.
import { resolve_merge } from './rules.js';
import { renderCard, disposeCard, resolveClaude, applyStyle } from './card.js';
import { effectiveCard } from './focused.js';
import { parseDuration } from './views/util.js';
import { EDGE_PX } from './gestures.js';
import { expandMenu, fromItems } from './menus.js';

const CORNERS = ['tl', 'tr', 'bl', 'br'];
const TOAST_MS = 4000;
const TOAST_MAX = 3;
const BANNER_AFTER_MS = 10000;
const HOT_MS = 3000;
export const MIN_FOCUS_MARGIN = 48;
const DRAG_SLOP_PX = 10;
const POP_FALLBACK_MS = 600;
const CONFIRM_MS = 3000;

/**
 * When the show overlay expires, in epoch ms (null when pinned).
 * Accepts `expires` (epoch s or ms), `at` (epoch s) + `ttl`, or falls back to the
 * time the client received it + `ttl` (or settings.show.defaultTtl).
 */
export function showDeadline(show, receivedAt, defaultTtl) {
  if (show.pin) return null;
  if (typeof show.expires === 'number') return show.expires < 1e12 ? show.expires * 1000 : show.expires;
  const ttl = parseDuration(show.ttl ?? defaultTtl ?? '15m', 0) || parseDuration('15m');
  if (typeof show.at === 'number') return show.at * 1000 + ttl;
  return receivedAt + ttl;
}

export function formatCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** screen.toast: a string or {text}. */
export function toastText(t) {
  if (typeof t === 'string') return t || null;
  if (t && typeof t === 'object' && typeof t.text === 'string') return t.text || null;
  return null;
}

/** ms from `now` to the next local midnight (a full day when it is midnight now). */
export function msUntilMidnight(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return next.getTime() - now.getTime();
}

/** [{label, do}] for the card sheet when there is no `menus/card` config (the built-in fallback). */
export function menuItems(kind, ctx, config = {}, now = new Date()) {
  if (kind !== 'card') return [];
  const id = ctx.card?.id;
  const focused = !!ctx.card?.focused;
  const hide = { set: { [`hidden.${id}`]: true }, for: msUntilMidnight(now) };
  const items = [];
  if (ctx.source?.id) items.push({ label: 'Refresh', do: 'refresh' });
  // card.focus = false: the focus action ignores it, so the sheet doesn't offer it. A card
  // focused anyway (server screen.focus) can still be unfocused.
  if (focused) items.push({ label: 'Unfocus', do: 'unfocus' });
  else if (config.cards?.[id]?.focus !== false) items.push({ label: 'Focus', do: 'focus' });
  items.push({ label: 'Hide until tomorrow', do: focused ? ['unfocus', hide] : hide });
  items.push({ label: 'Edit card', do: { open: `/settings#cards/${encodeURIComponent(id)}` } });
  items.push({ label: 'Menu…', do: { menu: 'global' } });
  return items;
}

// Built-in menu definitions (config kind `menus` shape; menus.js expandMenu), used when
// config.menus has no entry of that id. The card sheet's built-in is menuItems above.
const BUILTIN_MENUS = {
  // A todo row's long-press (views/todo.js ITEM_ON): what its provider supports, never
  // a write while its node is offline. Each action names the row's provider.
  'todo-item': {
    title: '{{item.text}}',
    items: [
      {
        label: 'Add sub-item',
        when: 'item.can_add && !item.offline',
        do: {
          input: 'Add a sub-item to {{item.text}}',
          then: { action: 'add', args: { provider: '{{item.provider}}', parent: '{{item.id}}', text: '{{input}}' } },
        },
      },
      { label: 'Open', when: 'item.url', do: { open: '{{item.url}}' } },
      {
        label: 'Remove',
        when: 'item.can_remove && !item.offline',
        confirm: true,
        do: { action: 'remove', args: { provider: '{{item.provider}}', id: '{{item.id}}' } },
      },
    ],
  },
};

/** A built-in menu definition by id (a fresh copy), or null. */
export function builtinMenu(id) {
  return Object.prototype.hasOwnProperty.call(BUILTIN_MENUS, id) ? JSON.parse(JSON.stringify(BUILTIN_MENUS[id])) : null;
}

const SWATCH_DEFAULT = { bg: '#0f1420', card: '#1a2130', accent: '#5aa9ff' };
// Only plain colour values reach a swatch (no url(), var() or expressions).
const COLORISH = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/]+\)|[a-z]+)$/i;

/** {bg, card, accent} for a theme tile: theme.preview, else its vars, else defaults. */
export function themeSwatch(theme) {
  const p = theme && typeof theme.preview === 'object' && theme.preview ? theme.preview : {};
  const v = theme && typeof theme.vars === 'object' && theme.vars ? theme.vars : {};
  const pick = (a, b, d) => [a, b].find((x) => typeof x === 'string' && COLORISH.test(x.trim()))?.trim() ?? d;
  return {
    bg: pick(p.bg, v['--bg'], SWATCH_DEFAULT.bg),
    card: pick(p.card, v['--card-bg'], SWATCH_DEFAULT.card),
    accent: pick(p.accent, v['--accent'], SWATCH_DEFAULT.accent),
  };
}

/** True when settings.theme is a rule list/object, which a quick-pick would replace. */
export function themePickNeedsConfirm(current) {
  return current !== null && current !== undefined && typeof current !== 'string';
}

const dashLabel = (d, id) => (d && (d.label || d.title)) || id;

/**
 * The toast text for a dashboard switch, or null. mode = settings.screen.dashboardSwitchToast: "all"
 * (default), "manual" (switched by hand only) or "off". Never on first load.
 */
export function dashboardSwitchToast({ mode = 'all', prev, next, manual, dashboards = {} }) {
  if (!prev || !next || prev === next || mode === 'off') return null;
  if (mode === 'manual' && !manual) return null;
  return dashLabel(dashboards[next], next);
}

/**
 * The drawer's content as data:
 * {dashboards: [{id, label, current, do}], auto, photoFrame | null,
 *  themes: [{id, label, current, swatch, do}], pages: [{label, do}] (Edit layout first,
 *  for the shown dashboard, unless settings.layoutEdit.enabled is false),
 *  status: {connected, nodes: [{name, online}]}}.
 * Photo frame = the first bare dashboard (sorted); it is listed only there.
 */
export function drawerModel({ ctx = {}, config = {}, themeId = null, connected = false, nodes = null } = {}) {
  const current = ctx.dashboard?.id ?? null;
  const dash = config.dashboards || {};
  const ids = Object.keys(dash).filter((id) => id !== 'claude').sort();
  const frameId = ids.find((id) => dash[id] && dash[id].bare) ?? null;
  const dashboards = ids.filter((id) => id !== frameId).map((id) => ({
    id, label: dashLabel(dash[id], id), current: id === current, do: { dashboard: id },
  }));
  const themes = Object.keys(config.themes || {}).sort().map((id) => {
    const t = config.themes[id] || {};
    return { id, label: t.label || id, current: id === themeId, swatch: themeSwatch(t), do: { theme: id } };
  });
  const paired = Array.isArray(nodes?.paired) ? nodes.paired : [];
  return {
    dashboards,
    auto: { label: 'Auto (rules)', do: { dashboard: 'auto' } },
    photoFrame: frameId ? { label: 'Photo frame', do: { dashboard: frameId }, current: frameId === current } : null,
    themes,
    pages: [
      ...(current && config.settings?.layoutEdit?.enabled !== false
        ? [{ label: 'Edit layout', do: { edit: 'layout' } }] : []),
      { label: 'Settings', do: { open: '/settings' } },
      { label: 'Albums', do: { open: '/albums' } },
      { label: 'Refresh', do: 'reload' },
    ],
    status: {
      connected: !!connected,
      nodes: paired.filter((n) => n && n.name != null)
        .map((n) => ({ name: String(n.name), online: !!n.online }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
  };
}

/** Zoom-mode focus geometry: at least MIN_FOCUS_MARGIN px all round (room to tap out). */
export function focusCss(margin) {
  const n = Number(margin);
  const m = Math.max(MIN_FOCUS_MARGIN, Number.isFinite(n) ? Math.round(n) : MIN_FOCUS_MARGIN);
  return `body[data-focus-mode="zoom"] .card.focused { top: max(5vh, ${m}px); bottom: max(5vh, ${m}px); `
    + `left: max(5vw, ${m}px); right: max(5vw, ${m}px); width: auto; height: auto; }\n`;
}

const cssString = (s) => String(s).replace(/[\\"]/g, '\\$&').replace(/[\n\r\f]/g, ' ');

/**
 * The open/close/Back state machine shared by the drawer and the sheet.
 * Opening pushes a history entry ({[key]: kind}, key "menu" by default), so Android Back closes the menu
 * instead of leaving the page; switching menus replaces it. Closing from the UI pops
 * that entry (history.back()) and runs `then` once the popstate arrives, so a
 * follow-up action (focus pushes its own entry) never races the pop. back() is the
 * popstate handler: true when chrome consumed the pop.
 */
export function createMenuState({
  history = null, show = () => {}, hide = () => {}, key = 'menu',
  setTimeout: setT = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearT = (id) => globalThis.clearTimeout(id),
} = {}) {
  let open = null; // kind
  let expect = 0; // pops we caused and have not seen yet
  let after = null; // follow-up waiting for our pop
  let timer = null; // lost-pop fallback

  const flush = () => {
    if (timer !== null) {
      clearT(timer);
      timer = null;
    }
    const f = after;
    after = null;
    if (f) f();
  };

  function openMenu(kind, ctx) {
    if (expect > 0) {
      // Our history.back() has not landed yet: pushing now would be popped by it.
      const prev = after;
      after = () => {
        if (prev) prev();
        openMenu(kind, ctx);
      };
      return;
    }
    if (open) hide(open);
    open = kind;
    if (history) {
      if (history.state && history.state[key]) history.replaceState({ [key]: kind }, '');
      else history.pushState({ [key]: kind }, '');
    }
    show(kind, ctx);
  }

  function close(then) {
    if (!open) {
      if (then) then();
      return false;
    }
    hide(open);
    open = null;
    if (history && history.state && history.state[key]) {
      expect += 1;
      after = then || null;
      history.back();
      // Same-document pops arrive within a frame; if one is lost, still run the
      // follow-up (but keep expecting the pop, so it never unfocuses).
      if (timer !== null) clearT(timer);
      timer = setT(() => {
        timer = null;
        flush();
      }, POP_FALLBACK_MS);
    } else if (then) {
      then();
    }
    return true;
  }

  function back() {
    if (expect > 0) {
      expect -= 1;
      flush();
      return true;
    }
    if (open) {
      hide(open);
      open = null;
      return true;
    }
    return false;
  }

  return { open: openMenu, close, back, current: () => open };
}

function el(tag, cls, name, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (name) e.dataset.chrome = name;
  if (text != null) e.textContent = text;
  return e;
}

function button(cls, text) {
  const b = el('button', cls, null, text);
  b.type = 'button';
  return b;
}

/**
 * Drag `panel` to dismiss it: along `axis` ('x' | 'y') in direction `sign` (-1 left/up,
 * +1 right/down). Pointers starting on any of `sources` drive it. The panel follows the
 * finger (inline transform, transitions off via .dragging); past a third of its size
 * (max 80 px) it closes, else it springs back. The click ending a drag is swallowed.
 */
function dragToClose(sources, panel, axis, sign, onClose) {
  let s = null;
  let lastDrag = -1e9;
  const along = (e) => (axis === 'x' ? e.clientX - s.x : e.clientY - s.y);
  const across = (e) => (axis === 'x' ? e.clientY - s.y : e.clientX - s.x);
  const end = (e) => {
    if (!s || e.pointerId !== s.id) return;
    const d = along(e);
    const was = s;
    s = null;
    if (!was.drag) return;
    lastDrag = e.timeStamp;
    panel.classList.remove('dragging');
    panel.style.transform = '';
    const size = axis === 'x' ? panel.offsetWidth : panel.offsetHeight;
    if (e.type === 'pointerup' && d * sign > Math.min(80, size / 3)) onClose();
  };
  for (const src of sources) {
    src.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      s = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: false, src };
    });
    src.addEventListener('pointermove', (e) => {
      if (!s || e.pointerId !== s.id) return;
      const d = along(e);
      if (!s.drag) {
        if (Math.abs(d) < DRAG_SLOP_PX || Math.abs(d) < Math.abs(across(e))) return;
        s.drag = true;
        panel.classList.add('dragging');
        try {
          s.src.setPointerCapture(e.pointerId);
        } catch {
          // capture is a nicety (moves outside the window); not required
        }
      }
      const v = sign < 0 ? Math.min(0, d) : Math.max(0, d);
      panel.style.transform = axis === 'x' ? `translateX(${v}px)` : `translateY(${v}px)`;
    });
    src.addEventListener('pointerup', end);
    src.addEventListener('pointercancel', end);
    src.addEventListener('click', (e) => {
      if (e.timeStamp - lastDrag < 500) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }
}

const SHOW_CARD = { id: 'show', view: 'text', options: {} };

/**
 * createChrome({store, run}) -> {toast(text, {key}?), openMenu(kind, ctx), ask(spec) -> text | null,
 *   closeMenu() -> consumed Back, openPage(url), closePage() -> consumed Back}.
 * openMenu kind: 'global' = the drawer; anything else is a menu id (config.menus) shown
 * in the bottom sheet ('card' = the card sheet, built in when there is no menus/card).
 */
export function createChrome({ store, run, win = window }) {
  const settings = () => store.get('config.settings') || {};

  const icon = el('button', 'chrome-menu-icon', 'menu-icon', '☰');
  icon.type = 'button';
  icon.setAttribute('aria-label', 'Menu');
  icon.addEventListener('click', () => run({ menu: 'global' }, store.context()));

  // ---- focus backdrop (no data-chrome: taps and edge swipes on it are gestures) ----
  const backdrop = el('div', 'chrome-backdrop');
  backdrop.setAttribute('aria-hidden', 'true');
  // Transparent edge strips above a focused card (zoom and fullscreen), so an edge
  // swipe always reaches the recogniser, even over an iframe or a sideways-scrolling
  // body. Also no data-chrome.
  const edges = ['left', 'right'].map((side) => {
    const e = el('div', `chrome-edge chrome-edge-${side}`);
    e.setAttribute('aria-hidden', 'true');
    e.style.width = `${EDGE_PX}px`;
    return e;
  });

  // ---- scrim, drawer, sheet ----
  const scrim = el('div', 'chrome-scrim', 'scrim');
  const drawer = el('aside', 'chrome-drawer surface-1 elevation-3', 'drawer');
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-label', 'Menu');
  drawer.setAttribute('aria-modal', 'true');
  drawer.setAttribute('aria-hidden', 'true');
  drawer.tabIndex = -1;
  const drawerHead = el('div', 'chrome-drawer-head type-title', null, 'deckwall');
  const drawerBody = el('nav', 'chrome-drawer-body');
  const drawerStatus = el('div', 'chrome-drawer-status type-label');
  drawer.append(drawerHead, drawerBody, drawerStatus);

  const sheet = el('div', 'chrome-sheet surface-1 elevation-3', 'sheet');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-hidden', 'true');
  sheet.setAttribute('aria-labelledby', 'chrome-sheet-title');
  sheet.tabIndex = -1;
  const sheetHandle = el('div', 'chrome-sheet-handle');
  const sheetTitle = el('div', 'chrome-sheet-title type-title');
  sheetTitle.id = 'chrome-sheet-title';
  const sheetItems = el('div', 'chrome-sheet-items');
  sheet.append(sheetHandle, sheetTitle, sheetItems);

  // ---- show overlay ----
  const show = el('div', 'chrome-show', 'show');
  show.hidden = true;
  const showCard = el('div');
  const countdown = el('span', 'chip chrome-countdown', 'countdown');
  const close = el('button', 'chrome-show-close surface-3', 'show-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  show.append(showCard, countdown, close);
  show.addEventListener('click', () => run('dismiss-show', store.context()));

  // ---- page overlay (chrome.openPage: an external link viewed on this screen) ----
  const page = el('div', 'chrome-page', 'page');
  page.hidden = true;
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-modal', 'true');
  page.setAttribute('aria-label', 'Web page');
  const pageBar = el('div', 'chrome-page-bar surface-2 elevation-2');
  const pageClose = el('button', 'chrome-page-close btn', null, '✕');
  pageClose.type = 'button';
  pageClose.setAttribute('aria-label', 'Close');
  const pageUrl = el('span', 'chrome-page-url type-label');
  const pageActions = el('div', 'chrome-page-actions');
  pageBar.append(pageClose, pageUrl, pageActions);
  page.append(pageBar);

  const toasts = el('div', 'chrome-toasts', 'toasts');
  const banner = el('div', 'chrome-banner', 'banner', 'Disconnected from the server. Retrying…');
  banner.hidden = true;
  const css = el('style');
  css.id = 'chrome-css';

  document.head.append(css);
  document.body.append(backdrop, ...edges, icon, page, scrim, drawer, sheet, show, toasts, banner);

  // The menu icon lights up (ui.menu-icon.hot) for a moment after any touch.
  // Only when not already hot: re-setting it on every touch would re-render each time.
  document.addEventListener('pointerdown', () => {
    if (store.get('ui.menu-icon.hot') !== true) store.set('ui.menu-icon.hot', true, { for: HOT_MS });
  }, true);

  // ---- toasts ----

  // toast(text, {key}): a toast with a key replaces the one showing with the same key
  // (new text, timer restarted) instead of stacking, e.g. rapid dashboard switches.
  const keyed = new Map(); // key -> {el, timer}
  function toast(text, opts = {}) {
    const key = opts && opts.key;
    const live = key ? keyed.get(key) : null;
    if (live && live.el.isConnected) {
      live.el.textContent = String(text);
      clearTimeout(live.timer);
      live.timer = setTimeout(() => { live.el.remove(); keyed.delete(key); }, TOAST_MS);
      return;
    }
    const t = el('div', 'chrome-toast surface-3 elevation-3 type-body', 'toast', text);
    applyStyle(t, resolve_merge(settings().chrome?.toast, store.context()));
    toasts.append(t);
    while (toasts.children.length > TOAST_MAX) toasts.firstChild.remove();
    const timer = setTimeout(() => { t.remove(); if (key) keyed.delete(key); }, TOAST_MS);
    if (key) keyed.set(key, { el: t, timer });
  }

  // ---- drawer + sheet ----

  // 'ask' (the `input` action's text field) shares the sheet with the card menus.
  const panels = { global: drawer, card: sheet, ask: sheet };
  let drawerKey = '';
  let statusKey = '';
  let pendingTheme = null; // a quick-pick waiting for "replace your theme rules?"
  let lastFocus = null; // restored when the menu closes

  const menus = createMenuState({
    history: win.history || null,
    show(kind) {
      const p = panels[kind];
      p.classList.add('open');
      p.setAttribute('aria-hidden', 'false');
      scrim.classList.add('open');
      const active = document.activeElement;
      if (active && !drawer.contains(active) && !sheet.contains(active)) lastFocus = active;
      // An ask focuses its text field (the keyboard opens), even when the open waited for a pop.
      ((kind === 'ask' && sheet.querySelector('.chrome-ask-input')) || p).focus({ preventScroll: true });
    },
    hide(kind) {
      const p = panels[kind];
      if (kind === 'ask') settleAsk(null); // Back, the scrim, Escape or another menu: Cancel
      p.classList.remove('open');
      p.setAttribute('aria-hidden', 'true');
      if (kind === 'global' && pendingTheme !== null) {
        pendingTheme = null;
        drawerKey = '';
      }
      if (!drawer.classList.contains('open') && !sheet.classList.contains('open')) {
        scrim.classList.remove('open');
        if (p.contains(document.activeElement)) {
          if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
          else document.activeElement.blur();
        }
        lastFocus = null;
      }
    },
  });

  // Keyboard: Escape closes; Tab stays inside the open panel.
  document.addEventListener('keydown', (e) => {
    const kind = menus.current();
    if (!kind) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      menus.close();
    } else if (e.key === 'Tab') {
      const p = panels[kind];
      const f = [...p.querySelectorAll('button, [href], input, select, textarea')].filter((x) => !x.disabled);
      if (!f.length) {
        e.preventDefault();
        return;
      }
      const first = f[0];
      const last = f[f.length - 1];
      const a = document.activeElement;
      if (e.shiftKey && (a === first || a === p || !p.contains(a))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (a === last || !p.contains(a))) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  function pickTheme(id) {
    if (themePickNeedsConfirm(settings().theme)) {
      pendingTheme = id;
      renderDrawer();
      return;
    }
    run({ theme: id }, store.context());
  }

  // ---- ask: a line of text in the sheet (the `input` action; actions.js) ----

  let asking = null; // the open ask's resolve

  function settleAsk(value) {
    const resolve = asking;
    asking = null;
    if (resolve) resolve(value);
  }

  /**
   * ask({label, placeholder, value}) -> Promise<string | null>: the sheet with a real
   * <input> (so the on-screen keyboard opens), OK and Cancel. Enter or OK resolves the
   * text as typed; Cancel, Back, the scrim, Escape or another menu (or ask) resolves null.
   */
  function ask(spec = {}) {
    const s = spec && typeof spec === 'object' ? spec : { label: spec };
    settleAsk(null);
    sheetSeq += 1; // a pending `from` list must not redraw over it
    const label = String(s.label ?? '');
    sheetTitle.textContent = label;
    const input = el('input', 'chrome-ask-input shape-s');
    input.type = 'text';
    input.setAttribute('enterkeyhint', 'done');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-label', label || 'Text');
    if (s.placeholder) input.placeholder = String(s.placeholder);
    input.value = s.value == null ? '' : String(s.value);
    const cancel = button('btn chrome-ask-cancel', 'Cancel');
    const ok = button('btn btn-filled chrome-ask-ok', 'OK');
    const row = el('div', 'chrome-confirm-actions');
    row.append(cancel, ok);
    const box = el('div', 'chrome-ask');
    box.append(input, row);
    sheetItems.replaceChildren(box);
    return new Promise((resolve) => {
      const finish = (value) => {
        if (asking !== resolve) return;
        settleAsk(value);
        menus.close();
      };
      ok.addEventListener('click', () => finish(input.value));
      cancel.addEventListener('click', () => finish(null));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(input.value);
        }
      });
      menus.open('ask', store.context());
      asking = resolve; // after open: replacing a sheet menu must not cancel this ask
    });
  }

  /** Choose an item: close the menu, then run its action once Back history settles. */
  const choose = (action, ctxFn) => menus.close(() => run(action, ctxFn()));

  function drawerItem(label, action, { current = false, cls = '' } = {}) {
    const b = button(`chrome-item ripple ${cls}${current ? ' current' : ''}`, label);
    if (current) b.setAttribute('aria-current', 'true');
    b.addEventListener('click', () => choose(action, () => store.context()));
    return b;
  }

  function section(label) {
    return el('div', 'chrome-section type-label', null, label);
  }

  function renderDrawer() {
    const model = drawerModel({
      ctx: store.context(),
      config: store.get('config') || {},
      themeId: document.documentElement.dataset.theme || null,
      connected: !!store.get('client.connected'),
      nodes: store.get('nodes'),
    });
    renderStatus(model.status);
    // Rebuild only when the content changed: the store changes often (values), and
    // replacing a button under a finger would lose the tap. Status has its own key.
    const key = JSON.stringify({ ...model, status: null, pendingTheme });
    if (key === drawerKey) return;
    drawerKey = key;

    const out = [section('Dashboards')];
    for (const d of model.dashboards) out.push(drawerItem(d.label, d.do, { current: d.current }));
    out.push(drawerItem(model.auto.label, model.auto.do));
    if (model.photoFrame) {
      out.push(drawerItem(model.photoFrame.label, model.photoFrame.do, { current: model.photoFrame.current }));
    }
    if (model.themes.length) {
      out.push(el('hr', 'divider'), section('Theme'));
      const grid = el('div', 'chrome-themes');
      for (const t of model.themes) {
        const b = button(`chrome-theme${t.current ? ' current' : ''}`);
        b.title = t.label;
        if (t.current) b.setAttribute('aria-current', 'true');
        const tile = el('span', 'chrome-theme-tile');
        tile.style.background = t.swatch.bg;
        const card = el('span', 'chrome-theme-card');
        card.style.background = t.swatch.card;
        const dot = el('span', 'chrome-theme-accent');
        dot.style.background = t.swatch.accent;
        card.append(dot);
        tile.append(card);
        b.append(tile, el('span', 'chrome-theme-label', null, t.label));
        // Quick-pick keeps the drawer open: the theme applies live behind it.
        b.addEventListener('click', () => pickTheme(t.id));
        grid.append(b);
      }
      out.push(grid);
      if (pendingTheme !== null) out.push(themeConfirm(pendingTheme));
    }
    out.push(el('hr', 'divider'));
    for (const p of model.pages) out.push(drawerItem(p.label, p.do));
    drawerBody.replaceChildren(...out);
  }

  /** "This replaces your time-of-day theme rules — continue?" inline in the drawer. */
  function themeConfirm(id) {
    const box = el('div', 'chrome-confirm surface-2 shape-m');
    box.setAttribute('role', 'alertdialog');
    box.append(el('div', 'chrome-confirm-text type-body', null, 'This replaces your time-of-day theme rules — continue?'));
    const row = el('div', 'chrome-confirm-actions');
    const no = button('btn', 'Cancel');
    const yes = button('btn btn-filled', 'Replace');
    no.addEventListener('click', () => {
      pendingTheme = null;
      renderDrawer();
    });
    yes.addEventListener('click', () => {
      pendingTheme = null;
      renderDrawer();
      run({ theme: id }, store.context());
    });
    row.append(no, yes);
    box.append(row);
    return box;
  }

  function renderStatus(status) {
    const key = JSON.stringify(status);
    if (key === statusKey) return;
    statusKey = key;
    const st = [];
    const dot = (ok) => el('span', `chrome-dot ${ok ? 'ok' : 'bad'}`);
    const server = el('div', 'chrome-status-row');
    server.append(dot(status.connected), document.createTextNode(status.connected ? 'Server connected' : 'Server offline'));
    st.push(server);
    for (const n of status.nodes) {
      const row = el('div', 'chrome-status-row');
      row.append(dot(n.online), document.createTextNode(`${n.name} ${n.online ? 'online' : 'offline'}`));
      st.push(row);
    }
    drawerStatus.replaceChildren(...st);
  }

  // Each sheet render gets a token: a `from` list that resolves after the sheet was
  // re-rendered (closed and opened again, another menu) is dropped.
  let sheetSeq = 0;

  /** Sheet buttons for expanded entries: loading/error entries are disabled; confirm needs two taps. */
  function sheetButtons(entries, ctx) {
    return entries.map((item) => {
      const b = button('chrome-item ripple', item.label);
      if (item.loading || item.error) {
        b.disabled = true;
        b.classList.add(item.error ? 'error' : 'loading');
        return b;
      }
      let armed = null; // confirm timer after the first tap
      b.addEventListener('click', () => {
        if (item.confirm && armed === null) {
          b.textContent = 'Tap again to confirm';
          b.classList.add('confirming');
          armed = setTimeout(() => {
            armed = null;
            b.textContent = item.label;
            b.classList.remove('confirming');
          }, CONFIRM_MS);
          return;
        }
        if (armed !== null) clearTimeout(armed);
        armed = null;
        // The global menu gets a fresh context; card items keep the card's, and a
        // `from` entry its own (the card's plus `entry`).
        choose(item.do, () => (item.do?.menu === 'global' ? store.context() : item.ctx || ctx));
      });
      return b;
    });
  }

  const cardTitle = (ctx) => (ctx?.card?.id ? effectiveCard(store.get(`config.cards.${ctx.card.id}`), ctx.card.focused)?.title || ctx.card.id : '');

  /** The built-in card sheet (no menus/card config). */
  function renderBuiltinSheet(ctx) {
    sheetSeq += 1;
    sheetTitle.textContent = cardTitle(ctx);
    sheetItems.replaceChildren(...sheetButtons(menuItems('card', ctx, store.get('config') || {}), ctx));
  }

  /** A configured menu: entries now, `from` lists filled in as their source actions return. */
  function renderMenuSheet(id, def, ctx) {
    const token = ++sheetSeq;
    const results = {};
    const draw = () => {
      const { title, entries } = expandMenu(def, ctx, results);
      sheetTitle.textContent = title || cardTitle(ctx) || id;
      sheetItems.replaceChildren(...sheetButtons(entries, ctx));
    };
    draw();
    for (const f of fromItems(def, ctx)) {
      // throwErrors: a failure rejects (shown inline as the entry) instead of toasting.
      Promise.resolve()
        .then(() => run({ action: f.action, args: f.args }, ctx, { throwErrors: true }))
        .then((res) => {
          results[f.index] = Array.isArray(res) ? res : { error: 'no list returned' };
        }, (e) => {
          results[f.index] = { error: (e && e.message) || String(e) };
        })
        .then(() => {
          if (token === sheetSeq) draw();
        });
    }
  }

  function openMenu(kind, ctx) {
    if (kind == null || kind === 'global' || (kind === 'card' && !ctx?.card?.id)) {
      renderDrawer();
      menus.open('global', ctx);
      return;
    }
    const id = String(kind);
    const c = ctx || store.context();
    const defs = store.get('config.menus');
    const def = defs && Object.prototype.hasOwnProperty.call(defs, id) ? defs[id] : null;
    if (def && typeof def === 'object' && !Array.isArray(def)) {
      renderMenuSheet(id, def, c);
    } else if (id === 'card') {
      renderBuiltinSheet(c);
    } else if (builtinMenu(id)) {
      renderMenuSheet(id, builtinMenu(id), c);
    } else {
      toast(`no menu "${id}"`);
      return;
    }
    menus.open('card', c);
  }

  // A long-press opens the sheet under a finger that is still down; on release the
  // browser clicks whatever is now under it (the scrim, or a sheet item). Only clicks
  // whose press started on the same panel count (keyboard clicks have detail 0).
  let pressedOn = null;
  document.addEventListener('pointerdown', (e) => { pressedOn = e.target; }, true);
  for (const p of [scrim, drawer, sheet]) {
    p.addEventListener('click', (e) => {
      if (e.detail !== 0 && !(pressedOn && p.contains(pressedOn))) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }
  scrim.addEventListener('click', () => menus.close());
  dragToClose([drawer, scrim], drawer, 'x', -1, () => menus.close());
  dragToClose([sheet], sheet, 'y', 1, () => menus.close());

  // ---- page overlay ----

  // Its own history entry ({page: url}), like the menus: Android Back closes it.
  // Framing refusals (X-Frame-Options/CSP) are not detected: the bar's buttons cover them.
  let pageFrame = null;
  const pageState = createMenuState({
    history: win.history || null,
    key: 'page',
    show(url) {
      pageUrl.textContent = url;
      pageActions.replaceChildren();
      const paired = store.get('nodes')?.paired;
      for (const n of Array.isArray(paired) ? paired : []) {
        if (!n || !n.online || n.name == null) continue;
        const name = String(n.name);
        const b = button('btn btn-tonal', `Send to ${name}`);
        b.addEventListener('click', async () => {
          // A failed send only toasts: the viewer stays open (no local fallback).
          const sent = await run({ open: url, in: name }, store.context(), { fallback: false });
          if (sent === true) pageState.close();
        });
        pageActions.append(b);
      }
      const ext = button('btn btn-tonal', 'Open in browser');
      ext.addEventListener('click', () => { win.location.href = url; });
      pageActions.append(ext);
      pageFrame = el('iframe', 'chrome-page-frame');
      pageFrame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-popups');
      pageFrame.setAttribute('referrerpolicy', 'no-referrer');
      pageFrame.src = url;
      page.append(pageFrame);
      page.hidden = false;
      pageClose.focus({ preventScroll: true });
    },
    hide() {
      page.hidden = true;
      if (pageFrame) pageFrame.remove(); // stops the page (media, timers)
      pageFrame = null;
      pageActions.replaceChildren();
    },
  });
  pageClose.addEventListener('click', () => pageState.close());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !page.hidden && !menus.current()) {
      e.preventDefault();
      pageState.close();
    }
  });

  // ---- show overlay ----

  let shown = null; // the screen.show object currently displayed
  let deadline = null;
  let tick = null;

  function drawCountdown() {
    if (deadline === null) {
      countdown.hidden = true;
      return;
    }
    const left = deadline - Date.now();
    countdown.hidden = false;
    countdown.textContent = formatCountdown(left);
    // The server expires it (show.dismissed: timeout); this covers a lost connection.
    if (left < -2000 && store.get('screen.show') === shown) store.set('screen.show', null);
  }

  function updateShow() {
    const s = store.get('screen.show');
    const payload = s && typeof s === 'object' && !s.canvas ? s : null;
    if (payload === shown) return;
    shown = payload;
    if (tick !== null) {
      clearInterval(tick);
      tick = null;
    }
    disposeCard(showCard);
    show.prepend(showCard);
    showCard.className = '';
    delete showCard.__dwFrame;
    if (!payload) {
      show.hidden = true;
      return;
    }
    const { card, data } = resolveClaude(SHOW_CARD, payload);
    renderCard(showCard, card, store.context({ card: { id: 'show', focused: false }, data }));
    deadline = showDeadline(payload, Date.now(), settings().show?.defaultTtl);
    drawCountdown();
    if (deadline !== null) tick = setInterval(drawCountdown, 1000);
    show.hidden = false;
  }

  // ---- server toasts, banner ----

  let lastServerToast = 'null';
  function updateServerToast() {
    const t = store.get('screen.toast') ?? null;
    const key = JSON.stringify(t);
    if (key === lastServerToast) return;
    lastServerToast = key;
    const text = toastText(t);
    if (text) toast(text);
  }

  let bannerTimer = null;
  function updateBanner() {
    if (store.get('client.connected')) {
      if (bannerTimer !== null) clearTimeout(bannerTimer);
      bannerTimer = null;
      banner.hidden = true;
    } else if (bannerTimer === null && banner.hidden) {
      bannerTimer = setTimeout(() => {
        bannerTimer = null;
        if (!store.get('client.connected')) banner.hidden = false;
      }, BANNER_AFTER_MS);
    }
  }

  // ---- focus backdrop, hidden cards, styles ----

  function updateFocus(ctx) {
    document.body.classList.toggle('chrome-focused', !!ctx.ui?.focused);
    const text = focusCss(settings().focus?.margin); // ui.hidden is handled by card.js renderCard
    if (css.textContent !== text) css.textContent = text;
  }

  function updateStyles(ctx) {
    const s = settings();
    const rules = s.chrome || {};
    const corner = CORNERS.includes(s.menuIcon?.corner) ? s.menuIcon.corner : 'tr';
    icon.className = `chrome-menu-icon corner-${corner}`;
    applyStyle(icon, { ...resolve_merge(s.menuIcon?.style, ctx), ...resolve_merge(rules['menu-icon'], ctx) });
    applyStyle(drawer, resolve_merge(rules.drawer, ctx));
    applyStyle(sheet, resolve_merge(rules.sheet, ctx));
    applyStyle(scrim, resolve_merge(rules.scrim, ctx));
    applyStyle(show, resolve_merge(rules.show, ctx));
    applyStyle(countdown, resolve_merge(rules.countdown, ctx));
    applyStyle(close, resolve_merge(rules['show-close'], ctx));
    applyStyle(toasts, resolve_merge(rules.toasts, ctx));
    applyStyle(banner, resolve_merge(rules.banner, ctx));
  }

  let frame = null;
  function update() {
    frame = null;
    const ctx = store.context();
    updateStyles(ctx);
    updateFocus(ctx);
    updateShow();
    updateServerToast();
    updateBanner();
    if (menus.current() === 'global') renderDrawer();
  }
  store.subscribe(() => {
    if (frame === null) frame = requestAnimationFrame(update);
  });
  update();

  return {
    toast,
    openMenu,
    ask,
    /** Back (popstate): true when chrome consumed it (closed a menu, or our own pop). */
    closeMenu: () => menus.back(),
    /** Show `url` (http(s), already checked by actions.open) in the page overlay. */
    openPage: (url) => pageState.open(String(url)),
    /** Back (popstate): true when the page overlay consumed it. */
    closePage: () => pageState.back(),
  };
}
