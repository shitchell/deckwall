"""Rule specs: "last matching `when` wins" settings (spec: spec/expr.md, "Rules").

The JS twin is app/ui/js/rules.js; both pass spec/rules-vectors.json.
"""

from app.expr import matches


def _elements(spec):
    if spec is None:
        return []
    return spec if isinstance(spec, list) else [spec]


def _matches(el, ctx):
    return not isinstance(el, dict) or matches(el.get("when"), ctx)


def _value(el):
    if not isinstance(el, dict):
        return el
    if "value" in el:
        return el["value"]
    return {k: v for k, v in el.items() if k != "when"}


def matching(spec, ctx):
    """All matching elements (raw, `when` included), in order."""
    return [el for el in _elements(spec) if _matches(el, ctx)]


def explain(spec, ctx):
    """Index of the winning (last matching) element, or None."""
    win = None
    for i, el in enumerate(_elements(spec)):
        if _matches(el, ctx):
            win = i
    return win


def resolve_value(spec, ctx, default=None):
    """The value of the last matching element, or `default`."""
    i = explain(spec, ctx)
    return default if i is None else _value(_elements(spec)[i])


def resolve_merge(spec, ctx):
    """Shallow merge, in order, of every matching element whose value is an object."""
    out = {}
    for el in matching(spec, ctx):
        v = _value(el)
        if isinstance(v, dict):
            out.update(v)
    return out
