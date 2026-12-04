// Card frame: title, corner chips, body; rule-driven style and visibility; the view.
import { resolve_value, resolve_merge, matching } from './rules.js';
import { render as renderTpl } from './template.js';
import { truthy } from './expr.js';
import { views as registry } from './views/index.js';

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
  el.__dwBody = null;
  el.remove();
}

/** Show an error in place of the card; the next renderCard rebuilds the frame. */
export function resetCard(el, message) {
  destroyBody(el.__dwFrame?.body?.__dwState ?? el.__dwBody);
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
  el.__dwFrame = { title, body, chips };
  return el.__dwFrame;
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

function renderBody(body, card, data, ctx, key) {
  const prev = body.__dwState;
  if (prev && prev.view === card.view && prev.card === card && prev.data === data && prev.key === key) return;
  const view = viewFor(card.view);
  try {
    if (!view) {
      destroyBody(prev);
      body.textContent = `unknown view: ${card.view}`;
      body.__dwState = { view: card.view, card, data, key, destroy: null };
      return;
    }
    if (prev && prev.view === card.view && typeof view.update === 'function') {
      view.update(body, data, card, ctx);
      body.__dwState = { ...prev, card, data, key };
      return;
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
  } catch (e) {
    console.error(`card ${card.id}: view ${card.view} failed`, e);
    destroyBody(prev);
    body.textContent = `error: ${e.message}`;
    const destroy = typeof view?.destroy === 'function' ? () => view.destroy(body) : null;
    body.__dwState = { view: card.view, card, data, key, destroy };
  }
}

/**
 * renderCard(el, card, ctx): frame + style + visibility + body.
 * The body is re-rendered only when the card object, view or data (ctx.data) changed,
 * so periodic rule re-evaluation does not restart views (e.g. slideshows).
 * Returns false when `visible` rules hide the card.
 */
export function renderCard(el, card, ctx) {
  el.dataset.card = card.id;
  el.classList.add('card');
  const visible = card.visible === undefined ? true : truthy(resolve_value(card.visible, ctx, true));
  el.hidden = !visible;
  el.classList.toggle('focused', !!ctx.card?.focused);
  applyStyle(el, resolve_merge(card.style, ctx));
  if (!visible) {
    // Stop hidden views (slideshow timers etc.); they re-render when shown again.
    const body = el.__dwFrame?.body;
    if (body && body.__dwState) {
      destroyBody(body.__dwState);
      body.__dwState = null;
      body.textContent = '';
    }
    el.__dwBody = null;
    return false;
  }
  const frame = ensureFrame(el);
  const title = card.title ? renderTpl(card.title, ctx) : '';
  frame.title.textContent = title;
  frame.title.hidden = !title;
  renderChips(frame, card.chips, ctx);
  // Body cache key: anything besides card/data that views may read (focus, theme vars).
  const key = `${!!ctx.card?.focused}|${document.documentElement.dataset.theme ?? ''}`;
  renderBody(frame.body, card, ctx.data ?? null, ctx, key);
  el.__dwBody = frame.body.__dwState;
  return true;
}
