// card.focus = "magnify": a focused card keeps its grid size and layout and is scaled up,
// centred, to the largest size that fits the focus box (docs/config.md, "Focus").
//
// The focus box is whatever `.card.focused` lays out to (settings.focus.mode and
// .margin, via base.css and chrome.js focusCss), so it is measured rather than computed
// here: with `magnify` off the card is laid out as an expanded focus (the box), then
// with `focused` off as a grid card (its own size). Both reads happen in one task, so
// nothing is painted in between. Sizes are layout sizes (computed width/height; border-box
// everywhere), not getBoundingClientRect: a focused card is mid focus-in animation
// (transform: scale(0.96) at its start), which a rect would include. The size, `scale` and compensated corner radius are set
// inline (runtime values, not theme variables); base.css `.card.focused.magnify` centres it.

const PROPS = ['width', 'height', 'scale', 'border-radius'];
const MAX_RETRIES = 10; // frames to wait for a card that isn't laid out yet

/** The card's focus mode: "expand" (default), "magnify" or false. */
export function focusModeOf(card) {
  const f = card?.focus;
  return f === false || f === 'magnify' ? f : 'expand';
}

/** The largest scale that fits w x h into bw x bh, keeping its shape; 1 if unmeasurable. */
export function magnifyScale(w, h, bw, bh) {
  if (!(w > 0 && h > 0 && bw > 0 && bh > 0)) return 1;
  return Math.min(bw / w, bh / h);
}

function clear(el) {
  el.classList.remove('magnify');
  for (const p of PROPS) el.style.removeProperty(p);
}

/** The element's layout size (untransformed, fractional); NaN when it isn't laid out. */
function layoutSize(el, win) {
  const cs = win.getComputedStyle(el);
  return { width: parseFloat(cs.width), height: parseFloat(cs.height) };
}

/**
 * What a measure depends on besides the viewport: the card's grid placement and the grid's
 * template. A rotation's resize event can come before the grid switches layouts; the
 * re-render that follows then has a new placement, so it measures again.
 */
function placeKey(el) {
  const p = el.parentElement?.style;
  return [el.style.gridColumn, el.style.gridRow, p?.gridTemplateColumns, p?.gridTemplateRows].join('|');
}

function measure(el, win) {
  clear(el); // an earlier measure's inline size would skew both reads (rotation)
  el.classList.add('focused');
  const box = layoutSize(el, win);
  el.classList.remove('focused');
  const own = layoutSize(el, win);
  el.classList.add('focused');
  if (!(own.width > 0 && own.height > 0 && box.width > 0 && box.height > 0)) return false;
  const s = magnifyScale(own.width, own.height, box.width, box.height);
  const scale = String(Math.round(s * 1000) / 1000);
  el.style.setProperty('width', `${own.width}px`);
  el.style.setProperty('height', `${own.height}px`);
  el.style.setProperty('scale', scale);
  // divided by the scale, so the corners look as they do in the grid once scaled
  el.style.setProperty('border-radius', `calc(var(--card-radius) / ${scale})`);
  el.classList.add('magnify');
  el.__dwMagnify = { vw: win.innerWidth, vh: win.innerHeight, place: placeKey(el), tries: 0 };
  return true;
}

const upToDate = (el, win) => {
  const m = el.__dwMagnify;
  return !!m && m.vw === win.innerWidth && m.vh === win.innerHeight && m.place === placeKey(el)
    && el.classList.contains('magnify');
};

/**
 * Keep a card element's magnify state in step: `on` = it is focused with focus "magnify".
 * Measures on the way in, and again when the viewport size or the card's grid placement
 * changed (rotation); clears on the way out. A card that isn't laid out yet (just created)
 * is retried next frame.
 *
 * The measure itself is deferred to `soon` (a microtask: after the current render, before
 * paint). renderCard runs inside the grid's render loop, where the cards after this one
 * still have their old placements; after a layout switch (rotation) those can overflow
 * the new grid into implicit tracks and squeeze this card's own size.
 */
export function syncMagnify(el, on, win = globalThis, later = (fn) => win.requestAnimationFrame?.(fn),
  soon = (fn) => globalThis.queueMicrotask(fn)) {
  el.__dwMagnifyOn = !!on;
  if (!on) {
    if (el.__dwMagnify !== undefined || el.classList.contains('magnify')) clear(el);
    el.__dwMagnify = undefined;
    return;
  }
  if (upToDate(el, win) || el.__dwMagnifySoon) return;
  el.__dwMagnifySoon = true;
  soon(() => {
    el.__dwMagnifySoon = false;
    // still wanted: focused, and not cleared by an unfocus meanwhile
    if (!el.__dwMagnifyOn || !el.classList.contains('focused') || upToDate(el, win)) return;
    const m = el.__dwMagnify;
    if (measure(el, win)) return;
    clear(el);
    const tries = (m?.tries ?? 0) + 1;
    el.__dwMagnify = { vw: -1, vh: -1, tries };
    if (tries <= MAX_RETRIES) {
      later(() => {
        if (el.__dwMagnifyOn && el.classList.contains('focused')) syncMagnify(el, true, win, later, soon);
      });
    }
  });
}

/** Re-measure every magnified card on the page (window resize / rotation). */
export function resyncMagnified(doc = globalThis.document, win = globalThis) {
  for (const el of doc.querySelectorAll('.card.focused.magnify')) syncMagnify(el, true, win);
}
