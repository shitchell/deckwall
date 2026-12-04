// bignum view: a number, string or {value, label, unit}.
import { h, toStr, opts, isObj } from './util.js';

export function parseBignum(data) {
  if (isObj(data)) return { value: toStr(data.value), label: toStr(data.label), unit: toStr(data.unit) };
  return { value: toStr(data), label: '', unit: '' };
}

function render(el, data, card) {
  const o = opts(card);
  const b = parseBignum(data);
  const root = h('div', 'view-bignum');
  const value = h('div', 'bn-value');
  value.appendChild(h('span', 'bn-num', b.value));
  const unit = b.unit || toStr(o.unit);
  if (unit) value.appendChild(h('span', 'bn-unit', unit));
  root.appendChild(value);
  const label = b.label || toStr(o.label);
  if (label) root.appendChild(h('div', 'bn-label', label));
  el.replaceChildren(root);
}

export default { render, update: render };
