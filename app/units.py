"""One formatter for times, dates and measurements (twin of app/ui/js/units.js;
vectors: spec/units-vectors.json).

Two system prefs, ``clock`` (``24h``/``12h``) and ``units`` (``metric``/``imperial``),
decide how a raw value is shown. Data stays raw; only renderers call ``format``.

- ``format(kind, value, prefs=None, src=None, variant=None)`` -> a string, or ``value``
  unchanged when the kind, the source unit, the variant or the value is unknown or
  unparseable. ``prefs=None`` means the system prefs.
- Kinds (``KINDS``): ``time``, ``date``, ``temp``, ``speed``, ``precip``, ``distance``.
  Each entry lists the source units it accepts (the first is the default), its
  variants and its function. Adding a metric is one entry plus vectors.
- ``resolve_prefs(options, settings)``: per key, a valid card option, else a valid
  setting, else ``DEFAULTS``.
- ``set_system(settings)`` / ``system()``: the module-level system prefs, which the app
  sets from its settings.
- ``prefs_of(ctx)``: a template context's prefs: ``ctx["prefs"]`` (the card's resolved
  prefs), else ``ctx["settings"]``, else ``system()``, per key.
- ``parse_iso`` / ``to_epoch``: ISO 8601 and epoch parsing, shared with app/template.py.
  A Zoned (from template's ``tz``) is recognised by shape, so this module imports
  nothing from template.

Times and dates use local time (or a Zoned's own zone), English names, and the same
shifted-UTC field arithmetic as ``template.strftime``.
"""

import decimal
import math
import re
import time
from datetime import datetime, timedelta, timezone

DEFAULTS = {"clock": "24h", "units": "metric"}
CHOICES = {"clock": ("24h", "12h"), "units": ("metric", "imperial")}

DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
MONTHS = (
    "January February March April May June July August September October November"
    " December"
).split()

# ---------------------------------------------------------------- prefs


def _merge(prefs, fallback):
    """Per key: ``prefs[key]`` if it is a valid choice, else ``fallback[key]``."""
    out = {}
    for key, choices in CHOICES.items():
        val = prefs.get(key) if isinstance(prefs, dict) else None
        out[key] = val if isinstance(val, str) and val in choices else fallback[key]
    return out


def resolve_prefs(options, settings):
    """A card's prefs: valid ``options`` keys, else valid ``settings`` keys, else defaults."""
    return _merge(options, _merge(settings, DEFAULTS))


_system = dict(DEFAULTS)


def set_system(settings):
    """Set the system prefs from the settings dict (None or invalid -> defaults)."""
    global _system
    _system = resolve_prefs(None, settings)


def system():
    """A copy of the system prefs."""
    return dict(_system)


def prefs_of(ctx):
    """The prefs a template context asks for: ctx.prefs > ctx.settings > system()."""
    if not isinstance(ctx, dict):
        return system()
    return _merge(ctx.get("prefs"), _merge(ctx.get("settings"), _system))


# ---------------------------------------------------------------- parsing

# ISO 8601: date, optional [T ]time with optional seconds/fraction, optional Z/±HH[:]MM.
# No offset means local time. Anything else (numeric strings too) is invalid.
_ISO_RE = re.compile(
    r"([0-9]{4})-([0-9]{2})-([0-9]{2})"
    r"(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?)?"
    r"(Z|[+-][0-9]{2}:?[0-9]{2})?"
)
_MS_THRESHOLD = 1e11  # larger numbers are epoch milliseconds
_MAX_SECS = 253402300799  # 9999-12-31T23:59:59Z
_MIN_SECS = -62135596800  # 0001-01-01T00:00:00Z
_NUM_RE = re.compile(r"-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?")


def is_zoned(v):
    """True for a template Zoned (a time pinned to a zone), recognised by shape."""
    return (
        not isinstance(v, dict)
        and isinstance(getattr(v, "secs", None), (int, float))
        and isinstance(getattr(v, "off", None), int)
        and hasattr(v, "name")
    )


def parse_iso(s):
    """Epoch seconds from an ISO 8601 string, or None."""
    m = _ISO_RE.fullmatch(s)
    if not m:
        return None
    y, mo, d, h, mi, sec = (int(x) if x else 0 for x in m.group(1, 2, 3, 4, 5, 6))
    frac = float("0." + m.group(7)) if m.group(7) else 0.0
    tz = m.group(8)
    try:
        if tz is None:
            dt = datetime(y, mo, d, h, mi, sec)  # naive: local time
        else:
            off = timedelta(0)
            if tz != "Z":
                oh, om = int(tz[1:3]), int(tz[-2:])
                if oh > 23 or om > 59:
                    return None
                off = timedelta(hours=oh, minutes=om) * (-1 if tz[0] == "-" else 1)
            dt = datetime(y, mo, d, h, mi, sec, tzinfo=timezone(off))
        return dt.timestamp() + frac
    except (ValueError, OverflowError, OSError):
        return None


def to_epoch(v):
    """Whole epoch seconds from a number (ms if > 1e11), ISO string or Zoned, else None."""
    if is_zoned(v):
        return v.secs
    secs = None
    try:
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            secs = v / 1000 if v > _MS_THRESHOLD else v
        elif isinstance(v, str):
            secs = parse_iso(v)
        if secs is None or not math.isfinite(secs):
            return None
    except OverflowError:  # an int too big for a float, e.g. 10**400
        return None
    if not _MIN_SECS <= secs <= _MAX_SECS:
        return None
    return math.floor(secs)


def to_number(v):
    """A finite number from a number or numeric string, else None (bools are not numbers)."""
    if isinstance(v, bool):
        return None
    if isinstance(v, str) and _NUM_RE.fullmatch(v):
        v = float(v) if re.search(r"[.eE]", v) else int(v)
    if isinstance(v, int):
        return v
    if isinstance(v, float) and math.isfinite(v):
        return v
    return None


# At and above this size JS prints numbers in exponent form, so the kinds pass such
# values through rather than disagree with app/ui/js/units.js.
_LIMIT = 1e21


def _measurable(v):
    """A finite number below _LIMIT in size from ``v``, else None."""
    x = to_number(v)
    return x if x is not None and abs(x) < _LIMIT else None


def round_decimal(x, n):
    """Round half away from zero on the shortest decimal form of ``x``."""
    ctx = decimal.Context(prec=1000)
    d = decimal.Decimal(x) if isinstance(x, int) else decimal.Decimal(repr(x))
    return d.quantize(decimal.Decimal(1).scaleb(-n), decimal.ROUND_HALF_UP, ctx)


def _num_text(x, places):
    """``x`` rounded to ``places`` decimals; a trailing ``.0`` and ``-0`` dropped.
    None when ``x`` is too large (see _LIMIT)."""
    if abs(x) >= _LIMIT:
        return None
    s = "{:f}".format(round_decimal(x, places))
    if s.endswith(".0"):
        s = s[:-2]
    if s.startswith("-") and not s.strip("-0."):
        s = s[1:]
    return s


def _pad(n):
    return str(n).rjust(2, "0")


# ---------------------------------------------------------------- kinds


def _fields(v):
    """struct_time of ``v`` in local time (or its own zone for a Zoned), or None."""
    secs = to_epoch(v)
    if secs is None:
        return None
    try:
        off = v.off if is_zoned(v) else time.localtime(secs).tm_gmtoff // 60
        return time.gmtime(secs + off * 60)
    except (ValueError, OverflowError, OSError):
        return None


def time_text(h, mi, s, clock, variant=None):
    """Hour, minute and second as the ``time`` kind shows them under ``clock``."""
    twelve = clock == "12h"
    if variant == "short":
        return str(h % 12 or 12) + ("a" if h < 12 else "p") if twelve else _pad(h)
    out = (str(h % 12 or 12) if twelve else _pad(h)) + ":" + _pad(mi)
    if variant == "seconds":
        out += ":" + _pad(s)
    return out + (" AM" if h < 12 else " PM") if twelve else out


def _k_time(v, src, variant, prefs):
    t = _fields(v)
    if t is None:
        return None
    return time_text(t.tm_hour, t.tm_min, t.tm_sec, prefs["clock"], variant)


def _k_date(v, src, variant, prefs):
    t = _fields(v)
    if t is None:
        return None
    day, month = DAYS[t.tm_wday], MONTHS[t.tm_mon - 1]
    if variant == "weekday":
        return day[:3]
    if variant == "short":
        return "%d %s" % (t.tm_mday, month[:3])
    if variant == "long":
        return "%s %d %s" % (day, t.tm_mday, month)
    return "%s %d %s" % (day[:3], t.tm_mday, month[:3])


def _temp(v, src, variant, prefs):
    x = _measurable(v)
    if x is None:
        return None
    dst = "F" if prefs["units"] == "imperial" else "C"
    if src != dst:
        x = x * 9 / 5 + 32 if dst == "F" else (x - 32) * 5 / 9
    s = _num_text(x, 0)
    return None if s is None else s + "°" + (dst if variant == "unit" else "")


def _measure(factors, metric, imperial, places):
    """A linear kind: ``factors`` maps each source unit to the size of one base unit."""

    def fn(v, src, variant, prefs):
        x = _measurable(v)
        if x is None:
            return None
        dst, label = imperial if prefs["units"] == "imperial" else metric
        if src != dst:
            x = x * factors[src] / factors[dst]
        s = _num_text(x, places)
        return None if s is None else s + " " + label

    return fn


SPEED = {"kmh": 1, "mph": 1.609344, "ms": 3.6, "kn": 1.852}  # in km/h
PRECIP = {"mm": 1, "in": 25.4}  # in mm
DISTANCE = {"km": 1, "mi": 1.609344, "m": 0.001}  # in km

KINDS = {
    "time": {"units": (), "variants": ("short", "seconds"), "fn": _k_time},
    "date": {"units": (), "variants": ("long", "short", "weekday"), "fn": _k_date},
    "temp": {"units": ("C", "F"), "variants": ("unit",), "fn": _temp},
    "speed": {
        "units": tuple(SPEED),
        "variants": (),
        "fn": _measure(SPEED, ("kmh", "km/h"), ("mph", "mph"), 0),
    },
    "precip": {
        "units": tuple(PRECIP),
        "variants": (),
        "fn": _measure(PRECIP, ("mm", "mm"), ("in", "in"), 1),
    },
    "distance": {
        "units": tuple(DISTANCE),
        "variants": (),
        "fn": _measure(DISTANCE, ("km", "km"), ("mi", "mi"), 1),
    },
}


def format(kind, value, prefs=None, src=None, variant=None):
    """``value`` of ``kind`` as text under ``prefs`` (None: the system prefs).

    ``src`` is the unit the value is in (None or "" -> the kind's default); ``variant``
    picks a form. Unknown kind, unit or variant, or an unparseable value: ``value``
    unchanged."""
    spec = KINDS.get(kind) if isinstance(kind, str) else None
    if spec is None:
        return value
    if src is None or src == "":
        src = spec["units"][0] if spec["units"] else None
    elif not isinstance(src, str) or src not in spec["units"]:
        return value
    if variant == "":
        variant = None
    elif variant is not None and (
        not isinstance(variant, str) or variant not in spec["variants"]
    ):
        return value
    try:
        out = spec["fn"](value, src, variant, _merge(prefs, _system))
    except OverflowError:  # a Python int too big for a float
        return value
    return value if out is None else out
