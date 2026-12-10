"""`{{ }}` templates (contract: v0 plan §1.3; vectors: spec/template-vectors.json).

Mirrors app/ui/js/template.js; both are tested against the same vector file.

- ``{{ path | filter:arg | filter }}``: missing paths render as ``""``.
- ``{{secret:NAME}}`` resolves only when a ``secrets`` callable is given
  (it returns the value or ``None``); otherwise it renders as ``""``.
- The first literal ``b64:`` outside a tag base64-encodes the rendered rest.
- Values render JS-style: ``null`` -> ``""``, booleans ``true``/``false``,
  numbers like JS ``String(n)``, lists and objects as compact JSON.
"""

import base64
import decimal
import json
import logging
import math
import re
import time
from datetime import datetime
from functools import lru_cache
from urllib.parse import quote

from . import units
from .units import to_epoch

try:  # Python 3.9+; Python 3.8 (the target) has neither, so IANA names render ""
    from zoneinfo import ZoneInfo as _ZoneInfo
except ImportError:  # pragma: no cover - depends on the interpreter
    try:
        from backports.zoneinfo import ZoneInfo as _ZoneInfo
    except ImportError:
        _ZoneInfo = None

log = logging.getLogger(__name__)

# A tag's content may not contain "}}", so "{{a}}{{b}}" is two tags.
_TAG = r"\{\{((?:(?!\}\}).)*)\}\}"
TAG_RE = re.compile(_TAG, re.S)
SINGLE_TAG_RE = re.compile(_TAG, re.S)  # used with fullmatch
MARKER = "b64:"

# Patterns below are used with fullmatch (Python's "$" also matches before a
# trailing "\n") and spell digits [0-9] (Python's \d matches Unicode digits).
_SECRET_RE = re.compile(r"secret\s*:\s*([A-Za-z0-9_.-]+)")
_PATH_RE = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+|\[[0-9]+\])*")
_SEG_RE = re.compile(r"([A-Za-z0-9_-]+)|\[([0-9]+)\]")
_FILTER_NAME_RE = re.compile(r"\s*([A-Za-z_][A-Za-z0-9_]*)\s*")
_BARE_ARG_RE = re.compile(r"\s*([^|\s'\"]+)\s*")
_INT_ARG_RE = re.compile(r"[0-9]+")
_SURROGATE_RE = re.compile("[\ud800-\udfff]")
# Filters whose argument must be an integer literal; otherwise they are skipped.
_INT_ARG_FILTERS = ("round", "fixed")
_ESCAPES = {"n": "\n", "\\": "\\", "'": "'", '"': '"'}

_warned = set()


def _warn_once(key, msg, *args):
    if key in _warned:
        return
    if len(_warned) > 1000:
        _warned.clear()
    _warned.add(key)
    log.warning(msg, *args)


# ---------------------------------------------------------------- formatting


def js_number(x):
    """Format a number exactly as JavaScript's ``String(x)`` does."""
    if isinstance(x, int):
        return str(x)
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x == 0:
        return "0"
    sign, digits, exp = decimal.Decimal(repr(x)).as_tuple()
    ds = "".join(map(str, digits)).rstrip("0")
    exp += len(digits) - len(ds)
    k = len(ds)
    n = exp + k  # position of the decimal point relative to the digits
    if k <= n <= 21:
        out = ds + "0" * (n - k)
    elif 0 < n <= 21:
        out = ds[:n] + "." + ds[n:]
    elif -6 < n <= 0:
        out = "0." + "0" * (-n) + ds
    else:
        e = n - 1
        out = ds[0] + ("." + ds[1:] if k > 1 else "")
        out += "e" + ("+" if e > 0 else "-") + str(abs(e))
    return ("-" if sign else "") + out


def to_json(v):
    """Compact JSON matching JavaScript's ``JSON.stringify``."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (int, float)):
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            return "null"
        return js_number(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(to_json(e) for e in v) + "]"
    if isinstance(v, dict):
        return (
            "{"
            + ",".join(
                json.dumps(str(k), ensure_ascii=False) + ":" + to_json(e)
                for k, e in v.items()
            )
            + "}"
        )
    return json.dumps(str(v), ensure_ascii=False)


def to_str(v):
    """How a value is interpolated into a string."""
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return js_number(v)
    if isinstance(v, (list, tuple, dict)):
        return to_json(v)
    return str(v)


# ------------------------------------------------------------------ numbers


# A finite number or None, and rounding half away from zero on the shortest decimal
# form: shared with app/units.py.
_to_number = units.to_number
_round_decimal = units.round_decimal


def _places(arg):
    # The arg was validated against _INT_ARG_RE in _eval_tag.
    return 0 if arg is None else min(100, int(arg))


def _f_round(v, arg, ctx=None):
    x = _to_number(v)
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return v
    n = _places(arg)
    q = _round_decimal(x, n)
    if isinstance(x, int) or n == 0:
        return int(q)
    return float(q) + 0.0  # + 0.0 turns -0.0 into 0.0


def _unit(convert):
    """Temperature units: a number in, a number out; anything else passes through."""

    def f(v, arg, ctx=None):
        x = _to_number(v)
        if x is None or (isinstance(x, float) and not math.isfinite(x)):
            return v
        try:
            return convert(x)
        except OverflowError:  # an int too large for a float (10**400)
            return v

    return f


_f_celsius = _unit(lambda f: (f - 32) * 5 / 9)
_f_fahrenheit = _unit(lambda c: c * 9 / 5 + 32)


def _f_fixed(v, arg, ctx=None):
    x = _to_number(v)
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return v
    out = format(_round_decimal(x, _places(arg)), "f")
    if out.startswith("-") and not out.strip("-0."):
        out = out[1:]
    return out


# ----------------------------------------------------------------- strftime

# ISO/epoch parsing (parse_iso, to_epoch) and the English day/month names live in
# app/units.py, shared with the units filters.
_DAYS = units.DAYS
_MONTHS = units.MONTHS


def _pad(n, width=2, fill="0"):
    return str(n).rjust(width, fill)


def _offset_text(off, sep=""):
    """``off`` minutes east of UTC as +HHMM (or +HH:MM with sep=":")."""
    sign = "-" if off < 0 else "+"
    return sign + _pad(abs(off) // 60) + sep + _pad(abs(off) % 60)


def _gmt_name(off):
    """%Z for local time: "UTC" at +0, else "GMT+8", "GMT-5", "GMT+5:30".

    The browser (template.js) uses the same rule, so local %Z matches on both sides
    whatever abbreviations the platform has.
    """
    if not off:
        return "UTC"
    a = abs(off)
    return (
        "GMT"
        + ("-" if off < 0 else "+")
        + str(a // 60)
        + (":" + _pad(a % 60) if a % 60 else "")
    )


class Zoned(object):
    """A time pinned to a zone (what the ``tz`` filter returns).

    ``strftime`` formats it in that zone; rendered as is, it is ISO 8601 with its
    offset. secs: whole epoch seconds; off: minutes east of UTC; name: %Z's text.
    """

    __slots__ = ("secs", "off", "name")

    def __init__(self, secs, off, name):
        self.secs, self.off, self.name = secs, off, name

    def __str__(self):
        return strftime(self, "%Y-%m-%dT%H:%M:%S") + _offset_text(self.off, ":")

    def __eq__(self, other):
        return isinstance(other, Zoned) and (self.secs, self.off, self.name) == (
            other.secs,
            other.off,
            other.name,
        )

    __repr__ = __str__


# Zones: "UTC"/"Z", a fixed offset (+08:00, -0530, +08), or an IANA name. IANA names
# need zoneinfo (Python 3.9+ or backports.zoneinfo); without it (Python 3.8) they are
# unresolvable: tz returns None, so the tag renders "" and `default:` applies (one
# warning per name). Never a guessed zone. The browser resolves them via Intl.
_FIXED_TZ_RE = re.compile(r"([+-])([0-9]{2})(?::?([0-9]{2}))?")
_IANA_RE = re.compile(r"[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+)*")


def _fixed_zone(off):
    zone = (off, "UTC" if off == 0 else "UTC" + _offset_text(off, ":"))
    return lambda secs: zone


def _iana_zone(name):
    if _ZoneInfo is None:
        return None
    try:
        info = _ZoneInfo(name)
    except Exception:  # ZoneInfoNotFoundError, ValueError, IsADirectoryError, ...
        return None

    def resolve(secs):
        dt = datetime.fromtimestamp(secs, info)
        return (int(dt.utcoffset().total_seconds()) // 60, dt.tzname() or name)

    return resolve


@lru_cache(maxsize=256)
def _zone_for(name):
    """-> resolver (secs -> (offset minutes, %Z name)), or None if unresolvable."""
    if name in ("UTC", "Z"):
        return _fixed_zone(0)
    m = _FIXED_TZ_RE.fullmatch(name)
    if m:
        h, mi = int(m.group(2)), int(m.group(3) or 0)
        if h > 23 or mi > 59:
            return None
        return _fixed_zone((-1 if m.group(1) == "-" else 1) * (h * 60 + mi))
    if _IANA_RE.fullmatch(name):
        return _iana_zone(name)
    return None


def tz(v, name, ctx=None):
    """The ``tz`` filter: ``v`` pinned to zone ``name`` as a Zoned, or None."""
    zone = _zone_for(name) if isinstance(name, str) else None
    if zone is None:
        if _ZoneInfo is None and isinstance(name, str) and _IANA_RE.fullmatch(name):
            msg = "template: time zone %r needs zoneinfo (not on Python 3.8); rendering ''"
        else:
            msg = "template: unknown time zone %r"
        _warn_once(("tz", name), msg, name)
        return None
    secs = to_epoch(v)
    if secs is None:
        return None
    try:
        off, zname = zone(secs)
    except (ValueError, OverflowError, OSError):
        return None
    return Zoned(secs, off, zname)


_DIRECTIVES = {
    "Y": lambda t: _pad(t.tm_year, 4),
    "y": lambda t: _pad(t.tm_year % 100),
    "m": lambda t: _pad(t.tm_mon),
    "d": lambda t: _pad(t.tm_mday),
    "e": lambda t: _pad(t.tm_mday, 2, " "),
    "H": lambda t: _pad(t.tm_hour),
    "I": lambda t: _pad(t.tm_hour % 12 or 12),
    "M": lambda t: _pad(t.tm_min),
    "S": lambda t: _pad(t.tm_sec),
    "p": lambda t: "AM" if t.tm_hour < 12 else "PM",
    "a": lambda t: _DAYS[t.tm_wday][:3],
    "A": lambda t: _DAYS[t.tm_wday],
    "b": lambda t: _MONTHS[t.tm_mon - 1][:3],
    "B": lambda t: _MONTHS[t.tm_mon - 1],
    "j": lambda t: _pad(t.tm_yday, 3),
    "Z": lambda t: t.tm_zone,
    "z": lambda t: _offset_text(t.tm_gmtoff // 60),
    "%": lambda t: "%",
}


def _shifted(secs, off, name):
    """struct_time of ``secs`` at ``off`` minutes east of UTC, %Z = ``name``."""
    t = time.gmtime(secs + off * 60)
    return time.struct_time(tuple(t)[:9] + (name, off * 60))


def strftime(v, fmt=None, utc=False, clock=None):
    """strftime with a fixed English directive set; unknown directives stay literal.

    ``v`` is epoch seconds (milliseconds if > 1e11), an ISO 8601 string or a Zoned
    (from ``tz``); anything else renders as ``""``. Local time, or UTC when ``utc``;
    a Zoned uses its own zone unless ``utc``. With no ``fmt``: ``%Y-%m-%d`` and the
    time as the ``clock`` pref shows it (``None``: the system pref, see app/units.py).
    """
    secs = to_epoch(v)
    if secs is None:
        return ""
    try:
        if utc:
            t = _shifted(secs, 0, "UTC")
        elif isinstance(v, Zoned):
            t = _shifted(secs, v.off, v.name)
        else:
            off = time.localtime(secs).tm_gmtoff // 60
            t = _shifted(secs, off, _gmt_name(off))
    except (ValueError, OverflowError, OSError):
        return ""
    tail = ""
    if fmt is None:
        clock = clock or units.system()["clock"]
        fmt = "%Y-%m-%d "
        tail = units.time_text(t.tm_hour, t.tm_min, t.tm_sec, clock)
    out, i = [], 0
    while i < len(fmt):
        c = fmt[i]
        fn = _DIRECTIVES.get(fmt[i + 1]) if c == "%" and i + 1 < len(fmt) else None
        if fn:
            out.append(fn(t))
            i += 2
        else:
            out.append(c)
            i += 1
    return "".join(out) + tail


# ------------------------------------------------------------------ filters


def _f_default(v, arg, ctx=None):
    return (arg if arg is not None else "") if v is None or v == "" else v


def _f_count(v, arg, ctx=None):
    if isinstance(v, (list, tuple, dict, str)):
        return len(v)
    return 0


def _f_join(v, arg, ctx=None):
    if not isinstance(v, (list, tuple)):
        return v
    return (", " if arg is None else arg).join(to_str(e) for e in v)


def _f_breaks(v, arg, ctx=None):
    """Each line break becomes a markdown hard break (two spaces, then the newline), so
    plain multi-line text keeps its lines in a markdown template."""
    return to_str(v).replace("\r\n", "\n").replace("\r", "\n").replace("\n", "  \n")


def _well_formed(s):
    """Replace lone surrogates with U+FFFD, as JS TextEncoder does."""
    return _SURROGATE_RE.sub("\ufffd", s)


def _f_b64(v, arg, ctx=None):
    data = _well_formed(to_str(v)).encode("utf-8")
    return base64.b64encode(data).decode("ascii")


def _units_filter(kind):
    """``|kind[:tokens]``: tokens are comma-separated, each a source unit or a variant
    of ``kind`` (any order); an unknown token passes the value through. Formats with
    the context's prefs (app/units.py ``prefs_of``)."""
    spec = units.KINDS[kind]

    def f(v, arg, ctx=None):
        src = variant = None
        for tok in (arg or "").split(","):
            tok = tok.strip()
            if not tok:
                continue
            if tok in spec["units"]:
                src = tok
            elif tok in spec["variants"]:
                variant = tok
            else:
                return v
        return units.format(kind, v, units.prefs_of(ctx), src, variant)

    return f


def _f_strftime(utc):
    def f(v, arg, ctx=None):
        return strftime(v, arg, utc=utc, clock=units.prefs_of(ctx)["clock"])

    return f


FILTERS = {
    "default": _f_default,
    "upper": lambda v, arg, ctx=None: to_str(v).upper(),
    "lower": lambda v, arg, ctx=None: to_str(v).lower(),
    "round": _f_round,
    "fixed": _f_fixed,
    "celsius": _f_celsius,
    "fahrenheit": _f_fahrenheit,
    "count": _f_count,
    "json": lambda v, arg, ctx=None: to_json(v),
    "urlencode": lambda v, arg, ctx=None: quote(_well_formed(to_str(v)), safe="!*'()"),
    "join": _f_join,
    "breaks": _f_breaks,
    "base64": _f_b64,
    "strftime": _f_strftime(False),
    "strftime_utc": _f_strftime(True),
    "tz": tz,
}
for _kind in units.KINDS:
    FILTERS[_kind] = _units_filter(_kind)


# ------------------------------------------------------------------ parsing


def _split_pipes(src):
    """Split on ``|`` outside quotes. Returns None on an unterminated quote."""
    parts, buf, quote_ch, i = [], [], None, 0
    while i < len(src):
        c = src[i]
        if quote_ch:
            buf.append(c)
            if c == "\\" and i + 1 < len(src):
                buf.append(src[i + 1])
                i += 1
            elif c == quote_ch:
                quote_ch = None
        elif c in "'\"":
            quote_ch = c
            buf.append(c)
        elif c == "|":
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(c)
        i += 1
    if quote_ch:
        return None
    parts.append("".join(buf))
    return parts


def _parse_filter(part):
    m = _FILTER_NAME_RE.match(part)
    if not m:
        return None
    name, rest = m.group(1), part[m.end() :]
    if not rest:
        return (name, None)
    if rest[0] != ":":
        return None
    rest = rest[1:].strip()
    if rest[:1] in ("'", '"'):
        q, out, i = rest[0], [], 1
        while i < len(rest) and rest[i] != q:
            if rest[i] == "\\" and i + 1 < len(rest):
                i += 1
                out.append(_ESCAPES.get(rest[i], rest[i]))
            else:
                out.append(rest[i])
            i += 1
        if i >= len(rest) or rest[i + 1 :].strip():
            return None
        return (name, "".join(out))
    m = _BARE_ARG_RE.fullmatch(rest)
    return (name, m.group(1)) if m else None


@lru_cache(maxsize=512)
def _parse_tag(content):
    """-> (kind, ref, filters) with kind "secret" or "path", or None if invalid."""
    parts = _split_pipes(content)
    if parts is None:
        return None
    head = parts[0].strip()
    m = _SECRET_RE.fullmatch(head)
    if m:
        kind, ref = "secret", m.group(1)
    elif _PATH_RE.fullmatch(head):
        kind = "path"
        ref = tuple(int(idx) if idx else key for key, idx in _SEG_RE.findall(head))
    else:
        return None
    filters = []
    for part in parts[1:]:
        f = _parse_filter(part)
        if f is None:
            return None
        filters.append(f)
    return (kind, ref, tuple(filters))


def _lookup(ctx, segs):
    cur = ctx
    for seg in segs:
        if isinstance(cur, dict):
            cur = cur.get(str(seg))
        elif isinstance(cur, (list, tuple)):
            if isinstance(seg, str):
                if not _INT_ARG_RE.fullmatch(seg):
                    return None
                seg = int(seg)
            cur = cur[seg] if 0 <= seg < len(cur) else None
        else:
            return None
        if cur is None:
            return None
    return cur


def _eval_tag(content, ctx, secrets):
    parsed = _parse_tag(content)
    if parsed is None:
        _warn_once(("parse", content), "template: invalid tag {{%s}}", content)
        return None
    kind, ref, filters = parsed
    if kind == "secret":
        if secrets is None:
            _warn_once(("nores", ref), "template: no secrets for secret:%s", ref)
            value = ""
        else:
            value = secrets(ref)
            if value is None:
                _warn_once(("unknown", ref), "template: unknown secret:%s", ref)
                value = ""
    else:
        value = _lookup(ctx, ref)
    for name, arg in filters:
        fn = FILTERS.get(name)
        if fn is None:
            _warn_once(("filter", name), "template: unknown filter %r", name)
            continue
        if name in _INT_ARG_FILTERS and not (arg is None or _INT_ARG_RE.fullmatch(arg)):
            _warn_once(("arg", name, arg), "template: %s needs an integer arg", name)
            continue
        value = fn(value, arg, ctx)
    return value


# ------------------------------------------------------------------ public


def _interpolate(tpl, ctx, secrets):
    return TAG_RE.sub(lambda m: to_str(_eval_tag(m.group(1), ctx, secrets)), tpl)


def _marker_pos(tpl):
    """Index of the first ``b64:`` in literal text (outside tags), or -1."""
    last = 0
    for m in TAG_RE.finditer(tpl):
        i = tpl.find(MARKER, last, m.start())
        if i >= 0:
            return i
        last = m.end()
    return tpl.find(MARKER, last)


def render(tpl, ctx, secrets=None):
    """Render a template string to a string."""
    if not isinstance(tpl, str):
        return to_str(tpl)
    pos = _marker_pos(tpl)
    if pos < 0:
        return _interpolate(tpl, ctx, secrets)
    rest = _interpolate(tpl[pos + len(MARKER) :], ctx, secrets)
    return _interpolate(tpl[:pos], ctx, secrets) + _f_b64(rest, None)


def render_value(tpl, ctx, secrets=None):
    """Like ``render``, but a lone ``{{ … }}`` returns its raw typed value."""
    if not isinstance(tpl, str):
        return tpl
    m = SINGLE_TAG_RE.fullmatch(tpl)
    if m:
        value = _eval_tag(m.group(1), ctx, secrets)
        return str(value) if isinstance(value, Zoned) else value
    return render(tpl, ctx, secrets)


def check(tpl, ctx=None, secrets=None):
    """Problems in template ``tpl`` (a list of short strings; ``[]`` when fine).

    What ``render`` would silently drop: a tag it can't parse, an unknown filter, a
    ``round``/``fixed`` argument that isn't a whole number, and an unclosed ``{{``.
    ``ctx`` and ``secrets`` are ignored (the vectors call every function alike).
    Twin of ``check`` in app/ui/js/template.js; vectors with ``"fn": "check"``."""
    if not isinstance(tpl, str):
        return []
    out = []
    for m in TAG_RE.finditer(tpl):
        parsed = _parse_tag(m.group(1))
        if parsed is None:
            out.append("invalid tag {{%s}}" % m.group(1).strip())
            continue
        for name, arg in parsed[2]:
            if name not in FILTERS:
                out.append('unknown filter "%s"' % name)
            elif name in _INT_ARG_FILTERS and not (
                arg is None or _INT_ARG_RE.fullmatch(arg)
            ):
                out.append("%s needs a whole-number argument" % name)
    if "{{" in TAG_RE.sub("", tpl):
        out.append('unclosed "{{"')
    return out


def render_obj(obj, ctx, secrets=None):
    """Recursively ``render_value`` every string in dicts and lists (keys untouched)."""
    if isinstance(obj, dict):
        return {k: render_obj(v, ctx, secrets) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [render_obj(v, ctx, secrets) for v in obj]
    return render_value(obj, ctx, secrets)
