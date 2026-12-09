// Registry client + the shared form-control factory (v0.1 plan, "Shared contracts → R").
// The registry (spec/registry.json, served at GET /api/registry) labels, groups, types,
// levels and defaults every theme variable and setting. The settings page (U4) and the
// theme editor (U5) generate their forms from it with control(); nothing else builds
// these inputs. Plain native inputs, no innerHTML, no libraries, Chromium 106.
//
// CONTRACT
//   load({fetch}?)            -> Promise<registry>. Cached; fetch defaults to
//                                getJSON('/api/registry'). use(reg) sets it directly.
//   entries(kind, {group, level}?) -> [entry] in file order. kind: 'themeVars' | 'settings'.
//   groups(kind)              -> ordered group names.
//   get(name)                 -> entry or null (theme var or dotted settings key).
//                                entries() and get() return the shared registry objects:
//                                treat them as READ-ONLY (copy before changing anything).
//   label(name)               -> the entry's label, or name itself when unknown.
//   check(entry, value)       -> null when fine, else a short problem ("is not a colour").
//                                Twin of app/registry.py check(); spec/registry-vectors.json.
//   control(entry, value, onChange, opts?) -> HTMLElement (the "field"), see below.
//     opts.choices      [{value, label}] for a rule-type entry: single-value choices (see
//                       "rule" below). entry.choices ('themes' | 'dashboards') names the
//                       config kind the caller should list; control() never fetches.
//     opts.albumPicker  true shows the image "Pick from album" button (see "image").
//     opts.trim         false keeps a string's leading/trailing spaces (templates); the
//                       default trims what text inputs emit.
//     opts.validate     (value) -> problem string | null, run after check(): a value it
//                       rejects is never emitted (shared editors: expr, template).
//     opts.liveErrors   true shows problems while typing too, not only on commit.
//     opts.multiline    true: a string edits in a textarea.field-text.field-multiline
//                       (newlines kept; implies no trim).
//
// An entry: {name, kind, label, group, type, level: 'basic'|'advanced', default, help?,
//   min?, max?, step?, unit?, units?, options?: [{value, label}], choices?, schema?}. Types:
//   color, size, font, image, blur, number, select, bool, duration, rule, json, string.
//   `schema` (rule entries): the spec/schemas node of the shared editor the settings page
//   uses instead of control() (schemaform.js schemaField; settings.js schemaSetting).
//
// DURATION has two meanings: for themeVars a CSS time ("200ms", ".3s"); for settings a
// number of seconds or "500ms" / "30s" / "10m" / "1h" (app/config.py parse_duration).
//
// VALUES: for kind 'themeVars' a value is always a CSS string ("#1a2130", "12px",
// "0.4"); for 'settings' it is the JSON value (600, true, "zoom", [rules...]).
// value undefined/null renders entry.default (except settings whose default is null).
//
// onChange(value, {final}) fires only with values that pass check():
//   final=false while dragging a slider / colour picker or typing (live preview),
//   final=true  on commit (change/blur). The settings page saves on final only; the
//   theme editor previews every call. Problems are SHOWN only on commit (no red text
//   mid-typing); a valid value clears them at any time.
//
// FIELD DOM (class names U2/U4/U5 style; the field is a <div>):
//   .field.field-<type>[data-name][data-level]
//     label.field-label (for = the main input) + span.field-name (themeVars: the --var)
//     div.field-input  holding the inputs:
//       color    input[type=color].field-color + input[type=range].field-alpha (0-100 %)
//                + input.field-text (any CSS colour)
//       size     input[type=range].field-range + input[type=number].field-number
//                + select.field-unit (when units has >1) | span.field-unit-label;
//                changing the unit converts px/rem/em (1rem = 1em = 16px), and clamps
//                to the new unit's range; a value that isn't number+unit (calc(),
//                var()) gets input.field-text only
//       blur     range + number, unit px (0-40)
//       number   range (when min and max) + number + span.field-unit-label (unit);
//                a settings value of null with a null default: an empty number input
//                (emptied emits null)
//       select   select.field-select (an unknown current value is kept as an extra option)
//       font     select.field-select of option stacks + "Custom" + input.field-text
//       bool     input[type=checkbox][role=switch].field-switch
//       image    input.field-text (a bare https://... or /path becomes url("...")) +
//                button.field-pick ("Pick from album"; only with opts.albumPicker) +
//                button.field-none + button.field-gradient per gradient preset
//       duration, string   input.field-text (a settings string whose default is null
//                          emits null when emptied)
//       json     textarea.field-json (pretty JSON; parse errors shown; emptied emits
//                null, which for settings means "back to the default")
//       rule     as json; but with opts.choices AND a plain string (or null) value:
//                select.field-select of the choices (an unknown current value is kept
//                as "Custom: x") + a last "Use rules…" option that swaps in the
//                textarea seeded with [value] (no onChange). A value that is already a
//                rule list shows the textarea + button.field-mode "Use a single value",
//                which swaps back to the select, set to the list's first plain string
//                (else the default), and emits that value (final).
//     div.field-help (when help) and div.field-error[role=alert] (hidden unless invalid)
//   field.setValue(v) re-renders the inputs from v without calling onChange (Revert/Undo).
//   field.problem is the current input's rejection (set while typing too; null once an
//   input is valid or after setValue), so a form can refuse to save a kept old value.
//   A settings duration typed as a bare number ("45") emits the number (seconds); a
//   null-default settings number emptied by the user emits null.
//   The image "Pick from album" button dispatches a bubbling, cancelable CustomEvent
//   'pick-image' on the field, detail {entry, set(value)}. The listener calls
//   ev.preventDefault() (to say it handled it), opens its album browser, then calls
//   set('url("/media/<album>/<path>?size=screen")') to apply the photo (final).
import { getJSON } from './api.js';

const KINDS = ['themeVars', 'settings'];
const BLUR_MAX_PX = 40;
// Mirrors app/registry.py (which uses re.ASCII; JS \d is ASCII-only already).
const NUM = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const NUMBER_RE = new RegExp(`^[-+]?${NUM}(?:[eE][-+]?\\d+)?$`);
const VAR_RE = /^var\(\s*--[\w-]+\s*(,[\s\S]*)?\)$/;
const HEX_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_FUNC_RE = /^(?:rgba?|hsla?|hwb)\([\s\S]*\)$/;
const NAMED_RE = /^[a-zA-Z]+$/;
const LENGTH_RE = new RegExp(`^-?${NUM}(px|rem|em|vh|vw|vmin|vmax|%|pt|ch|ex|cm|mm|in)$`);
const LENGTH_FUNC_RE = /^(?:calc|min|max|clamp)\([\s\S]*\)$/;
const CSS_TIME_RE = new RegExp(`^${NUM}(ms|s)$`);
const DURATION_RE = new RegExp(`^${NUM}(ms|s|m|h)$`); // app/config.py parse_duration
const IMAGE_RE = /^(?:url|image-set|(?:repeating-)?(?:linear|radial|conic)-gradient)\([\s\S]*\)$/;
const BLUR_RE = new RegExp(`^(${NUM})(px)?$`);
const SIZE_PARTS_RE = new RegExp(`^(-?${NUM})([a-z%]+)$`);
// Default slider ranges per unit, when the entry's min/max (given in units[0]) don't apply.
const PX_PER_UNIT = { px: 1, rem: 16, em: 16 };
const UNIT_RANGE = { px: [0, 100, 1], rem: [0, 6, 0.05], em: [0, 6, 0.05], vh: [0, 100, 1], vw: [0, 100, 1], '%': [0, 100, 1] };
export const GRADIENTS = [
  ['Dusk', 'linear-gradient(160deg, #1d2b4a, #0f1420)'],
  ['Sunrise', 'linear-gradient(160deg, #f6d365, #fda085)'],
  ['Ocean', 'linear-gradient(160deg, #2b5876, #4e4376)'],
  ['Forest', 'linear-gradient(160deg, #134e3a, #0b2018)'],
];

let reg = null;
let pending = null;

// ----------------------------------------------------------------------- data

/** Set the registry directly (tests, or a page that already has it). */
export function use(r) {
  for (const kind of KINDS) {
    for (const [name, e] of Object.entries(r[kind] || {})) {
      e.name = name;
      e.kind = kind;
    }
  }
  reg = r;
  pending = Promise.resolve(r);
  return r;
}

export function load({ fetch = () => getJSON('/api/registry') } = {}) {
  if (!pending) {
    pending = Promise.resolve()
      .then(fetch)
      .then(use, (err) => {
        pending = null; // let the next call retry
        throw err;
      });
  }
  return pending;
}

function need() {
  if (!reg) throw new Error('registry not loaded: await load() first');
  return reg;
}

export function groups(kind) {
  return [...(need().groups?.[kind] || [])];
}

/** The node roles a setting applies to (its `roles`; default home only). */
export const roles = (e) => (Array.isArray(e?.roles) && e.roles.length ? e.roles : ['home']);

/** Entries of `kind`, in file order; `role` keeps the settings that apply to that node role. */
export function entries(kind, { group, level, role } = {}) {
  return Object.values(need()[kind] || {}).filter(
    (e) => (group === undefined || e.group === group) && (level === undefined || e.level === level)
      && (role === undefined || roles(e).includes(role)),
  );
}

export function get(name) {
  const r = need();
  return r.themeVars?.[name] || r.settings?.[name] || null;
}

export function label(name) {
  return (reg && get(name)?.label) || name;
}

// --------------------------------------------------------------------- checks

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

function toNumber(s) {
  if (typeof s !== 'string' || !NUMBER_RE.test(s.trim())) return null;
  const v = Number(s.trim());
  return Number.isFinite(v) ? v : null;
}

function fmt(n) {
  return n === undefined || n === null ? 'any' : String(n);
}

function rangeProblem(e, v) {
  if ((e.min != null && v < e.min) || (e.max != null && v > e.max)) {
    return `must be from ${fmt(e.min)} to ${fmt(e.max)}`;
  }
  return null;
}

function selectProblem(e, v) {
  const allowed = (e.options || []).map((o) => o.value);
  return allowed.includes(v) ? null : `must be one of ${allowed.map((a) => `'${a}'`).join(', ')}`;
}

const isSize = (s) => s === '0' || LENGTH_RE.test(s) || LENGTH_FUNC_RE.test(s);

function cssProblem(e, value) {
  const s = value.trim();
  if (VAR_RE.test(s)) return null;
  switch (e.type) {
    case 'color':
      return HEX_RE.test(s) || COLOR_FUNC_RE.test(s) || NAMED_RE.test(s) ? null : 'is not a colour';
    case 'size':
      return isSize(s) ? null : 'is not a CSS length (like 12px or 1rem)';
    case 'blur': {
      const m = BLUR_RE.exec(s);
      if (!m || (m[2] === undefined && Number(m[1]) !== 0)) return 'is not a blur in px (like 8px)';
      return Number(m[1]) > BLUR_MAX_PX ? `must be from 0 to ${BLUR_MAX_PX}px` : null;
    }
    case 'number': {
      const v = toNumber(s);
      return v === null ? 'is not a number' : rangeProblem(e, v);
    }
    case 'duration':
      return CSS_TIME_RE.test(s) ? null : 'is not a time (like 200ms or .3s)';
    case 'image':
      return s === 'none' || IMAGE_RE.test(s) ? null : 'is not an image (none, url("...") or a gradient)';
    case 'font':
      return s ? null : 'is empty';
    case 'select':
      return selectProblem(e, s);
    default:
      return null;
  }
}

function settingProblem(e, value) {
  const t = e.type;
  const d = e.default;
  if (value === null && (d === null || t === 'rule' || t === 'json')) return null;
  switch (t) {
    case 'number':
      return isNum(value) ? rangeProblem(e, value) : 'is not a number';
    case 'bool':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'duration':
      if (isNum(value) && value >= 0) return null;
      return typeof value === 'string' && DURATION_RE.test(value.trim())
        ? null
        : 'is not a duration (like 30s, 10m or 1h)';
    case 'select':
      return selectProblem(e, value);
    case 'json': {
      const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
      if (isObj(d) && !isObj(value)) return 'must be an object';
      if (Array.isArray(d) && !Array.isArray(value)) return 'must be a list';
      return null;
    }
    case 'rule':
      return null;
    default:
      if (typeof value !== 'string') return 'must be a string';
      return t === 'string' ? null : cssProblem(e, value);
  }
}

/** null when `value` fits `entry`, else a short problem. Twin of app/registry.py check(). */
export function check(entry, value) {
  if (entry.kind === 'themeVars') return typeof value === 'string' ? cssProblem(entry, value) : 'must be a string';
  return settingProblem(entry, value);
}

// -------------------------------------------------------------------- colours

/** '#rgb[a]', '#rrggbb[aa]', 'rgb()/rgba()' -> {r, g, b, a}; anything else -> null. */
export function parseColor(s) {
  s = String(s).trim();
  if (HEX_RE.test(s)) {
    let h = s.slice(1);
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const n = (i) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 100) / 100 : 1 };
  }
  const m = /^rgba?\(([^)]*)\)$/i.exec(s);
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const chan = (p) => (p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p));
  const [r, g, b] = parts.slice(0, 3).map(chan);
  let a = parts.length === 4 ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
  if (![r, g, b, a].every(Number.isFinite)) return null;
  const clamp = (v, hi) => Math.min(hi, Math.max(0, v));
  return { r: Math.round(clamp(r, 255)), g: Math.round(clamp(g, 255)), b: Math.round(clamp(b, 255)), a: clamp(a, 1) };
}

const hex2 = (n) => n.toString(16).padStart(2, '0');

/** {r, g, b, a} -> '#rrggbb' when opaque, else 'rgba(r, g, b, a)'. */
export function formatColor({ r, g, b, a }) {
  if (a >= 1) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`;
}

// ------------------------------------------------------------------- controls

let seq = 0;

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('aria-') || k === 'role' || k === 'for' || k.startsWith('data-')) node.setAttribute(k, v);
    else node[k] = v;
  }
  for (const kid of kids) if (kid) node.append(kid);
  return node;
}

function option(value, text) {
  return el('option', { value, text });
}

function on(node, types, fn) {
  for (const t of types.split(' ')) node.addEventListener(t, fn);
}

/** x rounded to a multiple of step, without float noise (0.1 + 0.2 -> 0.3). */
function roundTo(x, step) {
  const decimals = (String(step).split('.')[1] || '').length;
  return Number((Math.round(x / step) * step).toFixed(decimals));
}

const stringify = (v) => (v === undefined ? '' : JSON.stringify(v, null, 2));

/**
 * Build the field for `entry` showing `value` (see CONTRACT above).
 * onChange(value, {final}) gets only values that pass check(entry, value).
 */
export function control(entry, value, onChange = () => {}, opts = {}) {
  const css = entry.kind === 'themeVars';
  const id = `reg-${++seq}`;
  const field = el('div', { class: `field field-${entry.type}`, 'data-name': entry.name, 'data-level': entry.level });
  const lab = el('label', { class: 'field-label', for: id, text: entry.label || entry.name });
  if (css) lab.append(' ', el('span', { class: 'field-name', text: entry.name }));
  const box = el('div', { class: 'field-input' });
  const err = el('div', { class: 'field-error', role: 'alert', hidden: true });
  field.append(lab, box);
  if (entry.help) field.append(el('div', { class: 'field-help', text: entry.help }));
  field.append(err);

  const showError = (msg) => {
    err.textContent = msg || '';
    err.hidden = !msg;
    field.classList.toggle('invalid', !!msg);
  };
  // Every input funnels through here: check, then pass a valid value on. A problem is
  // shown only on commit (final); a valid value clears any shown problem.
  // field.problem: the input's current rejection (typing included), null when the
  // last input was valid, so a form can refuse to save a value the user never saw kept.
  const fail = (msg, final) => {
    field.problem = msg;
    if (final || opts.liveErrors) showError(msg);
    return false;
  };
  const emit = (v, final) => {
    const problem = check(entry, v);
    if (problem) return fail(`${typeof v === 'string' ? v : JSON.stringify(v)} ${problem}`, final);
    const extra = opts.validate ? opts.validate(v) : null;
    if (extra) return fail(extra, final);
    field.problem = null;
    showError('');
    onChange(v, { final });
    return true;
  };
  // A null-default settings number emptied by the user: no value (null).
  const emptiedNumber = (input) => !css && input.value === '' && entry.default === null;
  const current = (v) => (v === undefined || (v === null && entry.default !== null) ? entry.default : v);
  const aria = (what) => `${entry.label || entry.name} ${what}`;

  const builders = { color, size, blur: size, number, select, font, bool, image, rule, json };
  const render = (v) => {
    box.replaceChildren();
    field.problem = null;
    showError('');
    (builders[entry.type] || text)(current(v));
  };
  field.setValue = render;
  render(value);
  return field;

  // --- per type (each fills `box`; the first input gets `id`) ---

  function text(v) {
    const value = v === null || v === undefined ? '' : String(v);
    const input = opts.multiline
      ? el('textarea', { id, class: 'field-text field-multiline', spellcheck: false, rows: Math.min(12, value.split('\n').length + 1), value })
      : el('input', { type: 'text', id, class: 'field-text', value });
    const read = () => {
      const s = opts.trim === false || opts.multiline ? input.value : input.value.trim();
      if (!css && s === '' && entry.default === null) return null;
      // A settings duration may be a bare number of seconds (parse_duration).
      if (!css && entry.type === 'duration' && /^\d+(\.\d+)?$/.test(s)) return Number(s);
      return s;
    };
    on(input, 'input', () => emit(read(), false));
    on(input, 'change', () => emit(read(), true));
    box.append(input);
  }

  function color(v) {
    const parsed = parseColor(v);
    const picker = el('input', { type: 'color', id, class: 'field-color', value: parsed ? formatColor({ ...parsed, a: 1 }) : '#000000' });
    const alpha = el('input', {
      type: 'range', class: 'field-alpha', min: '0', max: '100', step: '1',
      value: String(Math.round((parsed ? parsed.a : 1) * 100)), 'aria-label': aria('opacity (%)'),
    });
    const txt = el('input', { type: 'text', class: 'field-text', value: v == null ? '' : String(v), 'aria-label': aria('(CSS colour)') });
    const fromPicker = (final) => {
      const p = parseColor(picker.value) || { r: 0, g: 0, b: 0 };
      const out = formatColor({ ...p, a: Number(alpha.value) / 100 });
      txt.value = out;
      emit(out, final);
    };
    on(picker, 'input', () => fromPicker(false));
    on(picker, 'change', () => fromPicker(true));
    on(alpha, 'input', () => fromPicker(false));
    on(alpha, 'change', () => fromPicker(true));
    const fromText = (final) => {
      const s = txt.value.trim();
      if (!emit(s, final)) return;
      const p = parseColor(s);
      if (p) {
        picker.value = formatColor({ ...p, a: 1 });
        alpha.value = String(Math.round(p.a * 100));
      }
    };
    on(txt, 'input', () => fromText(false));
    on(txt, 'change', () => fromText(true));
    box.append(picker, alpha, txt);
  }

  // A range + number pair; `out(n)` turns the number into the emitted value.
  function slider(n, [min, max, step], out, unitNode) {
    const range = el('input', { type: 'range', class: 'field-range', min: String(min), max: String(max), step: String(step), value: String(n), 'aria-label': aria('slider') });
    const num = el('input', { type: 'number', id, class: 'field-number', min: String(min), max: String(max), step: String(step), value: String(n) });
    const from = (src, other, final) => {
      if (emptiedNumber(src)) return emit(null, final);
      if (src.value === '' || !Number.isFinite(Number(src.value))) return fail('is not a number', final);
      other.value = src.value;
      emit(out(Number(src.value)), final);
    };
    on(range, 'input', () => from(range, num, false));
    on(range, 'change', () => from(range, num, true));
    on(num, 'input', () => from(num, range, false));
    on(num, 'change', () => from(num, range, true));
    box.append(range, num);
    if (unitNode) box.append(unitNode);
    return { range, num };
  }

  function size(v) {
    const isBlur = entry.type === 'blur';
    const units = isBlur ? ['px'] : entry.units || ['px'];
    const s = String(v ?? '').trim();
    const m = SIZE_PARTS_RE.exec(s);
    const zero = s === '0';
    if (!zero && (!m || !units.includes(m[2]))) return text(v); // calc(), var(), odd units
    let unit = zero ? units[0] : m[2];
    const n = zero ? 0 : Number(m[1]);
    const limits = (u) => {
      if (isBlur) return [0, BLUR_MAX_PX, 1];
      if (u === units[0] && entry.min != null && entry.max != null) return [entry.min, entry.max, entry.step || 1];
      return UNIT_RANGE[u] || [0, 100, 1];
    };
    let unitNode;
    if (units.length > 1) {
      unitNode = el('select', { class: 'field-unit', 'aria-label': aria('unit') }, ...units.map((u) => option(u, u)));
      unitNode.value = unit;
    } else {
      unitNode = el('span', { class: 'field-unit-label', text: unit });
    }
    const out = (x) => `${x}${unit}`;
    const { range, num } = slider(n, limits(unit), out, unitNode);
    if (units.length > 1) {
      on(unitNode, 'change', () => {
        const from = unit;
        unit = unitNode.value;
        const [lo, hi, st] = limits(unit);
        let x = Number(num.value) || 0;
        if (PX_PER_UNIT[from] && PX_PER_UNIT[unit]) x = (x * PX_PER_UNIT[from]) / PX_PER_UNIT[unit];
        x = Math.min(hi, Math.max(lo, roundTo(x, st)));
        for (const input of [range, num]) Object.assign(input, { min: String(lo), max: String(hi), step: String(st), value: String(x) });
        emit(out(x), true);
      });
    }
  }

  function number(v) {
    const n = css ? toNumber(String(v ?? '')) : v;
    if (!css && n === null && entry.default === null) return emptyNumber();
    if (!isNum(n)) return text(v);
    const has = entry.min != null && entry.max != null;
    const unitNode = entry.unit ? el('span', { class: 'field-unit-label', text: entry.unit }) : null;
    const out = (x) => (css ? String(x) : x);
    if (has) return slider(n, [entry.min, entry.max, entry.step || 1], out, unitNode);
    const num = el('input', { type: 'number', id, class: 'field-number', value: String(n), step: String(entry.step || 'any') });
    const read = (final) => {
      if (emptiedNumber(num)) return emit(null, final);
      if (num.value !== '') emit(out(Number(num.value)), final);
    };
    on(num, 'input', () => read(false));
    on(num, 'change', () => read(true));
    box.append(num);
    if (unitNode) box.append(unitNode);
  }

  // A settings number with no value and a null default: an empty number input that
  // emits a number, or null when emptied again (schema forms' optional numbers).
  function emptyNumber() {
    const num = el('input', { type: 'number', id, class: 'field-number', value: '', step: String(entry.step || 'any') });
    const read = () => (num.value === '' ? null : Number(num.value));
    on(num, 'input', () => emit(read(), false));
    on(num, 'change', () => emit(read(), true));
    box.append(num);
    if (entry.unit) box.append(el('span', { class: 'field-unit-label', text: entry.unit }));
  }

  function select(v) {
    const sel = el('select', { id, class: 'field-select' }, ...(entry.options || []).map((o) => option(o.value, o.label)));
    if (!(entry.options || []).some((o) => o.value === v)) sel.append(option(v, `Custom: ${v}`));
    sel.value = v;
    on(sel, 'change', () => emit(sel.value, true));
    box.append(sel);
  }

  function font(v) {
    const CUSTOM = '__custom__';
    const known = (entry.options || []).some((o) => o.value === v);
    const sel = el('select', { id, class: 'field-select' }, ...(entry.options || []).map((o) => option(o.value, o.label)), option(CUSTOM, 'Custom…'));
    sel.value = known ? v : CUSTOM;
    const txt = el('input', { type: 'text', class: 'field-text', value: v == null ? '' : String(v), 'aria-label': aria('(font names, comma separated)') });
    txt.hidden = known;
    on(sel, 'change', () => {
      txt.hidden = sel.value !== CUSTOM;
      if (sel.value !== CUSTOM) {
        txt.value = sel.value;
        emit(sel.value, true);
      }
    });
    on(txt, 'input', () => emit(txt.value.trim(), false));
    on(txt, 'change', () => emit(txt.value.trim(), true));
    box.append(sel, txt);
  }

  function bool(v) {
    const checked = css ? v === 'true' : v === true;
    const sw = el('input', { type: 'checkbox', id, class: 'field-switch', role: 'switch', checked });
    on(sw, 'change', () => emit(css ? String(sw.checked) : sw.checked, true));
    box.append(sw);
  }

  function image(v) {
    const txt = el('input', { type: 'text', id, class: 'field-text', value: v == null ? '' : String(v), placeholder: 'https://… or url("…") or a gradient' });
    // A bare URL or path becomes url("...").
    const read = () => {
      const s = txt.value.trim();
      return /^(https?:\/\/|\/)/.test(s) ? `url("${s.replace(/"/g, '%22')}")` : s;
    };
    const set = (s, final = true) => {
      txt.value = s;
      emit(s, final);
    };
    on(txt, 'input', () => emit(read(), false));
    on(txt, 'change', () => set(read()));
    const pick = opts.albumPicker ? el('button', { type: 'button', class: 'field-pick', text: 'Pick from album' }) : null;
    if (pick) {
      on(pick, 'click', () => {
        field.dispatchEvent(new CustomEvent('pick-image', { bubbles: true, cancelable: true, detail: { entry, set } }));
      });
    }
    const none = el('button', { type: 'button', class: 'field-none', text: 'None' });
    on(none, 'click', () => set('none'));
    const presets = GRADIENTS.map(([name, g]) => {
      const b = el('button', { type: 'button', class: 'field-gradient', title: name, 'aria-label': `${name} gradient` });
      b.style.backgroundImage = g;
      on(b, 'click', () => set(g));
      return b;
    });
    box.append(...[txt, pick, none, ...presets].filter(Boolean));
  }

  function json(v) {
    const ta = el('textarea', { id, class: 'field-json', spellcheck: false, rows: Math.min(12, stringify(v).split('\n').length + 1), value: stringify(v) });
    const read = (final) => {
      let parsed;
      try {
        parsed = ta.value.trim() === '' ? null : JSON.parse(ta.value);
      } catch (e) {
        return fail(`not valid JSON: ${e.message}`, final);
      }
      emit(parsed, final);
    };
    on(ta, 'input', () => read(false));
    on(ta, 'change', () => read(true));
    box.append(ta);
    return ta;
  }

  // A rule spec: with opts.choices, a plain value gets a select (see CONTRACT).
  function rule(v) {
    const choices = opts.choices;
    if (!choices) return json(v);
    if (typeof v === 'string' || v === null) return single(v === null ? entry.default : v);
    const ta = json(v);
    const back = el('button', { type: 'button', class: 'field-mode', text: 'Use a single value' });
    on(back, 'click', () => {
      let parsed;
      try {
        parsed = JSON.parse(ta.value);
      } catch {
        parsed = null;
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const first = list.find((x) => typeof x === 'string');
      const pick = first !== undefined ? first : entry.default;
      box.replaceChildren();
      showError('');
      single(pick);
      emit(pick, true);
    });
    box.append(back);

    function single(s) {
      const RULES = '__rules__';
      const sel = el('select', { id, class: 'field-select' }, ...choices.map((c) => option(c.value, c.label)));
      if (!choices.some((c) => c.value === s)) sel.append(option(s, `Custom: ${s}`));
      sel.append(option(RULES, 'Use rules…'));
      sel.value = s;
      let cur = s;
      on(sel, 'change', () => {
        if (sel.value !== RULES) {
          cur = sel.value;
          return emit(cur, true);
        }
        box.replaceChildren();
        showError('');
        rule([cur]);
      });
      box.append(sel);
    }
  }
}
