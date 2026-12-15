"""Config store: JSON objects on disk, settings, secrets, backups and undo.

Contract: v0 plan §1.6. Layout under ``<root>/config/``:

- ``settings.json`` (singleton), ``<kind>/<id>.json`` for each of ``KINDS``
- ``secrets.json`` (mode 600, ``{name: value}``; never backed up)
- ``.backups/<seq>-<kind>-<id>.json`` plus ``.backups/manifest.jsonl`` and
  ``.backups/seq`` (a persistent counter, so sequence numbers are never reused)

Secret-ish values live in the secrets store, never in settings. Secret names
starting with ``_`` are reserved for the server (see ``SECRET_*`` below).
"""

import copy
import json
import logging
import math
import os
import re
import tempfile
import threading
import time

from app import expr as _expr
from app import pick as _pick
from app import registry as _registry
from app.sorting import sort_errors

KINDS = ("sources", "cards", "dashboards", "themes", "webhooks", "menus")
SOURCE_KINDS = (
    "http",
    "command",
    "file",
    "static",
    "album",
    "plugin",
    "merge",
    "todo",
)
# A todo provider reference: "<node>:<provider name>".
TODO_REF_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}$")
CARD_SIZES = ("s", "w", "t", "l")
# Card update cues. These mirror SOUNDS and HIGHLIGHT_STYLES in app/ui/js/cues/rules.js
# (tests/test_config.py checks they match).
CUE_MODES = ("basic", "advanced")
CUE_ON = ("added", "changed", "any")
CUE_SOUNDS = ("chime", "ping", "pop", "alert")
CUE_HIGHLIGHT_STYLES = ("tint", "badge", "pulse", "field")
ORIENTATIONS = ("landscape", "portrait")
MAX_BACKUPS = 100
# Built-in theme presets: read-only, listed under the user's own themes.
THEMES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "themes")

log = logging.getLogger(__name__)

# Reserved secret names (written with ``reserved=True``).
SECRET_PIN = "_auth.pin"  # the PIN hash string
SECRET_TOKENS = "_auth.tokens"  # JSON-encoded list of {name, hash}
SECRET_NODE_TOKEN = "_node.token"


def node_token_secret(name):
    """Secret name holding the token for paired node ``name``."""
    return "_nodes.%s.token" % name


_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_DURATION_RE = re.compile(r"^(\d+(?:\.\d+)?|\.\d+)(ms|s|m|h)$")
_UNITS = {"ms": 0.001, "s": 1.0, "m": 60.0, "h": 3600.0}

DEFAULT_SETTINGS = {
    "dashboard": "main",  # rule spec
    "theme": "midnight",  # rule spec
    "sourceEvery": [],  # rule spec; a value OVERRIDES each source's own interval
    "sourceTimeout": "20s",
    "longPressMs": 600,
    "clock": "24h",  # 24h | 12h: how times show (app/units.py)
    "units": "metric",  # metric | imperial: temperatures, speeds, rain, distances
    "swipeMinPx": 60,
    # mode: zoom | fullscreen; margin: px around a zoomed card (>= 48, room to tap out)
    "focus": {"mode": "zoom", "margin": 48},
    "menuIcon": {
        "corner": "tr",
        "style": [{"opacity": "0.15"}, {"when": "ui.menu-icon.hot", "opacity": "0.9"}],
    },
    "chrome": {},  # name -> style rule spec
    "gestures": [  # global gesture rules; card rules are tried first
        {"gesture": "longpress", "when": "!card.id", "do": {"menu": "global"}},
        # Two fingers switch dashboards, so one-finger drags are free to scroll.
        {
            "gesture": {"type": "swipe", "dir": "left", "fingers": 2},
            "when": "!ui.focused",
            "do": {"dashboard": "next"},
        },
        {
            "gesture": {"type": "swipe", "dir": "right", "fingers": 2},
            "when": "!ui.focused",
            "do": {"dashboard": "prev"},
        },
        # In from the left edge opens the drawer; in from either side edge is Back.
        {
            "gesture": {"type": "swipe", "dir": "right", "zone": "left-edge"},
            "when": "!ui.focused",
            "do": {"menu": "global"},
        },
        {
            "gesture": {"type": "swipe", "dir": "right", "zone": "left-edge"},
            "when": "ui.focused",
            "do": "unfocus",
        },
        {
            "gesture": {"type": "swipe", "dir": "left", "zone": "right-edge"},
            "when": "ui.focused",
            "do": "unfocus",
        },
        # Also in from the right edge (Fully Kiosk keeps the left edge for itself).
        {
            "gesture": {"type": "swipe", "dir": "left", "zone": "right-edge"},
            "when": "!ui.focused",
            "do": {"menu": "global"},
        },
        # Draw a circle anywhere (a glitter trail follows the finger): the menu.
        {"gesture": "circle", "do": {"menu": "global"}},
        {"gesture": "tap", "when": "card.id && !card.focused", "do": "focus"},
        # Long-press a card: edit its place (move, resize; the ⋯ button has the card sheet).
        {"gesture": "longpress", "when": "card.id", "do": {"edit": "card"}},
        {"gesture": "tap", "when": "ui.focused && !card.focused", "do": "unfocus"},
    ],
    # dashboardSwitchToast: show the dashboard's title on a switch: "all", "manual" (by hand only), "off"
    "screen": {
        "manualHold": "30m",
        "dashboardSwitchToast": "all",
        "dashboardSwitchToastStack": False,
        # A two-finger drag slides between dashboards, following the fingers (pager.js).
        "dashboardPager": True,
        "dashboardPagerBlur": True,  # keep backdrop blur while sliding
        "dashboardPagerBackground": "keep",  # or "solid": flat theme colour behind the incoming dashboard
        "dashboardPagerSnapMs": "220ms",  # the snap/spring-back animation
    },
    # Long-press edit mode: on/off, and what a drop onto another card does ("swap" or "refuse").
    "layoutEdit": {"enabled": True, "collision": "swap"},
    "show": {"defaultTtl": "15m", "history": 20},
    # How slideshow cards fit photos; a card's options override. (Not the image view.)
    # fit: cover | contain; letterbox (empty space when contained): black | transparent | blur
    "photos": {"fit": "cover", "letterbox": "black"},
    "albums": {
        "root": None,
        "cache": None,
        "screenMax": 1280,
        "thumbMax": 320,
        "quality": 85,
        "scanEvery": "60s",
    },
    "auth": {"sessionDays": 365},  # PIN hash and tokens are secrets
    "node": {"role": "home", "name": None},  # token: secret _node.token
    "nodes": {},  # name -> {"url": ...}; token: secret _nodes.<name>.token
    # follow: when a paired node proves itself at a new LAN address, switch to it only
    # when its stored URL fails ("unreachable"), "always", or never ("off").
    "discovery": {
        "enabled": True,
        "port": 8089,
        "every": "10s",
        "follow": "unreachable",
    },
    # 64 MB, not 200: uploads are held in memory at ~2x size on a 2 GB tablet.
    # allowedHosts: extra Host names to accept (IPs, localhost and the node name always are)
    "server": {"port": 8088, "maxBodyMB": 64, "allowedHosts": []},
    # Where external links open: "local" (an in-page viewer on this screen) or a
    # paired node's name (its desktop browser, via POST /api/open).
    "links": {"openIn": "local"},
    # How this node opens a link for POST /api/open: an argv with "{url}" ([] = Python's
    # webbrowser), waited for (15 s); non-zero exit = failure, last stderr line = reason.
    # For satellites whose service can't reach the desktop browser (bin/deckwall-browser).
    "open": {"command": []},
    # Card update cues (sounds and highlights). enabled: rule spec (e.g. off at night);
    # volume 0..1; cooldown: drop sounds this soon after one; holdMax: how long a change
    # on an off-screen card stays highlighted for when it comes into view.
    "cues": {"enabled": True, "volume": 0.6, "cooldown": "5s", "holdMax": "1h"},
    "debug": {"fpsOverlay": False},  # corner fps readout (also ?fps=1 in the URL)
    # Self-update from GitHub releases (app/updater.py, docs/deploy.md "Auto-update").
    # mode: auto (install, restart, roll back on a crash loop) | notify | off
    # The repo is NOT a setting: it's pinned in app/updater.py (env override only).
    "update": {
        "mode": "auto",
        "every": "6h",
        "prerelease": False,
    },
    # This node's todo providers (app/todo/service.py): name -> {"kind": ..., ...}; a
    # text provider's relative "path" is under the data dir. archiveAfter: how long a
    # finished top-level tree stays before it is archived (or hidden).
    "todo": {"providers": {}, "archiveAfter": "24h"},
}


class ValidationError(ValueError):
    def __init__(self, errors):
        super().__init__("; ".join(errors))
        self.errors = list(errors)


class ReadOnlyError(Exception):
    """A write to a built-in (read-only) object, e.g. a theme preset."""


def builtin_themes():
    """``{id: theme}`` for ``app/themes/*.json``, each marked ``"builtin": True``.
    Read on each call (four small files) so callers get fresh copies."""
    out = {}
    names = sorted(os.listdir(THEMES_DIR)) if os.path.isdir(THEMES_DIR) else []
    for name in names:
        if not name.endswith(".json") or not _ID_RE.match(name[:-5]):
            continue
        try:
            with open(os.path.join(THEMES_DIR, name), encoding="utf-8") as f:
                obj = json.load(f)
        except (OSError, ValueError) as e:
            log.error("built-in theme %s ignored: %s", name, e)
            continue
        if isinstance(obj, dict):
            obj.update(id=name[:-5], builtin=True)
            out[name[:-5]] = obj
    return out


def overlay_theme(preset, user):
    """A user theme file with a preset's id overlays the preset: its ``vars`` win
    over the preset's, its ``css`` comes after the preset's, and its other keys
    (label, preview, ...) replace the preset's. Marked ``builtin: false`` and
    ``base: <preset id>``; v0 files (e.g. daylight.json) so keep the preset's newer
    variables."""
    out = dict(preset, **user)
    out["vars"] = dict(preset.get("vars") or {}, **(user.get("vars") or {}))
    css = [c for c in (preset.get("css"), user.get("css")) if isinstance(c, str) and c]
    if css:
        out["css"] = "\n".join(css)
    bare = {"label": preset.get("label"), "vars": dict(preset.get("vars") or {})}
    if isinstance(preset.get("css"), str):
        bare["css"] = preset["css"]
    if "preview" in preset:
        bare["preview"] = copy.deepcopy(preset["preview"])
    # ``preset``: the bare built-in, so an editor can PUT only the user's changes.
    out.update(builtin=False, base=preset["id"], preset=bare)
    return out


def parse_duration(x):
    """``"3s"``, ``"500ms"``, ``"10m"``, ``"1h"`` or a number of seconds -> float."""
    if isinstance(x, bool):
        raise ValueError("invalid duration: %r" % (x,))
    if isinstance(x, (int, float)):
        if x < 0 or not math.isfinite(x):
            raise ValueError("invalid duration: %r" % (x,))
        return float(x)
    if isinstance(x, str):
        m = _DURATION_RE.match(x.strip())
        if m:
            return float(m.group(1)) * _UNITS[m.group(2)]
    raise ValueError("invalid duration: %r" % (x,))


def check_id(id):
    if not isinstance(id, str) or not _ID_RE.match(id):
        raise ValueError("invalid id: %r" % (id,))
    return id


def _check_kind(kind):
    if kind not in KINDS:
        raise KeyError("unknown config kind: %r" % (kind,))


def deep_merge(base, over):
    """Dicts merge recursively; lists and scalars in ``over`` replace."""
    out = copy.deepcopy(base)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


# --- validation -------------------------------------------------------------


def _is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def _opt_type(obj, key, typ, label, errors):
    if key in obj and not isinstance(obj[key], typ):
        errors.append("%s must be %s" % (key, label))


def _check_duration_or_rule(obj, key, errors, rule_ok):
    """A positive duration, or (when ``rule_ok``) a rule-spec list."""
    if key not in obj:
        return
    v = obj[key]
    if rule_ok and isinstance(v, list):
        return
    try:
        ok = parse_duration(v) > 0
    except ValueError:
        ok = False
    if not ok:
        errors.append("%s: invalid duration %r (must be > 0)" % (key, v))


def _validate_pick(value, where, errors):
    """A ``pick`` expression; a falsy one ("" or null) means identity."""
    if not value:
        return
    if not isinstance(value, str):
        errors.append("%s must be a string" % where)
        return
    try:
        _pick.parse(value)
    except _pick.PickError as e:
        errors.append("%s: %s" % (where, e))


def _validate_merge(obj, errors):
    """Shapes only: one object at a time can't see other sources, so unknown
    inputs and cycles are run-time errors (plan 2026-12-06, change 2)."""
    inputs = obj.get("inputs")
    if not isinstance(inputs, list) or not inputs:
        errors.append("merge source needs inputs (a non-empty list)")
        inputs = []
    for i, inp in enumerate(inputs):
        where = "inputs[%d]" % i
        if not isinstance(inp, dict):
            errors.append("%s must be an object" % where)
            continue
        if not isinstance(inp.get("source"), str):
            errors.append("%s.source must be a string" % where)
        elif inp["source"] == obj.get("id"):
            errors.append("%s: merge cannot include itself" % where)
        if "label" in inp and not isinstance(inp["label"], str):
            errors.append("%s.label must be a string" % where)
        _validate_pick(inp.get("pick"), where + ".pick", errors)
    _opt_type(obj, "dedupe", str, "a string", errors)
    if "sort" in obj:
        errors.extend(sort_errors(obj["sort"]))
    if "limit" in obj and not (_is_int(obj["limit"]) and obj["limit"] > 0):
        errors.append("limit must be a positive integer")
    if "node" in obj:
        errors.append("node: merge runs on the node that defines it")


def _validate_todo(obj, errors):
    """Shapes only: whether ``addTo`` can add is checked on save by the API, which
    can reach the providers (plan 2026-12-09-todo, open question 6)."""
    refs = obj.get("from")
    if "from" in obj:
        # [] is what the settings form saves when every entry is removed: as absent.
        if not isinstance(refs, list):
            errors.append("from must be a list")
            refs = None
        else:
            for i, ref in enumerate(refs):
                if not isinstance(ref, str) or not TODO_REF_RE.match(ref):
                    errors.append('from[%d] must be "node:provider"' % i)
                elif ref in refs[:i]:
                    errors.append("from[%d] is a duplicate" % i)
    if "addTo" in obj:
        add_to = obj["addTo"]
        if not isinstance(add_to, str) or not TODO_REF_RE.match(add_to):
            errors.append('addTo must be "node:provider"')
        elif refs and add_to not in refs:
            errors.append("addTo must be one of from")
    if "node" in obj:
        errors.append("node: a todo source reaches each provider's node itself")
    if "actions" in obj:
        errors.append("actions: todo sources have toggle, add and remove built in")


def todo_node_errors(obj, node_name):
    """Checks on a todo source that need this node's name (``Store.put``):
    ``home:x`` and ``<node_name>:x`` are the same provider, and without ``from``
    the list is this node's own, so ``addTo`` must be on this node."""
    if not isinstance(obj, dict) or obj.get("kind") != "todo":
        return []
    local = ("home", node_name) if node_name else ("home",)

    def split(ref):
        if not isinstance(ref, str) or not TODO_REF_RE.match(ref):
            return None
        node, _sep, name = ref.partition(":")
        return name, node in local

    errors = []
    refs = obj.get("from")
    if isinstance(refs, list) and refs:
        first = {}  # local provider name -> index of its first ref
        for i, ref in enumerate(refs):
            got = split(ref)
            if got is None or not got[1]:
                continue
            j = first.setdefault(got[0], i)
            if j != i and refs[j] != ref:  # an exact repeat is "a duplicate"
                errors.append("from[%d] names the same provider as from[%d]" % (i, j))
    elif "addTo" in obj:
        got = split(obj["addTo"])
        if got is not None and not got[1]:
            errors.append(
                "addTo must be on this node (home:<provider>) when from is empty"
            )
    return errors


def _validate_source(obj, errors):
    kind = obj.get("kind")
    if kind not in SOURCE_KINDS:
        errors.append("kind must be one of %s" % ", ".join(SOURCE_KINDS))
    elif kind == "http":
        req = obj.get("request")
        if not isinstance(req, dict) or not isinstance(req.get("url"), str):
            errors.append("http source needs request.url")
    elif kind == "command":
        if not isinstance(obj.get("cmd"), (str, list)):
            errors.append("command source needs cmd (string or list)")
    elif kind == "file":
        if not isinstance(obj.get("path"), str):
            errors.append("file source needs path")
    elif kind == "static":
        if "value" not in obj:
            errors.append("static source needs value")
    elif kind == "album":
        if not isinstance(obj.get("albums"), list):
            errors.append("album source needs albums (a list)")
    elif kind == "plugin":
        if not isinstance(obj.get("plugin"), str):
            errors.append("plugin source needs plugin")
    elif kind == "merge":
        _validate_merge(obj, errors)
    elif kind == "todo":
        _validate_todo(obj, errors)
    _check_duration_or_rule(obj, "every", errors, rule_ok=True)
    _check_duration_or_rule(obj, "timeout", errors, rule_ok=False)
    _validate_pick(obj.get("pick"), "pick", errors)
    _opt_type(obj, "node", str, "a string", errors)
    _opt_type(obj, "actions", dict, "an object", errors)
    for name, spec in (obj.get("actions") or {}).items():
        if isinstance(obj["actions"], dict) and isinstance(spec, dict):
            if "refresh" in spec and not isinstance(spec["refresh"], bool):
                errors.append("actions.%s.refresh must be a boolean" % name)


def _one_of(obj, key, allowed, where, errors):
    if key in obj and obj[key] not in allowed:
        errors.append("%s must be one of %s" % (where, ", ".join(allowed)))


def _validate_cue_effects(obj, where, errors):
    """``sound``, ``highlight`` and ``toast``, shared by Basic cues and Advanced rules.
    null means none (as in cues/rules.js)."""
    if obj.get("sound") is not None:
        _one_of(obj, "sound", CUE_SOUNDS, where + "sound", errors)
    hl = obj.get("highlight")
    if hl is not None:
        if not isinstance(hl, dict):
            errors.append("%shighlight must be an object" % where)
        else:
            _one_of(
                hl, "style", CUE_HIGHLIGHT_STYLES, where + "highlight.style", errors
            )
            sub = []
            _check_duration_or_rule(hl, "for", sub, rule_ok=False)
            errors.extend(where + "highlight." + e for e in sub)
    if obj.get("toast") is not None and not isinstance(obj["toast"], str):
        errors.append("%stoast must be a string" % where)


def _validate_cues(cues, errors):
    if not isinstance(cues, dict):
        errors.append("cues must be an object")
        return
    _one_of(cues, "mode", CUE_MODES, "cues.mode", errors)
    _one_of(cues, "on", CUE_ON, "cues.on", errors)
    watch = cues.get("watch")
    if "watch" in cues and not (
        isinstance(watch, list) and all(isinstance(w, str) for w in watch)
    ):
        errors.append("cues.watch must be a list of strings")
    _validate_cue_effects(cues, "cues.", errors)
    rules = cues.get("rules")
    if rules is None and cues.get("mode") != "advanced":
        return
    # Checked in Basic mode too: a mode switch can leave rules behind.
    if not isinstance(rules, list):
        errors.append("cues.rules must be a list (advanced mode)")
        return
    for i, rule in enumerate(rules):
        where = "cues.rules[%d]" % i
        if not isinstance(rule, dict):
            errors.append("%s must be an object" % where)
            continue
        when = rule.get("when")
        if when is not None:
            if not isinstance(when, str):
                errors.append("%s.when must be a string" % where)
            elif when:
                try:
                    _expr.parse(when)
                except _expr.ExprError as e:
                    errors.append("%s.when: %s" % (where, e))
        _validate_cue_effects(rule, where + ".", errors)


# A card's ``focused`` overlay: the keys it may set (deep-merged over the card while
# it is focused, app/ui/js/focused.js) and the ones it may never touch.
FOCUSED_KEYS = ("chips", "items", "options", "showTitle", "style", "title", "view")
FOCUSED_FIXED = ("id", "source", "size", "visible", "cues", "focus")
# card.focus: what a tap that focuses the card does (absent = "expand").
FOCUS_MODES = ("expand", "magnify", False)


def _validate_bool_rule(obj, key, errors, prefix=""):
    """``obj[key]``: true, false, or a value rule spec whose values are booleans
    (``[false, {"when": "card.focused", "value": true}]``, or a lone {when, value})."""
    if key not in obj:
        return
    v = obj[key]
    where = prefix + key
    if isinstance(v, bool):
        return
    if isinstance(v, dict):
        rules = [(where, v)]
    elif isinstance(v, list):
        rules = [("%s[%d]" % (where, i), el) for i, el in enumerate(v)]
    else:
        errors.append("%s must be true, false or a rule spec of booleans" % where)
        return
    for at, el in rules:
        if isinstance(el, bool):
            continue
        if not isinstance(el, dict):
            errors.append("%s must be true, false or {when, value}" % at)
            continue
        when = el.get("when")
        if when is not None:
            if not isinstance(when, str):
                errors.append("%s.when must be a string" % at)
                continue
            if when:
                try:
                    _expr.parse(when)
                except _expr.ExprError as e:
                    errors.append("%s.when: %s" % (at, e))
                    continue
        if not isinstance(el.get("value"), bool):
            errors.append("%s.value must be a boolean" % at)


def _validate_card_fields(obj, errors, prefix=""):
    """Type checks shared by a card and its ``focused`` overlay."""
    _validate_bool_rule(obj, "showTitle", errors, prefix)
    for key, typ, label in (
        ("view", str, "a string"),
        ("title", str, "a string"),
        ("options", dict, "an object"),
        ("chips", list, "a list"),
    ):
        if key in obj and not isinstance(obj[key], typ):
            errors.append("%s%s must be %s" % (prefix, key, label))
    items = obj.get("items")
    if items is not None:
        if not isinstance(items, dict):
            errors.append("%sitems must be an object" % prefix)
        else:
            for key, typ, label in (
                ("on", list, "a list"),
                ("detail", str, "a string"),
                ("expandMany", bool, "a boolean"),
            ):
                if key in items and not isinstance(items[key], typ):
                    errors.append("%sitems.%s must be %s" % (prefix, key, label))


def _validate_focused(focused, errors):
    if not isinstance(focused, dict):
        errors.append("focused must be an object")
        return
    for key in sorted(focused):
        if key in FOCUSED_FIXED:
            errors.append("focused.%s can't be overridden" % key)
        elif key not in FOCUSED_KEYS:
            errors.append(
                "focused.%s is not allowed (allowed: %s)"
                % (key, ", ".join(FOCUSED_KEYS))
            )
    _validate_card_fields(focused, errors, "focused.")


def _validate_card(obj, errors):
    if not isinstance(obj.get("view"), str):
        errors.append("view must be a string")
    _opt_type(obj, "source", str, "a string", errors)
    _opt_type(obj, "on", list, "a list", errors)
    _validate_card_fields({k: v for k, v in obj.items() if k != "view"}, errors)
    if "size" in obj and obj["size"] not in CARD_SIZES:
        errors.append("size must be one of %s" % ", ".join(CARD_SIZES))
    if "cues" in obj:
        _validate_cues(obj["cues"], errors)
    if "focused" in obj:
        _validate_focused(obj["focused"], errors)
    if "focus" in obj and not any(
        obj["focus"] is m or (isinstance(m, str) and obj["focus"] == m)
        for m in FOCUS_MODES
    ):
        errors.append('focus must be "expand", "magnify" or false')


def _validate_layout(name, lay, errors):
    if not isinstance(lay, dict):
        errors.append("layouts.%s must be an object" % name)
        return
    grid = lay.get("grid")
    if not (
        isinstance(grid, list)
        and len(grid) == 2
        and all(_is_int(n) and n > 0 for n in grid)
    ):
        errors.append("layouts.%s.grid must be [cols, rows] (positive ints)" % name)
        return
    place = lay.get("place", {})
    if not isinstance(place, dict):
        errors.append("layouts.%s.place must be an object" % name)
        return
    cols, rows = grid
    for card, p in place.items():
        where = "layouts.%s.place.%s" % (name, card)
        if not (isinstance(p, list) and len(p) == 4 and all(_is_int(n) for n in p)):
            errors.append("%s must be [col, row, colspan, rowspan]" % where)
            continue
        col, row, cs, rs = p
        if col < 0 or row < 0 or cs < 1 or rs < 1 or col + cs > cols or row + rs > rows:
            errors.append("%s is outside the %dx%d grid" % (where, cols, rows))


def _validate_dashboard(obj, errors):
    cards = obj.get("cards")
    if not isinstance(cards, list) or not all(isinstance(c, str) for c in cards):
        errors.append("cards must be a list of card ids")
    _opt_type(obj, "theme", str, "a string", errors)
    _opt_type(obj, "bare", bool, "a boolean", errors)
    _opt_type(obj, "title", str, "a string", errors)
    layouts = obj.get("layouts")
    if layouts is None:
        return
    if not isinstance(layouts, dict):
        errors.append("layouts must be an object")
        return
    for name, lay in layouts.items():
        if name not in ORIENTATIONS:
            errors.append(
                "layouts.%s: orientation must be landscape or portrait" % name
            )
        else:
            _validate_layout(name, lay, errors)


def _validate_theme(obj, errors):
    vars_ = obj.get("vars")
    if not isinstance(vars_, dict):
        errors.append("vars must be an object")
    else:
        for k, v in vars_.items():
            if not k.startswith("--"):
                errors.append("vars.%s: keys must start with --" % k)
            elif not isinstance(v, str):
                errors.append("vars.%s must be a string" % k)
    _opt_type(obj, "css", str, "a string", errors)


def _validate_webhook(obj, errors):
    if not isinstance(obj.get("url"), str):
        errors.append("url must be a string")
    _opt_type(obj, "method", str, "a string", errors)
    _opt_type(obj, "headers", dict, "an object", errors)
    _opt_type(obj, "enabled", bool, "a boolean", errors)
    # Parsed here (as cues rules are), so a bad `when` is refused on save, naming the
    # field, instead of the webhook being skipped at start (webhooks.py). Not while the
    # webhook is disabled, so it can still be switched off; webhooks.py checks it again
    # whenever it starts one.
    when = obj.get("when")
    if when is not None:
        if not isinstance(when, str):
            errors.append("when must be a string")
        elif when and obj.get("enabled", True) is not False:
            try:
                _expr.parse(when)
            except _expr.ExprError as e:
                errors.append("when: %s" % e)


def _validate_menu_item(i, item, errors):
    where = "items[%d]" % i
    if not isinstance(item, dict):
        errors.append("%s must be an object" % where)
        return
    if not isinstance(item.get("label"), str):
        errors.append("%s.label must be a string" % where)
    if "do" not in item:
        errors.append("%s.do is required" % where)
    if "from" in item:
        src = item["from"]
        if not isinstance(src, dict):
            errors.append("%s.from must be an object" % where)
        else:
            if not isinstance(src.get("action"), str):
                errors.append("%s.from.action must be a string" % where)
            if "args" in src and not isinstance(src["args"], dict):
                errors.append("%s.from.args must be an object" % where)
    if "when" in item and not isinstance(item["when"], (str, bool)):
        errors.append("%s.when must be a string or boolean" % where)
    if "confirm" in item and not isinstance(item["confirm"], bool):
        errors.append("%s.confirm must be a boolean" % where)


def _validate_menu(obj, errors):
    _opt_type(obj, "title", str, "a string", errors)
    items = obj.get("items")
    if not isinstance(items, list):
        errors.append("items must be a list")
        return
    for i, item in enumerate(items):
        _validate_menu_item(i, item, errors)


_VALIDATORS = {
    "sources": _validate_source,
    "cards": _validate_card,
    "dashboards": _validate_dashboard,
    "themes": _validate_theme,
    "webhooks": _validate_webhook,
    "menus": _validate_menu,
}


def validate(kind, obj):
    """Human-readable errors for ``obj`` of ``kind`` (empty list when valid)."""
    _check_kind(kind)
    if not isinstance(obj, dict):
        return ["object expected"]
    errors = []
    if not isinstance(obj.get("id"), str) or not _ID_RE.match(obj["id"]):
        errors.append("id must match %s" % _ID_RE.pattern)
    _VALIDATORS[kind](obj, errors)
    return errors


def _registry_warnings(check):
    """``check()``'s type warnings from spec/registry.json. A broken or missing
    registry must never block a save: it becomes one warning."""
    try:
        return check()
    except Exception as e:  # noqa: BLE001 - any registry problem is just a warning
        log.exception("registry checks failed")
        return ["registry checks skipped (spec/registry.json: %s)" % e]


def settings_warnings(obj, defaults=None, prefix=""):
    """Warnings for raw settings: unknown keys (where the default is a
    non-empty object), nulls where the default is an object, and (at the top
    level) the registry's type checks."""
    if defaults is None:
        defaults = DEFAULT_SETTINGS
    out = []
    for k, v in obj.items():
        name = prefix + k
        if k not in defaults:
            out.append("unknown setting %r" % name)
            continue
        d = defaults[k]
        if isinstance(d, dict):
            if v is None:
                out.append("setting %r is null; the default is used" % name)
            elif isinstance(v, dict) and d:
                out.extend(settings_warnings(v, d, name + "."))
    if prefix == "":
        out.extend(_registry_warnings(lambda: _registry.validate_settings(obj)))
    if prefix == "" and isinstance(obj.get("nodes"), dict):
        for n, node in obj["nodes"].items():
            if isinstance(node, dict) and "token" in node:
                out.append(
                    "nodes.%s.token belongs in secret %r" % (n, node_token_secret(n))
                )
    return out


def merge_settings(defaults, raw):
    """``deep_merge`` that ignores a null where the default is an object."""
    out = copy.deepcopy(defaults)
    for k, v in raw.items():
        d = out.get(k)
        if isinstance(d, dict):
            if v is None:
                continue
            if isinstance(v, dict):
                out[k] = merge_settings(d, v)
                continue
        out[k] = copy.deepcopy(v)
    return out


def patch_obj(base, partial):
    """Deep-merge ``partial`` into ``base``; a None value deletes the key, at any
    depth. A dict over a missing key or a non-dict is merged into {}, so its nulls
    are dropped, never stored."""
    out = copy.deepcopy(base)
    for k, v in partial.items():
        if v is None:
            out.pop(k, None)
        elif isinstance(v, dict):
            cur = out.get(k)
            out[k] = patch_obj(cur if isinstance(cur, dict) else {}, v)
        else:
            out[k] = copy.deepcopy(v)
    return out


# --- files ------------------------------------------------------------------


def _atomic_write(path, text, mode=None):
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-")
    try:
        if mode is not None:
            os.fchmod(fd, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    _fsync_dir(d)


def _fsync_dir(d):
    fd = os.open(d, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _unlink(path):
    os.unlink(path)
    _fsync_dir(os.path.dirname(path))


def _dump(obj):
    return json.dumps(obj, indent=2, ensure_ascii=False) + "\n"


def _read_text(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return None


class Secrets:
    """Write-only (over the API) secrets in ``secrets.json``, mode 600."""

    def __init__(self, path, lock):
        self._path = path
        self._lock = lock

    def _load(self):
        text = _read_text(self._path)
        return json.loads(text) if text else {}

    def _save(self, data):
        _atomic_write(self._path, _dump(data), mode=0o600)

    def get(self, name):
        with self._lock:
            return self._load().get(name)

    def names(self, include_reserved=False):
        with self._lock:
            names = sorted(self._load())
        if include_reserved:
            return names
        return [n for n in names if not n.startswith("_")]

    @staticmethod
    def _check_reserved(name, reserved):
        if name.startswith("_") and not reserved:
            raise ValueError("secret name %r is reserved" % name)

    def set(self, name, value, reserved=False):
        if not isinstance(name, str) or not name:
            raise ValueError("secret name must be a non-empty string")
        self._check_reserved(name, reserved)
        if not isinstance(value, str):
            raise ValueError("secret value must be a string")
        with self._lock:
            data = self._load()
            data[name] = value
            self._save(data)

    def delete(self, name, reserved=False):
        self._check_reserved(name, reserved)
        with self._lock:
            data = self._load()
            if name not in data:
                raise KeyError(name)
            del data[name]
            self._save(data)


class Store:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self.dir = os.path.join(self.root, "config")
        self._bdir = os.path.join(self.dir, ".backups")
        self._manifest = os.path.join(self._bdir, "manifest.jsonl")
        self._seq_path = os.path.join(self._bdir, "seq")
        self._logged = set()
        self._lock = threading.RLock()
        self._listeners = []
        self.secrets = Secrets(os.path.join(self.dir, "secrets.json"), self._lock)

    # paths ("settings" is internal: reachable only via the settings methods)
    def _path(self, kind, id):
        if kind == "settings":
            return os.path.join(self.dir, "settings.json")
        _check_kind(kind)
        return os.path.join(self.dir, kind, check_id(id) + ".json")

    # reads
    def get(self, kind, id):
        _check_kind(kind)
        text = _read_text(self._path(kind, id))
        obj = None if text is None else json.loads(text)
        if kind == "themes":
            preset = builtin_themes().get(id)
            if preset is not None:
                return preset if obj is None else overlay_theme(preset, obj)
        return obj

    def _check_writable(self, kind, id):
        """A built-in theme id is read-only unless a user file overlays it."""
        if (
            kind == "themes"
            and id in builtin_themes()
            and not os.path.exists(self._path(kind, id))
        ):
            raise ReadOnlyError("theme %r is built-in (read-only); save a copy" % id)

    def _load(self, path):
        """``(obj, error)`` for a config file; obj is None when absent or bad."""
        try:
            text = _read_text(path)
            if text is None:
                return None, None
            obj = json.loads(text)
        except (OSError, ValueError) as e:
            return None, "invalid JSON: %s" % e
        if not isinstance(obj, dict):
            return None, "not a JSON object"
        return obj, None

    def _bad(self, path, error):
        rel = os.path.relpath(path, self.dir)
        if (rel, error) not in self._logged:  # log once, not on every read
            self._logged.add((rel, error))
            log.error("config file %s ignored: %s", rel, error)
        return {"file": rel, "error": error}

    def _files(self, kind):
        d = os.path.join(self.dir, kind)
        if not os.path.isdir(d):
            return []
        return [
            n[:-5]
            for n in sorted(os.listdir(d))
            if n.endswith(".json") and _ID_RE.match(n[:-5])
        ]

    def _scan(self):
        """``(all_dict, problems)`` in one pass over the config dir."""
        problems = []
        path = self._path("settings", "settings")
        raw, err = self._load(path)
        if err:
            problems.append(self._bad(path, err))
        out = {"settings": merge_settings(DEFAULT_SETTINGS, raw or {})}
        for kind in KINDS:
            out[kind] = {}
            for id in self._files(kind):
                path = self._path(kind, id)
                obj, err = self._load(path)
                if err:
                    problems.append(self._bad(path, err))
                elif obj is not None:
                    out[kind][id] = obj
        user = out["themes"]
        out["themes"] = builtin_themes()
        for id, obj in user.items():
            preset = out["themes"].get(id)
            out["themes"][id] = obj if preset is None else overlay_theme(preset, obj)
        return out, problems

    def raw_settings(self):
        """Exactly what is stored ({} when absent or unreadable)."""
        path = self._path("settings", "settings")
        raw, err = self._load(path)
        if err:
            self._bad(path, err)
        return raw or {}

    def settings(self):
        return merge_settings(DEFAULT_SETTINGS, self.raw_settings())

    def all(self):
        return self._scan()[0]

    def problems(self):
        """Config files that were ignored: ``[{"file", "error"}]``."""
        return self._scan()[1]

    # writes
    def on_change(self, cb):
        self._listeners.append(cb)

    def _notify(self, kind, id, op):
        for cb in list(self._listeners):
            try:
                cb(kind, id, op)
            except Exception:
                log.exception("on_change listener failed for %s/%s %s", kind, id, op)

    def put(self, kind, id, obj):
        """Validate and write. Returns ``{"obj", "warnings"}``."""
        _check_kind(kind)
        check_id(id)
        self._check_writable(kind, id)
        if isinstance(obj, dict) and "id" not in obj:
            obj = dict(obj, id=id)
        if kind == "themes" and isinstance(obj, dict):
            # server-assigned (see overlay_theme)
            obj = {
                k: v for k, v in obj.items() if k not in ("builtin", "base", "preset")
            }
        errors = validate(kind, obj)
        if kind == "sources" and isinstance(obj, dict) and obj.get("kind") == "todo":
            node_name = (self.settings().get("node") or {}).get("name")
            errors.extend(todo_node_errors(obj, node_name))
        if isinstance(obj, dict) and obj.get("id") != id:
            errors.append("id %r does not match %r" % (obj.get("id"), id))
        if errors:
            raise ValidationError(errors)
        with self._lock:
            self._write(kind, id, _dump(obj), "put")
        self._notify(kind, id, "put")
        warnings = []
        if kind == "themes":
            warnings.extend(
                _registry_warnings(
                    lambda: _registry.validate_theme_vars(obj["vars"], obj.get("css"))
                )
            )
        src = obj.get("source") if kind == "cards" else None
        if src is not None and (not _ID_RE.match(src) or not self.get("sources", src)):
            warnings.append("unknown source %r" % src)
        return {"obj": copy.deepcopy(obj), "warnings": warnings}

    def put_settings(self, obj):
        """Replace the raw settings. Returns ``{"obj", "warnings"}``."""
        if not isinstance(obj, dict):
            raise ValidationError(["settings must be an object"])
        with self._lock:
            self._write("settings", "settings", _dump(obj), "put")
        self._notify("settings", "settings", "put")
        return {"obj": copy.deepcopy(obj), "warnings": settings_warnings(obj)}

    def patch_settings(self, partial):
        """Deep-merge ``partial`` into the raw settings (null deletes a key,
        reverting it to the default). Returns ``{"obj", "warnings"}``."""
        if not isinstance(partial, dict):
            raise ValidationError(["settings patch must be an object"])
        with self._lock:
            return self.put_settings(patch_obj(self.raw_settings(), partial))

    def delete(self, kind, id):
        _check_kind(kind)
        path = self._path(kind, id)
        self._check_writable(kind, id)
        with self._lock:
            if not os.path.exists(path):
                raise KeyError("%s/%s not found" % (kind, id))
            self._write(kind, id, None, "delete")
        self._notify(kind, id, "delete")

    def _write(self, kind, id, text, op):
        """Back up the current content, then write ``text`` (None deletes)."""
        path = self._path(kind, id)
        self._backup(kind, id, op, _read_text(path))
        if text is None:
            _unlink(path)
        else:
            _atomic_write(path, text)

    # backups
    def _entries(self):
        text = _read_text(self._manifest)
        if not text:
            return []
        return [json.loads(line) for line in text.splitlines() if line.strip()]

    def _save_entries(self, entries):
        _atomic_write(self._manifest, "".join(json.dumps(e) + "\n" for e in entries))

    def _next_seq(self, entries):
        """Next value of the persistent counter (never reused, even after
        undo pops or pruning; falls back to the manifest if the file is lost)."""
        try:
            last = int(_read_text(self._seq_path) or 0)
        except ValueError:
            last = 0
        last = max([last] + [e["seq"] for e in entries])
        _atomic_write(self._seq_path, "%d\n" % (last + 1))
        return last + 1

    def _backup(self, kind, id, op, previous):
        entries = self._entries()
        seq = self._next_seq(entries)
        fname = "%d-%s-%s.json" % (seq, kind, id)
        body = {"kind": kind, "id": id, "absent": previous is None, "content": previous}
        _atomic_write(os.path.join(self._bdir, fname), json.dumps(body))
        entries.append(
            {
                "seq": seq,
                "kind": kind,
                "id": id,
                "op": op,
                "file": fname,
                "at": time.time(),
            }
        )
        while len(entries) > MAX_BACKUPS:
            old = entries.pop(0)
            try:
                _unlink(os.path.join(self._bdir, old["file"]))
            except FileNotFoundError:
                pass
        self._save_entries(entries)

    def backups(self):
        """Manifest entries, newest first."""
        with self._lock:
            return list(reversed(self._entries()))

    def undo(self):
        """Restore the newest backup and pop it. None when there is nothing to undo."""
        with self._lock:
            entries = self._entries()
            body = None
            while entries and body is None:
                e = entries.pop()
                bpath = os.path.join(self._bdir, e["file"])
                try:
                    with open(bpath, encoding="utf-8") as f:
                        body = json.load(f)
                except (OSError, ValueError) as err:
                    log.error("backup %s unusable, dropped: %s", e["file"], err)
            if body is None:
                self._save_entries(entries)
                return None
            path = self._path(e["kind"], e["id"])
            if body["absent"]:
                if os.path.exists(path):
                    _unlink(path)
                effect = "delete"
            else:
                _atomic_write(path, body["content"])
                effect = "put"
            self._save_entries(entries)
            _unlink(bpath)
        self._notify(e["kind"], e["id"], effect)
        return {"kind": e["kind"], "id": e["id"], "op": e["op"]}
