// html view: a string rendered in <iframe sandbox="allow-scripts" srcdoc>,
// with the active theme's variables injected as :root{--…}. Never
// allow-same-origin: the frame cannot reach the app, its cookies or its API.
// The frame also gets the card's clock/units prefs and `window.units` (units.js,
// inlined from its source; see frameUnits/fillFrame below):
//   <span data-temp="52" data-from="F"></span>  -> "11°" (metric) / "52°" (imperial)
//   data-time / data-date: an ISO string, epoch seconds, or "now" (ticks)
//   data-speed / data-precip / data-distance; optional data-from and data-variant
//   units.format(kind, value, from, variant), units.prefs, units.fill()
// A prefs change changes the srcdoc, so the frame reloads.
import { h, toStr } from './util.js';
import { createUnits, prefsOf } from '../units.js';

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

// JSON safe inside an inline <script>: no "<" (so no </script>), as \u003c.
export function scriptJSON(v) {
  return JSON.stringify(v ?? null).replace(/</g, '\\u003c');
}

// In the frame: the units instance with the card's prefs as its system, and a
// format(kind, value, from, variant) bound to them. Runs from its source text alone.
export function frameUnits(u, prefs) {
  u.setSystem(prefs);
  const fmt = u.format;
  return Object.assign(u, {
    prefs: u.system(),
    format: (kind, value, from = null, variant = null) => fmt(kind, value, null, from, variant),
  });
}

// In the frame: fill every data-<kind> element (kinds: time, date, temp, speed, precip,
// distance) with u.format; "now" (time/date) is the current time, re-filled on the
// minute, or each second when a "now" element has data-variant="seconds". Exposes
// u.fill() for frame scripts that add elements. Runs from its source text alone.
export function fillFrame(u) {
  const KINDS = ['time', 'date', 'temp', 'speed', 'precip', 'distance'];
  const NUM = /^-?[0-9]+(\.[0-9]+)?$/;
  let timer = null;
  function fill() {
    let tick = 0;
    for (const kind of KINDS) {
      for (const el of document.querySelectorAll(`[data-${kind}]`)) {
        const raw = el.getAttribute(`data-${kind}`);
        const variant = el.getAttribute('data-variant') || null;
        let v = raw;
        if (kind === 'time' || kind === 'date') {
          if (raw === 'now') {
            v = Math.floor(Date.now() / 1000);
            const each = variant === 'seconds' ? 1000 : 60000;
            tick = tick ? Math.min(tick, each) : each;
          } else if (NUM.test(raw)) v = Number(raw);
        }
        const out = u.format(kind, v, el.getAttribute('data-from') || null, variant);
        el.textContent = out === v ? raw : String(out);
      }
    }
    if (tick && timer === null) {
      timer = setTimeout(() => {
        timer = null;
        fill();
      }, tick - (Date.now() % tick));
    }
  }
  u.fill = fill;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fill);
  else fill();
}

// The frame's one inline script (in <head>, so the body's scripts can use `units`).
function unitsScript(prefs) {
  return (
    `<script>window.units=(${frameUnits.toString()})((${createUnits.toString()})(),${scriptJSON(prefs)});` +
    `(${fillFrame.toString()})(window.units);</script>`
  );
}

export function buildSrcdoc(html, vars, prefs = null) {
  const decls = Object.entries(vars || {})
    .filter(([k, v]) => NAME_RE.test(k) && cleanValue(v) !== '')
    .map(([k, v]) => `${k}:${cleanValue(v)};`)
    .join('');
  return (
    `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8">` +
    unitsScript(prefs) +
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

function render(el, data, card, ctx) {
  // The prefs are in the srcdoc, so a prefs change reloads the frame (the check below).
  const doc = buildSrcdoc(data, readThemeVars(), prefsOf(ctx));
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
