// sparkline view: an array of numbers or {t, v}, drawn as inline SVG. The last
// value is shown above the line unless options.showValue is false.
import { h, toStr, opts, isObj } from './util.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['showValue', 'unit', 'strokeWidth'];

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 100;
const H = 30;

const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const fmt = (n) => String(+n.toFixed(2));

// -> [[x, v]]; x is `t` when every point has a numeric t, else the index.
export function sparkPoints(data) {
  if (!Array.isArray(data)) return [];
  const useT = data.length > 0 && data.every((d) => isObj(d) && Number.isFinite(num(d.t)));
  const out = [];
  data.forEach((d, i) => {
    const v = num(isObj(d) ? d.v : d);
    if (Number.isFinite(v)) out.push([useT ? num(d.t) : i, v]);
  });
  return out;
}

// Path data for the points inside a w×h box with `pad` margin, y pointing up.
export function sparkPath(data, w = W, h = H, pad = 1) {
  const pts = sparkPoints(data);
  if (!pts.length) return { d: '', min: null, max: null, last: null };
  // Plain loops, not Math.min(...xs): spreading a long array can overflow the stack.
  let [x0, x1, min, max] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, v] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const last = pts[pts.length - 1][1];
  const mid = h / 2;
  if (x0 === x1) return { d: `M${fmt(pad)},${fmt(mid)}L${fmt(w - pad)},${fmt(mid)}`, min, max, last };
  const sx = (x) => pad + ((x - x0) / (x1 - x0)) * (w - 2 * pad);
  const sy = (v) => (max === min ? mid : h - pad - ((v - min) / (max - min)) * (h - 2 * pad));
  const d = pts.map((p, i) => (i ? 'L' : 'M') + fmt(sx(p[0])) + ',' + fmt(sy(p[1]))).join('');
  return { d, min, max, last };
}

function render(el, data, card) {
  const o = opts(card);
  const r = sparkPath(data, W, H, 1);
  const root = h('div', 'view-sparkline');
  Object.assign(root.style, { display: 'flex', flexDirection: 'column', height: '100%' });
  if (o.showValue !== false && r.last !== null) root.appendChild(h('div', 'sl-value', toStr(r.last) + toStr(o.unit)));
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'sl-svg');
  svg.style.flex = '1';
  svg.style.width = '100%';
  svg.style.minHeight = '0';
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', r.d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'var(--accent, currentColor)');
  path.setAttribute('stroke-width', toStr(o.strokeWidth ?? 2));
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.appendChild(path);
  root.appendChild(svg);
  el.replaceChildren(root);
}

export default { render, update: render };
