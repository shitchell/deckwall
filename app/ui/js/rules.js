// Rule specs: "last matching `when` wins" settings (spec: spec/expr.md, "Rules").
// The Python twin is app/rules.py; both pass spec/rules-vectors.json.
import { matches } from './expr.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function elements(spec) {
  if (spec === null || spec === undefined) return [];
  return Array.isArray(spec) ? spec : [spec];
}

const elMatches = (el, ctx) => !isObj(el) || matches(el.when, ctx);

function value(el) {
  if (!isObj(el)) return el;
  if (Object.prototype.hasOwnProperty.call(el, 'value')) return el.value;
  const { when, ...rest } = el;
  return rest;
}

/** All matching elements (raw, `when` included), in order. */
export function matching(spec, ctx) {
  return elements(spec).filter((el) => elMatches(el, ctx));
}

/** Index of the winning (last matching) element, or null. */
export function explain(spec, ctx) {
  let win = null;
  elements(spec).forEach((el, i) => { if (elMatches(el, ctx)) win = i; });
  return win;
}

/** The value of the last matching element, or `default`. */
export function resolve_value(spec, ctx, dflt = null) {
  const i = explain(spec, ctx);
  return i === null ? dflt : value(elements(spec)[i]);
}

/** Shallow merge, in order, of every matching element whose value is an object. */
export function resolve_merge(spec, ctx) {
  const out = {};
  for (const el of matching(spec, ctx)) {
    const v = value(el);
    if (!isObj(v)) continue;
    // defineProperty, not assignment: a `__proto__` key stays an own data property
    // (as in Python) instead of replacing the prototype.
    for (const k of Object.keys(v)) {
      Object.defineProperty(out, k, { value: v[k], writable: true, enumerable: true, configurable: true });
    }
  }
  return out;
}
