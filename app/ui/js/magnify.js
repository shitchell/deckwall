// card.focus = "magnify": a focused card keeps its grid size and layout and is scaled up,
// centred, to the largest size that fits the focus box (docs/config.md, "Focus").
//
// The focus box is whatever `.card.focused` lays out to (settings.focus.mode and
// .margin, via base.css and chrome.js focusCss), so it is measured rather than computed
// here: with `magnify` off the card is laid out as an expanded focus (the box), then
// with `focused` off as a grid card (its own size). Both reads happen in one task, so
// nothing is painted in between. The size, `scale` and compensated corner radius are set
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

function measure(el, win) {
  clear(el); // an earlier measure's inline size would skew both reads (rotation)
  el.classList.add('focused');
  const box = el.getBoundingClientRect();
  el.classList.remove('focused');
  const own = el.getBoundingClientRect();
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
  el.__dwMagnify = { vw: win.innerWidth, vh: win.innerHeight, tries: 0 };
  return true;
}

/**
 * Keep a card element's magnify state in step: `on` = it is focused with focus "magnify".
 * Measures on the way in, and again when the viewport size changed (rotation); clears
 * on the way out. A card that isn't laid out yet (just created) is retried next frame.
 */
export function syncMagnify(el, on, win = globalThis, later = (fn) => win.requestAnimationFrame?.(fn)) {
  if (!on) {
    if (el.__dwMagnify !== undefined || el.classList.contains('magnify')) clear(el);
    el.__dwMagnify = undefined;
    return;
  }
  const m = el.__dwMagnify;
  if (m && m.vw === win.innerWidth && m.vh === win.innerHeight && el.classList.contains('magnify')) return;
  if (measure(el, win)) return;
  clear(el);
  const tries = (m?.tries ?? 0) + 1;
  el.__dwMagnify = { vw: -1, vh: -1, tries };
  if (tries <= MAX_RETRIES) {
    later(() => {
      // still wanted: focused, and not cleared by an unfocus meanwhile
      if (el.__dwMagnify && el.classList.contains('focused')) syncMagnify(el, true, win, later);
    });
  }
}

/** Re-measure every magnified card on the page (window resize / rotation). */
export function resyncMagnified(doc = globalThis.document, win = globalThis) {
  for (const el of doc.querySelectorAll('.card.focused.magnify')) syncMagnify(el, true, win);
}
