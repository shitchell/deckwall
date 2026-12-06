"""Row sorting shared by the merge source and the table/list views (spec/sort.md).

The JS twin is app/ui/js/sorting.js; both pass spec/sort-vectors.json.

A sort spec is one key or a list of keys: ``{by: "<dotted key>", desc?: bool,
as?: "time"}``. Later keys break ties; rows that tie on every key keep their
source order (the sort is stable). Per key, numbers come before strings, and
missing, null, bool, non-finite, object/list and (with ``as: "time"``)
unparseable values go last whatever ``desc`` says.
"""

import functools
import math
import re
from datetime import datetime, timedelta, timezone

_SPEC_MSG = "must be a key {by, desc?, as?} or a non-empty list of them"
_KEY_FIELDS = ("by", "desc", "as")
_AS = ("time",)

# Strict ISO-8601 (both languages use this exact pattern, so neither leans on its
# own date parser's quirks): a date and time, optional seconds with a fraction of
# any length, and a required offset (Z or ±HH[[:]MM]). No offset is unparseable,
# never guessed as UTC (DECISIONS "No silent UTC").
_ISO = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?"
    r"([Zz]|[+-]\d{2}(?::?\d{2})?)$"
)
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)

NUM, STR, REST = 0, 1, 2


def _is_num(v):
    return (
        isinstance(v, (int, float))
        and not isinstance(v, bool)
        and not (isinstance(v, float) and not math.isfinite(v))
    )


def get_path(obj, dotted):
    """Dotted lookup through objects only (never list indexes); missing -> None."""
    cur = obj
    for k in str(dotted).split("."):
        if not isinstance(cur, dict) or k not in cur:
            return None
        cur = cur[k]
    return cur


def parse_time(v):
    """An ISO-8601 date-time with an offset, or epoch seconds -> epoch seconds
    (float), else None."""
    if _is_num(v):
        return float(v)
    if not isinstance(v, str):
        return None
    m = _ISO.match(v)
    if not m:
        return None
    y, mo, d, hh, mi, ss, frac, off = m.groups()
    try:
        dt = datetime(
            int(y),
            int(mo),
            int(d),
            int(hh),
            int(mi),
            int(ss or 0),
            tzinfo=timezone.utc,
        )
    except ValueError:
        return None
    shift = 0
    if off not in ("Z", "z"):
        oh, om = int(off[1:3]), int(off[3:].lstrip(":") or 0)
        if oh > 23 or om > 59:
            return None
        shift = (oh * 3600 + om * 60) * (-1 if off[0] == "-" else 1)
    # Whole seconds as an integer first, then the fraction: the same float
    # arithmetic as the JS side, so both land on the same value.
    whole = (dt - _EPOCH) // timedelta(seconds=1) - shift
    return whole + (float("0." + frac) if frac else 0.0)


def _keys(spec):
    """The usable keys of a spec; malformed keys are skipped (as in JS)."""
    if isinstance(spec, dict):
        spec = [spec]
    if not isinstance(spec, list):
        return []
    out = []
    for k in spec:
        if not isinstance(k, dict):
            continue
        by = k.get("by")
        if not isinstance(by, str) or not by:
            continue
        as_ = k.get("as")
        if as_ is not None and as_ not in _AS:
            continue
        out.append((by, k.get("desc") is True, as_))
    return out


def _rank(v, as_):
    if as_ == "time":
        t = parse_time(v)
        return (REST, None) if t is None else (NUM, t)
    if _is_num(v):
        return (NUM, v)
    if isinstance(v, str):
        return (STR, v)
    return (REST, None)


def sorted_indices(rows, spec):
    """The source indexes of ``rows`` in sorted order (``rows`` is untouched)."""
    if not isinstance(rows, list):
        return []
    keys = _keys(spec)
    idx = list(range(len(rows)))
    if not keys:
        return idx
    ranks = [[_rank(get_path(r, by), as_) for by, _d, as_ in keys] for r in rows]
    descs = [d for _b, d, _a in keys]

    def cmp(i, j):
        for n, desc in enumerate(descs):
            (ca, va), (cb, vb) = ranks[i][n], ranks[j][n]
            if ca != cb:
                return -1 if ca < cb else 1  # class order ignores desc
            if ca == REST or va == vb:
                continue
            c = -1 if va < vb else 1
            return -c if desc else c
        return 0

    idx.sort(key=functools.cmp_to_key(cmp))  # stable
    return idx


def sort_rows(rows, spec):
    """A sorted copy of ``rows`` (a new list holding the same row objects)."""
    if not isinstance(rows, list):
        return []
    return [rows[i] for i in sorted_indices(rows, spec)]


def sort_errors(spec, where="sort"):
    """Shape errors for a sort spec (config validation); [] when valid."""
    if isinstance(spec, dict):
        return _key_errors(spec, where)
    if not isinstance(spec, list) or not spec:
        return ["%s %s" % (where, _SPEC_MSG)]
    errors = []
    for i, k in enumerate(spec):
        here = "%s[%d]" % (where, i)
        if not isinstance(k, dict):
            errors.append("%s must be an object {by, desc?, as?}" % here)
        else:
            errors.extend(_key_errors(k, here))
    return errors


def _key_errors(k, where):
    errors = []
    by = k.get("by")
    if not isinstance(by, str) or not by:
        errors.append("%s.by must be a non-empty string" % where)
    if "desc" in k and not isinstance(k["desc"], bool):
        errors.append("%s.desc must be a boolean" % where)
    if "as" in k and k["as"] not in _AS:
        errors.append('%s.as must be "time"' % where)
    for extra in sorted(set(k) - set(_KEY_FIELDS)):
        errors.append("%s: unknown key %s" % (where, extra))
    return errors
