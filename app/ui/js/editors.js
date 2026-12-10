// Shared editors for schema forms (graphical config, Phase 2; design:
// docs/plans/2026-12-08-graphical-config-design.md). schemaform.js dispatches these
// schema types here: expr, template, rule, mergeRule, action, sourceAction, gesture,
// icon, sort, boolOrNumber, textOrJson, textOrList, themeVars, layouts (and the internal
// gestureSpec). Each widget is a function
// (host, node, path, opt) -> Element, where `host` is the form's toolkit (see
// schemaform.js makeHost): get/set the value at a path, emit() after an edit, render()
// after a structural one, build() a sub-schema, leaf() a registry.control() field,
// check() an input that can hold a rejected edit (so invalid() sees it), watch() a
// function to re-run after every edit (the "now" marks), and `context`.
// The pure helpers (exported) are unit-tested on their own.
// Plain DOM, textContent only, no libraries, Chromium 106.
//
// VALUE SHAPES (every shape the docs allow round-trips; an untouched value is never
// rewritten):
//   expr         a string; '' / unset = always
//   template     a string, never trimmed
//   icon         a string (an ICON_NAMES name, or any text: an emoji)
//   rule         a plain value, or a list of plain values, {when?, value} and
//                {when?, ...keys} objects (the last match wins)
//   mergeRule    an object, or a list of {when?, prop: value, ...} (or {when?, value: {}})
//   action       a string action, an object action, or a list of them (run in order)
//   sourceAction {builtin} | {url, method?, headers?, body?} | {plugin}, each with an
//                optional refresh: false
//   gesture      a list of {gesture, when?, do}; gesture is "tap" or {type, dir?, zone?,
//                fingers?}
//   sort         {by, desc?, as?} or a list of them
//   boolOrNumber true, false or a number (a table column's `drop`: true or a priority)
//   textOrJson   unset, a string (sent as text) or any other JSON value (a webhook's body)
//   textOrList   a template string, or a list of template strings (a command's cmd)
//   themeVars    {--name: value} (a theme's vars)
//   layouts      a dashboard's layouts: shown, never edited (edit mode places the cards)
import * as registry from './registry.js';
import { parse, evaluate } from './expr.js';
import { explain, matching } from './rules.js';
import { check as templateCheck, render as templateRender } from './template.js';
import { ICON_NAMES, iconElement } from './icons.js';
import { sortErrors } from './sorting.js';

export const WIDGET_TYPES = ['expr', 'template', 'code', 'rule', 'mergeRule', 'action', 'sourceAction', 'gesture', 'icon', 'sort', 'boolOrNumber',
  'textOrJson', 'textOrList', 'themeVars', 'layouts'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'role' || k === 'title' || k === 'list') node.setAttribute(k, v);
    else node[k] = v;
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}

/**
 * A row of extra tools under a registry field's inputs. Not inside .field-input: the
 * field's setValue() rebuilds that box.
 */
function toolsBar(f) {
  const bar = el('div', { class: 'sf-field-tools' });
  const before = f.querySelector('.field-help') || f.querySelector('.field-error');
  if (before && before.parentNode === f) f.insertBefore(bar, before);
  else f.append(bar);
  return bar;
}

const btn = (cls, text, onclick, title) => el('button', { type: 'button', class: `sf-btn ${cls}`, text, onclick, title, 'aria-label': title });

// ------------------------------------------------------------------ expr

/** The `when` keys (docs/config.md "Rules and `when`"), for the "keys you can use" hint. */
export const CONTEXT_KEYS = [
  ['time.hour, time.minute', 'local time'],
  ['time.dow', '0 = Sunday … 6'],
  ['time.weekday', 'Monday to Friday'],
  ['time.date', 'YYYY-MM-DD'],
  ['orientation', "'landscape' or 'portrait'"],
  ['screen.on, screen.dashboard, screen.focus', 'screen state'],
  ['dashboard.id', 'the dashboard on screen'],
  ['settings.clock, settings.units', "the system's 24h/12h and metric/imperial"],
  ['battery, charging, online', "the screen's last report"],
  ['node.NAME.online', 'a paired satellite'],
  ['ui.focused, ui.KEY', 'browser side: a card is focused; keys set by set/toggle'],
  ['card.id, card.focused, data, item', 'in a card (gestures, styles)'],
  ['gesture.type, gesture.dir, gesture.zones', 'in gesture rules'],
];

/** null when `s` is a valid `when` ('' and unset mean always), else the parse error. */
export function exprProblem(s) {
  if (s === undefined || s === null || s === '') return null;
  try {
    parse(String(s));
    return null;
  } catch (e) {
    return `invalid expression: ${e.message}${e.pos !== undefined ? ` (at ${e.pos})` : ''}`;
  }
}

/** "now: true/false" for `when` in `ctx`, or null when it can't say (no context, bad expr). */
export function exprNow(when, ctx) {
  if (!ctx) return null;
  if (when === undefined || when === null || when === '') return 'always';
  try {
    return evaluate(String(when), ctx) ? 'true' : 'false';
  } catch {
    return null;
  }
}

/** Add `snippet` to the condition `cur` with &&, bracketing an `||` in `cur`. */
export function addCondition(cur, snippet) {
  const c = String(cur ?? '').trim();
  if (!c) return snippet;
  return `${/\|\|/.test(c) ? `(${c})` : c} && ${snippet}`;
}

/** Condition snippets for gesture rules' `when` (zones, focus, cards). */
export const GESTURE_SNIPPETS = [
  ['card.id', 'on a card'],
  ['!card.id', 'not on a card'],
  ["'empty' in gesture.zones", 'on empty space'],
  ['card.focused', 'on the focused card'],
  ['ui.focused', 'a card is focused'],
  ['!ui.focused', 'nothing is focused'],
  ["'left-edge' in gesture.zones", 'from the left edge'],
  ["'right-edge' in gesture.zones", 'from the right edge'],
  ["'top-edge' in gesture.zones", 'from the top edge'],
  ["'bottom-edge' in gesture.zones", 'from the bottom edge'],
];

const whenContext = (host) => {
  const c = host.context.whenContext;
  if (!c) return null;
  try {
    return typeof c === 'function' ? c() : c;
  } catch {
    return null;
  }
};

function keysHint() {
  const d = el('details', { class: 'sf-keys' }, el('summary', { text: 'Keys you can use' }));
  d.addEventListener('toggle', () => {
    if (!d.open || d.querySelector('ul')) return;
    d.append(el('ul', {}, CONTEXT_KEYS.map(([k, what]) => el('li', {}, el('code', { text: k }), ` ${what}`))),
      el('div', { class: 'sf-note', text: "e.g. time.hour >= 22 || time.hour < 7; 'x' in list; a =~ /re/" }));
  });
  return d;
}

/**
 * A `when` field: validated on every keystroke (the parse error shows at once), a
 * "now: true/false" mark against context.whenContext (unless node.now === false), the
 * keys hint, and node.snippets ([[text, label]]) as an "Add a condition…" select.
 * opt.onValue (from rule rows) gets the value instead of the form's state.
 */
export function exprWidget(host, node, path, opt = {}) {
  // A boolean (a menu item's `when: true`) shows as its expression and stays a boolean
  // until edited.
  const cur0 = opt.onValue ? undefined : host.get(path);
  const shownAs = typeof cur0 === 'boolean' ? { initial: String(cur0) } : {};
  const f = host.leaf({ ...node, type: 'string' }, path, {
    ...opt, ...shownAs, controlOpts: { validate: exprProblem, liveErrors: true },
  });
  f.classList.add('sf-expr');
  const bar = toolsBar(f);
  const now = el('span', { class: 'sf-now-expr', hidden: true });
  if (node.now !== false) bar.append(now);
  const update = () => {
    const ctx = node.now === false ? null : whenContext(host);
    const cur = opt.onValue ? f.querySelector('.field-text')?.value : host.get(path);
    const r = exprNow(cur, ctx);
    now.hidden = r === null;
    now.textContent = r === null ? '' : `now: ${r}`;
    now.classList.toggle('sf-true', r === 'true' || r === 'always');
  };
  host.watch(update);
  update();
  if (Array.isArray(node.snippets) && node.snippets.length && !opt.onValue) {
    const sel = el('select', { class: 'sf-snippets', 'aria-label': `${node.label || 'When'}: add a condition` },
      el('option', { value: '', text: 'Add a condition…' }),
      node.snippets.map(([text, label]) => el('option', { value: text, text: label })));
    sel.addEventListener('change', () => {
      if (!sel.value) return;
      const next = addCondition(host.get(path), sel.value);
      sel.value = '';
      host.set(path, next);
      f.setValue(next);
      host.emit();
    });
    bar.append(sel);
  }
  bar.append(keysHint());
  return f;
}

// ------------------------------------------------------------------ template

/** null when `s` is a valid template, else its problems joined. */
export function templateProblem(s) {
  const p = templateCheck(s);
  return p.length ? p.join('; ') : null;
}

/** `tpl` rendered against `sample`, with secrets shown as ‹secret:NAME› (never resolved here). */
export function templatePreview(tpl, sample) {
  const masked = String(tpl ?? '').replace(/\{\{\s*secret\s*:\s*([A-Za-z0-9_.-]+)(?:(?!\}\})[\s\S])*\}\}/g, '‹secret:$1›');
  return templateRender(masked, sample || {});
}

/** A `{{…}}` text field: never trimmed, syntax-checked, with a preview when the form has a sample. */
export function templateWidget(host, node, path, opt = {}) {
  const cur = host.get(path);
  const multiline = node.multiline === true || (typeof cur === 'string' && cur.includes('\n')); // a heredoc, a multi-line toast
  const f = host.leaf({ ...node, type: 'string' }, path, { ...opt, controlOpts: { trim: false, multiline, validate: templateProblem } });
  f.classList.add('sf-template');
  const sample = host.context.templateSample;
  if (!sample) return f;
  const line = el('div', { class: 'sf-preview', hidden: true });
  const update = () => {
    const v = host.get(path);
    const show = typeof v === 'string' && v.includes('{{') && !templateProblem(v);
    line.hidden = !show;
    if (!show) return;
    let ctx = sample;
    try {
      ctx = typeof sample === 'function' ? sample() : sample;
    } catch {
      ctx = {};
    }
    line.textContent = `→ ${templatePreview(v, ctx)}`;
  };
  host.watch(update);
  update();
  f.append(line);
  return f;
}

// ------------------------------------------------------------------ code

/** Multi-line plain text (the `js` action's code): no trim, no template check, no preview. */
export function codeWidget(host, node, path, opt = {}) {
  const f = host.leaf({ ...node, type: 'string' }, path, { ...opt, controlOpts: { multiline: true } });
  f.classList.add('sf-code');
  return f;
}

// ------------------------------------------------------------------ icon

/** A text field plus a grid of the built-in icons (ICON_NAMES); any text (an emoji) works too. */
export function iconWidget(host, node, path, opt = {}) {
  const f = host.leaf({ ...node, type: 'string' }, path, opt);
  f.classList.add('sf-icon');
  const shown = el('span', { class: 'sf-icon-now', 'aria-hidden': 'true' });
  const paint = () => {
    const v = host.get(path);
    shown.replaceChildren(...[iconElement(typeof v === 'string' ? v : '')].filter(Boolean));
  };
  host.watch(paint);
  paint();
  const bar = toolsBar(f);
  bar.append(shown);
  const grid = el('div', { class: 'sf-icon-grid', role: 'listbox', 'aria-label': `${node.label || 'Icon'}: built-in icons` });
  const d = el('details', { class: 'sf-icon-pick' }, el('summary', { text: 'Pick an icon' }), grid);
  d.addEventListener('toggle', () => {
    if (!d.open || grid.firstChild) return;
    for (const name of ICON_NAMES) {
      const b = el('button', { type: 'button', class: 'sf-icon-btn', title: name, 'aria-label': name, 'data-icon': name }, iconElement(name));
      b.addEventListener('click', () => {
        host.set(path, name);
        f.setValue(name);
        host.emit();
      });
      grid.append(b);
    }
  });
  bar.append(d);
  return f;
}

// ------------------------------------------------------------------ rule

/** A rule element's form: 'plain' (a value), 'value' ({when?, value}) or 'keys' ({when?, ...keys}). */
export function ruleForm(item) {
  if (!isObj(item)) return 'plain';
  if (has(item, 'value')) return 'value';
  return Object.keys(item).some((k) => k !== 'when') ? 'keys' : 'value';
}

/** Is `v` a lone rule object ({when, value} or {when, ...keys}) for a rule whose values are `of`? */
export function isRuleObject(v, of = { type: 'json' }) {
  return isObj(v) && has(v, 'when') && !['object', 'map', 'json', 'mergeRule', 'oneOf', 'pluginOptions'].includes(of.type);
}

/** null when `v` can be a {when, ...keys} row's keys: a plain object without `when`/`value`. */
export function keysProblem(v) {
  if (!isObj(v)) return 'must be an object of the rule\'s keys';
  if (has(v, 'when') || has(v, 'value')) return 'edit `when` above; a `value` key would change the rule\'s form';
  return null;
}

/** The value a rule element stands for (as rules.js reads it). */
export function ruleValue(item) {
  const form = ruleForm(item);
  if (form === 'plain') return item;
  if (form === 'value') return item.value;
  const { when, ...rest } = item;
  return rest;
}

/** The plain value "Use a single value" keeps: the first plain element, else the first element's value. */
export function singleFromRules(list) {
  if (!Array.isArray(list)) return list;
  const plain = list.find((x) => ruleForm(x) === 'plain');
  if (plain !== undefined) return plain;
  return list.length ? ruleValue(list[0]) : undefined;
}

/**
 * A `when` field of the rule element at `itemPath`: sets (or with ''/null, removes)
 * `when`, keeping it the element's first key as the docs write it.
 */
function whenField(host, itemPath, problemLabel) {
  return exprWidget(host, { type: 'expr', label: 'When', placeholder: 'always' }, [...itemPath, 'when'], {
    problemLabel,
    onValue: (w) => {
      const cur = host.get(itemPath);
      if (!isObj(cur)) return;
      if (w === null || w === undefined || w === '') delete cur.when;
      else if (has(cur, 'when')) cur.when = w;
      else {
        const rest = { ...cur };
        for (const k of Object.keys(cur)) delete cur[k];
        Object.assign(cur, { when: w }, rest);
      }
      host.emit();
    },
  });
}

/** Which elements apply now: {active: [indexes], merge}. Value specs: the last match; merge: all. */
export function ruleMatches(spec, ctx, merge = false) {
  const items = Array.isArray(spec) ? spec : spec === undefined || spec === null ? [] : [spec];
  if (merge) return items.map((x, i) => (matching([x], ctx).length ? i : -1)).filter((i) => i >= 0);
  const i = explain(items, ctx);
  return i === null ? [] : [i];
}

function verdictText(active, merge, list) {
  if (!active.length) return merge ? 'No rule matches now.' : 'No rule matches now, so the default applies.';
  if (merge) return `Now: ${active.map((i) => `rule ${i + 1}`).join(', ')} merged (later keys win).`;
  const i = active[0];
  return `Now: ${i === 0 && !(isObj(list[0]) && list[0].when) ? 'the first row' : `rule ${i + 1}`} applies.`;
}

/** Marks the rows that apply now (a "now" tag), and a verdict line. */
function nowMarks(host, path, marks, verdict, merge) {
  const update = () => {
    const ctx = whenContext(host);
    const spec = host.get(path);
    if (!ctx || spec === undefined) {
      verdict.hidden = true;
      for (const m of marks) m.now.hidden = true;
      return;
    }
    const list = Array.isArray(spec) ? spec : [spec];
    const active = ruleMatches(list, ctx, merge);
    marks.forEach((m, i) => {
      const on = active.includes(i);
      m.now.hidden = !on;
      m.row.classList.toggle('sf-winner', on);
    });
    verdict.hidden = false;
    verdict.textContent = verdictText(active, merge, list);
  };
  host.watch(update);
  update();
}

/**
 * A value rule spec. A plain value is its leaf's control (node.of) plus "Add rule…";
 * a list is rows: each a `when` and a value (the leaf again), with add, remove, reorder,
 * a "now" mark on the row that wins (rules.explain against context.whenContext) and
 * "Use a single value".
 */
export function ruleWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const of = node.of || { type: 'json' };
  const label = node.label ?? String(path[path.length - 1] ?? '');
  const v = host.get(path);
  const box = el('div', { class: 'sf-rule', 'data-path': p });
  const single = isRuleObject(v, of); // a lone {when, value}: one rule row, no list
  if (!Array.isArray(v) && !single) {
    const f = host.build({ ...of, label, help: node.help, required: node.required }, path, opt);
    const add = btn('sf-mode sf-add-rule', 'Add rule…', () => {
      const cur = host.get(path);
      const seed = cur !== undefined ? cur : node.default !== undefined ? clone(node.default) : of.default;
      host.set(path, seed === undefined ? [{ value: host.blank(of) }] : [seed, { value: clone(seed) }]);
      host.render();
      host.emit();
    }, `${label}: add a rule`);
    (f.querySelector?.('.field-input') || f).append(add);
    box.append(f);
    return box;
  }
  box.classList.add('sf-rule-rows-mode');
  box.append(el('div', { class: 'field-label sf-rule-label', text: label }));
  if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
  box.append(host.errorLine(path), el('div', { class: 'sf-note', text: 'The last row that matches wins.' }));
  const change = (fn) => () => {
    const cur = host.get(path);
    const a = Array.isArray(cur) ? cur : cur !== undefined ? [cur] : [];
    fn(a);
    host.set(path, a);
    host.render();
    host.emit();
  };
  const items = single ? [v] : v;
  const rp = (i) => (single ? path : [...path, i]);
  // "" in a typed row (a duration, a theme…) is a rejected edit, not a value.
  const noEmpty = !['string', 'template', 'json', 'expr', 'icon', 'code'].includes(of.type);
  const marks = [];
  const rows = el('ol', { class: 'sf-rule-rows' });
  items.forEach((item, i) => {
    const form = ruleForm(item);
    const row = el('li', { class: 'sf-rule-row', 'data-index': String(i) });
    const now = el('span', { class: 'sf-now', text: 'now', hidden: true });
    marks.push({ row, now });
    const first = i === 0 && (form === 'plain' || !item.when);
    const head = el('div', { class: 'sf-rule-head' },
      el('span', { class: 'sf-rule-tag', text: first ? 'First' : `Rule ${i + 1}` }), now,
      host.rowButtons(
        change((a) => a.splice(i - 1, 2, a[i], a[i - 1])),
        change((a) => a.splice(i, 2, a[i + 1], a[i])),
        change((a) => a.splice(i, 1)), i, items.length));
    const body = el('div', { class: 'sf-rule-body' });
    const whenLabel = `${label} rule ${i + 1}: When`;
    if (form === 'plain') {
      if (i > 0) {
        // A plain value after the first row: typing a `when` makes it {when, value}.
        body.append(exprWidget(host, { type: 'expr', label: 'When', placeholder: 'always' }, [...path, i, 'when'], {
          problemLabel: whenLabel,
          initial: '',
          onValue: (w, final) => {
            if (!final || !w) return;
            const a = host.get(path);
            a[i] = { when: w, value: a[i] };
            host.renderSoon();
            host.emit();
          },
        }));
      }
      body.append(host.build({ ...of, label: 'Value' }, [...path, i], { inContainer: true, noEmpty, label: first ? 'Value (unless a rule below matches)' : 'Value' }));
    } else {
      body.append(whenField(host, rp(i), whenLabel));
      if (form === 'value') {
        body.append(host.build({ ...of, label: 'Value' }, [...rp(i), 'value'], { inContainer: true, noEmpty, label: 'Value' }));
      } else {
        const { when, ...rest } = item;
        body.append(host.leaf({ type: 'json', label: 'Value' }, [...rp(i), '#keys'], {
          initial: rest,
          problemLabel: `${label} rule ${i + 1}: Value`,
          // Only a plain object of the row's own keys: anything else would drop them,
          // and a `when` or `value` key would change the row's condition or form.
          controlOpts: { validate: keysProblem },
          onValue: (nv) => {
            const cur = host.get(rp(i));
            for (const k of Object.keys(cur)) if (k !== 'when') delete cur[k];
            Object.assign(cur, nv);
            host.emit();
          },
        }));
      }
    }
    row.append(head, body);
    rows.append(row);
  });
  if (!items.length) rows.append(el('li', { class: 'sf-note sf-empty', text: 'No rules: the default applies.' }));
  const verdict = el('div', { class: 'sf-rule-verdict', role: 'status', hidden: true });
  box.append(rows, verdict, el('div', { class: 'sf-rule-tools' },
    btn('sf-add sf-add-row-rule', 'Add rule', change((a) => {
      const last = a.length ? ruleValue(a[a.length - 1]) : node.default !== undefined ? node.default : host.blank(of);
      a.push({ value: clone(Array.isArray(last) ? host.blank(of) : last ?? host.blank(of)) });
    }), `${label}: add a rule`),
    btn('sf-mode sf-single', 'Use a single value', () => {
      const cur = host.get(path);
      host.set(path, clone(singleFromRules(Array.isArray(cur) ? cur : [cur])));
      host.render();
      host.emit();
    }, `${label}: use a single value`)));
  nowMarks(host, path, marks, verdict, false);
  return box;
}

// ------------------------------------------------------------------ mergeRule

const CSS_PROPS = ['opacity', 'color', 'background', 'background-color', 'border', 'border-color', 'border-radius', 'box-shadow',
  'filter', 'transform', 'font-size', 'font-weight', 'padding', 'margin', 'width', 'height', 'display', 'visibility', 'transition'];

const themeVar = (name) => {
  try {
    const e = registry.get(name);
    return e && e.kind === 'themeVars' ? e : null;
  } catch {
    return null; // registry not loaded (tests, or a page without it)
  }
};

const themeVarNames = () => {
  try {
    return registry.entries('themeVars').map((e) => e.name);
  } catch {
    return [];
  }
};

let listSeq = 0;

/**
 * The property/value body of one merge row (`bodyPath` holds a plain object). With
 * `varsOnly` (a theme's vars), only --variables: the list offers the registry's, and a
 * name without -- is refused.
 */
function propertyMap(host, bodyPath, label, skip, { varsOnly = false } = {}) {
  const box = el('div', { class: 'sf-props' });
  const obj = host.get(bodyPath);
  const listId = `sf-props-${++listSeq}`;
  const notVar = (k) => (varsOnly && !k.startsWith('--') ? `${k} is not a theme variable (they start with --)` : null);
  box.append(el('datalist', { id: listId }, [...themeVarNames(), ...(varsOnly ? [] : CSS_PROPS)].map((n) => el('option', { value: n }))));
  const rebuild = (fn) => {
    const cur = host.get(bodyPath) || {};
    const next = Object.fromEntries(fn(Object.entries(cur)));
    host.set(bodyPath, next);
    host.renderSoon();
    host.emit();
  };
  for (const [k, val] of Object.entries(isObj(obj) ? obj : {})) {
    if (skip.includes(k)) continue;
    const keyInput = el('input', { type: 'text', class: 'sf-key sf-prop-key field-text', value: k, list: listId, 'aria-label': `Property (${k})` });
    let keyProblem = null;
    const keyErr = el('div', { class: 'field-error', role: 'alert', hidden: true });
    host.check(keyInput, `${host.pathStr([...bodyPath, k])}#key`, `${label}: property`, () => keyProblem);
    keyInput.addEventListener('change', () => {
      const nk = keyInput.value.trim();
      const taken = nk !== k && has(host.get(bodyPath) || {}, nk);
      keyProblem = !nk ? "a property can't be empty" : taken || skip.includes(nk) ? `${nk} is already used` : notVar(nk);
      keyErr.textContent = keyProblem || '';
      keyErr.hidden = !keyProblem;
      if (!keyProblem && nk !== k) rebuild((es) => es.map(([ek, ev]) => [ek === k ? nk : ek, ev]));
    });
    const tv = themeVar(k);
    let valueField;
    if (typeof val === 'number') {
      // A number stays a number (opacity: 0.5), whatever the key.
      valueField = host.leaf({ type: 'number', label: 'Value' }, [...bodyPath, k], { inContainer: true, label: 'Value', problemLabel: `${label}: ${k}` });
    } else if (tv && (typeof val === 'string' || val === undefined)) {
      valueField = registry.control(tv, typeof val === 'string' ? val : tv.default, (nv) => {
        host.set([...bodyPath, k], nv);
        host.emit();
      });
      host.check(valueField, host.pathStr([...bodyPath, k]), `${label}: ${k}`, () => valueField.problem);
    } else if (typeof val === 'string') {
      valueField = host.leaf({ type: 'string', label: 'Value' }, [...bodyPath, k], { inContainer: true, label: 'Value', problemLabel: `${label}: ${k}` });
    } else {
      valueField = host.leaf({ type: 'json', label: 'Value' }, [...bodyPath, k], { inContainer: true, label: 'Value', problemLabel: `${label}: ${k}` });
    }
    valueField.classList.add('sf-prop-value');
    box.append(el('div', { class: 'sf-prop', 'data-key': k },
      el('label', { class: 'field sf-key-field' }, el('span', { class: 'field-label', text: varsOnly ? 'Variable' : 'Property' }), keyInput, keyErr),
      valueField,
      host.rowButtons(null, null, () => rebuild((es) => es.filter(([ek]) => ek !== k)), 0, 1)));
  }
  const newKey = el('input', { type: 'text', class: 'sf-new-key sf-new-prop field-text', placeholder: varsOnly ? '--variable' : 'property or --variable', list: listId, 'aria-label': `${label}: new ${varsOnly ? 'variable' : 'property'}` });
  const addErr = el('div', { class: 'field-error', role: 'alert', hidden: true });
  const add = () => {
    const k = newKey.value.trim();
    const cur = host.get(bodyPath) || {};
    if (!k || has(cur, k) || skip.includes(k) || notVar(k)) {
      addErr.textContent = !k ? 'Type a property first' : notVar(k) || `${k} is already used`;
      addErr.hidden = false;
      return;
    }
    const tv = themeVar(k);
    rebuild((es) => [...es, [k, tv ? tv.default : '']]);
  };
  newKey.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  box.append(el('div', { class: 'sf-add-row' }, newKey, btn('sf-add sf-add-prop', 'Add', add, `${label}: add the property`)), addErr);
  return box;
}

/**
 * A merge rule spec (card `style`, `menuIcon.style`, `chrome.*`): rows of a `when` and
 * CSS properties / --variables (a picker of the registry's theme variables plus any
 * name; a theme variable gets its registry control). Every matching row is marked "now".
 */
export function mergeRuleWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = node.label ?? String(path[path.length - 1] ?? '');
  const v = host.get(path);
  const box = el('fieldset', { class: 'sf-merge-rule', 'data-path': p }, el('legend', { class: 'sf-legend', text: label }));
  if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
  box.append(host.errorLine(path), el('div', { class: 'sf-note', text: 'Every row that matches applies, in order (later rows win a clash).' }));
  const single = isObj(v);
  const items = Array.isArray(v) ? v : single ? [v] : [];
  const rowPath = (i) => (single ? path : [...path, i]);
  const change = (fn) => () => {
    const cur = host.get(path);
    const a = Array.isArray(cur) ? cur : isObj(cur) ? [cur] : [];
    fn(a);
    host.set(path, a.length ? a : undefined);
    host.render();
    host.emit();
  };
  const marks = [];
  const rows = el('ol', { class: 'sf-rule-rows' });
  items.forEach((item, i) => {
    const row = el('li', { class: 'sf-rule-row', 'data-index': String(i) });
    const now = el('span', { class: 'sf-now', text: 'now', hidden: true });
    marks.push({ row, now });
    const rp = rowPath(i);
    const head = el('div', { class: 'sf-rule-head' }, el('span', { class: 'sf-rule-tag', text: `Rule ${i + 1}` }), now,
      host.rowButtons(change((a) => a.splice(i - 1, 2, a[i], a[i - 1])), change((a) => a.splice(i, 2, a[i + 1], a[i])),
        change((a) => a.splice(i, 1)), i, items.length));
    const body = el('div', { class: 'sf-rule-body' });
    if (!isObj(item)) {
      body.append(host.leaf({ type: 'json', label: 'Value' }, rp, { inContainer: true, problemLabel: `${label} rule ${i + 1}` }));
    } else {
      body.append(whenField(host, rp, `${label} rule ${i + 1}: When`));
      const inValue = has(item, 'value') && isObj(item.value);
      body.append(inValue ? propertyMap(host, [...rp, 'value'], `${label} rule ${i + 1}`, [])
        : propertyMap(host, rp, `${label} rule ${i + 1}`, ['when', 'value']));
      if (has(item, 'value') && !inValue) body.append(host.leaf({ type: 'json', label: 'value' }, [...rp, 'value'], { inContainer: true }));
    }
    row.append(head, body);
    rows.append(row);
  });
  if (!items.length) rows.append(el('li', { class: 'sf-note sf-empty', text: 'None yet.' }));
  const verdict = el('div', { class: 'sf-rule-verdict', role: 'status', hidden: true });
  box.append(rows, verdict, el('div', { class: 'sf-rule-tools' },
    btn('sf-add sf-add-row-rule', 'Add rule', change((a) => a.push({})), `${label}: add a rule`)));
  nowMarks(host, path, marks, verdict, true);
  return box;
}

// ------------------------------------------------------------------ keyed choices (action, sourceAction)

/**
 * The kind of an object chosen by which key it has (`forms` in order, as actions.js
 * tests them), or '' when none.
 */
export function keyedKind(v, forms) {
  if (!isObj(v)) return '';
  for (const [kind, f] of Object.entries(forms)) if (has(v, f.key || kind)) return kind;
  return '';
}

// The string actions and object actions of actions.js run(), in its order. A test
// (tests/js/editors.test.mjs) fails when actions.js gains one these lists lack.
export const STRING_ACTIONS = [
  ['focus', 'Focus the card'],
  ['unfocus', 'Unfocus'],
  ['expand', "Show or hide the row's detail"],
  ['refresh', "Refresh the card's source"],
  ['reload', 'Reload the page'],
  ['dismiss-show', 'Dismiss the show overlay'],
  ['hide-until-tomorrow', 'Hide the card until tomorrow'],
];

const DASHBOARD_MORE = [{ value: 'next', label: 'Next' }, { value: 'prev', label: 'Previous' }, { value: 'auto', label: 'Back to the rules (auto)' }];

export const OBJECT_ACTIONS = {
  menu: { label: 'Open a menu', blank: { menu: 'global' }, fields: { menu: { type: 'menu', label: 'Menu', required: true, keep: true, more: [{ value: 'global', label: 'The drawer (global)' }, { value: 'card', label: 'The card sheet (card)' }, { value: 'todo-item', label: 'A todo row (todo-item)' }] } } },
  edit: { label: 'Edit mode (a card or the layout)', blank: { edit: 'card' }, fields: { edit: { type: 'select', label: 'Edit', default: 'card', options: [{ value: 'card', label: "The card's place" }, { value: 'layout', label: 'The dashboard layout' }] } } },
  dashboard: { label: 'Switch dashboard', blank: { dashboard: 'next' }, fields: { dashboard: { type: 'dashboard', label: 'Dashboard', required: true, keep: true, more: DASHBOARD_MORE } } },
  theme: { label: 'Apply a theme', blank: { theme: '' }, fields: { theme: { type: 'theme', label: 'Theme', required: true, keep: true } } },
  action: {
    label: "Run the source's action", blank: { action: '' },
    fields: {
      action: { type: 'string', label: 'Action name', required: true, keep: true, help: "A name in the card source's actions." },
      args: { type: 'map', label: 'Arguments', keyLabel: 'Argument', value: { type: 'template', label: 'Value', help: 'A template, e.g. {{item.id}}.' } },
      toast: { type: 'template', label: 'Toast when done', placeholder: 'none' },
    },
  },
  open: {
    label: 'Open a URL', blank: { open: '' },
    fields: {
      open: { type: 'template', label: 'URL', required: true, keep: true, placeholder: 'https://… (templates work: {{item.url}})' },
      in: { type: 'template', label: 'Open in', placeholder: 'settings.links.openIn', help: '"local" (this screen), or a paired node\'s name.' },
    },
  },
  set: {
    label: 'Set ui keys', blank: { set: {} },
    fields: {
      set: { type: 'map', label: 'Keys', keyLabel: 'ui key', value: { type: 'anyValue', label: 'Value' } },
      for: { type: 'duration', label: 'For', placeholder: 'until changed', help: 'Revert after this long (5s, 1m).' },
    },
  },
  toggle: { label: 'Flip a ui key', blank: { toggle: '' }, fields: { toggle: { type: 'string', label: 'ui key', required: true, keep: true } } },
  toast: { label: 'Show a toast', blank: { toast: '' }, fields: { toast: { type: 'template', label: 'Text', required: true, keep: true } } },
  input: {
    label: 'Ask for text, then…', blank: { input: '', then: { toast: '{{input}}' } },
    fields: {
      input: { type: 'template', label: 'Question', required: true, keep: true, placeholder: 'Add an item', help: 'Shown above a text field. Or an object {label, placeholder, value} (edit as JSON).' },
      then: { type: 'action', label: 'Then', required: true, help: 'Runs with the typed text as {{input}}. Cancel or empty text runs nothing.' },
    },
  },
  js: { label: 'Run JavaScript (settings gestures only)', blank: { js: '' }, fields: { js: { type: 'code', label: 'Code', required: true, keep: true, help: 'Gets app (get, set, run, api) and ctx. Runs only from settings.gestures.' } } },
};

const LIST = '__list__';
const OTHER = '__other__';

/** The kind select's value for an action: a string action, an object kind, LIST or OTHER. */
export function actionKind(v) {
  if (Array.isArray(v)) return LIST;
  if (typeof v === 'string') return v;
  const k = keyedKind(v, OBJECT_ACTIONS);
  return k || OTHER;
}

/** The value an action becomes when its kind select picks `kind` (cur is the old value). */
export function switchAction(cur, kind) {
  if (kind === LIST) return [cur === undefined ? 'focus' : cur];
  if (has(OBJECT_ACTIONS, kind)) return clone(OBJECT_ACTIONS[kind].blank);
  return kind;
}

function kindSelect(host, path, label, options, cur, onPick) {
  const field = registry.control({ kind: 'settings', name: `${host.pathStr(path)}#kind`, label, type: 'select', default: null, options, level: 'basic' },
    cur, (nv) => onPick(nv));
  field.classList.add('sf-kind');
  field.setAttribute('data-path', `${host.pathStr(path)}#kind`);
  return field;
}

/**
 * A `do`: pick the kind (every string and object action of actions.js, or "Several
 * actions" for a list run in order), then that kind's fields. An unknown object shows
 * as JSON (kept as is).
 */
export function actionWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? 'Do';
  const v = host.get(path);
  const box = el('div', { class: 'sf-action', 'data-path': p });
  if (Array.isArray(v)) {
    box.classList.add('sf-action-list');
    box.append(el('div', { class: 'field-label', text: `${label}: several actions, in order` }), host.errorLine(path));
    const change = (fn) => () => {
      fn(host.get(path));
      host.render();
      host.emit();
    };
    const rows = el('ol', { class: 'sf-rows sf-action-rows' });
    v.forEach((_, i) => {
      rows.append(el('li', { class: 'sf-row', 'data-index': String(i) },
        el('div', { class: 'sf-row-body' }, actionWidget(host, node, [...path, i], { label: `Action ${i + 1}`, inList: true })),
        host.rowButtons(change((a) => a.splice(i - 1, 2, a[i], a[i - 1])), change((a) => a.splice(i, 2, a[i + 1], a[i])),
          change((a) => a.splice(i, 1)), i, v.length)));
    });
    box.append(rows, el('div', { class: 'sf-rule-tools' },
      btn('sf-add sf-add-action', 'Add action', change((a) => a.push('refresh')), `${label}: add an action`),
      v.length <= 1 ? btn('sf-mode sf-single', 'Use one action', () => {
        host.set(path, clone(v[0]));
        host.render();
        host.emit();
      }, `${label}: use one action`) : null));
    return box;
  }
  const kind = v === undefined ? '' : actionKind(v);
  const options = [
    ...(v === undefined ? [{ value: '', label: 'Choose…' }] : []),
    ...STRING_ACTIONS.map(([value, text]) => ({ value, label: text })),
    ...Object.entries(OBJECT_ACTIONS).map(([value, f]) => ({ value, label: f.label })),
    ...(opt.inList ? [] : [{ value: LIST, label: 'Several actions, in order…' }]),
    ...(kind === OTHER ? [{ value: OTHER, label: 'Other (JSON)' }] : []),
  ];
  box.append(kindSelect(host, path, label, options, kind, (nk) => {
    if (nk === '' || nk === OTHER || nk === kind) return;
    host.set(path, switchAction(host.get(path), nk));
    host.render();
    host.emit();
  }));
  if (has(OBJECT_ACTIONS, kind)) {
    const f = host.build({ type: 'object', fields: OBJECT_ACTIONS[kind].fields }, path, { root: true });
    f.classList.add('sf-action-fields');
    box.append(f);
  } else if (kind === OTHER) {
    box.append(host.leaf({ type: 'json', label: 'Action (JSON)' }, path, { inContainer: true, problemLabel: label }));
  }
  return box;
}

// Source actions (docs/config.md "Actions"), chosen by key.
export const SOURCE_ACTIONS = {
  builtin: {
    label: 'Built-in (checklist file)', blank: { builtin: 'checklist.toggle' },
    fields: {
      builtin: {
        type: 'select', label: 'Built-in', required: true, default: 'checklist.toggle',
        options: [
          { value: 'checklist.toggle', label: 'Toggle an item (args.id / args.text)' },
          { value: 'checklist.add', label: 'Add an item (args.text)' },
          { value: 'checklist.remove', label: 'Remove an item (args.id / args.text)' },
        ],
      },
    },
  },
  request: {
    key: 'url', label: 'HTTP request', blank: { method: 'POST', url: '' },
    fields: {
      method: { type: 'select', label: 'Method', default: 'GET', options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => ({ value: m, label: m })) },
      url: { type: 'template', label: 'URL', required: true, keep: true, placeholder: 'https://ci.example/{{args.id}}/approve' },
      headers: { type: 'map', label: 'Headers', keyLabel: 'Header', value: { type: 'template', label: 'Value', help: 'e.g. Bearer {{secret:ci}}' } },
      body: { type: 'textOrJson', label: 'Body', level: 'advanced', placeholder: 'None', help: 'Text is sent as is; JSON (an object or list) as JSON.' },
      timeout: { type: 'duration', label: 'Request timeout', level: 'advanced', placeholder: 'the source\'s timeout' },
    },
  },
  plugin: { label: "The plugin's action", blank: { plugin: '' }, fields: { plugin: { type: 'string', label: 'Plugin action', required: true, keep: true, help: "A name in the source plugin's ACTIONS." } } },
};

const REFRESH_FIELD = { refresh: { type: 'bool', label: 'Refresh the source after it', default: true, level: 'advanced' } };

/** A source's action spec: built-in, HTTP request or plugin action, plus `refresh`. */
export function sourceActionWidget(host, node, path, opt = {}) {
  const label = opt.label ?? node.label ?? 'Action';
  const v = host.get(path);
  const box = el('div', { class: 'sf-source-action', 'data-path': host.pathStr(path) });
  const kind = keyedKind(v, SOURCE_ACTIONS) || (isObj(v) && Object.keys(v).length ? OTHER : '');
  const options = [
    ...(kind === '' ? [{ value: '', label: 'Choose…' }] : []),
    ...Object.entries(SOURCE_ACTIONS).map(([value, f]) => ({ value, label: f.label })),
    ...(kind === OTHER ? [{ value: OTHER, label: 'Other (JSON)' }] : []),
  ];
  box.append(kindSelect(host, path, `${label}: kind`, options, kind, (nk) => {
    if (nk === '' || nk === OTHER || nk === kind) return;
    const cur = host.get(path);
    const next = clone(SOURCE_ACTIONS[nk].blank);
    if (has(cur, 'refresh')) next.refresh = cur.refresh;
    host.set(path, next);
    host.render();
    host.emit();
  }));
  if (has(SOURCE_ACTIONS, kind)) {
    box.append(host.build({ type: 'object', fields: { ...SOURCE_ACTIONS[kind].fields, ...REFRESH_FIELD } }, path, { root: true }));
  } else if (kind === OTHER) {
    box.append(host.leaf({ type: 'json', label: 'Action (JSON)' }, path, { inContainer: true, problemLabel: label }));
  }
  return box;
}

// ------------------------------------------------------------------ gesture

export const GESTURE_TYPES = [
  ['tap', 'Tap'], ['longpress', 'Long press'], ['swipe', 'Swipe'], ['circle', 'Circle'],
];
export const GESTURE_DIRS = {
  swipe: [['left', 'Left'], ['right', 'Right'], ['up', 'Up'], ['down', 'Down']],
  circle: [['cw', 'Clockwise'], ['ccw', 'Anticlockwise']],
};
// gesture.zones (gestures.js zonesAt / cardZonesAt, plus card/empty).
export const GESTURE_ZONES = ['left-edge', 'right-edge', 'top-edge', 'bottom-edge', 'left-third', 'center-third', 'right-third',
  'tl', 'tr', 'bl', 'br', 'card-tl', 'card-tr', 'card-bl', 'card-br', 'card', 'empty'];

/** A rule's `gesture` -> {type, dir, zone, fingers, extra} (extra: keys the editor doesn't know). */
export function splitGesture(spec) {
  if (typeof spec === 'string') return { type: spec, dir: '', zone: '', fingers: 1, extra: {} };
  if (!isObj(spec)) return { type: '', dir: '', zone: '', fingers: 1, extra: {} };
  const { type, dir, zone, fingers, ...extra } = spec;
  return { type: type ?? '', dir: dir ?? '', zone: zone ?? '', fingers: fingers ?? 1, extra };
}

/** The parts back to a `gesture`: a plain string when only the type is set. */
export function joinGesture({ type, dir, zone, fingers, extra = {} }) {
  const o = { type };
  if (dir) o.dir = dir;
  if (zone) o.zone = zone;
  if (fingers && fingers !== 1) o.fingers = fingers;
  Object.assign(o, extra);
  return Object.keys(o).length === 1 ? type : o;
}

/** The `gesture` of one rule: type, direction (swipe, circle), zone and fingers (swipe). */
export function gestureSpecWidget(host, node, path) {
  const parts = splitGesture(host.get(path));
  const box = el('div', { class: 'sf-gesture-spec', 'data-path': host.pathStr(path) });
  const set = (patch, structural) => {
    const next = { ...splitGesture(host.get(path)), ...patch };
    if (patch.type !== undefined) {
      if (!GESTURE_DIRS[next.type]?.some(([d]) => d === next.dir)) next.dir = '';
      if (next.type !== 'swipe') next.fingers = 1;
    }
    host.set(path, joinGesture(next));
    if (structural) host.render();
    host.emit();
  };
  const sel = (key, label, options, value, structural) => {
    const f = registry.control({ kind: 'settings', name: `${host.pathStr(path)}.${key}`, label, type: 'select', default: null, options, level: 'basic' },
      value, (nv) => set({ [key]: key === 'fingers' ? Number(nv) : nv }, structural));
    f.setAttribute('data-path', `${host.pathStr(path)}.${key}`);
    return f;
  };
  const typeOpts = GESTURE_TYPES.map(([value, label]) => ({ value, label }));
  if (!parts.type) typeOpts.unshift({ value: '', label: 'Choose…' });
  box.append(sel('type', node.label || 'Gesture', typeOpts, parts.type, true));
  const dirs = GESTURE_DIRS[parts.type];
  if (dirs) box.append(sel('dir', 'Direction', [{ value: '', label: 'Any' }, ...dirs.map(([value, label]) => ({ value, label }))], parts.dir, false));
  box.append(sel('zone', 'Starting in', [{ value: '', label: 'Anywhere' }, ...GESTURE_ZONES.map((z) => ({ value: z, label: z }))], parts.zone, false));
  if (parts.type === 'swipe') box.append(sel('fingers', 'Fingers', [{ value: '1', label: 'One' }, { value: '2', label: 'Two' }], String(parts.fingers), false));
  return box;
}

const GESTURE_RULE = {
  type: 'object',
  label: 'Rule',
  default: { gesture: 'tap', do: 'focus' },
  fields: {
    gesture: { type: 'gestureSpec', label: 'Gesture' },
    when: { type: 'expr', label: 'When', placeholder: 'always', now: false, snippets: GESTURE_SNIPPETS },
    do: { type: 'action', label: 'Do', required: true },
  },
};

/** Gesture rules (settings.gestures, card `on`, `items.on`): rows of {gesture, when?, do}. */
export function gestureWidget(host, node, path, opt = {}) {
  const f = host.build({ type: 'list', label: node.label, help: node.help, addLabel: 'Add gesture rule', item: GESTURE_RULE }, path, opt);
  f.classList.add('sf-gestures');
  f.insertBefore(el('div', { class: 'sf-note', text: 'The last matching rule wins.' }), f.querySelector('.sf-rows'));
  return f;
}

// ------------------------------------------------------------------ sort

const SORT_KEY = {
  type: 'object',
  label: 'Sort key',
  default: { by: '' },
  fields: {
    by: { type: 'string', label: 'By', required: true, keep: true, emptyOk: true, placeholder: 'updated', help: 'A dotted key of each row.' },
    desc: { type: 'bool', label: 'Descending', default: false },
    as: { type: 'select', label: 'Compare as', placeholder: 'as is', options: [{ value: 'time', label: 'Time' }] },
  },
};

/** A sort spec (spec/sort.md): one key {by, desc, as} or a list of them, in order. */
export function sortWidget(host, node, path, opt = {}) {
  const label = node.label ?? 'Sort';
  const v = host.get(path);
  // The keys' shape, by sorting.js (twin of the server's sort_errors); a `by` left
  // empty is reported here, once.
  const marker = el('span', { class: 'sf-sort-check' }); // empty: only anchors the check
  host.check(marker, `${host.pathStr(path)}#sort`, label, () => {
    const cur = host.get(path);
    if (cur === undefined || !marker.parentNode || !host.shown(marker)) return null;
    const errs = sortErrors(cur, host.pathStr(path) || 'sort');
    return errs.length ? errs.join('; ') : null;
  });
  if (Array.isArray(v)) {
    const f = host.build({ type: 'list', label, help: node.help, addLabel: 'Add sort key', item: SORT_KEY }, path, opt);
    f.classList.add('sf-sort');
    f.append(marker);
    return f;
  }
  const box = el('fieldset', { class: 'sf-sort', 'data-path': host.pathStr(path) }, el('legend', { class: 'sf-legend', text: label }));
  if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
  box.append(host.errorLine(path));
  if (isObj(v)) box.append(host.build({ ...SORT_KEY }, path, { root: true }));
  else box.append(el('div', { class: 'sf-note sf-empty', text: 'Not sorted.' }));
  box.append(el('div', { class: 'sf-rule-tools' }, btn('sf-add sf-add-sort', isObj(v) ? 'Add another key' : 'Add sort key', () => {
    const cur = host.get(path);
    host.set(path, isObj(cur) ? [cur, { by: '' }] : { by: '' });
    host.render();
    host.emit();
  }, `${label}: add a sort key`)), marker);
  return box;
}

// ------------------------------------------------------------------ boolOrNumber

/**
 * `true`, or a number in place of `true` (a table column's `drop`: true or a priority):
 * a switch, and while it is on an optional number (node.numberLabel, min/max/step);
 * an emptied number is `true` again. Off removes the key; an untouched `false` stays.
 */
export function boolOrNumberWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? String(path[path.length - 1] ?? '');
  const v = host.get(path);
  const on = v === true || typeof v === 'number';
  const box = el('div', { class: 'sf-bool-number', 'data-path': p });
  const sw = host.leaf({ type: 'bool', label, help: node.help }, path, {
    initial: on,
    onValue: (nv) => {
      host.set(path, nv ? true : undefined);
      host.render();
      host.emit();
    },
  });
  box.append(sw);
  if (on) {
    const last = path[path.length - 1];
    const numPath = [...path.slice(0, -1), `${last}#number`];
    box.append(host.leaf({ type: 'number', label: node.numberLabel || 'Number', min: node.min, max: node.max, step: node.step ?? 1, placeholder: node.placeholder },
      numPath, {
        initial: typeof v === 'number' ? v : null,
        problemLabel: `${label}: ${node.numberLabel || 'number'}`,
        onValue: (nv) => {
          host.set(path, typeof nv === 'number' ? nv : true);
          host.emit();
        },
      }));
  }
  return box;
}

// ------------------------------------------------------------------ textOrJson

/** The mode a body value shows in: '' (unset), 'text' or 'json'. */
const bodyMode = (v) => (v === undefined ? '' : typeof v === 'string' ? 'text' : 'json');

/**
 * Switch a textOrJson value to `mode`. `memo` keeps each mode's last value, so switching
 * back restores it exactly. Text to JSON: the text's JSON when it parses to an object or
 * list, else the text itself, kept (the widget shows it as a rejected JSON edit, which
 * blocks Save): text is never discarded. JSON to text: its JSON text.
 * -> {value, mode}.
 */
export function switchTextOrJson(cur, mode, memo = {}) {
  const from = memo.mode === 'json' && typeof cur === 'string' ? 'json' : bodyMode(cur);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let next;
  if (memo[mode] !== undefined && same(memo.made, cur)) {
    next = clone(memo[mode]); // back, with no edit in between: exactly as it was
  } else if (mode === '') {
    next = undefined;
  } else if (mode === 'text') {
    next = cur === undefined ? '' : typeof cur === 'string' ? cur : JSON.stringify(cur);
  } else if (cur === undefined) {
    next = {};
  } else if (typeof cur !== 'string') {
    next = cur;
  } else {
    next = cur; // not JSON: kept as typed, shown as a rejected edit
    try {
      const v = JSON.parse(cur);
      if (v !== null && typeof v === 'object') next = v;
    } catch {
      // stays text
    }
  }
  memo[from] = clone(cur); // copies: the form edits its value in place
  memo.made = clone(next);
  memo.mode = mode;
  return { value: next, mode };
}

/**
 * A body (a webhook's, an HTTP request's): unset (node.placeholder names what is sent
 * then), Text (a template, in a text box, sent as is) or JSON (an object or list, sent as
 * JSON; its strings are templates too). Each mode remembers its last value, so trying
 * the other mode loses nothing; text that isn't JSON stays as typed in the JSON box and
 * blocks Save until it is fixed (or switched back).
 */
export function textOrJsonWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? String(path[path.length - 1] ?? '');
  const memo = host.memo(`${p}#textOrJson`);
  const v = host.get(path);
  const mode = memo.mode === 'json' && typeof v === 'string' ? 'json' : bodyMode(v);
  const box = el('div', { class: 'sf-text-or-json', 'data-path': p });
  const sel = registry.control({
    kind: 'settings', name: `${p}#mode`, label, type: 'select', default: null, help: node.help, level: 'basic',
    options: [{ value: '', label: node.placeholder || 'None' }, { value: 'text', label: 'Text' }, { value: 'json', label: 'JSON' }],
  }, mode, (nv) => {
    if (nv === mode) return;
    host.set(path, switchTextOrJson(host.get(path), nv, memo).value);
    host.render();
    host.emit();
  });
  sel.classList.add('sf-kind');
  sel.setAttribute('data-path', `${p}#mode`);
  box.append(sel);
  if (mode === 'text') {
    box.append(templateWidget(host, { type: 'template', label: 'Text', multiline: true }, path, { inContainer: true, problemLabel: label }));
  } else if (mode === 'json') {
    const f = host.leaf({ type: 'json', label: 'JSON' }, path, {
      inContainer: true, problemLabel: label, controlOpts: { liveErrors: true },
      ...(typeof v === 'string' ? { initial: null } : {}),
    });
    if (typeof v === 'string') {
      // Text that isn't JSON: shown as typed, as a rejected edit (Save names the field).
      const ta = f.querySelector('textarea');
      if (ta) {
        ta.value = v;
        ta.dispatchEvent(new Event('input'));
        ta.dispatchEvent(new Event('change'));
      }
    }
    box.append(f);
  }
  return box;
}

// ------------------------------------------------------------------ textOrList

// What the shell would interpret (quotes, expansions, redirections, pipes, globs,
// comments, escapes, newlines): such text runs as ["sh", "-c", text] in list form.
const SHELL_META = /[|&;<>()$`*?[\]~#!\\'"\n\r\t]|^\s*[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./{}-]+$/;

/** One argument as the shell reads it back: bare when safe, else in single quotes. */
export function shellQuote(arg) {
  const a = String(arg);
  return a !== '' && SHELL_SAFE.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`;
}

/**
 * Switch a command between 'text' (run by the shell) and 'list' (exec'd), never changing
 * what runs: a list becomes shell-quoted text; text splits on spaces only when the shell
 * would do nothing more with it, else it becomes ["sh", "-c", text]. `memo` keeps each
 * mode's last value: switching back with no edit in between restores it exactly.
 */
export function switchTextOrList(cur, mode, memo = {}) {
  const from = Array.isArray(cur) ? 'list' : 'text';
  if (from === mode) return cur;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // Back to the other mode's value when this one is what that value converted to.
  if (memo[mode] !== undefined && same(memo.made, cur)) {
    const back = clone(memo[mode]);
    memo[from] = clone(cur); // copies: the form edits its value in place
    memo.made = clone(back);
    return back;
  }
  let next;
  if (mode === 'text') {
    next = cur.map(shellQuote).join(' ');
  } else {
    const t = typeof cur === 'string' ? cur : '';
    if (!t.trim()) next = [''];
    else if (SHELL_META.test(t)) next = ['sh', '-c', t];
    else next = t.trim().split(/\s+/);
  }
  memo[from] = clone(cur);
  memo[mode] = undefined;
  memo.made = clone(next);
  return next;
}

/**
 * A command line (a command source's `cmd`): **Text**, run by the shell (one template
 * field), or **Program and arguments**, run without a shell (one template per row, add /
 * remove / reorder). Switching never changes what runs (switchTextOrList).
 */
export function textOrListWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? String(path[path.length - 1] ?? '');
  const memo = host.memo(`${p}#textOrList`);
  const v = host.get(path);
  const mode = Array.isArray(v) ? 'list' : 'text';
  const box = el('div', { class: 'sf-text-or-list', 'data-path': p });
  const sel = registry.control({
    kind: 'settings', name: `${p}#mode`, label: `${label}: form`, type: 'select', default: null, level: 'basic',
    options: [{ value: 'text', label: 'Text (run by the shell)' }, { value: 'list', label: 'Program and arguments (no shell)' }],
  }, mode, (nv) => {
    if (nv === mode) return;
    host.set(path, switchTextOrList(host.get(path), nv, memo));
    host.render();
    host.emit();
  });
  sel.classList.add('sf-kind');
  sel.setAttribute('data-path', `${p}#mode`);
  if (mode === 'list') {
    box.append(sel, host.build({ type: 'list', label, help: node.help, required: node.required, addLabel: 'Add argument',
      item: { type: 'template', label: 'Argument' } }, path, opt));
    if (v.length === 3 && v[0] === 'sh' && v[1] === '-c') {
      box.append(el('div', { class: 'sf-note', text: 'The text uses the shell (quotes, pipes, $…), so it runs as sh -c "…", exactly as before.' }));
    }
  } else {
    // always a multi-line box, so a heredoc can be started from the form
    box.append(templateWidget(host, { ...node, type: 'template', multiline: true }, path, opt), sel);
  }
  return box;
}

// ------------------------------------------------------------------ anyValue

const ANY_TYPES = [['text', 'Text'], ['number', 'Number'], ['bool', 'On / off'], ['json', 'JSON']];
const anyType = (v) => (typeof v === 'string' ? 'text' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'bool' : 'json');

/** `v` as type `t` (the closest value; a number that doesn't parse is 0). */
export function convertAny(v, t) {
  if (t === 'text') return typeof v === 'string' ? v : v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (t === 'number') {
    const n = typeof v === 'number' ? v : Number(v);
    return typeof v !== 'object' && v !== '' && Number.isFinite(n) ? n : 0;
  }
  if (t === 'bool') return v === true || v === 'true' || v === 'on' || (typeof v === 'number' && v !== 0);
  return v === undefined ? null : v;
}

/**
 * Any JSON value (a `set` action's ui key): a type choice (Text, Number, On / off, JSON;
 * by default the current value's) and that type's control, so text is typed as is and
 * only objects and lists need JSON.
 */
export function anyValueWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? 'Value';
  const v = host.get(path);
  const t = anyType(v);
  const box = el('div', { class: 'sf-any-value', 'data-path': p });
  const sel = registry.control({
    kind: 'settings', name: `${p}#type`, label: `${label}: type`, type: 'select', default: null, level: 'basic',
    options: ANY_TYPES.map(([value, text]) => ({ value, label: text })),
  }, t, (nv) => {
    if (nv === t) return;
    host.set(path, convertAny(host.get(path), nv));
    host.render();
    host.emit();
  });
  sel.classList.add('sf-kind');
  sel.setAttribute('data-path', `${p}#type`);
  const leafType = { text: 'string', number: 'number', bool: 'bool', json: 'json' }[t];
  box.append(sel, host.leaf({ type: leafType, label, blank: t === 'text', nullable: t === 'json' }, path, { inContainer: true, problemLabel: label, label }));
  return box;
}

// ------------------------------------------------------------------ themeVars

/**
 * A theme's `vars`: rows of a --variable (the registry's, offered in a list, or any
 * --name) and its value (a registry variable gets its own control: a colour picker, a
 * size, a select…; an unknown one a text field). The theme editor (Appearance) shows
 * every variable grouped; this edits exactly the ones the theme sets.
 */
export function themeVarsWidget(host, node, path, opt = {}) {
  const label = opt.label ?? node.label ?? 'Variables';
  const box = el('fieldset', { class: 'sf-theme-vars', 'data-path': host.pathStr(path) }, el('legend', { class: 'sf-legend', text: label }));
  if (node.required) box.classList.add('required');
  if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
  box.append(host.errorLine(path), propertyMap(host, path, label, [], { varsOnly: true }));
  return box;
}

// ------------------------------------------------------------------ layouts

const ORIENTATIONS = [['landscape', 'Landscape'], ['portrait', 'Portrait']];
const pct = (n) => `${Number((n * 100).toFixed(3))}%`;
const isPlace = (p) => Array.isArray(p) && p.length === 4 && p.every((n) => Number.isInteger(n));

/** {grid: [cols, rows], cells: [{card, col, row, cs, rs}], missing: [card ids not placed]} or null. */
export function layoutSummary(lay, cards = []) {
  const grid = isObj(lay) ? lay.grid : null;
  if (!(Array.isArray(grid) && grid.length === 2 && grid.every((n) => Number.isInteger(n) && n > 0))) return null;
  const place = isObj(lay.place) ? lay.place : {};
  const cells = Object.entries(place).filter(([, p]) => isPlace(p)).map(([card, [col, row, cs, rs]]) => ({ card, col, row, cs, rs }));
  return { grid, cells, missing: cards.filter((c) => typeof c === 'string' && !has(place, c)) };
}

/**
 * A dashboard's `layouts`, read only: per orientation its grid, a small map of where
 * each card sits and the cards not placed (or "the cards flow in order"). Layouts are
 * edited on the dashboard itself (edit mode: long-press a card to move or resize it),
 * so this only shows them and offers the way there: "Show it on the screen"
 * (context.showDashboard(id)) and a link to the dashboard. The value is never written.
 */
export function layoutsWidget(host, node, path, opt = {}) {
  const label = opt.label ?? node.label ?? 'Layouts';
  const v = host.get(path);
  const root = host.root() || {};
  const cards = Array.isArray(root.cards) ? root.cards : [];
  const box = el('fieldset', { class: 'sf-layouts', 'data-path': host.pathStr(path) }, el('legend', { class: 'sf-legend', text: label }));
  if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
  box.append(host.errorLine(path));
  const names = [...ORIENTATIONS, ...Object.keys(isObj(v) ? v : {}).filter((k) => !ORIENTATIONS.some(([o]) => o === k)).map((k) => [k, k])];
  for (const [o, name] of names) {
    const lay = isObj(v) ? v[o] : undefined;
    const row = el('div', { class: 'sf-layout', 'data-orientation': o });
    const sum = lay === undefined ? null : layoutSummary(lay, cards);
    if (lay === undefined) {
      row.append(el('div', { class: 'sf-layout-text', text: `${name}: no layout, the cards flow in order` }));
    } else if (!sum) {
      row.append(el('div', { class: 'sf-layout-text', text: `${name}: this layout can't be shown here (see the JSON tab)` }));
    } else {
      const [cols, rows] = sum.grid;
      const n = sum.cells.length;
      row.append(el('div', { class: 'sf-layout-text', text: `${name}: ${cols} × ${rows} grid, ${n} card${n === 1 ? '' : 's'} placed` }));
      const map = el('div', { class: `sf-layout-map sf-layout-${o === 'portrait' ? 'portrait' : 'landscape'}`, role: 'img', 'aria-label': `${name} layout` });
      for (const c of sum.cells) {
        const cell = el('div', { class: `sf-layout-cell${cards.includes(c.card) ? '' : ' sf-layout-stale'}`, 'data-card': c.card, title: c.card },
          el('span', { text: c.card }));
        Object.assign(cell.style, { left: pct(c.col / cols), top: pct(c.row / rows), width: pct(c.cs / cols), height: pct(c.rs / rows) });
        map.append(cell);
      }
      row.append(map);
      if (sum.missing.length) row.append(el('div', { class: 'sf-note sf-layout-missing', text: `Not placed: ${sum.missing.join(', ')} (not shown in ${name.toLowerCase()})` }));
    }
    box.append(row);
  }
  const id = typeof root.id === 'string' ? root.id : '';
  const show = host.context.showDashboard;
  box.append(el('div', { class: 'sf-rule-tools sf-layout-tools' },
    show && id ? btn('sf-show-dashboard', 'Show it on the screen', () => show(id), `Show ${id} on the screen`) : null,
    el('a', {
      class: 'button sf-open-dashboard', href: '/', text: 'Open the dashboard',
      // This dashboard (not the one the rules pick), and past the unsaved-changes prompt.
      onclick: (e) => {
        const open = host.context.openDashboard;
        if (!open || !id) return;
        e.preventDefault();
        const go = () => open(id);
        if (host.context.confirmLeave) host.context.confirmLeave(go);
        else go();
      },
    })),
  el('div', { class: 'sf-note', text: 'There, long-press a card to move or resize it; the layout of that orientation saves as you go.' }));
  return box;
}
