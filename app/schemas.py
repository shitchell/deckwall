"""Config schemas (``spec/schemas/*.json``): how the settings page edits each config kind.

One file per kind (``sources.json`` -> ``"sources"``); the format is documented in
``spec/schemas/README.md``. ``load()`` returns ``{kind: schema}`` (served as is at
``GET /api/schemas``); ``check(schema)`` lists structural problems (the tests run it on
every file). A schema only describes a form: validation stays in ``app/config.py``.
"""

import json
import os
import re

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
STRUCT_TYPES = ("object", "list", "map", "oneOf", "pluginOptions", "ref")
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
    "boolOrNumber",
    "textOrJson",
    "textOrList",
    "themeVars",
    "layouts",
)
# The card form's own widgets (app/ui/js/cardeditor.js).
CARD_WIDGET_TYPES = ("cues", "overlay")
TYPES = (
    tuple(LEAF_TYPES) + PICKER_TYPES + STRUCT_TYPES + WIDGET_TYPES + CARD_WIDGET_TYPES
)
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
    "readOnly",
    "readOnlyIf",
    "$comment",
)
# Keys whose value must be a boolean.
FLAG_KEYS = ("refRoot", "readOnly", "blank", "multiline", "optional", "now")
TYPE_KEYS = {
    "select": ("options",),
    "font": ("options",),
    "number": ("min", "max", "step", "unit"),
    "size": ("units", "min", "max", "step"),
    "rule": ("of", "choices"),
    "object": ("fields", "shorthand", "optional", "addLabel"),
    "overlay": ("fields",),
    "ref": ("ref", "refRoot"),
    "string": ("blank",),
    "template": ("multiline",),
    "boolOrNumber": ("numberLabel", "min", "max", "step"),
    "list": ("item", "addLabel", "summary"),
    "map": ("value", "keyLabel", "keyOptions"),
    "expr": ("now", "snippets"),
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


_REF_KEY = re.compile(r"\{(\w+)\}")


def _check_fields(fields, where, out, siblings=None, defs=None):
    """``fields`` of one object; ``siblings``: every key that object can have (what a
    showIf or a pluginOptions ``plugin`` may name). Defaults to the fields' own keys."""
    if not isinstance(fields, dict):
        out.append("%s: fields must be an object" % where)
        return
    keys = set(fields) if siblings is None else siblings
    for key, sub in fields.items():
        _check(sub, "%s.%s" % (where, key), out, keys, defs)


def _check_ref(node, where, out, siblings, defs):
    name = node.get("ref")
    if not isinstance(name, str) or not name:
        out.append("%s: ref needs ref (a def name)" % where)
        return
    keys = _REF_KEY.findall(name)
    for key in keys:
        if key not in siblings:
            out.append("%s: ref names unknown key %r" % (where, key))
    if not keys and name not in (defs or {}):
        out.append("%s: ref names no def %r" % (where, name))


def _check(node, where, out, siblings=frozenset(), defs=None):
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
    for key in ("showIf", "readOnlyIf"):
        if key not in node:
            continue
        try:
            parsed = _expr.parse(node[key])
        except (_expr.ExprError, TypeError) as e:
            out.append("%s: %s: %s" % (where, key, e))
        else:
            for name in sorted(_expr_roots(parsed) - set(siblings)):
                out.append("%s: %s names unknown key %r" % (where, key, name))
    for key in FLAG_KEYS:
        if key in node and not isinstance(node[key], bool):
            out.append("%s: %s must be true or false" % (where, key))
    if t == "expr" and "snippets" in node:
        snip = node["snippets"]
        if not (
            isinstance(snip, list)
            and all(
                isinstance(x, list)
                and len(x) == 2
                and all(isinstance(y, str) for y in x)
                for x in snip
            )
        ):
            out.append("%s: snippets must be [[expression, label], ...]" % where)
    if t == "select":
        _check_options(node, where, out)
    elif t in ("object", "overlay"):
        if "fields" not in node:
            out.append("%s: %s needs fields" % (where, t))
        else:
            _check_fields(node["fields"], where, out, defs=defs)
        short = node.get("shorthand")
        if short is not None and short not in (node.get("fields") or {}):
            out.append("%s: shorthand names no field %r" % (where, short))
    elif t == "list":
        summ = node.get("summary")
        if summ is not None and not (
            isinstance(summ, list) and all(isinstance(x, str) for x in summ)
        ):
            out.append("%s: summary must be a list of field names" % where)
        if "item" not in node:
            out.append("%s: list needs item" % where)
        else:
            _check(node["item"], where + "<item>", out, defs=defs)
    elif t == "map":
        if "keyOptions" in node:
            _check_options(dict(options=node["keyOptions"]), where + ".keyOptions", out)
        if "value" not in node:
            out.append("%s: map needs value" % where)
        else:
            _check(node["value"], where + "<value>", out, defs=defs)
    elif t == "oneOf":
        _check_one_of(node, where, out, defs)
    elif t == "ref":
        _check_ref(node, where, out, siblings, defs)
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
            _check(of, where + "<of>", out, siblings, defs)


def _check_one_of(node, where, out, defs=None):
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
            _check_fields(var["fields"], vwhere, out, keys, defs)
    _check_fields(node.get("fields", {}), where, out, keys, defs)


def check(schema):
    """Structural problems in ``schema`` (``[]`` when fine). A file's root may carry
    ``defs`` ({name: node}, what ``ref`` nodes name); each def is checked too."""
    out = []
    if not isinstance(schema, dict):
        return ["$: a schema node must be an object"]
    defs = schema.get("defs", {})
    if not isinstance(defs, dict):
        out.append("$: defs must be an object")
        defs = {}
    root = {k: v for k, v in schema.items() if k != "defs"}
    _check(root, "$", out, frozenset(), defs)
    for name, sub in defs.items():
        _check(sub, "$defs.%s" % name, out, frozenset(), defs)
    out.extend(_ref_cycles(defs))
    return out


def _static_refs(node, out):
    """The static refs ``node`` reaches without going through a list item or a map value
    (rows exist only for values, so a tree through a list is finite)."""
    if not isinstance(node, dict):
        return out
    ref = node.get("ref")
    if node.get("type") == "ref" and isinstance(ref, str) and "{" not in ref:
        out.append(ref)
    for sub in (node.get("fields") or {}).values():
        _static_refs(sub, out)
    for var in (node.get("variants") or {}).values():
        if isinstance(var, dict):
            for sub in (var.get("fields") or {}).values():
                _static_refs(sub, out)
    return out


def _ref_cycles(defs):
    """``$defs.a: ref cycle: a -> b -> a`` for each cycle (a form would recurse forever)."""
    out = []
    seen = set()

    def visit(name, stack):
        if name in stack:
            cyc = stack[stack.index(name) :] + [name]
            key = ",".join(sorted(cyc[:-1]))
            if key not in seen:
                seen.add(key)
                out.append("$defs.%s: ref cycle: %s" % (name, " -> ".join(cyc)))
            return
        if name not in defs:
            return
        for ref in _static_refs(defs[name], []):
            visit(ref, stack + [name])

    for name in defs:
        visit(name, [])
    return out
