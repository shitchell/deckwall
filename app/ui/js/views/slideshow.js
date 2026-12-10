// slideshow view: album items ({url, name, ...}) shown full-bleed on two
// stacked layers that crossfade via opacity. options:
//   interval="20s", transition="fade" (the only one in v0), duration="1.2s",
//   fit="cover"|"contain", letterbox="black"|"transparent"|"blur" (fit and
//   letterbox default to the global photos.fit / photos.letterbox, ctx.photos;
//   see photo.js), order="sequential"|"shuffle"|"random",
//   caption = a template rendered with {item, data, card, now}.
// Each image is loaded with new Image() and decoded before the crossfade; the
// next one is preloaded. With letterbox="blur" its thumbnail is loaded alongside
// and drawn, blurred, under the photo inside the same slide layer, so the two
// crossfade together (the layer is composited; the blur is painted into it once).
// Broken photos are skipped, and a watchdog (max(interval, 30s)) unsticks a
// load that never settles. Each card instance owns its timers; destroy(el) (or
// the root leaving the DOM, noticed at the next tick) stops them.
import { render as renderTemplate } from '../template.js';
import { h, toStr, opts, parseDuration, isObj, subContext } from './util.js';
import { photoMode, sizedUrl, cssUrl, applyLetterbox, markCard } from './photo.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['interval', 'transition', 'duration', 'fit', 'letterbox', 'order', 'caption'];

export { cssUrl };
const itemUrl = (item) => toStr(isObj(item) ? item.url : item);
export const screenUrl = (item) => sizedUrl(itemUrl(item), 'screen');
const thumbOf = (item) => sizedUrl(itemUrl(item), 'thumb');

// Picks the next index for an order mode. peek() always equals the next next().
export class Sequencer {
  constructor(n, order = 'sequential', rand = Math.random) {
    this.n = n;
    this.order = order;
    this.rand = rand;
    this.cur = -1;
    this.queue = [];
    this.pending = null;
  }

  resize(n) {
    this.n = n;
    if (this.cur >= n) this.cur = -1;
    this.queue = this.queue.filter((i) => i < n);
    this.pending = null;
  }

  peek() {
    if (this.n <= 0) return -1;
    if (this.pending !== null) return this.pending;
    let v;
    if (this.order === 'random') {
      if (this.n === 1 || this.cur < 0) v = Math.floor(this.rand() * this.n);
      else {
        v = Math.floor(this.rand() * (this.n - 1));
        if (v >= this.cur) v += 1;
      }
    } else if (this.order === 'shuffle') {
      if (!this.queue.length) this.queue = this.shuffled();
      v = this.queue[0];
    } else v = (this.cur + 1) % this.n;
    this.pending = Math.min(v, this.n - 1);
    return this.pending;
  }

  next() {
    const v = this.peek();
    if (this.order === 'shuffle' && this.queue.length) this.queue.shift();
    this.pending = null;
    this.cur = v;
    return v;
  }

  shuffled() {
    const a = [];
    for (let i = 0; i < this.n; i++) a.push(i);
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    // Don't show the same photo twice across a cycle boundary.
    if (a.length > 1 && a[0] === this.cur) [a[0], a[1]] = [a[1], a[0]];
    return a;
  }
}

const states = new WeakMap();
const WATCHDOG_MIN = 30000;

function loadImage(url) {
  const img = new Image();
  img.src = url;
  return img;
}

// The photo, plus its thumbnail when the letterbox is a blurred copy.
function loadPhoto(st, item) {
  const url = screenUrl(item);
  const thumb = st.mode.boxed && st.mode.letterbox === 'blur' ? thumbOf(item) : '';
  return { url, thumb, img: loadImage(url), thumbImg: thumb ? loadImage(thumb) : null };
}

// Resolves once the image is decoded (so the crossfade doesn't jank), rejects
// when it fails to load.
function ready(img) {
  if (typeof img.decode === 'function') return img.decode();
  if (img.complete) return img.naturalWidth ? Promise.resolve() : Promise.reject(new Error('load failed'));
  return new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
  });
}

// A slide layer (crossfaded via opacity) holding the photo, and under it the
// letterbox backdrop when there is one (applyLetterbox).
function makeLayer(st) {
  const l = h('div', 'slide');
  Object.assign(l.style, {
    position: 'absolute',
    inset: '0',
    overflow: 'hidden',
    opacity: '0',
    transition: `opacity ${st.duration}ms ease-in-out`,
  });
  const photo = h('div', 'slide-photo');
  Object.assign(photo.style, {
    position: 'absolute',
    inset: '0',
    backgroundSize: st.mode.fit,
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  });
  l.appendChild(photo);
  return l;
}

function schedule(st) {
  clearTimeout(st.timer);
  st.timer = setTimeout(() => {
    st.timer = null;
    if (st.dead) return;
    if (st.root.isConnected === false) return stop(st); // card removed without destroy()
    advance(st);
  }, st.interval);
}

function advance(st) {
  if (st.dead) return;
  const idx = st.seq.next();
  if (idx < 0) return; // no items: update() restarts us
  const item = st.items[idx];
  const url = screenUrl(item);
  const gen = ++st.gen;
  const p = st.pre && st.pre.url === url ? st.pre : loadPhoto(st, item);
  st.pre = null;
  const settle = () => {
    clearTimeout(st.watchdog);
    st.watchdog = null;
  };
  const ok = () => {
    if (st.dead || gen !== st.gen) return;
    settle();
    st.failures = 0;
    show(st, item, p);
    const nxt = st.seq.peek();
    if (nxt >= 0 && nxt !== idx) st.pre = loadPhoto(st, st.items[nxt]); // reused by the next advance
    if (st.items.length > 1) schedule(st);
  };
  const failed = () => {
    if (st.dead || gen !== st.gen) return;
    settle();
    st.gen += 1; // ignore a late load/decode of this image
    st.failures += 1;
    // Skip a broken photo straight away; when every photo in a row has failed,
    // wait a full interval before trying again (no tight loop).
    if (st.failures < st.items.length) advance(st);
    else {
      st.failures = 0;
      schedule(st);
    }
  };
  // Stall watchdog: a load that never settles must not freeze the show.
  clearTimeout(st.watchdog);
  st.watchdog = setTimeout(failed, Math.max(st.interval, WATCHDOG_MIN));
  // A missing thumbnail only costs the blur (the backdrop stays black), never the photo.
  const thumbReady = p.thumbImg ? ready(p.thumbImg).catch(() => {}) : null;
  ready(p.img).then(() => thumbReady, null).then(ok, failed);
}

function show(st, item, p) {
  const back = st.layers[1 - st.front];
  const front = st.layers[st.front];
  applyLetterbox(back, st.mode, p.thumb);
  back.lastChild.style.backgroundImage = p.url ? cssUrl(p.url) : 'none';
  back.style.opacity = '1';
  front.style.opacity = '0';
  st.front = 1 - st.front;
  if (st.caption) {
    st.captionEl.textContent = renderTemplate(st.caption, subContext(st.ctx, { item, data: st.items, card: st.card, now: Date.now() / 1000 }));
  }
}

function stop(st) {
  st.dead = true;
  clearTimeout(st.timer);
  clearTimeout(st.watchdog);
  st.timer = null;
  st.watchdog = null;
  st.pre = null;
}

function render(el, data, card, ctx) {
  destroy(el);
  const o = opts(card);
  const items = Array.isArray(data) ? data : [];
  const st = {
    card,
    ctx, // the card context: its clock/units prefs reach the caption
    items,
    interval: Math.max(1000, parseDuration(o.interval, 20000)),
    duration: o.transition === 'none' ? 0 : parseDuration(o.duration, 1200),
    mode: photoMode(o, ctx && ctx.photos),
    caption: typeof o.caption === 'string' ? o.caption : '',
    seq: new Sequencer(items.length, o.order || 'sequential'),
    front: 0,
    gen: 0,
    failures: 0,
    pre: null,
    timer: null,
    watchdog: null,
    dead: false,
  };
  st.root = h('div', 'view-slideshow');
  Object.assign(st.root.style, { position: 'relative', width: '100%', height: '100%', overflow: 'hidden' });
  st.layers = [makeLayer(st), makeLayer(st)];
  st.root.appendChild(st.layers[0]);
  st.root.appendChild(st.layers[1]);
  if (st.caption) {
    st.captionEl = h('div', 'caption');
    Object.assign(st.captionEl.style, { position: 'absolute', left: '0', right: '0', bottom: '0' });
    st.root.appendChild(st.captionEl);
  }
  el.replaceChildren(st.root);
  markCard(el, st.mode);
  states.set(el, st);
  advance(st);
}

// New album listing: keep the current photo and timer, just swap the items.
// Changed options (interval, fit, caption, ...) or global photos settings restart
// the show.
function update(el, data, card, ctx) {
  const st = states.get(el);
  const o = opts(card);
  if (!st || st.dead || JSON.stringify(opts(st.card)) !== JSON.stringify(o)
    || JSON.stringify(st.mode) !== JSON.stringify(photoMode(o, ctx && ctx.photos))) return render(el, data, card, ctx);
  const wasEmpty = st.items.length === 0;
  st.items = Array.isArray(data) ? data : [];
  st.card = card;
  st.ctx = ctx;
  st.seq.resize(st.items.length);
  if (wasEmpty) advance(st);
  else if (st.items.length > 1 && !st.timer) schedule(st);
}

function destroy(el) {
  const st = states.get(el);
  if (st) stop(st);
  markCard(el, null);
  states.delete(el);
}

export default { render, update, destroy };
