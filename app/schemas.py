"""Config schemas (``spec/schemas/*.json``): how the settings page edits each config kind.

One file per kind (``sources.json`` -> ``"sources"``); the format is documented in
``spec/schemas/README.md``. ``load()`` returns ``{kind: schema}`` (served as is at
``GET /api/schemas``); ``check(schema)`` lists structural problems (the tests run it on
every file). A schema only describes a form: validation stays in ``app/config.py``.
"""

import json
import os

from app import expr as _expr
from app.registry import TYPES as LEAF_TYPES

SCHEMA_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "spec", "schemas"
)
PICKER_TYPES = (
    "node",
    "plugin",
    "source",
    "album",
    "dashboard",
    "theme",
    "card",
    "menu",
)
STRUCT_TYPES = ("object", "list", "map", "oneOf", "pluginOptions")
# The shared editors (app/ui/js/editors.js); "rule" is also a registry leaf type.
WIDGET_TYPES = (
    "expr",
    "template",
    "code",
    "mergeRule",
    "action",
    "sourceAction",
    "gesture",
    "icon",
    "sort",
)
TYPES = tuple(LEAF_TYPES) + PICKER_TYPES + STRUCT_TYPES + WIDGET_TYPES
LEVELS = ("basic", "advanced")
# What a rule's `of` (the type of each value) may be.
RULE_OF_TYPES = (
    tuple(t for t in LEAF_TYPES if t != "rule")
    + PICKER_TYPES
    + ("template", "icon", "expr")
)

_cache = {}  # dir -> (stamp, schemas)


def _stamp(dir):
    try:
        names = sorted(n for n in os.listdir(dir) if n.endswith(".json"))
    except OSError:
        return ()
    return tuple((n, os.stat(os.path.join(dir, n)).st_mtime_ns) for n in names)


def load(dir=SCHEMA_DIR):
    """``{kind: schema}`` for every ``*.json`` in ``dir`` (cached by mtimes)."""
    stamp = _stamp(dir)
    hit = _cache.get(dir)
    if hit is not None and hit[0] == stamp:
        return hit[1]
    out = {}
    for name, _mtime in stamp:
        with open(os.path.join(dir, name), encoding="utf-8") as f:
            out[name[: -len(".json")]] = json.load(f)
    _cache[dir] = (stamp, out)
    return out


# The keys each node may carry (a typo like "lable" or "showif" is an error).
COMMON_KEYS = (
    "type",
    "label",
    "help",
    "level",
    "required",
    "showIf",
    "hidden",
    "rerender",
    "placeholder",
    "nullable",
    "default",
    "$comment",
)
TYPE_KEYS = {
    "select": ("options",),
    "font": ("options",),
    "number": ("min", "max", "step", "unit"),
    "size": ("units", "min", "max", "step"),
    "rule": ("of", "choices"),
    "object": ("fields",),
    "list": ("item", "addLabel"),
    "map": ("value", "keyLabel"),
    "oneOf": ("by", "byLabel", "byHelp", "variants", "fields"),
    "pluginOptions": ("plugin",),
}
VARIANT_KEYS = ("label", "help", "fields", "$comment")


def _check_options(node, where, out):
    opts = node.get("options")
    if not isinstance(opts, list) or not opts:
        out.append("%s: select needs options (a non-empty list)" % where)
        return
    for o in opts:
        if not (
            isinstance(o, dict) and "value" in o and isinstance(o.get("label"), str)
        ):
            out.append("%s: options must be [{value, label}]" % where)
            return
    if "default" in node and node["default"] not in [o["value"] for o in opts]:
        out.append(
            "%s: default %r is not one of its options" % (where, node["default"])
        )


def _expr_roots(node):
    """The first key of every path in a parsed ``expr`` (the names it reads)."""
    if not isinstance(node, tuple) or not node:
        return set()
    if node[0] == "path":
        return {node[1][0]} if node[1] else set()
    out = set()
    for part in node[1:]:
        if isinstance(part, tuple):
            if part and isinstance(part[0], str):
                out |= _expr_roots(part)
            else:  # a tuple of nodes (and/or/list)
                for sub in part:
                    out |= _expr_roots(sub)
    return out


def _check_fields(fields, where, out, siblings=None):
    """``fields`` of one object; ``siblings``: every key that object can have (what a
    showIf or a pluginOptions ``plugin`` may name). Defaults to the fields' own keys."""
    if not isinstance(fields, dict):
        out.append("%s: fields must be an object" % where)
        return
    keys = set(fields) if siblings is None else siblings
    for key, sub in fields.items():
        _check(sub, "%s.%s" % (where, key), out, keys)


def _check(node, where, out, siblings=frozenset()):
    if not isinstance(node, dict):
        out.append("%s: a schema node must be an object" % where)
        return
    t = node.get("type")
    if t not in TYPES:
        out.append("%s: unknown type %r" % (where, t))
        return
    allowed = COMMON_KEYS + TYPE_KEYS.get(t, ())
    for key in node:
        if key not in allowed:
            out.append("%s: unknown key %r for type %s" % (where, key, t))
    if "level" in node and node["level"] not in LEVELS:
        out.append("%s: level must be one of %s" % (where, ", ".join(LEVELS)))
    if "showIf" in node:
        try:
            parsed = _expr.parse(node["showIf"])
        except (_expr.ExprError, TypeError) as e:
            out.append("%s: showIf: %s" % (where, e))
        else:
            for name in sorted(_expr_roots(parsed) - set(siblings)):
                out.append("%s: showIf names unknown key %r" % (where, name))
    if t == "select":
        _check_options(node, where, out)
    elif t == "object":
        if "fields" not in node:
            out.append("%s: object needs fields" % where)
        else:
            _check_fields(node["fields"], where, out)
    elif t == "list":
        if "item" not in node:
            out.append("%s: list needs item" % where)
        else:
            _check(node["item"], where + "<item>", out)
    elif t == "map":
        if "value" not in node:
            out.append("%s: map needs value" % where)
        else:
            _check(node["value"], where + "<value>", out)
    elif t == "oneOf":
        _check_one_of(node, where, out)
    elif t == "pluginOptions":
        name = node.get("plugin")
        if not isinstance(name, str):
            out.append("%s: pluginOptions needs plugin (the sibling key)" % where)
        elif name not in siblings:
            out.append("%s: plugin names no sibling %r" % (where, name))
    elif t == "rule" and "of" in node:
        of = node["of"]
        if not isinstance(of, dict) or of.get("type") not in RULE_OF_TYPES:
            out.append("%s: of must be a leaf schema" % where)
        else:
            _check(of, where + "<of>", out, siblings)


def _check_one_of(node, where, out):
    by = node.get("by")
    if not isinstance(by, str):
        out.append("%s: oneOf needs by (the discriminator key)" % where)
    variants = node.get("variants")
    if not isinstance(variants, dict) or not variants:
        out.append("%s: oneOf needs variants (a non-empty object)" % where)
        variants = {}
    # The object's keys: the discriminator, the common fields and every variant's.
    keys = {by} | set(node.get("fields") or {})
    for var in variants.values():
        if isinstance(var, dict) and isinstance(var.get("fields"), dict):
            keys |= set(var["fields"])
    for name, var in variants.items():
        vwhere = "%s{%s}" % (where, name)
        if not isinstance(var, dict):
            out.append("%s: a variant must be an object" % vwhere)
            continue
        for key in var:
            if key not in VARIANT_KEYS:
                out.append("%s: unknown key %r in a variant" % (vwhere, key))
        if "fields" not in var:
            out.append("%s: a variant needs fields" % vwhere)
        else:
            _check_fields(var["fields"], vwhere, out, keys)
    _check_fields(node.get("fields", {}), where, out, keys)


def check(schema):
    """Structural problems in ``schema`` (``[]`` when fine)."""
    out = []
    _check(schema, "$", out)
    return out
