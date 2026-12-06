"""merge: combine other sources' cached values into one (design 2026-12-06 §B).

Pure: combine(spec, entries) where entries = {source_id: scheduler cache entry}.
The scheduler supplies the entries and re-runs a merge when an input changes; a
merge never fetches anything itself.

Output rows are shallow copies: nested objects are shared with the cache
entries, so callers must not mutate the result (or the entries).
"""

import json

from app.pick import PickError, pick
from app.sources import SourceError

RESERVED = ("items", "groups", "count", "ok", "failed", "pending")


def _rows(value):
    if isinstance(value, list):
        return list(value)
    if isinstance(value, dict) and isinstance(value.get("items"), list):
        return list(value["items"])
    return []


def _data(value):
    """The group's raw data, minus the rows (they are in the group's items)."""
    if isinstance(value, list):
        return None
    if isinstance(value, dict) and isinstance(value.get("items"), list):
        return {k: v for k, v in value.items() if k != "items"}
    return value


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _get(obj, dotted):
    cur = obj
    for k in str(dotted).split("."):
        if not isinstance(cur, dict) or k not in cur:
            return None
        cur = cur[k]
    return cur


def _tag(row, sid, label):
    if not isinstance(row, dict):
        return row
    row = dict(row)
    # Only when absent, so a merge of merges keeps the innermost origin.
    row.setdefault("_source", sid)
    row.setdefault("_label", label)
    return row


def _sort(items, by, desc):
    # numbers, then strings, then unsortable (missing or bool), whatever `desc`
    nums, strs, rest = [], [], []
    for r in items:
        v = _get(r, by)
        if v is None or isinstance(v, bool):
            rest.append(r)
        elif _is_num(v):
            nums.append((v, r))
        else:
            strs.append((str(v), r))
    nums.sort(key=lambda p: p[0], reverse=desc)
    strs.sort(key=lambda p: p[0], reverse=desc)
    return [r for _, r in nums] + [r for _, r in strs] + rest


def combine(spec, entries):
    items, groups, sums = [], [], {}
    ok = failed = pending = 0
    for inp in spec.get("inputs") or []:
        sid = inp["source"]
        label = inp.get("label") or sid
        e = entries.get(sid)
        state = e.get("state", "ok") if e else "pending"
        value = e.get("value") if e else None
        if inp.get("pick") and value is not None:
            try:
                value = pick(value, inp["pick"])
            except PickError as err:
                raise SourceError("merge input %s: pick: %s" % (sid, err))
        rows = [_tag(r, sid, label) for r in _rows(value)]
        if isinstance(value, dict):
            for k, v in value.items():
                if k not in RESERVED and _is_num(v):
                    sums[k] = sums.get(k, 0) + v
        elif _is_num(value):
            sums["value"] = sums.get("value", 0) + value
        if state == "ok":
            ok += 1
        elif state == "error":
            failed += 1
        elif state == "pending":
            pending += 1
        groups.append(
            {
                "source": sid,
                "label": label,
                "state": state,
                "error": e.get("error") if e else None,
                "at": e.get("at") if e else None,
                "count": len(rows),
                "items": rows,
                "data": _data(value),
            }
        )
        items.extend(rows)
    key = spec.get("dedupe")
    if key:
        seen, kept = set(), []
        for r in items:
            k = _get(r, key) if isinstance(r, dict) else None
            if k is not None:
                h = json.dumps(k, sort_keys=True, default=str)
                if h in seen:
                    continue
                seen.add(h)
            kept.append(r)
        items = kept
    sort = spec.get("sort")
    if isinstance(sort, dict) and sort.get("by"):
        items = _sort(items, sort["by"], bool(sort.get("desc")))
    limit = spec.get("limit")
    if isinstance(limit, int) and not isinstance(limit, bool):
        items = items[:limit]
    out = dict(sums)
    out.update(
        items=items,
        groups=groups,
        count=len(items),
        ok=ok,
        failed=failed,
        pending=pending,
    )
    return out


async def fetch(src, ctx):  # pragma: no cover - the scheduler runs merges itself
    raise SourceError("merge sources are run by the scheduler")
