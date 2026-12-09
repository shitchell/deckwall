// Card-only widgets for the card form (graphical config, Phase 3; design:
// docs/plans/2026-12-08-graphical-config-design.md). schemaform.js dispatches these
// schema types here, with the same (host, node, path, opt) -> Element contract as
// editors.js (see its header for `host`):
//   cues          a card's update cues (docs/config.md "Update cues"): a Basic | Advanced
//                 switch over the one `cues` object. Basic is the cues object's own `on`,
//                 `sound`, `highlight` and `toast`; Advanced is its `rules` list (a `when`
//                 and the same effects per rule); `watch` applies in both. Switching
//                 converts (Basic -> its one compiled rule; Advanced -> Basic only when the
//                 rules are one rule Basic can show). Every edit changes only its own key,
//                 so an untouched `cues` is kept exactly.
//   overlay       a card's `focused` overlay: an object form of its fields (the card's own
//                 view schemas, through `ref`), a hint that lists replace, and "Copy the
//                 card's columns" (a focused table's columns are a whole list).
//   cueHighlight  (internal) a cue's `highlight`: {style, for}, or absent / null = none.
// Plain DOM, textContent only, no libraries, Chromium 106.
import { compileBasic, SOUNDS, HIGHLIGHT_STYLES, DEFAULT_HIGHLIGHT_STYLE, DEFAULT_HIGHLIGHT_FOR } from './cues/rules.js';

export const CARD_WIDGET_TYPES = ['cues', 'overlay'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const none = (x) => x === undefined || x === null;

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'role' || k === 'title') node.setAttribute(k, v);
    else node[k] = v;
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}

const btn = (cls, text, onclick, title) => el('button', { type: 'button', class: `sf-btn ${cls}`, text, onclick, title, 'aria-label': title });

/** Put `node` right after `ref` (in ref's parent). */
function insertAfter(ref, node) {
  if (ref && ref.parentNode) ref.parentNode.insertBefore(node, ref.nextSibling);
}

/** The first element under `root` whose data-path is `p`. */
function byPath(root, p) {
  for (const c of root.children || []) {
    if (c.getAttribute?.('data-path') === p) return c;
    const hit = byPath(c, p);
    if (hit) return hit;
  }
  return null;
}

// ------------------------------------------------------------------ cues

export const CUE_ON = [['added', 'New rows'], ['changed', 'Changed rows'], ['any', 'Any change']];
const STYLE_LABELS = { tint: 'Tint', badge: 'Dot', pulse: 'Pulse', field: 'Changed fields only' };
// The `when` Basic compiles each `on` to (cues/rules.js), and back.
const WHEN_ON = new Map(CUE_ON.map(([on]) => [compileBasic({ on })[0].when, on]));
const BASIC_KEYS = ['on', 'sound', 'highlight', 'toast']; // Basic's own keys (Advanced drops them)
const RULE_KEYS = ['when', 'sound', 'highlight', 'toast'];

/**
 * Advanced rules -> the Basic keys they stand for ({on, sound?, highlight?, toast?}), or
 * null when Basic can't show them exactly: anything but one rule whose `when` is one Basic
 * compiles to and whose effects are ones Basic offers.
 */
export function cuesFromRules(rules) {
  if (!Array.isArray(rules) || rules.length !== 1 || !isObj(rules[0])) return null;
  const r = rules[0];
  if (Object.keys(r).some((k) => !RULE_KEYS.includes(k)) || !WHEN_ON.has(r.when)) return null;
  if (!none(r.sound) && !SOUNDS.includes(r.sound)) return null;
  if (!none(r.toast) && typeof r.toast !== 'string') return null;
  const hl = r.highlight;
  if (!none(hl) && !(isObj(hl)
    && Object.keys(hl).every((k) => k === 'style' || k === 'for')
    && (none(hl.style) || HIGHLIGHT_STYLES.includes(hl.style))
    && (none(hl.for) || typeof hl.for === 'string' || (typeof hl.for === 'number' && hl.for >= 0)))) return null;
  const out = { on: WHEN_ON.get(r.when) };
  for (const k of ['sound', 'highlight', 'toast']) if (!none(r[k])) out[k] = clone(r[k]);
  return out;
}

/**
 * `cues` switched to Advanced: Basic's keys become its one compiled rule. When `rules`
 * are already there (left from an earlier Advanced, which a Basic cues keeps), they are
 * kept as they are, and so are Basic's keys (Advanced ignores them): nothing is replaced.
 */
export function cuesToAdvanced(cues) {
  const c = isObj(cues) ? cues : {};
  if (c.rules !== undefined) {
    const { mode: _m, ...keep } = c;
    return { mode: 'advanced', ...keep };
  }
  const rest = {};
  for (const [k, v] of Object.entries(c)) if (k !== 'mode' && k !== 'rules' && !BASIC_KEYS.includes(k)) rest[k] = v;
  return { mode: 'advanced', ...rest, rules: compileBasic(c) };
}

/** `cues` switched to Basic, or null when its rules are more than Basic can show. */
export function cuesToBasic(cues) {
  const c = isObj(cues) ? cues : {};
  const b = c.rules === undefined ? {} : cuesFromRules(c.rules);
  if (!b) return null;
  const rest = {};
  for (const [k, v] of Object.entries(c)) if (k !== 'mode' && k !== 'rules' && !BASIC_KEYS.includes(k)) rest[k] = v;
  return { mode: 'basic', ...rest, ...b };
}

const SOUND_FIELD = {
  type: 'select', label: 'Sound', placeholder: 'None',
  options: SOUNDS.map((s) => ({ value: s, label: s })),
};
const TOAST_FIELD = { type: 'template', label: 'Toast', placeholder: 'none', help: 'Optional message. Templates work, e.g. {{row.name}}.' };
const HIDDEN = (type = 'json') => ({ type, hidden: true });

const BASIC_SCHEMA = {
  type: 'object',
  fields: {
    mode: HIDDEN('string'),
    watch: HIDDEN(),
    on: { type: 'select', label: 'When', default: 'any', options: CUE_ON.map(([value, label]) => ({ value, label })) },
    sound: SOUND_FIELD,
    highlight: { type: 'cueHighlight', label: 'Highlight' },
    toast: TOAST_FIELD,
  },
};

const RULE_SCHEMA = {
  type: 'object',
  label: 'Rule',
  fields: {
    when: {
      type: 'expr', label: 'When', placeholder: 'every change', now: false,
      help: "row, old, change (kind, key, fields), changes and data, e.g. row.state == 'idle' && 'state' in change.fields",
    },
    sound: SOUND_FIELD,
    highlight: { type: 'cueHighlight', label: 'Highlight' },
    toast: TOAST_FIELD,
  },
};

const WATCH_SCHEMA = {
  type: 'list', label: 'Only these fields', addLabel: 'Add field',
  help: 'Only changes to these fields count; none means any field.',
  item: { type: 'string', label: 'Field' },
};

/**
 * A card's `cues`: Basic | Advanced (the mode buttons), `watch`, then Basic's fields or
 * Advanced's rule rows; "Remove cues" takes the key out. context.previewSound(name), when
 * given, backs the ▶ button next to each sound.
 */
// The mode shown for a card without cues (nothing is written until a cue is set): form
// host -> {path: mode}.
const shownModes = new WeakMap();

export function cuesWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? 'Update cues';
  const c = host.get(path);
  host.prunable?.(path);
  if (!shownModes.has(host)) shownModes.set(host, new Map());
  const shown = shownModes.get(host);
  if (isObj(c)) shown.delete(p);
  const mode = isObj(c) ? (c.mode === 'advanced' ? 'advanced' : 'basic') : shown.get(p) || 'basic';
  const box = el('fieldset', { class: 'sf-cues', 'data-path': p }, el('legend', { class: 'sf-legend', text: label }));
  if (node.help) box.append(el('div', { class: 'field-help', text: node.help }));
  box.append(host.errorLine(path));
  const note = el('p', { class: 'sf-note sf-cues-note', role: 'status', hidden: true });
  const warn = (msg) => {
    note.textContent = msg || '';
    note.hidden = !msg;
  };
  const setMode = (m) => {
    if (m === mode) return;
    const cur = host.get(path);
    if (!isObj(cur)) {
      // No cues yet: only what shows changes.
      shown.set(p, m);
      host.render();
      return;
    }
    const next = m === 'advanced' ? cuesToAdvanced(cur) : cuesToBasic(cur);
    if (!next) {
      warn('These rules are more than Basic can show (Basic is one rule with a When of new, changed or any rows), so they stay in Advanced. Change them here, or replace them with a single simple rule first.');
      return;
    }
    host.set(path, next);
    host.render();
    host.emit();
  };
  const modes = el('div', { class: 'row cues-modes', role: 'group', 'aria-label': 'Cue mode' },
    ['basic', 'advanced'].map((m) => el('button', {
      type: 'button', class: 'sf-btn cues-mode', 'data-mode': m, text: m === 'basic' ? 'Basic' : 'Advanced',
      'aria-pressed': String(m === mode), onclick: () => setMode(m),
    })));
  box.append(modes, note);
  if (mode === 'advanced' && isObj(c) && BASIC_KEYS.some((k) => has(c, k))) {
    warn("Basic's settings (when, sound, highlight, toast) are kept under Other fields; Advanced uses only the rules below.");
  }
  // Advanced with no cues yet: "Add rule" makes them ({mode: advanced, rules: [{}]}).
  if (mode === 'advanced' && !isObj(c)) {
    box.append(el('div', { class: 'sf-note sf-empty', text: 'No update cues yet.' }),
      el('div', { class: 'sf-rule-tools' }, btn('sf-add sf-add-cue-rule', 'Add rule', () => {
        host.set(path, { mode: 'advanced', rules: [{}] });
        host.render();
        host.emit();
      }, 'Add an Advanced cue rule')));
    return box;
  }
  box.append(host.build(WATCH_SCHEMA, [...path, 'watch']));
  const preview = (field, soundPath) => {
    const play = host.context.previewSound;
    if (!field || typeof play !== 'function') return;
    // In a tools row under the select (not in .field-input, which setValue rebuilds).
    const bar = el('div', { class: 'sf-field-tools' }, btn('cues-preview', '▶ Preview', () => {
      const name = host.get(soundPath);
      play(typeof name === 'string' ? name : '');
    }, 'Preview sound'));
    const before = field.querySelector('.field-help') || field.querySelector('.field-error');
    if (before && before.parentNode === field) field.insertBefore(bar, before);
    else field.append(bar);
  };
  if (mode === 'basic') {
    const basic = host.build(BASIC_SCHEMA, path, { root: true });
    basic.classList.add('cues-basic');
    box.append(basic);
    preview(byPath(basic, host.pathStr([...path, 'sound'])), [...path, 'sound']);
  } else {
    const rules = host.build({ type: 'list', label: 'Rules', addLabel: 'Add rule', item: RULE_SCHEMA, help: 'Every matching rule applies (the most urgent sound plays).' }, [...path, 'rules']);
    rules.classList.add('cues-advanced');
    box.append(rules);
    const list = host.get([...path, 'rules']);
    (Array.isArray(list) ? list : []).forEach((_, i) => preview(byPath(rules, host.pathStr([...path, 'rules', i, 'sound'])), [...path, 'rules', i, 'sound']));
    // Keys of `cues` besides mode, watch and rules (e.g. Basic keys left in a hand-written
    // Advanced cues): kept, and editable under "Other fields".
    box.append(host.build({ type: 'object', fields: { mode: HIDDEN('string'), watch: HIDDEN(), rules: HIDDEN() } }, path, { root: true }));
  }
  if (isObj(c)) {
    box.append(el('div', { class: 'sf-rule-tools' }, btn('danger sf-remove-cues', 'Remove cues', () => {
      host.set(path, undefined);
      host.render();
      host.emit();
    }, 'Remove the update cues')));
  }
  return box;
}

/** A cue's `highlight`: a style ('' = none: the key is removed) and, when set, how long. */
export function cueHighlightWidget(host, node, path, opt = {}) {
  const p = host.pathStr(path);
  const label = opt.label ?? node.label ?? 'Highlight';
  const v = host.get(path);
  const hl = isObj(v) ? v : null;
  const box = el('div', { class: 'sf-cue-highlight', 'data-path': p });
  const style = hl ? (none(hl.style) ? DEFAULT_HIGHLIGHT_STYLE : hl.style) : '';
  box.append(host.leaf({
    type: 'select', label, placeholder: 'None',
    options: HIGHLIGHT_STYLES.map((s) => ({ value: s, label: STYLE_LABELS[s] || s })),
  }, [...path, 'style'], {
    initial: style,
    onValue: (nv) => {
      const cur = host.get(path);
      if (!nv) host.set(path, undefined);
      else if (isObj(cur)) cur.style = nv;
      else host.set(path, { style: nv });
      host.render();
      host.emit();
    },
  }));
  if (hl) {
    box.append(host.leaf({ type: 'duration', label: 'For', placeholder: DEFAULT_HIGHLIGHT_FOR, help: 'How long the highlight lasts, e.g. 30s or 2m.' }, [...path, 'for']));
  }
  return box;
}

// ------------------------------------------------------------------ focused overlay

/**
 * Where "Copy the card's columns" copies from and to, or null: a table card's
 * options.columns (the overlay showing a table), or a stack card's section columns
 * (the overlay showing a stack), when the overlay has no columns of its own there.
 */
export function overlayColumns(card, over) {
  const c = isObj(card) ? card : {};
  const o = isObj(over) ? over : {};
  const view = typeof o.view === 'string' && o.view ? o.view : c.view;
  const get = (obj, keys) => keys.reduce((x, k) => (isObj(x) ? x[k] : undefined), obj);
  for (const [v, keys] of [['table', ['options', 'columns']], ['stack', ['options', 'section', 'options', 'columns']]]) {
    if (view !== v || c.view !== v) continue;
    const src = get(c, keys);
    if (Array.isArray(src) && get(o, keys) === undefined) return { keys, columns: src };
  }
  return null;
}

/**
 * A card's `focused` overlay: its fields (sparse: only what is set is stored), a hint
 * that lists replace on the deep merge, "Copy the card's columns" and "Remove the
 * overlay".
 */
export function overlayWidget(host, node, path, opt = {}) {
  const box = host.build({ type: 'object', label: node.label, help: node.help, fields: node.fields || {} }, path, opt);
  box.classList.add('sf-overlay');
  const hint = el('div', {
    class: 'sf-note sf-overlay-hint',
    text: "Only what you set here changes while the card is focused; everything else stays the card's. Objects merge key by key, but lists replace: columns set here are the whole column list, not additions.",
  });
  const legendEl = box.querySelector('legend');
  if (legendEl && legendEl.parentNode === box) insertAfter(legendEl, hint);
  else box.insertBefore(hint, box.firstChild);
  const tools = el('div', { class: 'sf-rule-tools' });
  const copy = overlayColumns(host.root(), host.get(path));
  if (copy) {
    tools.append(btn('sf-copy-columns', "Copy the card's columns", () => {
      const cur = overlayColumns(host.root(), host.get(path));
      if (!cur) return;
      host.set([...path, ...cur.keys], clone(cur.columns));
      host.render();
      host.emit();
    }, "Copy the card's columns into the overlay, to edit them here"));
  }
  if (has(host.root(), path[path.length - 1]) && path.length === 1) {
    tools.append(btn('danger sf-remove-overlay', 'Remove the overlay', () => {
      host.set(path, undefined);
      host.render();
      host.emit();
    }, 'Remove the focused overlay'));
  }
  if (tools.children.length) box.append(tools);
  return box;
}
