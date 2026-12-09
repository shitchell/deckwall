// html view: a string rendered in <iframe sandbox="allow-scripts" srcdoc>,
// with the active theme's variables injected as :root{--…}. Never
// allow-same-origin: the frame cannot reach the app, its cookies or its API.
import { h, toStr } from './util.js';

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = [];

// The theme variables base.css defines (v0 plan §1.10).
export const THEME_VARS = [
  '--bg', '--fg', '--muted', '--accent', '--ok', '--warn', '--bad',
  '--card-bg', '--card-fg', '--card-radius', '--card-pad', '--gap',
  '--font', '--font-mono', '--title-size', '--chip-size', '--chip-bg', '--shadow', '--transition',
];

// First element in <head>: the frame may run its own inline script/style and
// show images, but cannot fetch, submit forms or load other resources.
export const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: https: http:; font-src data:; connect-src 'none'; form-action 'none'";

const NAME_RE = /^--[A-Za-z0-9_-]+$/;
// A value can't close the <style> element or the :root rule.
const cleanValue = (v) => toStr(v).replace(/[<>{};]/g, '').trim();

export function buildSrcdoc(html, vars) {
  const decls = Object.entries(vars || {})
    .filter(([k, v]) => NAME_RE.test(k) && cleanValue(v) !== '')
    .map(([k, v]) => `${k}:${cleanValue(v)};`)
    .join('');
  return (
    `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8">` +
    `<style>:root{${decls}}html,body{margin:0;background:transparent;color:var(--card-fg,var(--fg));` +
    'font-family:var(--font,sans-serif)}</style></head><body>' +
    toStr(html) +
    '</body></html>'
  );
}

// The theme variables as currently computed on :root (theme + dashboard rules).
export function readThemeVars() {
  const cs = getComputedStyle(document.documentElement);
  const out = {};
  for (const k of THEME_VARS) {
    const v = cs.getPropertyValue(k).trim();
    if (v) out[k] = v;
  }
  return out;
}

const last = new WeakMap();

function render(el, data) {
  const doc = buildSrcdoc(data, readThemeVars());
  let frame = el.firstChild && el.firstChild.tagName === 'IFRAME' ? el.firstChild : null;
  if (frame && last.get(el) === doc) return; // unchanged: don't reload the frame
  if (!frame) {
    frame = h('iframe', 'view-html');
    frame.setAttribute('sandbox', 'allow-scripts');
    Object.assign(frame.style, { border: '0', width: '100%', height: '100%', display: 'block', background: 'transparent' });
    el.replaceChildren(frame);
  }
  last.set(el, doc);
  frame.srcdoc = doc;
}

function destroy(el) {
  last.delete(el);
}

export default { render, update: render, destroy };
