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
PICKER_TYPES = ("node", "plugin", "source", "album")
STRUCT_TYPES = ("object", "list", "map", "oneOf", "pluginOptions")
TYPES = tuple(LEAF_TYPES) + PICKER_TYPES + STRUCT_TYPES
LEVELS = ("basic", "advanced")
TODOS = ("phase2",)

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


def _check_fields(fields, where, out):
    if not isinstance(fields, dict):
        out.append("%s: fields must be an object" % where)
        return
    for key, sub in fields.items():
        _check(sub, "%s.%s" % (where, key), out)


def _check(node, where, out):
    if not isinstance(node, dict):
        out.append("%s: a schema node must be an object" % where)
        return
    t = node.get("type")
    if t not in TYPES:
        out.append("%s: unknown type %r" % (where, t))
        return
    if "level" in node and node["level"] not in LEVELS:
        out.append("%s: level must be one of %s" % (where, ", ".join(LEVELS)))
    if "todo" in node and node["todo"] not in TODOS:
        out.append("%s: todo must be one of %s" % (where, ", ".join(TODOS)))
    if "showIf" in node:
        try:
            _expr.parse(node["showIf"])
        except (_expr.ExprError, TypeError) as e:
            out.append("%s: showIf: %s" % (where, e))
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
        if not isinstance(node.get("by"), str):
            out.append("%s: oneOf needs by (the discriminator key)" % where)
        variants = node.get("variants")
        if not isinstance(variants, dict) or not variants:
            out.append("%s: oneOf needs variants (a non-empty object)" % where)
            variants = {}
        for name, var in variants.items():
            vwhere = "%s{%s}" % (where, name)
            if not isinstance(var, dict):
                out.append("%s: a variant must be an object" % vwhere)
                continue
            _check_fields(var.get("fields", {}), vwhere, out)
        _check_fields(node.get("fields", {}), where, out)
    elif t == "pluginOptions":
        if not isinstance(node.get("plugin"), str):
            out.append("%s: pluginOptions needs plugin (the sibling key)" % where)
    elif t == "rule" and "of" in node:
        of = node["of"]
        if not isinstance(of, dict) or of.get("type") not in LEAF_TYPES + PICKER_TYPES:
            out.append("%s: of must be a leaf schema" % where)
        else:
            _check(of, where + "<of>", out)


def check(schema):
    """Structural problems in ``schema`` (``[]`` when fine)."""
    out = []
    _check(schema, "$", out)
    return out
