// bignum view: a number, string or {value, label, unit}.
import { h, toStr, opts, isObj, fitFontSize } from './util.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['unit', 'label'];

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
  // Shrink to fit the card: the unit is drawn at 0.45em after a 0.2em gap.
  const chars = b.value.length + (unit ? 0.2 + unit.length * 0.45 : 0);
  value.style.fontSize = fitFontSize(chars, 'var(--font-size-display)', label ? '60cqh' : '80cqh');
  el.replaceChildren(root);
}

export default { render, update: render };
