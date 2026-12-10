// stack view: one section per element of an array, each a markdown header over a child
// view of that element's data, e.g. one "Chats ∙ 3" / "Emails ∙ 12" section per entry
// of a plugin's `sources` (docs/satellites.md). The number of sections follows the data.
//   options.each      a dotted path over the card context (e.g. "data.sources") to an array
//   options.divider   true draws a rule (hr.stack-divider) between sections
//   options.section   {header, view, data, options, empty}:
//     header   a markdown template rendered with the card context plus {item, index}
//              (item = the element), via the safe markdown renderer; absent: no header
//     view     the child view (any registered view but stack: one level of nesting)
//     data     a dotted path on the element ("item.items" or "items"); absent: the element
//     options  the child view's options (e.g. a table's columns and sort)
//     empty    text shown in place of the child view when its data has no rows
// Each child renders into div.stack-body[data-scope], the full path of its data from the
// card context ("data.sources.1.items"), so a touched row's data-item resolves inside its
// own section (gestures.js scopeData), and items.on / items.detail rules see that row.
import { h, toStr, opts, isObj, getPath, itemsOf } from './util.js';
import { render as renderTemplate, nowInterval } from '../template.js';
import { prefsOf, resolvePrefs } from '../units.js';
import { renderMarkdown } from '../markdown.js';
import { views } from './index.js'; // a cycle (index imports this module); read only at render time

// The options this view reads (the settings card form has a field for each: a test,
// tests/js/cardform.test.mjs, checks spec/schemas/cards.json and this file's code against it).
export const OPTION_KEYS = ['each', 'divider', 'section'];
export const SECTION_KEYS = ['header', 'view', 'data', 'options', 'empty'];

const NAME = 'stack';

function viewOf(name) {
  if (name === NAME) return null;
  const mod = Object.prototype.hasOwnProperty.call(views, name) ? views[name] : null;
  if (!mod) return null;
  return typeof mod.render === 'function' ? mod : mod.default || null;
}

// "item.items" | "items" -> "items"; "item" | "" | absent -> "" (the element itself).
function relPath(p) {
  const s = typeof p === 'string' ? p.trim() : '';
  if (s === 'item') return '';
  return s.startsWith('item.') ? s.slice(5) : s;
}

function sectionSpec(o) {
  return isObj(o.section) ? o.section : {};
}

// The child view's card: the section's view and options, with the stack card's id and
// `items` (so items.detail / expand work on a section's rows, keyed by their data-key).
function childCard(card, sec) {
  return { id: card?.id ?? null, view: toStr(sec.view), options: isObj(sec.options) ? sec.options : {}, items: card?.items };
}

function runDestroys(el) {
  const fns = el.__stackDestroy || [];
  el.__stackDestroy = [];
  for (const f of fns) {
    try {
      f();
    } catch (e) {
      console.error('stack: child destroy failed', e);
    }
  }
}

function render(el, data, card, ctx) {
  runDestroys(el);
  const o = opts(card);
  const sec = sectionSpec(o);
  // A section's own options.clock/units win over the card's prefs (section > card >
  // settings > default), for its header and its child view alike.
  const prefs = resolvePrefs(isObj(sec.options) ? sec.options : null, prefsOf(ctx));
  const childCtx = { ...ctx, prefs };
  const base = { ui: {}, ...childCtx, data, card: ctx?.card ?? { id: card?.id ?? null, title: card?.title ?? null }, now: ctx?.now ?? Date.now() / 1000 };
  const each = typeof o.each === 'string' ? o.each : '';
  const list = each ? getPath(base, each) : undefined;
  const rel = relPath(sec.data);
  const child = childCard(card, sec);
  const view = viewOf(child.view);
  const root = h('div', 'view-stack');
  const destroys = [];
  (Array.isArray(list) ? list : []).forEach((item, index) => {
    if (index && o.divider === true) root.appendChild(h('hr', 'stack-divider'));
    const section = h('section', 'stack-section');
    section.setAttribute('data-section', String(index));
    if (typeof sec.header === 'string' && sec.header) {
      const head = h('div', 'stack-header markdown');
      head.appendChild(renderMarkdown(renderTemplate(sec.header, { ...base, item, index })));
      section.appendChild(head);
    }
    const value = rel ? getPath(item, rel) : item;
    const rows = Array.isArray(value) || (isObj(value) && Array.isArray(value.items)) ? itemsOf(value) : null;
    if (rows && !rows.length && sec.empty) {
      section.appendChild(h('div', 'stack-empty', sec.empty));
    } else {
      const body = h('div', 'stack-body');
      body.setAttribute('data-scope', rel ? `${each}.${index}.${rel}` : `${each}.${index}`);
      if (!view) {
        body.textContent = child.view === NAME ? 'a stack section cannot hold a stack' : `unknown view: ${child.view}`;
      } else {
        try {
          const out = view.render(body, value ?? null, child, childCtx);
          if (typeof view.destroy === 'function') destroys.push(() => view.destroy(body));
          if (typeof out === 'function') destroys.push(out);
          else if (out && typeof out.destroy === 'function') destroys.push(() => out.destroy());
        } catch (e) {
          console.error(`card ${card?.id}: stack section ${index} (${child.view}) failed`, e);
          body.textContent = `error: ${e.message}`;
        }
      }
      section.appendChild(body);
    }
    root.appendChild(section);
  });
  const top = el.scrollTop;
  el.replaceChildren(root);
  el.scrollTop = top;
  el.__stackDestroy = destroys;
}

function destroy(el) {
  runDestroys(el);
}

/** As fast as the child view's own tick (e.g. a table with an `ago` column) or the header's `now`. */
function tick(card) {
  const sec = sectionSpec(opts(card));
  const view = viewOf(toStr(sec.view));
  const a = typeof view?.tick === 'function' ? view.tick(childCard(card, sec)) || 0 : 0;
  const b = nowInterval(typeof sec.header === 'string' ? sec.header : '');
  return a && b ? Math.min(a, b) : a || b;
}

export default { render, update: render, destroy, tick };
