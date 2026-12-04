// image view: a URL or {src, fit}. fit (or options.fit) is an object-fit value.
import { h, toStr, opts, isObj } from './util.js';

function render(el, data, card) {
  const src = toStr(isObj(data) ? data.src : data);
  const fit = (isObj(data) && data.fit) || opts(card).fit || 'contain';
  let img = el.firstChild && el.firstChild.tagName === 'IMG' ? el.firstChild : null;
  if (!img) {
    img = h('img', 'view-image');
    img.setAttribute('alt', '');
    Object.assign(img.style, { width: '100%', height: '100%', display: 'block' });
    el.replaceChildren(img);
  }
  img.style.objectFit = toStr(fit);
  if (img.getAttribute('src') !== src) img.setAttribute('src', src);
}

export default { render, update: render };
