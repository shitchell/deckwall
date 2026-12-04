// `{{ }}` templates (contract: v0 plan §1.3; vectors: spec/template-vectors.json).
// Mirrors app/template.py. The browser never sees secrets, so
// `{{secret:NAME}}` always renders as "" here.
//
// Known divergence (not covered by vectors): JS objects list integer-like keys
// first, so `{"b":1,"2":0}` renders/serialises as `{"2":0,"b":1}` here but in
// insertion order in Python. Avoid integer-like keys where order matters.

const TAG = '\\{\\{((?:(?!\\}\\})[\\s\\S])*)\\}\\}';
const TAG_RE = new RegExp(TAG, 'g');
const SINGLE_TAG_RE = new RegExp('^' + TAG + '$');
const MARKER = 'b64:';

const SECRET_RE = /^secret\s*:\s*([A-Za-z0-9_.-]+)$/;
const PATH_RE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+|\[[0-9]+\])*$/;
const SEG_RE = /([A-Za-z0-9_-]+)|\[([0-9]+)\]/g;
const FILTER_NAME_RE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*/;
const BARE_ARG_RE = /^\s*([^|\s'"]+)\s*$/;
const NUM_RE = /^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;
const INT_ARG_RE = /^[0-9]+$/;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
// Filters whose argument must be an integer literal; otherwise they are skipped.
const INT_ARG_FILTERS = ['round', 'fixed'];
const ESCAPES = { n: '\n', '\\': '\\', "'": "'", '"': '"' };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- formatting

export function toJSON(v) {
  const s = JSON.stringify(v === undefined ? null : v);
  return s === undefined ? 'null' : s;
}

export function toStr(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return toJSON(v);
  return String(v);
}

// ------------------------------------------------------------------ numbers

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && NUM_RE.test(v)) return Number(v);
  return null;
}

// The arg was validated against INT_ARG_RE in evalTag.
const places = (arg) => (arg === null ? 0 : Math.min(100, Number(arg)));

// Round half away from zero on the shortest decimal form of x (like Python's
// Decimal(repr(x)).quantize(..., ROUND_HALF_UP)), so 2.675 -> 2.68.
function roundHalf(x, n) {
  const sign = x < 0 ? -1 : 1;
  const s = String(Math.abs(x));
  if (s.includes('e')) return (sign * Math.round(Math.abs(x) * 10 ** n)) / 10 ** n;
  return sign * Number(Math.round(Number(s + 'e' + n)) + 'e-' + n);
}

function fRound(v, arg) {
  const x = toNumber(v);
  if (x === null || !Number.isFinite(x)) return v;
  return roundHalf(x, places(arg)) || 0;
}

function fFixed(v, arg) {
  const x = toNumber(v);
  if (x === null || !Number.isFinite(x)) return v;
  const n = places(arg);
  const out = roundHalf(x, n).toFixed(n);
  return /^-[0.]*$/.test(out) ? out.slice(1) : out;
}

// ------------------------------------------------------------------ filters

function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Lone surrogates become U+FFFD (as TextEncoder and the Python side do).
const urlencode = (s) => encodeURIComponent(s.replace(LONE_SURROGATE_RE, '\ufffd'));

export const FILTERS = {
  default: (v, arg) => (v === null || v === undefined || v === '' ? arg ?? '' : v),
  upper: (v) => toStr(v).toUpperCase(),
  lower: (v) => toStr(v).toLowerCase(),
  round: fRound,
  fixed: fFixed,
  count: (v) => {
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'string') return [...v].length;
    if (isObj(v)) return Object.keys(v).length;
    return 0;
  },
  json: (v) => toJSON(v),
  urlencode: (v) => urlencode(toStr(v)),
  join: (v, arg) => (Array.isArray(v) ? v.map(toStr).join(arg ?? ', ') : v),
  base64: (v) => b64(toStr(v)),
};

// ------------------------------------------------------------------ parsing

function splitPipes(src) {
  const parts = [];
  let buf = '';
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      buf += c;
      if (c === '\\' && i + 1 < src.length) buf += src[++i];
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
      buf += c;
    } else if (c === '|') {
      parts.push(buf);
      buf = '';
    } else {
      buf += c;
    }
  }
  if (quote) return null;
  parts.push(buf);
  return parts;
}

function parseFilter(part) {
  const m = FILTER_NAME_RE.exec(part);
  if (!m) return null;
  const name = m[1];
  let rest = part.slice(m[0].length);
  if (!rest) return [name, null];
  if (rest[0] !== ':') return null;
  rest = rest.slice(1).trim();
  if (rest[0] === "'" || rest[0] === '"') {
    const q = rest[0];
    let out = '';
    let i = 1;
    while (i < rest.length && rest[i] !== q) {
      if (rest[i] === '\\' && i + 1 < rest.length) {
        i++;
        out += ESCAPES[rest[i]] ?? rest[i];
      } else {
        out += rest[i];
      }
      i++;
    }
    if (i >= rest.length || rest.slice(i + 1).trim()) return null;
    return [name, out];
  }
  const b = BARE_ARG_RE.exec(rest);
  return b ? [name, b[1]] : null;
}

const cache = new Map();

function parseTag(content) {
  if (cache.has(content)) return cache.get(content);
  let parsed = null;
  const parts = splitPipes(content);
  if (parts) {
    const head = parts[0].trim();
    const sm = SECRET_RE.exec(head);
    let ref = null;
    let kind = null;
    if (sm) {
      kind = 'secret';
      ref = sm[1];
    } else if (PATH_RE.test(head)) {
      kind = 'path';
      ref = [...head.matchAll(SEG_RE)].map((m) => (m[2] !== undefined ? Number(m[2]) : m[1]));
    }
    if (kind) {
      const filters = parts.slice(1).map(parseFilter);
      if (!filters.includes(null)) parsed = { kind, ref, filters };
    }
  }
  if (cache.size >= 512) cache.delete(cache.keys().next().value);
  cache.set(content, parsed);
  return parsed;
}

function lookup(ctx, segs) {
  let cur = ctx;
  for (let seg of segs) {
    if (Array.isArray(cur)) {
      if (typeof seg === 'string') {
        if (!/^\d+$/.test(seg)) return null;
        seg = Number(seg);
      }
      cur = seg < cur.length ? cur[seg] : null;
    } else if (isObj(cur)) {
      cur = Object.prototype.hasOwnProperty.call(cur, String(seg)) ? cur[String(seg)] : null;
    } else {
      return null;
    }
    if (cur === null || cur === undefined) return null;
  }
  return cur;
}

function evalTag(content, ctx) {
  const parsed = parseTag(content);
  if (!parsed) return null;
  let value = parsed.kind === 'secret' ? '' : lookup(ctx, parsed.ref);
  for (const [name, arg] of parsed.filters) {
    const fn = Object.prototype.hasOwnProperty.call(FILTERS, name) ? FILTERS[name] : null;
    if (!fn) continue;
    if (INT_ARG_FILTERS.includes(name) && arg !== null && !INT_ARG_RE.test(arg)) continue;
    value = fn(value, arg);
  }
  return value;
}

// ------------------------------------------------------------------ public

function interpolate(tpl, ctx) {
  return tpl.replace(TAG_RE, (_, content) => toStr(evalTag(content, ctx)));
}

function markerPos(tpl) {
  let last = 0;
  for (const m of tpl.matchAll(TAG_RE)) {
    const i = tpl.slice(0, m.index).indexOf(MARKER, last);
    if (i >= 0) return i;
    last = m.index + m[0].length;
  }
  return tpl.indexOf(MARKER, last);
}

// The optional third argument (secrets) is accepted for signature parity with
// Python and ignored: secrets never reach the browser.
export function render(tpl, ctx) {
  if (typeof tpl !== 'string') return toStr(tpl);
  const pos = markerPos(tpl);
  if (pos < 0) return interpolate(tpl, ctx);
  const rest = interpolate(tpl.slice(pos + MARKER.length), ctx);
  return interpolate(tpl.slice(0, pos), ctx) + b64(rest);
}

export function render_value(tpl, ctx) {
  if (typeof tpl !== 'string') return tpl;
  const m = SINGLE_TAG_RE.exec(tpl);
  return m ? evalTag(m[1], ctx) : render(tpl, ctx);
}

export function render_obj(obj, ctx) {
  if (Array.isArray(obj)) return obj.map((v) => render_obj(v, ctx));
  if (isObj(obj)) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = render_obj(v, ctx);
    return out;
  }
  return render_value(obj, ctx);
}

export { render_value as renderValue, render_obj as renderObj };
