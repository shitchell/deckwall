// `{{ }}` templates (contract: v0 plan §1.3; vectors: spec/template-vectors.json).
// Mirrors app/template.py. The browser never sees secrets, so
// `{{secret:NAME}}` always renders as "" here.
//
// Known divergence (not covered by vectors): JS objects list integer-like keys
// first, so `{"b":1,"2":0}` renders/serialises as `{"2":0,"b":1}` here but in
// insertion order in Python. Avoid integer-like keys where order matters.
//
// Known divergence (vectors marked js_only): the `tz` filter resolves IANA zone
// names here (Intl); Python 3.8 has no zone data, so there they render "" (never a
// guessed zone). Local-time %Z uses one rule on both sides ("UTC", "GMT+8",
// "GMT+5:30"), not the platform's abbreviations, so it matches.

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
  if (v instanceof Zoned) return v.toString();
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

// Temperature units: a number in, a number out; anything else passes through.
const unit = (f) => (v) => {
  const x = toNumber(v);
  return x === null || !Number.isFinite(x) ? v : f(x);
};
const fCelsius = unit((f) => ((f - 32) * 5) / 9);
const fFahrenheit = unit((c) => (c * 9) / 5 + 32);

function fFixed(v, arg) {
  const x = toNumber(v);
  if (x === null || !Number.isFinite(x)) return v;
  const n = places(arg);
  const out = roundHalf(x, n).toFixed(n);
  return /^-[0.]*$/.test(out) ? out.slice(1) : out;
}

// ----------------------------------------------------------------- strftime

// ISO 8601: date, optional [T ]time with optional seconds/fraction, optional Z/±HH[:]MM.
// No offset means local time. Anything else (numeric strings too) is invalid.
const ISO_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?$/;
const MS_THRESHOLD = 1e11; // larger numbers are epoch milliseconds
const MAX_SECS = 253402300799; // 9999-12-31T23:59:59Z
const MIN_SECS = -62135596800; // 0001-01-01T00:00:00Z
const DEFAULT_FORMAT = '%Y-%m-%d %H:%M';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

const pad = (n, w = 2, c = '0') => String(n).padStart(w, c);
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const daysIn = (y, m) => (m === 2 && isLeap(y) ? 29 : MONTH_DAYS[m - 1]);

/** Epoch seconds from an ISO 8601 string, or null. */
function parseISO(s) {
  const m = ISO_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, sec = 0] = m.slice(1, 7).map((x) => (x === undefined ? undefined : Number(x)));
  const frac = m[7] ? Number('0.' + m[7]) : 0;
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || h > 23 || mi > 59 || sec > 59) return null;
  const tz = m[8];
  let ms;
  if (tz === undefined) {
    // Build in year y itself: building in another year and moving it would apply
    // that year's DST transitions. Years 0-99 map to 19xx, so only they move.
    const dt = new Date(y < 100 ? 2000 : y, mo - 1, d, h, mi, sec);
    if (y < 100) dt.setFullYear(y, mo - 1, d);
    ms = dt.getTime();
  } else {
    const dt = new Date(Date.UTC(2000, mo - 1, d, h, mi, sec));
    dt.setUTCFullYear(y, mo - 1, d);
    ms = dt.getTime();
    if (tz !== 'Z') {
      const oh = Number(tz.slice(1, 3));
      const om = Number(tz.slice(-2));
      if (oh > 23 || om > 59) return null;
      ms -= (tz[0] === '-' ? -1 : 1) * (oh * 60 + om) * 60000;
    }
  }
  return ms / 1000 + frac;
}

/** Whole epoch seconds from a number (ms if > 1e11), ISO string or Zoned, else null. */
function toEpoch(v) {
  if (v instanceof Zoned) return v.secs;
  let secs = null;
  if (typeof v === 'number') secs = v > MS_THRESHOLD ? v / 1000 : v;
  else if (typeof v === 'string') secs = parseISO(v);
  if (secs === null || !Number.isFinite(secs) || secs > MAX_SECS || secs < MIN_SECS) return null;
  return Math.floor(secs);
}

const offsetText = (off, sep = '') =>
  (off < 0 ? '-' : '+') + pad(Math.floor(Math.abs(off) / 60)) + sep + pad(Math.abs(off) % 60);

/**
 * A time pinned to a zone (what the `tz` filter returns): `strftime` formats it in
 * that zone. Rendered as is, it is ISO 8601 with its offset.
 * secs: whole epoch seconds; off: minutes east of UTC; name: what %Z prints.
 */
export class Zoned {
  constructor(secs, off, name) {
    this.secs = secs;
    this.off = off;
    this.name = name;
  }
  toString() {
    return strftime(this, '%Y-%m-%dT%H:%M:%S') + offsetText(this.off, ':');
  }
  toJSON() {
    return this.toString();
  }
}

// Zones: 'UTC'/'Z', a fixed offset (+08:00, -0530, +08), or an IANA name (via Intl).
const FIXED_TZ_RE = /^([+-])([0-9]{2})(?::?([0-9]{2}))?$/;
const PART_KEYS = ['year', 'month', 'day', 'hour', 'minute', 'second', 'timeZoneName'];
const zones = new Map(); // name -> zone resolver (secs -> {off, name}) or null
const warned = new Set();

function warnOnce(msg) {
  if (warned.has(msg)) return;
  if (warned.size > 1000) warned.clear();
  warned.add(msg);
  console.warn(msg);
}

function fixedZone(off) {
  const name = off === 0 ? 'UTC' : 'UTC' + offsetText(off, ':');
  return () => ({ off, name });
}

function ianaZone(id) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: id, hourCycle: 'h23', timeZoneName: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
  } catch (e) {
    return null; // RangeError: unknown zone
  }
  return (secs) => {
    const p = {};
    for (const { type, value } of fmt.formatToParts(new Date(secs * 1000))) {
      if (PART_KEYS.includes(type)) p[type] = value;
    }
    const wall = new Date(Date.UTC(2000, p.month - 1, p.day, p.hour % 24, p.minute, p.second));
    wall.setUTCFullYear(Number(p.year), p.month - 1, p.day);
    return { off: Math.round((wall.getTime() / 1000 - secs) / 60), name: p.timeZoneName || id };
  };
}

function zoneFor(name) {
  if (zones.has(name)) return zones.get(name);
  let zone = null;
  const m = FIXED_TZ_RE.exec(name);
  if (name === 'UTC' || name === 'Z') zone = fixedZone(0);
  else if (m) {
    const h = Number(m[2]);
    const mi = Number(m[3] ?? 0);
    if (h <= 23 && mi <= 59) zone = fixedZone((m[1] === '-' ? -1 : 1) * (h * 60 + mi));
  } else if (/^[A-Za-z]/.test(name)) zone = ianaZone(name);
  if (zones.size >= 256) zones.clear();
  zones.set(name, zone);
  return zone;
}

/** The `tz` filter: v (number, ISO string or Zoned) pinned to zone `name`, or null. */
export function tz(v, name) {
  const zone = typeof name === 'string' ? zoneFor(name) : null;
  if (!zone) {
    warnOnce(`template: unknown time zone ${JSON.stringify(name ?? null)}`);
    return null;
  }
  const secs = toEpoch(v);
  if (secs === null) return null;
  const { off, name: zname } = zone(secs);
  return new Zoned(secs, off, zname);
}

/**
 * %Z for local time: "UTC" at +0, else "GMT+8", "GMT-5", "GMT+5:30". Derived from the
 * offset (Python uses the same rule), so it needs no Intl and follows the device's
 * zone changing at runtime.
 */
function gmtName(off) {
  if (!off) return 'UTC';
  const a = Math.abs(off);
  return 'GMT' + (off < 0 ? '-' : '+') + Math.floor(a / 60) + (a % 60 ? ':' + pad(a % 60) : '');
}

/** Calendar fields of `secs` at `off` minutes east of UTC, with %Z's `zone`. */
function fields(secs, off, zone) {
  const dt = new Date((secs + off * 60) * 1000);
  const y = dt.getUTCFullYear();
  const mo = dt.getUTCMonth();
  const d = dt.getUTCDate();
  return {
    y, mo, d,
    h: dt.getUTCHours(),
    mi: dt.getUTCMinutes(),
    s: dt.getUTCSeconds(),
    wd: dt.getUTCDay(),
    yd: MONTH_DAYS.slice(0, mo).reduce((a, b) => a + b, 0) + d + (mo > 1 && isLeap(y) ? 1 : 0),
    off,
    zone,
  };
}

const DIRECTIVES = {
  Y: (f) => pad(f.y, 4),
  y: (f) => pad(f.y % 100),
  m: (f) => pad(f.mo + 1),
  d: (f) => pad(f.d),
  e: (f) => pad(f.d, 2, ' '),
  H: (f) => pad(f.h),
  I: (f) => pad(f.h % 12 || 12),
  M: (f) => pad(f.mi),
  S: (f) => pad(f.s),
  p: (f) => (f.h < 12 ? 'AM' : 'PM'),
  a: (f) => DAYS[f.wd].slice(0, 3),
  A: (f) => DAYS[f.wd],
  b: (f) => MONTHS[f.mo].slice(0, 3),
  B: (f) => MONTHS[f.mo],
  j: (f) => pad(f.yd, 3),
  Z: (f) => f.zone,
  z: (f) => offsetText(f.off),
  '%': () => '%',
};

/**
 * strftime with a fixed English directive set; unknown directives stay literal.
 * In local time, or UTC when `utc`; a Zoned value (from `tz`) uses its own zone
 * unless `utc`.
 */
export function strftime(v, fmt, utc = false) {
  const secs = toEpoch(v);
  if (secs === null) return '';
  const format = fmt ?? DEFAULT_FORMAT;
  let f;
  if (utc) f = fields(secs, 0, 'UTC');
  else if (v instanceof Zoned) f = fields(secs, v.off, v.name);
  else {
    const off = -new Date(secs * 1000).getTimezoneOffset();
    f = fields(secs, off, format.includes('%Z') ? gmtName(off) : '');
  }
  let out = '';
  for (let i = 0; i < format.length; i++) {
    const c = format[i];
    const d = format[i + 1];
    if (c === '%' && d !== undefined && Object.prototype.hasOwnProperty.call(DIRECTIVES, d)) {
      out += DIRECTIVES[d](f);
      i++;
    } else {
      out += c;
    }
  }
  return out;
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
  celsius: fCelsius,
  fahrenheit: fFahrenheit,
  count: (v) => {
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'string') return [...v].length;
    if (isObj(v)) return Object.keys(v).length;
    return 0;
  },
  json: (v) => toJSON(v),
  urlencode: (v) => urlencode(toStr(v)),
  join: (v, arg) => (Array.isArray(v) ? v.map(toStr).join(arg ?? ', ') : v),
  // each line break -> a markdown hard break, so plain multi-line text keeps its lines
  breaks: (v) => toStr(v).replace(/\r\n?/g, '\n').replace(/\n/g, '  \n'),
  base64: (v) => b64(toStr(v)),
  strftime: (v, arg) => strftime(v, arg, false),
  strftime_utc: (v, arg) => strftime(v, arg, true),
  tz,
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

/**
 * How often text that renders `now` must re-render, in ms: 0 when no tag's path
 * starts at `now`; 1000 when such a tag has %S or %s (seconds); else 60000.
 * Non-string arguments are ignored.
 */
export function nowInterval(...texts) {
  let best = 0;
  for (const t of texts) {
    if (typeof t !== 'string') continue;
    for (const m of t.matchAll(TAG_RE)) {
      if (!/^\s*now(?![A-Za-z0-9_-])/.test(m[1])) continue;
      if (/%[Ss]/.test(m[1])) return 1000;
      best = 60000;
    }
  }
  return best;
}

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
  if (!m) return render(tpl, ctx);
  const value = evalTag(m[1], ctx);
  return value instanceof Zoned ? value.toString() : value;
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

/**
 * Problems in template `tpl` ([] when fine): what render() would silently drop, i.e. a
 * tag it can't parse, an unknown filter, a round/fixed argument that isn't a whole
 * number, and an unclosed "{{". Twin of check() in app/template.py; vectors "fn": "check".
 */
export function check(tpl) {
  if (typeof tpl !== 'string') return [];
  const out = [];
  for (const m of tpl.matchAll(TAG_RE)) {
    const parsed = parseTag(m[1]);
    if (!parsed) {
      out.push(`invalid tag {{${m[1].trim()}}}`);
      continue;
    }
    for (const [name, arg] of parsed.filters) {
      if (!Object.prototype.hasOwnProperty.call(FILTERS, name)) out.push(`unknown filter "${name}"`);
      else if (INT_ARG_FILTERS.includes(name) && arg !== null && !INT_ARG_RE.test(arg)) out.push(`${name} needs a whole-number argument`);
    }
  }
  if (tpl.replace(TAG_RE, '').includes('{{')) out.push('unclosed "{{"');
  return out;
}

export { render_value as renderValue, render_obj as renderObj };
