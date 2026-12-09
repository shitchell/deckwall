"""The registry (``spec/registry.json``): labels, groups, types, levels and defaults for
every theme variable and setting. The settings page and theme editor are generated
from it (``app/ui/js/registry.js``); the server serves it at ``GET /api/registry``.

The file format is documented in its top-level ``"$comment"``. ``load()`` adds to each
entry its ``name`` and ``kind`` and fills a missing settings ``default`` (allowed for
``rule``/``json`` entries) from ``config.DEFAULT_SETTINGS``, so long defaults such as
``gestures`` live in one place.

Validation here produces **warnings** (human-readable strings), never errors: a theme
or settings file with an odd value still saves, the UI just tells you.
"""

import copy
import json
import math
import os
import re

REGISTRY_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "spec", "registry.json"
)
KINDS = ("themeVars", "settings")
TYPES = (
    "color",
    "size",
    "font",
    "image",
    "blur",
    "number",
    "select",
    "bool",
    "duration",
    "rule",
    "json",
    "string",
)
LEVELS = ("basic", "advanced")
CHOICES = ("themes", "dashboards")  # config kinds a rule entry offers as single values
ROLES = ("home", "satellite")  # node roles a setting may apply to (``roles``)
BLUR_MAX_PX = 40

_cache = {}  # path -> (mtime, registry)
_MISSING = object()

# Parity with the JS twin: re.ASCII (\d is 0-9 only), and \Z rather than $ (which
# would also match before a trailing newline).
_A = re.ASCII
_AS = re.ASCII | re.S
_NUM = r"(?:\d+(?:\.\d+)?|\.\d+)"
_NUMBER_RE = re.compile(r"^[-+]?" + _NUM + r"(?:[eE][-+]?\d+)?\Z", _A)
_VAR_RE = re.compile(r"^var\(\s*--[\w-]+\s*(,.*)?\)\Z", _AS)
_HEX_RE = re.compile(r"^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\Z", _A)
_COLOR_FUNC_RE = re.compile(r"^(?:rgba?|hsla?|hwb)\(.*\)\Z", _AS)
_NAMED_RE = re.compile(r"^[a-zA-Z]+\Z", _A)
_LENGTH_RE = re.compile(
    r"^-?" + _NUM + r"(px|rem|em|vh|vw|vmin|vmax|%|pt|ch|ex|cm|mm|in)\Z", _A
)
_LENGTH_FUNC_RE = re.compile(r"^(?:calc|min|max|clamp)\(.*\)\Z", _AS)
_CSS_TIME_RE = re.compile(r"^" + _NUM + r"(ms|s)\Z", _A)
# The format of app/config.py parse_duration, ASCII-only (float() alone would accept
# non-ASCII digits that the JS side rejects).
_DURATION_RE = re.compile(r"^" + _NUM + r"(ms|s|m|h)\Z", _A)
_BLUR_RE = re.compile(r"^(" + _NUM + r")(px)?\Z", _A)
_IMAGE_RE = re.compile(
    r"^(?:url|image-set|(?:repeating-)?(?:linear|radial|conic)-gradient)\(.*\)\Z", _AS
)


# ----------------------------------------------------------------------------- load


def load(path=None):
    """The registry (cached; re-read when the file's mtime changes). Treat it as
    read-only: callers share one object."""
    path = path or REGISTRY_PATH
    mtime = os.stat(path).st_mtime
    hit = _cache.get(path)
    if hit and hit[0] == mtime:
        return hit[1]
    with open(path, encoding="utf-8") as f:
        reg = json.load(f)
    from app.config import DEFAULT_SETTINGS  # lazy: config imports this module

    for kind in KINDS:
        for name, entry in reg.get(kind, {}).items():
            entry["name"] = name
            entry["kind"] = kind
            if kind == "settings" and "default" not in entry:
                value = _get_path(DEFAULT_SETTINGS, name)
                if value is not _MISSING:
                    entry["default"] = copy.deepcopy(value)
    _cache[path] = (mtime, reg)
    return reg


def _get_path(obj, dotted):
    for part in dotted.split("."):
        if not isinstance(obj, dict) or part not in obj:
            return _MISSING
        obj = obj[part]
    return obj


# ------------------------------------------------------------------------- checks


def _number(x):
    if isinstance(x, bool):
        return None
    if isinstance(x, (int, float)):
        return float(x) if math.isfinite(x) else None
    if isinstance(x, str) and _NUMBER_RE.match(x.strip()):
        v = float(x.strip())
        return v if math.isfinite(v) else None
    return None


def _range_problem(entry, v):
    lo, hi = entry.get("min"), entry.get("max")
    if (lo is not None and v < lo) or (hi is not None and v > hi):
        return "must be from %s to %s" % (_fmt(lo), _fmt(hi))
    return None


def _fmt(n):
    if n is None:
        return "any"
    return ("%g" % n) if isinstance(n, float) else str(n)


def _is_size(s):
    s = s.strip()
    return s == "0" or bool(_LENGTH_RE.match(s) or _LENGTH_FUNC_RE.match(s))


def _css_problem(entry, value):
    """Why the CSS string ``value`` doesn't fit ``entry``'s type, or None."""
    s = value.strip()
    t = entry.get("type")
    if _VAR_RE.match(s):
        return None
    if t == "color":
        if _HEX_RE.match(s) or _COLOR_FUNC_RE.match(s) or _NAMED_RE.match(s):
            return None
        return "is not a colour"
    if t == "size":
        return None if _is_size(s) else "is not a CSS length (like 12px or 1rem)"
    if t == "blur":
        m = _BLUR_RE.match(s)
        if not m or (m.group(2) is None and float(m.group(1)) != 0):
            return "is not a blur in px (like 8px)"
        if float(m.group(1)) > BLUR_MAX_PX:
            return "must be from 0 to %dpx" % BLUR_MAX_PX
        return None
    if t == "number":
        v = _number(s)
        return "is not a number" if v is None else _range_problem(entry, v)
    if t == "duration":
        return None if _CSS_TIME_RE.match(s) else "is not a time (like 200ms or .3s)"
    if t == "image":
        if s == "none" or _IMAGE_RE.match(s):
            return None
        return 'is not an image (none, url("...") or a gradient)'
    if t == "font":
        return None if s else "is empty"
    if t == "select":
        return _select_problem(entry, s)
    return None  # string, rule, json, bool: any CSS string


def _select_problem(entry, value):
    allowed = [o.get("value") for o in entry.get("options") or []]
    if value in allowed:
        return None
    return "must be one of %s" % ", ".join(repr(a) for a in allowed)


def _setting_problem(entry, value):
    """Why the JSON ``value`` doesn't fit settings ``entry``, or None."""
    t = entry.get("type")
    default = entry.get("default")
    if value is None and (default is None or t in ("rule", "json")):
        return None
    if t == "number":
        if _number(value) is None or isinstance(value, str):
            return "is not a number"
        return _range_problem(entry, float(value))
    if t == "bool":
        return None if isinstance(value, bool) else "must be true or false"
    if t == "duration":
        # settings durations: a number of seconds or "500ms"/"30s"/"10m"/"1h"
        # (app/config.py parse_duration); theme-var durations are CSS times instead.
        from app.config import parse_duration

        bad = "is not a duration (like 30s, 10m or 1h)"
        if isinstance(value, str) and not _DURATION_RE.match(value.strip()):
            return bad
        try:
            parse_duration(value)
        except ValueError:
            return bad
        return None
    if t == "select":
        return _select_problem(entry, value)
    if t == "json":
        if isinstance(default, dict) and not isinstance(value, dict):
            return "must be an object"
        if isinstance(default, list) and not isinstance(value, list):
            return "must be a list"
        return None
    if t == "rule":
        return None
    if not isinstance(value, str):  # string and the CSS-ish types
        return "must be a string"
    return None if t == "string" else _css_problem(entry, value)


def check(entry, value):
    """Why ``value`` doesn't fit ``entry`` (a loaded entry, so it has ``kind``), or
    None. The JS twin is ``check`` in app/ui/js/registry.js; both pass
    spec/registry-vectors.json."""
    if entry.get("kind") == "themeVars":
        return (
            "must be a string"
            if not isinstance(value, str)
            else _css_problem(entry, value)
        )
    return _setting_problem(entry, value)


def _uses_var(css, name):
    """True when ``css`` contains ``var(<name>`` (not a longer name like it)."""
    pattern = r"var\(\s*" + re.escape(name) + r"(?![\w-])"
    return bool(css) and re.search(pattern, css, re.ASCII) is not None


def validate_theme_vars(vars_, css="", reg=None):
    """Warnings for a theme's ``vars``. An unknown variable warns unless the theme's
    own ``css`` uses it. Non-string values are config validation's job (errors)."""
    reg = reg or load()
    known = reg["themeVars"]
    out = []
    if not isinstance(vars_, dict):
        return out
    for name, value in vars_.items():
        if not isinstance(name, str) or not isinstance(value, str):
            continue
        entry = known.get(name)
        if entry is None:
            if name.startswith("--") and not _uses_var(css, name):
                out.append("unknown theme variable %s" % name)
            continue
        problem = _css_problem(entry, value)
        if problem:
            out.append("theme variable %s: %r %s" % (name, value, problem))
    return out


def validate_settings(obj, reg=None):
    """Type warnings for the registry's keys present in raw settings ``obj``.
    Unknown keys and null objects are ``config.settings_warnings``' business."""
    reg = reg or load()
    out = []
    if not isinstance(obj, dict):
        return out
    for name, entry in reg["settings"].items():
        value = _get_path(obj, name)
        if value is _MISSING:
            continue
        problem = _setting_problem(entry, value)
        if problem:
            out.append("setting %r: %s %s" % (name, json.dumps(value), problem))
    return out


# --------------------------------------------------------------------------- lint


def roles(entry):
    """The node roles a setting applies to (``roles``; default home only)."""
    return list(entry.get("roles") or ["home"])


def lint(reg):
    """Structural problems in a registry (tests keep this empty)."""
    out = []
    groups = reg.get("groups") or {}
    for kind in KINDS:
        for name, e in (reg.get(kind) or {}).items():
            where = "%s %s" % (kind, name)

            def bad(msg):
                out.append("%s: %s" % (where, msg))

            if not isinstance(e.get("label"), str) or not e["label"].strip():
                bad("needs a non-empty label")
            if e.get("group") not in (groups.get(kind) or []):
                bad("group %r is not in groups.%s" % (e.get("group"), kind))
            if e.get("level") not in LEVELS:
                bad("level %r is not basic or advanced" % (e.get("level"),))
            t = e.get("type")
            if t not in TYPES:
                bad("type %r is not one of %s" % (t, ", ".join(TYPES)))
                continue
            if "choices" in e and (t != "rule" or e["choices"] not in CHOICES):
                bad("choices must be one of %s, on a rule entry" % ", ".join(CHOICES))
            if "roles" in e:
                r = e["roles"]
                if (
                    kind != "settings"
                    or not isinstance(r, list)
                    or not r
                    or not all(x in ROLES for x in r)
                    or len(set(r)) != len(r)
                ):
                    bad(
                        "roles must be a non-empty list of %s, on a setting"
                        % ", ".join(ROLES)
                    )
            if "schema" in e:
                from app import schemas  # schemas imports this module

                if t not in ("rule", "json"):
                    bad("schema is only for rule and json entries")
                for problem in schemas.check(e["schema"]):
                    bad("schema %s" % problem)
            if kind == "themeVars" and not name.startswith("--"):
                bad("theme variables start with --")
            opts = e.get("options")
            if t in ("select", "font") or opts is not None:
                if not isinstance(opts, list) or not all(
                    isinstance(o, dict) and "value" in o and o.get("label")
                    for o in opts
                ):
                    bad("options must be a list of {value, label}")
                    continue
            if "default" not in e:
                bad("needs a default")
                continue
            d = e["default"]
            problem = check(dict(e, kind=kind), d)
            if problem:
                bad("default %s %s" % (json.dumps(d), problem))
    return out
