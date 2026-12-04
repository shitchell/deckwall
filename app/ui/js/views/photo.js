// Shared by the photo views (slideshow, image): how a picture fits its card, and
// what fills the empty space ("letterbox") when it is fitted whole.
//   fit:       "cover" (fill the card, cropping) | "contain" (show it all)
//   letterbox: "black" | "transparent" (the card/theme shows through) |
//              "blur" (a blurred, dimmed copy of the same photo, from its thumbnail)
// Slideshows: a card's options.fit / options.letterbox override the global
// settings photos.fit / photos.letterbox (app.js passes them as ctx.photos).
// The image view (also charts, diagrams) ignores the globals: its own options
// only, defaulting to contain with no fill, as in v0.
import { h, toStr, isObj } from './util.js';

export const FITS = ['cover', 'contain'];
// The image view keeps taking any CSS object-fit value.
export const OBJECT_FITS = ['cover', 'contain', 'fill', 'none', 'scale-down'];
export const LETTERBOXES = ['black', 'transparent', 'blur'];

const pick = (allowed, ...vals) => vals.find((v) => allowed.includes(v));

export const SLIDESHOW_DEFAULTS = { fit: 'cover', letterbox: 'black' };
// letterbox "none": no fill and no card marking (the v0 image view).
export const IMAGE_DEFAULTS = { fit: 'contain', letterbox: 'none' };

/** -> {fit, letterbox, boxed}; boxed = the fit can leave empty space to fill.
 *  Card options, then `photos` (the global settings; null for none), then `dflt`. */
export function photoMode(cardOpts, photos, fits = FITS, dflt = SLIDESHOW_DEFAULTS) {
  const o = isObj(cardOpts) ? cardOpts : {};
  const g = isObj(photos) ? photos : {};
  const fit = pick(fits, o.fit, g.fit) || dflt.fit;
  const letterbox = pick(LETTERBOXES, o.letterbox, g.letterbox) || dflt.letterbox;
  return { fit, letterbox, boxed: fit !== 'cover' && fit !== 'fill' };
}

/** url with its ?size= set (album media: screen | thumb | original). */
export function sizedUrl(url, size) {
  url = toStr(url);
  if (!url) return '';
  const q = url.indexOf('?');
  const path = q < 0 ? url : url.slice(0, q);
  const parts = (q < 0 ? '' : url.slice(q + 1)).split('&').filter((p) => p && !p.startsWith('size='));
  parts.push('size=' + size);
  return path + '?' + parts.join('&');
}

/** The small copy used for the blurred letterbox: album media has one; any other
 *  URL is used as it is. */
export function thumbUrl(url) {
  url = toStr(url);
  return url.startsWith('/media/') ? sizedUrl(url, 'thumb') : url;
}

export const cssUrl = (u) => 'url("' + u.replace(/["\\\n\r\f]/g, (c) => '\\' + c.charCodeAt(0).toString(16) + ' ') + '")';

/**
 * Dress `layer` (a positioned box) for `mode`: a black fill, nothing, or a blurred
 * backdrop of `thumb` as its first child (styled by .slide-backdrop in base.css).
 * The photo itself goes on a later child, above the backdrop.
 */
export function applyLetterbox(layer, mode, thumb) {
  const boxed = mode.boxed && mode.letterbox !== 'transparent' && mode.letterbox !== 'none';
  layer.style.backgroundColor = boxed ? '#000' : '';
  let bd = layer.firstChild && layer.firstChild.className === 'slide-backdrop' ? layer.firstChild : null;
  if (!(mode.boxed && mode.letterbox === 'blur') || !thumb) {
    if (bd) layer.removeChild(bd);
    return;
  }
  if (!bd) {
    bd = h('div', 'slide-backdrop');
    if (layer.firstChild) layer.insertBefore(bd, layer.firstChild);
    else layer.appendChild(bd);
  }
  const bg = cssUrl(thumb);
  if (bd.style.backgroundImage !== bg) bd.style.backgroundImage = bg;
}

/** Tell the card frame about the letterbox (data-letterbox, only while the fit
 *  leaves empty space) so CSS can let a see-through letterbox show the card's own
 *  glass, or the dashboard on a bare one. mode null clears it. */
export function markCard(el, mode) {
  const c = el && typeof el.closest === 'function' ? el.closest('.card') : null;
  if (!c) return;
  if (mode && mode.boxed && mode.letterbox !== 'none') c.dataset.letterbox = mode.letterbox;
  else delete c.dataset.letterbox;
}
