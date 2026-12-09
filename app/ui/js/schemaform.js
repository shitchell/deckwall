// Schema-driven forms (graphical config design, docs/plans/2026-12-08-graphical-config-design.md).
// One generic renderer turns a schema (spec/schemas/*.json, format in spec/schemas/README.md,
// served at GET /api/schemas) plus a plain object into a form. Leaves are built by
// registry.control(), the one form-control factory; this file only arranges them.
// Plain DOM, textContent only, no libraries, Chromium 106.
//
// CONTRACT
//   schemaForm(schema, value, {onChange, context}?) -> {el, value(), setValue(v), setErrors(details)}
//     el            the form's root element (div.sf-form)
//     value()       a copy of the edited object
//     setValue(v)   replace the object and re-render (no onChange)
//     setErrors(d)  map a 422's `details` (strings) onto fields; the rest (and any whose
//                   field is hidden by showIf) show at the top. Returns those strings.
//     invalid()     [{path, label, problem}] for inputs showing a rejected edit (bad JSON,
//                   out of range, a clashing map key): their value is NOT in value(), so
//                   a caller must not save until this is empty.
//     onChange(obj) fires with a copy of the object after every edit (typing included), so
//                   a later live preview can follow it.
//   schemaField(schema, value, opts) -> the same API for one value of any schema type
//     (a rule, a gesture list): value() returns the value itself (undefined = unset).
//   context (all optional):
//     nodes          [{value, label}] paired nodes (the `node` picker adds "This node")
//     sources        [{value, label}] source ids (the `source` picker)
//     albums         [{value, label}] album names (the `album` picker)
//     dashboards, themes, cards, menus   [{value, label}] for those pickers
//     whenContext    the `when` context (an object, or a function returning one) the
//                    expr / rule / mergeRule widgets test against for their "now" marks;
//                    without it they show none
//     templateSample the context (or a function) a template field previews against
//     showDashboard(id)  the dashboard form's "Show it on the screen" (layouts widget)
//     plugins(node)  the plugins of `node` ('' = this node): [{kind, options, error}], or a
//                    Promise of that (the form re-renders when it settles), or
//                    {error: message} / null when they can't be listed.
//   errorPath(message) -> the config path a server error names ('request.url'), or null.
//   optionsSchema(OPTIONS) -> an object schema for a plugin's OPTIONS.
//   TYPES          every schema type this renderer knows.
//
// ROUND TRIP: keys the schema doesn't know are kept and shown under "Other fields" (JSON);
// a value that doesn't fit its leaf (a list where a string is expected) shows as JSON in
// place. An emptied optional field removes its key (unless `nullable`, or a string with a
// non-empty default, which keeps ''); inside lists and maps an emptied value stays ('' or
// null) so the row doesn't vanish. An unset JSON leaf with no default is an empty box.
// HIDDEN: a field showIf hides keeps its value; the form lists such fields that are still
// set (div.sf-hidden-set, with a Remove button), and a 422 for one shows at the top.
// RE-RENDERS: typing never re-renders (no lost cursor). Structural edits do (list add,
// remove, reorder; map add, rename, remove; a oneOf switch; a `rerender` field's commit;
// setValue). showIf is re-checked after every edit by hiding, not re-rendering. A late
// plugin list rebuilds only its placeholder; a map-key rename made by the blur of a
// press inside the form re-renders after that press's click.
// WIDGETS: the shared editors (expr, template, rule, mergeRule, action, sourceAction,
// gesture, icon, sort, boolOrNumber, textOrJson, textOrList, themeVars, layouts) live in editors.js,
// the card form's (cues, overlay) in cardeditor.js; build() hands them `host` (below).
// READ-ONLY: `readOnly` on an object/list/map/oneOf covers everything inside (leaves
// disabled; no add, remove or reorder). An `optional` object that is unset is an "Add"
// button; set, it has Remove. A map's `keyOptions` are suggested keys (a datalist).
// REFS: a schema's root `defs` ({name: node}) are what `ref` nodes stand for; `{key}` in
// a ref's name reads that key of the holding object (refRoot: else the root's), so a
// card's options form follows its view. An object with `shorthand` keeps a string
// value a string (a table column "key"). Leaves under an `overlay` that are unset show
// the root object's value at the same path (the card's, under `focused`).
import * as registry from './registry.js';
import { matches } from './expr.js';
import * as editors from './editors.js';
import * as cardEditors from './cardeditor.js';

const LEAF_TYPES = ['color', 'size', 'font', 'image', 'blur', 'number', 'select', 'bool', 'duration', 'rule', 'json', 'string'];
const PICKER_TYPES = ['node', 'plugin', 'source', 'album', 'dashboard', 'theme', 'card', 'menu'];
const STRUCT_TYPES = ['object', 'list', 'map', 'oneOf', 'pluginOptions', 'ref'];
export const TYPES = [...LEAF_TYPES, ...PICKER_TYPES, ...STRUCT_TYPES, ...editors.WIDGET_TYPES.filter((t) => !LEAF_TYPES.includes(t)),
  ...cardEditors.CARD_WIDGET_TYPES];
const OPTION_TYPES = ['bool', 'number', 'string', 'select', 'duration', 'json', 'list'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const MAX_REF_DEPTH = 12; // refs nested deeper than this show as JSON (a def that contains itself)
const isPromise = (v) => !!v && typeof v.then === 'function';
let keyListSeq = 0; // ids of map keyOptions datalists
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);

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

/** ['inputs', 0, 'pick'] -> 'inputs[0].pick'. */
function pathStr(path) {
  let out = '';
  for (const k of path) out += typeof k === 'number' ? `[${k}]` : out ? `.${k}` : k;
  return out;
}

/** 'inputs[0].pick' -> ['inputs', '[0]', 'pick'] (for walking up to a shorter path). */
function segments(p) {
  return p.match(/[^.[\]]+|\[\d+\]/g) || [];
}

function joinSegs(segs) {
  return segs.reduce((out, s) => (s.startsWith('[') ? out + s : out ? `${out}.${s}` : s), '');
}

// Path keys that would reach an object's prototype: never walked (a schema or value
// from a satellite, say, could name them).
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const unsafePath = (path) => path.some((k) => UNSAFE_KEYS.has(k));

export function getIn(obj, path) {
  if (unsafePath(path)) return undefined;
  let o = obj;
  for (const k of path) {
    if (o === null || typeof o !== 'object') return undefined;
    o = o[k];
  }
  return o;
}

/** Set (or with undefined, delete) the value at `path`, creating parent objects. */
export function setIn(obj, path, v) {
  if (unsafePath(path)) return;
  let o = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    if (o[k] === null || typeof o[k] !== 'object') o[k] = typeof path[i + 1] === 'number' ? [] : {};
    o = o[k];
  }
  const last = path[path.length - 1];
  if (v === undefined && !Array.isArray(o)) delete o[last];
  else o[last] = v;
}

/**
 * The config path at the start of a server validation message, or null:
 * 'request.url must be a string' -> 'request.url'; 'http source needs request.url' ->
 * 'request.url'; 'inputs[0].pick: ...' -> 'inputs[0].pick'.
 */
export function errorPath(message) {
  const s = String(message ?? '');
  const needs = /^[\w-]+ source needs ([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*|\[\d+\])*)/.exec(s);
  if (needs) return needs[1];
  const m = /^([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*|\[\d+\])*)(?=:| must | is | needs | cannot )/.exec(s);
  return m ? m[1] : null;
}

/** A plugin's OPTIONS -> an object schema (unknown types fall back to string or JSON). */
export function optionsSchema(options) {
  const fields = {};
  for (const [name, spec0] of Object.entries(isObj(options) ? options : {})) {
    const spec = isObj(spec0) ? spec0 : {};
    let type = spec.type === 'boolean' ? 'bool' : spec.type;
    if (!OPTION_TYPES.includes(type)) type = typeof spec.default === 'string' ? 'string' : 'json';
    const f = { type, label: typeof spec.label === 'string' ? spec.label : name };
    for (const k of ['help', 'default', 'min', 'max', 'step', 'unit', 'placeholder']) if (spec[k] !== undefined) f[k] = spec[k];
    if (spec.level === 'advanced') f.level = 'advanced';
    if (type === 'select') {
      f.options = (Array.isArray(spec.options) ? spec.options : []).map((o) => (isObj(o) ? o : { value: o, label: String(o) }));
      if (!f.options.length) f.type = 'string';
    }
    if (type === 'list') {
      fields[name] = { type: 'list', label: f.label, help: f.help, level: f.level, item: { type: 'string', label: 'Item' } };
      continue;
    }
    fields[name] = f;
  }
  return { type: 'object', fields };
}

/** Does `v` have the shape `node` edits? (A misfit shows as JSON instead.) */
function fits(node, v) {
  if (v === undefined || v === null) return true;
  switch (node.type) {
    case 'object': return isObj(v) || (!!node.shorthand && typeof v === 'string');
    case 'map': case 'oneOf': case 'pluginOptions': case 'cues': case 'overlay': case 'cueHighlight': return isObj(v);
    case 'list': return Array.isArray(v);
    case 'number': return typeof v === 'number';
    case 'bool': return typeof v === 'boolean';
    case 'boolOrNumber': return typeof v === 'boolean' || typeof v === 'number';
    case 'duration': return typeof v === 'string' || typeof v === 'number';
    case 'select': return typeof v === 'string' || typeof v === 'number' || (typeof v === 'boolean' && (node.options || []).some((o) => o.value === v));
    case 'json': return true;
    case 'rule': return !node.of || Array.isArray(v) || editors.isRuleObject(v, node.of) || fits(node.of, v);
    case 'action': return typeof v === 'string' || isObj(v) || Array.isArray(v);
    case 'sourceAction': return isObj(v);
    case 'gestureSpec': return typeof v === 'string' || isObj(v);
    case 'gesture': return Array.isArray(v);
    case 'mergeRule': case 'sort': return isObj(v) || Array.isArray(v);
    case 'expr': return typeof v === 'string' || typeof v === 'boolean'; // a menu item's `when: true`
    case 'textOrJson': return true;
    case 'textOrList': return typeof v === 'string' || Array.isArray(v);
    case 'anyValue': return true;
    case 'themeVars': case 'layouts': return isObj(v);
    default: return typeof v === 'string';
  }
}

/** A new row's value for a list item / map value. */
function blank(node) {
  if (node.default !== undefined) return clone(node.default);
  switch (node.type) {
    case 'object': case 'map': case 'oneOf': case 'pluginOptions': case 'json': return {};
    case 'list': case 'gesture': return [];
    case 'action': return 'focus';
    case 'mergeRule': return {};
    case 'sourceAction': return { builtin: 'checklist.toggle' };
    case 'bool': return false;
    case 'number': return node.min ?? 0;
    default: return '';
  }
}

export function schemaForm(schema, value, { onChange = () => {}, context = {} } = {}) {
  const defs = isObj(schema.defs) ? schema.defs : {};
  let state = isObj(value) ? clone(value) : {};
  let fields = new Map(); // path -> {setError(msg)}
  let conds = []; // [{node: element, expr, holder(), path, label}]
  let checks = []; // [{node, path, label, problem()}]: inputs that can hold a rejected edit
  let watchers = []; // run after every edit (the widgets' "now" marks)
  let overlays = []; // paths of `overlay` nodes (their leaves show the base object's values)
  let prunable = []; // paths of containers removed when an edit leaves them empty
  let loaded = clone(state); // the object as loaded (a container empty at load stays)
  let refDepth = 0; // refs being built, nested (a guard against a def that contains itself)
  let roDepth = 0; // read-only structures being built, nested (their leaves are disabled)
  let gen = 0; // render generation (a late plugin list re-renders only its own)
  const stash = new Map(); // oneOf path -> {variant: {its fields}} (switching back restores)
  const memos = new Map(); // widget key -> its memory across re-renders (a mode switch's last values)
  const open = new Set(); // folds open across re-renders
  const top = el('div', { class: 'sf-errors errors', role: 'alert', hidden: true });
  const hiddenSet = el('div', { class: 'sf-hidden-set sf-note', role: 'status', hidden: true });
  const body = el('div', { class: 'sf-body' });
  const root = el('div', { class: 'sf-form' }, top, hiddenSet, body);
  // A press inside the form: a re-render caused by its blur waits for its click.
  let pressed = false;
  root.addEventListener('pointerdown', () => { pressed = true; }, true);
  root.addEventListener('pointerup', () => setTimeout(() => { pressed = false; }, 0), true);
  function renderSoon() {
    if (!pressed) return render();
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      pressed = false;
      root.removeEventListener('click', go);
      render();
    };
    root.addEventListener('click', go); // bubbles here after the target's own handler
    setTimeout(go, 700); // a press that ends outside the form
  }

  /** Is `n` shown: no ancestor up to the form's root is hidden? */
  const shown = (n) => {
    for (let e = n; e && e !== root; e = e.parentNode) if (e.hidden) return false;
    return true;
  };
  const inForm = (n) => {
    for (let e = n; e; e = e.parentNode) if (e === root) return true;
    return false;
  };

  /** Remove a registered container (an overlay, cues) an edit left empty, unless it was empty at load. */
  function prune() {
    const emptyObj = (x) => isObj(x) && !Object.keys(x).length;
    // Bottom-up: an emptied object inside (focused.options) goes first, then the container.
    const clean = (p, deep) => {
      const v = getIn(state, p);
      if (!isObj(v)) return;
      if (deep) for (const k of Object.keys(v)) if (isObj(v[k])) clean([...p, k], true);
      if (emptyObj(getIn(state, p)) && !emptyObj(getIn(loaded, p))) setIn(state, p, undefined);
    };
    // An overlay is pruned deep (an empty object in it overrides nothing); others (cues,
    // where an empty highlight means a tint) only as a whole.
    for (const { path: p, deep } of prunable) clean(p, deep);
  }

  // onChange first, so a context function the caller derives from the object (a card's
  // "now" marks, template previews) sees this edit when the watchers run.
  const emit = () => {
    checkConds();
    prune();
    onChange(clone(state));
    for (const w of watchers) w();
  };

  function checkConds() {
    const set = [];
    for (const c of conds) {
      c.node.hidden = !matches(c.expr, c.holder() || {});
      if (c.node.hidden && getIn(state, c.path) !== undefined) set.push(c);
    }
    // Fields hidden for this kind that still have a value (e.g. after a kind switch).
    hiddenSet.hidden = !set.length;
    if (!set.length) return hiddenSet.replaceChildren();
    hiddenSet.replaceChildren(
      el('span', { text: `Not shown here but still set: ${set.map((c) => c.label).join(', ')}. ` }),
      el('button', {
        type: 'button', class: 'sf-btn sf-remove-hidden', text: 'Remove',
        onclick: () => {
          for (const c of set) setIn(state, c.path, undefined);
          render();
          emit();
        },
      }));
  }

  function render() {
    gen += 1;
    fields = new Map();
    conds = [];
    checks = [];
    watchers = [];
    overlays = [];
    prunable = [];
    top.hidden = true;
    top.replaceChildren();
    body.replaceChildren(build(schema, [], { root: true }));
    checkConds();
  }

  // ---------------------------------------------------------------- dispatch

  function build(node0, path, opt = {}) {
    if (node0 && node0.type === 'ref') {
      if (refDepth >= MAX_REF_DEPTH) return refDeep(node0, path);
      refDepth += 1;
      try {
        const node = deref(node0, path);
        if (node.type === 'ref') return node.missing ? refMissing(node, path) : build(node, path, opt);
        return buildNode(node, path, opt);
      } finally {
        refDepth -= 1;
      }
    }
    return buildNode(node0, path, opt);
  }

  /** fn() with the read-only depth at `depth` (a folded row built later keeps its own). */
  function withRo(depth, fn) {
    const was = roDepth;
    roDepth = depth;
    try {
      return fn();
    } finally {
      roDepth = was;
    }
  }

  function buildNode(node, path, opt) {
    // A read-only structure (settings `nodes`): every leaf in it is disabled, and its
    // lists and maps have no add, remove or reorder.
    if (node.readOnly === true && STRUCT_TYPES.includes(node.type)) return withRo(roDepth + 1, () => buildNode0(node, path, opt));
    return buildNode0(node, path, opt);
  }

  function buildNode0(node, path, opt) {
    const get = () => (path.length ? getIn(state, path) : state);
    const v = get();
    if (!fits(node, v)) return misfit(node, path, v);
    switch (node.type) {
      case 'object': return object(node, path, opt);
      case 'oneOf': return oneOf(node, path, opt);
      case 'list': return list(node, path);
      case 'map': return map(node, path);
      case 'pluginOptions': return pluginOptions(node, path);
      case 'expr': return editors.exprWidget(host, node, path, opt);
      case 'template': return editors.templateWidget(host, node, path, opt);
      case 'icon': return editors.iconWidget(host, node, path, opt);
      case 'rule': return editors.ruleWidget(host, node, path, opt);
      case 'mergeRule': return editors.mergeRuleWidget(host, node, path, opt);
      case 'action': return editors.actionWidget(host, node, path, opt);
      case 'sourceAction': return editors.sourceActionWidget(host, node, path, opt);
      case 'gesture': return editors.gestureWidget(host, node, path, opt);
      case 'gestureSpec': return editors.gestureSpecWidget(host, node, path, opt);
      case 'sort': return editors.sortWidget(host, node, path, opt);
      case 'code': return editors.codeWidget(host, node, path, opt);
      case 'boolOrNumber': return editors.boolOrNumberWidget(host, node, path, opt);
      case 'textOrJson': return editors.textOrJsonWidget(host, node, path, opt);
      case 'textOrList': return editors.textOrListWidget(host, node, path, opt);
      case 'anyValue': return editors.anyValueWidget(host, node, path, opt);
      case 'themeVars': return editors.themeVarsWidget(host, node, path, opt);
      case 'layouts': return editors.layoutsWidget(host, node, path, opt);
      case 'cues': return cardEditors.cuesWidget(host, node, path, opt);
      case 'overlay':
        overlays.push(path);
        prunable.push({ path, deep: true });
        return cardEditors.overlayWidget(host, node, path, opt);
      case 'cueHighlight': return cardEditors.cueHighlightWidget(host, node, path, opt);
      default: return leaf(node, path, opt);
    }
  }

  /**
   * A `ref` node -> its def, with the ref node's own keys (label, help, showIf…) on top.
   * `{key}` in the name reads that key of the object holding the field (with refRoot,
   * the root object's when unset there). Unresolvable: the ref node with `missing` set.
   */
  function deref(node, path) {
    if (!node || node.type !== 'ref') return node;
    const parent = path.slice(0, -1);
    const holder = parent.length ? getIn(state, parent) : state;
    let missing = null;
    const name = String(node.ref ?? '').replace(/\{(\w+)\}/g, (_, k) => {
      let v = isObj(holder) ? holder[k] : undefined;
      if (v === undefined || v === '') v = inherited([...parent, k]); // under an overlay: the card's
      if ((v === undefined || v === '') && node.refRoot) v = state[k];
      if (typeof v !== 'string' || v === '') {
        missing = missing || { key: k };
        return '';
      }
      return v;
    });
    if (missing) return { ...node, missing };
    if (!has(defs, name)) {
      const m = /\{(\w+)\}/.exec(String(node.ref));
      return { ...node, missing: m ? { key: m[1], value: name } : { def: name } };
    }
    const { type: _t, ref: _r, refRoot: _rr, ...over } = node;
    return { ...defs[name], ...over };
  }

  /** A ref nested past MAX_REF_DEPTH (a def that contains itself): JSON, so the form still opens. */
  function refDeep(node, path) {
    const f = leaf({ type: 'json', label: node.label }, path, { label: node.label ?? String(path[path.length - 1] ?? '') });
    f.classList.add('sf-ref-deep');
    f.append(el('div', { class: 'sf-note', text: 'Nested too deep for the form. Edit it as JSON.' }));
    return f;
  }

  /** A ref that can't be resolved (no key yet, no def): its value as JSON, with why. */
  function refMissing(node, path) {
    const m = node.missing || {};
    const v = getIn(state, path);
    if (m.key && !m.value && v === undefined) {
      return el('div', { class: 'field sf-ref-missing', 'data-path': pathStr(path) },
        el('div', { class: 'field-label', text: node.label || String(path[path.length - 1] ?? '') }),
        el('div', { class: 'sf-note', text: `Pick a ${m.key} to see these.` }));
    }
    const f = leaf({ type: 'json', label: node.label, help: node.help }, path, { label: node.label ?? String(path[path.length - 1]) });
    f.classList.add('sf-ref-missing');
    let why = 'No form for this. Edit it as JSON.';
    if (m.key && m.value !== undefined) {
      const val = m.value.split('.').pop();
      why = `No form for ${m.key} "${val}". Edit it as JSON.`;
    } else if (m.key) {
      why = `Pick a ${m.key} to see these as fields. Until then, edit them as JSON.`;
    }
    f.append(el('div', { class: 'sf-note', text: why }));
    return f;
  }

  // The toolkit the widgets in editors.js build with (see its header).
  const host = {
    context,
    get: (path) => (path.length ? getIn(state, path) : state),
    root: () => state,
    prunable: (path) => prunable.push({ path, deep: false }),
    set: (path, v) => (path.length ? setIn(state, path, v) : (state = isObj(v) ? v : {})),
    emit: () => emit(),
    render: () => render(),
    renderSoon: () => renderSoon(),
    build: (node, path, opt) => build(node, path, opt),
    leaf: (node, path, opt) => leaf(node, path, opt),
    blank: (node) => blank(node),
    errorLine: (path) => errorLine(path),
    rowButtons: (...a) => rowButtons(...a),
    check: (node, path, label, problem) => checks.push({ node, path, label, problem }),
    shown: (n) => shown(n),
    readOnly: () => roDepth > 0,
    memo: (key) => {
      if (!memos.has(key)) memos.set(key, {});
      return memos.get(key);
    },
    watch: (fn) => watchers.push(fn),
    pathStr,
  };

  /** Register a container's own error line under its path. */
  function errorLine(path) {
    const line = el('div', { class: 'field-error sf-error', role: 'alert', hidden: true });
    fields.set(pathStr(path), {
      node: line,
      setError(msg) {
        line.textContent = msg || '';
        line.hidden = !msg;
      },
    });
    return line;
  }

  function fold(path, title, kids, cls) {
    const key = `${pathStr(path)}#${cls}`;
    const d = el('details', { class: cls, open: open.has(key) }, el('summary', { text: title }), kids);
    d.addEventListener('toggle', () => (d.open ? open.add(key) : open.delete(key)));
    return d;
  }

  const legend = (node, fallback) => node.label || fallback;

  // ---------------------------------------------------------------- leaves

  /**
   * registry.control() for a leaf. `opt.inContainer` (or node.keep): emptied values stay
   * ('' / null). `opt.controlOpts` go to control() (trim, validate, liveErrors);
   * `opt.problemLabel` names the field in invalid(); `opt.onValue(v, final)` takes the
   * value instead of the state (with `opt.initial` as the shown value).
   */
  function leaf(node, path, opt = {}) {
    const p = pathStr(path);
    let v = Object.prototype.hasOwnProperty.call(opt, 'initial') ? opt.initial : getIn(state, path);
    let type = node.type;
    let options = node.options;
    let def = node.default === undefined ? null : node.default;
    // Unset inside an overlay: a switch shows the base value; a select offers it as its
    // empty choice ("Same as the card (Table)").
    const inh = v === undefined && !opt.onValue ? inherited(path) : undefined;
    let inhLabel = null;
    if (inh !== undefined && type === 'bool' && typeof inh === 'boolean') def = inh;
    if (inh !== undefined && type === 'select' && ['string', 'number', 'boolean'].includes(typeof inh)) {
      const o = (options || []).find((x) => x.value === inh);
      inhLabel = `${node.placeholder || "The card's"} (${o ? o.label : String(inh)})`;
      def = null;
    }
    if (PICKER_TYPES.includes(type)) {
      const picked = pickerChoices(node);
      if (isPromise(picked)) return loading(node, path, picked, 'Loading…', () => leaf(node, path, opt));
      if (picked) {
        type = 'select';
        options = picked;
        if (Array.isArray(node.more)) options = [...node.more, ...options.filter((o) => !node.more.some((m) => m.value === o.value))];
      } else {
        type = 'string';
      }
      def = null;
    }
    // A select whose options hold booleans (focus: false): the <select> sees tokens.
    let decode = (x) => x;
    if (type === 'select' && options.some((o) => typeof o.value === 'boolean')) {
      const enc = (x) => (typeof x === 'boolean' ? `#${x}` : x);
      options = options.map((o) => ({ ...o, value: enc(o.value) }));
      if (def !== null) def = enc(def);
      v = enc(v);
      decode = (x) => (x === '#true' ? true : x === '#false' ? false : x);
    }
    if (type === 'select' && def === null) {
      const none = inhLabel || (node.type === 'node' ? 'This node' : node.placeholder || '—');
      if (!options.some((o) => o.value === '')) options = [{ value: '', label: none }, ...options];
      if (v === undefined || v === null) v = '';
    }
    const entry = {
      kind: 'settings', name: p, label: opt.label ?? node.label ?? String(path[path.length - 1] ?? ''), type,
      default: def, help: node.help, options, min: node.min, max: node.max, step: node.step,
      unit: node.unit, units: node.units, level: node.level || 'basic',
    };
    const field = registry.control(entry, v, (nv0, { final }) => {
      let nv = decode(nv0);
      if (node.blank && type === 'string' && nv === null) nv = ''; // emptied: "" (e.g. a nameless header)
      let out = nv;
      if (opt.onValue) return opt.onValue(nv, final);
      if (!opt.inContainer && !node.keep) {
        if (nv === null && !node.nullable) out = undefined;
        else if (nv === '' && type !== 'json' && !node.blank && !(typeof node.default === 'string' && node.default !== '')) out = undefined;
      } else if (nv === null && type !== 'json' && type !== 'rule' && type !== 'number' && !node.nullable) {
        out = ''; // an emptied text in a list/map row stays a (blank) string
      }
      setIn(state, path, out);
      emit();
      if (final && node.rerender) render();
    }, opt.controlOpts);
    field.setAttribute('data-path', p);
    const holder = path.length > 1 ? getIn(state, path.slice(0, -1)) : state;
    if (node.readOnly || roDepth > 0 || (node.readOnlyIf && matches(node.readOnlyIf, isObj(holder) ? holder : {}))) {
      field.classList.add('sf-readonly');
      for (const tag of ['input', 'select', 'textarea']) for (const i of field.querySelectorAll(tag)) i.disabled = true;
    }
    // A required (or `keep`) field holding "" — emptied, or seeded by a widget — is a
    // rejected edit too, as is "" in a typed rule row (opt.noEmpty); an absent key is
    // left to the server.
    const needsValue = (node.required || node.keep || opt.noEmpty) && !opt.onValue && !node.emptyOk;
    const emptyProblem = () => (needsValue && getIn(state, path) === '' && shown(field) ? `${entry.label} is needed` : null);
    checks.push({ node: field, path: p, label: opt.problemLabel || entry.label, problem: () => field.problem || emptyProblem() });
    if (type === 'json' && v === undefined && node.default === undefined) {
      const ta = field.querySelector('textarea'); // absent: an empty box, not "null"
      if (ta) ta.value = '';
    }
    if (node.required) field.classList.add('required');
    if (node.placeholder) {
      const input = field.querySelector('.field-text') || field.querySelector('.field-number') || field.querySelector('textarea');
      if (input) input.placeholder = node.placeholder;
    }
    // A set leaf in an overlay can go back to the card's value; a `blank` string to unset.
    const raw = getIn(state, path);
    const reset = (cls, text, title) => {
      const bar = el('div', { class: 'sf-field-tools' }, el('button', {
        type: 'button', class: `sf-btn ${cls}`, text, title, 'aria-label': `${entry.label}: ${title}`,
        onclick: () => {
          setIn(state, path, undefined);
          render();
          emit();
        },
      }));
      const before = field.querySelector('.field-help') || errLineOf(field);
      if (before && before.parentNode === field) field.insertBefore(bar, before);
      else field.append(bar);
    };
    if (!opt.onValue && !Object.prototype.hasOwnProperty.call(opt, 'initial') && raw !== undefined && roDepth === 0) {
      if (inheritable(path)) reset('sf-inherit-reset', "Use the card's", "use the card's value");
      else if (node.blank) reset('sf-unset', 'Use the default', 'remove this key (use the default)');
    }
    const errLine = errLineOf(field);
    fields.set(p, {
      node: field,
      setError(msg) {
        errLine.textContent = msg || '';
        errLine.hidden = !msg;
        field.classList.toggle('invalid', !!msg);
      },
    });
    return field;
  }

  const errLineOf = (field) => field.querySelector('.field-error');

  /** Is `path` inside an overlay, not through a list (so it has a card value to fall back to)? */
  function inheritable(path) {
    return overlays.some((pre) => path.length > pre.length && pre.every((k, i) => path[i] === k)
      && !path.slice(pre.length).some((k) => typeof k === 'number'));
  }

  /**
   * The value an unset leaf inside an `overlay` shows through: the root object's value at
   * the same path without the overlay's key (focused.options.header -> options.header),
   * as the deep merge would. Not through a list (lists replace whole).
   */
  function inherited(path) {
    for (const pre of overlays) {
      if (path.length <= pre.length || !pre.every((k, i) => path[i] === k)) continue;
      const rest = path.slice(pre.length);
      if (rest.some((k) => typeof k === 'number')) return undefined;
      return getIn(state, [...pre.slice(0, -1), ...rest]);
    }
    return undefined;
  }

  /** A value of the wrong shape: a JSON leaf, so it is shown and kept as is. */
  function misfit(node, path, v) {
    const f = leaf({ type: 'json', label: node.label, nullable: node.nullable }, path, { label: node.label ?? String(path[path.length - 1]) });
    f.classList.add('sf-misfit');
    f.append(el('div', { class: 'sf-note', text: "This value doesn't fit the form, so it is shown as JSON." }));
    return f;
  }

  /**
   * A field waiting on `promise` (a plugin list). When it settles, only this
   * placeholder is rebuilt (`rebuild()`), so focus and typing elsewhere are untouched.
   */
  function loading(node, path, promise, text, rebuild) {
    const mine = gen;
    const ph = el('div', { class: 'field sf-loading', 'data-path': pathStr(path) },
      el('div', { class: 'field-label', text: node.label || '' }), el('div', { class: 'sf-note', text }));
    const done = () => {
      const parent = ph.parentNode;
      if (mine !== gen || !parent) return;
      const fresh = rebuild();
      parent.insertBefore(fresh, ph);
      parent.removeChild(ph);
      for (const c of conds) if (c.node === ph) c.node = fresh;
      checkConds();
    };
    promise.then(done, done);
    return ph;
  }

  /** [{value, label}] for a picker, a Promise, or null (no choices: a text input). */
  function pickerChoices(node) {
    if (node.type === 'plugin') {
      const r = context.plugins ? context.plugins(state.node || '') : null;
      if (isPromise(r)) return r;
      if (!Array.isArray(r)) return null;
      return r.filter((x) => x && x.kind).map((x) => ({ value: x.kind, label: x.error ? `${x.kind} (failed to load)` : x.kind }));
    }
    const list = context[`${node.type}s`];
    return Array.isArray(list) ? list : null;
  }

  // ---------------------------------------------------------------- structure

  /** Build `fieldMap`'s fields at `path` into parts.basic / parts.adv; adds keys to `known`. */
  function fieldsInto(parts, fieldMap, path, known) {
    const holder = () => (path.length ? getIn(state, path) : state);
    for (const [key, sub] of Object.entries(fieldMap || {})) {
      known.add(key);
      if (sub.hidden) continue;
      const node = build(sub, [...path, key]);
      if (sub.showIf) conds.push({ node, expr: sub.showIf, holder, path: [...path, key], label: sub.label || key });
      (sub.level === 'advanced' ? parts.adv : parts.basic).push(node);
    }
  }

  /** The basic fields, one Advanced fold, then "Other fields" (unknown keys). */
  function assemble(parts, path, known) {
    const out = [...parts.basic];
    if (parts.adv.length) out.push(fold(path, 'Advanced', parts.adv, 'sf-advanced'));
    const other = otherFields(path, known);
    if (other) out.push(other);
    return out;
  }

  /** Unknown keys of the object at `path`, editable together as one JSON object. */
  function otherFields(path, known) {
    const obj = path.length ? getIn(state, path) : state;
    if (!isObj(obj)) return null;
    const keys = Object.keys(obj).filter((k) => !known.has(k));
    if (!keys.length) return null;
    const pick = Object.fromEntries(keys.map((k) => [k, obj[k]]));
    let current = keys;
    const entry = { kind: 'settings', name: `${pathStr(path) || '$'}#other`, label: 'Other fields', type: 'json', default: {}, level: 'basic',
      help: "Keys this form doesn't know. They are kept as they are." };
    const field = registry.control(entry, pick, (nv, { final }) => {
      const target = path.length ? getIn(state, path) : state;
      if (!isObj(target)) return;
      for (const k of current) delete target[k];
      const next = isObj(nv) ? nv : {};
      Object.assign(target, next);
      current = Object.keys(next);
      emit();
      if (final && current.some((k) => known.has(k))) render(); // a known key moved into the form
    });
    field.classList.add('sf-other-field');
    if (roDepth > 0) for (const i of field.querySelectorAll('textarea')) i.disabled = true;
    checks.push({ node: field, path: `${pathStr(path) || '$'}#other`, label: 'Other fields', problem: () => field.problem });
    return fold(path, `Other fields (${keys.length})`, [field], 'sf-other');
  }

  /**
   * An object node with `shorthand` whose value is a string (a table column "key"): one
   * field for the string, kept a string, and "More options…" to make it an object.
   */
  function shorthand(node, path, opt) {
    const sub = node.fields[node.shorthand] || { type: 'string' };
    const label = opt.label || legend(node, String(path[path.length - 1] ?? ''));
    const f = leaf({ ...sub, label }, path, { inContainer: true, label });
    const box = el('div', { class: 'sf-shorthand', 'data-shorthand': pathStr(path) }, f,
      el('button', {
        type: 'button', class: 'sf-btn sf-more', text: 'More options…', title: `${label}: more options`, 'aria-label': `${label}: more options`,
        onclick: () => {
          const cur = getIn(state, path);
          setIn(state, path, typeof cur === 'string' ? { [node.shorthand]: cur } : cur);
          render();
          emit();
        },
      }));
    return box;
  }

  function object(node, path, opt) {
    if (node.shorthand && typeof getIn(state, path) === 'string') return shorthand(node, path, opt);
    const label = legend(node, String(path[path.length - 1] ?? ''));
    const optional = node.optional === true && !opt.root && roDepth === 0;
    if (optional && getIn(state, path) === undefined) return optionalUnset(node, path, label);
    const box = el(opt.root ? 'div' : 'fieldset', { class: 'sf-object', 'data-path': pathStr(path) });
    if (!opt.root) box.append(el('legend', { class: 'sf-legend', text: label }));
    if (node.required && !opt.root) box.classList.add('required');
    if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
    if (!opt.root) box.append(errorLine(path));
    const known = new Set();
    const parts = { basic: [], adv: [] };
    fieldsInto(parts, node.fields, path, known);
    box.append(...assemble(parts, path, known));
    if (optional) {
      prunable.push({ path, deep: false }); // added and left empty: not stored
      box.append(el('div', { class: 'sf-rule-tools' }, el('button', {
        type: 'button', class: 'sf-btn sf-remove-object', text: 'Remove', title: `${label}: remove`, 'aria-label': `${label}: remove`,
        onclick: () => {
          setIn(state, path, undefined);
          render();
          emit();
        },
      })));
    }
    return box;
  }

  /**
   * An `optional` object that is unset (a menu item's `from`, a theme's `preview`): its
   * legend and a button that adds it. A new one's required text fields start as "", so
   * Save names them until they are filled in.
   */
  function optionalUnset(node, path, label) {
    const box = el('fieldset', { class: 'sf-object sf-optional-unset', 'data-path': pathStr(path) },
      el('legend', { class: 'sf-legend', text: label }));
    if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
    box.append(errorLine(path), el('button', {
      type: 'button', class: 'sf-btn sf-add sf-add-object', text: node.addLabel || `Add ${label.toLowerCase()}`,
      onclick: () => {
        const v = isObj(node.default) ? clone(node.default) : {};
        for (const [k, f] of Object.entries(node.fields || {})) {
          if (f && f.required && ['string', 'template'].includes(f.type) && !has(v, k)) v[k] = '';
        }
        setIn(state, path, v);
        render();
        emit();
      },
    }));
    return box;
  }

  function oneOf(node, path, opt) {
    const by = node.by;
    const obj = (path.length ? getIn(state, path) : state) || {};
    const cur = obj[by];
    const variant = has(node.variants, cur) ? node.variants[cur] : null;
    const box = el(opt.root ? 'div' : 'fieldset', { class: 'sf-object sf-oneof', 'data-path': pathStr(path) });
    if (!opt.root) box.append(el('legend', { class: 'sf-legend', text: legend(node, String(path[path.length - 1] ?? '')) }), errorLine(path));
    const options = Object.entries(node.variants).map(([value, vs]) => ({ value, label: vs.label || value }));
    if (cur === undefined) options.unshift({ value: '', label: 'Choose…' });
    const field = registry.control({
      kind: 'settings', name: pathStr([...path, by]), label: node.byLabel || by, type: 'select', default: null,
      help: node.byHelp, options, level: 'basic',
    }, cur === undefined ? '' : cur, (nv) => switchVariant(node, path, nv));
    field.setAttribute('data-path', pathStr([...path, by]));
    field.classList.add('required', 'sf-by');
    const errLine = field.querySelector('.field-error');
    fields.set(pathStr([...path, by]), { node: field, setError(msg) { errLine.textContent = msg || ''; errLine.hidden = !msg; field.classList.toggle('invalid', !!msg); } });
    box.append(field);
    // The variant's fields, then the common ones; one Advanced fold and one
    // "Other fields" for both.
    const known = new Set([by]);
    const parts = { basic: [], adv: [] };
    if (variant) fieldsInto(parts, variant.fields, path, known);
    fieldsInto(parts, node.fields, path, known);
    box.append(...assemble(parts, path, known));
    return box;
  }

  function switchVariant(node, path, next) {
    const obj = path.length ? getIn(state, path) : state;
    if (!isObj(obj) || next === '') return;
    const key = pathStr(path);
    const saved = stash.get(key) || {};
    const old = has(node.variants, obj[node.by]) ? node.variants[obj[node.by]] : null;
    const nextFields = (has(node.variants, next) && node.variants[next].fields) || {};
    if (old) {
      const mine = {};
      for (const k of Object.keys(old.fields || {})) {
        // Keys the common fields or the new variant also declare stay.
        if (k in obj && !has(node.fields, k) && !has(nextFields, k)) {
          mine[k] = obj[k];
          delete obj[k];
        }
      }
      saved[obj[node.by]] = mine;
    }
    obj[node.by] = next;
    Object.assign(obj, saved[next] || {});
    delete saved[next];
    stash.set(key, saved);
    render();
    emit();
  }

  function rowButtons(onUp, onDown, onRemove, i, n) {
    const b = (cls, text, label, fn, disabled) => el('button', { type: 'button', class: `sf-btn ${cls}`, text, 'aria-label': label, title: label, onclick: fn, disabled });
    return el('div', { class: 'sf-row-tools' },
      onUp ? b('sf-up', '↑', 'Move up', onUp, i === 0) : null,
      onDown ? b('sf-down', '↓', 'Move down', onDown, i === n - 1) : null,
      b('sf-remove', '✕', 'Remove', onRemove, false));
  }

  /** "Column 2: host · Host · Icon per value": a folded row's summary (`node.summary` fields). */
  function summaryText(it, v, label) {
    if (typeof v === 'string') return `${label}: ${v}`;
    const parts = [];
    for (const k of node2list(it)) {
      const x = isObj(v) ? v[k] : undefined;
      if (x === undefined || x === null || x === '' || typeof x === 'object') continue;
      const f = it.fields && it.fields[k];
      const o = f && Array.isArray(f.options) ? f.options.find((opt) => opt.value === x) : null;
      parts.push(o ? o.label : String(x));
    }
    return parts.length ? `${label}: ${parts.join(' · ')}` : label;
  }
  const node2list = (it) => (Array.isArray(it.summary) ? it.summary : []);

  /**
   * A list. With `summary` (field names), each object (or shorthand string) row is a
   * <details> whose summary shows those fields; its form is built on first open (a table
   * of many columns stays light), and rows stay open across re-renders. New rows open.
   */
  function list(node, path) {
    const items = getIn(state, path);
    const arr = Array.isArray(items) ? items : [];
    const box = el('fieldset', { class: 'sf-list', 'data-path': pathStr(path) },
      el('legend', { class: 'sf-legend', text: legend(node, String(path[path.length - 1])) }));
    if (node.required) box.classList.add('required');
    if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
    box.append(errorLine(path));
    const rowKey = (i) => `${pathStr([...path, i])}#row`;
    // Open rows follow their item when rows move or go.
    const moveOpen = (perm) => {
      const was = arr.map((_, i) => open.has(rowKey(i)));
      arr.forEach((_, i) => open.delete(rowKey(i)));
      perm.forEach((from, to) => { if (from !== null && was[from]) open.add(rowKey(to)); });
    };
    const change = (fn, perm) => () => {
      const a = getIn(state, path);
      const next = Array.isArray(a) ? a : [];
      if (perm) moveOpen(perm(next.length));
      fn(next);
      setIn(state, path, next);
      render();
      emit();
    };
    const idx = (n) => Array.from({ length: n }, (_, k) => k);
    const swap = (i, j) => (n) => { const p = idx(n); [p[i], p[j]] = [p[j], p[i]]; return p; };
    const rows = el('div', { class: 'sf-rows' });
    const summary = node2list(node);
    const ro = roDepth;
    arr.forEach((v, i) => {
      const it0 = deref(node.item, [...path, i]);
      const it = { ...it0, label: `${it0.label || 'Item'} ${i + 1}` };
      const make = () => withRo(ro, () => build(it, [...path, i], { inContainer: true, label: it.label }));
      let content;
      if (summary.length && (isObj(v) || typeof v === 'string')) {
        const key = rowKey(i);
        const isOpen = open.has(key);
        const sumEl = el('summary', { class: 'sf-fold-summary', text: summaryText({ ...it0, summary }, v, it.label) });
        const err = el('span', { class: 'field-error sf-fold-error', role: 'alert', hidden: true });
        const d = el('details', { class: 'sf-fold-row', open: isOpen, 'data-fold': pathStr([...path, i]) }, sumEl, err);
        // An error for a shut row shows on it (setErrors opens it).
        fields.set(pathStr([...path, i]), { node: sumEl, setError(msg) { err.textContent = msg || ''; err.hidden = !msg; } });
        let built = false;
        const fill = () => {
          if (built) return;
          built = true;
          d.append(make());
          checkConds();
        };
        if (isOpen) fill();
        d.addEventListener('toggle', () => {
          if (d.open) {
            open.add(key);
            fill();
          } else {
            open.delete(key);
          }
        });
        content = d;
      } else {
        content = make();
      }
      rows.append(el('div', { class: 'sf-row', 'data-index': String(i) },
        el('div', { class: 'sf-row-body' }, content),
        ro ? null : rowButtons(
          change((a) => a.splice(i - 1, 2, a[i], a[i - 1]), swap(i - 1, i)),
          change((a) => a.splice(i, 2, a[i + 1], a[i]), swap(i, i + 1)),
          change((a) => a.splice(i, 1), (n) => idx(n - 1).map((k) => (k < i ? k : k + 1))), i, arr.length)));
    });
    if (!arr.length) rows.append(el('div', { class: 'sf-note sf-empty', text: 'None yet.' }));
    if (ro) {
      box.append(rows);
      return box;
    }
    box.append(rows, el('button', {
      type: 'button', class: 'sf-btn sf-add', text: node.addLabel || 'Add',
      onclick: change((a) => {
        open.add(rowKey(a.length));
        a.push(blank(deref(node.item, [...path, a.length])));
      }),
    }));
    return box;
  }


  function map(node, path) {
    const obj = getIn(state, path);
    const entries = Object.entries(isObj(obj) ? obj : {});
    const box = el('fieldset', { class: 'sf-map', 'data-path': pathStr(path) },
      el('legend', { class: 'sf-legend', text: legend(node, String(path[path.length - 1])) }));
    if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
    box.append(errorLine(path));
    const keyLabel = node.keyLabel || 'Key';
    /** Replace the object with `fn(entries)` (keeps key order), then re-render. */
    const rebuild = (fn, soon = false) => {
      const next = Object.fromEntries(fn(Object.entries(getIn(state, path) || {})));
      setIn(state, path, Object.keys(next).length ? next : undefined);
      if (soon) renderSoon();
      else render();
      emit();
    };
    const rows = el('div', { class: 'sf-rows' });
    const ro = roDepth > 0;
    // keyOptions: the usual keys, suggested (any key still works).
    let listId;
    if (Array.isArray(node.keyOptions) && node.keyOptions.length && !ro) {
      listId = `sf-keys-${++keyListSeq}`;
      box.append(el('datalist', { id: listId }, node.keyOptions.map((o) => el('option', { value: String(o.value), label: o.label }))));
    }
    for (const [k] of entries) {
      const keyInput = el('input', { type: 'text', class: 'sf-key field-text', value: k, list: listId, disabled: ro, 'aria-label': `${keyLabel} (${k})` });
      const keyErr = el('div', { class: 'field-error', role: 'alert', hidden: true });
      let keyProblem = null; // a rename that couldn't apply (the old key is kept)
      checks.push({ node: keyInput, path: `${pathStr([...path, k])}#key`, label: keyLabel, problem: () => keyProblem });
      keyInput.addEventListener('change', () => {
        const nk = keyInput.value.trim();
        const taken = nk !== k && Object.prototype.hasOwnProperty.call(getIn(state, path) || {}, nk);
        keyProblem = !nk ? `${keyLabel} can't be empty` : taken ? `${nk} is already used` : null;
        keyErr.textContent = keyProblem || '';
        keyErr.hidden = !keyProblem;
        if (keyProblem) return;
        // Re-rendered after the click that blurred the key (if any), so it still lands.
        if (nk !== k) rebuild((es) => es.map(([ek, ev]) => [ek === k ? nk : ek, ev]), true);
      });
      const valueNode = build({ ...node.value, label: node.value.label || 'Value' }, [...path, k], { inContainer: true });
      rows.append(el('div', { class: 'sf-row sf-map-row', 'data-key': k },
        el('div', { class: 'sf-row-body' },
          el('label', { class: 'field sf-key-field' }, el('span', { class: 'field-label', text: keyLabel }), keyInput, keyErr),
          valueNode),
        ro ? null : rowButtons(null, null, () => rebuild((es) => es.filter(([ek]) => ek !== k)), 0, 1)));
    }
    if (!entries.length) rows.append(el('div', { class: 'sf-note sf-empty', text: 'None yet.' }));
    if (ro) {
      box.append(rows);
      return box;
    }
    const newKey = el('input', { type: 'text', class: 'sf-new-key field-text', placeholder: keyLabel, list: listId, 'aria-label': `New ${keyLabel.toLowerCase()}` });
    const addErr = el('div', { class: 'field-error', role: 'alert', hidden: true });
    const add = () => {
      const k = newKey.value.trim();
      const cur = getIn(state, path) || {};
      if (!k || Object.prototype.hasOwnProperty.call(cur, k)) {
        addErr.textContent = !k ? `Type a ${keyLabel.toLowerCase()} first` : `${k} is already used`;
        addErr.hidden = false;
        return;
      }
      rebuild((es) => [...es, [k, blank(node.value)]]);
    };
    newKey.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    box.append(rows, el('div', { class: 'sf-add-row' }, newKey, el('button', { type: 'button', class: 'sf-btn sf-add', text: 'Add', onclick: add })), addErr);
    return box;
  }

  /** A plugin's OPTIONS as fields; JSON when the plugin or its node can't be listed. */
  function pluginOptions(node, path) {
    const parent = path.slice(0, -1);
    const holder = (parent.length ? getIn(state, parent) : state) || {};
    const name = holder[node.plugin];
    const where = state.node ? `node ${state.node}` : 'this node';
    const r = context.plugins ? context.plugins(state.node || '') : null;
    if (isPromise(r)) return loading(node, path, r, `Loading the plugins of ${where}…`, () => pluginOptions(node, path));
    const note = (text) => {
      const f = leaf({ type: 'json', label: node.label, help: node.help }, path, { label: node.label });
      f.classList.add('sf-plugin-json');
      f.append(el('div', { class: 'sf-note', text }));
      return f;
    };
    if (!Array.isArray(r)) {
      const why = isObj(r) && r.error ? `: ${r.error}` : '';
      return note(`Couldn't list the plugins of ${where}${why}. Edit the options as JSON.`);
    }
    if (!name) return note('Pick a plugin to see its options.');
    const plugin = r.find((x) => x && x.kind === name);
    if (!plugin) return note(`No plugin "${name}" on ${where}. Edit the options as JSON.`);
    const sub = optionsSchema(plugin.options);
    const box = object({ ...sub, label: node.label || 'Options', help: node.help }, path, {});
    box.classList.add('sf-plugin-options');
    if (!Object.keys(sub.fields).length) box.append(el('div', { class: 'sf-note', text: 'This plugin has no options.' }));
    return box;
  }

  // ---------------------------------------------------------------- API

  function setErrors(details) {
    for (const f of fields.values()) f.setError('');
    const rest = [];
    for (const d of Array.isArray(details) ? details : []) {
      const msg = typeof d === 'string' ? d : JSON.stringify(d);
      const p = errorPath(msg);
      let target = null;
      if (p) {
        const segs = segments(p);
        for (let n = segs.length; n > 0 && !target; n--) target = fields.get(joinSegs(segs.slice(0, n))) || null;
      }
      if (target && !shown(target.node)) target = null; // hidden by showIf: show it at the top
      if (target) {
        target.setError(msg);
        for (let n = target.node; n && n !== root; n = n.parentNode) if (n.tagName === 'DETAILS') n.open = true;
      } else {
        rest.push(msg);
      }
    }
    top.replaceChildren(...(rest.length ? [el('ul', {}, rest.map((m) => el('li', { text: m })))] : []));
    top.hidden = !rest.length;
    return rest;
  }

  render();
  return {
    el: root,
    value: () => clone(state),
    setValue(v) {
      state = isObj(v) ? clone(v) : {};
      loaded = clone(state);
      stash.clear();
      memos.clear();
      render();
    },
    setErrors,
    /** Inputs holding a rejected edit (their value isn't in value()): [{path, label, problem}]. */
    invalid: () => checks
      .filter((c) => c.problem() && inForm(c.node))
      .map((c) => ({ path: c.path, label: c.label, problem: c.problem() })),
  };
}

/**
 * One value of any schema type (a rule spec, a gesture list) with the schemaForm API:
 * value() is the value itself (undefined = unset). Its fields' paths start at "value".
 */
export function schemaField(schema, value, { onChange = () => {}, context = {} } = {}) {
  const wrap = (v) => (v === undefined ? {} : { value: v });
  const form = schemaForm({ type: 'object', fields: { value: schema }, defs: schema.defs }, wrap(value), {
    context, onChange: (o) => onChange(o.value),
  });
  return {
    el: form.el,
    value: () => form.value().value,
    setValue: (v) => form.setValue(wrap(v)),
    setErrors: form.setErrors,
    invalid: form.invalid,
  };
}
