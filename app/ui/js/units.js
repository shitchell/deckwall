// app/ui/js/units.js: one formatter for times, dates and measurements.
// Twin of app/units.py (see its docstring for the contract); vectors: spec/units-vectors.json.
//
// createUnits() must stay self-contained (no imports, no module-scope references):
// views/html.js inlines its source into the sandboxed frame.
export function createUnits() {
  const DEFAULTS = { clock: '24h', units: 'metric' };
  const CHOICES = { clock: ['24h', '12h'], units: ['metric', 'imperial'] };
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // ------------------------------------------------------------ prefs

  // Per key: prefs[key] if it is a valid choice, else fallback[key].
  function merge(prefs, fallback) {
    const out = {};
    for (const key of Object.keys(CHOICES)) {
      const val = prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs[key] : undefined;
      out[key] = typeof val === 'string' && CHOICES[key].includes(val) ? val : fallback[key];
    }
    return out;
  }

  /** A card's prefs: valid `options` keys, else valid `settings` keys, else defaults. */
  const resolvePrefs = (options, settings) => merge(options, merge(settings, DEFAULTS));

  let sys = { ...DEFAULTS };

  /** The prefs a template context asks for: ctx.prefs > ctx.settings > system, per key. */
  function prefsOf(ctx) {
    if (!ctx || typeof ctx !== 'object') return { ...sys };
    return merge(ctx.prefs, merge(ctx.settings, sys));
  }

  // ------------------------------------------------------------ parsing

  // ISO 8601: date, optional [T ]time with optional seconds/fraction, optional Z/±HH[:]MM.
  // No offset means local time. Anything else (numeric strings too) is invalid.
  const ISO_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?$/;
  const NUM_RE = /^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;
  const MS_THRESHOLD = 1e11; // larger numbers are epoch milliseconds
  const MAX_SECS = 253402300799; // 9999-12-31T23:59:59Z
  const MIN_SECS = -62135596800; // 0001-01-01T00:00:00Z
  const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const daysIn = (y, m) => (m === 2 && isLeap(y) ? 29 : MONTH_DAYS[m - 1]);
  const pad = (n) => String(n).padStart(2, '0');

  /** A template Zoned (a time pinned to a zone), recognised by shape. */
  // A plain object (e.g. parsed JSON) is never a Zoned, as in Python, where a dict isn't.
  const isZoned = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
    && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null
    && typeof v.secs === 'number' && typeof v.off === 'number' && 'name' in v;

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
    if (isZoned(v)) return v.secs;
    let secs = null;
    if (typeof v === 'number') secs = v > MS_THRESHOLD ? v / 1000 : v;
    else if (typeof v === 'string') secs = parseISO(v);
    if (secs === null || !Number.isFinite(secs) || secs > MAX_SECS || secs < MIN_SECS) return null;
    return Math.floor(secs);
  }

  // A finite number from a number or numeric string, else null.
  function toNumber(v) {
    const x = typeof v === 'string' && NUM_RE.test(v) ? Number(v) : v;
    return typeof x === 'number' && Number.isFinite(x) ? x : null;
  }

  // Round half away from zero on the shortest decimal form of x (like Python's
  // Decimal(repr(x)).quantize(..., ROUND_HALF_UP)), so 2.675 -> 2.68.
  // At and above this size JS prints numbers in exponent form, so the kinds pass such
  // values through (Python does the same).
  const LIMIT = 1e21;
  function measurable(v) {
    const x = toNumber(v);
    return x !== null && Math.abs(x) < LIMIT ? x : null;
  }

  function roundHalf(x, n) {
    const sign = x < 0 ? -1 : 1;
    const s = String(Math.abs(x));
    if (s.includes('e')) return (sign * Math.round(Math.abs(x) * 10 ** n)) / 10 ** n;
    return sign * Number(Math.round(Number(s + 'e' + n)) + 'e-' + n);
  }

  // x rounded to `places` decimals; a trailing ".0" and "-0" dropped. null when x is
  // too large (see LIMIT).
  function numText(x, places) {
    if (Math.abs(x) >= LIMIT) return null;
    let s = roundHalf(x, places).toFixed(places);
    if (s.endsWith('.0')) s = s.slice(0, -2);
    return /^-[0.]*$/.test(s) ? s.slice(1) : s;
  }

  // ------------------------------------------------------------ kinds

  // Calendar fields of v in local time (or its own zone for a Zoned), or null.
  function fields(v) {
    const secs = toEpoch(v);
    if (secs === null) return null;
    const off = isZoned(v) ? v.off : -new Date(secs * 1000).getTimezoneOffset();
    const dt = new Date((secs + off * 60) * 1000);
    return {
      h: dt.getUTCHours(), mi: dt.getUTCMinutes(), s: dt.getUTCSeconds(),
      d: dt.getUTCDate(), mo: dt.getUTCMonth(), wd: dt.getUTCDay(),
    };
  }

  /** Hour, minute and second as the `time` kind shows them under `clock`. */
  function timeText(h, mi, s, clock, variant = null) {
    const twelve = clock === '12h';
    const hh = twelve ? String(h % 12 || 12) : pad(h);
    if (variant === 'short') return twelve ? hh + (h < 12 ? 'a' : 'p') : hh;
    let out = hh + ':' + pad(mi);
    if (variant === 'seconds') out += ':' + pad(s);
    return twelve ? out + (h < 12 ? ' AM' : ' PM') : out;
  }

  function kTime(v, src, variant, prefs) {
    const f = fields(v);
    return f && timeText(f.h, f.mi, f.s, prefs.clock, variant);
  }

  function kDate(v, src, variant, prefs) {
    const f = fields(v);
    if (!f) return null;
    const day = DAYS[f.wd];
    const month = MONTHS[f.mo];
    if (variant === 'weekday') return day.slice(0, 3);
    if (variant === 'short') return `${f.d} ${month.slice(0, 3)}`;
    if (variant === 'long') return `${day} ${f.d} ${month}`;
    return `${day.slice(0, 3)} ${f.d} ${month.slice(0, 3)}`;
  }

  function kTemp(v, src, variant, prefs) {
    let x = measurable(v);
    if (x === null) return null;
    const dst = prefs.units === 'imperial' ? 'F' : 'C';
    if (src !== dst) x = dst === 'F' ? (x * 9) / 5 + 32 : ((x - 32) * 5) / 9;
    const s = numText(x, 0);
    return s === null ? null : s + '°' + (variant === 'unit' ? dst : '');
  }

  // A linear kind: `factors` maps each source unit to the size of one base unit.
  const measure = (factors, metric, imperial, places) => (v, src, variant, prefs) => {
    let x = measurable(v);
    if (x === null) return null;
    const [dst, label] = prefs.units === 'imperial' ? imperial : metric;
    if (src !== dst) x = (x * factors[src]) / factors[dst];
    const s = numText(x, places);
    return s === null ? null : s + ' ' + label;
  };

  const SPEED = { kmh: 1, mph: 1.609344, ms: 3.6, kn: 1.852 }; // in km/h
  const PRECIP = { mm: 1, in: 25.4 }; // in mm
  const DISTANCE = { km: 1, mi: 1.609344, m: 0.001 }; // in km

  const KINDS = {
    time: { units: [], variants: ['short', 'seconds'], instant: true, fn: kTime },
    date: { units: [], variants: ['long', 'short', 'weekday'], instant: true, fn: kDate },
    temp: { units: ['C', 'F'], variants: ['unit'], fn: kTemp },
    speed: { units: Object.keys(SPEED), variants: [], fn: measure(SPEED, ['kmh', 'km/h'], ['mph', 'mph'], 0) },
    precip: { units: Object.keys(PRECIP), variants: [], fn: measure(PRECIP, ['mm', 'mm'], ['in', 'in'], 1) },
    distance: { units: Object.keys(DISTANCE), variants: [], fn: measure(DISTANCE, ['km', 'km'], ['mi', 'mi'], 1) },
  };

  /**
   * `value` of `kind` as text under `prefs` (null: the system prefs). `from` is the
   * unit the value is in (null or '' -> the kind's default); `variant` picks a form.
   * Unknown kind, unit or variant, or an unparseable value: `value` unchanged.
   */
  function format(kind, value, prefs = null, from = null, variant = null) {
    const spec = typeof kind === 'string' && has(KINDS, kind) ? KINDS[kind] : null;
    if (!spec) return value;
    let src = from;
    if (src === null || src === undefined || src === '') src = spec.units.length ? spec.units[0] : null;
    else if (typeof src !== 'string' || !spec.units.includes(src)) return value;
    let va = variant;
    if (va === undefined || va === '') va = null;
    else if (va !== null && (typeof va !== 'string' || !spec.variants.includes(va))) return value;
    const out = spec.fn(value, src, va, merge(prefs, sys));
    return out === null ? value : out;
  }

  return {
    DEFAULTS, CHOICES, DAYS, MONTHS, KINDS, resolvePrefs, prefsOf, format, parseISO, toEpoch, isZoned,
    timeText, toNumber, roundHalf,
    setSystem: (settings) => { sys = resolvePrefs(null, settings); },
    system: () => ({ ...sys }),
  };
}

const U = createUnits();
export const {
  DEFAULTS, CHOICES, DAYS, MONTHS, KINDS, resolvePrefs, prefsOf, format, parseISO, toEpoch, isZoned, timeText,
  toNumber, roundHalf, setSystem, system,
} = U;
