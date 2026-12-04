// Chrome: the menu icon, global/card menus (<dialog>), the show overlay with its
// countdown chip, toasts and the disconnected banner (contract: v0 plan §1.10).
// Every element carries data-chrome="<name>" (gestures ignore pointers on them) and
// takes style rules from settings.chrome[name]; the menu icon also from
// settings.menuIcon.style.
import { resolve_merge } from './rules.js';
import { renderCard, disposeCard, resolveClaude, applyStyle } from './card.js';
import { parseDuration } from './views/util.js';

const CORNERS = ['tl', 'tr', 'bl', 'br'];
const TOAST_MS = 4000;
const TOAST_MAX = 3;
const BANNER_AFTER_MS = 10000;
const HOT_MS = 3000;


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

/** [{label, do}] for a menu kind ("global" | "card"). */
export function menuItems(kind, ctx, config = {}) {
  if (kind === 'card') {
    const items = [ctx.card?.focused ? { label: 'Unfocus', do: 'unfocus' } : { label: 'Focus', do: 'focus' }];
    if (ctx.source?.id) items.push({ label: 'Refresh', do: 'refresh' });
    items.push({ label: 'Menu…', do: { menu: 'global' } });
    return items;
  }
  const current = ctx.dashboard?.id;
  const ids = Object.keys(config.dashboards || {}).filter((id) => id !== 'claude').sort();
  return [
    ...ids.map((id) => ({ label: id === current ? `${id} ✓` : id, do: { dashboard: id } })),
    { label: 'Auto (rules)', do: { dashboard: 'auto' } },
    { label: 'Settings', do: { open: '/settings' } },
    { label: 'Albums', do: { open: '/albums' } },
    { label: 'Reload', do: 'reload' },
  ];
}

function el(tag, cls, name, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (name) e.dataset.chrome = name;
  if (text != null) e.textContent = text;
  return e;
}

const SHOW_CARD = { id: 'show', view: 'text', options: {} };

/** createChrome({store, run}) -> {toast(text), openMenu(kind, ctx), closeMenu() -> wasOpen}. */
export function createChrome({ store, run }) {
  const settings = () => store.get('config.settings') || {};

  const icon = el('button', 'chrome-menu-icon', 'menu-icon', '☰');
  icon.type = 'button';
  icon.setAttribute('aria-label', 'Menu');
  icon.addEventListener('click', () => run({ menu: 'global' }, store.context()));

  const dialog = el('dialog', 'chrome-menu', 'menu');
  const box = el('div', 'chrome-menu-box');
  const title = el('div', 'chrome-menu-title');
  const list = el('div', 'chrome-menu-items');
  box.append(title, list);
  dialog.append(box);
  // A click on the backdrop lands on the <dialog> itself.
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  const show = el('div', 'chrome-show', 'show');
  show.hidden = true;
  const showCard = el('div');
  const countdown = el('span', 'chip chrome-countdown', 'countdown');
  const close = el('button', 'chrome-show-close', 'show-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  show.append(showCard, countdown, close);
  show.addEventListener('click', () => run('dismiss-show', store.context()));

  const toasts = el('div', 'chrome-toasts', 'toasts');
  const banner = el('div', 'chrome-banner', 'banner', 'Disconnected from the server. Retrying…');
  banner.hidden = true;

  document.body.append(icon, dialog, show, toasts, banner);

  // The menu icon lights up (ui.menu-icon.hot) for a moment after any touch.
  // Only when not already hot: re-setting it on every touch would re-render each time.
  document.addEventListener('pointerdown', () => {
    if (store.get('ui.menu-icon.hot') !== true) store.set('ui.menu-icon.hot', true, { for: HOT_MS });
  }, true);

  // ---- toasts ----

  function toast(text) {
    const t = el('div', 'chrome-toast', 'toast', text);
    applyStyle(t, resolve_merge(settings().chrome?.toast, store.context()));
    toasts.append(t);
    while (toasts.children.length > TOAST_MAX) toasts.firstChild.remove();
    setTimeout(() => t.remove(), TOAST_MS);
  }

  // ---- menus ----

  function openMenu(kind, ctx) {
    const k = kind === 'card' && ctx.card?.id ? 'card' : 'global';
    const card = k === 'card' ? store.get(`config.cards.${ctx.card.id}`) : null;
    title.textContent = k === 'card' ? (card?.title || ctx.card.id) : 'deckwall';
    list.textContent = '';
    for (const item of menuItems(k, ctx, store.get('config') || {})) {
      const b = el('button', null, null, item.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        dialog.close();
        run(item.do, item.do?.menu === 'global' ? store.context() : ctx);
      });
      list.append(b);
    }
    if (dialog.open) dialog.close();
    dialog.showModal();
  }

  function closeMenu() {
    if (!dialog.open) return false;
    dialog.close();
    return true;
  }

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

  // ---- styles ----

  function updateStyles() {
    const s = settings();
    const ctx = store.context();
    const rules = s.chrome || {};
    const corner = CORNERS.includes(s.menuIcon?.corner) ? s.menuIcon.corner : 'tr';
    icon.className = `chrome-menu-icon corner-${corner}`;
    applyStyle(icon, { ...resolve_merge(s.menuIcon?.style, ctx), ...resolve_merge(rules['menu-icon'], ctx) });
    applyStyle(dialog, resolve_merge(rules.menu, ctx));
    applyStyle(show, resolve_merge(rules.show, ctx));
    applyStyle(countdown, resolve_merge(rules.countdown, ctx));
    applyStyle(toasts, resolve_merge(rules.toasts, ctx));
    applyStyle(banner, resolve_merge(rules.banner, ctx));
  }

  let frame = null;
  function update() {
    frame = null;
    updateStyles();
    updateShow();
    updateServerToast();
    updateBanner();
  }
  store.subscribe(() => {
    if (frame === null) frame = requestAnimationFrame(update);
  });
  update();

  return { toast, openMenu, closeMenu };
}
