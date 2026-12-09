// image view: a URL or {src, fit}. fit is a CSS object-fit value (cover, contain,
// fill, none, scale-down; default contain); data.fit wins over options.fit.
// options.letterbox fills the empty space a fitted picture leaves: black |
// transparent | blur (photo.js); unset = no fill, as in v0. The global photos.*
// settings are for slideshows only: this view also shows charts and diagrams,
// where cropping is wrong.
import { h, toStr, opts, isObj } from './util.js';
import { photoMode, thumbUrl, applyLetterbox, markCard, OBJECT_FITS, IMAGE_DEFAULTS } from './photo.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['fit', 'letterbox'];

function render(el, data, card) {
  const src = toStr(isObj(data) ? data.src : data);
  const o = opts(card);
  const fit = (isObj(data) && data.fit) || o.fit;
  const mode = photoMode({ fit, letterbox: o.letterbox }, null, OBJECT_FITS, IMAGE_DEFAULTS);
  let box = el.firstChild && el.firstChild.className === 'view-photo' ? el.firstChild : null;
  let img;
  if (box) img = box.lastChild;
  else {
    box = h('div', 'view-photo');
    Object.assign(box.style, { position: 'relative', width: '100%', height: '100%', overflow: 'hidden' });
    img = h('img', 'view-image');
    img.setAttribute('alt', '');
    Object.assign(img.style, { position: 'relative', width: '100%', height: '100%', display: 'block' });
    box.appendChild(img);
    el.replaceChildren(box);
  }
  applyLetterbox(box, mode, thumbUrl(src));
  markCard(el, mode);
  img.style.objectFit = mode.fit;
  if (img.getAttribute('src') !== src) img.setAttribute('src', src);
}

function destroy(el) {
  markCard(el, null);
}

export default { render, update: render, destroy };
