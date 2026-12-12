// Card frame: title, corner chips, body; rule-driven style and visibility; the view.
import { resolve_value, resolve_merge, matching } from './rules.js';
import { render as renderTpl, nowInterval } from './template.js';
import { truthy } from './expr.js';
import { views as registry } from './views/index.js';
import { focusModeOf, syncMagnify } from './magnify.js';
import { watchOverflow, refreshOverflow, unwatchOverflow } from './overflow.js';

const CORNERS = ['tl', 'tr', 'bl', 'br'];

/** A view module exports render/update?/destroy?(el) by name or as a default object. */
export function viewFor(name, views = registry) {
  const mod = views[name];
  if (!mod) return null;
  return typeof mod.render === 'function' ? mod : mod.default || null;
}

const kebab = (k) => (k.startsWith('--') ? k : k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));

/** Apply a resolved style object as inline styles/custom properties, clearing stale keys. */
export function applyStyle(el, style, key = '__dwStyle') {
  const prev = el[key] || [];
  const next = Object.keys(style).map(kebab);
  for (const k of prev) if (!next.includes(k)) el.style.removeProperty(k);
  for (const [k, v] of Object.entries(style)) {
    if (v === null || v === undefined || v === false) el.style.removeProperty(kebab(k));
    else el.style.setProperty(kebab(k), String(v));
  }
  el[key] = next;
}

const CARD_STYLES = ['solid', 'tonal', 'outlined', 'glass'];
const themeStyle = { sig: null, value: 'solid' };

/**
 * The card style (solid | tonal | outlined | glass) for data-card-style: the card's own
 * `--card-style`, else the theme's. CSS can't select on a variable's value, so the
 * theme's is read with getComputedStyle once per theme change (id, inline vars or
 * theme css), not once per render.
 */
export function cardStyleOf(style) {
  let v = style && style['--card-style'];
  if (v === undefined || v === null || v === false) {
    const root = document.documentElement;
    const css = document.getElementById?.('theme-css')?.textContent ?? '';
    const sig = `${root.dataset.theme ?? ''}|${root.style.cssText ?? ''}|${css}`;
    if (themeStyle.sig !== sig) {
      themeStyle.sig = sig;
      themeStyle.value = getComputedStyle(root).getPropertyValue('--card-style').trim();
    }
    v = themeStyle.value;
  }
  v = String(v).trim();
  return CARD_STYLES.includes(v) ? v : 'solid';
}

/**
 * The reserved `claude` card renders screen.claude with the payload's own view.
 * -> {card, data}: a card whose view/title/options come from the payload.
 * Memoised per (card, payload) so unchanged payloads keep their identity (no re-render).
 */
const claudeMemo = new WeakMap();
export function resolveClaude(card, payload) {
  const hit = claudeMemo.get(card);
  if (hit && hit.payload === payload) return hit.result;
  const p = payload || {};
  let view = p.view || 'text';
  let data = p.data;
  const options = { ...(card.options || {}), ...(p.options || {}) };
  if (view === 'markdown' || (view === 'text' && p.data === undefined && p.md !== undefined)) {
    view = 'text';
    options.format = 'markdown';
    data = p.md ?? p.data;
  } else if (view === 'html') {
    data = p.html ?? p.data;
  }
  const result = {
    card: { ...card, view, title: p.title ?? card.title, options },
    data: data ?? (view === 'text' ? '' : null),
  };
  claudeMemo.set(card, { payload, result });
  return result;
}

function destroyBody(state) {
  const d = state && state.destroy;
  if (typeof d === 'function') {
    try { d(); } catch (e) { console.error('view destroy failed', e); }
  }
}

/** Remove a card element, running its view's cleanup. */
export function disposeCard(el) {
  destroyBody(el.__dwBody);
  unwatchOverflow(el.__dwFrame?.body);
  el.__dwBody = null;
  el.remove();
}

/** Show an error in place of the card; the next renderCard rebuilds the frame. */
export function resetCard(el, message) {
  destroyBody(el.__dwFrame?.body?.__dwState ?? el.__dwBody);
  unwatchOverflow(el.__dwFrame?.body);
  syncMagnify(el, false); // a render that threw after the focus toggle left it scaled
  el.__dwBody = null;
  el.__dwFrame = null;
  el.textContent = message;
}

function ensureFrame(el) {
  if (el.__dwFrame) return el.__dwFrame;
  el.textContent = '';
  const title = document.createElement('div');
  title.className = 'card-title';
  const body = document.createElement('div');
  body.className = 'card-body';
  const chips = {};
  for (const c of CORNERS) {
    const box = document.createElement('div');
    box.className = `chips chips-${c}`;
    chips[c] = box;
  }
  el.append(title, body, ...Object.values(chips));
  // The overflow fade (overflow.js): .card-body is the scroller (overflow: auto).
  watchOverflow(body);
  el.__dwFrame = { title, body, chips };
  return el.__dwFrame;
}

function strings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/** The view's own re-render interval (e.g. clock, template using now), else 0. */
function viewTick(card) {
  const view = viewFor(card.view);
  return typeof view?.tick === 'function' ? view.tick(card) || 0 : 0;
}

const tickMemo = new WeakMap();
/**
 * How often this card must re-render because it shows the time: its title or chips
 * render `now`, or its view ticks (clock; template view rendering `now`).
 * 0 (never), 1000 (a format shows seconds) or 60000 ms; the fastest wins.
 */
export function nowTickOf(card) {
  if (!card || typeof card !== 'object') return 0;
  if (tickMemo.has(card)) return tickMemo.get(card);
  const a = nowInterval(card.title, ...strings(card.chips));
  const b = viewTick(card);
  const ms = a && b ? Math.min(a, b) : a || b;
  tickMemo.set(card, ms);
  return ms;
}

function renderChips(frame, chips, ctx) {
  for (const box of Object.values(frame.chips)) box.textContent = '';
  for (const chip of matching(chips, ctx)) {
    if (!chip || typeof chip !== 'object') continue;
    const corner = CORNERS.includes(chip.corner) ? chip.corner : 'tr';
    const span = document.createElement('span');
    span.className = 'chip';
    if (chip.name) span.dataset.chip = chip.name;
    if (chip.icon) span.dataset.icon = chip.icon;
    span.textContent = chip.text == null ? '' : renderTpl(chip.text, ctx);
    applyStyle(span, resolve_merge(chip.style, ctx));
    frame.chips[corner].append(span);
  }
}

/** -> true when the body was (re-)rendered, false when it was already up to date. */
function renderBody(body, card, data, ctx, key) {
  const prev = body.__dwState;
  if (prev && prev.view === card.view && prev.card === card && prev.data === data && prev.key === key) return false;
  const view = viewFor(card.view);
  try {
    if (!view) {
      destroyBody(prev);
      body.textContent = `unknown view: ${card.view}`;
      body.__dwState = { view: card.view, card, data, key, destroy: null };
      return true;
    }
    if (prev && prev.view === card.view && typeof view.update === 'function') {
      view.update(body, data, card, ctx);
      body.__dwState = { ...prev, card, data, key };
      return true;
    }
    destroyBody(prev);
    body.textContent = '';
    const out = view.render(body, data, card, ctx);
    // Cleanup: the module's destroy(el), and/or a destroy returned by render.
    const fns = [];
    if (typeof view.destroy === 'function') fns.push(() => view.destroy(body));
    if (typeof out === 'function') fns.push(out);
    else if (out && typeof out.destroy === 'function') fns.push(() => out.destroy());
    const destroy = fns.length ? () => fns.forEach((f) => f()) : null;
    body.__dwState = { view: card.view, card, data, key, destroy };
    return true;
  } catch (e) {
    console.error(`card ${card.id}: view ${card.view} failed`, e);
    destroyBody(prev);
    body.textContent = `error: ${e.message}`;
    const destroy = typeof view?.destroy === 'function' ? () => view.destroy(body) : null;
    body.__dwState = { view: card.view, card, data, key, destroy };
    return true;
  }
}

// Whether a card's view options read `ui.*` (e.g. a °C/°F toggle in a rule spec): only
// those re-render on ui changes, so focusing a card doesn't restart every slideshow.
const uiMemo = new WeakMap();
function readsUi(card) {
  if (!uiMemo.has(card)) uiMemo.set(card, /\bui\./.test(JSON.stringify(card.options ?? null)));
  return uiMemo.get(card);
}

/**
 * renderCard(el, card, ctx): frame + style + visibility + body.
 * The body is re-rendered only when the card object, view or data (ctx.data) changed,
 * so periodic rule re-evaluation does not restart views (e.g. slideshows).
 * Returns false when `visible` rules hide the card.
 */
export function renderCard(el, card, ctx) {
  el.dataset.card = card.id;
  el.dataset.view = card.view; // CSS: no glass blur behind opaque views
  el.classList.add('card');
  // "Hide until tomorrow" (ui.hidden.<id>, set by the card sheet) goes through the same
  // path as `visible` rules, so a hidden card's view is destroyed and its timers stop.
  const hiddenByUser = !!ctx.ui?.hidden?.[card.id];
  const visible = !hiddenByUser
    && (card.visible === undefined ? true : truthy(resolve_value(card.visible, ctx, true)));
  el.hidden = !visible;
  el.classList.toggle('focused', !!ctx.card?.focused);
  // focus "magnify" (magnify.js) writes inline size/scale/radius on the same element as
  // applyStyle. Off goes first, so the card's own style is what is left after an unfocus;
  // on goes last, so magnify's values win while it is magnified.
  const magnify = visible && !!ctx.card?.focused && focusModeOf(card) === 'magnify';
  if (!magnify) syncMagnify(el, false);
  const style = resolve_merge(card.style, ctx);
  applyStyle(el, style);
  el.dataset.cardStyle = cardStyleOf(style);
  if (!visible) {
    // Stop hidden views (slideshow timers etc.); they re-render when shown again.
    const body = el.__dwFrame?.body;
    if (body && body.__dwState) {
      destroyBody(body.__dwState);
      body.__dwState = null;
      body.textContent = '';
      refreshOverflow(body); // stop observing the removed content
    }
    el.__dwBody = null;
    return false;
  }
  const frame = ensureFrame(el);
  const title = card.title ? renderTpl(card.title, ctx) : '';
  frame.title.textContent = title;
  // showTitle (true | false | a rule spec, like `visible`): hides the title bar only;
  // the title stays the card's name (menus, the edit-layout tray, settings).
  const showTitle = card.showTitle === undefined ? true : truthy(resolve_value(card.showTitle, ctx, true));
  frame.title.hidden = !title || !showTitle;
  renderChips(frame, card.chips, ctx);
  // Body cache key: anything besides card/data that views may read (focus, theme vars,
  // the global photos settings in ctx.photos).
  // A view that ticks (clock, template rendering `now`) re-renders when its slot changes.
  const tick = viewTick(card);
  const slot = tick ? Math.floor(((ctx.now ?? Date.now() / 1000) * 1000) / tick) : '';
  const photos = ctx.photos ? `${ctx.photos.fit}/${ctx.photos.letterbox}` : '';
  const ui = readsUi(card) ? JSON.stringify(ctx.ui ?? null) : '';
  // A card with row details re-renders when its own expanded rows change (and only then).
  const expanded = typeof card.items?.detail === 'string' ? JSON.stringify(ctx.ui?.expanded?.[card.id] ?? null) : '';
  // The card's clock/units prefs (units.js): a settings or option change re-formats.
  const prefs = `${ctx.prefs?.clock}/${ctx.prefs?.units}`;
  const key = `${!!ctx.card?.focused}|${document.documentElement.dataset.theme ?? ''}|${slot}|${photos}|${ui}|${expanded}|${prefs}`;
  if (renderBody(frame.body, card, ctx.data ?? null, ctx, key)) refreshOverflow(frame.body);
  el.__dwBody = frame.body.__dwState;
  // focus "magnify": scale the card's own layout up to the focus box (magnify.js).
  if (magnify) syncMagnify(el, true);
  return true;
}
