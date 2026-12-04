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
from functools import lru_cache
from urllib.parse import quote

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
_NUM_RE = re.compile(r"-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?")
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


def _to_number(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, str) and _NUM_RE.fullmatch(v):
        return float(v) if re.search(r"[.eE]", v) else int(v)
    return None


def _places(arg):
    # The arg was validated against _INT_ARG_RE in _eval_tag.
    return 0 if arg is None else min(100, int(arg))


def _round_decimal(x, n):
    """Round half away from zero on the shortest decimal form of ``x``."""
    ctx = decimal.Context(prec=1000)
    d = decimal.Decimal(x) if isinstance(x, int) else decimal.Decimal(repr(x))
    return d.quantize(decimal.Decimal(1).scaleb(-n), decimal.ROUND_HALF_UP, ctx)


def _f_round(v, arg):
    x = _to_number(v)
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return v
    n = _places(arg)
    q = _round_decimal(x, n)
    if isinstance(x, int) or n == 0:
        return int(q)
    return float(q) + 0.0  # + 0.0 turns -0.0 into 0.0


def _f_fixed(v, arg):
    x = _to_number(v)
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return v
    out = format(_round_decimal(x, _places(arg)), "f")
    if out.startswith("-") and not out.strip("-0."):
        out = out[1:]
    return out


# ------------------------------------------------------------------ filters


def _f_default(v, arg):
    return (arg if arg is not None else "") if v is None or v == "" else v


def _f_count(v, arg):
    if isinstance(v, (list, tuple, dict, str)):
        return len(v)
    return 0


def _f_join(v, arg):
    if not isinstance(v, (list, tuple)):
        return v
    return (", " if arg is None else arg).join(to_str(e) for e in v)


def _well_formed(s):
    """Replace lone surrogates with U+FFFD, as JS TextEncoder does."""
    return _SURROGATE_RE.sub("\ufffd", s)


def _f_b64(v, arg):
    data = _well_formed(to_str(v)).encode("utf-8")
    return base64.b64encode(data).decode("ascii")


FILTERS = {
    "default": _f_default,
    "upper": lambda v, arg: to_str(v).upper(),
    "lower": lambda v, arg: to_str(v).lower(),
    "round": _f_round,
    "fixed": _f_fixed,
    "count": _f_count,
    "json": lambda v, arg: to_json(v),
    "urlencode": lambda v, arg: quote(_well_formed(to_str(v)), safe="!*'()"),
    "join": _f_join,
    "base64": _f_b64,
}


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
        value = fn(value, arg)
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
        return _eval_tag(m.group(1), ctx, secrets)
    return render(tpl, ctx, secrets)


def render_obj(obj, ctx, secrets=None):
    """Recursively ``render_value`` every string in dicts and lists (keys untouched)."""
    if isinstance(obj, dict):
        return {k: render_obj(v, ctx, secrets) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [render_obj(v, ctx, secrets) for v in obj]
    return render_value(obj, ctx, secrets)
